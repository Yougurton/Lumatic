// SPDX-License-Identifier: GPL-2.0-only
import { NO_ADJUSTMENT, type Adjustment } from './lighting/adjust';
import { absorbAiSummary, summarizeAiProvenance } from './map/ai-provenance';
import { checkMap } from './notes/checks';
import { checkScene } from './scene/env-checks';
import { jumpOf } from './notes/jump';
import { ARRAY_KINDS, arrayCount, defaultArray, type ArrayKind, type SceneArray } from './scene/env-array';
import { ALL_PARTS, MOTION_KINDS, type AnimKey, type AnimPart, type MotionKind, type SceneAnim, type SceneMotion } from './scene/env-anim';
import {
  PRESETS as ENV_PRESETS,
  SHADERS,
  SHAPES,
  collectSceneTracks,
  environmentParts,
  findSceneGroup,
  isLightShader,
  type EnvironmentMods,
  type FogValues,
  type LookupMethod,
  type SceneEdit,
  type SceneGroup,
  type SceneMaterial,
  type SceneObject,
  type ScenePivot,
  type TubeValues,
} from './scene/environment-mods';
import { EFFECTS as LIGHT_EFFECT_CARDS } from './lighting/effect-cards';
import type { Effect, EffectKind, EffectParams } from './lighting/effects';
import { newColorBox, newRotationBox, type GlsData } from './lighting/gls';
import { DEFAULT_LASER_MOVE, type LaserMove } from './lighting/lasers';
import { colorsOf, type MapColors } from './map/map-colors';
import { difficultyFile, loadProject, projectFileName } from './map/map-io';
import {
  findGroup,
  groupLights,
  newId,
  type ClipColor,
  type EndMode,
  type GroupItem,
  type LightClip,
  type LightGroup,
  type LightRef,
  type RawEvent,
  type Rgb,
  type StartMode,
} from './model';
import { emptyObjects, type MapArc, type MapBomb, type MapChain, type MapNote, type MapObjects, type MapWall, type ObjectKind } from './notes/notes';
import { pickOnsets } from './audio/onsets';
import { appPresets, insertPreset, mapPresets } from './lighting/presets';
import {
  DEFAULT_GLITCH,
  DEFAULT_SPIN,
  DEFAULT_STEPS,
  newGlitchBlock,
  newLaserBlock,
  newPose,
  newRingBlock,
  newSpinBlock,
  newStepsBlock,
  newZoomBlock,
  type RingBlock,
  type RingPose,
} from './lighting/rings';
import { SCENE_EFFECT_CARDS } from './scene/scene-effect-cards';
import { captureScenePresetFromSelection, deleteScenePreset, loadScenePresets, upsertScenePreset, type SceneEffectPreset } from './scene/scene-presets';
import { settings } from './ui/settings';
import { soundLevels } from './audio/sound-effect';
import { BPM_EVENT_TYPE, type Editor, type Row } from './editor';
import type { FlyCamera } from './preview/fly-camera';
import type { Preview } from './preview/preview';

export interface AutomationDeps {
  editor: Editor;
  preview: Preview;
  fly: FlyCamera;
  detachedPreview: { readonly active: boolean };
  setTab: (tab: 'lights' | 'notes', environment?: boolean) => void;
  refreshToolbar: () => void;
}

type Params = Record<string, unknown>;

const round4 = (v: number) => Math.round(v * 10000) / 10000;
const asNum = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const asOptNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const asStr = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const asBool = (v: unknown, fallback = false) => (typeof v === 'boolean' ? v : fallback);

function asVec3(v: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(v) || v.length < 3) return [...fallback];
  return [asNum(v[0], fallback[0]), asNum(v[1], fallback[1]), asNum(v[2], fallback[2])];
}

function asVec4(v: unknown, fallback: [number, number, number, number]): [number, number, number, number] {
  if (!Array.isArray(v) || v.length < 3) return [...fallback];
  return [asNum(v[0], fallback[0]), asNum(v[1], fallback[1]), asNum(v[2], fallback[2]), asNum(v[3], fallback[3])];
}

function parseHexRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (m === null) return null;
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function parseRgb(v: unknown, fallback: Rgb = [1, 1, 1]): Rgb {
  if (typeof v === 'string') return parseHexRgb(v) ?? [...fallback];
  if (Array.isArray(v) && v.length >= 3) {
    const r = asNum(v[0], fallback[0]);
    const g = asNum(v[1], fallback[1]);
    const b = asNum(v[2], fallback[2]);
    // Accept 0..255 if any channel > 2
    if (r > 2 || g > 2 || b > 2) return [r / 255, g / 255, b / 255];
    return [r, g, b];
  }
  return [...fallback];
}

function parseClipColor(v: unknown, fallback: ClipColor = { ref: 'left', brightness: 1 }): ClipColor {
  if (v === null || v === undefined) return structuredClone(fallback);
  if (typeof v === 'string') {
    const lower = v.trim().toLowerCase();
    if (lower === 'left' || lower === 'right' || lower === 'white') return { ref: lower, brightness: fallback.brightness };
    const hex = parseHexRgb(lower);
    if (hex !== null) return { ref: 'custom', rgb: hex, brightness: fallback.brightness };
    return structuredClone(fallback);
  }
  if (Array.isArray(v) && v.length >= 3) {
    return { ref: 'custom', rgb: parseRgb(v), brightness: asNum(v[3], fallback.brightness) };
  }
  if (typeof v === 'object') {
    const o = v as Params;
    const brightness = Math.max(0, asNum(o.brightness, fallback.brightness));
    if (o.rgb !== undefined) return { ref: 'custom', rgb: parseRgb(o.rgb), brightness };
    if (typeof o.hex === 'string') {
      const hex = parseHexRgb(o.hex);
      if (hex !== null) return { ref: 'custom', rgb: hex, brightness };
    }
    const ref = o.ref;
    if (ref === 'left' || ref === 'right' || ref === 'white') return { ref, brightness };
    if (ref === 'custom') return { ref: 'custom', rgb: parseRgb(o.rgb, [1, 1, 1]), brightness };
  }
  return structuredClone(fallback);
}

function parsePivot(v: unknown): ScenePivot | undefined {
  if (v === 'center' || v === 'origin') return v;
  if (Array.isArray(v) && v.length >= 3) return asVec3(v, [0, 0, 0]);
  return undefined;
}

function normalizeSceneTarget(editor: Editor, raw: string): string {
  const s = raw.trim();
  if (s === 'fog' || s === 'player') return s;
  if (s.startsWith('o:') || s.startsWith('g:') || s.startsWith('grp:') || s.startsWith('m:')) return s;
  if (s.startsWith('mat:')) return `m:${s.slice(4)}`;
  // Allow bare object uid or group id
  if (editor.sceneObjects().some((o) => o.uid === s || `${o.uid}#` === s.slice(0, o.uid.length + 1))) return `o:${s}`;
  if (findSceneGroup(editor.sceneGroups(), s) !== null) return `grp:${s}`;
  if (editor.sceneMaterials()[s] !== undefined) return `m:${s}`;
  return s;
}

function serializeLightGroup(group: LightGroup): Record<string, unknown> {
  return {
    id: group.id,
    name: group.name,
    takesLights: group.takesLights === true,
    items: group.items.map((item) =>
      item.kind === 'light' ? { kind: 'light', type: item.type, id: item.id } : serializeLightGroup(item),
    ),
  };
}

function serializeSceneGroup(group: SceneGroup, editor: Editor): Record<string, unknown> {
  return {
    id: group.id,
    name: group.name,
    color: group.color,
    members: group.members,
    pivot: group.pivot,
    resolvedPivot: editor.sceneGroupPivot(group.id),
    rig: group.rig === true,
    children: (group.children ?? []).map((c) => serializeSceneGroup(c, editor)),
  };
}

function findLightRow(editor: Editor, params: Params): Row | null {
  const rowKey = asStr(params.rowKey);
  if (rowKey !== '') return editor.rows.find((r) => r.key === rowKey) ?? null;
  const groupId = asStr(params.groupId || params.target);
  if (groupId !== '') {
    const found = findGroup(editor.groups, groupId);
    if (found !== null) {
      return (
        editor.rows.find((r) => r.kind === 'custom' && r.group.id === groupId) ?? {
          kind: 'custom',
          key: `u${found.group.id}`,
          group: found.group,
          label: found.group.name,
          expanded: false,
          depth: 0,
          parent: null,
        }
      );
    }
  }
  const type = asOptNum(params.type);
  if (type !== undefined) {
    const ids = Array.isArray(params.ids) ? params.ids.map((n) => Math.round(Number(n))).filter(Number.isFinite) : null;
    if (ids !== null && ids.length === 1) {
      return { kind: 'light', key: `l${type}:${ids[0]!}`, type, id: ids[0]!, label: `#${ids[0]!}`, depth: 1, parent: null };
    }
    const existing = editor.rows.find((r) => r.kind === 'group' && r.type === type);
    if (existing !== undefined) return existing;
    return { kind: 'group', key: `g${type}`, type, label: `Type ${type}`, expanded: false, lights: editor.lightsByType.get(type) ?? [], depth: 0 };
  }
  return null;
}

function parseSceneArray(raw: unknown, base: { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] }): SceneArray {
  const o = (raw !== null && typeof raw === 'object' ? raw : {}) as Params;
  const kind = ARRAY_KINDS.includes(o.kind as ArrayKind) ? (o.kind as ArrayKind) : 'row';
  const def = defaultArray(kind, base);
  if (kind === 'row' && def.kind === 'row') {
    return {
      kind: 'row',
      count: Math.max(1, Math.min(500, Math.round(asNum(o.count, def.count)))),
      step: asVec3(o.step, def.step),
      turn: asVec3(o.turn, def.turn),
      grow: asNum(o.grow, def.grow),
    };
  }
  if (kind === 'circle' && def.kind === 'circle') {
    const axisRaw = Math.round(asNum(o.axis, def.axis));
    const axis: 0 | 1 | 2 = axisRaw === 0 || axisRaw === 2 ? axisRaw : 1;
    return {
      kind: 'circle',
      count: Math.max(1, Math.min(500, Math.round(asNum(o.count, def.count)))),
      axis,
      centre: asVec3(o.centre ?? o.center, def.centre),
      angle: asNum(o.angle, def.angle),
      face: asBool(o.face, def.face),
    };
  }
  if (kind === 'grid' && def.kind === 'grid') {
    const c = asVec3(o.counts, def.counts);
    return {
      kind: 'grid',
      counts: [Math.max(1, Math.round(c[0])), Math.max(1, Math.round(c[1])), Math.max(1, Math.round(c[2]))],
      steps: asVec3(o.steps, def.steps),
    };
  }
  if (kind === 'line' && def.kind === 'line') {
    return {
      kind: 'line',
      count: Math.max(1, Math.min(500, Math.round(asNum(o.count, def.count)))),
      end: asVec3(o.end, def.end),
      bend: asVec3(o.bend, def.bend),
    };
  }
  const sDef = def as Extract<SceneArray, { kind: 'scatter' }>;
  return {
    kind: 'scatter',
    count: Math.max(1, Math.min(500, Math.round(asNum(o.count, sDef.count)))),
    size: asVec3(o.size, sDef.size),
    turn: asNum(o.turn, sDef.turn),
    sizeFrom: asNum(o.sizeFrom, sDef.sizeFrom),
    sizeTo: asNum(o.sizeTo, sDef.sizeTo),
    seed: Math.round(asNum(o.seed, sDef.seed)),
  };
}

function buildMotionPatch(raw: Params): Partial<SceneMotion> {
  const patch: Partial<SceneMotion> = {};
  const setNum = (k: keyof SceneMotion, v: unknown) => {
    const n = asOptNum(v);
    if (n !== undefined) (patch as Record<string, unknown>)[k] = n;
  };
  setNum('axis', raw.axis);
  setNum('period', raw.period);
  setNum('size', raw.size);
  setNum('smooth', raw.smooth);
  setNum('repeat', raw.repeat);
  setNum('decay', raw.decay);
  setNum('seed', raw.seed);
  setNum('spread', raw.spread);
  setNum('falloff', raw.falloff);
  setNum('eqGain', raw.eqGain);
  setNum('eqLowHz', raw.eqLowHz);
  setNum('eqHighHz', raw.eqHighHz);
  setNum('eqRelease', raw.eqRelease);
  setNum('eqStep', raw.eqStep);
  setNum('eqDelay', raw.eqDelay);
  setNum('layer', raw.layer);
  if (typeof raw.reverse === 'boolean') patch.reverse = raw.reverse;
  if (typeof raw.turn === 'boolean') patch.turn = raw.turn;
  if (typeof raw.pingPong === 'boolean') patch.pingPong = raw.pingPong;
  if (typeof raw.eqAnchorBase === 'boolean') patch.eqAnchorBase = raw.eqAnchorBase;
  if (typeof raw.aroundPivot === 'boolean') patch.aroundPivot = raw.aroundPivot;
  if (typeof raw.source === 'string') patch.source = raw.source;
  if (typeof raw.easing === 'string') patch.easing = raw.easing;
  if (typeof raw.part === 'string' && (raw.part === 'position' || raw.part === 'rotation' || raw.part === 'scale')) patch.part = raw.part;
  if (typeof raw.visMode === 'string') patch.visMode = raw.visMode as SceneMotion['visMode'];
  if (typeof raw.visStyle === 'string') patch.visStyle = raw.visStyle as SceneMotion['visStyle'];
  if (typeof raw.band === 'string') patch.band = raw.band as SceneMotion['band'];
  if (typeof raw.eqMode === 'string') patch.eqMode = raw.eqMode as SceneMotion['eqMode'];
  if (typeof raw.order === 'string') patch.order = raw.order as SceneMotion['order'];
  if (typeof raw.parentTarget === 'string') patch.parentTarget = raw.parentTarget;
  if (Array.isArray(raw.offset)) patch.offset = raw.offset.map((n) => asNum(n, 0));
  if (Array.isArray(raw.deltaPos)) patch.deltaPos = asVec3(raw.deltaPos, [0, 0, 0]);
  if (Array.isArray(raw.deltaRot)) patch.deltaRot = asVec3(raw.deltaRot, [0, 0, 0]);
  if (Array.isArray(raw.deltaScale)) patch.deltaScale = asVec3(raw.deltaScale, [1, 1, 1]);
  return patch;
}

function buildEffectParams(raw: Params, fallbackColor: ClipColor): Partial<EffectParams> {
  const out: Partial<EffectParams> = {};
  if (raw.color !== undefined) out.color = parseClipColor(raw.color, fallbackColor);
  if (raw.color2 !== undefined) out.color2 = raw.color2 === null ? null : parseClipColor(raw.color2, fallbackColor);
  if (typeof raw.hsv === 'boolean') out.hsv = raw.hsv;
  if (typeof raw.startMode === 'string') out.startMode = raw.startMode as StartMode;
  if (typeof raw.endMode === 'string') out.endMode = raw.endMode as EndMode;
  if (typeof raw.direction === 'string') out.direction = raw.direction as EffectParams['direction'];
  if (typeof raw.pattern === 'string') out.pattern = raw.pattern as EffectParams['pattern'];
  if (typeof raw.shape === 'string') out.shape = raw.shape as EffectParams['shape'];
  if (typeof raw.wobble === 'string') out.wobble = raw.wobble as EffectParams['wobble'];
  if (typeof raw.hueBy === 'string') out.hueBy = raw.hueBy as EffectParams['hueBy'];
  if (typeof raw.hueInvert === 'boolean') out.hueInvert = raw.hueInvert;
  if (typeof raw.soundMode === 'string') out.soundMode = raw.soundMode as EffectParams['soundMode'];
  if (typeof raw.soundColorBy === 'string') out.soundColorBy = raw.soundColorBy as EffectParams['soundColorBy'];
  if (raw.peakColor !== undefined) out.peakColor = raw.peakColor === null ? null : parseClipColor(raw.peakColor, fallbackColor);
  if (raw.vibratoWaveColor !== undefined) out.vibratoWaveColor = raw.vibratoWaveColor === null ? null : parseClipColor(raw.vibratoWaveColor, fallbackColor);
  for (const key of [
    'fadeIn', 'fadeOut', 'pulse', 'spacing', 'repeats', 'rate', 'duty', 'density', 'seed',
    'floor', 'tremor', 'vibratoLag', 'vibratoHue', 'vibratoIn', 'vibratoOut',
    'hueShift', 'hueStep', 'gain', 'lowHz', 'highHz', 'soundStep', 'release', 'soundDelay', 'peakFall',
  ] as const) {
    const n = asOptNum(raw[key]);
    if (n !== undefined) (out as Record<string, unknown>)[key] = n;
  }
  return out;
}

/** Creates the full authoring RPC handler exposed on `window.chroeditor.automation.rpc`. */
export function createAutomationRpc(deps: AutomationDeps) {
  const { editor, preview, fly, detachedPreview, setTab, refreshToolbar } = deps;

  const requireProject = () => {
    if (editor.project === null) throw new Error('No map/difficulty is open in Lumatic. Call lumatic_open first.');
    return editor.project;
  };

  const getState = () => {
    const pose = preview.view.cameraPose();
    return {
      map: editor.map === null ? null : editor.map.folder.name,
      difficulty: editor.row === null ? null : editor.row.key,
      environment: editor.row?.environmentId ?? null,
      beat: round4(editor.playhead()),
      bpm: editor.bpmAt(editor.playhead()),
      durationBeats: round4(editor.secondsToBeat(editor.duration)),
      playing: editor.isPlaying(),
      previewDetached: detachedPreview.active,
      mode: editor.envMode ? 'scene' : editor.tab,
      workbench: !editor.scenePreviewRender,
      workbenchLightEvents: editor.workbenchLightEvents,
      snap: editor.snap,
      rate: editor.rate,
      dirty: editor.dirty,
      activeLightLayer: editor.activeLightLayer,
      activeSceneLayer: editor.activeSceneLayer,
      camera: {
        free: fly.isFree,
        position: pose.position.map(round4),
        yaw: round4(pose.yaw),
        pitch: round4(pose.pitch),
      },
      counts: editor.project === null ? null : {
        clips: editor.project.clips.length,
        effects: editor.effects.length,
        ringBlocks: editor.ringBlocks.length,
        lightGroups: editor.groups.length,
        sceneObjects: editor.sceneObjects().length,
        sceneGroups: editor.sceneGroups().length,
        sceneMotions: editor.sceneMotions().length,
        notes: editor.objects.notes.length,
        walls: editor.objects.walls.length,
        bombs: editor.objects.bombs.length,
      },
    };
  };

  const dispatch = async (method: string, params: Params = {}): Promise<unknown> => {
    switch (method) {
      // --- General, mode, camera, audio, bookmarks, save, history, check ---
      case 'state':
        return getState();

      case 'mode': {
        if (typeof params.mode === 'string') {
          if (params.mode === 'lights') setTab('lights', false);
          else if (params.mode === 'notes') setTab('notes', false);
          else if (params.mode === 'scene') setTab('lights', true);
          else throw new Error(`Invalid mode "${params.mode}". Expected lights, notes, or scene.`);
        }
        if (typeof params.workbench === 'boolean') editor.setScenePreviewRender(!params.workbench);
        if (typeof params.workbenchLightEvents === 'boolean') editor.setWorkbenchLightEvents(params.workbenchLightEvents);
        if (typeof params.snap === 'number' && Number.isFinite(params.snap) && params.snap > 0) editor.snap = params.snap;
        if (typeof params.rate === 'number' && Number.isFinite(params.rate)) editor.setRate(params.rate);
        if (params.sceneFilter === 'animated' || params.sceneFilter === 'selected' || params.sceneFilter === 'all') {
          editor.setSceneFilter(params.sceneFilter);
        }
        refreshToolbar();
        return getState();
      }

      case 'camera': {
        const action = asStr(params.action, 'get');
        if (action === 'reset') {
          fly.reset();
        } else if (action === 'set') {
          const cur = preview.view.cameraPose();
          const position = asVec3(params.position, cur.position);
          let yaw = asNum(params.yaw, cur.yaw);
          let pitch = asNum(params.pitch, cur.pitch);
          if (Array.isArray(params.lookAt) && params.lookAt.length >= 3) {
            const target = asVec3(params.lookAt, [0, 1.5, 10]);
            const dx = target[0] - position[0];
            const dy = target[1] - position[1];
            const dz = target[2] - position[2];
            yaw = Math.atan2(-dx, -dz);
            pitch = Math.atan2(dy, Math.hypot(dx, dz));
          }
          fly.setPose({ position, yaw, pitch });
        } else if (action === 'focus') {
          let center = Array.isArray(params.center) ? asVec3(params.center, [0, 1.5, 10]) : null;
          const radius = Math.max(0.5, asNum(params.radius, 4));
          if (center === null && typeof params.target === 'string') {
            const key = normalizeSceneTarget(editor, params.target);
            if (key.startsWith('grp:')) {
              const p = editor.sceneGroupPivot(key.slice(4));
              if (p !== null) center = [p[0], p[1], -p[2]];
            } else {
              const val = editor.sceneValues(key);
              if (val !== null) center = [val.position[0], val.position[1], -val.position[2]];
            }
          }
          if (center === null) throw new Error('camera focus requires center [x,y,z] or a valid target key.');
          fly.focusOn(center, radius);
        } else if (action !== 'get') {
          throw new Error(`Unknown camera action "${action}".`);
        }
        if (typeof params.fov === 'number' && Number.isFinite(params.fov)) {
          preview.view.setHorizontalFov(Math.max(30, Math.min(130, params.fov)));
        }
        const pose = preview.view.cameraPose();
        return { free: fly.isFree, position: pose.position.map(round4), yaw: round4(pose.yaw), pitch: round4(pose.pitch) };
      }

      case 'audio.analyze': {
        const totalBeats = round4(editor.secondsToBeat(editor.duration));
        const from = Math.max(0, asNum(params.from, 0));
        const to = Math.min(totalBeats || 64, Math.max(from + 0.25, asNum(params.to, Math.min(totalBeats || 64, from + 64))));
        const step = Math.max(0.125, asNum(params.step, 0.5));
        const maxPoints = Math.min(500, Math.max(1, Math.floor((to - from) / step) + 1));
        const times: number[] = [];
        for (let i = 0; i < maxPoints; i++) {
          const b = round4(from + i * step);
          if (b > to + 1e-6) break;
          times.push(b);
        }
        const spec = editor.spectrogram;
        let bands: { beat: number; bass: number; mid: number; high: number }[] = [];
        if (spec !== null && times.length > 0) {
          const { levels } = soundLevels(
            spec,
            { mode: 'eq', lowHz: 40, highHz: 12000, gain: 1, step, release: 0.25, delay: 0, peakFall: 0 },
            3,
            times,
            (b) => editor.beatToSeconds(b),
            60 / editor.bpmAt(from),
          );
          bands = times.map((beat, i) => ({
            beat,
            bass: round4(levels[0]?.[i] ?? 0),
            mid: round4(levels[1]?.[i] ?? 0),
            high: round4(levels[2]?.[i] ?? 0),
          }));
        }
        let onsets: number[] = [];
        const fluxPromise = editor.songFlux(asNum(params.lowHz, 40), asNum(params.highHz, 250));
        if (fluxPromise !== null) {
          const { flux, fps, offset } = await fluxPromise;
          const rawOnsets = pickOnsets(flux, fps, offset, asNum(params.sensitivity, 0.55), asNum(params.minGapSeconds, 0.14));
          onsets = rawOnsets
            .map((onset) => round4(editor.secondsToBeat(onset.time)))
            .filter((b) => b >= from - 1e-6 && b <= to + 1e-6)
            .slice(0, 300);
        }
        return {
          bpm: editor.bpmAt(from),
          durationSeconds: round4(editor.duration),
          durationBeats: totalBeats,
          hasSpectrogram: spec !== null,
          bookmarks: editor.bookmarks,
          from,
          to,
          step,
          bands,
          onsets,
        };
      }

      case 'bookmarks': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') return { bookmarks: editor.bookmarks };
        if (action === 'add') {
          const beat = asNum(params.beat, editor.playhead());
          const name = asStr(params.name, `Section ${editor.bookmarks.length + 1}`);
          const created = editor.addBookmark(beat, name);
          return { created, bookmarks: editor.bookmarks };
        }
        if (action === 'update') {
          const id = asStr(params.id);
          editor.updateBookmark(id, (bm) => {
            if (typeof params.name === 'string') bm.name = params.name;
            if (typeof params.beat === 'number' && Number.isFinite(params.beat)) bm.beat = params.beat;
          });
          return { bookmarks: editor.bookmarks };
        }
        if (action === 'delete') {
          editor.deleteBookmark(asStr(params.id));
          return { bookmarks: editor.bookmarks };
        }
        throw new Error(`Unknown bookmarks action "${action}".`);
      }

      case 'save': {
        requireProject();
        const env = typeof params.environment === 'string' ? params.environment : undefined;
        await editor.save(env);
        return { saved: true, dirty: editor.dirty, map: editor.map?.folder.name ?? null, difficulty: editor.row?.key ?? null };
      }

      case 'history': {
        requireProject();
        const action = asStr(params.action);
        const scope = asStr(params.scope, 'auto');
        const notes = scope === 'notes' || (scope === 'auto' && !editor.envMode && editor.tab === 'notes');
        if (action === 'undo') {
          if (notes) editor.undoNotes();
          else editor.undo();
        } else if (action === 'redo') {
          if (notes) editor.redoNotes();
          else editor.redo();
        } else {
          throw new Error(`Unknown history action "${action}". Expected undo or redo.`);
        }
        return { ok: true, scope: notes ? 'notes' : 'lights_scene', state: getState() };
      }

      case 'check': {
        const project = requireProject();
        const ignoreRules = Array.isArray(params.ignoreRules) ? params.ignoreRules.map(String) : [];
        const ignoreSet = new Set(ignoreRules);

        // Optional dry-run check against candidate note/bomb/wall/arc/chain JSON without mutating the map
        if (params.candidate !== undefined && typeof params.candidate === 'object' && params.candidate !== null) {
          const cand = params.candidate as Record<string, unknown>;
          const targetKey = asStr(params.difficultyKey);
          const targetRow = targetKey !== '' ? editor.difficulties().find((r) => r.key === targetKey) : editor.row;
          if (targetKey !== '' && targetRow === undefined) {
            throw Object.assign(new Error(`Difficulty "${targetKey}" not found for candidate check.`), { code: 'DIFFICULTY_NOT_FOUND' });
          }
          const objects: MapObjects = emptyObjects();
          if (Array.isArray(cand.notes)) {
            objects.notes = cand.notes.map((item, idx) => {
              const n = item as Record<string, unknown>;
              return {
                id: asStr(n.id, `cn${String(idx)}`),
                b: asNum(n.b ?? n.beat, 0),
                x: Math.round(asNum(n.x, 0)),
                y: Math.round(asNum(n.y, 0)),
                c: Math.round(asNum(n.c ?? n.color, 0)),
                d: Math.round(asNum(n.d ?? n.direction, 8)),
                a: Math.round(asNum(n.a ?? n.angleOffset, 0)),
              };
            });
          }
          if (Array.isArray(cand.bombs)) {
            objects.bombs = cand.bombs.map((item, idx) => {
              const b = item as Record<string, unknown>;
              return {
                id: asStr(b.id, `cb${String(idx)}`),
                b: asNum(b.b ?? b.beat, 0),
                x: Math.round(asNum(b.x, 0)),
                y: Math.round(asNum(b.y, 0)),
              };
            });
          }
          if (Array.isArray(cand.walls)) {
            objects.walls = cand.walls.map((item, idx) => {
              const w = item as Record<string, unknown>;
              return {
                id: asStr(w.id, `cw${String(idx)}`),
                b: asNum(w.b ?? w.beat, 0),
                x: Math.round(asNum(w.x, 0)),
                y: Math.round(asNum(w.y, 0)),
                d: asNum(w.d ?? w.duration, 1),
                w: Math.round(asNum(w.w ?? w.width, 1)),
                h: Math.round(asNum(w.h ?? w.height, 5)),
              };
            });
          }
          if (Array.isArray(cand.arcs)) objects.arcs = cand.arcs as MapArc[];
          if (Array.isArray(cand.chains)) objects.chains = cand.chains as MapChain[];
          const info = targetRow?.infoDifficulty ?? editor.row?.infoDifficulty;
          const checkSettings = settings();
          const halfJump =
            info === undefined
              ? undefined
              : jumpOf(editor.songBpm, info.noteJumpSpeed > 0 ? info.noteJumpSpeed : 16, info.noteStartBeatOffset).half;
          const allIssues = checkMap({
            objects,
            seconds: (b) => editor.beatToSeconds(b),
            songSeconds: editor.duration,
            difficulty: info?.difficulty,
            environment: targetRow?.environmentId ?? editor.row?.environmentId ?? 'DefaultEnvironment',
            checkProfile: checkSettings.checkProfile,
            halfJump,
            songBpm: editor.songBpm,
            njs: info?.noteJumpSpeed && info.noteJumpSpeed > 0 ? info.noteJumpSpeed : 16,
            njsDeclared: info?.noteJumpSpeed ?? 0,
            njsOffset: info?.noteStartBeatOffset ?? 0,
            standards: checkSettings.checkSources,
            disabled: [...new Set([...checkSettings.disabledChecks, ...ignoreRules])],
          });
          return {
            ok: true,
            dryRun: true,
            difficultyKey: targetRow?.key ?? null,
            checksLighting: false,
            ignoredRules: ignoreRules,
            mapIssuesCount: allIssues.length,
            errorsCount: allIssues.filter((i) => i.level === 'error').length,
            warningsCount: allIssues.filter((i) => i.level === 'warn').length,
            mapIssues: allIssues.slice(0, 200),
          };
        }

        const allActive = editor.activeIssues();
        const filtered = ignoreSet.size > 0 ? allActive.filter((issue) => !ignoreSet.has(issue.rule)) : allActive;
        const mapIssues = filtered.slice(0, 200);
        const mods = project.environmentMods ?? {};
        const tree = editor.envTree();
        const knownIds = new Set([...(tree?.nodes.values() ?? [])].flatMap((n) => (n.id === null ? [] : [n.id])));
        const frag = await editor.environmentFragment(mods);
        const sceneCheck = checkScene({
          mods,
          knownIds,
          gameLights: editor.lightsByType,
          events: frag.customEvents.length,
        });
        const bakedBasic = editor.bake();
        const basicByType: Record<string, number> = {};
        for (const ev of bakedBasic) {
          const k = String(ev.type);
          basicByType[k] = (basicByType[k] ?? 0) + 1;
        }
        const customByType: Record<string, number> = {};
        for (const ce of frag.customEvents) {
          const t = String(ce.t ?? ce._type ?? 'unknown');
          customByType[t] = (customByType[t] ?? 0) + 1;
        }
        return {
          ok: true,
          dryRun: false,
          checksLighting: true,
          ignoredRules: ignoreRules,
          totalBeforeFilter: allActive.length,
          mapIssuesCount: filtered.length,
          errorsCount: filtered.filter((i) => i.level === 'error').length,
          warningsCount: filtered.filter((i) => i.level === 'warn').length,
          mapIssues,
          sceneIssues: sceneCheck.issues,
          sceneLoad: sceneCheck.load,
          eventCounts: {
            basicTotal: bakedBasic.length,
            basicByType,
            customTotal: frag.customEvents.length,
            customByType,
            tracks: collectSceneTracks(mods).length,
          },
        };
      }

      case 'backups': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          const result = await editor.listAutosaves();
          return { ok: true, ...result };
        }
        if (action === 'restore') {
          const dryRun = params.dryRun === true;
          const policy = params.force === true ? 'discard' : asStr(params.onDirty, 'error');
          if (!dryRun && editor.dirty) {
            if (policy === 'error') {
              throw Object.assign(
                new Error('Unsaved changes on current difficulty. Call lumatic_save first, or pass onDirty: "save", force: true, or dryRun: true.'),
                { code: 'DIRTY_UNSAVED' },
              );
            }
            if (policy === 'save') await editor.save();
          }
          let slot = typeof params.slot === 'number' && Number.isFinite(params.slot) ? Math.round(params.slot) : -1;
          if (slot < 0) {
            const list = await editor.listAutosaves();
            if (list.entries.length === 0) {
              throw Object.assign(new Error('No autosaves found for the current difficulty.'), { code: 'NO_AUTOSAVES' });
            }
            slot = list.entries[0]!.slot;
          }
          const restored = await editor.restoreAutosave(slot, { dryRun });
          return { ...restored, state: getState() };
        }
        throw new Error(`Unknown backups action "${action}". Use "list" or "restore".`);
      }

      case 'copy_show': {
        const map = editor.map;
        if (map === null || editor.row === null || editor.project === null) throw new Error('No map or difficulty is open.');
        const fromKey = asStr(params.fromKey);
        if (fromKey === '') throw new Error('copy_show requires fromKey (difficulty key from lumatic_difficulties).');
        const fromRow = editor.difficulties().find((r) => r.key === fromKey);
        if (fromRow === undefined) {
          throw Object.assign(new Error(`Source difficulty "${fromKey}" not found.`), { code: 'DIFFICULTY_NOT_FOUND' });
        }
        const toKey = asStr(params.toKey, editor.row.key);
        const toRow = editor.difficulties().find((r) => r.key === toKey);
        if (toRow === undefined) {
          throw Object.assign(new Error(`Target difficulty "${toKey}" not found.`), { code: 'DIFFICULTY_NOT_FOUND' });
        }
        if (fromRow.key === toRow.key) {
          throw Object.assign(new Error('Source and target difficulties are the same.'), { code: 'SAME_DIFFICULTY' });
        }
        if (fromRow.environmentId !== toRow.environmentId && params.forceEnvironment !== true) {
          throw Object.assign(
            new Error(`Environment mismatch: "${fromRow.key}" uses "${fromRow.environmentId}", but "${toRow.key}" uses "${toRow.environmentId}". Pass forceEnvironment: true to override.`),
            { code: 'ENVIRONMENT_MISMATCH' },
          );
        }
        // Load source project first (from open editor if source is currently open, else from disk)
        const sourceProject =
          fromRow.key === editor.row.key
            ? structuredClone(editor.project)
            : await loadProject(map.folder, difficultyFile(fromRow));
        if (sourceProject === null) {
          throw Object.assign(
            new Error(`No Lumatic project file (${projectFileName(difficultyFile(fromRow))}) found for "${fromRow.key}". Open and save "${fromRow.key}" first.`),
            { code: 'SOURCE_PROJECT_NOT_FOUND' },
          );
        }
        // Switch to target difficulty if not currently open (respecting dirty guard)
        if (editor.row.key !== toRow.key) {
          const policy = params.force === true ? 'discard' : asStr(params.onDirty, 'error');
          if (editor.dirty) {
            if (policy === 'error') {
              throw Object.assign(
                new Error('Unsaved changes on current difficulty before switching to toKey. Call lumatic_save first, or pass onDirty: "save" or force: true.'),
                { code: 'DIRTY_UNSAVED' },
              );
            }
            if (policy === 'save') await editor.save();
          }
          const prevSuppress = editor.suppressAutosavePrompt;
          editor.suppressAutosavePrompt = true;
          try {
            await editor.openDifficulty(toRow);
          } finally {
            editor.suppressAutosavePrompt = prevSuppress;
          }
        }
        const target = requireProject();
        const includeLights = params.includeLights !== false;
        const includeScene = params.includeScene === true;
        const includeBookmarks = params.includeBookmarks !== false;
        editor.checkpoint();
        if (includeLights) {
          target.clips = structuredClone(sourceProject.clips ?? []);
          target.effects = structuredClone(sourceProject.effects ?? []);
          target.groups = structuredClone(sourceProject.groups ?? []);
          target.ringBlocks = structuredClone(sourceProject.ringBlocks ?? []);
          const targetBpmEvents = target.raw.filter((e) => e.type === BPM_EVENT_TYPE);
          const sourceNonBpmRaw = structuredClone((sourceProject.raw ?? []).filter((e) => e.type !== BPM_EVENT_TYPE));
          target.raw = [...targetBpmEvents, ...sourceNonBpmRaw];
          if (sourceProject.replacedTypes !== undefined) target.replacedTypes = structuredClone(sourceProject.replacedTypes);
          if (sourceProject.rowOrder !== undefined) target.rowOrder = [...sourceProject.rowOrder];
        }
        if (includeBookmarks && sourceProject.bookmarks !== undefined) {
          target.bookmarks = structuredClone(sourceProject.bookmarks);
        }
        if (includeScene) {
          target.environmentMods = structuredClone(sourceProject.environmentMods ?? {});
        }
        const mergedMods = new Set([...(target.confirmedMods ?? []), ...(sourceProject.confirmedMods ?? [])]);
        if (mergedMods.size > 0) target.confirmedMods = [...mergedMods];
        const sourceAi = summarizeAiProvenance(sourceProject.aiProvenance);
        if (sourceAi.detected) {
          const copiedLights = includeLights ? sourceAi.lights : 'none';
          const copiedScene = includeScene ? sourceAi.scene : 'none';
          if (copiedLights !== 'none' || copiedScene !== 'none') {
            target.aiProvenance = absorbAiSummary(target.aiProvenance, {
              detected: true,
              scope: copiedLights === 'partial' || copiedScene === 'partial' ? 'partial' : sourceAi.scope,
              notes: 'none',
              lights: copiedLights,
              scene: copiedScene,
              via: sourceAi.via,
            });
          }
        }
        editor.dirty = true;
        editor.buildRows();
        editor.rebuildPreview(true);
        editor.emit('all');
        if (params.save === true) await editor.save();
        return {
          ok: true,
          fromKey: fromRow.key,
          toKey: toRow.key,
          includeLights,
          includeScene,
          includeBookmarks,
          saved: params.save === true,
          state: getState(),
        };
      }

      // --- Lighting ---
      case 'lights.overview': {
        const project = requireProject();
        const includePositions = params.includePositions !== false;
        const posByType = new Map<number, Map<number, [number, number, number]>>();
        if (includePositions) {
          for (const light of preview.lights()) {
            let map = posByType.get(light.type);
            if (map === undefined) {
              map = new Map();
              posByType.set(light.type, map);
            }
            map.set(light.lightId, [
              Math.round(light.position[0] * 100) / 100,
              Math.round(light.position[1] * 100) / 100,
              Math.round(light.position[2] * 100) / 100,
            ]);
          }
        }
        const tracks = [...editor.lightsByType.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([type, ids]) => {
            const row = editor.rows.find((r) => r.kind === 'group' && r.type === type);
            const posMap = posByType.get(type);
            return {
              type,
              label: row?.label ?? `Type ${type}`,
              lightIds: ids,
              count: ids.length,
              ...(includePositions && posMap !== undefined
                ? { lights: ids.map((id) => ({ id, pos: posMap.get(id) ?? null })) }
                : {}),
            };
          });
        return {
          environment: editor.row?.environmentId ?? null,
          layers: editor.lightLayers(),
          activeLayer: editor.activeLightLayer,
          tracks,
          groups: editor.groups.map(serializeLightGroup),
          palette: editor.palette(),
          colorScheme: editor.row?.colorScheme ? colorsOf(editor.row.colorScheme) : null,
          ringSystems: preview.ringSystems().map((s) => ({ name: s.name, rings: s.rings, rotates: s.rotates, zooms: s.position !== undefined })),
          counts: { clips: project.clips.length, effects: editor.effects.length, ringBlocks: editor.ringBlocks.length, raw: project.raw.length },
          effectKinds: ['wave', 'fill', 'strobe', 'gradient', 'twinkle', 'fire', 'sound', 'gls'],
          effectCards: LIGHT_EFFECT_CARDS.map((c) => ({ name: c.name, kind: c.kind, length: c.length, hint: c.hint })),
          groupPresets: ['ring', 'laser', 'movingLasers', 'ordered'],
        };
      }

      case 'lights.layers': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'set_active') {
          const layer = params.layer === null || params.layer === 'all' ? null : Math.max(0, Math.round(asNum(params.layer, 0)));
          editor.setActiveLightLayer(layer);
        } else if (action === 'create') {
          const created = editor.createLightLayer();
          return { created, layers: editor.lightLayers(), activeLayer: editor.activeLightLayer };
        } else if (action !== 'list') {
          throw new Error(`Unknown lights.layers action "${action}".`);
        }
        return { layers: editor.lightLayers(), activeLayer: editor.activeLightLayer };
      }

      case 'lights.palette': {
        const project = requireProject();
        const action = asStr(params.action, 'get');
        if (action === 'set_palette') {
          const colors = Array.isArray(params.colors) ? params.colors.map((c) => parseRgb(c)) : [];
          editor.setPalette(colors);
          return { palette: editor.palette() };
        }
        if (action === 'set_map_colors') {
          if (params.colors === null) {
            await editor.setMapColors(null);
            return { colorScheme: null };
          }
          const c = (params.colors ?? params) as Params;
          const base = editor.row?.colorScheme ? colorsOf(editor.row.colorScheme) : {
            left: [1, 0.1, 0.1] as Rgb,
            right: [0.1, 0.5, 1] as Rgb,
            white: [1, 1, 1] as Rgb,
            leftBoost: [1, 0.4, 0.1] as Rgb,
            rightBoost: [0.2, 0.9, 1] as Rgb,
            whiteBoost: [1, 1, 1] as Rgb,
            notes: false,
            leftNote: [0.78, 0.08, 0.08] as Rgb,
            rightNote: [0.16, 0.56, 0.89] as Rgb,
            obstacle: [1, 0.19, 0.19] as Rgb,
          };
          const next: MapColors = {
            left: c.left !== undefined ? parseRgb(c.left) : base.left,
            right: c.right !== undefined ? parseRgb(c.right) : base.right,
            white: c.white !== undefined ? parseRgb(c.white) : base.white,
            leftBoost: c.leftBoost !== undefined ? parseRgb(c.leftBoost) : base.leftBoost,
            rightBoost: c.rightBoost !== undefined ? parseRgb(c.rightBoost) : base.rightBoost,
            whiteBoost: c.whiteBoost !== undefined ? parseRgb(c.whiteBoost) : base.whiteBoost,
            notes: typeof c.notes === 'boolean' ? c.notes : base.notes,
            leftNote: c.leftNote !== undefined ? parseRgb(c.leftNote) : base.leftNote,
            rightNote: c.rightNote !== undefined ? parseRgb(c.rightNote) : base.rightNote,
            obstacle: c.obstacle !== undefined ? parseRgb(c.obstacle) : base.obstacle,
          };
          await editor.setMapColors(next);
          return { colorScheme: next };
        }
        if (action === 'boost_list') {
          return { boostEvents: project.raw.filter((e) => e.type === 5).sort((a, b) => a.beat - b.beat) };
        }
        if (action === 'boost_add') {
          const beat = asNum(params.beat, editor.playhead());
          const on = asBool(params.on, true);
          editor.addRaw([{ beat, type: 5, value: on ? 1 : 0, floatValue: 1 }]);
          return { boostEvents: project.raw.filter((e) => e.type === 5).sort((a, b) => a.beat - b.beat) };
        }
        if (action === 'boost_delete') {
          const ids = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          editor.selection = new Set(ids);
          editor.deleteSelection();
          return { boostEvents: project.raw.filter((e) => e.type === 5).sort((a, b) => a.beat - b.beat) };
        }
        return {
          palette: editor.palette(),
          colorScheme: editor.row?.colorScheme ? colorsOf(editor.row.colorScheme) : null,
          boostEvents: project.raw.filter((e) => e.type === 5).sort((a, b) => a.beat - b.beat),
        };
      }

      case 'lights.groups': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') return { groups: editor.groups.map(serializeLightGroup) };
        if (action === 'create') {
          const preset = asStr(params.preset);
          if (preset !== '') {
            let created: LightGroup | null = null;
            if (preset === 'ring') created = editor.ringPreset(Math.round(asNum(params.type, 1)), asStr(params.mode, 'rings') === 'lines' ? 'lines' : 'rings');
            else if (preset === 'laser') created = editor.laserPreset(asStr(params.mode, 'pairs') === 'sides' ? 'sides' : 'pairs', Math.round(asNum(params.leftType, 2)), params.rightType === null ? null : Math.round(asNum(params.rightType, 3)));
            else if (preset === 'movingLasers') created = editor.movingLasersPreset(asStr(params.mode, 'pairs') === 'sides' ? 'sides' : 'pairs');
            else if (preset === 'ordered') created = editor.orderedPreset(Math.round(asNum(params.type, 0)), (['x', 'y', 'z'].includes(asStr(params.axis)) ? asStr(params.axis) : 'z') as 'x' | 'y' | 'z');
            else throw new Error(`Unknown light group preset "${preset}".`);
            if (created === null) throw new Error(`Preset "${preset}" produced no lights for this environment.`);
            if (typeof params.name === 'string' && params.name.trim() !== '') editor.renameGroup(created.id, params.name);
            return { created: serializeLightGroup(created) };
          }
          const name = asStr(params.name, `Group ${editor.groups.length + 1}`);
          const buildItems = (rawItems: unknown): GroupItem[] => {
            if (!Array.isArray(rawItems)) return [];
            const out: GroupItem[] = [];
            for (const item of rawItems) {
              if (item === null || typeof item !== 'object') continue;
              const o = item as Params;
              if (o.kind === 'group' || Array.isArray(o.items)) {
                out.push({ kind: 'group', id: newId('g'), name: asStr(o.name, 'Subgroup'), items: buildItems(o.items) });
              } else if (typeof o.type === 'number' && typeof o.id === 'number') {
                out.push({ kind: 'light', type: Math.round(o.type), id: Math.round(o.id) });
              }
            }
            return out;
          };
          let items = buildItems(params.items ?? params.lights);
          if (items.length === 0 && typeof params.type === 'number') {
            const t = Math.round(params.type);
            const ids = Array.isArray(params.ids) ? params.ids.map((n) => Math.round(Number(n))).filter(Number.isFinite) : (editor.lightsByType.get(t) ?? []);
            items = ids.map((id) => ({ kind: 'light', type: t, id }));
          }
          const parentId = asStr(params.parentId);
          if (parentId !== '') {
            const parent = findGroup(editor.groups, parentId)?.group;
            if (parent === undefined) throw new Error(`Parent light group "${parentId}" not found.`);
            const sub: LightGroup = { kind: 'group', id: newId('g'), name, items };
            parent.items.push(sub);
            editor.renameGroup(sub.id, name);
            return { created: serializeLightGroup(sub) };
          }
          const created = editor.addGroup(name, items, true);
          if (typeof params.takesLights === 'boolean') editor.setTakesLights(created.id, params.takesLights);
          return { created: serializeLightGroup(created) };
        }
        if (action === 'rename') {
          editor.renameGroup(asStr(params.id), asStr(params.name));
          return { ok: true };
        }
        if (action === 'delete') {
          editor.deleteGroup(asStr(params.id), asBool(params.keepItems, false));
          return { ok: true };
        }
        if (action === 'add_lights' || action === 'remove_lights') {
          const lights: LightRef[] = Array.isArray(params.lights)
            ? params.lights
                .filter((l): l is Params => l !== null && typeof l === 'object')
                .map((l) => ({ kind: 'light', type: Math.round(asNum(l.type, 0)), id: Math.round(asNum(l.id, 1)) }))
            : [];
          if (action === 'add_lights') editor.addLightsToGroup(asStr(params.id), lights);
          else editor.removeLightsFromGroup(asStr(params.id), lights);
          return { ok: true };
        }
        if (action === 'set_takes_lights') {
          editor.setTakesLights(asStr(params.id), asBool(params.takesLights, true));
          return { ok: true };
        }
        if (action === 'sort') {
          const key = asStr(params.by, 'id') as 'id' | 'x' | 'y' | 'z' | 'reverse';
          editor.sortGroup(asStr(params.id), key);
          return { ok: true };
        }
        throw new Error(`Unknown lights.groups action "${action}".`);
      }

      case 'lights.clips': {
        const project = requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          const from = asNum(params.from, -Infinity);
          const to = asNum(params.to, Infinity);
          const layer = asOptNum(params.layer);
          const type = asOptNum(params.type);
          const target = asStr(params.groupId || params.target);
          const includeEffectChildren = asBool(params.includeEffectChildren, false);
          const filtered = project.clips.filter((c) => {
            if (!includeEffectChildren && c.group !== undefined) return false;
            if (c.end < from || c.start > to) return false;
            if (layer !== undefined && c.layer !== layer) return false;
            if (type !== undefined && c.type !== type) return false;
            if (target !== '' && c.target !== target) return false;
            return true;
          });
          const limit = Math.min(500, Math.max(1, Math.round(asNum(params.limit, 200))));
          return { total: filtered.length, truncated: filtered.length > limit, clips: filtered.slice(0, limit) };
        }
        if (action === 'add') {
          const rawList = Array.isArray(params.clips) ? params.clips : [params];
          const created: LightClip[] = [];
          for (const rawItem of rawList) {
            if (rawItem === null || typeof rawItem !== 'object') continue;
            const item = rawItem as Params;
            const start = asNum(item.start, editor.playhead());
            const end = Math.max(start + 1 / 64, asNum(item.end, start + 1));
            const target = asStr(item.groupId || item.target);
            let type = Math.round(asNum(item.type, 0));
            let ids: number[] | null = Array.isArray(item.ids) ? item.ids.map((n) => Math.round(Number(n))).filter(Number.isFinite) : null;
            if (target !== '') {
              const found = findGroup(editor.groups, target)?.group;
              if (found === undefined) throw new Error(`Light group "${target}" not found.`);
              const first = groupLights(found)[0];
              type = first?.type ?? 0;
              ids = null;
            }
            const clip = editor.newClip(type, ids, start, end);
            if (target !== '') clip.target = target;
            if (ids !== null && ids.length === 1 && item.scope !== 'group') clip.scope = 'light';
            if (item.color !== undefined) clip.color = parseClipColor(item.color, clip.color);
            if (item.brightness !== undefined) clip.color = { ...clip.color, brightness: Math.max(0, asNum(item.brightness, clip.color.brightness)) };
            if (item.endColor !== undefined) clip.endColor = item.endColor === null ? null : parseClipColor(item.endColor, clip.color);
            if (typeof item.hsv === 'boolean') clip.hsv = item.hsv;
            if (typeof item.startMode === 'string') clip.startMode = item.startMode as StartMode;
            if (typeof item.endMode === 'string') clip.endMode = item.endMode as EndMode;
            if (typeof item.fadeIn === 'number' && Number.isFinite(item.fadeIn)) clip.fadeIn = Math.max(0, item.fadeIn);
            if (typeof item.fadeOut === 'number' && Number.isFinite(item.fadeOut)) clip.fadeOut = Math.max(0, item.fadeOut);
            if (typeof item.layer === 'number' && Number.isFinite(item.layer)) clip.layer = Math.max(0, Math.round(item.layer));
            editor.addClip(clip);
            created.push(clip);
          }
          return { added: created.length, ids: created.map((c) => c.id), clips: created };
        }
        if (action === 'update') {
          const ids = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          if (ids.length === 0) throw new Error('lights.clips update requires id or ids.');
          editor.selection = new Set(ids);
          editor.updateSelected((clip) => {
            if (typeof params.start === 'number' && Number.isFinite(params.start)) clip.start = params.start;
            if (typeof params.end === 'number' && Number.isFinite(params.end)) clip.end = Math.max(clip.start + 1 / 64, params.end);
            if (params.color !== undefined) clip.color = parseClipColor(params.color, clip.color);
            if (typeof params.brightness === 'number' && Number.isFinite(params.brightness)) clip.color = { ...clip.color, brightness: Math.max(0, params.brightness) };
            if (params.endColor !== undefined) clip.endColor = params.endColor === null ? null : parseClipColor(params.endColor, clip.color);
            if (typeof params.hsv === 'boolean') clip.hsv = params.hsv;
            if (typeof params.startMode === 'string') clip.startMode = params.startMode as StartMode;
            if (typeof params.endMode === 'string') clip.endMode = params.endMode as EndMode;
            if (typeof params.fadeIn === 'number' && Number.isFinite(params.fadeIn)) clip.fadeIn = Math.max(0, params.fadeIn);
            if (typeof params.fadeOut === 'number' && Number.isFinite(params.fadeOut)) clip.fadeOut = Math.max(0, params.fadeOut);
            if (typeof params.layer === 'number' && Number.isFinite(params.layer)) clip.layer = Math.max(0, Math.round(params.layer));
          });
          return { updated: ids.length };
        }
        if (action === 'delete') {
          let ids: string[] = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          if (ids.length === 0 && (params.from !== undefined || params.to !== undefined || params.layer !== undefined || params.type !== undefined)) {
            const from = asNum(params.from, -Infinity);
            const to = asNum(params.to, Infinity);
            const layer = asOptNum(params.layer);
            const type = asOptNum(params.type);
            ids = project.clips
              .filter((c) => c.group === undefined && c.end >= from && c.start <= to && (layer === undefined || c.layer === layer) && (type === undefined || c.type === type))
              .map((c) => c.id);
          }
          if (ids.length === 0) return { deleted: 0 };
          editor.selection = new Set(ids);
          editor.deleteSelection();
          return { deleted: ids.length };
        }
        throw new Error(`Unknown lights.clips action "${action}".`);
      }

      case 'lights.effects': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          return {
            effects: editor.effects.map((e) => ({
              id: e.id,
              name: e.name,
              kind: e.kind,
              target: e.target ?? null,
              type: e.type,
              ids: e.ids,
              start: e.start,
              end: e.end,
              layer: e.layer,
              params: e.params,
              custom: e.custom === true,
              glsBoxes: e.gls?.boxes.length ?? 0,
            })),
          };
        }
        if (action === 'add') {
          const row = findLightRow(editor, params);
          if (row === null) throw new Error('lights.effects add requires groupId, type, or rowKey.');
          const cardId = asStr(params.cardId);
          const card = cardId !== '' ? LIGHT_EFFECT_CARDS.find((c) => c.name.toLowerCase() === cardId.toLowerCase()) : undefined;
          const kind = (card?.kind ?? asStr(params.kind, 'wave')) as EffectKind;
          const start = asNum(params.start, editor.playhead());
          const end = Math.max(start + 0.25, asNum(params.end, start + (card?.length ?? 4)));
          const otherColor: ClipColor = editor.brush.color.ref === 'left' ? { ref: 'right', brightness: 1 } : { ref: 'left', brightness: 1 };
          const mergedParams: Partial<EffectParams> = {
            ...(card !== undefined ? card.params({ main: editor.brush.color, other: otherColor }) : {}),
            ...buildEffectParams((params.params ?? params) as Params, editor.brush.color),
          };
          const effect = editor.makeEffect(kind, mergedParams, row, start, end, asStr(params.name, card?.name ?? kind));
          if (effect === null) throw new Error(`Could not create effect "${kind}" on row ${row.key}.`);
          if (typeof params.layer === 'number' && Number.isFinite(params.layer)) effect.layer = Math.max(0, Math.round(params.layer));
          if (kind === 'gls' && params.gls !== undefined && typeof params.gls === 'object') {
            effect.gls = params.gls as GlsData;
          } else if (kind === 'gls' && effect.gls === undefined) {
            effect.gls = { boxes: [newColorBox(editor.brush.color)] };
          }
          editor.addEffect(effect);
          return { created: effect };
        }
        if (action === 'update') {
          const id = asStr(params.id);
          const existing = editor.effects.find((e) => e.id === id);
          if (existing === undefined) throw new Error(`Effect "${id}" not found.`);
          const patch = buildEffectParams((params.params ?? params) as Params, existing.params.color);
          editor.updateEffect(id, (e) => {
            if (typeof params.name === 'string') e.name = params.name;
            if (typeof params.start === 'number' && Number.isFinite(params.start)) e.start = params.start;
            if (typeof params.end === 'number' && Number.isFinite(params.end)) e.end = Math.max(e.start + 0.125, params.end);
            if (typeof params.layer === 'number' && Number.isFinite(params.layer)) e.layer = Math.max(0, Math.round(params.layer));
            Object.assign(e.params, patch);
            if (params.gls !== undefined && typeof params.gls === 'object') e.gls = params.gls as GlsData;
            if (params.addGlsBox === 'color') {
              e.gls ??= { boxes: [] };
              e.gls.boxes.push(newColorBox(e.params.color));
            } else if (params.addGlsBox === 'rotation') {
              e.gls ??= { boxes: [] };
              e.gls.boxes.push(newRotationBox());
            }
          });
          return { updated: editor.effects.find((e) => e.id === id) ?? null };
        }
        if (action === 'delete') {
          const ids = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          editor.selection = new Set(ids);
          editor.deleteSelection();
          return { deleted: ids.length };
        }
        if (action === 'explode') {
          editor.explodeEffect(asStr(params.id));
          return { ok: true };
        }
        if (action === 'presets_list') {
          return {
            mapPresets: mapPresets(editor).map((p) => ({ id: p.id, name: p.name, length: p.length })),
            appPresets: appPresets().map((p) => ({ id: p.id, name: p.name, length: p.length })),
          };
        }
        if (action === 'preset_insert') {
          const id = asStr(params.presetId || params.id);
          const preset = [...mapPresets(editor), ...appPresets()].find((p) => p.id === id || p.name === id);
          if (preset === undefined) throw new Error(`Light preset "${id}" not found.`);
          insertPreset(editor, preset, asNum(params.at, editor.playhead()));
          return { inserted: preset.name };
        }
        throw new Error(`Unknown lights.effects action "${action}".`);
      }

      case 'lights.rings_lasers': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          return {
            ringSystems: preview.ringSystems().map((s) => ({ name: s.name, rings: s.rings, rotates: s.rotates, zooms: s.position !== undefined })),
            blocks: editor.ringBlocks,
          };
        }
        if (action === 'add') {
          const kind = asStr(params.kind, 'rotation_pose');
          const start = asNum(params.start, editor.playhead());
          const end = Math.max(start + 0.25, asNum(params.end, start + 4));
          const system = asStr(params.system, '');
          const mode = asStr(params.mode, 'event') === 'tracks' ? 'tracks' : 'event';
          let block: RingBlock;
          if (kind === 'rotation_pose') {
            block = newRingBlock(system, mode, start, end);
            if (Array.isArray(params.poses) && params.poses.length > 0) {
              block.poses = params.poses.map((p) => {
                const po = (p ?? {}) as Partial<RingPose>;
                return newPose(asNum(po.beat, 0), po);
              });
            } else {
              block.poses = [
                newPose(0, {
                  shape: (asStr(params.shape, 'spiral') as RingPose['shape']),
                  angle: asNum(params.angle, 45),
                  step: asNum(params.step, 15),
                  duration: asNum(params.duration, end - start),
                  easing: asStr(params.easing, 'easeInOutQuad'),
                  way: (asStr(params.way, 'short') as RingPose['way']),
                  loops: Math.round(asNum(params.loops, 0)),
                  delay: asNum(params.delay, 0),
                  reverse: asBool(params.reverse, false),
                  relative: asBool(params.relative, false),
                }),
              ];
            }
          } else if (kind === 'rotation_spin') {
            block = newSpinBlock(system, 'rotation', start, end);
            block.spin = { ...DEFAULT_SPIN, ...(typeof params.spin === 'object' && params.spin !== null ? (params.spin as Partial<typeof DEFAULT_SPIN>) : {}), ...(params.speed !== undefined ? { speed: asNum(params.speed, 90) } : {}), ...(params.twist !== undefined ? { twist: asNum(params.twist, 0) } : {}) };
          } else if (kind === 'rotation_steps') {
            block = newStepsBlock(system, mode, start, { ...DEFAULT_STEPS, ...(typeof params.steps === 'object' && params.steps !== null ? (params.steps as Partial<typeof DEFAULT_STEPS>) : {}) });
          } else if (kind === 'rotation_glitch') {
            block = newGlitchBlock(system, mode, start, { ...DEFAULT_GLITCH, length: end - start, ...(typeof params.glitch === 'object' && params.glitch !== null ? (params.glitch as Partial<typeof DEFAULT_GLITCH>) : {}) });
          } else if (kind === 'zoom_pose') {
            block = newZoomBlock(undefined, start, end, system);
            block.poses = [newPose(0, { step: asNum(params.step, 2), duration: asNum(params.duration, end - start) })];
          } else if (kind === 'zoom_spin') {
            block = newSpinBlock(system, 'zoom', start, end);
            block.spin = { ...DEFAULT_SPIN, ...(typeof params.spin === 'object' && params.spin !== null ? (params.spin as Partial<typeof DEFAULT_SPIN>) : {}) };
          } else if (kind === 'lasers') {
            const move: LaserMove = {
              ...DEFAULT_LASER_MOVE,
              length: end - start,
              ...(typeof params.lasers === 'object' && params.lasers !== null ? (params.lasers as Partial<LaserMove>) : {}),
              ...(params.sides !== undefined ? { sides: asStr(params.sides, 'both') as LaserMove['sides'] } : {}),
              ...(params.laserMode !== undefined ? { mode: asStr(params.laserMode, 'spin') as LaserMove['mode'] } : {}),
              ...(params.speed !== undefined ? { speed: asNum(params.speed, 3) } : {}),
            };
            block = newLaserBlock(start, move);
          } else {
            throw new Error(`Unknown ring/laser block kind "${kind}".`);
          }
          if (typeof params.name === 'string' && params.name.trim() !== '') block.name = params.name;
          editor.addRingBlock(block);
          return { created: block };
        }
        if (action === 'update') {
          const id = asStr(params.id);
          editor.updateRingBlock(id, (b) => {
            if (typeof params.name === 'string') b.name = params.name;
            if (typeof params.start === 'number' && Number.isFinite(params.start)) b.start = params.start;
            if (typeof params.end === 'number' && Number.isFinite(params.end)) b.end = Math.max(b.start + 0.125, params.end);
            if (params.spin && typeof params.spin === 'object' && b.spin) Object.assign(b.spin, params.spin);
            if (params.lasers && typeof params.lasers === 'object' && b.lasers) Object.assign(b.lasers, params.lasers);
            if (Array.isArray(params.poses)) b.poses = params.poses.map((p) => newPose(asNum((p as Params).beat, 0), p as Partial<RingPose>));
          });
          return { updated: editor.ringBlocks.find((b) => b.id === id) ?? null };
        }
        if (action === 'delete') {
          const ids = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          editor.selection = new Set(ids);
          editor.deleteSelection();
          return { deleted: ids.length };
        }
        throw new Error(`Unknown lights.rings_lasers action "${action}".`);
      }

      case 'lights.transform': {
        const project = requireProject();
        const action = asStr(params.action);
        let ids: string[] = Array.isArray(params.ids) ? params.ids.map(String) : [];
        if (ids.length === 0) {
          const from = asNum(params.from, -Infinity);
          const to = asNum(params.to, Infinity);
          const layer = asOptNum(params.layer);
          for (const c of project.clips) {
            if (c.group === undefined && c.end >= from && c.start <= to && (layer === undefined || c.layer === layer)) ids.push(c.id);
          }
          for (const e of editor.effects) {
            if (e.end >= from && e.start <= to && (layer === undefined || e.layer === layer)) ids.push(e.id);
          }
        }
        if (ids.length === 0) return { affected: 0 };
        editor.selection = new Set(ids);
        if (action === 'mirror_sides') {
          const mode = (['both', 'side', 'color'].includes(asStr(params.mode)) ? asStr(params.mode) : 'both') as 'both' | 'side' | 'color';
          return { affected: editor.mirrorSides(mode) };
        }
        if (action === 'mirror_time') {
          editor.mirrorInTime();
          return { affected: ids.length };
        }
        if (action === 'duplicate') {
          editor.copy();
          const minStart = Math.min(
            ...project.clips.filter((c) => ids.includes(c.id)).map((c) => c.start),
            ...editor.effects.filter((e) => ids.includes(e.id)).map((e) => e.start),
          );
          const at = params.at !== undefined ? asNum(params.at, minStart) : minStart + asNum(params.offsetBeats, 4);
          editor.paste(at);
          return { duplicatedAt: at, newSelection: [...editor.selection] };
        }
        if (action === 'adjust') {
          const b = asNum(params.brightness, 1);
          const h = asNum(params.hue, 0);
          const s = asNum(params.saturation, 0);
          const adj: Adjustment = {
            ...NO_ADJUSTMENT,
            brightness: Array.isArray(params.brightness) ? [asNum(params.brightness[0], 1), asNum(params.brightness[1], 1)] : [b, b],
            hue: Array.isArray(params.hue) ? [asNum(params.hue[0], 0), asNum(params.hue[1], 0)] : [h, h],
            saturation: Array.isArray(params.saturation) ? [asNum(params.saturation[0], 0), asNum(params.saturation[1], 0)] : [s, s],
            gradient: asBool(params.gradient, Array.isArray(params.brightness) || Array.isArray(params.hue) || Array.isArray(params.saturation)),
            easing: asStr(params.easing, 'easeLinear'),
            perRow: asBool(params.perRow, false),
          };
          const count = editor.adjustSelection(adj);
          return { affected: count };
        }
        throw new Error(`Unknown lights.transform action "${action}".`);
      }

      // --- Scene & 3D Modeling from Primitives ---
      case 'scene.overview': {
        const project = requireProject();
        const mods = project.environmentMods ?? {};
        const data = preview.environmentData();
        return {
          environment: editor.row?.environmentId ?? null,
          layers: editor.sceneLayers(),
          activeLayer: editor.activeSceneLayer,
          shapes: SHAPES,
          shaders: SHADERS,
          arrayKinds: ARRAY_KINDS,
          motionKinds: MOTION_KINDS,
          animParts: ALL_PARTS,
          materials: editor.sceneMaterials(),
          objects: editor.sceneObjects().map((o) => ({
            uid: o.uid,
            targetKey: `o:${o.uid}`,
            name: o.name,
            kind: o.kind,
            shape: o.shape,
            source: o.source,
            material: o.material,
            position: o.position,
            rotation: o.rotation,
            scale: o.scale,
            hidden: o.hidden === true,
            collision: o.collision === true,
            light: o.light ?? null,
            tube: o.tube ?? null,
            array: o.array ?? null,
            expandedCount: o.array !== undefined ? arrayCount(o.array) : 1,
          })),
          groups: editor.sceneGroups().map((g) => serializeSceneGroup(g, editor)),
          links: editor.sceneLinks(),
          animsCount: editor.sceneAnims().length,
          motionsCount: editor.sceneMotions().length,
          fog: editor.fogValues(),
          playerRisky: editor.playerRisky(),
          hiddenParts: mods.hidden ?? [],
          environmentPresets: ENV_PRESETS.map((p) => ({ id: p.id, name: p.name })),
          tracks: collectSceneTracks(mods).slice(0, 100),
          gameObjectsCount: data?.objects.length ?? 0,
        };
      }

      case 'scene.materials': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') return { materials: editor.sceneMaterials(), shaders: SHADERS };
        if (action === 'set') {
          const batch: Record<string, Params> =
            params.materials !== undefined && typeof params.materials === 'object' && params.materials !== null
              ? (params.materials as Record<string, Params>)
              : { [asStr(params.name, `Mat ${Object.keys(editor.sceneMaterials()).length + 1}`)]: params };
          const updated: string[] = [];
          for (const [name, spec] of Object.entries(batch)) {
            if (!name.trim()) continue;
            const prev = editor.sceneMaterials()[name];
            const shaderRaw = asStr(spec.shader, prev?.shader ?? 'Standard');
            const shader = (SHADERS as readonly string[]).includes(shaderRaw) ? (shaderRaw as SceneMaterial['shader']) : 'Standard';
            const color = spec.color !== undefined ? asVec4(typeof spec.color === 'string' ? [...parseRgb(spec.color), 1] : spec.color, prev?.color ?? [1, 1, 1, 1]) : (prev?.color ?? [1, 1, 1, 1]);
            const mat: SceneMaterial = {
              shader,
              color,
              ...(typeof spec.track === 'string' && spec.track.trim() !== '' ? { track: spec.track.trim() } : prev?.track !== undefined ? { track: prev.track } : {}),
              ...(Array.isArray(spec.keywords) ? { keywords: spec.keywords.map(String) } : prev?.keywords !== undefined ? { keywords: prev.keywords } : {}),
            };
            editor.setSceneMaterial(name, mat, typeof spec.rename === 'string' ? spec.rename : undefined);
            updated.push(typeof spec.rename === 'string' && spec.rename.trim() !== '' ? spec.rename : name);
          }
          return { updated, materials: editor.sceneMaterials() };
        }
        if (action === 'delete') {
          const names = Array.isArray(params.names) ? params.names.map(String) : [asStr(params.name)].filter(Boolean);
          for (const n of names) editor.setSceneMaterial(n, null);
          return { deleted: names, materials: editor.sceneMaterials() };
        }
        throw new Error(`Unknown scene.materials action "${action}".`);
      }

      case 'scene.objects': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          return { objects: editor.sceneObjects() };
        }
        if (action === 'add') {
          const extraMaterials: Record<string, SceneMaterial> = {};
          if (params.materials !== undefined && typeof params.materials === 'object' && params.materials !== null) {
            for (const [name, rawMat] of Object.entries(params.materials as Record<string, Params>)) {
              const shaderRaw = asStr(rawMat?.shader, 'Standard');
              const shader = (SHADERS as readonly string[]).includes(shaderRaw) ? (shaderRaw as SceneMaterial['shader']) : 'Standard';
              const color = rawMat?.color !== undefined ? asVec4(typeof rawMat.color === 'string' ? [...parseRgb(rawMat.color), 1] : rawMat.color, [1, 1, 1, 1]) : ([1, 1, 1, 1] as [number, number, number, number]);
              extraMaterials[name] = {
                shader,
                color,
                ...(typeof rawMat?.track === 'string' && rawMat.track.trim() !== '' ? { track: rawMat.track.trim() } : {}),
              };
            }
          }
          const existingMats = { ...editor.sceneMaterials(), ...extraMaterials };
          const ensureDefaultMat = (colorOpt: unknown, shaderOpt: unknown, isLight: boolean): string => {
            const wantShader = (SHADERS as readonly string[]).includes(asStr(shaderOpt))
              ? (asStr(shaderOpt) as SceneMaterial['shader'])
              : (isLight ? 'OpaqueLight' : 'Standard');
            const wantColor: [number, number, number, number] =
              colorOpt !== undefined
                ? asVec4(typeof colorOpt === 'string' ? [...parseRgb(colorOpt), 1] : colorOpt, [0.85, 0.85, 0.9, 1])
                : [0.85, 0.85, 0.9, 1];
            const found = Object.entries(existingMats).find(
              ([, m]) => m.shader === wantShader && m.color.every((v, i) => Math.abs(v - wantColor[i]!) < 1e-3),
            );
            if (found !== undefined) return found[0];
            let idx = Object.keys(existingMats).length + 1;
            let name = `Mat_${wantShader}_${idx}`;
            while (existingMats[name] !== undefined) name = `Mat_${wantShader}_${++idx}`;
            const created: SceneMaterial = { shader: wantShader, color: wantColor };
            extraMaterials[name] = created;
            existingMats[name] = created;
            return name;
          };

          const rawList = Array.isArray(params.objects) ? params.objects : [params];
          const takenLights = new Map<number, number[]>();
          const added: SceneObject[] = [];
          for (const rawItem of rawList) {
            if (rawItem === null || typeof rawItem !== 'object') continue;
            const o = rawItem as Params;
            const kind = o.kind === 'copy' ? 'copy' : 'shape';
            const uid = typeof o.uid === 'string' && o.uid.trim() !== '' ? o.uid.trim() : newId('o');
            const position = asVec3(o.position, [0, 1.5, 10]);
            const rotation = asVec3(o.rotation, [0, 0, 0]);
            const scale = asVec3(o.scale, [1, 1, 1]);
            const obj: SceneObject = {
              uid,
              name: asStr(o.name, kind === 'shape' ? `${asStr(o.shape, 'Cube')} ${editor.sceneObjects().length + added.length + 1}` : `Copy ${added.length + 1}`),
              kind,
              position,
              rotation,
              scale,
            };
            if (kind === 'shape') {
              const shapeRaw = asStr(o.shape, 'Cube');
              obj.shape = (SHAPES as readonly string[]).includes(shapeRaw) ? (shapeRaw as SceneObject['shape']) : 'Cube';
              const wantsLight = o.light === true || (typeof o.light === 'object' && o.light !== null);
              let matName = asStr(o.material);
              if (matName === '' || existingMats[matName] === undefined) {
                if (matName !== '' && (o.color !== undefined || o.shader !== undefined)) {
                  const sh = (SHADERS as readonly string[]).includes(asStr(o.shader)) ? (asStr(o.shader) as SceneMaterial['shader']) : (wantsLight ? 'OpaqueLight' : 'Standard');
                  const col = o.color !== undefined ? asVec4(typeof o.color === 'string' ? [...parseRgb(o.color), 1] : o.color, [1, 1, 1, 1]) : ([1, 1, 1, 1] as [number, number, number, number]);
                  extraMaterials[matName] = { shader: sh, color: col };
                  existingMats[matName] = extraMaterials[matName];
                } else {
                  matName = ensureDefaultMat(o.color, o.shader, wantsLight);
                }
              }
              obj.material = matName;
              if (o.collision === true) obj.collision = true;
              if (wantsLight) {
                const lSpec = (typeof o.light === 'object' && o.light !== null ? o.light : {}) as Params;
                const lType = Math.round(asNum(lSpec.type, 4));
                const taken = takenLights.get(lType) ?? [];
                const lId = lSpec.id !== undefined ? Math.round(asNum(lSpec.id, 100)) : editor.freeLightId(lType, taken);
                taken.push(lId);
                takenLights.set(lType, taken);
                obj.light = { type: lType, id: lId };
                if (existingMats[matName] && !isLightShader(existingMats[matName].shader)) {
                  extraMaterials[matName] = { ...existingMats[matName], shader: 'OpaqueLight' };
                  existingMats[matName] = extraMaterials[matName];
                }
              }
            } else {
              const source = asStr(o.source);
              if (source === '') throw new Error('Copy object requires "source" Chroma ID.');
              obj.source = source;
              if (typeof o.lookupId === 'string') obj.lookupId = o.lookupId;
              if (typeof o.lookupMethod === 'string') obj.lookupMethod = o.lookupMethod as LookupMethod;
            }
            if (o.hidden === true) obj.hidden = true;
            if (o.space === 'world' || o.space === 'local') obj.space = o.space;
            if (o.tube !== undefined && typeof o.tube === 'object' && o.tube !== null) {
              const t = o.tube as Params;
              obj.tube = { ...(t.alpha !== undefined ? { alpha: asNum(t.alpha, 1) } : {}), ...(t.bloom !== undefined ? { bloom: asNum(t.bloom, 1) } : {}) };
            }
            if (o.array !== undefined && o.array !== null && typeof o.array === 'object') {
              obj.array = parseSceneArray(o.array, obj);
              if (obj.light !== undefined) {
                const count = arrayCount(obj.array);
                const lType = obj.light.type;
                const taken = takenLights.get(lType) ?? [];
                const extraIds: number[] = [];
                for (let k = 1; k < count; k++) {
                  const id = editor.freeLightId(lType, taken);
                  taken.push(id);
                  extraIds.push(id);
                }
                takenLights.set(lType, taken);
                obj.arrayLights = extraIds;
              }
            }
            added.push(obj);
          }
          if (added.length === 0) return { added: 0, uids: [], targetKeys: [] };
          editor.addSceneObjects(added, extraMaterials);
          const targetKeys = added.map((o) => `o:${o.uid}`);
          let group: SceneGroup | null = null;
          if (typeof params.groupName === 'string' && params.groupName.trim() !== '') {
            group = editor.addSceneGroup(params.groupName.trim(), targetKeys, {
              ...(typeof params.parentId === 'string' ? { parentId: params.parentId } : {}),
              ...(typeof params.groupColor === 'string' ? { color: params.groupColor } : {}),
              ...(typeof params.rig === 'boolean' ? { rig: params.rig } : {}),
              ...(parsePivot(params.pivot) !== undefined ? { pivot: parsePivot(params.pivot) } : {}),
            });
          } else if (typeof params.groupId === 'string' && params.groupId.trim() !== '') {
            editor.setSceneGroupMembers(params.groupId.trim(), targetKeys, 'add');
            group = findSceneGroup(editor.sceneGroups(), params.groupId.trim()) ?? null;
          }
          return {
            added: added.length,
            uids: added.map((o) => o.uid),
            targetKeys,
            group: group === null ? null : serializeSceneGroup(group, editor),
          };
        }
        if (action === 'update') {
          const updates = Array.isArray(params.objects) ? params.objects : [params];
          const updated: string[] = [];
          for (const rawItem of updates) {
            if (rawItem === null || typeof rawItem !== 'object') continue;
            const o = rawItem as Params;
            const uid = asStr(o.uid).replace(/^o:/, '');
            if (uid === '') continue;
            editor.changeObjects([uid], (obj) => {
              if (typeof o.name === 'string') obj.name = o.name;
              if (Array.isArray(o.position)) obj.position = asVec3(o.position, obj.position);
              if (Array.isArray(o.rotation)) obj.rotation = asVec3(o.rotation, obj.rotation);
              if (Array.isArray(o.scale)) obj.scale = asVec3(o.scale, obj.scale);
              if (typeof o.shape === 'string' && (SHAPES as readonly string[]).includes(o.shape)) obj.shape = o.shape as SceneObject['shape'];
              if (typeof o.material === 'string') obj.material = o.material;
              if (typeof o.hidden === 'boolean') obj.hidden = o.hidden;
              if (typeof o.collision === 'boolean') obj.collision = o.collision;
              if (o.array === null) {
                delete obj.array;
                delete obj.arrayLights;
              } else if (o.array !== undefined && typeof o.array === 'object') {
                obj.array = parseSceneArray(o.array, obj);
              }
              if (o.tube === null) delete obj.tube;
              else if (o.tube !== undefined && typeof o.tube === 'object') obj.tube = { ...(obj.tube ?? {}), ...(o.tube as TubeValues) };
            });
            updated.push(uid);
          }
          return { updated };
        }
        if (action === 'delete') {
          const uids = (Array.isArray(params.uids) ? params.uids : [params.uid])
            .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
            .map((s) => s.replace(/^o:/, ''));
          editor.removeSceneObjects(uids);
          return { deleted: uids };
        }
        if (action === 'detach_array') {
          const uids = (Array.isArray(params.uids) ? params.uids : [params.uid])
            .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
            .map((s) => s.replace(/^o:/, ''));
          editor.detachArrays(uids);
          return { detached: uids, newSelection: editor.envSelection };
        }
        throw new Error(`Unknown scene.objects action "${action}".`);
      }

      case 'scene.groups': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') return { groups: editor.sceneGroups().map((g) => serializeSceneGroup(g, editor)) };
        if (action === 'create') {
          const members = Array.isArray(params.members) ? params.members.map((m) => normalizeSceneTarget(editor, String(m))) : [];
          const created = editor.addSceneGroup(asStr(params.name, `Group ${editor.sceneGroups().length + 1}`), members, {
            ...(typeof params.parentId === 'string' && params.parentId !== '' ? { parentId: params.parentId } : {}),
            ...(typeof params.color === 'string' ? { color: params.color } : {}),
            ...(typeof params.rig === 'boolean' ? { rig: params.rig } : {}),
            ...(parsePivot(params.pivot) !== undefined ? { pivot: parsePivot(params.pivot) } : {}),
          });
          if (created === null) throw new Error('Could not create scene group.');
          return { created: serializeSceneGroup(created, editor), targetKey: `grp:${created.id}` };
        }
        if (action === 'update') {
          const id = asStr(params.id).replace(/^grp:/, '');
          const ok = editor.updateSceneGroup(id, {
            ...(typeof params.name === 'string' ? { name: params.name } : {}),
            ...(typeof params.color === 'string' ? { color: params.color } : {}),
            ...(typeof params.rig === 'boolean' ? { rig: params.rig } : {}),
            ...(parsePivot(params.pivot) !== undefined ? { pivot: parsePivot(params.pivot) } : {}),
          });
          if (Array.isArray(params.members)) {
            const mode = (['replace', 'add', 'remove'].includes(asStr(params.membersMode)) ? asStr(params.membersMode) : 'replace') as 'replace' | 'add' | 'remove';
            editor.setSceneGroupMembers(id, params.members.map((m) => normalizeSceneTarget(editor, String(m))), mode);
          }
          const grp = findSceneGroup(editor.sceneGroups(), id);
          return { ok, group: grp ? serializeSceneGroup(grp, editor) : null };
        }
        if (action === 'delete') {
          const id = asStr(params.id).replace(/^grp:/, '');
          return { deleted: editor.removeSceneGroup(id) };
        }
        if (action === 'ungroup') {
          const id = asStr(params.id).replace(/^grp:/, '');
          return { ungrouped: editor.ungroupSceneGroup(id) };
        }
        if (action === 'move') {
          const id = asStr(params.id).replace(/^grp:/, '');
          const parentId = params.parentId === null || params.parentId === '' ? null : asStr(params.parentId).replace(/^grp:/, '');
          const beforeId = typeof params.beforeId === 'string' ? params.beforeId.replace(/^grp:/, '') : null;
          return { moved: editor.moveSceneGroup(id, parentId, beforeId, asBool(params.insertAfter, false)) };
        }
        if (action === 'split') {
          const id = asStr(params.id).replace(/^grp:/, '');
          const mode = (['sides', 'alternate', 'halves', 'chunks'].includes(asStr(params.mode)) ? asStr(params.mode) : 'sides') as 'sides' | 'alternate' | 'halves' | 'chunks';
          const count = editor.splitSceneGroup(id, mode);
          const grp = findSceneGroup(editor.sceneGroups(), id);
          return { createdSubgroups: count, group: grp ? serializeSceneGroup(grp, editor) : null };
        }
        if (action === 'duplicate') {
          const id = asStr(params.id).replace(/^grp:/, '');
          const copy = editor.duplicateSceneGroup(id, asBool(params.mirror, false));
          if (copy === null) throw new Error(`Scene group "${id}" not found.`);
          return { created: serializeSceneGroup(copy, editor), targetKey: `grp:${copy.id}` };
        }
        if (action === 'from_template') {
          const tpl = (['byName', 'sides', 'shapes', 'lamps'].includes(asStr(params.template)) ? asStr(params.template) : 'byName') as 'byName' | 'sides' | 'shapes' | 'lamps';
          const count = editor.createSceneGroupsFromTemplate(tpl);
          return { created: count, groups: editor.sceneGroups().map((g) => serializeSceneGroup(g, editor)) };
        }
        if (action === 'set_link') {
          const children = (Array.isArray(params.children) ? params.children : [params.child]).filter(Boolean).map((c) => normalizeSceneTarget(editor, String(c)));
          const parent = params.parent === null || params.parent === '' ? null : normalizeSceneTarget(editor, String(params.parent));
          editor.setLinkParent(children, parent);
          return { links: editor.sceneLinks() };
        }
        throw new Error(`Unknown scene.groups action "${action}".`);
      }

      case 'scene.environment': {
        const project = requireProject();
        const action = asStr(params.action, 'list_parts');
        if (action === 'list_game_objects') {
          const tree = editor.envTree();
          if (tree === null) return { total: 0, objects: [] };
          const query = asStr(params.search).toLowerCase();
          const limit = Math.min(200, Math.max(1, Math.round(asNum(params.limit, 60))));
          const matches: Record<string, unknown>[] = [];
          let total = 0;
          for (const [index, node] of tree.nodes.entries()) {
            if (node.id === null) continue;
            if (query !== '' && !node.name.toLowerCase().includes(query) && !node.id.toLowerCase().includes(query)) continue;
            total++;
            if (matches.length >= limit) continue;
            const key = `g:${index}`;
            const vals = editor.sceneValues(key);
            matches.push({
              targetKey: key,
              index,
              name: node.name,
              chromaId: node.id,
              position: vals?.position.map(round4) ?? null,
              rotation: vals?.rotation.map(round4) ?? null,
              scale: vals?.scale.map(round4) ?? null,
              hidden: vals?.hidden ?? false,
            });
          }
          return { total, truncated: total > matches.length, objects: matches };
        }
        if (action === 'edit_game_object') {
          const rawId = asStr(params.chromaId || params.target);
          let chromaId = rawId;
          if (rawId.startsWith('g:')) {
            const node = editor.envTree()?.nodes.get(Number(rawId.slice(2)));
            if (node?.id === null || node?.id === undefined) throw new Error(`Game object "${rawId}" not found.`);
            chromaId = node.id;
          }
          if (chromaId === '') throw new Error('edit_game_object requires target ("g:<index>") or chromaId.');
          editor.changeScene([chromaId], (edit: SceneEdit) => {
            if (Array.isArray(params.position)) edit.position = asVec3(params.position, edit.position ?? [0, 0, 0]);
            if (Array.isArray(params.rotation)) edit.rotation = asVec3(params.rotation, edit.rotation ?? [0, 0, 0]);
            if (Array.isArray(params.scale)) edit.scale = asVec3(params.scale, edit.scale ?? [1, 1, 1]);
            if (typeof params.hidden === 'boolean') edit.hidden = params.hidden;
            if (params.space === 'world' || params.space === 'local') edit.space = params.space;
            if (params.tube !== undefined && typeof params.tube === 'object' && params.tube !== null) edit.tube = { ...(edit.tube ?? {}), ...(params.tube as TubeValues) };
            if (params.reset === true) {
              delete edit.position;
              delete edit.rotation;
              delete edit.scale;
              delete edit.hidden;
              delete edit.tube;
            }
          });
          return { ok: true, chromaId };
        }
        if (action === 'list_parts') {
          const data = preview.environmentData();
          const parts = data === null ? [] : environmentParts(data);
          return {
            parts,
            hidden: project.environmentMods?.hidden ?? [],
            presets: ENV_PRESETS.map((p) => ({ id: p.id, name: p.name })),
            fog: editor.fogValues(),
            playerRisky: editor.playerRisky(),
          };
        }
        if (action === 'hide_parts') {
          const hidden = Array.isArray(params.hidden) ? params.hidden.map(String) : [];
          const mods: EnvironmentMods = { ...(project.environmentMods ?? {}), hidden: hidden.length > 0 ? hidden : undefined };
          await editor.setEnvironmentMods(mods);
          return { hidden: editor.project?.environmentMods?.hidden ?? [] };
        }
        if (action === 'set_fog') {
          if (params.reset === true) {
            editor.resetFog();
            return { fog: editor.fogValues() };
          }
          const fog = editor.fogValues();
          const setIf = (part: keyof FogValues) => {
            const v = asOptNum(params[part]);
            if (v !== undefined) editor.setPart(['fog'], part, () => [v]);
          };
          setIf('attenuation');
          setIf('offset');
          setIf('startY');
          setIf('height');
          return { fog: { ...fog, ...editor.fogValues() } };
        }
        if (action === 'set_player') {
          editor.setPlayerRisky(asBool(params.risky, true));
          return { playerRisky: editor.playerRisky() };
        }
        if (action === 'apply_preset') {
          const id = asStr(params.presetId || params.id);
          const preset = ENV_PRESETS.find((p) => p.id === id || p.name === id);
          if (preset === undefined) throw new Error(`Environment preset "${id}" not found. Available: ${ENV_PRESETS.map((p) => p.id).join(', ')}`);
          await editor.setEnvironmentMods({ ...(project.environmentMods ?? {}), preset: preset.id });
          return { applied: preset.id, name: preset.name };
        }
        throw new Error(`Unknown scene.environment action "${action}".`);
      }

      // --- Scene Layers, Keyframes, Motions (incl. Equalizer) & Presets ---
      case 'scene.layers': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'set_active') {
          const layer = params.layer === null || params.layer === 'all' ? null : Math.max(0, Math.round(asNum(params.layer, 0)));
          editor.setActiveSceneLayer(layer);
        } else if (action === 'create') {
          const created = editor.createSceneLayer();
          return { created, layers: editor.sceneLayers(), activeLayer: editor.activeSceneLayer };
        } else if (action !== 'list') {
          throw new Error(`Unknown scene.layers action "${action}".`);
        }
        return { layers: editor.sceneLayers(), activeLayer: editor.activeSceneLayer };
      }

      case 'scene.keyframes': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          const target = typeof params.target === 'string' && params.target !== '' ? normalizeSceneTarget(editor, params.target) : null;
          const anims = target !== null ? editor.sceneAnims().filter((a) => a.target === target) : editor.sceneAnims();
          return { anims };
        }
        if (action === 'set') {
          const target = normalizeSceneTarget(editor, asStr(params.target));
          if (target === '') throw new Error('scene.keyframes set requires target (e.g. "o:<uid>", "grp:<id>", "fog", "player", "m:<material>").');
          const rawKeys = Array.isArray(params.keyframes) ? params.keyframes : [params];
          let addedCount = 0;
          editor.changeAnims((anims: SceneAnim[]) => {
            let anim = anims.find((a) => a.target === target);
            if (anim === undefined) anims.push((anim = { target, keys: {} }));
            for (const rawItem of rawKeys) {
              if (rawItem === null || typeof rawItem !== 'object') continue;
              const item = rawItem as Params;
              const part = asStr(item.part, 'position') as AnimPart;
              if (!(ALL_PARTS as readonly string[]).includes(part)) throw new Error(`Invalid animation part "${part}".`);
              const beat = asNum(item.beat, editor.playhead());
              const value = Array.isArray(item.value) ? item.value.map((n) => asNum(n, 0)) : typeof item.value === 'number' ? [item.value] : null;
              if (value === null) throw new Error(`Keyframe for "${part}" at beat ${beat} requires numeric or array "value".`);
              const list: AnimKey[] = (anim.keys[part] ??= []);
              const existing = list.find((k) => Math.abs(k.beat - beat) < 1e-4);
              const easing = typeof item.easing === 'string' && item.easing !== '' ? item.easing : undefined;
              if (existing !== undefined) {
                existing.value = value;
                if (easing !== undefined) existing.easing = easing;
              } else {
                list.push({ id: newId('a'), beat, value, ...(easing !== undefined ? { easing } : {}) });
              }
              list.sort((a, b) => a.beat - b.beat);
              addedCount++;
              if (typeof item.spline === 'boolean') {
                anim.spline ??= {};
                if (item.spline) anim.spline[part] = true;
                else delete anim.spline[part];
              }
              if (typeof item.runs === 'number' && Number.isFinite(item.runs)) {
                anim.repeat ??= {};
                if (item.runs > 1) anim.repeat[part] = Math.round(item.runs) - 1;
                else delete anim.repeat[part];
              }
            }
          });
          return { target, set: addedCount, anim: editor.animOf(target) ?? null };
        }
        if (action === 'delete') {
          if (Array.isArray(params.ids) && params.ids.length > 0) {
            editor.removeAnimKeys(new Set(params.ids.map(String)));
            return { deleted: params.ids.length };
          }
          const target = normalizeSceneTarget(editor, asStr(params.target));
          if (target === '') throw new Error('scene.keyframes delete requires ids or target.');
          const part = typeof params.part === 'string' ? (params.part as AnimPart) : null;
          const from = asOptNum(params.from);
          const to = asOptNum(params.to);
          if (part === null && from === undefined && to === undefined) {
            editor.clearAnims([target]);
            return { cleared: target };
          }
          const anim = editor.animOf(target);
          if (anim === undefined) return { deleted: 0 };
          const doomed = new Set<string>();
          for (const [p, list] of Object.entries(anim.keys)) {
            if (part !== null && p !== part) continue;
            for (const k of list ?? []) {
              if ((from === undefined || k.beat >= from) && (to === undefined || k.beat <= to)) doomed.add(k.id);
            }
          }
          editor.removeAnimKeys(doomed);
          return { deleted: doomed.size };
        }
        throw new Error(`Unknown scene.keyframes action "${action}".`);
      }

      case 'scene.motions': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          const target = typeof params.target === 'string' && params.target !== '' ? normalizeSceneTarget(editor, params.target) : null;
          const layer = asOptNum(params.layer);
          const kind = typeof params.kind === 'string' && params.kind !== '' ? params.kind : null;
          const motions = editor.sceneMotions().filter((m) => {
            if (target !== null && m.target !== target) return false;
            if (layer !== undefined && (m.layer ?? 0) !== layer) return false;
            if (kind !== null && m.kind !== kind) return false;
            return true;
          });
          return { motions };
        }
        if (action === 'add') {
          const rawList = Array.isArray(params.motions) ? params.motions : [params];
          const created: SceneMotion[] = [];
          for (const rawItem of rawList) {
            if (rawItem === null || typeof rawItem !== 'object') continue;
            const item = rawItem as Params;
            const target = normalizeSceneTarget(editor, asStr(item.target));
            if (target === '') throw new Error('scene.motions add requires target (e.g. "grp:<id>" or "o:<uid>").');
            const kind = asStr(item.kind, 'bob') as MotionKind;
            if (!(MOTION_KINDS as readonly string[]).includes(kind)) throw new Error(`Invalid motion kind "${kind}". Valid: ${MOTION_KINDS.join(', ')}`);
            const start = asNum(item.start, editor.playhead());
            const end = asOptNum(item.end);
            const patch = buildMotionPatch(item);
            if (typeof patch.parentTarget === 'string') patch.parentTarget = normalizeSceneTarget(editor, patch.parentTarget);
            const motion = editor.addMotion(target, kind, start, end, patch);
            if (motion !== undefined) created.push(motion);
          }
          return { added: created.length, ids: created.map((m) => m.id), motions: created };
        }
        if (action === 'update') {
          const id = asStr(params.id);
          const patch = buildMotionPatch(params);
          if (typeof patch.parentTarget === 'string') patch.parentTarget = normalizeSceneTarget(editor, patch.parentTarget);
          editor.changeMotion(id, (m) => {
            if (typeof params.start === 'number' && Number.isFinite(params.start)) m.start = params.start;
            if (typeof params.end === 'number' && Number.isFinite(params.end)) m.end = Math.max(m.start + 0.0625, params.end);
            Object.assign(m, patch);
          });
          return { updated: editor.sceneMotions().find((m) => m.id === id) ?? null };
        }
        if (action === 'delete') {
          const ids = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          for (const id of ids) editor.removeMotion(id);
          return { deleted: ids.length };
        }
        if (action === 'copy') {
          const id = asStr(params.id);
          const target = normalizeSceneTarget(editor, asStr(params.target));
          const ok = editor.copyMotionTo(id, target, asOptNum(params.at));
          return { copied: ok };
        }
        if (action === 'move') {
          const id = asStr(params.id);
          const cur = editor.sceneMotions().find((m) => m.id === id);
          if (cur === undefined) throw new Error(`Motion "${id}" not found.`);
          const target = normalizeSceneTarget(editor, asStr(params.target, cur.target));
          const start = asNum(params.start, cur.start);
          const end = asNum(params.end, start + (cur.end - cur.start));
          const ok = editor.moveMotionTo(id, target, start, end);
          return { moved: ok };
        }
        if (action === 'bake') {
          editor.bakeMotion(asStr(params.id));
          return { baked: true };
        }
        throw new Error(`Unknown scene.motions action "${action}".`);
      }

      case 'scene.presets': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          return {
            builtInCards: SCENE_EFFECT_CARDS.map((c) => ({ id: c.id, name: c.name, kind: c.kind, category: c.category, length: c.length, patch: c.patch })),
            customPresets: loadScenePresets(editor),
          };
        }
        if (action === 'apply') {
          const target = normalizeSceneTarget(editor, asStr(params.target));
          if (target === '') throw new Error('scene.presets apply requires target.');
          const start = asNum(params.start, editor.playhead());
          const end = asOptNum(params.end);
          const id = asStr(params.id || params.cardId || params.presetId);
          const card = SCENE_EFFECT_CARDS.find((c) => c.id === id || c.name === id);
          if (card !== undefined) {
            const ok = editor.applySceneTool(target, start, end, { kind: 'motion', cardId: card.id, name: card.name, motionKind: card.kind, length: card.length, patch: card.patch });
            return { applied: ok, source: 'builtIn', id: card.id };
          }
          const custom = loadScenePresets(editor).find((p) => p.id === id || p.name === id);
          if (custom !== undefined) {
            const ok = editor.applySceneTool(target, start, end, { kind: 'preset', preset: custom });
            return { applied: ok, source: 'custom', id: custom.id };
          }
          throw new Error(`Scene effect card or custom preset "${id}" not found.`);
        }
        if (action === 'create') {
          const name = asStr(params.name, 'Custom Scene Effect');
          const duration = Math.max(0.25, asNum(params.duration, 4));
          const rawMotions = Array.isArray(params.motions) ? params.motions : [];
          const motions: Omit<SceneMotion, 'id' | 'target'>[] = rawMotions
            .filter((m): m is Params => m !== null && typeof m === 'object')
            .map((m) => ({
              kind: (asStr(m.kind, 'bob') as MotionKind),
              start: Math.max(0, asNum(m.start, 0)),
              end: Math.max(0.0625, asNum(m.end, duration)),
              axis: Math.round(asNum(m.axis, 1)),
              period: asNum(m.period, 2),
              size: asNum(m.size, 0.5),
              ...buildMotionPatch(m),
            }));
          const preset: SceneEffectPreset = {
            id: typeof params.id === 'string' && params.id !== '' ? params.id : newId('sp'),
            name,
            duration,
            motions,
            ...(params.deltaKeys !== undefined && typeof params.deltaKeys === 'object' ? { deltaKeys: params.deltaKeys as SceneEffectPreset['deltaKeys'] } : {}),
          };
          upsertScenePreset(editor, preset);
          return { created: preset };
        }
        if (action === 'capture') {
          const target = typeof params.target === 'string' ? normalizeSceneTarget(editor, params.target) : '';
          if (target.startsWith('grp:')) editor.selectSceneGroup(target.slice(4));
          else if (target !== '') {
            editor.selectedSceneGroupId = null;
            editor.envSelection = [target];
          }
          const captured = captureScenePresetFromSelection(editor, asStr(params.name, 'Captured Effect'));
          if (captured === null) throw new Error('Target has no motions or keyframes to capture.');
          upsertScenePreset(editor, captured);
          return { captured };
        }
        if (action === 'delete') {
          deleteScenePreset(editor, asStr(params.id));
          return { deleted: asStr(params.id) };
        }
        throw new Error(`Unknown scene.presets action "${action}".`);
      }

      // --- Notes, Bombs, Walls, Arcs, Chains ---
      case 'notes': {
        requireProject();
        const action = asStr(params.action, 'list');
        if (action === 'list') {
          const from = asNum(params.from, -Infinity);
          const to = asNum(params.to, Infinity);
          const limit = Math.min(500, Math.max(1, Math.round(asNum(params.limit, 200))));
          const kindFilter = asStr(params.kind, 'all');
          const result: Record<string, unknown> = {};
          if (kindFilter === 'all' || kindFilter === 'notes') {
            const list = editor.objects.notes.filter((n) => n.b >= from && n.b <= to);
            result.notes = list.slice(0, limit);
            result.notesTotal = list.length;
          }
          if (kindFilter === 'all' || kindFilter === 'bombs') {
            const list = editor.objects.bombs.filter((n) => n.b >= from && n.b <= to);
            result.bombs = list.slice(0, limit);
            result.bombsTotal = list.length;
          }
          if (kindFilter === 'all' || kindFilter === 'walls') {
            const list = editor.objects.walls.filter((w) => w.b + w.d >= from && w.b <= to);
            result.walls = list.slice(0, limit);
            result.wallsTotal = list.length;
          }
          if (kindFilter === 'all' || kindFilter === 'arcs') {
            const list = editor.objects.arcs.filter((a) => a.tb >= from && a.b <= to);
            result.arcs = list.slice(0, limit);
            result.arcsTotal = list.length;
          }
          if (kindFilter === 'all' || kindFilter === 'chains') {
            const list = editor.objects.chains.filter((c) => c.tb >= from && c.b <= to);
            result.chains = list.slice(0, limit);
            result.chainsTotal = list.length;
          }
          return result;
        }
        if (action === 'add') {
          const items: { kind: ObjectKind; item: MapNote | MapBomb | MapWall | MapArc | MapChain }[] = [];
          if (Array.isArray(params.notes)) {
            for (const raw of params.notes as Params[]) {
              items.push({
                kind: 'notes',
                item: {
                  id: newId('n'),
                  b: asNum(raw.b ?? raw.beat, editor.playhead()),
                  x: Math.round(asNum(raw.x, 1)),
                  y: Math.round(asNum(raw.y, 0)),
                  c: Math.round(asNum(raw.c ?? raw.color, 0)),
                  d: Math.round(asNum(raw.d ?? raw.direction, 1)),
                  a: asNum(raw.a ?? raw.angle, 0),
                  ...(raw.customData && typeof raw.customData === 'object' ? { customData: raw.customData as Record<string, unknown> } : {}),
                },
              });
            }
          }
          if (Array.isArray(params.bombs)) {
            for (const raw of params.bombs as Params[]) {
              items.push({
                kind: 'bombs',
                item: {
                  id: newId('b'),
                  b: asNum(raw.b ?? raw.beat, editor.playhead()),
                  x: Math.round(asNum(raw.x, 1)),
                  y: Math.round(asNum(raw.y, 0)),
                  ...(raw.customData && typeof raw.customData === 'object' ? { customData: raw.customData as Record<string, unknown> } : {}),
                },
              });
            }
          }
          if (Array.isArray(params.walls)) {
            for (const raw of params.walls as Params[]) {
              items.push({
                kind: 'walls',
                item: {
                  id: newId('w'),
                  b: asNum(raw.b ?? raw.beat, editor.playhead()),
                  x: Math.round(asNum(raw.x, 0)),
                  y: Math.round(asNum(raw.y, 0)),
                  d: Math.max(0.01, asNum(raw.d ?? raw.duration, 1)),
                  w: Math.max(1, Math.round(asNum(raw.w ?? raw.width, 1))),
                  h: Math.max(1, Math.round(asNum(raw.h ?? raw.height, 5))),
                  ...(raw.customData && typeof raw.customData === 'object' ? { customData: raw.customData as Record<string, unknown> } : {}),
                },
              });
            }
          }
          if (Array.isArray(params.arcs)) {
            for (const raw of params.arcs as Params[]) {
              items.push({
                kind: 'arcs',
                item: {
                  id: newId('r'),
                  c: Math.round(asNum(raw.c, 0)),
                  b: asNum(raw.b, editor.playhead()),
                  x: Math.round(asNum(raw.x, 1)),
                  y: Math.round(asNum(raw.y, 0)),
                  d: Math.round(asNum(raw.d, 1)),
                  mu: asNum(raw.mu, 1),
                  tb: asNum(raw.tb, asNum(raw.b, editor.playhead()) + 2),
                  tx: Math.round(asNum(raw.tx, 1)),
                  ty: Math.round(asNum(raw.ty, 0)),
                  tc: Math.round(asNum(raw.tc, 1)),
                  tmu: asNum(raw.tmu, 1),
                  m: Math.round(asNum(raw.m, 0)),
                },
              });
            }
          }
          if (Array.isArray(params.chains)) {
            for (const raw of params.chains as Params[]) {
              items.push({
                kind: 'chains',
                item: {
                  id: newId('c'),
                  c: Math.round(asNum(raw.c, 0)),
                  b: asNum(raw.b, editor.playhead()),
                  x: Math.round(asNum(raw.x, 1)),
                  y: Math.round(asNum(raw.y, 0)),
                  d: Math.round(asNum(raw.d, 1)),
                  tb: asNum(raw.tb, asNum(raw.b, editor.playhead()) + 0.5),
                  tx: Math.round(asNum(raw.tx, 1)),
                  ty: Math.round(asNum(raw.ty, 2)),
                  sc: Math.max(2, Math.round(asNum(raw.sc, 4))),
                  s: asNum(raw.s, 1),
                },
              });
            }
          }
          if (items.length === 0) return { added: 0, ids: [] };
          editor.addObjects(items, false);
          return { added: items.length, ids: items.map((i) => i.item.id) };
        }
        if (action === 'delete') {
          let ids: string[] = Array.isArray(params.ids) ? params.ids.map(String) : [];
          if (ids.length === 0 && (params.from !== undefined || params.to !== undefined)) {
            const from = asNum(params.from, -Infinity);
            const to = asNum(params.to, Infinity);
            const kind = asStr(params.kind, 'all');
            if (kind === 'all' || kind === 'notes') ids.push(...editor.objects.notes.filter((n) => n.b >= from && n.b <= to).map((n) => n.id));
            if (kind === 'all' || kind === 'bombs') ids.push(...editor.objects.bombs.filter((n) => n.b >= from && n.b <= to).map((n) => n.id));
            if (kind === 'all' || kind === 'walls') ids.push(...editor.objects.walls.filter((w) => w.b + w.d >= from && w.b <= to).map((w) => w.id));
            if (kind === 'all' || kind === 'arcs') ids.push(...editor.objects.arcs.filter((a) => a.tb >= from && a.b <= to).map((a) => a.id));
            if (kind === 'all' || kind === 'chains') ids.push(...editor.objects.chains.filter((c) => c.tb >= from && c.b <= to).map((c) => c.id));
          }
          if (ids.length === 0) return { deleted: 0 };
          editor.removeObjects(new Set(ids));
          return { deleted: ids.length };
        }
        if (action === 'strobe_walls') {
          const ids = Array.isArray(params.ids) ? params.ids.map(String) : [asStr(params.id)].filter(Boolean);
          if (ids.length === 0) throw new Error('strobe_walls requires wall id or ids.');
          const walls = editor.objects.walls.filter((w) => ids.includes(w.id));
          if (walls.length === 0) throw new Error('No matching walls found.');
          editor.selectNotes(new Set(ids));
          const maxEnd = Math.max(...walls.map((w) => w.b + w.d));
          const until = asNum(params.until, maxEnd);
          const step = Math.max(0.0625, asNum(params.step, 0.25));
          const fill = Math.max(0.05, Math.min(1, asNum(params.fill, 0.5)));
          editor.strobeSelectedWalls(until, step, fill);
          return { ok: true, wallsCount: editor.objects.walls.length };
        }
        throw new Error(`Unknown notes action "${action}".`);
      }

      // --- Batch execution ---
      case 'batch': {
        const steps = Array.isArray(params.steps) ? params.steps : [];
        const continueOnError = asBool(params.continueOnError, false);
        const results: { index: number; method: string; ok: boolean; result?: unknown; error?: string }[] = [];
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i] as Params | null;
          const stepMethod = asStr(step?.method);
          if (stepMethod === '' || stepMethod === 'batch') {
            const err = `Invalid batch step #${i}: method "${stepMethod}" is not allowed.`;
            if (!continueOnError) throw new Error(err);
            results.push({ index: i, method: stepMethod, ok: false, error: err });
            continue;
          }
          try {
            const res = await rpc(stepMethod, (step?.params ?? {}) as Params);
            results.push({ index: i, method: stepMethod, ok: true, result: res });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            if (!continueOnError) throw new Error(`Batch step #${i} (${stepMethod}) failed: ${msg}`);
            results.push({ index: i, method: stepMethod, ok: false, error: msg });
          }
        }
        return { stepsExecuted: results.length, results };
      }

      default:
        throw new Error(`Unknown Lumatic automation RPC method: "${method}"`);
    }
  };

  const READ_ONLY_ACTIONS = new Set(['list', 'get', 'list_parts', 'list_game_objects', 'presets_list', 'boost_list']);
  const mcpDomainFor = (method: string, params: Params): { domain: 'notes' | 'lights' | 'scene' | null; count: number } => {
    const action = asStr(params.action, 'list');
    if (method === 'notes') {
      if (READ_ONLY_ACTIONS.has(action)) return { domain: null, count: 0 };
      const count =
        (Array.isArray(params.notes) ? params.notes.length : 0) +
        (Array.isArray(params.bombs) ? params.bombs.length : 0) +
        (Array.isArray(params.walls) ? params.walls.length : 0) +
        (Array.isArray(params.arcs) ? params.arcs.length : 0) +
        (Array.isArray(params.chains) ? params.chains.length : 0);
      return { domain: 'notes', count: Math.max(1, count) };
    }
    if (method.startsWith('lights.')) {
      if (method === 'lights.overview' || READ_ONLY_ACTIONS.has(action)) return { domain: null, count: 0 };
      const count = Array.isArray(params.clips) ? params.clips.length : 1;
      return { domain: 'lights', count: Math.max(1, count) };
    }
    if (method.startsWith('scene.')) {
      if (method === 'scene.overview' || READ_ONLY_ACTIONS.has(action)) return { domain: null, count: 0 };
      const count = Array.isArray(params.objects)
        ? params.objects.length
        : Array.isArray(params.motions)
          ? params.motions.length
          : Array.isArray(params.keyframes)
            ? params.keyframes.length
            : 1;
      return { domain: 'scene', count: Math.max(1, count) };
    }
    return { domain: null, count: 0 };
  };

  const rpc = async (method: string, params: Params = {}): Promise<unknown> => {
    if (method === 'batch') return dispatch(method, params);
    const { domain, count } = mcpDomainFor(method, params);
    return editor.withMcp(domain, count, () => dispatch(method, params));
  };

  return { rpc, state: getState };
}
