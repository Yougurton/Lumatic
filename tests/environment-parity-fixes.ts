import { Group, Mesh, Texture, Vector3 } from 'three';
import { BLOOMFOG_BACKGROUND_LAYER } from '../src/engine/renderer/bloomfog/pipeline';
import { buildEnvironmentLighting, buildBackgroundGradient } from '../src/engine/renderer/environment/environment-lighting';
import { buildSwitches } from '../src/engine/renderer/environment/environment-scene-builder';
import type { EnvironmentMaterialContext } from '../src/engine/renderer/environment/materials/material-context';
import type { EnvironmentSceneBuild } from '../src/engine/renderer/environment/environment-scene-builder';
import type { EnvironmentData } from '../src/engine/renderer/environment/types';
import { FOG_CHUNK } from '../src/engine/renderer/shaders/chunks';
import { CUSTOM_PARTICLES_FRAG } from '../src/engine/renderer/shaders/environment-effect-shaders';
import { ENVIRONMENT_LIT_FRAG } from '../src/engine/renderer/shaders/environment-surface-shaders';
import { buildEnvironment } from '../src/engine/renderer/environment/environment-loader';
import type { FogUniforms } from '../src/engine/renderer/bloomfog/pipeline';

/**
 * Regression checks for QueenEnvironment / Beat Saber parity fixes:
 * - Multi-component PrePassRenderer KeepDefaultRendering preservation
 * - BackgroundGradientController routing into BloomfogPipeline + stop clamping
 * - GameObjectIntSwitch visibility toggling (e.g. et=40 silhouettes)
 * - Shader formulas: height fog without distance fog, GROUND_FADE, DXT5nm normals, VIEW_ALIGN_DISAPPEAR
 *
 * npx tsx tests/environment-parity-fixes.ts
 */

let checks = 0;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, detail ?? '');
  }
};

// 1. Gradient stop clamping: values past the last stop clamp instead of extrapolating
const clampedGradient = buildBackgroundGradient({
  objects: [
    {
      name: 'Sky',
      parent: -1,
      active: true,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      components: {
        BackgroundGradient: [
          {
            ExecutionTime: 2,
            TintColor: [1, 1, 1, 1],
            Elements: [
              { color: [0.2, 0.2, 0.2, 1], startT: 0.2, exp: 1 },
              { color: [0.8, 0.8, 0.8, 1], startT: 0.6, exp: 1 },
            ],
            enabled: true,
          },
        ],
      },
    },
  ],
} as unknown as EnvironmentData);
check('background gradient builds ramp', clampedGradient !== null && clampedGradient.ramp.length === 128 * 4);
if (clampedGradient !== null) {
  const firstR = clampedGradient.ramp[0]! / 255;
  const lastR = clampedGradient.ramp[127 * 4]! / 255;
  check('gradient clamps below first startT', Math.abs(firstR - 0.2) < 0.02, firstR);
  check('gradient clamps above last startT', Math.abs(lastR - 0.8) < 0.02, lastR);
}

// 2. BackgroundGradientController routes into lighting.backgroundGradient with a live tint carrier
const bgNode = new Group();
const bgData = {
  objects: [
    {
      name: 'BackgroundGradient',
      parent: -1,
      active: true,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      components: {
        BackgroundGradientController: [
          {
            Kind: 0,
            Type: 6,
            ID: 0,
            LightIntensity: 1,
            Intensity: 1,
            MaxIntensity: 1,
            MultiplyColorByAlpha: 1,
            MixType: 0,
            TintColor: [1, 0.5, 0, 0.8],
            Elements: [
              { color: [0.1, 0.1, 0.1, 1], startT: 0.0, exp: 1 },
              { color: [0.3, 0.3, 0.3, 1], startT: 0.5, exp: 1 },
              { color: [0.05, 0.05, 0.05, 1], startT: 0.7, exp: 1 },
            ],
            enabled: true,
          },
        ],
      },
    },
  ],
} as unknown as EnvironmentData;
const stubScene: EnvironmentSceneBuild = {
  root: new Group(),
  nodes: [bgNode],
  objectShaderMaterials: [[]],
  materials: [],
  disposables: [],
  lightEffectsByTarget: new Map(),
  rings: [],
  rotations: [],
  eventSwitches: [],
  spectators: [],
  objectTracks: new Map(),
  materialTracks: new Map(),
  meshMaterialsByKey: new Map(),
  lightGroups: new Map(),
};
const lighting = buildEnvironmentLighting(bgData, {} as EnvironmentMaterialContext, stubScene);
check('BackgroundGradientController populates lighting.backgroundGradient', lighting.backgroundGradient !== null);
check('BackgroundGradientController provides liveTint and node', lighting.backgroundGradient?.liveTint !== undefined && lighting.backgroundGradient?.node === bgNode);
check('BackgroundGradientController does not add a separate fullscreen mesh to scene', bgNode.children.length === 0);
check('BackgroundGradientController registers a materialLight targeting _TintColor', lighting.materialLights.some((m) => m.colorProperty === '_TintColor'));

// 3. GameObjectIntSwitch switches sibling visibility (Queen silhouettes on et=40)
const chevron = new Group();
const mercury = new Group();
const may = new Group();
const switchData = {
  objects: [
    { name: 'Chevron', components: {} },
    { name: 'Mercury', components: {} },
    { name: 'May', components: {} },
    {
      name: 'BasicEventEffectController',
      components: {
        GenericCallbackEventEffect: [{ ID: 40, enabled: true }],
      },
    },
    {
      name: 'Silhouettes',
      components: {
        GameObjectIntSwitch: [
          {
            Effect: { obj: 3, component: 'GenericCallbackEventEffect', componentIndex: 0 },
            DefaultValue: 0,
            GameObjectsValueContainers: [
              { Value: 0, GameObjects: [{ obj: 0 }] },
              { Value: 1, GameObjects: [{ obj: 1 }] },
              { Value: 2, GameObjects: [{ obj: 2 }] },
            ],
            enabled: true,
          },
        ],
      },
    },
  ],
} as unknown as EnvironmentData;
const switches = buildSwitches(
  switchData,
  [chevron, mercury, may, new Group(), new Group()],
  [[], [], [], [], []],
  { textures: new Map() } as EnvironmentMaterialContext,
).eventSwitches;
check('GameObjectIntSwitch builds one event switch on et=40', switches.length === 1 && switches[0]?.eventType === 40 && switches[0]?.defaultValue === 0);
check('default value 0 activates Chevron only', chevron.visible && !mercury.visible && !may.visible);
switches[0]?.apply(1);
check('value 1 activates Mercury only', !chevron.visible && mercury.visible && !may.visible);
switches[0]?.apply(2);
check('value 2 activates May only', !chevron.visible && !mercury.visible && may.visible);
switches[0]?.apply(0);
check('value 0 restores Chevron only', chevron.visible && !mercury.visible && !may.visible);

// 4. PrePassRenderer with KeepDefaultRendering=0 AND KeepDefaultRendering=1 keeps main layer 0
const envData = {
  version: 1,
  id: 'TestPrePass',
  title: 'TestPrePass',
  meshes: {
    quad: {
      vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      indices: [0, 1, 2],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      uvs: [0, 0, 1, 0, 0, 1],
    },
  },
  materials: {
    sil: {
      name: 'Silhouette',
      shader: 'ChroMapper/Lit',
      family: 'lit',
      colors: {},
      floats: { _EmissionTexture: 1, _EmissionColorType: 1 },
      keywords: ['_EMISSIONCOLORTYPE_MAINEFFECT', '_EMISSIONTEXTURE_SIMPLE'],
    },
  },
  objects: [
    {
      name: 'SilhouetteMesh',
      parent: -1,
      active: true,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      mesh: 'quad',
      materials: ['sil'],
      components: {
        PrePassRenderer: [
          { KeepDefaultRendering: 0, enabled: true },
          { KeepDefaultRendering: 1, enabled: true },
        ],
      },
    },
  ],
} as unknown as EnvironmentData;
const matCtx: EnvironmentMaterialContext = {
  fog: {} as FogUniforms,
  reflectionTexture: { value: new Texture() },
  directionalLights: {
    directions: { value: Array.from({ length: 5 }, () => new Vector3()) },
    colors: { value: Array.from({ length: 5 }, () => new Vector3()) },
    positions: { value: Array.from({ length: 5 }, () => new Vector3()) },
    radii: { value: Array.from({ length: 5 }, () => 0) },
  },
  textures: new Map(),
};
const loaded = buildEnvironment(envData, matCtx);
const silMesh = loaded.root.getObjectByProperty('type', 'Mesh') as Mesh | undefined;
check('multi-PrePassRenderer mesh exists', silMesh !== undefined);
if (silMesh !== undefined) {
  const mask = silMesh.layers.mask;
  const onMainLayer = (mask & 1) !== 0;
  const onPrePassLayer = (mask & (1 << BLOOMFOG_BACKGROUND_LAYER)) !== 0;
  check('multi-PrePassRenderer preserves main layer 0 when any entry has KeepDefaultRendering=1', onMainLayer, mask);
  check('multi-PrePassRenderer also enables BLOOMFOG_BACKGROUND_LAYER', onPrePassLayer, mask);
}
loaded.dispose();
(matCtx.reflectionTexture.value as Texture).dispose();

// 5. Shader contract checks
check('chroFogAmount runs height fog even when distance fog is disabled', FOG_CHUNK.includes('if (_FogEnabled == 0.0 && _HeightFogEnabled == 0.0) return 0.0;'));
check('ENVIRONMENT_LIT_FRAG uses Beat Saber GROUND_FADE formula before emission', ENVIRONMENT_LIT_FRAG.includes('groundFade = 1.0 - clamp(-vWorldPos.y * _GroundFadeScale + _GroundFadeOffset, 0.0, 1.0);'));
check('ENVIRONMENT_LIT_FRAG unpacks DXT5nm normals via chroDxt5NormalXY', ENVIRONMENT_LIT_FRAG.includes('vec2 mappedXy = chroDxt5NormalXY(packedNormal);'));
check('CUSTOM_PARTICLES_FRAG supports VIEW_ALIGN_DISAPPEAR', CUSTOM_PARTICLES_FRAG.includes('#ifdef VIEW_ALIGN_DISAPPEAR'));

console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
if (failures > 0) process.exit(1);
