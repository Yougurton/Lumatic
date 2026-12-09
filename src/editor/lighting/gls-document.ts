// SPDX-License-Identifier: GPL-2.0-only
import type {
  BeatmapCustomData,
  Difficulty,
  EventBox,
  EventBoxGroup,
  FloatFxEvent,
  FxEventBoxGroup,
  IndexFilter,
  LightColorEvent,
  LightColorEventBox,
  LightRotationEvent,
  LightTransformEventBox,
  LightTranslationEvent,
} from '../../engine/core/beatmap/types';
import { newId, type ClipColor } from '../model';
import { blockLengthOf, BOX_GROUP_KINDS, type AnyEvent, type BoxGroupBlock, type BoxGroupKind, type LightGroupInfo } from './box-groups';

/**
 * Editable native Beat Saber GLS document with copy-on-write delta tracking.
 *
 * - Untouched blocks from the opened map keep their exact raw JSON record (`rawV3`), so saving a
 *   map never alters untouched blocks, unknown fields, or `_fxEventsCollection` indices.
 * - Modified / newly created native blocks and beginner-friendly simple clips / motion cards live
 *   in a lightweight `GlsDeltaState` that snapshots cleanly for Undo/Redo even on 14k-block maps.
 * - Compiles on demand into `Difficulty`'s 4 GLS arrays for instant `Preview.setBoxGroups()` sync
 *   and serializes cleanly to v3.3.0 JSON (`serializeV3Gls` & "How it's written" inspector).
 */

export type AnyGlsBox = EventBox<AnyEvent> & { axis?: number; flip?: number };

export interface EditableGlsBlock {
  id: string;
  kind: BoxGroupKind;
  group: number;
  beat: number;
  boxes: AnyGlsBox[];
  /** FX group type (`t` field in vfxEventBoxGroups; 0 for float FX). */
  fxType?: number;
  customData?: Record<string, unknown>;
}

/** Beginner-friendly color clip painted directly on a GLS group (or expanded single-element) lane. */
export interface GlsSimpleClip {
  id: string;
  group: number;
  /** null = whole group; >= 0 = single element index. */
  element: number | null;
  start: number;
  end: number;
  color: ClipColor;
  endColor?: ClipColor | null;
  startMode: 'on' | 'flash' | 'fadeIn';
  fadeIn: number;
  endMode: 'off' | 'fade' | 'stay';
  fadeOut?: number;
  /** Flashes per beat (0 = solid). */
  strobe: number;
}

export type GlsMotionPreset = 'set' | 'fan' | 'wave' | 'alternate' | 'spin' | 'pulse' | 'reset';

/** Beginner-friendly motion / FX card for GLS rotation, translation, and FX lanes. */
export interface GlsMotionCard {
  id: string;
  group: number;
  kind: 'rotation' | 'translation' | 'fx';
  /** 0 = X, 1 = Y, 2 = Z (rotation / translation). */
  axis: number;
  beat: number;
  duration: number;
  preset: GlsMotionPreset;
  /** Target angle (deg for rotation), shift (-1..1 for translation), or FX float value. */
  value: number;
  /** Distribution spread across elements (deg / shift / FX delta). */
  spread: number;
  /** Extra full turns for rotation. */
  loops: number;
  /** 0 = auto, 1 = CW, 2 = CCW (rotation). */
  direction: number;
  /** Beat Saber easing id (0 linear, 1 inQuad, 2 outQuad, 3 inOutQuad, ...). */
  easing: number;
  flip: boolean;
  reverse: boolean;
}

export interface GlsDeltaState {
  deleted: string[];
  modified: Record<string, EditableGlsBlock>;
  created: EditableGlsBlock[];
  simpleClips: GlsSimpleClip[];
  motionCards: GlsMotionCard[];
}

export function emptyGlsDelta(): GlsDeltaState {
  return { deleted: [], modified: {}, created: [], simpleClips: [], motionCards: [] };
}

export function hasGlsDelta(delta: GlsDeltaState | undefined): boolean {
  if (delta === undefined) return false;
  return (
    delta.deleted.length > 0 ||
    Object.keys(delta.modified).length > 0 ||
    delta.created.length > 0 ||
    delta.simpleClips.length > 0 ||
    delta.motionCards.length > 0
  );
}

export function cloneGlsDelta(delta: GlsDeltaState): GlsDeltaState {
  return structuredClone(delta);
}

/** Immutable base snapshot parsed from the opened map file. */
export interface GlsBaseSnapshot {
  /** Base blocks keyed by `${kind}:${index}`. */
  blocks: Map<string, EditableGlsBlock>;
  /** Exact raw JSON objects per kind from v3 difficulty (null for v4 or synthetic maps). */
  rawV3: {
    color: unknown[];
    rotation: unknown[];
    translation: unknown[];
    fx: unknown[];
    floatEvents: unknown[];
  } | null;
}

export type GlsBoxGroupsSet = Pick<
  Difficulty,
  'lightColorEventBoxGroups' | 'lightRotationEventBoxGroups' | 'lightTranslationEventBoxGroups' | 'fxEventBoxGroups'
>;

export function defaultIndexFilter(): IndexFilter {
  return {
    type: 1,
    param0: 1,
    param1: 0,
    reverse: 0,
    chunks: 0,
    random: 0,
    seed: 0,
    limit: 0,
    limitAffectsType: 0,
  };
}

export function defaultBoxForKind(kind: BoxGroupKind, axis = 0): AnyGlsBox {
  const base: EventBox<AnyEvent> = {
    indexFilter: defaultIndexFilter(),
    beatDistribution: 0,
    beatDistributionType: 1,
    distribution: 0,
    distributionType: 1,
    affectFirst: 0,
    easing: 0,
    events: [],
  };
  if (kind === 'color') {
    base.events = [
      {
        relativeJsonTime: 0,
        color: 1,
        brightness: 1,
        usePrevious: 0,
        easing: -1,
        frequency: 0,
        strobeBrightness: 0,
        strobeFade: 0,
      } satisfies LightColorEvent,
    ];
    return base;
  }
  if (kind === 'rotation') {
    base.events = [
      {
        relativeJsonTime: 0,
        rotation: 0,
        direction: 0,
        easing: 0,
        loop: 0,
        usePrevious: 0,
      } satisfies LightRotationEvent,
    ];
    return { ...base, axis, flip: 0 };
  }
  if (kind === 'translation') {
    base.events = [
      {
        relativeJsonTime: 0,
        translation: 0,
        easing: 0,
        usePrevious: 0,
      } satisfies LightTranslationEvent,
    ];
    return { ...base, axis, flip: 0 };
  }
  base.events = [
    {
      relativeJsonTime: 0,
      value: 0,
      easing: 0,
      usePrevious: 0,
    } satisfies FloatFxEvent,
  ];
  return base;
}

export function createBaseSnapshot(parsed: GlsBoxGroupsSet, originalJson?: string): GlsBaseSnapshot {
  const blocks = new Map<string, EditableGlsBlock>();
  const add = (kind: BoxGroupKind, list: readonly EventBoxGroup<AnyGlsBox>[], fx?: boolean) => {
    list.forEach((group, index) => {
      const id = `${kind}:${String(index)}`;
      blocks.set(id, {
        id,
        kind,
        group: group.id,
        beat: group.jsonTime,
        boxes: structuredClone(group.boxes),
        ...(fx ? { fxType: (group as unknown as FxEventBoxGroup).type ?? 0 } : {}),
        ...(group.customData !== undefined && Object.keys(group.customData).length > 0
          ? { customData: structuredClone(group.customData as Record<string, unknown>) }
          : {}),
      });
    });
  };
  add('color', parsed.lightColorEventBoxGroups as unknown as EventBoxGroup<AnyGlsBox>[]);
  add('rotation', parsed.lightRotationEventBoxGroups as unknown as EventBoxGroup<AnyGlsBox>[]);
  add('translation', parsed.lightTranslationEventBoxGroups as unknown as EventBoxGroup<AnyGlsBox>[]);
  add('fx', parsed.fxEventBoxGroups as unknown as EventBoxGroup<AnyGlsBox>[], true);

  let rawV3: GlsBaseSnapshot['rawV3'] = null;
  if (originalJson !== undefined && originalJson !== '') {
    try {
      const root = JSON.parse(originalJson) as Record<string, unknown>;
      const ver = typeof root.version === 'string' ? root.version : '';
      if (ver.startsWith('3.')) {
        const fxCol = root._fxEventsCollection as { _fl?: unknown[] } | undefined;
        rawV3 = {
          color: Array.isArray(root.lightColorEventBoxGroups) ? root.lightColorEventBoxGroups : [],
          rotation: Array.isArray(root.lightRotationEventBoxGroups) ? root.lightRotationEventBoxGroups : [],
          translation: Array.isArray(root.lightTranslationEventBoxGroups) ? root.lightTranslationEventBoxGroups : [],
          fx: Array.isArray(root.vfxEventBoxGroups) ? root.vfxEventBoxGroups : [],
          floatEvents: Array.isArray(fxCol?._fl) ? fxCol._fl : [],
        };
      }
    } catch {
      rawV3 = null;
    }
  }
  return { blocks, rawV3 };
}

function clipRefToGlsColor(ref: ClipColor['ref']): number {
  if (ref === 'left') return 0;
  if (ref === 'right') return 1;
  if (ref === 'white') return 2;
  return 2;
}

function chromaColorCustomData(color: ClipColor, brightness: number, chromaGls: boolean): BeatmapCustomData | undefined {
  if (!chromaGls || color.ref !== 'custom' || color.rgb === undefined) return undefined;
  return { color: [color.rgb[0], color.rgb[1], color.rgb[2], Math.max(0, brightness)] };
}

/** Compiles a beginner-friendly simple clip on a GLS color group/element into a native GLS block. */
export function compileSimpleClip(clip: GlsSimpleClip, chromaGls = false): EditableGlsBlock {
  const len = Math.max(1 / 64, clip.end - clip.start);
  const filter: IndexFilter =
    clip.element === null
      ? defaultIndexFilter()
      : {
          type: 2,
          param0: clip.element,
          param1: 0,
          reverse: 0,
          chunks: 0,
          random: 0,
          seed: 0,
          limit: 0,
          limitAffectsType: 0,
        };
  const glsColor = clipRefToGlsColor(clip.color.ref);
  const bright = Math.max(0, clip.color.brightness);
  const endColorObj = clip.endColor ?? clip.color;
  const endGlsColor = clipRefToGlsColor(endColorObj.ref);
  const endBright = Math.max(0, endColorObj.brightness);
  const strobe = Math.max(0, Math.round(clip.strobe));

  const makeEvent = (
    relativeJsonTime: number,
    color: number,
    brightness: number,
    easing: number,
    usePrevious: number,
    freq: number,
    custom?: BeatmapCustomData,
  ): LightColorEvent => ({
    relativeJsonTime: Math.round(relativeJsonTime * 10000) / 10000,
    color,
    brightness: Math.round(brightness * 1000) / 1000,
    usePrevious,
    easing,
    frequency: freq,
    strobeBrightness: 0,
    strobeFade: 0,
    ...(custom !== undefined ? { customData: custom } : {}),
  });

  const events: LightColorEvent[] = [];
  const startCustom = chromaColorCustomData(clip.color, bright, chromaGls);
  const endCustom = chromaColorCustomData(endColorObj, endBright, chromaGls);

  if (clip.startMode === 'fadeIn' && clip.fadeIn > 1e-4) {
    const fadeInLen = Math.min(clip.fadeIn, len);
    events.push(makeEvent(0, glsColor, 0, -1, 0, 0, chromaColorCustomData(clip.color, 0, chromaGls)));
    events.push(makeEvent(fadeInLen, glsColor, bright, 0, 0, strobe, startCustom));
  } else if (clip.startMode === 'flash') {
    const settle = Math.min(0.25, len * 0.5);
    events.push(makeEvent(0, glsColor, Math.min(2, bright * 1.4), -1, 0, strobe, chromaColorCustomData(clip.color, Math.min(2, bright * 1.4), chromaGls)));
    if (settle > 1e-4 && settle < len - 1e-4) {
      events.push(makeEvent(settle, glsColor, bright, 0, 0, strobe, startCustom));
    }
  } else {
    events.push(makeEvent(0, glsColor, bright, -1, 0, strobe, startCustom));
  }

  // Optional color gradient across clip before fade-out
  if (clip.endColor !== null && clip.endColor !== undefined && clip.endMode !== 'fade') {
    const gradT = clip.endMode === 'off' ? Math.max(events[events.length - 1]!.relativeJsonTime + 1 / 64, len - 1 / 64) : len;
    if (gradT > events[events.length - 1]!.relativeJsonTime + 1e-4) {
      events.push(makeEvent(gradT, endGlsColor, endBright, 0, 0, strobe, endCustom));
    }
  }

  if (clip.endMode === 'fade') {
    const fadeOutDur = clip.fadeOut !== undefined && clip.fadeOut > 0 ? Math.min(clip.fadeOut, len) : len;
    const fadeStart = Math.max(0, len - fadeOutDur);
    const lastT = events[events.length - 1]!.relativeJsonTime;
    if (fadeStart > lastT + 1e-4) {
      events.push(makeEvent(fadeStart, glsColor, bright, -1, 1, strobe));
    }
    events.push(makeEvent(len, endGlsColor, 0, 0, 0, 0, chromaColorCustomData(endColorObj, 0, chromaGls)));
  } else if (clip.endMode === 'off') {
    events.push(makeEvent(len, endGlsColor, 0, -1, 0, 0));
  }

  return {
    id: `sclip:${clip.id}`,
    kind: 'color',
    group: clip.group,
    beat: clip.start,
    boxes: [
      {
        indexFilter: filter,
        beatDistribution: 0,
        beatDistributionType: 1,
        distribution: 0,
        distributionType: 1,
        affectFirst: 0,
        easing: 0,
        events,
      },
    ],
  };
}

/** Compiles a beginner-friendly motion or FX card into a native GLS rotation/translation/FX block. */
export function compileMotionCard(card: GlsMotionCard): EditableGlsBlock {
  const dur = Math.max(0, card.duration);
  const reverse = card.reverse ? 1 : 0;
  const flip = card.flip ? 1 : 0;
  const makeFilter = (type = 1, param0 = 1, param1 = 0): IndexFilter => ({
    type,
    param0,
    param1,
    reverse,
    chunks: 0,
    random: 0,
    seed: 0,
    limit: 0,
    limitAffectsType: 0,
  });

  const makeBox = (
    filter: IndexFilter,
    beatDist: number,
    valDist: number,
    events: AnyEvent[],
    affectFirst = 0,
  ): AnyGlsBox => {
    const base: EventBox<AnyEvent> = {
      indexFilter: filter,
      beatDistribution: beatDist,
      beatDistributionType: 1,
      distribution: valDist,
      distributionType: 1,
      affectFirst,
      easing: card.easing,
      events,
    };
    return card.kind === 'fx' ? base : { ...base, axis: card.axis, flip };
  };

  const ev = (t: number, val: number, easing = card.easing, loops = card.loops, usePrevious = 0): AnyEvent => {
    const rel = Math.round(t * 10000) / 10000;
    if (card.kind === 'rotation') {
      return {
        relativeJsonTime: rel,
        rotation: val,
        direction: card.direction,
        easing,
        loop: loops,
        usePrevious,
      } satisfies LightRotationEvent;
    }
    if (card.kind === 'translation') {
      return {
        relativeJsonTime: rel,
        translation: val,
        easing,
        usePrevious,
      } satisfies LightTranslationEvent;
    }
    return {
      relativeJsonTime: rel,
      value: val,
      easing,
      usePrevious,
    } satisfies FloatFxEvent;
  };

  let boxes: AnyGlsBox[] = [];
  if (card.preset === 'reset') {
    boxes = [makeBox(makeFilter(), 0, 0, [ev(0, 0, 0, 0, 1), ev(dur, 0, card.easing, 0, 0)])];
  } else if (card.preset === 'alternate') {
    boxes = [
      makeBox(makeFilter(2, 0, 2), 0, 0, [ev(0, 0, 0, 0, 1), ev(dur, card.value, card.easing, card.loops, 0)]),
      makeBox(makeFilter(2, 1, 2), 0, 0, [ev(0, 0, 0, 0, 1), ev(dur, -card.value, card.easing, card.loops, 0)]),
    ];
  } else if (card.preset === 'wave') {
    const waveBeat = Math.max(0.25, dur * 0.5);
    const moveDur = Math.max(0.125, dur - waveBeat);
    boxes = [makeBox(makeFilter(), waveBeat, card.spread, [ev(0, 0, 0, 0, 1), ev(moveDur, card.value, card.easing, card.loops, 0)], card.spread !== 0 ? 1 : 0)];
  } else if (card.preset === 'pulse') {
    const half = Math.max(1 / 32, dur * 0.5);
    boxes = [makeBox(makeFilter(), 0, card.spread, [ev(0, 0, 0, 0, 1), ev(half, card.value, card.easing, 0, 0), ev(dur, 0, card.easing, 0, 0)])];
  } else if (card.preset === 'fan') {
    boxes = [makeBox(makeFilter(), 0, card.spread !== 0 ? card.spread : card.value, [ev(0, 0, 0, 0, 1), ev(dur, card.value, card.easing, card.loops, 0)], 1)];
  } else if (card.preset === 'spin') {
    const loops = Math.max(1, card.loops || 1);
    boxes = [makeBox(makeFilter(), 0, card.spread, [ev(0, 0, 0, 0, 1), ev(dur, card.value, card.easing, loops, 0)])];
  } else {
    // 'set'
    boxes = [makeBox(makeFilter(), 0, card.spread, dur > 1e-4 ? [ev(0, 0, 0, 0, 1), ev(dur, card.value, card.easing, card.loops, 0)] : [ev(0, card.value, -1, card.loops, 0)])];
  }

  return {
    id: `mcard:${card.id}`,
    kind: card.kind,
    group: card.group,
    beat: card.beat,
    boxes,
    ...(card.kind === 'fx' ? { fxType: 0 } : {}),
  };
}

/** Converts an `EditableGlsBlock` to the engine's `EventBoxGroup` shape for 3D preview & expansion. */
export function toEngineEventGroup(block: EditableGlsBlock): EventBoxGroup<AnyGlsBox> | FxEventBoxGroup {
  const base: EventBoxGroup<AnyGlsBox> = {
    jsonTime: block.beat,
    songBpmTime: 0,
    id: block.group,
    boxes: block.boxes,
    ...(block.customData !== undefined && Object.keys(block.customData).length > 0 ? { customData: block.customData as BeatmapCustomData } : {}),
  };
  if (block.kind === 'fx') {
    return { ...(base as unknown as EventBoxGroup<EventBox<FloatFxEvent>>), type: block.fxType ?? 0 };
  }
  return base;
}

/** Builds the complete live `GlsBoxGroupsSet` for `Preview.setBoxGroups()` from base + delta. */
export function buildLiveBoxGroups(base: GlsBaseSnapshot, delta: GlsDeltaState, chromaGls = false): GlsBoxGroupsSet {
  const deleted = new Set(delta.deleted);
  const out: GlsBoxGroupsSet = {
    lightColorEventBoxGroups: [],
    lightRotationEventBoxGroups: [],
    lightTranslationEventBoxGroups: [],
    fxEventBoxGroups: [],
  };
  const pushBlock = (block: EditableGlsBlock) => {
    const group = toEngineEventGroup(block);
    if (block.kind === 'color') out.lightColorEventBoxGroups.push(group as unknown as EventBoxGroup<LightColorEventBox>);
    else if (block.kind === 'rotation') out.lightRotationEventBoxGroups.push(group as unknown as EventBoxGroup<LightTransformEventBox<LightRotationEvent>>);
    else if (block.kind === 'translation') out.lightTranslationEventBoxGroups.push(group as unknown as EventBoxGroup<LightTransformEventBox<LightTranslationEvent>>);
    else out.fxEventBoxGroups.push(group as FxEventBoxGroup);
  };

  for (const [key, block] of base.blocks) {
    if (deleted.has(key)) continue;
    pushBlock(delta.modified[key] ?? block);
  }
  for (const block of delta.created) pushBlock(block);
  for (const clip of delta.simpleClips) pushBlock(compileSimpleClip(clip, chromaGls));
  for (const card of delta.motionCards) pushBlock(compileMotionCard(card));

  out.lightColorEventBoxGroups.sort((a, b) => a.jsonTime - b.jsonTime);
  out.lightRotationEventBoxGroups.sort((a, b) => a.jsonTime - b.jsonTime);
  out.lightTranslationEventBoxGroups.sort((a, b) => a.jsonTime - b.jsonTime);
  out.fxEventBoxGroups.sort((a, b) => a.jsonTime - b.jsonTime);
  return out;
}

/**
 * Builds timeline `BoxGroupBlock[]` directly from `(base, delta)` preserving every block's stable
 * `EditableGlsBlock.id` (`color:12`, `gls_...`, `sclip:...`, `mcard:...`) regardless of edits/deletes.
 */
export function readEditableBoxGroups(
  base: GlsBaseSnapshot,
  delta: GlsDeltaState,
  groups: readonly LightGroupInfo[] = [],
  chromaGls = false,
): BoxGroupBlock[] {
  const counts = new Map(groups.map((group) => [group.id, group.count]));
  const deleted = new Set(delta.deleted);
  const out: BoxGroupBlock[] = [];

  const push = (block: EditableGlsBlock, sourceIndex: number, forcedLength?: number) => {
    const eventGroup = toEngineEventGroup(block) as unknown as EventBoxGroup<AnyGlsBox>;
    const axes =
      block.kind === 'rotation' || block.kind === 'translation'
        ? [...new Set(block.boxes.map((box) => box.axis ?? 0))].sort((a, b) => a - b)
        : [];
    const length = forcedLength ?? blockLengthOf(block.kind, eventGroup, counts.get(block.group) ?? 0);
    out.push({
      id: block.id,
      kind: block.kind,
      group: block.group,
      beat: block.beat,
      length,
      axes,
      boxes: block.boxes,
      eventGroup,
      events: block.boxes.reduce((sum, box) => sum + box.events.length, 0),
      source: { kind: block.kind, index: sourceIndex },
      ...(block.customData !== undefined && Object.keys(block.customData).length > 0 ? { customData: block.customData as BeatmapCustomData } : {}),
    });
  };

  let idx = 0;
  for (const [key, block] of base.blocks) {
    if (deleted.has(key)) continue;
    push(delta.modified[key] ?? block, idx++);
  }
  for (const block of delta.created) push(block, idx++);
  for (const clip of delta.simpleClips) {
    push(compileSimpleClip(clip, chromaGls), idx++, Math.max(1 / 64, clip.end - clip.start));
  }
  for (const card of delta.motionCards) {
    push(compileMotionCard(card), idx++, Math.max(0, card.duration));
  }

  const order = new Map(BOX_GROUP_KINDS.map((kind, i) => [kind, i]));
  return out.sort((a, b) => a.beat - b.beat || order.get(a.kind)! - order.get(b.kind)! || a.source.index - b.source.index);
}

/** Looks up any editable native block by id (base, modified, or created). */
export function findEditableBlock(base: GlsBaseSnapshot, delta: GlsDeltaState, id: string): EditableGlsBlock | null {
  if (delta.deleted.includes(id)) return null;
  if (delta.modified[id] !== undefined) return delta.modified[id]!;
  const created = delta.created.find((item) => item.id === id);
  if (created !== undefined) return created;
  return base.blocks.get(id) ?? null;
}

/** Lists all active native blocks (excluding deleted; excluding simpleClips/motionCards which are compiled separately). */
export function listActiveEditableBlocks(base: GlsBaseSnapshot, delta: GlsDeltaState): EditableGlsBlock[] {
  const deleted = new Set(delta.deleted);
  const out: EditableGlsBlock[] = [];
  for (const [key, block] of base.blocks) {
    if (deleted.has(key)) continue;
    out.push(delta.modified[key] ?? block);
  }
  for (const block of delta.created) out.push(block);
  return out;
}

/** Mutates (returns updated clone of) delta to update a native block (base -> modified, or created in place). */
export function upsertBlockInDelta(base: GlsBaseSnapshot, delta: GlsDeltaState, updated: EditableGlsBlock): GlsDeltaState {
  const next = cloneGlsDelta(delta);
  if (base.blocks.has(updated.id)) {
    next.deleted = next.deleted.filter((id) => id !== updated.id);
    next.modified[updated.id] = structuredClone(updated);
  } else {
    const idx = next.created.findIndex((item) => item.id === updated.id);
    if (idx >= 0) next.created[idx] = structuredClone(updated);
    else next.created.push(structuredClone(updated));
  }
  return next;
}

/** Removes a native block, simple clip, or motion card from delta. */
export function removeBlockFromDelta(base: GlsBaseSnapshot, delta: GlsDeltaState, id: string): GlsDeltaState {
  const next = cloneGlsDelta(delta);
  if (id.startsWith('sclip:')) {
    const clipId = id.slice('sclip:'.length);
    next.simpleClips = next.simpleClips.filter((c) => c.id !== clipId);
    return next;
  }
  if (id.startsWith('mcard:')) {
    const cardId = id.slice('mcard:'.length);
    next.motionCards = next.motionCards.filter((c) => c.id !== cardId);
    return next;
  }
  if (base.blocks.has(id)) {
    if (!next.deleted.includes(id)) next.deleted.push(id);
    delete next.modified[id];
  } else {
    next.created = next.created.filter((item) => item.id !== id);
  }
  return next;
}

/** Converts a simple clip into a native editable GLS block (for "Open as GLS block"). */
export function promoteSimpleClipInDelta(delta: GlsDeltaState, clipId: string, chromaGls = false): { delta: GlsDeltaState; block: EditableGlsBlock | null } {
  const clip = delta.simpleClips.find((item) => item.id === clipId);
  if (clip === undefined) return { delta, block: null };
  const compiled = compileSimpleClip(clip, chromaGls);
  const block: EditableGlsBlock = { ...compiled, id: newId('gls') };
  const next = cloneGlsDelta(delta);
  next.simpleClips = next.simpleClips.filter((item) => item.id !== clipId);
  next.created.push(block);
  return { delta: next, block };
}

/** Converts a motion card into a native editable GLS block (for "Open as GLS block"). */
export function promoteMotionCardInDelta(delta: GlsDeltaState, cardId: string): { delta: GlsDeltaState; block: EditableGlsBlock | null } {
  const card = delta.motionCards.find((item) => item.id === cardId);
  if (card === undefined) return { delta, block: null };
  const compiled = compileMotionCard(card);
  const block: EditableGlsBlock = { ...compiled, id: newId('gls') };
  const next = cloneGlsDelta(delta);
  next.motionCards = next.motionCards.filter((item) => item.id !== cardId);
  next.created.push(block);
  return { delta: next, block };
}

// ----- v3.3.0 Serialization (Lossless for untouched blocks; exact preview in "How it's written") -----

const round = (n: number) => Math.round(n * 10000) / 10000;

function v3Filter(f: IndexFilter): Record<string, number> {
  const out: Record<string, number> = { f: f.type, p: f.param0, t: f.param1 };
  if (f.reverse !== 0) out.r = f.reverse;
  if (f.chunks !== 0) out.c = f.chunks;
  if (f.random !== 0) out.n = f.random;
  if (f.seed !== 0) out.s = f.seed;
  if (f.limit !== 0) out.l = round(f.limit);
  if (f.limitAffectsType !== 0) out.d = f.limitAffectsType;
  return out;
}

function v3ColorEvent(e: LightColorEvent): Record<string, unknown> {
  const transition = e.usePrevious === 1 ? 2 : e.easing === -1 ? 0 : 1;
  const out: Record<string, unknown> = { b: round(e.relativeJsonTime), i: transition, c: e.color, s: round(e.brightness) };
  if (e.frequency !== 0) out.f = e.frequency;
  if (e.strobeBrightness !== 0) out.sb = round(e.strobeBrightness);
  if (e.strobeFade !== 0) out.sf = e.strobeFade;
  if (e.customData !== undefined && Object.keys(e.customData).length > 0) out.customData = e.customData;
  return out;
}

function v3RotationEvent(e: LightRotationEvent): Record<string, unknown> {
  const out: Record<string, unknown> = { b: round(e.relativeJsonTime), p: e.usePrevious, e: e.easing, l: e.loop, r: round(e.rotation), o: e.direction };
  if (e.customData !== undefined && Object.keys(e.customData).length > 0) out.customData = e.customData;
  return out;
}

function v3TranslationEvent(e: LightTranslationEvent): Record<string, unknown> {
  const out: Record<string, unknown> = { b: round(e.relativeJsonTime), p: e.usePrevious, e: e.easing, t: round(e.translation) };
  if (e.customData !== undefined && Object.keys(e.customData).length > 0) out.customData = e.customData;
  return out;
}

function v3FloatEvent(e: FloatFxEvent): Record<string, unknown> {
  const out: Record<string, unknown> = { b: round(e.relativeJsonTime), p: e.usePrevious, v: round(e.value), i: e.easing };
  if (e.customData !== undefined && Object.keys(e.customData).length > 0) out.customData = e.customData;
  return out;
}

/** Serializes one `EditableGlsBlock` into its exact v3.3.0 Beat Saber JSON object. */
export function serializeV3Block(block: EditableGlsBlock, floatPool?: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = { b: round(block.beat), g: block.group };
  if (block.kind === 'color') {
    out.e = block.boxes.map((box) => {
      const item: Record<string, unknown> = {
        f: v3Filter(box.indexFilter),
        w: round(box.beatDistribution),
        d: box.beatDistributionType,
        r: round(box.distribution),
        t: box.distributionType,
        b: box.affectFirst,
        i: box.easing,
        e: (box.events as LightColorEvent[]).map(v3ColorEvent),
      };
      if (box.customData !== undefined && Object.keys(box.customData).length > 0) item.customData = box.customData;
      return item;
    });
  } else if (block.kind === 'rotation') {
    out.e = block.boxes.map((box) => {
      const item: Record<string, unknown> = {
        f: v3Filter(box.indexFilter),
        w: round(box.beatDistribution),
        d: box.beatDistributionType,
        s: round(box.distribution),
        t: box.distributionType,
        b: box.affectFirst,
        i: box.easing,
        a: box.axis ?? 0,
        r: box.flip ?? 0,
        l: (box.events as LightRotationEvent[]).map(v3RotationEvent),
      };
      if (box.customData !== undefined && Object.keys(box.customData).length > 0) item.customData = box.customData;
      return item;
    });
  } else if (block.kind === 'translation') {
    out.e = block.boxes.map((box) => {
      const item: Record<string, unknown> = {
        f: v3Filter(box.indexFilter),
        w: round(box.beatDistribution),
        d: box.beatDistributionType,
        s: round(box.distribution),
        t: box.distributionType,
        b: box.affectFirst,
        i: box.easing,
        a: box.axis ?? 0,
        r: box.flip ?? 0,
        l: (box.events as LightTranslationEvent[]).map(v3TranslationEvent),
      };
      if (box.customData !== undefined && Object.keys(box.customData).length > 0) item.customData = box.customData;
      return item;
    });
  } else {
    out.t = block.fxType ?? 0;
    const pool = floatPool ?? [];
    out.e = block.boxes.map((box) => {
      const indices: number[] = [];
      for (const ev of box.events as FloatFxEvent[]) {
        indices.push(pool.length);
        pool.push(v3FloatEvent(ev));
      }
      const item: Record<string, unknown> = {
        f: v3Filter(box.indexFilter),
        w: round(box.beatDistribution),
        d: box.beatDistributionType,
        s: round(box.distribution),
        t: box.distributionType,
        b: box.affectFirst,
        i: box.easing,
        l: indices,
      };
      if (box.customData !== undefined && Object.keys(box.customData).length > 0) item.customData = box.customData;
      return item;
    });
  }
  if (block.customData !== undefined && Object.keys(block.customData).length > 0) out.customData = block.customData;
  return out;
}

/**
 * Writes modified/created/compiled GLS blocks into a parsed v3 difficulty root object.
 * Untouched kinds are never rewritten; untouched blocks within a touched kind retain their exact
 * original JSON object (`base.rawV3`) and untouched `_fxEventsCollection._fl` entries keep indices.
 */
export function applyV3GlsToRoot(
  root: Record<string, unknown>,
  base: GlsBaseSnapshot,
  delta: GlsDeltaState,
  chromaGls = false,
): void {
  if (!hasGlsDelta(delta)) return;
  const deleted = new Set(delta.deleted);
  const compiledClips = delta.simpleClips.map((c) => compileSimpleClip(c, chromaGls));
  const compiledMotion = delta.motionCards.map((c) => compileMotionCard(c));

  const kindDirty = (kind: BoxGroupKind) =>
    delta.deleted.some((id) => id.startsWith(`${kind}:`)) ||
    Object.keys(delta.modified).some((id) => id.startsWith(`${kind}:`)) ||
    delta.created.some((b) => b.kind === kind) ||
    (kind === 'color' && compiledClips.length > 0) ||
    compiledMotion.some((b) => b.kind === kind);

  const floatPool: unknown[] = base.rawV3 !== null ? [...base.rawV3.floatEvents] : [];

  const writeKind = (
    kind: BoxGroupKind,
    rootKey: 'lightColorEventBoxGroups' | 'lightRotationEventBoxGroups' | 'lightTranslationEventBoxGroups' | 'vfxEventBoxGroups',
  ) => {
    if (!kindDirty(kind)) return;
    const rawList = base.rawV3?.[kind] ?? [];
    const entries: { beat: number; order: number; json: unknown }[] = [];
    let order = 0;

    // 1. Base blocks (untouched -> verbatim raw JSON; modified -> serialized)
    for (const [key, block] of base.blocks) {
      if (block.kind !== kind) continue;
      if (deleted.has(key)) continue;
      const idx = Number.parseInt(key.slice(kind.length + 1), 10);
      const mod = delta.modified[key];
      if (mod !== undefined) {
        entries.push({ beat: mod.beat, order: order++, json: serializeV3Block(mod, kind === 'fx' ? floatPool : undefined) });
      } else if (Number.isInteger(idx) && rawList[idx] !== undefined) {
        entries.push({ beat: block.beat, order: order++, json: rawList[idx] });
      } else {
        entries.push({ beat: block.beat, order: order++, json: serializeV3Block(block, kind === 'fx' ? floatPool : undefined) });
      }
    }

    // 2. Created + compiled blocks
    const extras = [
      ...delta.created.filter((b) => b.kind === kind),
      ...(kind === 'color' ? compiledClips : []),
      ...compiledMotion.filter((b) => b.kind === kind),
    ];
    for (const block of extras) {
      entries.push({ beat: block.beat, order: order++, json: serializeV3Block(block, kind === 'fx' ? floatPool : undefined) });
    }

    entries.sort((a, b) => a.beat - b.beat || a.order - b.order);
    root[rootKey] = entries.map((item) => item.json);
  };

  writeKind('color', 'lightColorEventBoxGroups');
  writeKind('rotation', 'lightRotationEventBoxGroups');
  writeKind('translation', 'lightTranslationEventBoxGroups');
  if (kindDirty('fx')) {
    writeKind('fx', 'vfxEventBoxGroups');
    const existingCol =
      typeof root._fxEventsCollection === 'object' && root._fxEventsCollection !== null
        ? { ...(root._fxEventsCollection as Record<string, unknown>) }
        : {};
    existingCol._fl = floatPool;
    root._fxEventsCollection = existingCol;
  }
}
