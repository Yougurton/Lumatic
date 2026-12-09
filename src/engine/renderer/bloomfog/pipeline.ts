// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  CustomBlending,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  MaxEquation,
  Mesh,
  OneFactor,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  Vector4,
  ZeroFactor,
  PerspectiveCamera,
  type Object3D,
  type Texture,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';

import type { EnvironmentBackgroundGradient } from '../environment/environment-runtime';
import { GAME_FOG_PARAMS, type FogParams } from '../fog-math';
import {
  BLOOMFOG_DOWNSAMPLE_FRAG,
  BLOOMFOG_FINAL_UPSAMPLE_FRAG,
  BLOOMFOG_UPSAMPLE_FRAG,
  CAPTURE_FRAG,
  CAPTURE_VERT,
  FULLSCREEN_VERT,
  SKY_GRADIENT_FRAG,
  SKY_GRADIENT_VERT,
} from '../shaders/passes';
import {
  BLOOMFOG_CAPTURE_FOV,
  BLOOMFOG_CAPTURE_SIZE,
  BLOOMFOG_LINE_WIDTH,
  bloomfogPyramidLayout,
  bloomfogUpsampleWeights,
} from './blur-math';
import { createLightQuadScratch, writeLightQuad, type LightSegment, type Mat16 } from './light-quads';
import { uint32PrefixEqual } from './output-cache';

export interface FogUniforms {
  _BloomPrePassTexture: { value: Texture };
  _CustomFogTextureToScreenRatio: { value: Vector2 };
  _CustomFogOffset: { value: number };
  _CustomFogAttenuation: { value: number };
  _CustomFogHeightFogStartY: { value: number };
  _CustomFogHeightFogHeight: { value: number };
  _WorkbenchShading: { value: number };
}

interface NullableTextureUniform {
  value: Texture | null;
}

const MASK_X = [
  0, 0, 11, 27, 44, 65, 87, 109, 134, 156, 180, 201, 219, 236, 250, 255, 255, 255, 250, 236, 220, 201, 180, 157, 134,
  110, 87, 64, 44, 27, 11, 0,
];
const maskY = (y: number) => (y === 0 || y === 31 ? 0 : y === 1 ? 134 : y === 30 ? 186 : 255);

function buildAlphaMask() {
  const data = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const index = (y * 32 + x) * 4;
      data[index] = data[index + 1] = data[index + 2] = 255;
      data[index + 3] = Math.round(((MASK_X[x] ?? 0) * maskY(y)) / 255);
    }
  }
  const texture = new DataTexture(data, 32, 32, RGBAFormat);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

function fullscreenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return geometry;
}

function renderTarget(width: number, height: number) {
  return new WebGLRenderTarget(width, height, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer: false,
  });
}

function passMaterial(fragmentShader: string, uniforms: ShaderMaterial['uniforms']) {
  return new ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
}

const layout = bloomfogPyramidLayout();

/** The layer of the meshes an environment draws into the pre-pass (those drawn only there are on no other). */
export const BLOOMFOG_BACKGROUND_LAYER = 7;

type BloomfogSlotName = 'main' | 'mirror';

interface BloomfogSlot {
  prepass: WebGLRenderTarget;
  positionsArray: Float32Array<ArrayBuffer>;
  viewPosArray: Float32Array<ArrayBuffer>;
  colorsArray: Float32Array<ArrayBuffer>;
  uvsArray: Float32Array<ArrayBuffer>;
  positionsBits: Uint32Array<ArrayBuffer>;
  viewPosBits: Uint32Array<ArrayBuffer>;
  colorsBits: Uint32Array<ArrayBuffer>;
  uvsBits: Uint32Array<ArrayBuffer>;
  cachedGradientCamera: Float64Array;
  cachedGradientTint: [number, number, number, number];
  cachedRenderer: WebGLRenderer | null;
  cachedQuadCount: number;
  cachedAdditiveQuadCount: number;
  cachedAutoExposureLimit: number;
  cacheValid: boolean;
}

function createBloomfogSlot(): BloomfogSlot {
  return {
    prepass: renderTarget(BLOOMFOG_CAPTURE_SIZE, BLOOMFOG_CAPTURE_SIZE),
    positionsArray: new Float32Array(0),
    viewPosArray: new Float32Array(0),
    colorsArray: new Float32Array(0),
    uvsArray: new Float32Array(0),
    positionsBits: new Uint32Array(0),
    viewPosBits: new Uint32Array(0),
    colorsBits: new Uint32Array(0),
    uvsBits: new Uint32Array(0),
    cachedGradientCamera: new Float64Array(32),
    cachedGradientTint: [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
    cachedRenderer: null,
    cachedQuadCount: -1,
    cachedAdditiveQuadCount: -1,
    cachedAutoExposureLimit: Number.NaN,
    cacheValid: false,
  };
}

export class BloomfogPipeline {
  private backgroundRoot: Object3D | null = null;
  private readonly backgroundCamera = new PerspectiveCamera();

  /** The scene whose meshes on the background layer are drawn into the pre-pass with the lights (none: null). */
  setBackgroundRoot(root: Object3D | null) {
    this.backgroundRoot = root;
    this.backgroundCamera.layers.set(BLOOMFOG_BACKGROUND_LAYER);
    this.invalidate();
  }

  readonly fogUniforms: FogUniforms;

  private readonly raw = renderTarget(BLOOMFOG_CAPTURE_SIZE, BLOOMFOG_CAPTURE_SIZE);
  private readonly downs = layout.levels.map(({ width, height }) => renderTarget(width, height));
  private readonly ups = layout.levels.map(({ width, height }) => renderTarget(width, height));
  private readonly slots: Record<BloomfogSlotName, BloomfogSlot> = {
    main: createBloomfogSlot(),
    mirror: createBloomfogSlot(),
  };

  private readonly captureScene = new Scene();
  private readonly passScene = new Scene();
  private readonly passCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly fsMesh: Mesh;
  private readonly captureMesh: Mesh;
  private readonly quadGeometry = new BufferGeometry();
  private alphaMask: Texture = buildAlphaMask();
  private readonly captureUniforms = {
    _BloomfogAlphaMask: { value: this.alphaMask },
    _CaptureFalloff: { value: GAME_FOG_PARAMS.attenuation },
    _CaptureOffset: { value: GAME_FOG_PARAMS.offset },
  };

  private capacity = 0;
  private quadAttributes: BufferAttribute[] = [];
  private nextPositionsArray = new Float32Array(0);
  private nextViewPosArray = new Float32Array(0);
  private nextColorsArray = new Float32Array(0);
  private nextUvsArray = new Float32Array(0);
  private nextPositionsBits = new Uint32Array(0);
  private nextViewPosBits = new Uint32Array(0);
  private nextColorsBits = new Uint32Array(0);
  private nextUvsBits = new Uint32Array(0);

  private readonly addCaptureMaterial: ShaderMaterial;
  private readonly maxCaptureMaterial: ShaderMaterial;
  private readonly downsampleMaterial: ShaderMaterial;
  private readonly upsampleMaterial: ShaderMaterial;
  private readonly finalUpsampleMaterial: ShaderMaterial;
  private readonly gradientMaterial: ShaderMaterial;
  private gradientTexture: DataTexture | null = null;
  private gradientLiveTint: Color | null = null;
  private gradientStaticTint = new Vector4(1, 1, 1, 1);
  private gradientNode: Object3D | null = null;
  private readonly gradientTextureUniform: NullableTextureUniform = { value: null };
  private readonly gradientUniforms = {
    _GradientTex: this.gradientTextureUniform,
    _InverseProjectionMatrix: { value: new Matrix4() },
    _CameraToWorldMatrix: { value: new Matrix4() },
    _Color: { value: new Vector4(1, 1, 1, 1) },
  };
  private readonly nextGradientCamera = new Float64Array(32);
  private readonly downsampleUniforms = {
    _SourceTex: { value: this.raw.texture },
    _SourceTexelSize: { value: new Vector2() },
  };
  private readonly upsampleUniforms = {
    _SourceTex: { value: this.raw.texture },
    _BloomTex: { value: this.raw.texture },
    _SourceTexelSize: { value: new Vector2() },
    _SampleScale: { value: layout.sampleScale },
    _CombineSrc: { value: 1 },
    _CombineDst: { value: 1 },
  };
  private readonly finalUpsampleUniforms = {
    _SourceTex: { value: this.raw.texture },
    _BloomTex: { value: this.raw.texture },
    _SourceTexelSize: { value: new Vector2() },
    _SampleScale: { value: layout.sampleScale },
    _CombineSrc: { value: 1 },
    _CombineDst: { value: 1 },
    _GlobalIntensityTex: { value: this.downs.at(-1)?.texture ?? this.raw.texture },
    _AutoExposureLimit: { value: GAME_FOG_PARAMS.autoExposureLimit },
  };

  private readonly clearColorTmp = new Color();
  private readonly captureProjection = new Matrix4();
  private readonly lightQuadScratch = createLightQuadScratch();
  private disposed = false;

  constructor() {
    new TextureLoader().load(`${import.meta.env.BASE_URL}environments/textures/bloomfog-alpha-mask.png`, (texture) => {
      if (this.disposed) {
        texture.dispose();
        return;
      }
      texture.minFilter = LinearFilter;
      texture.magFilter = LinearFilter;
      const previous = this.alphaMask;
      this.alphaMask = texture;
      this.captureUniforms._BloomfogAlphaMask.value = texture;
      previous.dispose();
      this.invalidate();
    });

    this.fogUniforms = {
      _BloomPrePassTexture: { value: this.slots.main.prepass.texture },
      _CustomFogTextureToScreenRatio: { value: new Vector2(1, 1) },
      _CustomFogOffset: { value: GAME_FOG_PARAMS.offset },
      _CustomFogAttenuation: { value: GAME_FOG_PARAMS.attenuation },
      _CustomFogHeightFogStartY: { value: GAME_FOG_PARAMS.startY },
      _CustomFogHeightFogHeight: { value: GAME_FOG_PARAMS.height },
      _WorkbenchShading: { value: 0 },
    };

    const captureMaterial = (blendEquation: typeof AddEquation | typeof MaxEquation) =>
      new ShaderMaterial({
        vertexShader: CAPTURE_VERT,
        fragmentShader: CAPTURE_FRAG,
        uniforms: this.captureUniforms,
        side: DoubleSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: CustomBlending,
        blendEquation,
        blendSrc: OneFactor,
        blendDst: OneFactor,
        blendEquationAlpha: blendEquation,
        blendSrcAlpha: ZeroFactor,
        blendDstAlpha: ZeroFactor,
      });
    this.addCaptureMaterial = captureMaterial(AddEquation);
    this.maxCaptureMaterial = captureMaterial(MaxEquation);
    this.downsampleMaterial = passMaterial(BLOOMFOG_DOWNSAMPLE_FRAG, this.downsampleUniforms);
    this.upsampleMaterial = passMaterial(BLOOMFOG_UPSAMPLE_FRAG, this.upsampleUniforms);
    this.finalUpsampleMaterial = passMaterial(BLOOMFOG_FINAL_UPSAMPLE_FRAG, this.finalUpsampleUniforms);
    this.gradientMaterial = new ShaderMaterial({
      vertexShader: SKY_GRADIENT_VERT,
      fragmentShader: SKY_GRADIENT_FRAG,
      uniforms: this.gradientUniforms,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendEquationAlpha: AddEquation,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
    });

    this.ensureCapacity(1);
    this.captureMesh = new Mesh(this.quadGeometry, [this.addCaptureMaterial, this.maxCaptureMaterial]);
    this.captureMesh.frustumCulled = false;
    this.captureScene.add(this.captureMesh);

    this.fsMesh = new Mesh(fullscreenTriangle(), this.downsampleMaterial);
    this.fsMesh.frustumCulled = false;
    this.passScene.add(this.fsMesh);
  }

  private ensureCapacity(count: number) {
    let capacity = Math.max(this.capacity, 256);
    while (capacity < count) capacity *= 2;
    if (capacity === this.capacity) return;
    this.quadGeometry.dispose();
    this.capacity = capacity;
    this.nextPositionsArray = new Float32Array(capacity * 12);
    this.nextViewPosArray = new Float32Array(capacity * 12);
    this.nextColorsArray = new Float32Array(capacity * 16);
    this.nextUvsArray = new Float32Array(capacity * 12);
    this.nextPositionsBits = new Uint32Array(this.nextPositionsArray.buffer);
    this.nextViewPosBits = new Uint32Array(this.nextViewPosArray.buffer);
    this.nextColorsBits = new Uint32Array(this.nextColorsArray.buffer);
    this.nextUvsBits = new Uint32Array(this.nextUvsArray.buffer);
    for (const slot of [this.slots.main, this.slots.mirror]) {
      slot.positionsArray = new Float32Array(capacity * 12);
      slot.viewPosArray = new Float32Array(capacity * 12);
      slot.colorsArray = new Float32Array(capacity * 16);
      slot.uvsArray = new Float32Array(capacity * 12);
      slot.positionsBits = new Uint32Array(slot.positionsArray.buffer);
      slot.viewPosBits = new Uint32Array(slot.viewPosArray.buffer);
      slot.colorsBits = new Uint32Array(slot.colorsArray.buffer);
      slot.uvsBits = new Uint32Array(slot.uvsArray.buffer);
    }
    const index = new Uint32Array(capacity * 6);
    for (let i = 0; i < capacity; i++) {
      const vertex = i * 4;
      index.set([vertex, vertex + 1, vertex + 2, vertex + 2, vertex + 3, vertex], i * 6);
    }
    const attributes: [string, Float32Array, number][] = [
      ['position', this.slots.main.positionsArray, 3],
      ['viewPos', this.slots.main.viewPosArray, 3],
      ['quadColor', this.slots.main.colorsArray, 4],
      ['uv3', this.slots.main.uvsArray, 3],
    ];
    this.quadAttributes = attributes.map(([name, array, itemSize]) => {
      const attribute = new BufferAttribute(array, itemSize);
      attribute.setUsage(DynamicDrawUsage);
      this.quadGeometry.setAttribute(name, attribute);
      return attribute;
    });
    this.quadGeometry.setIndex(new BufferAttribute(index, 1));
    this.quadGeometry.setDrawRange(0, 0);
    this.invalidate();
  }

  private writeQuads(lights: readonly LightSegment[], view: Mat16, projection: Mat16) {
    this.ensureCapacity(lights.length);
    let quadCount = 0;
    let additiveQuadCount = 0;
    for (const blendMode of ['add', 'max']) {
      for (const light of lights) {
        if ((light.blendMode ?? 'max') !== blendMode) continue;
        const written = writeLightQuad(
          light,
          view,
          projection,
          BLOOMFOG_LINE_WIDTH,
          this.nextPositionsArray,
          this.nextViewPosArray,
          this.nextColorsArray,
          this.nextUvsArray,
          quadCount,
          this.lightQuadScratch,
        );
        if (written) quadCount++;
      }
      if (blendMode === 'add') additiveQuadCount = quadCount;
    }
    return { quadCount, additiveQuadCount };
  }

  private outputMatches(slot: BloomfogSlot, quadCount: number, additiveQuadCount: number) {
    if (!slot.cacheValid) return false;
    if (quadCount !== slot.cachedQuadCount || additiveQuadCount !== slot.cachedAdditiveQuadCount) return false;
    if (!Object.is(Math.fround(this.finalUpsampleUniforms._AutoExposureLimit.value), slot.cachedAutoExposureLimit)) {
      return false;
    }
    if (this.gradientTexture !== null) {
      for (let index = 0; index < 32; index++) {
        if (this.nextGradientCamera[index] !== slot.cachedGradientCamera[index]) return false;
      }
      const tint = this.gradientUniforms._Color.value;
      if (
        Math.fround(tint.x) !== slot.cachedGradientTint[0] ||
        Math.fround(tint.y) !== slot.cachedGradientTint[1] ||
        Math.fround(tint.z) !== slot.cachedGradientTint[2] ||
        Math.fround(tint.w) !== slot.cachedGradientTint[3]
      ) {
        return false;
      }
    }
    return (
      uint32PrefixEqual(slot.positionsBits, this.nextPositionsBits, quadCount * 12) &&
      uint32PrefixEqual(slot.viewPosBits, this.nextViewPosBits, quadCount * 12) &&
      uint32PrefixEqual(slot.colorsBits, this.nextColorsBits, quadCount * 16) &&
      uint32PrefixEqual(slot.uvsBits, this.nextUvsBits, quadCount * 12)
    );
  }

  private uploadQuadOutput(slot: BloomfogSlot, quadCount: number, additiveQuadCount: number) {
    [slot.positionsArray, this.nextPositionsArray] = [this.nextPositionsArray, slot.positionsArray];
    [slot.viewPosArray, this.nextViewPosArray] = [this.nextViewPosArray, slot.viewPosArray];
    [slot.colorsArray, this.nextColorsArray] = [this.nextColorsArray, slot.colorsArray];
    [slot.uvsArray, this.nextUvsArray] = [this.nextUvsArray, slot.uvsArray];
    [slot.positionsBits, this.nextPositionsBits] = [this.nextPositionsBits, slot.positionsBits];
    [slot.viewPosBits, this.nextViewPosBits] = [this.nextViewPosBits, slot.viewPosBits];
    [slot.colorsBits, this.nextColorsBits] = [this.nextColorsBits, slot.colorsBits];
    [slot.uvsBits, this.nextUvsBits] = [this.nextUvsBits, slot.uvsBits];
    const arrays = [slot.positionsArray, slot.viewPosArray, slot.colorsArray, slot.uvsArray];
    for (const attribute of this.quadAttributes) {
      const array = arrays.shift();
      if (array === undefined) continue;
      attribute.array = array;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, quadCount * 4 * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    this.quadGeometry.setDrawRange(0, quadCount * 6);
    this.quadGeometry.clearGroups();
    if (additiveQuadCount > 0) this.quadGeometry.addGroup(0, additiveQuadCount * 6, 0);
    const maxQuadCount = quadCount - additiveQuadCount;
    if (maxQuadCount > 0) this.quadGeometry.addGroup(additiveQuadCount * 6, maxQuadCount * 6, 1);
  }

  private commitOutput(slot: BloomfogSlot, renderer: WebGLRenderer, quadCount: number, additiveQuadCount: number) {
    slot.cachedRenderer = renderer;
    slot.cachedQuadCount = quadCount;
    slot.cachedAdditiveQuadCount = additiveQuadCount;
    slot.cachedAutoExposureLimit = Math.fround(this.finalUpsampleUniforms._AutoExposureLimit.value);
    slot.cachedGradientCamera.set(this.nextGradientCamera);
    const tint = this.gradientUniforms._Color.value;
    slot.cachedGradientTint[0] = Math.fround(tint.x);
    slot.cachedGradientTint[1] = Math.fround(tint.y);
    slot.cachedGradientTint[2] = Math.fround(tint.z);
    slot.cachedGradientTint[3] = Math.fround(tint.w);
    slot.cacheValid = true;
  }

  private renderGradientPass(renderer: WebGLRenderer, target: WebGLRenderTarget) {
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.fsMesh.material = this.gradientMaterial;
    renderer.setRenderTarget(target);
    renderer.render(this.passScene, this.passCamera);
    renderer.autoClear = previousAutoClear;
    renderer.setRenderTarget(previousTarget);
  }

  private clearPrepass(renderer: WebGLRenderer, target: WebGLRenderTarget) {
    const previousTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColorTmp);
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    renderer.clear(true, false, false);
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(this.clearColorTmp, previousClearAlpha);
  }

  setBackgroundGradient(gradient: EnvironmentBackgroundGradient | null) {
    this.gradientTexture?.dispose();
    this.gradientTexture = null;
    this.gradientLiveTint = null;
    this.gradientNode = null;
    this.gradientUniforms._GradientTex.value = null;
    if (gradient !== null) {
      const texture = new DataTexture(new Uint8Array(gradient.ramp), gradient.ramp.length / 4, 1, RGBAFormat);
      texture.colorSpace = SRGBColorSpace;
      texture.minFilter = LinearFilter;
      texture.magFilter = LinearFilter;
      texture.wrapS = ClampToEdgeWrapping;
      texture.wrapT = ClampToEdgeWrapping;
      texture.needsUpdate = true;
      this.gradientTexture = texture;
      this.gradientUniforms._GradientTex.value = texture;
      const tint = new Color(gradient.tint[0], gradient.tint[1], gradient.tint[2]).convertSRGBToLinear();
      this.gradientStaticTint.set(tint.r, tint.g, tint.b, gradient.tint[3]);
      this.gradientLiveTint = gradient.liveTint ?? null;
      this.gradientNode = gradient.node ?? null;
      this.gradientUniforms._Color.value.copy(this.gradientStaticTint);
    }
    this.invalidate();
  }

  private gradientVisible() {
    for (let current: Object3D | null = this.gradientNode; current !== null; current = current.parent) {
      if (!current.visible) return false;
    }
    return true;
  }

  setFogParams(params: FogParams) {
    this.fogUniforms._CustomFogOffset.value = params.offset;
    this.fogUniforms._CustomFogAttenuation.value = params.attenuation;
    this.fogUniforms._CustomFogHeightFogStartY.value = params.startY;
    this.fogUniforms._CustomFogHeightFogHeight.value = params.height;
    this.captureUniforms._CaptureOffset.value = params.offset;
    this.captureUniforms._CaptureFalloff.value = params.attenuation;
    this.finalUpsampleUniforms._AutoExposureLimit.value = params.autoExposureLimit;
    this.invalidate();
  }

  invalidate() {
    for (const slot of [this.slots.main, this.slots.mirror]) {
      slot.cachedRenderer = null;
      slot.cacheValid = false;
    }
  }

  render(renderer: WebGLRenderer, camera: PerspectiveCamera, lights: readonly LightSegment[], slotName: BloomfogSlotName = 'main') {
    const slot = this.slots[slotName];
    if (renderer !== slot.cachedRenderer) {
      slot.cachedRenderer = null;
      slot.cacheValid = false;
    }
    this.fogUniforms._BloomPrePassTexture.value = slot.prepass.texture;
    camera.updateMatrixWorld();
    const projection = this.captureProjection.copy(camera.projectionMatrix);
    const elements = projection.elements;
    const tanHalf = Math.tan(BLOOMFOG_CAPTURE_FOV * 0.5 * (Math.PI / 180));
    const ratioX = clamp01(1 / (tanHalf * elements[0]));
    const ratioY = clamp01(1 / (tanHalf * elements[5]));
    elements[0] *= ratioX;
    elements[8] *= ratioX;
    elements[5] *= ratioY;
    elements[9] *= ratioY;
    this.fogUniforms._CustomFogTextureToScreenRatio.value.set(ratioX, ratioY);
    let drawGradient = false;
    if (this.gradientTexture !== null) {
      this.gradientUniforms._InverseProjectionMatrix.value.copy(projection).invert();
      this.gradientUniforms._CameraToWorldMatrix.value.copy(camera.matrixWorld);
      this.nextGradientCamera.set(camera.matrixWorld.elements);
      this.nextGradientCamera.set(elements, 16);
      if (this.gradientVisible()) {
        if (this.gradientLiveTint !== null) {
          this.gradientUniforms._Color.value.set(
            this.gradientLiveTint.r,
            this.gradientLiveTint.g,
            this.gradientLiveTint.b,
            this.gradientStaticTint.w,
          );
        } else {
          this.gradientUniforms._Color.value.copy(this.gradientStaticTint);
        }
        const c = this.gradientUniforms._Color.value;
        drawGradient = c.x > 0 || c.y > 0 || c.z > 0;
      } else {
        this.gradientUniforms._Color.value.set(0, 0, 0, 0);
      }
    }
    const { quadCount, additiveQuadCount } = this.writeQuads(lights, camera.matrixWorldInverse.elements, elements);

    // (meshes move and change by themselves: with them the picture is drawn anew each time)
    const background = this.backgroundRoot;
    if (background === null && this.outputMatches(slot, quadCount, additiveQuadCount)) return;
    if (quadCount === 0 && background === null) {
      this.clearPrepass(renderer, slot.prepass);
      if (drawGradient) this.renderGradientPass(renderer, slot.prepass);
      this.commitOutput(slot, renderer, quadCount, additiveQuadCount);
      return;
    }
    this.uploadQuadOutput(slot, quadCount, additiveQuadCount);

    const previousTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColorTmp);
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);

    renderer.setRenderTarget(this.raw);
    renderer.render(this.captureScene, this.passCamera);
    if (background !== null) {
      const backgroundCamera = this.backgroundCamera;
      backgroundCamera.matrixWorld.copy(camera.matrixWorld);
      backgroundCamera.matrixWorldInverse.copy(camera.matrixWorldInverse);
      backgroundCamera.projectionMatrix.copy(projection);
      backgroundCamera.projectionMatrixInverse.copy(projection).invert();
      backgroundCamera.matrixWorldAutoUpdate = false;
      const previousAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(background, backgroundCamera);
      renderer.autoClear = previousAutoClear;
    }

    this.fsMesh.material = this.downsampleMaterial;
    let source = this.raw;
    for (const target of this.downs) {
      this.downsampleUniforms._SourceTex.value = source.texture;
      this.downsampleUniforms._SourceTexelSize.value.set(1 / source.width, 1 / source.height);
      renderer.setRenderTarget(target);
      renderer.render(this.passScene, this.passCamera);
      source = target;
    }

    const globalIntensity = this.downs.at(-1);
    if (globalIntensity !== undefined) {
      this.finalUpsampleUniforms._GlobalIntensityTex.value = globalIntensity.texture;
    }
    for (let index = this.downs.length - 2; index >= 0; index--) {
      const down = this.downs[index];
      if (down === undefined) continue;
      const target = index === 0 ? slot.prepass : this.ups[index];
      if (target === undefined) continue;
      const weights = bloomfogUpsampleWeights(index, this.downs.length);
      const uniforms = index === 0 ? this.finalUpsampleUniforms : this.upsampleUniforms;
      uniforms._SourceTex.value = source.texture;
      uniforms._BloomTex.value = down.texture;
      uniforms._SourceTexelSize.value.set(1 / source.width, 1 / source.height);
      uniforms._CombineSrc.value = weights.currentLevel;
      uniforms._CombineDst.value = weights.upsampled;
      this.fsMesh.material = index === 0 ? this.finalUpsampleMaterial : this.upsampleMaterial;
      renderer.setRenderTarget(target);
      renderer.render(this.passScene, this.passCamera);
      source = target;
    }

    if (drawGradient) this.renderGradientPass(renderer, slot.prepass);

    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(this.clearColorTmp, previousClearAlpha);
    this.commitOutput(slot, renderer, quadCount, additiveQuadCount);
  }

  dispose() {
    this.disposed = true;
    this.raw.dispose();
    for (const target of [...this.downs, ...this.ups]) target.dispose();
    this.slots.main.prepass.dispose();
    this.slots.mirror.prepass.dispose();
    this.addCaptureMaterial.dispose();
    this.maxCaptureMaterial.dispose();
    this.downsampleMaterial.dispose();
    this.upsampleMaterial.dispose();
    this.finalUpsampleMaterial.dispose();
    this.gradientMaterial.dispose();
    this.gradientTexture?.dispose();
    this.quadGeometry.dispose();
    this.fsMesh.geometry.dispose();
    this.alphaMask.dispose();
  }
}
