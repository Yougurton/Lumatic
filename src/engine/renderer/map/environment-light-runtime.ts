// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import { referenceKey } from '../environment/environment-component-utils';
import { Color, MathUtils, ShaderMaterial, Vector3, type Object3D } from 'three';

import type { PointSampleContext } from '../../core/animation/point-definition';
import { createBpmConverter, songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import type { EventBox, LightColorEvent } from '../../core/beatmap/types';
import { DEFAULT_COLORS, resolveColorScheme, type ColorScheme, type Rgb } from '../../core/colors';
import {
  boostAt,
  createBasicLightTimeline,
  GAME_LIGHT_BOOST_NORMAL_ALPHA,
  GAME_LIGHT_HIGHLIGHT_ALPHA,
  GAME_LIGHT_NORMAL_ALPHA,
  isFullLightshowMode,
  latestBasicLightTimelineBeat,
  lightTimelineForMode,
  resolveBasicLightAlpha,
  resolveBasicLightColor,
  sampleBasicLightTimeline,
  type BasicLightSample,
  type BasicLightTimeline,
  type LightshowMode,
} from '../../core/lighting/basic-light';
import { expandGlsEvents } from '../../core/lighting/gls-events';
import { glsColorTween, sampleGlsColorTween } from '../../core/lighting/gls-sampling';
import type { MapRenderData } from '../../core/placement/map-render-data';
import { evaluateAnimationCurve } from '../environment/animation-curve';
import type {
  EnvironmentGlsColorTarget,
  EnvironmentLightBinding,
  EnvironmentLightSegment,
  LoadedEnvironment,
} from '../environment/environment-runtime';
import { shaderColorUniform, shaderNumberUniform, shaderUniformValue, MAP_POINT_LIGHT_COUNT } from '../materials/shared';
import { ChromaTrackRuntime } from './chroma-track-runtime';
import { lightBindingKey, rebuildEnvironmentLightEventCache } from './environment-light-timeline-routing';
import { EnvironmentTransformRuntime } from './environment-transform-runtime';
import { menuLightshowRandom } from './menu-lightshow';

interface GlsColorSource {
  tween: ReturnType<typeof glsColorTween>;
}

interface GlsColorRuntime {
  groupId: number;
  target: EnvironmentGlsColorTarget;
  source: GlsColorSource;
  initialVisible?: boolean;
  overlapsMaterialLight: boolean;
  lastR: number;
  lastG: number;
  lastB: number;
  lastA: number;
  lastHighlighted: boolean;
  lastControlled?: ControlledLight;
  initialMaterials: {
    material: ShaderMaterial;
    colorProperty: string;
    color?: Color;
    alpha?: number;
    multiplier?: number;
  }[];
}

interface ControlledLight {
  color: Rgb;
  alpha: number;
  rawAlpha?: number;
  fading?: boolean;
  visible?: boolean;
}

interface ResolvedBindingSample extends ControlledLight {
  stateAlpha: number;
}

function basicEventValueAt(events: MapRenderData['lightEvents'], beat: number) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((events[middle]?.songBpmTime ?? Number.POSITIVE_INFINITY) <= beat) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? undefined : events[low - 1]?.value;
}

function visibleInHierarchy(node: Object3D) {
  for (let current: Object3D | null = node; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

function linearToGammaSpace(value: number) {
  if (value <= 0.0031308) return Math.max(value, 0) * 12.92;
  return 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
}

export class EnvironmentLightRuntime {
  readonly directionalLights = {
    directions: Array.from({ length: 5 }, () => new Vector3(0, 0, 1)),
    colors: Array.from({ length: 5 }, () => new Vector3()),
    positions: Array.from({ length: 5 }, () => new Vector3()),
    radii: Array.from({ length: 5 }, () => 100),
  };
  readonly mapPointLights = {
    positions: { value: Array.from({ length: MAP_POINT_LIGHT_COUNT }, () => new Vector3()) },
    colors: { value: Array.from({ length: MAP_POINT_LIGHT_COUNT }, () => new Vector3()) },
  };
  private readonly mapPointLightCandidates: { x: number; y: number; z: number; brightness: number; color: Rgb; intensity: number }[] = [];
  private readonly mapPointLightPicks: { x: number; y: number; z: number; brightness: number; color: Rgb; intensity: number }[] = [];
  readonly songTime = { value: 0 };
  readonly lightSegments: EnvironmentLightSegment[] = [];

  private readonly position = new Vector3();
  private readonly directionalLightLinear = new Color();
  private readonly transforms = new EnvironmentTransformRuntime();
  private readonly chromaTracks = new ChromaTrackRuntime();
  private readonly glsSegments = new Map<EnvironmentLightSegment, ControlledLight>();
  private readonly glsMaterialLights = new Map<LoadedEnvironment['materialLights'][number], ControlledLight>();
  private readonly glsColorSamples = new Map<GlsColorSource, ReturnType<typeof sampleGlsColorTween>>();
  /** (a material may be lit through several of its properties: each write is kept) */
  private readonly glsDirectMaterials: ({ material: ShaderMaterial } & {
      controlled: ControlledLight;
      colorProperty: string;
      alphaProperty?: string;
    })[] = [];
  private glsStateFull: boolean | null = null;
  private hasChromaMaterialTracks = false;
  private readonly lightEventsByType = new Map<number, MapRenderData['lightEvents']>();
  private readonly lightEventsByBinding = new Map<EnvironmentLightBinding, MapRenderData['lightEvents']>();
  private readonly lightEventsByBindingKey = new Map<string, MapRenderData['lightEvents']>();
  private readonly lightTimelinesByBinding = new Map<EnvironmentLightBinding, BasicLightTimeline>();
  private readonly lightTimelinesByEvents = new Map<MapRenderData['lightEvents'], BasicLightTimeline>();
  private readonly basicLightSamples = new Map<
    BasicLightTimeline,
    Map<number, [BasicLightSample | undefined, BasicLightSample | undefined]>
  >();
  private readonly resolvedBasicLightSamples = new Map<
    BasicLightSample,
    [ResolvedBindingSample | undefined, ResolvedBindingSample | undefined]
  >();
  private readonly latestTimelineBeats = new Map<BasicLightTimeline, number>();
  private readonly menuLightSamples = new Map<string, ResolvedBindingSample>();

  private environment: LoadedEnvironment | null = null;
  private data: MapRenderData | null = null;
  private menuLightshowSeed: number | null = null;
  private colors: ColorScheme = DEFAULT_COLORS;
  private lightshowMode: LightshowMode = 'full';
  private glsColorRuntime: GlsColorRuntime[] = [];
  /** What each GLS light controller shows now, by its key (for the directional lights that read them). */
  private readonly glsControllerSamples = new Map<string, ControlledLight>();
  private jsonTimeToSongBpmTime: (jsonTime: number) => number = (jsonTime) => jsonTime;
  private basicLightSampleBeat = Number.NaN;
  private basicLightSampleBoosted = false;
  private basicLightSampleSongBpm = Number.NaN;
  private basicLightSampleMode?: LightshowMode;
  private basicLightSampleColors?: ColorScheme;

  setEnvironment(environment: LoadedEnvironment) {
    this.environment = environment;
    this.rebuildTimelineCaches();
    environment.applyChromaRemoval(this.data?.environmentRemoval ?? []);
    this.lightSegments.length = 0;
    for (const segment of environment.lightSegments) {
      this.lightSegments.push({
        ...segment,
        start: [...segment.start],
        end: [...segment.end],
        color: [...segment.color],
        intensityMultiplier: segment.intensityMultiplier ?? 1,
      });
    }
    if (this.data === null) this.colors = resolveColorScheme(environment.data.colorScheme);
    this.chromaTracks.rebuild(environment);
    this.rebuildRuntime();
  }

  /** For the editor: the environment's Chroma track animations changed (in place). */
  refreshChromaTracks() {
    if (this.environment !== null) this.chromaTracks.rebuild(this.environment);
  }

  setMap(data: MapRenderData, colors: ColorScheme) {
    this.data = data;
    this.colors = colors;
    this.environment?.applyChromaRemoval(data.environmentRemoval);
    this.rebuildTimelineCaches();
    this.rebuildRuntime();
  }

  setMenuLightshow(seed: number) {
    this.menuLightshowSeed = seed;
    this.basicLightSampleBeat = Number.NaN;
    this.rebuildRuntime();
  }

  setColors(colors: ColorScheme) {
    this.colors = colors;
    this.basicLightSampleColors = undefined;
    this.glsStateFull = null;
  }

  clearMap() {
    this.data = null;
    this.glsStateFull = null;
    this.environment?.applyChromaRemoval([]);
  }

  setLightshowMode(mode: LightshowMode) {
    this.lightshowMode = mode;
    this.basicLightSampleMode = undefined;
  }

  update(beat: number, context?: PointSampleContext) {
    const environment = this.environment;
    if (environment === null) return;

    const songBpm = this.data?.songBpm ?? 120;
    this.songTime.value = songBpmTimeToSeconds(beat, songBpm);
    const menuLightshow = this.data === null && this.menuLightshowSeed !== null;
    const full = menuLightshow || isFullLightshowMode(this.lightshowMode);
    const boosted = menuLightshow ? false : full ? boostAt(this.lightEventsByType.get(5) ?? [], beat) : false;
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    for (const target of environment.boostSwitches) target.apply(boosted);
    for (const target of environment.eventSwitches) {
      const value = full ? basicEventValueAt(this.lightEventsByType.get(target.eventType) ?? [], beat) : undefined;
      target.apply(value ?? target.defaultValue);
    }

    const chromaFog = this.chromaTracks.update(beat, this.data?.noodle, context);
    this.updateGlsColors(beat, boosted, full);
    // (after the GLS colours: a probe's bake id may be lit by lights of the groups)
    this.updateBakedReflectionProbe(beat, boosted, songBpm);
    this.updateLightSegments(beat, boosted, songBpm);
    this.updateMaterialLights(beat, boosted, songBpm);
    this.transforms.update(beat, full);
    environment.enforceChromaRemoval();
    return chromaFog;
  }

  updateWorldLights(beat: number) {
    this.environment?.applyReflections(this.lightSegments);
    for (const segment of this.lightSegments) {
      this.position.fromArray(segment.localStart).applyMatrix4(segment.node.matrixWorld);
      segment.start[0] = this.position.x;
      segment.start[1] = this.position.y;
      segment.start[2] = this.position.z;
      this.position.fromArray(segment.localEnd).applyMatrix4(segment.node.matrixWorld);
      segment.end[0] = this.position.x;
      segment.end[1] = this.position.y;
      segment.end[2] = this.position.z;
    }
    this.updateDirectionalLights(beat);
    this.updateMapPointLights();
  }

  /**
   * The brightest light-ID tubes as point lights for a map's custom geometry (POINT_LIGHTS in the
   * lit shader): the game lights that geometry with the tubes' lights, this is the same in the
   * editor's forward renderer — a bounded handful, brightest first. Maps often drive hundreds of
   * tubes with one colour at once, so ties are broken by spreading the picks apart (a lone
   * brightest seed, then the brightest candidate far enough from those already picked).
   */
  private updateMapPointLights() {
    const candidates = this.mapPointLightCandidates;
    candidates.length = 0;
    for (const segment of this.lightSegments) {
      const color = segment.color;
      const intensity = segment.intensityMultiplier ?? 1;
      const brightness =
        (0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]) * intensity;
      if (brightness <= 0.00390625) continue;
      candidates.push({
        x: (segment.start[0] + segment.end[0]) * 0.5,
        y: (segment.start[1] + segment.end[1]) * 0.5,
        z: (segment.start[2] + segment.end[2]) * 0.5,
        brightness,
        color,
        intensity,
      });
    }
    candidates.sort((a, b) => b.brightness - a.brightness);
    const picks = this.mapPointLightPicks;
    picks.length = 0;
    const minSpacingSq = 36;
    for (const candidate of candidates) {
      if (picks.length >= MAP_POINT_LIGHT_COUNT) break;
      let spaced = true;
      for (const pick of picks) {
        const dx = candidate.x - pick.x;
        const dy = candidate.y - pick.y;
        const dz = candidate.z - pick.z;
        if (dx * dx + dy * dy + dz * dz < minSpacingSq) {
          spaced = false;
          break;
        }
      }
      if (spaced) picks.push(candidate);
    }
    for (const candidate of candidates) {
      if (picks.length >= MAP_POINT_LIGHT_COUNT) break;
      if (!picks.includes(candidate)) picks.push(candidate);
    }
    const positions = this.mapPointLights.positions.value;
    const colors = this.mapPointLights.colors.value;
    for (let index = 0; index < positions.length; index++) {
      const pick = picks[index];
      if (pick === undefined) {
        colors[index].set(0, 0, 0);
        continue;
      }
      positions[index].set(pick.x, pick.y, pick.z);
      colors[index].set(
        pick.color[0] * pick.intensity,
        pick.color[1] * pick.intensity,
        pick.color[2] * pick.intensity,
      );
    }
  }

  private rebuildTimelineCaches() {
    this.lightTimelinesByBinding.clear();
    this.lightTimelinesByEvents.clear();
    this.basicLightSampleMode = undefined;
    this.basicLightSamples.clear();
    this.resolvedBasicLightSamples.clear();
    this.latestTimelineBeats.clear();
    this.glsColorSamples.clear();
    rebuildEnvironmentLightEventCache(this.data, this.environment, {
      byType: this.lightEventsByType,
      byBinding: this.lightEventsByBinding,
      byBindingKey: this.lightEventsByBindingKey,
    });
  }

  private rebuildRuntime() {
    this.glsColorRuntime = [];
    this.glsStateFull = null;
    this.glsSegments.clear();
    this.glsMaterialLights.clear();
    this.glsDirectMaterials.length = 0;
    this.glsControllerSamples.clear();
    const data = this.data;
    const environment = this.environment;
    if (environment === null) {
      this.hasChromaMaterialTracks = false;
      this.transforms.clear();
      this.chromaTracks.clear();
      return;
    }
    this.hasChromaMaterialTracks = (environment.chromaMaterialTracks?.size ?? 0) > 0;
    const materialLightMats = new Set<ShaderMaterial>();
    for (const light of environment.materialLights) {
      for (const m of light.materials) materialLightMats.add(m);
    }
    if (data === null) {
      if (this.menuLightshowSeed === null) this.transforms.clear();
      else this.transforms.rebuildMenuLightshow(environment, this.menuLightshowSeed);
      return;
    }
    this.jsonTimeToSongBpmTime = createBpmConverter(data.bpmEvents, data.songBpm);

    for (const segment of environment.lightSegments) {
      for (const binding of segment.bindings) this.timelineForBinding(binding);
    }
    for (const light of environment.materialLights) {
      for (const binding of light.bindings) this.timelineForBinding(binding);
    }
    for (const light of environment.directionalLights) {
      for (const input of light.inputs) this.timelineForBinding(input.binding);
    }

    const colorGroupsById = new Map<number, typeof data.lightColorEventBoxGroups>();
    const colorGroupIds = new Set(environment.glsColorGroups.map((group) => group.groupId));
    if (colorGroupIds.size > 0) {
      for (const group of data.lightColorEventBoxGroups) {
        if (!colorGroupIds.has(group.id)) continue;
        const groups = colorGroupsById.get(group.id);
        if (groups === undefined) colorGroupsById.set(group.id, [group]);
        else groups.push(group);
      }
    }
    const glsColorSources = new Map<string, GlsColorSource>();
    for (const environmentGroup of environment.glsColorGroups) {
      const groups = colorGroupsById.get(environmentGroup.groupId) ?? [];
      const expanded = expandGlsEvents<LightColorEvent, EventBox<LightColorEvent>>(groups, environmentGroup.count);
      const expandedByElement = new Map<number, typeof expanded>();
      const targetIds = new Set(environmentGroup.targets.map((target) => target.id));
      for (const event of expanded) {
        if (!targetIds.has(event.element)) continue;
        const events = expandedByElement.get(event.element);
        if (events === undefined) expandedByElement.set(event.element, [event]);
        else events.push(event);
      }
      for (const target of environmentGroup.targets) {
        const sourceKey = `${String(environmentGroup.groupId)}:${String(environmentGroup.count)}:${String(target.id)}`;
        let source = glsColorSources.get(sourceKey);
        if (source === undefined) {
          source = {
            tween: glsColorTween(expandedByElement.get(target.id) ?? [], this.jsonTimeToSongBpmTime),
          };
          glsColorSources.set(sourceKey, source);
        }
        this.glsColorRuntime.push({
          groupId: environmentGroup.groupId,
          target,
          source,
          initialVisible: target.node?.visible,
          overlapsMaterialLight: target.materials.some((material) => materialLightMats.has(material)),
          lastR: Number.NaN,
          lastG: Number.NaN,
          lastB: Number.NaN,
          lastA: Number.NaN,
          lastHighlighted: false,
          initialMaterials: target.materials.map((material) => {
            const color = shaderColorUniform(material, target.colorProperty);
            const alpha = shaderNumberUniform(material, `${target.colorProperty}Alpha`);
            const multiplier = shaderUniformValue(material, '_ColorMultiplier');
            return {
              material,
              colorProperty: target.colorProperty,
              color: color?.clone(),
              alpha,
              multiplier,
            };
          }),
        });
      }
    }
    this.transforms.rebuild(
      environment,
      data,
      this.jsonTimeToSongBpmTime,
      (eventType) => this.lightEventsByType.get(eventType) ?? [],
    );
  }

  private applyDirectGlsMaterial(
    material: ShaderMaterial,
    controlled: ControlledLight,
    colorProperty: string,
    alphaProperty: string | undefined,
  ) {
    if (alphaProperty !== undefined) {
      const sent = material.uniforms[alphaProperty];
      if (sent !== undefined && typeof sent.value === 'number') sent.value = controlled.alpha;
    }
    const color = shaderColorUniform(material, colorProperty);
    if (color !== undefined) this.setControlledMaterialColor(color, controlled.color);
    const alpha = material.uniforms[`${colorProperty}Alpha`];
    if (alpha !== undefined) alpha.value = controlled.alpha;
    const multiplier = material.uniforms._ColorMultiplier;
    if (multiplier !== undefined && colorProperty === '_Color') multiplier.value = controlled.alpha;
  }

  private updateGlsColors(beat: number, boosted: boolean, full: boolean) {
    const modeChanged = this.glsStateFull !== full;
    this.glsStateFull = full;
    this.glsDirectMaterials.length = 0;
    this.glsColorSamples.clear();
    if (full) {
      if (modeChanged) {
        this.glsSegments.clear();
        this.glsMaterialLights.clear();
        this.glsControllerSamples.clear();
      }
      const samples = this.glsColorSamples;
      const highlight = this.highlight;
      const mustRewriteAllDirect = this.hasChromaMaterialTracks;
      for (const runtime of this.glsColorRuntime) {
        let sample = samples.get(runtime.source);
        if (sample === undefined) {
          sample = sampleGlsColorTween(runtime.source.tween, beat, this.colors, boosted);
          samples.set(runtime.source, sample);
        }
        const highlighted = highlight !== null && highlight.glsIds.get(runtime.groupId)?.has(runtime.target.id) === true;
        const r = sample.color[0];
        const g = sample.color[1];
        const b = sample.color[2];
        const a = sample.alpha;
        let controlled = runtime.lastControlled;
        const unchanged =
          !modeChanged &&
          controlled !== undefined &&
          runtime.lastR === r &&
          runtime.lastG === g &&
          runtime.lastB === b &&
          runtime.lastA === a &&
          runtime.lastHighlighted === highlighted;
        if (unchanged) {
          if (controlled !== undefined && (runtime.overlapsMaterialLight || mustRewriteAllDirect)) {
            for (const material of runtime.target.materials) {
              this.glsDirectMaterials.push({
                material,
                controlled,
                colorProperty: runtime.target.colorProperty,
                alphaProperty: runtime.target.alphaProperty,
              });
            }
          }
          continue;
        }
        const base = runtime.target.transform(sample.color, a);
        controlled = highlighted ? this.highlightSample(base) : base;
        runtime.lastR = r;
        runtime.lastG = g;
        runtime.lastB = b;
        runtime.lastA = a;
        runtime.lastHighlighted = highlighted;
        runtime.lastControlled = controlled;
        if (runtime.target.key !== undefined) this.glsControllerSamples.set(runtime.target.key, controlled);
        if (runtime.target.node !== undefined) {
          runtime.target.node.visible = highlighted ? (controlled.visible ?? true) : runtime.initialVisible !== false && (controlled.visible ?? true);
        }
        for (const segment of runtime.target.segments) this.glsSegments.set(segment, controlled);
        for (const light of runtime.target.materialLights) this.glsMaterialLights.set(light, controlled);
        if (runtime.overlapsMaterialLight || mustRewriteAllDirect) {
          for (const material of runtime.target.materials) {
            this.glsDirectMaterials.push({
              material,
              controlled,
              colorProperty: runtime.target.colorProperty,
              alphaProperty: runtime.target.alphaProperty,
            });
          }
        } else {
          for (const material of runtime.target.materials) {
            this.applyDirectGlsMaterial(material, controlled, runtime.target.colorProperty, runtime.target.alphaProperty);
          }
        }
      }
      return;
    }

    if (!modeChanged) return;
    this.glsSegments.clear();
    this.glsMaterialLights.clear();
    this.glsControllerSamples.clear();
    for (const runtime of this.glsColorRuntime) {
      runtime.lastControlled = undefined;
      if (runtime.target.node !== undefined && runtime.initialVisible !== undefined) {
        runtime.target.node.visible = runtime.initialVisible;
      }
      for (const initial of runtime.initialMaterials) {
        const color = shaderColorUniform(initial.material, initial.colorProperty);
        if (color !== undefined && initial.color !== undefined) color.copy(initial.color);
        const alpha = initial.material.uniforms[`${initial.colorProperty}Alpha`];
        if (initial.alpha !== undefined && alpha !== undefined) alpha.value = initial.alpha;
        if (initial.multiplier !== undefined && initial.material.uniforms._ColorMultiplier !== undefined) {
          initial.material.uniforms._ColorMultiplier.value = initial.multiplier;
        }
      }
    }
  }

  private updateLightSegments(beat: number, boosted: boolean, songBpm: number) {
    const environment = this.environment;
    if (environment === null) return;
    for (const [index, segment] of environment.lightSegments.entries()) {
      const output = this.lightSegments[index];
      if (output === undefined) continue;
      output.intensityMultiplier = segment.intensityMultiplier;
      const gls = this.glsSegments.get(segment);
      if (gls === undefined) this.sampleLightSegment(segment, output, beat, boosted, songBpm);
      else {
        output.color = gls.color;
        output.alpha = segment.alpha * gls.alpha;
      }
      if (!visibleInHierarchy(segment.node)) output.alpha = 0;
      const lengthAlpha = segment.multiplyLengthByAlpha
        ? evaluateAnimationCurve(segment.alphaToLengthCurve, output.alpha)
        : 1;
      const bloomLengthAlpha = segment.multiplyLengthByAlpha
        ? evaluateAnimationCurve(segment.alphaToBloomLengthCurve, output.alpha)
        : 1;
      const length = segment.baseLength * bloomLengthAlpha;
      output.localStart[1] = -length * segment.center;
      output.localEnd[1] = length * (1 - segment.center);
      output.endAlpha = (segment.endAlpha ?? 1) * lengthAlpha;
    }
  }

  private updateMaterialLights(beat: number, boosted: boolean, songBpm: number) {
    const environment = this.environment;
    if (environment === null) return;
    for (const light of environment.materialLights) {
      const gls = this.glsMaterialLights.get(light);
      const sampled =
        gls ??
        (light.combined === undefined
          ? this.sampleEnvironmentLight(light.bindings, beat, boosted, songBpm)
          : this.sampleCombinedMaterialLight(light.combined, beat, boosted, songBpm));
      if (sampled === null) continue;
      let controlled: ControlledLight;
      if (gls === undefined) {
        controlled = light.transform?.(sampled.color, sampled.alpha) ?? {
          color: sampled.color,
          alpha: Math.max(sampled.alpha * light.intensityMultiplier, light.minimumAlpha ?? 0),
          visible: true,
        };
      } else {
        // (the game's own group light: its strength is the group's brightness alone. The controller's
        //  minimum strength holds the light's shape open — Panic 2's spectrogram lasers are BoxLights
        //  with a baked glow — it cannot keep the light itself shining: applied here, a lamp whose
        //  group has no events would glow forever (a white column through the fog). It goes to the
        //  shape (applyAlpha below), never to the strength the material multiplies its colour by.)
        controlled = {
          ...gls,
          alpha: gls.alpha * light.intensityMultiplier,
        };
      }
      if (light.node !== undefined) {
        light.node.visible = light.initialVisible !== false && (controlled.visible ?? true);
      }
      light.applyAlpha?.(sampled.rawAlpha ?? sampled.alpha);
      const colorProperty = light.colorProperty ?? '_Color';
      for (const material of light.materials) {
        const color = shaderColorUniform(material, colorProperty);
        if (color !== undefined && light.combined?.setAlphaOnly !== true) {
          this.setControlledMaterialColor(color, controlled.color);
        }
        const alpha = material.uniforms[`${colorProperty}Alpha`];
        if (alpha !== undefined && light.combined?.setColorOnly !== true) alpha.value = controlled.alpha;
        const multiplier = material.uniforms._ColorMultiplier;
        if (multiplier !== undefined && colorProperty === '_Color' && light.combined?.setColorOnly !== true) {
          multiplier.value = controlled.alpha;
        }
      }
    }
    for (const { material, controlled, colorProperty, alphaProperty } of this.glsDirectMaterials) {
      // (the game's light may send its strength to another property as well: the spheres' gradient
      // intensity)
      if (alphaProperty !== undefined) {
        const sent = material.uniforms[alphaProperty];
        if (sent !== undefined && typeof sent.value === 'number') sent.value = controlled.alpha;
      }
      const color = shaderColorUniform(material, colorProperty);
      if (color !== undefined) this.setControlledMaterialColor(color, controlled.color);
      const alpha = material.uniforms[`${colorProperty}Alpha`];
      if (alpha !== undefined) alpha.value = controlled.alpha;
      const multiplier = material.uniforms._ColorMultiplier;
      if (multiplier !== undefined && colorProperty === '_Color') multiplier.value = controlled.alpha;
    }
  }

  private setControlledMaterialColor(target: Color, color: Rgb) {
    target.setRGB(...color);
  }

  private sampleCombinedMaterialLight(
    controller: NonNullable<LoadedEnvironment['materialLights'][number]['combined']>,
    beat: number,
    boosted: boolean,
    songBpm: number,
  ): ControlledLight {
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    for (const input of controller.inputs) {
      const sample = this.sampleEnvironmentLight(input.bindings, beat, boosted, songBpm);
      if (sample === null) continue;
      const inputAlpha =
        controller.mixType === 0
          ? Math.sqrt(Math.max(sample.alpha * input.intensity, 0))
          : sample.alpha * input.intensity;
      const weight = controller.multiplyColorByAlpha ? inputAlpha : 1;
      const inputRed = sample.color[0] * weight;
      const inputGreen = sample.color[1] * weight;
      const inputBlue = sample.color[2] * weight;
      if (controller.mixType === 0) {
        red = Math.max(red, inputRed);
        green = Math.max(green, inputGreen);
        blue = Math.max(blue, inputBlue);
        alpha = Math.max(alpha, inputAlpha);
      } else {
        red += inputRed;
        green += inputGreen;
        blue += inputBlue;
      }
    }

    if (controller.multiplyColorByAlpha) {
      red *= controller.intensity;
      green *= controller.intensity;
      blue *= controller.intensity;
      alpha *= controller.intensity;
      const grayscale = red * 0.299 + green * 0.587 + blue * 0.114;
      if (grayscale > controller.maxIntensity) {
        const scale = controller.maxIntensity / grayscale;
        red *= scale;
        green *= scale;
        blue *= scale;
        alpha *= scale;
      }
    } else {
      alpha = Math.min(alpha * controller.intensity, controller.maxIntensity);
    }
    const color: Rgb = controller.alphaIntoColor ? [alpha, alpha, alpha] : [red, green, blue];
    return { color, alpha, visible: true };
  }

  private sampleLightSegment(
    segment: EnvironmentLightSegment,
    output: EnvironmentLightSegment,
    beat: number,
    boosted: boolean,
    songBpm: number,
  ) {
    const sampled = this.sampleEnvironmentLight(segment.bindings, beat, boosted, songBpm);
    output.color = sampled?.color ?? segment.color;
    output.alpha =
      sampled === null ? (this.lightshowMode === 'none' ? 0 : segment.alpha) : segment.alpha * sampled.alpha;
  }

  /** Lights shown lit over whatever the show does (the editor's picked lights flashing): by event type,
   *  the map's light IDs; the colour and how strongly (0–1+) it covers the show. */
  private highlight: { ids: Map<number, Set<number>>; glsIds: Map<number, Set<number>>; color: Rgb; strength: number } | null = null;

  setHighlight(lights: readonly { type: number; id: number }[] | null, color: Rgb = [1, 1, 1], strength = 1) {
    this.glsStateFull = null;
    if (lights === null || lights.length === 0 || strength <= 0) {
      this.highlight = null;
      return;
    }
    const glsGroups = new Set(this.environment?.glsColorGroups.map((group) => group.groupId) ?? []);
    const ids = new Map<number, Set<number>>();
    const glsIds = new Map<number, Set<number>>();
    for (const light of lights) {
      const target = glsGroups.has(light.type) ? glsIds : ids;
      (target.get(light.type) ?? target.set(light.type, new Set()).get(light.type)!).add(light.id);
    }
    const sameIds = (left: Map<number, Set<number>>, right: Map<number, Set<number>>) =>
      [...left].every(([type, set]) => right.get(type)?.size === set.size && [...set].every((id) => right.get(type)!.has(id)));
    const same = this.highlight !== null && sameIds(ids, this.highlight.ids) && sameIds(glsIds, this.highlight.glsIds);
    this.highlight = {
      ids: same ? this.highlight!.ids : ids,
      glsIds: same ? this.highlight!.glsIds : glsIds,
      color,
      strength,
    };
  }

  /** Whether a light's binding is one of the highlighted lights (a map light ID reaches it). */
  private isHighlighted(binding: EnvironmentLightBinding) {
    const highlight = this.highlight;
    if (highlight === null) return false;
    const ids = highlight.ids.get(binding.eventType);
    if (ids === undefined) return false;
    for (const id of ids) {
      const target = binding.lightIdRemap.find(([source]) => source === id)?.[1] ?? id;
      if (target === binding.lightId) return true;
    }
    return false;
  }

  private highlightSample(sample: null): ResolvedBindingSample | null;
  private highlightSample(sample: ControlledLight): ResolvedBindingSample;
  private highlightSample(sample: ControlledLight | null): ResolvedBindingSample | null;
  private highlightSample(sample: ControlledLight | null): ControlledLight | ResolvedBindingSample | null {
    const highlight = this.highlight;
    if (highlight === null) return sample;
    const k = Math.min(1, highlight.strength);
    const base = sample?.color ?? [0, 0, 0];
    const alpha = Math.max(sample?.alpha ?? 0, highlight.strength);
    const color: Rgb = [base[0] + (highlight.color[0] - base[0]) * k, base[1] + (highlight.color[1] - base[1]) * k, base[2] + (highlight.color[2] - base[2]) * k];
    return { color, alpha, rawAlpha: alpha, stateAlpha: alpha, fading: false };
  }

  private sampleEnvironmentLight(bindings: EnvironmentLightBinding[], beat: number, boosted: boolean, songBpm: number) {
    const sampled = this.sampleEnvironmentLightOwn(bindings, beat, boosted, songBpm);
    if (!bindings.some((binding) => this.isHighlighted(binding))) return sampled;
    return this.highlightSample(sampled);
  }

  private sampleEnvironmentLightOwn(bindings: EnvironmentLightBinding[], beat: number, boosted: boolean, songBpm: number) {
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    let binding: EnvironmentLightBinding | undefined;
    let latest = Number.NEGATIVE_INFINITY;
    for (const candidate of bindings) {
      const timeline = this.timelineForBinding(candidate);
      let eventBeat = this.latestTimelineBeats.get(timeline);
      if (eventBeat === undefined) {
        eventBeat = latestBasicLightTimelineBeat(timeline, beat);
        this.latestTimelineBeats.set(timeline, eventBeat);
      }
      if (binding === undefined || eventBeat >= latest) {
        binding = candidate;
        latest = eventBeat;
      }
    }
    if (binding === undefined) return null;
    return this.sampleEnvironmentBinding(binding, beat, boosted, songBpm);
  }

  private sampleEnvironmentBinding(binding: EnvironmentLightBinding, beat: number, boosted: boolean, songBpm: number) {
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    if (this.data === null && this.menuLightshowSeed !== null) {
      return this.sampleMenuLight(
        this.menuLightshowSeed,
        binding.eventType,
        binding.lightId,
        binding.invertColorScheme,
        beat,
      );
    }
    const timeline = lightTimelineForMode(this.lightshowMode, this.timelineForBinding(binding));
    return this.sampleBasicTimeline(
      timeline,
      beat,
      boosted,
      songBpm,
      binding.offIntensity,
      binding.lightOnStart,
      binding.invertColorScheme,
    );
  }

  private sampleEventType(eventType: number, beat: number, boosted: boolean, songBpm: number) {
    if (this.data === null && this.menuLightshowSeed !== null) {
      return this.sampleMenuLight(this.menuLightshowSeed, eventType, 0, false, beat);
    }
    const events = this.lightEventsByType.get(eventType);
    if (events === undefined) return null;
    const sourceTimeline = this.lightTimelinesByEvents.get(events) ?? createBasicLightTimeline(events);
    this.lightTimelinesByEvents.set(events, sourceTimeline);
    const timeline = lightTimelineForMode(this.lightshowMode, sourceTimeline);
    return this.sampleBasicTimeline(timeline, beat, boosted, songBpm, 0, false, false);
  }

  private sampleBasicTimeline(
    timeline: BasicLightTimeline,
    beat: number,
    boosted: boolean,
    songBpm: number,
    offIntensity: number,
    lightOnStart: boolean,
    invertColorScheme: boolean,
  ) {
    let samplesByOffIntensity = this.basicLightSamples.get(timeline);
    if (samplesByOffIntensity === undefined) {
      samplesByOffIntensity = new Map();
      this.basicLightSamples.set(timeline, samplesByOffIntensity);
    }
    let samplesByLightOnStart = samplesByOffIntensity.get(offIntensity);
    if (samplesByLightOnStart === undefined) {
      samplesByLightOnStart = [undefined, undefined];
      samplesByOffIntensity.set(offIntensity, samplesByLightOnStart);
    }
    const lightOnStartIndex = lightOnStart ? 1 : 0;
    let sample = samplesByLightOnStart[lightOnStartIndex];
    if (sample === undefined) {
      sample = sampleBasicLightTimeline(timeline, beat, {
        songBpm,
        offIntensity,
        lightOnStart,
        normalAlpha: boosted ? GAME_LIGHT_BOOST_NORMAL_ALPHA : GAME_LIGHT_NORMAL_ALPHA,
        highlightAlpha: GAME_LIGHT_HIGHLIGHT_ALPHA,
      });
      samplesByLightOnStart[lightOnStartIndex] = sample;
    }
    let resolvedByInversion = this.resolvedBasicLightSamples.get(sample);
    if (resolvedByInversion === undefined) {
      resolvedByInversion = [undefined, undefined];
      this.resolvedBasicLightSamples.set(sample, resolvedByInversion);
    }
    const inversionIndex = invertColorScheme ? 1 : 0;
    const cached = resolvedByInversion[inversionIndex];
    if (cached !== undefined) return cached;
    const alpha = resolveBasicLightAlpha(sample);
    const resolved = {
      color: resolveBasicLightColor(sample, this.colors, invertColorScheme, boosted),
      alpha: sample.fading === true ? Math.max(alpha, 0) : alpha,
      rawAlpha: alpha,
      // event envelope without the chroma color alpha; game directional lights ignore it
      stateAlpha: sample.fading === true ? Math.max(sample.alpha, 0) : sample.alpha,
      fading: sample.fading === true,
    };
    resolvedByInversion[inversionIndex] = resolved;
    return resolved;
  }

  private updateBakedReflectionProbe(beat: number, boosted: boolean, songBpm: number) {
    const probe = this.environment?.bakedReflectionProbe;
    if (probe === undefined) return;
    for (const color of probe.lightColors) color.set(0, 0, 0, 0);
    for (const light of probe.lights) {
      const output = probe.lightColors[light.bakeId - 1];
      if (output === undefined) continue;
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (const input of light.inputs) {
        const sample =
          input.reference !== undefined
            ? (this.glsControllerSamples.get(referenceKey(input.reference)) ?? null)
            : this.sampleEventType(input.lightId, beat, boosted, songBpm);
        if (sample === null) continue;
        const inputAlpha = ('rawAlpha' in sample ? sample.rawAlpha : undefined) ?? sample.alpha;
        const colorWeight = linearToGammaSpace(inputAlpha) * input.intensity;
        const inputRed = sample.color[0] * colorWeight;
        const inputGreen = sample.color[1] * colorWeight;
        const inputBlue = sample.color[2] * colorWeight;
        const inputHighlight = inputAlpha * 2 * input.intensity * input.probeHighlightsIntensityMultiplier;
        if (light.mixType === 0) {
          red = Math.max(red, inputRed);
          green = Math.max(green, inputGreen);
          blue = Math.max(blue, inputBlue);
          alpha = Math.max(alpha, inputHighlight);
        } else {
          red += inputRed;
          green += inputGreen;
          blue += inputBlue;
          alpha += inputHighlight;
        }
      }
      this.directionalLightLinear
        .setRGB(red * light.probeIntensity, green * light.probeIntensity, blue * light.probeIntensity)
        .convertSRGBToLinear();
      output.set(
        this.directionalLightLinear.r,
        this.directionalLightLinear.g,
        this.directionalLightLinear.b,
        alpha * light.probeIntensity,
      );
    }
  }

  private prepareBasicLightSamples(beat: number, boosted: boolean, songBpm: number) {
    if (
      this.basicLightSampleBeat === beat &&
      this.basicLightSampleBoosted === boosted &&
      this.basicLightSampleSongBpm === songBpm &&
      this.basicLightSampleMode === this.lightshowMode &&
      this.basicLightSampleColors === this.colors
    ) {
      return;
    }
    this.basicLightSampleBeat = beat;
    this.basicLightSampleBoosted = boosted;
    this.basicLightSampleSongBpm = songBpm;
    this.basicLightSampleMode = this.lightshowMode;
    this.basicLightSampleColors = this.colors;
    this.basicLightSamples.clear();
    this.resolvedBasicLightSamples.clear();
    this.latestTimelineBeats.clear();
    this.menuLightSamples.clear();
  }

  private sampleMenuLight(seed: number, eventType: number, lightId: number, invertColorScheme: boolean, beat: number) {
    const key = `${eventType}:${lightId}:${invertColorScheme ? 1 : 0}`;
    const cached = this.menuLightSamples.get(key);
    if (cached !== undefined) return cached;
    const channel = Math.imul(eventType + 1, 4_099) ^ lightId;
    const period = 9 + menuLightshowRandom(seed, channel, 0) * 5;
    const position = (beat + menuLightshowRandom(seed, channel, 1) * period) / period;
    const step = Math.floor(position);
    const amount = MathUtils.smoothstep(position - step, 0.68, 1);
    const left = invertColorScheme ? this.colors.environmentRight : this.colors.environmentLeft;
    const right = invertColorScheme ? this.colors.environmentLeft : this.colors.environmentRight;
    const state = (stateStep: number) => {
      const stateRandom = menuLightshowRandom(seed, channel, stateStep + 2);
      const color = menuLightshowRandom(seed, channel ^ 0x5bd1e995, stateStep) < 0.5 ? left : right;
      const alpha = stateRandom < 0.22 ? 0 : 0.48 + menuLightshowRandom(seed, channel ^ 0x27d4eb2d, stateStep) * 0.24;
      return { color, alpha };
    };
    const current = state(step);
    const next = state(step + 1);
    const mixedColor: Rgb = [
      MathUtils.lerp(current.color[0], next.color[0], amount),
      MathUtils.lerp(current.color[1], next.color[1], amount),
      MathUtils.lerp(current.color[2], next.color[2], amount),
    ];
    const palettePeriod = 24;
    const palettePosition = (beat + menuLightshowRandom(seed, 0x68bc21eb, 0) * palettePeriod) / palettePeriod;
    const paletteStep = Math.floor(palettePosition);
    const infectionOffset = menuLightshowRandom(seed, channel ^ 0x165667b1, paletteStep);
    const infectionStart = 0.56 + infectionOffset * 0.3;
    const paletteAmount = MathUtils.smoothstep(palettePosition - paletteStep, infectionStart, infectionStart + 0.14);
    const paletteColor = (paletteIndex: number) => {
      const palette = menuLightshowRandom(seed, 0x68bc21eb, paletteIndex + 1);
      if (palette < 0.2) return this.colors.environmentLeft;
      if (palette < 0.4) return this.colors.environmentRight;
      return mixedColor;
    };
    const currentPalette = paletteColor(paletteStep);
    const nextPalette = paletteColor(paletteStep + 1);
    const alpha = MathUtils.lerp(current.alpha, next.alpha, amount);
    const sample: ResolvedBindingSample = {
      color: [
        MathUtils.lerp(currentPalette[0], nextPalette[0], paletteAmount),
        MathUtils.lerp(currentPalette[1], nextPalette[1], paletteAmount),
        MathUtils.lerp(currentPalette[2], nextPalette[2], paletteAmount),
      ],
      alpha,
      stateAlpha: alpha,
      fading: (amount > 0 && amount < 1) || (paletteAmount > 0 && paletteAmount < 1),
      visible: true,
    };
    this.menuLightSamples.set(key, sample);
    return sample;
  }

  private eventsForBinding(binding: EnvironmentLightBinding) {
    const cached = this.lightEventsByBinding.get(binding);
    if (cached !== undefined) return cached;
    const events = this.lightEventsByBindingKey.get(lightBindingKey(binding)) ?? [];
    this.lightEventsByBinding.set(binding, events);
    return events;
  }

  private timelineForBinding(binding: EnvironmentLightBinding) {
    const cached = this.lightTimelinesByBinding.get(binding);
    if (cached !== undefined) return cached;
    const events = this.eventsForBinding(binding);
    const timeline = this.lightTimelinesByEvents.get(events) ?? createBasicLightTimeline(events);
    this.lightTimelinesByBinding.set(binding, timeline);
    this.lightTimelinesByEvents.set(events, timeline);
    return timeline;
  }

  private updateDirectionalLights(beat: number) {
    const { colors, directions, positions, radii } = this.directionalLights;
    for (const color of colors) color.set(0, 0, 0);
    const environment = this.environment;
    if (environment === null) return;
    const boosted = isFullLightshowMode(this.lightshowMode)
      ? boostAt(this.lightEventsByType.get(5) ?? [], beat)
      : false;
    const songBpm = this.data?.songBpm ?? 120;
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    for (let index = 0; index < Math.min(environment.directionalLights.length, 5); index++) {
      const light = environment.directionalLights[index];
      if (light === undefined) continue;
      const direction = directions[index];
      const color = colors[index];
      const position = positions[index];
      if (direction === undefined || color === undefined || position === undefined) return;
      light.node.getWorldDirection(direction);
      light.node.getWorldPosition(position);
      radii[index] = light.radius;
      const glsInputs = light.glsInputs ?? [];
      if (light.inputs.length === 0 && glsInputs.length > 0) {
        for (const input of glsInputs) {
          const sample = this.glsControllerSamples.get(input.key);
          if (sample === undefined) continue;
          const weightedAlpha = sample.alpha * input.intensity;
          const alpha = light.mixType === 0 ? Math.sqrt(Math.max(weightedAlpha, 0)) : weightedAlpha;
          const colorWeight = light.multiplyColorByAlpha ? alpha : 1;
          const [r, g, b] = sample.color;
          if (light.mixType === 0) {
            color.x = Math.max(color.x, r * colorWeight);
            color.y = Math.max(color.y, g * colorWeight);
            color.z = Math.max(color.z, b * colorWeight);
          } else {
            color.x += r * colorWeight;
            color.y += g * colorWeight;
            color.z += b * colorWeight;
          }
        }
        if (light.multiplyColorByAlpha) {
          color.multiplyScalar(light.controllerIntensity);
          const grayscale = color.x * 0.299 + color.y * 0.587 + color.z * 0.114;
          if (grayscale > light.maxIntensity) color.multiplyScalar(light.maxIntensity / grayscale);
        }
        color.multiplyScalar(light.intensity);
        this.directionalLightLinear.setRGB(color.x, color.y, color.z).convertSRGBToLinear();
        color.set(this.directionalLightLinear.r, this.directionalLightLinear.g, this.directionalLightLinear.b);
        continue;
      }
      if (light.inputs.length === 0) {
        color.fromArray(light.color).multiplyScalar(light.intensity);
        this.directionalLightLinear.setRGB(color.x, color.y, color.z).convertSRGBToLinear();
        color.set(this.directionalLightLinear.r, this.directionalLightLinear.g, this.directionalLightLinear.b);
        continue;
      }
      // game combines in gamma space and converts once at upload (LightManager)
      for (const input of light.inputs) {
        const sample = this.sampleEnvironmentBinding(input.binding, beat, boosted, songBpm);
        const weightedAlpha = sample.stateAlpha * input.intensity;
        const alpha = light.mixType === 0 ? Math.sqrt(Math.max(weightedAlpha, 0)) : weightedAlpha;
        const colorWeight = light.multiplyColorByAlpha ? alpha : 1;
        const [r, g, b] = sample.color;
        if (light.mixType === 0) {
          color.x = Math.max(color.x, r * colorWeight);
          color.y = Math.max(color.y, g * colorWeight);
          color.z = Math.max(color.z, b * colorWeight);
        } else {
          color.x += r * colorWeight;
          color.y += g * colorWeight;
          color.z += b * colorWeight;
        }
      }
      if (light.multiplyColorByAlpha) {
        color.multiplyScalar(light.controllerIntensity);
        const grayscale = color.x * 0.299 + color.y * 0.587 + color.z * 0.114;
        if (grayscale > light.maxIntensity) color.multiplyScalar(light.maxIntensity / grayscale);
      }
      color.multiplyScalar(light.intensity);
      this.directionalLightLinear.setRGB(color.x, color.y, color.z).convertSRGBToLinear();
      color.set(this.directionalLightLinear.r, this.directionalLightLinear.g, this.directionalLightLinear.b);
    }
  }
}
