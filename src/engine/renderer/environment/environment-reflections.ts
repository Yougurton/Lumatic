// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import {
  Box3,
  BoxGeometry,
  Color,
  DoubleSide,
  Matrix3,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Object3D,
  type ShaderMaterial,
} from 'three';

import { shaderColorUniform } from '../materials/shared';
import { evaluateAnimationCurve, type AnimationCurveData } from './animation-curve';
import { referenceKey } from './environment-component-utils';
import type { EnvironmentLighting, EnvironmentParametricTarget } from './environment-lighting';
import type { EnvironmentLightSegment } from './environment-runtime';
import type { EnvironmentSceneBuild } from './environment-scene-builder';
import type { EnvironmentData, ObjectReference, ReflectedLightData } from './types';

const LOCAL_UP = new Vector3(0, 1, 0);
const LOCAL_FORWARD = new Vector3(0, 0, 1);
const RAY_EPSILON = 0.001;
const inverseParent = new Matrix4();
const localPosition = new Vector3();
const localDirection = new Vector3();
const worldAxisScale = new Vector3();

interface ReflectionCollider {
  mesh: Mesh;
  node: Object3D;
  reflective: boolean;
  localBox: Box3;
  worldBox: Box3;
  lastMatrix: Float64Array;
  lastVisible: boolean;
  hasMatrix: boolean;
}

interface ReflectionLight {
  target: EnvironmentParametricTarget;
  outputIndex: number;
  hitPointNode: Object3D;
  hitPointTransform: Object3D;
  hitPointMaterials: ShaderMaterial[];
  hitPointCurve: AnimationCurveData;
  showHitPoint: boolean;
}

interface CachedBounceState {
  active: boolean;
  origin: Vector3;
  direction: Vector3;
  bounceMaximum: number;
  bounceLength: number;
  hit: ReflectionHit | undefined;
}

interface ReflectionSource {
  main: ReflectionLight;
  bounces: ReflectionLight[];
  cacheValid: boolean;
  cachedColliderRev: number;
  cachedMaxLength: number;
  cachedMatrix: Float64Array;
  cachedMainHit: ReflectionHit | undefined;
  cachedMainLength: number;
  cachedBounces: CachedBounceState[];
}

function matrixEqual(a: Float64Array, b: readonly number[]) {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function copyMatrix16(dst: Float64Array, src: readonly number[]) {
  for (let i = 0; i < 16; i++) dst[i] = src[i]!;
}

interface ReflectionHit {
  distance: number;
  point: Vector3;
  normal: Vector3;
  reflective: boolean;
}

function buildReflectionColliders(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  collisionMaterial: MeshBasicMaterial,
  ownedGeometries: BufferGeometry[],
) {
  const colliders: ReflectionCollider[] = [];
  const explicitColliders = new Set<string>();
  const registeredColliders = new Map<string, boolean>();
  for (const object of data.objects) {
    for (const collider of object.components?.ColliderFx ?? []) {
      if (collider.enabled) registeredColliders.set(referenceKey(collider.Collider), collider.Value > 0);
    }
  }

  function addCollider(geometry: BufferGeometry | undefined, node: Object3D | undefined, reflective: boolean) {
    if (geometry === undefined || node === undefined) return;
    if (geometry.boundingBox === null) geometry.computeBoundingBox();
    const localBox = geometry.boundingBox !== null ? geometry.boundingBox.clone() : new Box3();
    const mesh = new Mesh(geometry, collisionMaterial);
    mesh.matrixAutoUpdate = false;
    colliders.push({
      mesh,
      node,
      reflective,
      localBox,
      worldBox: new Box3(),
      lastMatrix: new Float64Array(16),
      lastVisible: false,
      hasMatrix: false,
    });
  }

  for (const [objectIndex, object] of data.objects.entries()) {
    for (const [componentIndex, boxCollider] of (object.components?.BoxCollider ?? []).entries()) {
      const reference: ObjectReference = { obj: objectIndex, component: 'BoxCollider', componentIndex };
      const key = referenceKey(reference);
      explicitColliders.add(key);
      if (!boxCollider.enabled) continue;
      const geometry = new BoxGeometry(...boxCollider.Size);
      geometry.translate(...boxCollider.Center);
      ownedGeometries.push(geometry);
      addCollider(geometry, scene.nodes[objectIndex], registeredColliders.get(key) ?? false);
    }
    for (const sphereCollider of object.components?.SphereCollider ?? []) {
      // (Coldplay's spheres: what its lasers stop at)
      if (!sphereCollider.enabled) continue;
      const geometry = new SphereGeometry(sphereCollider.Radius, 16, 12);
      geometry.translate(...sphereCollider.Center);
      ownedGeometries.push(geometry);
      addCollider(geometry, scene.nodes[objectIndex], false);
    }
    for (const [componentIndex, meshCollider] of (object.components?.MeshCollider ?? []).entries()) {
      const reference: ObjectReference = { obj: objectIndex, component: 'MeshCollider', componentIndex };
      const key = referenceKey(reference);
      explicitColliders.add(key);
      if (!meshCollider.enabled) continue;
      addCollider(
        scene.geometries.get(meshCollider.Mesh),
        scene.nodes[objectIndex],
        registeredColliders.get(key) ?? false,
      );
    }
  }

  for (const object of data.objects) {
    for (const collider of object.components?.ColliderFx ?? []) {
      if (!collider.enabled || explicitColliders.has(referenceKey(collider.Collider))) continue;
      const target = data.objects[collider.Collider.obj];
      const geometry = target?.mesh === undefined ? undefined : scene.geometries.get(target.mesh);
      addCollider(geometry, scene.nodes[collider.Collider.obj], collider.Value > 0);
    }
  }
  return colliders;
}

function worldVisible(node: Object3D) {
  let current: Object3D | null = node;
  while (current !== null) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

function setWorldTransform(node: Object3D, position: Vector3, localAxis: Vector3, worldDirection: Vector3) {
  localPosition.copy(position);
  localDirection.copy(worldDirection);
  if (node.parent !== null) {
    inverseParent.copy(node.parent.matrixWorld).invert();
    localPosition.applyMatrix4(inverseParent);
    localDirection.transformDirection(inverseParent);
  }
  node.position.copy(localPosition);
  node.quaternion.setFromUnitVectors(localAxis, localDirection.normalize());
  node.updateMatrix();
}

function setSegmentLength(segment: EnvironmentLightSegment, length: number) {
  const clippedLength = Math.max(length, 0);
  segment.localStart[1] = -clippedLength * segment.center;
  segment.localEnd[1] = clippedLength * (1 - segment.center);
}

function setReflectedSegment(
  light: ReflectionLight,
  segment: EnvironmentLightSegment,
  length: number,
  collisionLength: number,
  startAlpha: number,
  changedNodes: Set<Object3D>,
) {
  const clippedLength = Math.min(collisionLength, length);
  const lengthFactor = segment.multiplyLengthByAlpha
    ? evaluateAnimationCurve(segment.alphaToLengthCurve, segment.alpha)
    : 1;
  const bloomLengthFactor = segment.multiplyLengthByAlpha
    ? evaluateAnimationCurve(segment.alphaToBloomLengthCurve, segment.alpha)
    : 1;
  setSegmentLength(segment, clippedLength * bloomLengthFactor);
  segment.startAlpha = startAlpha;
  segment.endAlpha =
    (startAlpha + (light.target.endAlpha - startAlpha) * (length <= 0 ? 1 : Math.min(clippedLength / length, 1))) *
    lengthFactor;
  light.target.setLength(length, collisionLength, startAlpha);
  for (const target of light.target.matrixTargets) changedNodes.add(target);
}

function updateChangedSubtrees(changedNodes: Set<Object3D>) {
  for (const node of changedNodes) {
    let ancestor = node.parent;
    while (ancestor !== null && !changedNodes.has(ancestor)) ancestor = ancestor.parent;
    if (ancestor === null) node.updateMatrixWorld(true);
  }
}

function buildReflectionLight(
  scene: EnvironmentSceneBuild,
  lighting: EnvironmentLighting,
  reflected: ReflectedLightData,
) {
  const target = lighting.parametricTargets.get(referenceKey(reflected.Light));
  const segment = target?.segments[0];
  if (target === undefined || segment === undefined) return undefined;
  const outputIndex = lighting.lightSegments.indexOf(segment);
  const hitPointNode = scene.nodes[reflected.HitPointGameObject.obj];
  const hitPointTransform = scene.nodes[reflected.HitPointTransform.obj];
  if (outputIndex < 0 || hitPointNode === undefined || hitPointTransform === undefined) return undefined;
  hitPointNode.visible = false;
  return {
    target,
    outputIndex,
    hitPointNode,
    hitPointTransform,
    hitPointMaterials: scene.objectShaderMaterials[reflected.HitPointGameObject.obj] ?? [],
    hitPointCurve: reflected.HitPointDistanceToAlphaCurve,
    showHitPoint: reflected.ShowHitPoint !== 0,
  };
}

function buildReflectionSources(data: EnvironmentData, scene: EnvironmentSceneBuild, lighting: EnvironmentLighting) {
  const sources: ReflectionSource[] = [];
  for (const object of data.objects) {
    for (const reflection of object.components?.LightReflection ?? []) {
      if (!reflection.enabled) continue;
      const main = buildReflectionLight(scene, lighting, reflection.MainParametricLight);
      if (main === undefined) continue;
      const bounces: ReflectionLight[] = [];
      for (const bounce of reflection.ParametricLightReflection) {
        const light = buildReflectionLight(scene, lighting, bounce);
        if (light === undefined) continue;
        light.target.node.visible = false;
        bounces.push(light);
      }
      sources.push({
        main,
        bounces,
        cacheValid: false,
        cachedColliderRev: -1,
        cachedMaxLength: -1,
        cachedMatrix: new Float64Array(16),
        cachedMainHit: undefined,
        cachedMainLength: 0,
        cachedBounces: bounces.map(() => ({
          active: false,
          origin: new Vector3(),
          direction: new Vector3(),
          bounceMaximum: 0,
          bounceLength: 0,
          hit: undefined,
        })),
      });
    }
  }
  return sources;
}

function setHitPoint(
  light: ReflectionLight,
  hit: ReflectionHit | undefined,
  maximumDistance: number,
  segment: EnvironmentLightSegment,
  color: Color,
  changedNodes: Set<Object3D>,
) {
  light.hitPointNode.visible = light.showHitPoint && hit !== undefined;
  if (!light.hitPointNode.visible || hit === undefined) return;
  setWorldTransform(light.hitPointTransform, hit.point, LOCAL_FORWARD, hit.normal);
  changedNodes.add(light.hitPointTransform);
  const distance = maximumDistance <= 0 ? 1 : Math.min(Math.max(hit.distance / maximumDistance, 0), 1);
  const intensity = Math.max(evaluateAnimationCurve(light.hitPointCurve, distance), 0) * segment.alpha;
  color.setRGB(...segment.color).convertSRGBToLinear();
  for (const material of light.hitPointMaterials) {
    shaderColorUniform(material, '_Color')?.copy(color);
    const multiplier = material.uniforms._ColorMultiplier;
    if (multiplier !== undefined) multiplier.value = intensity;
  }
}

export function buildEnvironmentReflections(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  lighting: EnvironmentLighting,
) {
  const sources = buildReflectionSources(data, scene, lighting);
  if (sources.length === 0) return { apply: () => undefined, dispose: () => undefined };

  const collisionMaterial = new MeshBasicMaterial({ side: DoubleSide });
  const ownedGeometries: BufferGeometry[] = [];
  const colliders = buildReflectionColliders(data, scene, collisionMaterial, ownedGeometries);

  const raycaster = new Raycaster();
  raycaster.near = RAY_EPSILON;
  const activeColliders: ReflectionCollider[] = [];
  const candidateMeshes: Mesh[] = [];
  const colliderByMesh = new Map(colliders.map((collider) => [collider.mesh, collider]));
  const normalMatrix = new Matrix3();
  const origin = new Vector3();
  const direction = new Vector3();
  const reflectedDirection = new Vector3();
  const bounceRayOrigin = new Vector3();
  const boxHitPoint = new Vector3();
  const hitColor = new Color();
  const changedNodes = new Set<Object3D>();
  let colliderRevision = 0;

  function trace(rayOrigin: Vector3, rayDirection: Vector3, maximumDistance: number): ReflectionHit | undefined {
    raycaster.far = maximumDistance;
    raycaster.set(rayOrigin, rayDirection);
    const maxDistSq = maximumDistance * maximumDistance;
    candidateMeshes.length = 0;
    for (const collider of activeColliders) {
      const hitPt = raycaster.ray.intersectBox(collider.worldBox, boxHitPoint);
      if (hitPt === null) continue;
      if (hitPt.distanceToSquared(rayOrigin) > maxDistSq) continue;
      candidateMeshes.push(collider.mesh);
    }
    if (candidateMeshes.length === 0) return undefined;
    for (const intersection of raycaster.intersectObjects<Mesh>(candidateMeshes, false)) {
      const collider = colliderByMesh.get(intersection.object);
      const faceNormal = intersection.face?.normal;
      if (collider === undefined || faceNormal === undefined) continue;
      const normal = faceNormal
        .clone()
        .applyNormalMatrix(normalMatrix.getNormalMatrix(intersection.object.matrixWorld));
      if (normal.dot(rayDirection) >= 0) continue;
      return {
        distance: intersection.distance,
        point: intersection.point.clone(),
        normal,
        reflective: collider.reflective,
      };
    }
    return undefined;
  }

  function hideReflection(light: ReflectionLight, segments: EnvironmentLightSegment[]) {
    light.target.node.visible = false;
    light.hitPointNode.visible = false;
    const output = segments[light.outputIndex];
    if (output !== undefined) output.alpha = 0;
  }

  function apply(segments: EnvironmentLightSegment[]) {
    changedNodes.clear();
    activeColliders.length = 0;
    let collidersChanged = false;
    for (const collider of colliders) {
      const visible = worldVisible(collider.node);
      if (visible !== collider.lastVisible) {
        collider.lastVisible = visible;
        collidersChanged = true;
      }
      if (!visible) continue;
      const elements = collider.node.matrixWorld.elements;
      if (!collider.hasMatrix || !matrixEqual(collider.lastMatrix, elements)) {
        copyMatrix16(collider.lastMatrix, elements);
        collider.hasMatrix = true;
        collider.mesh.matrixWorld.copy(collider.node.matrixWorld);
        collider.worldBox.copy(collider.localBox).applyMatrix4(collider.mesh.matrixWorld);
        collidersChanged = true;
      }
      activeColliders.push(collider);
    }
    if (collidersChanged) colliderRevision++;

    for (const source of sources) {
      const mainOutput = segments[source.main.outputIndex];
      if (mainOutput === undefined) continue;
      const maximumLength = mainOutput.baseLength;
      if (mainOutput.alpha <= 0.01 || !worldVisible(source.main.target.node)) {
        source.main.hitPointNode.visible = false;
        for (const bounce of source.bounces) hideReflection(bounce, segments);
        continue;
      }
      const sourceMatrix = source.main.target.node.matrixWorld.elements;
      const cacheHit =
        source.cacheValid &&
        source.cachedColliderRev === colliderRevision &&
        source.cachedMaxLength === maximumLength &&
        matrixEqual(source.cachedMatrix, sourceMatrix);

      let mainHit: ReflectionHit | undefined;
      let mainLength: number;

      if (cacheHit) {
        mainHit = source.cachedMainHit;
        mainLength = source.cachedMainLength;
      } else {
        source.main.target.node.getWorldPosition(origin);
        direction.copy(LOCAL_UP).transformDirection(source.main.target.node.matrixWorld);
        // (the light's length is in its own units: a laser drawn scaled up reaches as far as it looks)
        const lengthScale = Math.max(worldAxisScale.setFromMatrixColumn(source.main.target.node.matrixWorld, 1).length(), 1e-6);
        mainHit = trace(origin, direction, maximumLength * lengthScale);
        if (mainHit !== undefined) mainHit.distance /= lengthScale;
        mainLength = mainHit?.distance ?? maximumLength;
        source.cachedMainHit = mainHit;
        source.cachedMainLength = mainLength;
      }

      setReflectedSegment(
        source.main,
        mainOutput,
        maximumLength,
        mainLength,
        source.main.target.startAlpha,
        changedNodes,
      );
      setHitPoint(source.main, mainHit, maximumLength, mainOutput, hitColor, changedNodes);

      let startAlpha = mainOutput.endAlpha ?? 1;
      if (cacheHit) {
        for (let i = 0; i < source.bounces.length; i++) {
          const bounce = source.bounces[i]!;
          const cached = source.cachedBounces[i]!;
          const bounceOutput = segments[bounce.outputIndex];
          if (!cached.active || bounceOutput === undefined) {
            hideReflection(bounce, segments);
            continue;
          }
          bounce.target.node.visible = true;
          setWorldTransform(bounce.target.node, cached.origin, LOCAL_UP, cached.direction);
          changedNodes.add(bounce.target.node);
          bounceOutput.color = [mainOutput.color[0], mainOutput.color[1], mainOutput.color[2]];
          bounceOutput.alpha = mainOutput.alpha;
          setReflectedSegment(bounce, bounceOutput, cached.bounceMaximum, cached.bounceLength, startAlpha, changedNodes);
          setHitPoint(bounce, cached.hit, cached.bounceMaximum, bounceOutput, hitColor, changedNodes);
          startAlpha = bounceOutput.endAlpha ?? 1;
        }
        continue;
      }

      let canReflect = mainHit?.reflective === true;
      let remainingLength = Math.max(maximumLength - mainLength, 0);
      let bounceOrigin = mainHit?.point;
      if (mainHit !== undefined) reflectedDirection.copy(direction).reflect(mainHit.normal).normalize();

      for (let i = 0; i < source.bounces.length; i++) {
        const bounce = source.bounces[i]!;
        const cached = source.cachedBounces[i]!;
        const bounceOutput = segments[bounce.outputIndex];
        if (!canReflect || bounceOutput === undefined || bounceOrigin === undefined) {
          cached.active = false;
          cached.hit = undefined;
          hideReflection(bounce, segments);
          continue;
        }

        bounce.target.node.visible = true;
        setWorldTransform(bounce.target.node, bounceOrigin, LOCAL_UP, reflectedDirection);
        changedNodes.add(bounce.target.node);
        bounceOutput.color = [mainOutput.color[0], mainOutput.color[1], mainOutput.color[2]];
        bounceOutput.alpha = mainOutput.alpha;
        const bounceMaximum = remainingLength;
        bounceRayOrigin.copy(bounceOrigin).addScaledVector(reflectedDirection, RAY_EPSILON);
        const hit = trace(bounceRayOrigin, reflectedDirection, bounceMaximum);
        const bounceLength = Math.min(
          (hit?.distance ?? bounceMaximum) + (hit === undefined ? 0 : RAY_EPSILON),
          bounceMaximum,
        );
        cached.active = true;
        cached.origin.copy(bounceOrigin);
        cached.direction.copy(reflectedDirection);
        cached.bounceMaximum = bounceMaximum;
        cached.bounceLength = bounceLength;
        cached.hit = hit;

        setReflectedSegment(bounce, bounceOutput, bounceMaximum, bounceLength, startAlpha, changedNodes);
        setHitPoint(bounce, hit, bounceMaximum, bounceOutput, hitColor, changedNodes);

        canReflect = hit?.reflective === true;
        remainingLength = Math.max(bounceMaximum - bounceLength, 0);
        startAlpha = bounceOutput.endAlpha ?? 1;
        bounceOrigin = hit?.point;
        if (hit !== undefined) reflectedDirection.reflect(hit.normal).normalize();
      }
      copyMatrix16(source.cachedMatrix, sourceMatrix);
      source.cachedColliderRev = colliderRevision;
      source.cachedMaxLength = maximumLength;
      source.cacheValid = true;
    }
    updateChangedSubtrees(changedNodes);
  }

  return {
    apply,
    dispose() {
      for (const geometry of ownedGeometries) geometry.dispose();
      collisionMaterial.dispose();
    },
  };
}
