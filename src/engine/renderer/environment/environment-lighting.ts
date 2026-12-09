// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import { Color, ShaderMaterial, type Object3D } from 'three';

import { linearColor, shaderUniformValue } from '../materials/shared';
import { evaluateAnimationCurve } from './animation-curve';
import { referenceKey, rendererObjectsForMpbController } from './environment-component-utils';
import { backgroundGradientTransform, lightBindings, lightSegment } from './environment-light-runtime';
import type {
  EnvironmentBackgroundGradient,
  EnvironmentDirectionalLight,
  EnvironmentLightSegment,
  EnvironmentMaterialLight,
} from './environment-runtime';
import type { EnvironmentSceneBuild } from './environment-scene-builder';
import type { EnvironmentMaterialContext } from './materials/material-context';
import type { BackgroundGradientData, EnvironmentData, ObjectReference } from './types';


export interface EnvironmentParametricTarget {
  node: Object3D;
  segments: EnvironmentLightSegment[];
  materialLights: EnvironmentMaterialLight[];
  matrixTargets: Object3D[];
  startAlpha: number;
  endAlpha: number;
  setLength: (length: number, collisionLength?: number, startAlpha?: number) => void;
}

export interface EnvironmentLighting {
  directionalLights: EnvironmentDirectionalLight[];
  lightSegments: EnvironmentLightSegment[];
  materialLights: EnvironmentMaterialLight[];
  parametricTargets: Map<string, EnvironmentParametricTarget>;
  backgroundGradient: EnvironmentBackgroundGradient | null;
}

const SKY_GRADIENT_WIDTH = 128;

function evaluateGradientColor(elements: BackgroundGradientData['Elements'], t: number) {
  const first = elements[0];
  const last = elements[elements.length - 1];
  if (first === undefined || last === undefined) return [0, 0, 0, 0];
  if (t <= first.startT) return first.color;
  if (t >= last.startT) return last.color;
  for (let index = elements.length - 2; index >= 0; index--) {
    const element = elements[index];
    const next = elements[index + 1];
    if (element === undefined || next === undefined || t < element.startT) continue;
    const span = Math.max(next.startT - element.startT, 1e-6);
    const factor = Math.pow(Math.min(Math.max((t - element.startT) / span, 0), 1), element.exp);
    return element.color.map((value, channel) => value + ((next.color[channel] ?? 0) - value) * factor);
  }
  return last.color;
}

function buildGradientRamp(elements: BackgroundGradientData['Elements']) {
  const ramp = new Uint8Array(SKY_GRADIENT_WIDTH * 4);
  for (let pixel = 0; pixel < SKY_GRADIENT_WIDTH; pixel++) {
    const color = evaluateGradientColor(elements, pixel / (SKY_GRADIENT_WIDTH - 1));
    for (let channel = 0; channel < 4; channel++) {
      ramp[pixel * 4 + channel] = Math.round(Math.min(Math.max(color[channel] ?? 0, 0), 1) * 255);
    }
  }
  return ramp;
}

function objectActiveInHierarchy(data: EnvironmentData, index: number) {
  let current = index;
  let steps = data.objects.length;
  while (steps-- > 0) {
    const object = data.objects[current];
    if (!object?.active) return false;
    if (object.parent < 0) return true;
    current = object.parent;
  }
  return false;
}

export function buildBackgroundGradient(data: EnvironmentData): EnvironmentBackgroundGradient | null {
  for (const [index, object] of data.objects.entries()) {
    for (const gradient of object.components?.BackgroundGradient ?? []) {
      if (!gradient.enabled || gradient.ExecutionTime !== 2 || gradient.Elements.length < 2) continue;
      if (!objectActiveInHierarchy(data, index)) continue;
      return { ramp: buildGradientRamp(gradient.Elements), tint: gradient.TintColor };
    }
  }
  return null;
}

function buildDirectionalLights(data: EnvironmentData, scene: EnvironmentSceneBuild) {
  const directionalLights: EnvironmentDirectionalLight[] = [];
  data.objects.forEach((object, index) => {
    for (const light of object.components?.DirectionalLight ?? []) {
      if (!light.enabled) continue;
      const controller = (object.components?.DirectionalLightsController ?? []).find(
        (candidate) => candidate.enabled && candidate.Light.obj === index,
      );
      const inputs = (controller?.LightIntensityData ?? []).flatMap((reference) => {
        if (reference.component !== 'LightIntensityController') return [];
        const input =
          data.objects[reference.obj]?.components?.LightIntensityController?.[reference.componentIndex ?? 0];
        if (!input?.enabled) return [];
        const effects = scene.lightEffectsByTarget.get(referenceKey(reference)) ?? [];
        return lightBindings(effects, input.ID).map((binding) => ({
          binding,
          intensity: input.Intensity ?? 1,
        }));
      });
      // (a light of a GLS group — its address is the group and the element — is read from the group's own sampling)
      const glsInputs = (controller?.LightIntensityData ?? []).flatMap((reference) => {
        if (reference.component !== 'LightIntensityController') return [];
        const input =
          data.objects[reference.obj]?.components?.LightIntensityController?.[reference.componentIndex ?? 0];
        if (!input?.enabled) return [];
        return [{ key: referenceKey(reference), intensity: input.Intensity ?? 1 }];
      });
      directionalLights.push({
        glsInputs,
        node: scene.nodes[index] ?? scene.root,
        color: [light.Color[0], light.Color[1], light.Color[2]],
        intensity: light.Intensity,
        controllerIntensity: controller?.Intensity ?? 1,
        radius: light.Radius,
        maxIntensity: controller?.MaxIntensity ?? 1,
        multiplyColorByAlpha: controller?.MultiplyColorByAlpha !== 0,
        mixType: controller?.MixType ?? 0,
        inputs,
      });
    }
  });
  return directionalLights;
}

function addBackgroundGradients(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  materialLights: EnvironmentMaterialLight[],
): EnvironmentBackgroundGradient | null {
  let controlledGradient: EnvironmentBackgroundGradient | null = null;
  data.objects.forEach((object, objectIndex) => {
    object.components?.BackgroundGradientController?.forEach((controller, componentIndex) => {
      if (!controller.enabled || controller.Elements.length < 2) return;
      // Route the lit sky gradient into BloomfogPipeline's _BloomPrePassTexture (just like Beat
      // Saber's BloomPrePassBackgroundColorsGradient) so both the skybox and height/distance fog
      // sample the exact same background color and fogged objects vanish seamlessly into it.
      const liveTint: Color = linearColor([
        controller.TintColor[0],
        controller.TintColor[1],
        controller.TintColor[2],
      ]);
      const tintCarrier = {
        uniforms: {
          _TintColor: { value: liveTint },
          _TintColorAlpha: { value: controller.TintColor[3] },
        },
      } as unknown as ShaderMaterial;
      const reference: ObjectReference = {
        obj: objectIndex,
        component: 'BackgroundGradientController',
        componentIndex,
      };
      const effects = scene.lightEffectsByTarget.get(referenceKey(reference)) ?? [];
      materialLights.push({
        materials: [tintCarrier],
        bindings: lightBindings(effects, controller.ID),
        intensityMultiplier: 1,
        colorProperty: '_TintColor',
        transform: backgroundGradientTransform(controller),
      });
      if (controlledGradient === null) {
        controlledGradient = {
          ramp: buildGradientRamp(controller.Elements),
          tint: controller.TintColor,
          liveTint,
          node: scene.nodes[objectIndex],
        };
      }
    });
  });
  return controlledGradient;
}

function addParametricLights(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  lightSegments: EnvironmentLightSegment[],
  materialLights: EnvironmentMaterialLight[],
) {
  const parametricTargets = new Map<string, EnvironmentParametricTarget>();
  const reflectionLights = new Set(
    data.objects.flatMap((object) =>
      (object.components?.LightReflection ?? []).flatMap((reflection) =>
        reflection.ParametricLightReflection.map((bounce) => bounce.Light.obj),
      ),
    ),
  );
  data.objects.forEach((object, index) => {
    const node = scene.nodes[index];
    if (node === undefined || (!object.active && !reflectionLights.has(index))) return;
    for (const [controllerIndex, controller] of (
      object.components?.ParametricBloomFogLightController ?? []
    ).entries()) {
      if (!controller.enabled) continue;
      const bindings =
        scene.lightEffectsByTarget.get(
          referenceKey({
            obj: index,
            component: 'ParametricBloomFogLightController',
            componentIndex: controllerIndex,
          }),
        ) ?? [];
      const segment = lightSegment(controller, node, data, bindings);
      lightSegments.push(segment);
      const lengthSetters: ((length: number, collisionLength: number, startAlpha: number) => void)[] = [];
      function setLength(
        length: number,
        collisionLength = Number.POSITIVE_INFINITY,
        startAlpha = controller.StartAlpha,
      ) {
        for (const setter of lengthSetters) setter(length, collisionLength, startAlpha);
      }
      const bindingTarget: EnvironmentParametricTarget = {
        node,
        segments: [segment],
        materialLights: [],
        matrixTargets: [],
        startAlpha: controller.StartAlpha,
        endAlpha: controller.EndAlpha,
        setLength,
      };
      parametricTargets.set(
        `${String(index)}:ParametricBloomFogLightController:${String(controllerIndex)}`,
        bindingTarget,
      );
      const targets: ['box' | 'sprite', ObjectReference | null, number][] = [
        ['box', controller.BoxLight, controller.ColorAlphaMultiplier],
        ['sprite', controller.SpriteLight, controller.ColorAlphaMultiplier * controller.FakeBloomIntensityMultiplier],
      ];
      for (const [kind, target, intensityMultiplier] of targets) {
        if (target === null) continue;
        const targetNode = scene.nodes[target.obj];
        const targetMaterials = scene.objectShaderMaterials[target.obj] ?? [];
        if (targetNode === undefined || targetMaterials.length === 0) continue;
        const childComponents = data.objects[target.obj]?.components;
        const box = kind === 'box' ? childComponents?.ParametricBoxLight?.[target.componentIndex ?? 0] : undefined;
        const sprite =
          kind === 'sprite' ? childComponents?.ParametricSpriteLight?.[target.componentIndex ?? 0] : undefined;
        const lightNode = targetNode;
        let lightTransform: Object3D = lightNode;
        while (lightTransform.parent?.name.startsWith('__chroma_track_') === true) {
          lightTransform = lightTransform.parent;
        }
        const controllerNode = node;
        if (sprite !== undefined) {
          lightNode.traverse((child) => {
            const mesh = scene.rendererMeshes.get(child);
            if (mesh !== undefined) mesh.frustumCulled = false;
          });
        }
        const renderer = scene.rendererMeshes.get(lightNode) ?? scene.instancedVisibility.get(lightNode);
        const initialRendererVisible = renderer?.visible ?? true;
        let currentAlpha = 1;
        let currentLength = controller.Length;
        let currentCollisionLength = Number.POSITIVE_INFINITY;
        let currentStartAlpha = controller.StartAlpha;
        if (box !== undefined && box.UpdateTransform !== 0) bindingTarget.matrixTargets.push(lightTransform);
        function applyAlpha(alpha: number) {
          currentAlpha = alpha;
          // (as the game's ParametricBloomFogLightController: only DisableRenderersOnZeroAlpha takes
          // the renderer away — a dark opaque light is still there, an unlit bar or tube in the fog,
          // not gone; the opaque shader draws it so at no emission)
          if (renderer !== undefined) {
            renderer.visible = initialRendererVisible && (controller.DisableRenderersOnZeroAlpha === 0 || alpha > 0.01);
          }
          const lengthFactor =
            controller.MultiplyLengthByAlpha === 0 ? 1 : evaluateAnimationCurve(controller.AlphaToLengthCurve, alpha);
          let widthFactor = 1;
          if (controller.ThickenWithDistance !== 0) {
            const range = controller.MaxDistance - controller.MinDistance;
            const worldZ = controllerNode.matrixWorld.elements[14];
            const distance = range === 0 ? 0 : Math.min(Math.max((worldZ - controller.MinDistance) / range, 0), 1);
            const thickening = evaluateAnimationCurve(controller.ThickenCurve, distance);
            widthFactor =
              controller.MinWidthMultiplier +
              (controller.MaxWidthMultiplier - controller.MinWidthMultiplier) * thickening;
          }
          if (box !== undefined) {
            const width = controller.Width * widthFactor;
            const fullHeight =
              controller.OverrideChildrenLength === 0
                ? box.Height
                : (currentLength + (controller.AddWidthToLength === 0 ? 0 : controller.Width)) * lengthFactor;
            const height = Math.min(fullHeight, currentCollisionLength);
            if (box.UpdateTransform !== 0) {
              const sx = width * 0.5;
              const sy = height * 0.5;
              const py = (0.5 - controller.Center) * height;
              if (
                lightTransform.scale.x !== sx ||
                lightTransform.scale.y !== sy ||
                lightTransform.scale.z !== sx ||
                lightTransform.position.x !== 0 ||
                lightTransform.position.y !== py ||
                lightTransform.position.z !== 0
              ) {
                lightTransform.scale.set(sx, sy, sx);
                lightTransform.position.set(0, py, 0);
                lightTransform.updateMatrix();
              }
            }
            const alphaStart = controller.OverrideChildrenAlpha === 0 ? box.AlphaStart : currentStartAlpha;
            const alphaEnd = controller.OverrideChildrenAlpha === 0 ? box.AlphaEnd : controller.EndAlpha;
            const clippedAlphaEnd =
              alphaStart + (alphaEnd - alphaStart) * (fullHeight <= 0 ? 1 : Math.min(height / fullHeight, 1));
            for (const material of targetMaterials) {
              const alphaWidth = shaderUniformValue(material, '_AlphaWidth');
              alphaWidth?.set(
                alphaStart,
                clippedAlphaEnd,
                controller.OverrideChildrenWidth === 0 ? box.WidthStart : controller.StartWidth,
                controller.OverrideChildrenWidth === 0 ? box.WidthEnd : controller.EndWidth,
              );
            }
          }
          if (sprite !== undefined) {
            const width = controller.Width * controller.BakedGlowWidthScale * widthFactor;
            const fullLength =
              controller.OverrideChildrenLength === 0
                ? sprite.Length
                : (currentLength + (controller.AddWidthToLength === 0 ? 0 : width)) * lengthFactor;
            const length = Math.min(fullLength, currentCollisionLength);
            const alphaStart = controller.OverrideChildrenAlpha === 0 ? sprite.AlphaStart : currentStartAlpha;
            const alphaEnd = controller.OverrideChildrenAlpha === 0 ? sprite.AlphaEnd : controller.EndAlpha;
            const clippedAlphaEnd =
              alphaStart + (alphaEnd - alphaStart) * (fullLength <= 0 ? 1 : Math.min(length / fullLength, 1));
            for (const material of targetMaterials) {
              const alphaWidth = shaderUniformValue(material, '_AlphaWidth');
              alphaWidth?.set(
                alphaStart,
                clippedAlphaEnd,
                controller.OverrideChildrenWidth === 0 ? sprite.WidthStart : controller.StartWidth,
                controller.OverrideChildrenWidth === 0 ? sprite.WidthEnd : controller.EndWidth,
              );
              const size = shaderUniformValue(material, '_SizeParams');
              size?.set(width * sprite.WidthMultiplier, length, controller.Center, width * 2 * sprite.WidthMultiplier);
            }
          }
        }
        lengthSetters.push((length, collisionLength, startAlpha) => {
          currentLength = Math.max(length, 0);
          currentCollisionLength = Math.max(collisionLength, 0);
          currentStartAlpha = startAlpha;
          applyAlpha(currentAlpha);
        });
        const materialLight: EnvironmentMaterialLight = {
          materials: targetMaterials,
          bindings: lightBindings(bindings, controller.ID),
          intensityMultiplier,
          minimumAlpha: controller.MinAlpha,
          applyAlpha,
        };
        applyAlpha(1);
        materialLights.push(materialLight);
        bindingTarget.materialLights.push(materialLight);
      }
    }
  });
  return parametricTargets;
}

function addRectangleFakeGlowLights(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  materialLights: EnvironmentMaterialLight[],
) {
  data.objects.forEach((object, index) => {
    for (const [controllerIndex, controller] of (object.components?.RectangleFakeGlowLightController ?? []).entries()) {
      if (!controller.enabled) continue;
      const targets = rendererObjectsForMpbController(data, controller.MpbController);
      const targetMaterials = targets.flatMap((target) => scene.objectShaderMaterials[target] ?? []);
      if (targetMaterials.length === 0) continue;
      const sizeParams: [number, number, number, number] = [
        controller.Size[0] * 0.5,
        controller.Size[1] * 0.5,
        1,
        controller.EdgeSize * 0.5,
      ];
      for (const material of targetMaterials) {
        shaderUniformValue(material, '_SizeParams')?.fromArray(sizeParams);
      }
      const effects =
        scene.lightEffectsByTarget.get(
          referenceKey({
            obj: index,
            component: 'RectangleFakeGlowLightController',
            componentIndex: controllerIndex,
          }),
        ) ?? [];
      materialLights.push({
        materials: targetMaterials,
        bindings: lightBindings(effects, controller.ID),
        intensityMultiplier: controller.AlphaMultiplier,
        minimumAlpha: controller.MinAlpha,
      });
    }
  });
}

function addCombinedMaterialLights(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  materialLights: EnvironmentMaterialLight[],
) {
  data.objects.forEach((object, objectIndex) => {
    for (const controller of object.components?.MaterialLightsController ?? []) {
      if (!controller.enabled) continue;
      const rendererIndex = controller.MeshRenderer?.obj ?? objectIndex;
      const materials = scene.objectShaderMaterials[rendererIndex] ?? [];
      if (materials.length === 0) continue;
      const inputs = controller.LightIntensityData.flatMap((reference) => {
        if (reference.component !== 'LightIntensityController') return [];
        const input =
          data.objects[reference.obj]?.components?.LightIntensityController?.[reference.componentIndex ?? 0];
        if (input?.enabled !== true) return [];
        const effects = scene.lightEffectsByTarget.get(referenceKey(reference)) ?? [];
        if (effects.length === 0) return [];
        return [
          {
            bindings: lightBindings(effects, input.ID),
            intensity: input.Intensity ?? 1,
          },
        ];
      });
      if (inputs.length === 0) continue;
      materialLights.push({
        materials,
        bindings: [],
        intensityMultiplier: 1,
        node: scene.nodes[rendererIndex],
        colorProperty: controller.ColorProperty,
        combined: {
          inputs,
          intensity: controller.Intensity,
          maxIntensity: controller.MaxIntensity,
          multiplyColorByAlpha: controller.MultiplyColorByAlpha !== 0,
          mixType: controller.MixType,
          setAlphaOnly: controller.SetAlphaOnly !== 0,
          alphaIntoColor: controller.AlphaIntoColor !== 0,
          setColorOnly: controller.SetColorOnly !== 0,
        },
      });
    }
  });
}

export function buildEnvironmentLighting(
  data: EnvironmentData,
  _materialContext: EnvironmentMaterialContext,
  scene: EnvironmentSceneBuild,
): EnvironmentLighting {
  const lightSegments: EnvironmentLightSegment[] = [];
  const materialLights: EnvironmentMaterialLight[] = [];
  const controlledGradient = addBackgroundGradients(data, scene, materialLights);
  const parametricTargets = addParametricLights(data, scene, lightSegments, materialLights);
  addRectangleFakeGlowLights(data, scene, materialLights);
  addCombinedMaterialLights(data, scene, materialLights);
  return {
    directionalLights: buildDirectionalLights(data, scene),
    lightSegments,
    materialLights,
    parametricTargets,
    backgroundGradient: controlledGradient ?? buildBackgroundGradient(data),
  };
}
