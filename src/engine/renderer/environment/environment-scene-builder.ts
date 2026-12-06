// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import {
  AddEquation,
  AdditiveBlending,
  Color,
  CustomBlending,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  NormalBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Camera,
  type Material,
  type Object3D,
  type ShaderMaterial,
} from 'three';

import { MAIN_ONLY_LAYER } from '../mirror/planar-mirror';
import {
  referenceKey,
  rendererObjectsForMpbController,
  shaderMaterialsForMpbController,
} from './environment-component-utils';
import { createPositionConstraintApplicator } from './environment-constraints';
import { createGeometry, ensureGeometryTangents, nodeFor } from './environment-geometry';
import { buildEnvironmentParticleSystems } from './environment-particle-systems';
import type { EnvironmentBoostSwitch, EnvironmentEventSwitch } from './environment-runtime';
import { createEnvironmentMaterial, type EnvironmentMaterialInstance } from './materials/create-environment-material';
import type { EnvironmentMaterialContext } from './materials/material-context';
import type { BasicLightEffectData, EnvironmentData, EnvironmentMaterialData, ObjectReference } from './types';

export interface EnvironmentSceneBuild {
  root: Group;
  geometries: Map<string, BufferGeometry>;
  materialInstances: Set<Material>;
  rendererMeshes: Map<Object3D, Mesh>;
  instancedVisibility: Map<Object3D, { visible: boolean }>;
  objectShaderMaterials: ShaderMaterial[][];
  nodes: Group[];
  lightEffectsByObject: Map<number, BasicLightEffectData[]>;
  lightEffectsByTarget: Map<string, BasicLightEffectData[]>;
  eventSwitches: EnvironmentEventSwitch[];
  boostSwitches: EnvironmentBoostSwitch[];
  /** Top-level "PlayersPlace" node(s) — the platform the player normally stands on. Exposed
   *  separately (rather than requiring callers to search `nodes` themselves) so it can be hidden
   *  on demand: with no actual player standing there, it's just a floating slab that some
   *  people would rather not see. Every stock environment names this object exactly "PlayersPlace"
   *  (its mirror/construction/burn-mark meshes are children of it, not separate top-level objects),
   *  so hiding this node's `visible` also hides all of those — see setShowPlayerPlatform in
   *  map-view.ts for where this actually gets applied. */
  playerPlatformNodes: Group[];
  applyChromaRemoval: (ids: readonly string[]) => void;
  enforceChromaRemoval: () => void;
  applyConstraints: () => boolean;
  syncInstancedMeshes: (camera?: Camera) => void;
  disposeInstancedMeshes: () => void;
}

type InstancedBatchKind = 'lit-static' | 'lit-emissive' | 'particles' | 'slice' | 'tube';

interface InstancedSource {
  index: number;
  node: Group;
  visible: boolean;
  uniforms?: Record<string, { value: unknown }>;
}

interface InstancedSlot {
  mesh: InstancedMesh;
  geometry: BufferGeometry;
  colorAttr?: InstancedBufferAttribute;
  alphaWidthAttr?: InstancedBufferAttribute;
  sizeParamsAttr?: InstancedBufferAttribute;
  fxAttr?: InstancedBufferAttribute;
}

interface InstancedBatch {
  kind: InstancedBatchKind;
  cullOnZeroAlpha: boolean;
  sources: InstancedSource[];
  regular: InstancedSlot;
  mirrored: InstancedSlot;
}

function visibleInHierarchy(node: Object3D) {
  if (!node.visible) return false;
  for (let current: Object3D | null = node.parent; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

const INSTANCABLE_MPB_FX_PROPS = new Set([
  '_TimeOffset',
  '_MaskStrength',
  '_EmissionMaskIntensity',
  '_SecondaryEmissionMaskIntensity',
]);

function collectInstancingConstraints(data: EnvironmentData) {
  const excluded = new Set<number>();
  const colorSetterProps = new Map<number, Set<string>>();
  const mpbFxProps = new Map<number, Set<string>>();
  const spriteLightObjects = new Set<number>();
  const boxLightObjects = new Set<number>();

  const recordProp = (map: Map<number, Set<string>>, objectIndex: number, property: string) => {
    let props = map.get(objectIndex);
    if (props === undefined) {
      props = new Set<string>();
      map.set(objectIndex, props);
    }
    props.add(property);
  };

  data.objects.forEach((object, index) => {
    const c = object.components;
    if (c === undefined) return;
    if (
      c.PlanarReflection !== undefined ||
      c.PrePassRenderer !== undefined ||
      c.BackgroundGradientController !== undefined ||
      c.VertexDisplacementFx?.some((fx) => fx.enabled) === true
    ) {
      excluded.add(index);
    }
    for (const controller of c.ParametricBloomFogLightController ?? []) {
      if (!controller.enabled) continue;
      if (controller.BoxLight !== null) boxLightObjects.add(controller.BoxLight.obj);
      if (controller.SpriteLight !== null) spriteLightObjects.add(controller.SpriteLight.obj);
    }
    for (const controller of c.RectangleFakeGlowLightController ?? []) {
      if (!controller.enabled) continue;
      for (const obj of rendererObjectsForMpbController(data, controller.MpbController)) excluded.add(obj);
    }
    for (const controller of c.MaterialLightController ?? []) {
      if (controller.enabled && controller.Renderer !== null) excluded.add(controller.Renderer.obj);
    }
    for (const controller of c.MaterialLightsController ?? []) {
      if (controller.enabled) excluded.add(controller.MeshRenderer?.obj ?? index);
    }
    for (const controller of c.SpriteLightController ?? []) {
      if (controller.enabled) excluded.add(controller.Renderer?.obj ?? index);
    }
    for (const setter of c.MaterialPropertyBlockFloatSetter ?? []) {
      if (!setter.enabled) continue;
      for (const obj of rendererObjectsForMpbController(data, setter.Controller)) excluded.add(obj);
    }
    for (const animator of c.MaterialPropertyBlockPositionAnimator ?? []) {
      if (!animator.enabled) continue;
      for (const obj of rendererObjectsForMpbController(data, animator.Controller)) excluded.add(obj);
    }
    for (const sw of c.TextureIntSwitch ?? []) {
      if (!sw.enabled) continue;
      for (const obj of rendererObjectsForMpbController(data, sw.MpbController)) excluded.add(obj);
    }
    for (const setter of c.MaterialPropertyBlockColorSetter ?? []) {
      if (!setter.enabled) continue;
      const hasExtraAlpha =
        setter.SendAlphaToProperty === 1 && setter.AlphaProperty !== undefined && setter.AlphaProperty !== '';
      for (const obj of rendererObjectsForMpbController(data, setter.Controller)) {
        if (hasExtraAlpha || (setter.Property !== '_Color' && setter.Property !== '_EmissionTexColor')) {
          excluded.add(obj);
        } else {
          recordProp(colorSetterProps, obj, setter.Property);
        }
      }
    }
    for (const fx of c.MpbFx ?? []) {
      if (!fx.enabled) continue;
      const supported = INSTANCABLE_MPB_FX_PROPS.has(fx.PropertyName);
      for (const obj of rendererObjectsForMpbController(data, fx.MpbController)) {
        if (supported) recordProp(mpbFxProps, obj, fx.PropertyName);
        else excluded.add(obj);
      }
    }
    for (const fx of c.MpbArrayFx ?? []) {
      if (!fx.enabled) continue;
      const supported = INSTANCABLE_MPB_FX_PROPS.has(fx.PropertyName);
      for (const ctrl of fx.MpbControllers) {
        for (const obj of rendererObjectsForMpbController(data, ctrl)) {
          if (supported) recordProp(mpbFxProps, obj, fx.PropertyName);
          else excluded.add(obj);
        }
      }
    }
    for (const fx of c.StepMpbFx ?? []) {
      if (!fx.enabled) continue;
      for (const obj of rendererObjectsForMpbController(data, fx.MpbController)) excluded.add(obj);
    }
    for (const prop of c.SpectrogramMpbProperty ?? []) {
      if (!prop.enabled) continue;
      for (const obj of rendererObjectsForMpbController(data, prop.MpbController)) excluded.add(obj);
    }
    for (const fx of c.AlphaFx ?? []) {
      if (!fx.enabled) continue;
      for (const ctrl of fx.MpbControllers) {
        for (const obj of rendererObjectsForMpbController(data, ctrl)) excluded.add(obj);
      }
    }
    for (const fx of c.ParametricSliceEndWidthFx ?? []) {
      if (!fx.enabled) continue;
      excluded.add(fx.SpriteLight.obj);
    }
  });

  return { excluded, colorSetterProps, mpbFxProps, spriteLightObjects, boxLightObjects };
}

function controlledRendererObjects(data: EnvironmentData) {
  const controlledObjects = new Set<number>();
  data.objects.forEach((object, index) => {
    for (const controller of object.components?.ParametricBloomFogLightController ?? []) {
      if (!controller.enabled) continue;
      if (controller.BoxLight !== null) controlledObjects.add(controller.BoxLight.obj);
      if (controller.SpriteLight !== null) controlledObjects.add(controller.SpriteLight.obj);
    }
    for (const controller of object.components?.RectangleFakeGlowLightController ?? []) {
      if (!controller.enabled) continue;
      for (const rendererObject of rendererObjectsForMpbController(data, controller.MpbController)) {
        controlledObjects.add(rendererObject);
      }
    }
    for (const controller of object.components?.MaterialLightController ?? []) {
      if (controller.enabled && controller.Renderer !== null) controlledObjects.add(controller.Renderer.obj);
    }
    for (const controller of object.components?.MaterialLightsController ?? []) {
      if (controller.enabled) controlledObjects.add(controller.MeshRenderer?.obj ?? index);
    }
    for (const controller of object.components?.SpriteLightController ?? []) {
      if (controller.enabled) controlledObjects.add(controller.Renderer?.obj ?? index);
    }
    for (const controller of object.components?.MaterialPropertyBlockController ?? []) {
      if (!controller.enabled) continue;
      const renderers =
        controller.Renderers.length === 0 ? [index] : controller.Renderers.map((renderer) => renderer.obj);
      for (const renderer of renderers) controlledObjects.add(renderer);
    }
    for (const animator of object.components?.MaterialPropertyBlockPositionAnimator ?? []) {
      if (!animator.enabled) continue;
      for (const rendererObject of rendererObjectsForMpbController(data, animator.Controller)) {
        controlledObjects.add(rendererObject);
      }
    }
    if (object.components?.VertexDisplacementFx?.some((fx) => fx.enabled) === true) {
      controlledObjects.add(index);
    }
  });
  return controlledObjects;
}

function collectLightEffects(data: EnvironmentData) {
  const byObject = new Map<number, BasicLightEffectData[]>();
  const byTarget = new Map<string, BasicLightEffectData[]>();
  for (const object of data.objects) {
    for (const effect of object.components?.BasicLightEffect ?? []) {
      if (!effect.enabled) continue;
      for (const entry of effect.lightEntries) {
        const key = referenceKey(entry);
        const targetEffects = byTarget.get(key);
        if (targetEffects === undefined) byTarget.set(key, [effect]);
        else targetEffects.push(effect);
        if (entry.component !== 'ParametricBloomFogLightController') continue;
        const effects = byObject.get(entry.obj);
        if (effects === undefined) byObject.set(entry.obj, [effect]);
        else effects.push(effect);
      }
    }
  }
  return { byObject, byTarget };
}

export function buildSwitches(
  data: EnvironmentData,
  nodes: Group[],
  objectShaderMaterials: ShaderMaterial[][],
  materialContext: EnvironmentMaterialContext,
) {
  function genericEventType(reference: ObjectReference) {
    if (reference.component !== 'GenericCallbackEventEffect') return undefined;
    const effect = data.objects[reference.obj]?.components?.GenericCallbackEventEffect?.[reference.componentIndex ?? 0];
    return effect?.enabled === true ? effect.ID : undefined;
  }

  const eventSwitches: EnvironmentEventSwitch[] = [];
  const boostSwitches: EnvironmentBoostSwitch[] = [];
  for (const object of data.objects) {
    for (const component of object.components?.GameObjectIntSwitch ?? []) {
      const eventType = genericEventType(component.Effect);
      if (!component.enabled || eventType === undefined) continue;
      const containers = component.GameObjectsValueContainers.map((container) => ({
        value: container.Value,
        targets: container.GameObjects.flatMap((reference) => nodes[reference.obj] ?? []),
      }));
      function apply(value: number) {
        for (const container of containers) {
          const visible = container.value === value;
          for (const target of container.targets) target.visible = visible;
        }
      }
      apply(component.DefaultValue);
      eventSwitches.push({
        eventType,
        defaultValue: component.DefaultValue,
        apply,
      });
    }
    for (const component of object.components?.TextureIntSwitch ?? []) {
      if (!component.enabled) continue;
      const materials = shaderMaterialsForMpbController(data, objectShaderMaterials, component.MpbController);
      const textures = new Map(component.Textures.map((texture) => [texture.Value, texture.Asset]));
      function apply(value: number) {
        const asset = textures.get(value) ?? textures.get(component.DefaultValue);
        if (asset === undefined) return;
        const texture = materialContext.textures?.get(asset);
        if (texture === undefined) return;
        for (const material of materials) {
          const uniform = material.uniforms[component.Property];
          if (uniform === undefined) material.uniforms[component.Property] = { value: texture };
          else uniform.value = texture;
        }
      }
      apply(component.DefaultValue);
      eventSwitches.push({
        eventType: component.EventType,
        defaultValue: component.DefaultValue,
        apply,
      });
    }
    for (const component of object.components?.GameObjectSwitch ?? []) {
      if (!component.enabled || component.Effect.component !== 'ColorBoostEffect') continue;
      const effect =
        data.objects[component.Effect.obj]?.components?.ColorBoostEffect?.[component.Effect.componentIndex ?? 0];
      if (effect?.enabled !== true) continue;
      const normal = component.NormalGameObjects.flatMap((reference) => nodes[reference.obj] ?? []);
      const boost = component.BoostGameObjects.flatMap((reference) => nodes[reference.obj] ?? []);
      function apply(boosted: boolean) {
        for (const target of normal) target.visible = !boosted;
        for (const target of boost) target.visible = boosted;
      }
      apply(false);
      boostSwitches.push({ apply });
    }
  }
  return { eventSwitches, boostSwitches };
}

export function buildEnvironmentScene(
  data: EnvironmentData,
  materialContext: EnvironmentMaterialContext,
  customEnvironment: boolean,
  chromaMaterialTrackNames?: ReadonlySet<string>,
): EnvironmentSceneBuild {
  const root = new Group();
  root.name = data.id;
  root.matrixAutoUpdate = false;
  root.updateMatrix();
  const lightEffects = collectLightEffects(data);
  const controlledObjects = controlledRendererObjects(data);
  const { excluded: nonInstancable, colorSetterProps, mpbFxProps, spriteLightObjects, boxLightObjects } = collectInstancingConstraints(data);
  const geometries = new Map(Object.entries(data.meshes).map(([name, mesh]) => [name, createGeometry(mesh)]));
  const materials = new Map<string, EnvironmentMaterialInstance>();
  for (const [name, materialData] of Object.entries(data.materials)) {
    const material = createEnvironmentMaterial(materialData, materialContext);
    if (material !== null) materials.set(name, material);
  }
  const materialInstances = new Set([...materials.values()].map((instance) => instance.material));
  const rendererMeshes = new Map<Object3D, Mesh>();
  const instancedVisibility = new Map<Object3D, { visible: boolean }>();
  const objectShaderMaterials: ShaderMaterial[][] = data.objects.map(() => []);
  const nodes = data.objects.map((object) => {
    const node = nodeFor(object);
    if (object.customEnvironmentOnly === true && !customEnvironment) node.visible = false;
    return node;
  });
  // "PlayersPlace" is consistently the *object* name Beat Saber environments use for this platform
  // (its mesh/material names vary — "PlayersPlaceMirror" etc. — but those belong to children, not
  // to this node itself), so matching on it directly is reliable across every stock environment.
  const playerPlatformNodes = data.objects.flatMap((object, index) => {
    const node = nodes[index];
    return object.name === 'PlayersPlace' && node !== undefined ? [node] : [];
  });
  const chromaMarkers = data.objects.flatMap((object, index) => {
    const marker = object.components?.ChromaIDMarker?.[0];
    const node = nodes[index];
    return marker?.enabled === true && node !== undefined ? [{ id: marker.ChromaID, node }] : [];
  });
  let removedNodes = new Set<Group>();
  const batchSources = new Map<
    string,
    {
      kind: InstancedBatchKind;
      name: string;
      geometry: BufferGeometry;
      baseInstance: EnvironmentMaterialInstance;
      materialData: EnvironmentMaterialData;
      layer: number | undefined;
      sources: InstancedSource[];
    }
  >();

  function resolveBatchKind(
    index: number,
    materialName: string | null | undefined,
    materialData: EnvironmentMaterialData | undefined,
    baseInstance: EnvironmentMaterialInstance | undefined,
  ): InstancedBatchKind | null {
    if (materialData === undefined || baseInstance === undefined || baseInstance.shader === undefined) return null;
    if (nonInstancable.has(index)) return null;
    if (materialName !== null && materialName !== undefined && chromaMaterialTrackNames?.has(materialName) === true) {
      return null;
    }
    if (materialData.family === 'stencil') return null;
    const baseMaterial = baseInstance.material;
    const props = colorSetterProps.get(index);
    const fxProps = mpbFxProps.get(index);
    const isSpriteLight = spriteLightObjects.has(index);
    const isBoxLight = boxLightObjects.has(index);
    if (materialData.shader === 'ChroMapper/Parametric Slice Billboard') {
      if (isBoxLight || fxProps !== undefined) return null;
      if (props !== undefined && (props.size !== 1 || !props.has('_Color'))) return null;
      return 'slice';
    }
    if (isSpriteLight) return null;
    if (materialData.family === 'lightTubeOpaque' || materialData.family === 'lightTubeTransparent') {
      if (fxProps !== undefined) return null;
      if (props !== undefined && (props.size !== 1 || !props.has('_Color'))) return null;
      return 'tube';
    }
    if (isBoxLight) return null;
    if (materialData.shader === 'Custom/CustomParticles' && materialData.family === 'customParticles') {
      if (props !== undefined && (props.size !== 1 || !props.has('_Color'))) return null;
      return 'particles';
    }
    if (
      materialData.shader === 'ChroMapper/Lit' &&
      !baseMaterial.transparent &&
      baseMaterial.depthWrite
    ) {
      if (fxProps?.has('_MaskStrength') === true) return null;
      if (!controlledObjects.has(index)) return 'lit-static';
      if (props === undefined && fxProps === undefined) return 'lit-static';
      if (props !== undefined && (props.size !== 1 || !props.has('_EmissionTexColor'))) return null;
      return 'lit-emissive';
    }
    return null;
  }

  nodes.forEach((node, index) => {
    const object = data.objects[index];
    if (object === undefined) return;
    const parent = object.parent < 0 ? root : nodes[object.parent];
    parent?.add(node);
    const geometry = object.mesh === undefined ? undefined : geometries.get(object.mesh);
    const materialName = object.materials?.length === 1 ? object.materials[0] : undefined;
    const materialData = materialName === null || materialName === undefined ? undefined : data.materials[materialName];
    const baseInstance = materialName === null || materialName === undefined ? undefined : materials.get(materialName);
    const batchKind = geometry !== undefined ? resolveBatchKind(index, materialName, materialData, baseInstance) : null;
    if (
      batchKind !== null &&
      geometry !== undefined &&
      materialName !== null &&
      materialName !== undefined &&
      materialData !== undefined &&
      baseInstance !== undefined
    ) {
      const layer = object.layer;
      const key = `${batchKind}:${object.mesh}:${materialName}:${String(layer)}`;
      const batch = batchSources.get(key);
      const source: InstancedSource = { index, node, visible: object.rendererEnabled !== false };
      if (batch === undefined) {
        batchSources.set(key, {
          kind: batchKind,
          name: object.name,
          geometry,
          baseInstance,
          materialData,
          layer,
          sources: [source],
        });
      } else {
        batch.sources.push(source);
      }
      return;
    }
    const rendererInstances = (object.materials ?? []).flatMap((name) => {
      if (name === null) return [];
      const material = materials.get(name);
      const matData = data.materials[name];
      if (material === undefined || matData === undefined) return [];
      if (!controlledObjects.has(index)) return [material];
      const instance = createEnvironmentMaterial(matData, materialContext);
      if (instance === null) return [];
      materialInstances.add(instance.material);
      return [instance];
    });
    const rendererMaterials = rendererInstances.map((instance) => instance.material);
    objectShaderMaterials[index] = rendererInstances.flatMap((instance) => instance.shader ?? []);
    if (geometry === undefined || rendererMaterials.length === 0) return;
    if (object.materials?.some((name) => name !== null && data.materials[name]?.shader === 'ChroMapper/Water Lit')) {
      ensureGeometryTangents(geometry);
    }
    const mesh = new Mesh(geometry, rendererMaterials.length === 1 ? rendererMaterials[0] : rendererMaterials);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    rendererMeshes.set(node, mesh);
    mesh.name = `${object.name}:renderer`;
    mesh.userData.environmentLayer = object.layer;
    mesh.visible = object.rendererEnabled !== false;
    const materialFamilies = object.materials?.flatMap((name) => (name === null ? [] : [data.materials[name]?.family]));
    if (materialFamilies?.includes('clouds')) {
      mesh.frustumCulled = false;
    }
    if (
      object.materials?.some(
        (name) => name !== null && data.materials[name]?.shader === 'ChroMapper/Parametric Slice Billboard',
      )
    ) {
      mesh.renderOrder = 1;
    }
    if (materialFamilies?.includes('stencil')) {
      mesh.renderOrder = -1;
    }
    if (object.components?.PlanarReflection !== undefined) mesh.layers.set(MAIN_ONLY_LAYER);
    node.add(mesh);
  });

  function createVirtualUniforms(kind: InstancedBatchKind, baseShader: ShaderMaterial): Record<string, { value: unknown }> {
    const base = baseShader.uniforms;
    if (kind === 'lit-emissive') {
      const col = base._EmissionTexColor?.value;
      return {
        _EmissionTexColor: { value: col instanceof Color ? col.clone() : new Color(0, 0, 0) },
        _EmissionTexColorAlpha: { value: typeof base._EmissionTexColorAlpha?.value === 'number' ? base._EmissionTexColorAlpha.value : 1 },
        _TimeOffset: { value: typeof base._TimeOffset?.value === 'number' ? base._TimeOffset.value : 0 },
      };
    }
    const col = base._Color?.value;
    const mult = typeof base._ColorMultiplier?.value === 'number' ? base._ColorMultiplier.value : 1;
    if (kind === 'particles') {
      return {
        _Color: { value: col instanceof Color ? col.clone() : new Color(1, 1, 1) },
        _ColorMultiplier: { value: mult },
        _TimeOffset: { value: typeof base._TimeOffset?.value === 'number' ? base._TimeOffset.value : 0 },
        _MaskStrength: { value: typeof base._MaskStrength?.value === 'number' ? base._MaskStrength.value : 1 },
      };
    }
    // kind === 'tube' | 'slice'
    const aw = base._AlphaWidth?.value;
    if (kind === 'tube') {
      return {
        _Color: { value: col instanceof Color ? col.clone() : new Color(1, 1, 1) },
        _ColorMultiplier: { value: mult },
        _AlphaWidth: { value: aw instanceof Vector4 ? aw.clone() : new Vector4(1, 1, 1, 1) },
      };
    }
    const sp = base._SizeParams?.value;
    return {
      _Color: { value: col instanceof Color ? col.clone() : new Color(1, 1, 1) },
      _ColorMultiplier: { value: mult },
      _AlphaWidth: { value: aw instanceof Vector4 ? aw.clone() : new Vector4(1, 1, 1, 1) },
      _SizeParams: { value: sp instanceof Vector4 ? sp.clone() : new Vector4(1, 1, 0.5, 0) },
    };
  }

  const instancedBatches: InstancedBatch[] = [];
  for (const batch of batchSources.values()) {
    if (batch.sources.length === 1) {
      for (const source of batch.sources) {
        let instance: EnvironmentMaterialInstance | null = batch.baseInstance;
        if (controlledObjects.has(source.index)) {
          instance = createEnvironmentMaterial(batch.materialData, materialContext);
          if (instance !== null) materialInstances.add(instance.material);
        }
        if (instance === null) continue;
        if (instance.shader !== undefined) objectShaderMaterials[source.index] = [instance.shader];
        const mesh = new Mesh(batch.geometry, instance.material);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        mesh.name = `${batch.name}:renderer`;
        mesh.userData.environmentLayer = batch.layer;
        mesh.visible = source.visible;
        if (batch.kind === 'slice') mesh.renderOrder = 1;
        rendererMeshes.set(source.node, mesh);
        source.node.add(mesh);
      }
      continue;
    }

    let batchMaterial: Material = batch.baseInstance.material;
    let batchShader: ShaderMaterial | undefined = batch.baseInstance.shader;
    if (batch.kind !== 'lit-static') {
      const dedicated = createEnvironmentMaterial(batch.materialData, materialContext);
      if (dedicated === null || dedicated.shader === undefined) continue;
      dedicated.shader.defines = { ...dedicated.shader.defines, USE_ENV_INSTANCING: 1 };
      materialInstances.add(dedicated.material);
      batchMaterial = dedicated.material;
      batchShader = dedicated.shader;
      for (const source of batch.sources) {
        const vu = createVirtualUniforms(batch.kind, batchShader);
        source.uniforms = vu;
        objectShaderMaterials[source.index] = [{ uniforms: vu } as unknown as ShaderMaterial];
        instancedVisibility.set(source.node, source);
      }
    } else if (batchShader !== undefined) {
      for (const source of batch.sources) {
        objectShaderMaterials[source.index] = [batchShader];
        instancedVisibility.set(source.node, source);
      }
    }

    const capacity = batch.sources.length;
    function createInstancedSlot(mirrored: boolean): InstancedSlot {
      const slotGeometry = batch.kind === 'lit-static' ? batch.geometry : batch.geometry.clone();
      let colorAttr: InstancedBufferAttribute | undefined;
      let alphaWidthAttr: InstancedBufferAttribute | undefined;
      let sizeParamsAttr: InstancedBufferAttribute | undefined;
      let fxAttr: InstancedBufferAttribute | undefined;
      if (batch.kind === 'lit-emissive') {
        colorAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        colorAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceEmission', colorAttr);
        fxAttr = new InstancedBufferAttribute(new Float32Array(capacity), 1);
        fxAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceTimeOffset', fxAttr);
      } else if (batch.kind === 'particles') {
        colorAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        colorAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceColor', colorAttr);
        fxAttr = new InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
        fxAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceFx', fxAttr);
      } else if (batch.kind === 'tube') {
        colorAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        colorAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceColor', colorAttr);
        alphaWidthAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        alphaWidthAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceAlphaWidth', alphaWidthAttr);
      } else if (batch.kind === 'slice') {
        colorAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        colorAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceColor', colorAttr);
        alphaWidthAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        alphaWidthAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceAlphaWidth', alphaWidthAttr);
        sizeParamsAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        sizeParamsAttr.setUsage(DynamicDrawUsage);
        slotGeometry.setAttribute('aInstanceSizeParams', sizeParamsAttr);
      }
      const mesh = new InstancedMesh(slotGeometry, batchMaterial, capacity);
      mesh.name = `${batch.name}:instances${mirrored ? ':mirrored' : ''}`;
      mesh.userData.environmentLayer = batch.layer;
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      if (batch.kind === 'slice') mesh.renderOrder = 1;
      if (mirrored) mesh.scale.x = -1;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      root.add(mesh);
      return { mesh, geometry: slotGeometry, colorAttr, alphaWidthAttr, sizeParamsAttr, fxAttr };
    }

    const particleZeroAlphaIsNoop =
      batchMaterial.blending === NormalBlending ||
      batchMaterial.blending === AdditiveBlending ||
      (batchMaterial.blending === CustomBlending &&
        batchMaterial.blendEquation === AddEquation &&
        (batchMaterial.blendDst === OneFactor || batchMaterial.blendDst === OneMinusSrcAlphaFactor));
    const cullOnZeroAlpha =
      batch.kind === 'slice' ||
      (batch.kind === 'tube' && batch.materialData.family === 'lightTubeTransparent') ||
      (batch.kind === 'particles' &&
        batchMaterial.transparent &&
        !batchMaterial.depthWrite &&
        particleZeroAlphaIsNoop &&
        batchShader?.defines.SECONDARY_COLOR === undefined);

    instancedBatches.push({
      kind: batch.kind,
      cullOnZeroAlpha,
      sources: batch.sources,
      regular: createInstancedSlot(false),
      mirrored: createInstancedSlot(true),
    });
  }

  function writeMatrixDirect(
    arr: Float32Array,
    dst: number,
    te: readonly number[],
    negateRow0: boolean,
  ): boolean {
    const o = dst * 16;
    const m0 = Math.fround(negateRow0 ? -te[0]! : te[0]!);
    const m1 = Math.fround(te[1]!);
    const m2 = Math.fround(te[2]!);
    const m3 = Math.fround(te[3]!);
    const m4 = Math.fround(negateRow0 ? -te[4]! : te[4]!);
    const m5 = Math.fround(te[5]!);
    const m6 = Math.fround(te[6]!);
    const m7 = Math.fround(te[7]!);
    const m8 = Math.fround(negateRow0 ? -te[8]! : te[8]!);
    const m9 = Math.fround(te[9]!);
    const m10 = Math.fround(te[10]!);
    const m11 = Math.fround(te[11]!);
    const m12 = Math.fround(negateRow0 ? -te[12]! : te[12]!);
    const m13 = Math.fround(te[13]!);
    const m14 = Math.fround(te[14]!);
    const m15 = Math.fround(te[15]!);
    if (
      arr[o] === m0 &&
      arr[o + 1] === m1 &&
      arr[o + 2] === m2 &&
      arr[o + 3] === m3 &&
      arr[o + 4] === m4 &&
      arr[o + 5] === m5 &&
      arr[o + 6] === m6 &&
      arr[o + 7] === m7 &&
      arr[o + 8] === m8 &&
      arr[o + 9] === m9 &&
      arr[o + 10] === m10 &&
      arr[o + 11] === m11 &&
      arr[o + 12] === m12 &&
      arr[o + 13] === m13 &&
      arr[o + 14] === m14 &&
      arr[o + 15] === m15
    ) {
      return false;
    }
    arr[o] = m0;
    arr[o + 1] = m1;
    arr[o + 2] = m2;
    arr[o + 3] = m3;
    arr[o + 4] = m4;
    arr[o + 5] = m5;
    arr[o + 6] = m6;
    arr[o + 7] = m7;
    arr[o + 8] = m8;
    arr[o + 9] = m9;
    arr[o + 10] = m10;
    arr[o + 11] = m11;
    arr[o + 12] = m12;
    arr[o + 13] = m13;
    arr[o + 14] = m14;
    arr[o + 15] = m15;
    return true;
  }

  function writeVec4Checked(arr: Float32Array, dst: number, x: number, y: number, z: number, w: number): boolean {
    const o = dst * 4;
    const fx = Math.fround(x);
    const fy = Math.fround(y);
    const fz = Math.fround(z);
    const fw = Math.fround(w);
    if (arr[o] === fx && arr[o + 1] === fy && arr[o + 2] === fz && arr[o + 3] === fw) return false;
    arr[o] = fx;
    arr[o + 1] = fy;
    arr[o + 2] = fz;
    arr[o + 3] = fw;
    return true;
  }

  function writeSlotAttributes(
    kind: InstancedBatchKind,
    slot: InstancedSlot,
    dst: number,
    uniforms: Record<string, { value: unknown }> | undefined,
  ): number {
    // Bitmask: 1=color, 2=alphaWidth, 4=sizeParams, 8=fx
    if (uniforms === undefined || slot.colorAttr === undefined) return 0;
    let dirty = 0;
    if (kind === 'lit-emissive') {
      const col = uniforms._EmissionTexColor?.value as Color | undefined;
      const alpha = (uniforms._EmissionTexColorAlpha?.value as number | undefined) ?? 1;
      if (writeVec4Checked(slot.colorAttr.array as Float32Array, dst, col?.r ?? 0, col?.g ?? 0, col?.b ?? 0, alpha)) {
        dirty |= 1;
      }
      if (slot.fxAttr !== undefined) {
        const tOff = Math.fround((uniforms._TimeOffset?.value as number | undefined) ?? 0);
        const fxArr = slot.fxAttr.array as Float32Array;
        if (fxArr[dst] !== tOff) {
          fxArr[dst] = tOff;
          dirty |= 8;
        }
      }
      return dirty;
    }
    const col = uniforms._Color?.value as Color | undefined;
    const mult = (uniforms._ColorMultiplier?.value as number | undefined) ?? 1;
    if (writeVec4Checked(slot.colorAttr.array as Float32Array, dst, col?.r ?? 1, col?.g ?? 1, col?.b ?? 1, mult)) {
      dirty |= 1;
    }
    if (kind === 'particles' && slot.fxAttr !== undefined) {
      const tOff = Math.fround((uniforms._TimeOffset?.value as number | undefined) ?? 0);
      const maskStr = Math.fround((uniforms._MaskStrength?.value as number | undefined) ?? 1);
      const fxArr = slot.fxAttr.array as Float32Array;
      const fo = dst * 2;
      if (fxArr[fo] !== tOff || fxArr[fo + 1] !== maskStr) {
        fxArr[fo] = tOff;
        fxArr[fo + 1] = maskStr;
        dirty |= 8;
      }
    }
    if ((kind === 'tube' || kind === 'slice') && slot.alphaWidthAttr !== undefined) {
      const aw = uniforms._AlphaWidth?.value as Vector4 | undefined;
      if (writeVec4Checked(slot.alphaWidthAttr.array as Float32Array, dst, aw?.x ?? 1, aw?.y ?? 1, aw?.z ?? 1, aw?.w ?? 1)) {
        dirty |= 2;
      }
    }
    if (kind === 'slice' && slot.sizeParamsAttr !== undefined) {
      const sp = uniforms._SizeParams?.value as Vector4 | undefined;
      if (writeVec4Checked(slot.sizeParamsAttr.array as Float32Array, dst, sp?.x ?? 1, sp?.y ?? 1, sp?.z ?? 0.5, sp?.w ?? 0)) {
        dirty |= 4;
      }
    }
    return dirty;
  }

  const rootInverse = new Matrix4();
  const relativeMatrix = new Matrix4();
  function syncInstancedMeshes(_camera?: Camera) {
    if (instancedBatches.length === 0) return;
    const re = root.matrixWorld.elements;
    const rootIsIdentity =
      re[0] === 1 && re[5] === 1 && re[10] === 1 && re[15] === 1 &&
      re[1] === 0 && re[2] === 0 && re[3] === 0 && re[4] === 0 &&
      re[6] === 0 && re[7] === 0 && re[8] === 0 && re[9] === 0 &&
      re[11] === 0 && re[12] === 0 && re[13] === 0 && re[14] === 0;
    if (!rootIsIdentity) rootInverse.copy(root.matrixWorld).invert();
    for (const batch of instancedBatches) {
      let regularCount = 0;
      let mirroredCount = 0;
      let regMatDirty = false;
      let mirMatDirty = false;
      let regAttrDirty = 0;
      let mirAttrDirty = 0;
      const regMatArr = batch.regular.mesh.instanceMatrix.array as Float32Array;
      const mirMatArr = batch.mirrored.mesh.instanceMatrix.array as Float32Array;
      const prevRegCount = batch.regular.mesh.count;
      const prevMirCount = batch.mirrored.mesh.count;
      for (const source of batch.sources) {
        if (!source.visible || !visibleInHierarchy(source.node)) continue;
        // Skip Chroma-parked objects well beyond the far clip plane (convention: -69420)
        const srcE = source.node.matrixWorld.elements;
        if (Math.abs(srcE[12]!) > 20000 || Math.abs(srcE[13]!) > 20000 || Math.abs(srcE[14]!) > 20000) continue;
        if (batch.cullOnZeroAlpha && source.uniforms !== undefined) {
          const mult = (source.uniforms._ColorMultiplier?.value as number | undefined) ?? 1;
          if (Math.abs(mult) <= 0.0001) continue;
          if (batch.kind === 'slice') {
            const sp = source.uniforms._SizeParams?.value as Vector4 | undefined;
            if (sp !== undefined && (sp.x <= 0.0001 || (sp.y <= 0.0001 && sp.w <= 0.0001))) continue;
          }
        }
        let te: readonly number[];
        if (rootIsIdentity) {
          te = srcE;
        } else {
          relativeMatrix.multiplyMatrices(rootInverse, source.node.matrixWorld);
          te = relativeMatrix.elements;
        }
        const det3 =
          te[0]! * (te[5]! * te[10]! - te[9]! * te[6]!) -
          te[4]! * (te[1]! * te[10]! - te[9]! * te[2]!) +
          te[8]! * (te[1]! * te[6]! - te[5]! * te[2]!);
        if (det3 < 0) {
          const dst = mirroredCount++;
          if (writeMatrixDirect(mirMatArr, dst, te, true)) mirMatDirty = true;
          mirAttrDirty |= writeSlotAttributes(batch.kind, batch.mirrored, dst, source.uniforms);
        } else {
          const dst = regularCount++;
          if (writeMatrixDirect(regMatArr, dst, te, false)) regMatDirty = true;
          regAttrDirty |= writeSlotAttributes(batch.kind, batch.regular, dst, source.uniforms);
        }
      }
      batch.regular.mesh.count = regularCount;
      batch.mirrored.mesh.count = mirroredCount;
      if (regularCount > 0) {
        if (regMatDirty || regularCount !== prevRegCount) batch.regular.mesh.instanceMatrix.needsUpdate = true;
        if ((regAttrDirty & 1) !== 0 && batch.regular.colorAttr !== undefined) batch.regular.colorAttr.needsUpdate = true;
        if ((regAttrDirty & 2) !== 0 && batch.regular.alphaWidthAttr !== undefined) batch.regular.alphaWidthAttr.needsUpdate = true;
        if ((regAttrDirty & 4) !== 0 && batch.regular.sizeParamsAttr !== undefined) batch.regular.sizeParamsAttr.needsUpdate = true;
        if ((regAttrDirty & 8) !== 0 && batch.regular.fxAttr !== undefined) batch.regular.fxAttr.needsUpdate = true;
      }
      if (mirroredCount > 0) {
        if (mirMatDirty || mirroredCount !== prevMirCount) batch.mirrored.mesh.instanceMatrix.needsUpdate = true;
        if ((mirAttrDirty & 1) !== 0 && batch.mirrored.colorAttr !== undefined) batch.mirrored.colorAttr.needsUpdate = true;
        if ((mirAttrDirty & 2) !== 0 && batch.mirrored.alphaWidthAttr !== undefined) batch.mirrored.alphaWidthAttr.needsUpdate = true;
        if ((mirAttrDirty & 4) !== 0 && batch.mirrored.sizeParamsAttr !== undefined) batch.mirrored.sizeParamsAttr.needsUpdate = true;
        if ((mirAttrDirty & 8) !== 0 && batch.mirrored.fxAttr !== undefined) batch.mirrored.fxAttr.needsUpdate = true;
      }
    }
  }
  function disposeInstancedMeshes() {
    for (const batch of instancedBatches) {
      batch.regular.mesh.dispose();
      batch.mirrored.mesh.dispose();
      if (batch.kind !== 'lit-static') {
        batch.regular.geometry.dispose();
        batch.mirrored.geometry.dispose();
      }
    }
  }

  buildEnvironmentParticleSystems(data.particleSystems ?? [], materialContext, root, geometries, materialInstances);

  for (const object of data.objects) {
    for (const setter of object.components?.MaterialPropertyBlockFloatSetter ?? []) {
      if (!setter.enabled) continue;
      for (const rendererObject of rendererObjectsForMpbController(data, setter.Controller)) {
        for (const material of objectShaderMaterials[rendererObject] ?? []) {
          for (const [property, value] of Object.entries(setter.Values)) {
            const uniform = material.uniforms[property];
            if (uniform === undefined) material.uniforms[property] = { value };
            else uniform.value = value;
          }
        }
      }
    }
  }

  const switches = buildSwitches(data, nodes, objectShaderMaterials, materialContext);
  root.updateMatrixWorld(true);
  const applyConstraints = createPositionConstraintApplicator(data, nodes);
  applyConstraints();
  root.updateMatrixWorld(true);
  syncInstancedMeshes();

  for (const object of data.objects) {
    for (const animator of object.components?.MaterialPropertyBlockPositionAnimator ?? []) {
      if (!animator.enabled) continue;
      const target = nodes[animator.TargetTransform.obj];
      if (target === undefined) continue;
      const targetNode = target;
      const value = new Vector4();
      const worldPosition = new Vector3();
      function update() {
        targetNode.getWorldPosition(worldPosition);
        value.set(worldPosition.x, worldPosition.y, worldPosition.z, 1);
      }
      update();
      for (const rendererObject of rendererObjectsForMpbController(data, animator.Controller)) {
        for (const material of objectShaderMaterials[rendererObject] ?? []) {
          material.uniforms[animator.Property] = { value };
          const beforeRender = material.onBeforeRender.bind(material);
          material.onBeforeRender = (...args) => {
            beforeRender(...args);
            update();
          };
        }
      }
    }
  }

  function applyChromaRemoval(ids: readonly string[]) {
    for (const node of removedNodes) node.visible = data.objects[nodes.indexOf(node)]?.active ?? true;
    removedNodes = new Set(
      chromaMarkers.filter((marker) => ids.some((id) => marker.id.includes(id))).map((marker) => marker.node),
    );
    for (const node of removedNodes) node.visible = false;
  }

  function enforceChromaRemoval() {
    for (const node of removedNodes) node.visible = false;
  }

  return {
    root,
    geometries,
    materialInstances,
    rendererMeshes,
    instancedVisibility,
    objectShaderMaterials,
    nodes,
    lightEffectsByObject: lightEffects.byObject,
    lightEffectsByTarget: lightEffects.byTarget,
    eventSwitches: switches.eventSwitches,
    boostSwitches: switches.boostSwitches,
    playerPlatformNodes,
    applyChromaRemoval,
    enforceChromaRemoval,
    applyConstraints,
    syncInstancedMeshes,
    disposeInstancedMeshes,
  };
}
