// SPDX-License-Identifier: GPL-2.0-only
import { Matrix4, Quaternion, Vector3 } from 'three';
import { easingFromName } from '../../engine/core/easing';
import { chromaRotation, dataRotation } from './env-scene';
import { evalExtendedMotion, tryNativeRepeatEvent, type AudioBand, type AudioSampler, type GroupOrder, type VisibilityMode, type VisibilityStyle } from './scene-clips';

/**
 * The scene's animation as the scene editor keeps it: keys on beats of the song — what a thing is at
 * that beat. Between two keys it goes from one to the other (the later key's easing says how). Before
 * the first key it is as it is set without animation; after the last it stays as the last key has it.
 *
 * What can be animated:
 * - an object ("o:<uid>" — an added one, or a game object's Chroma id): its place, turn and size, and —
 *   a lamp — how bright its colour is and how much it glows in the fog;
 * - a material ("m:<name>"): its colour;
 * - the fog ("fog"): its density, offset, lower edge and height;
 * - the player ("player"): where it stands and how it's turned.
 *
 * Written into the map as a track on the thing and one event a part: AnimateTrack (places, turns,
 * sizes, colours) or AnimateComponent (fog, lamps), from the first key to the last, the beats turned into
 * shares of that length.
 */
export type AnimPart = 'position' | 'rotation' | 'scale' | 'color' | 'attenuation' | 'offset' | 'startY' | 'height' | 'alpha' | 'bloom';
/** An object's place, turn and size. */
export const ANIM_PARTS: readonly AnimPart[] = ['position', 'rotation', 'scale'];
export const FOG_PARTS: readonly AnimPart[] = ['attenuation', 'offset', 'startY', 'height'];
export const TUBE_PARTS: readonly AnimPart[] = ['alpha', 'bloom'];
export const ALL_PARTS: readonly AnimPart[] = [...ANIM_PARTS, 'color', ...FOG_PARTS, ...TUBE_PARTS];
/** How many numbers a part's value has. */
export const PART_SIZE: Record<AnimPart, number> = { position: 3, rotation: 3, scale: 3, color: 4, attenuation: 1, offset: 1, startY: 1, height: 1, alpha: 1, bloom: 1 };
/** The parts written with AnimateComponent: the component and its field. */
const COMPONENT: Partial<Record<AnimPart, [string, string]>> = {
  attenuation: ['BloomFogEnvironment', 'attenuation'],
  offset: ['BloomFogEnvironment', 'offset'],
  startY: ['BloomFogEnvironment', 'startY'],
  height: ['BloomFogEnvironment', 'height'],
  alpha: ['TubeBloomPrePassLight', 'colorAlphaMultiplier'],
  bloom: ['TubeBloomPrePassLight', 'bloomFogIntensityMultiplier'],
};

export interface AnimKey {
  id: string;
  beat: number;
  value: number[];
  /** How it comes to this key from the one before (none: evenly). */
  easing?: string;
}

export interface SceneAnim {
  /** "o:<uid>", a game object's Chroma id, "m:<material>", "fog" or "player". */
  target: string;
  keys: Partial<Record<AnimPart, AnimKey[]>>;
  /** How many more times a part's keys play, one run after another (none: once). */
  repeat?: Partial<Record<AnimPart, number>>;
  /** Parts that go along a smooth curve through their keys (not straight from one to the next). */
  spline?: Partial<Record<AnimPart, boolean>>;
}

/** The parts a thing has (`tube`: an object that is a lamp). */
export function partsOf(target: string, tube = false): readonly AnimPart[] {
  if (target.startsWith('m:')) return ['color'];
  if (target === 'fog') return FOG_PARTS;
  if (target === 'player') return ['position', 'rotation'];
  return tube ? [...ANIM_PARTS, ...TUBE_PARTS] : ANIM_PARTS;
}

/** How many times a part plays in all. */
export const animRuns = (anim: SceneAnim | undefined, part: AnimPart) => 1 + Math.max(0, Math.round(anim?.repeat?.[part] ?? 0));

/** A turn from one key to the next that is half a round or more about an axis: the game would take it
 *  the short way (a whole round: not at all), so it is taken axis by axis instead. */
const longTurn = (from: readonly number[], to: readonly number[]) => from.some((value, k) => Math.abs((to[k] ?? 0) - value) >= 180 - 1e-6);

const sortedCache = new WeakMap<readonly AnimKey[], { beats: string; sorted: AnimKey[] }>();
/** Keys in their order on the song (worked out once for a list of keys while it stays as it is). */
export const sortedKeys = (keys: readonly AnimKey[] | undefined): AnimKey[] => {
  if (keys === undefined) return [];
  const beats = keys.map((key) => key.beat).join(',');
  const known = sortedCache.get(keys);
  if (known !== undefined && known.beats === beats) return known.sorted;
  const sorted = [...keys].sort((a, b) => a.beat - b.beat);
  sortedCache.set(keys, { beats, sorted });
  return sorted;
};

/** Whether an animation has any key at all. */
export const hasKeys = (anim: SceneAnim | undefined) => anim !== undefined && ALL_PARTS.some((part) => (anim.keys[part] ?? []).length > 0);

const round = (value: number) => {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/** The beats a part plays over: from its first key to its last, all its runs counted (null: no keys). */
export function partSpan(anim: SceneAnim | undefined, part: AnimPart): { from: number; to: number; length: number } | null {
  const keys = sortedKeys(anim?.keys[part]);
  const first = keys[0];
  if (first === undefined) return null;
  const length = keys[keys.length - 1]!.beat - first.beat;
  return { from: first.beat, to: first.beat + length * animRuns(anim, part), length };
}

/** A Catmull-Rom curve's point between b and c (a, d: the keys around them). */
const catmull = (a: number, b: number, c: number, d: number, t: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);

/** A part's value at a beat (null: before its first key, or it has none — the thing's own value). */
export function animValue(anim: SceneAnim | undefined, part: AnimPart, beat: number): number[] | null {
  const keys = sortedKeys(anim?.keys[part]);
  const first = keys[0];
  if (first === undefined || beat < first.beat - 1e-6) return null;
  // (played again and again: the beat is taken back into the first run)
  const length = keys[keys.length - 1]!.beat - first.beat;
  const runs = animRuns(anim, part);
  if (runs > 1 && length > 1e-9 && beat < first.beat + length * runs - 1e-6) beat = first.beat + ((beat - first.beat) % length);
  let at = 0;
  while (at + 1 < keys.length && keys[at + 1]!.beat <= beat + 1e-6) at++;
  const from = keys[at]!;
  const to = keys[at + 1];
  if (to === undefined || to.beat - from.beat < 1e-9) return [...from.value];
  const t = easingFromName(to.easing)(Math.min(1, Math.max(0, (beat - from.beat) / (to.beat - from.beat))));
  if (part === 'rotation' && !longTurn(from.value, to.value)) {
    // (turns go the short way round, as the game takes them)
    const a = new Quaternion().fromArray(dataRotation(from.value));
    const b = new Quaternion().fromArray(dataRotation(to.value));
    return chromaRotation(a.slerp(b, t).toArray());
  }
  if (anim?.spline?.[part] === true && part !== 'rotation') {
    const before = keys[at - 1] ?? from;
    const after = keys[at + 2] ?? to;
    return from.value.map((value, k) => round(catmull(before.value[k]!, value, to.value[k]!, after.value[k]!, t)));
  }
  return from.value.map((value, k) => round(value + ((to.value[k] ?? value) - value) * t));
}

/** The track an animated or linked thing is on. */
export function animTrack(target: string): string {
  if (target.startsWith('o:')) return `lumaticAnim_${target.slice(2).replace(/[^A-Za-z0-9_]/g, '_')}`;
  if (target === 'fog') return 'lumaticFog';
  if (target === 'player') return 'lumaticPlayer';
  let hash = 0;
  for (let i = 0; i < target.length; i++) hash = (Math.imul(hash, 31) + target.charCodeAt(i)) >>> 0;
  return `lumatic${target.startsWith('m:') ? 'Mat' : 'Anim'}_g${hash.toString(36)}`;
}

/** The track the motion of a parent's children is on (see `linkEvents`). */
export const linkTrack = (target: string) => animTrack(target).replace(/^lumatic(Anim)?/, 'lumaticLink');

/** A part's points as the map has them: values, then the share of the event's length, then flags. */
function partPoints(anim: SceneAnim, part: AnimPart, keys: AnimKey[], spanFrom: number, spanLength: number): (number | string)[][] {
  const share = (beat: number) => (spanLength <= 0 ? 0 : round((beat - spanFrom) / spanLength));
  const spline = anim.spline?.[part] === true && part !== 'rotation';
  const points: (number | string)[][] = [];
  keys.forEach((key, at) => {
    const before = keys[at - 1];
    if (part === 'rotation' && before !== undefined && longTurn(before.value, key.value) && key.beat > before.beat) {
      // (a long turn: points on the way — a quarter round apart at most, more when it's eased, the
      // easing being in where they stand)
      const most = Math.max(...key.value.map((value, k) => Math.abs(value - before.value[k]!)));
      const eased = key.easing !== undefined && key.easing !== 'easeLinear';
      const pieces = Math.max(Math.ceil(most / 90), eased ? 12 : 1);
      const ease = easingFromName(key.easing);
      for (let n = 1; n <= pieces; n++) {
        const t = ease(n / pieces);
        points.push([...key.value.map((value, k) => round(before.value[k]! + (value - before.value[k]!) * t)), share(before.beat + ((key.beat - before.beat) * n) / pieces)]);
      }
      return;
    }
    const flags = [...(at > 0 && key.easing !== undefined && key.easing !== 'easeLinear' ? [key.easing] : []), ...(spline ? ['splineCatmullRom'] : [])];
    points.push([...key.value.map(round), share(key.beat), ...flags]);
  });
  return points;
}

/**
 * The events of an animation, on `track`. `world`: the thing is placed in the world (a shape, the
 * player) — its place and turn are written as such; otherwise as its own (local) ones.
 */
export function animEvents(anim: SceneAnim, world: boolean, track = animTrack(anim.target), skip: ReadonlySet<AnimPart> = new Set()): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const names: Partial<Record<AnimPart, string>> = { position: world ? 'position' : 'localPosition', rotation: world ? 'rotation' : 'localRotation', scale: 'scale', color: 'color' };
  for (const part of ALL_PARTS) {
    if (skip.has(part)) continue;
    const keys = sortedKeys(anim.keys[part]);
    const first = keys[0];
    const span = partSpan(anim, part);
    if (first === undefined || span === null) continue;
    const runs = animRuns(anim, part);
    const component = COMPONENT[part];
    if (component === undefined) {
      const points = partPoints(anim, part, keys, first.beat, span.length);
      out.push({ b: round(first.beat), t: 'AnimateTrack', d: { track, duration: round(span.length), ...(runs > 1 && span.length > 0 ? { repeat: runs - 1 } : {}), [names[part]!]: span.length <= 0 ? [points[0]!] : points } });
      continue;
    }
    // (AnimateComponent has no repeat: the runs written one after another)
    const total = span.to - span.from;
    const all = runs > 1 && span.length > 0 ? Array.from({ length: runs }, (_, run) => keys.map((key) => ({ ...key, beat: key.beat + span.length * run }))).flat() : keys;
    const points = partPoints(anim, part, all, first.beat, total);
    out.push({ b: round(first.beat), t: 'AnimateComponent', d: { track, duration: round(total), [component[0]]: { [component[1]]: total <= 0 ? [points[0]!] : points } } });
  }
  return out;
}

export interface Placing {
  position: readonly number[];
  rotation: readonly number[];
  scale: readonly number[];
}

/** A place, turn and size (Chroma's numbers) as a matrix of the 3D view's space. */
export function placingMatrix(placing: Placing): Matrix4 {
  return new Matrix4().compose(new Vector3(placing.position[0], placing.position[1], -(placing.position[2] ?? 0)), new Quaternion().fromArray(dataRotation(placing.rotation)), new Vector3().fromArray(placing.scale as number[]));
}

/**
 * How far a parent has gone from where it stands without animation, at a beat — the motion its
 * children are carried along by (the 3D view's space; null: it hasn't moved). `outer`: where the space
 * its own values are in stands (the world: none).
 */
export function linkDelta(anim: SceneAnim | undefined, base: Placing, beat: number, outer?: Matrix4): Matrix4 | null {
  if (anim === undefined) return null;
  const values = ANIM_PARTS.map((part) => animValue(anim, part, beat));
  if (values.every((value) => value === null)) return null;
  const now = placingMatrix({ position: values[0] ?? base.position, rotation: values[1] ?? base.rotation, scale: values[2] ?? base.scale });
  const delta = now.multiply(placingMatrix(base).invert());
  return outer === undefined ? delta : outer.clone().multiply(delta).multiply(outer.clone().invert());
}

/** Converts a group rig's `orbit` (with `aroundPivot !== false`) into pure rotation around the fixed pivot. */
export function normalizeRigMotions(motions: readonly SceneMotion[]): SceneMotion[] {
  return motions.map((m) => (m.kind === 'orbit' && m.aroundPivot !== false ? { ...m, kind: 'spin' as const } : m));
}

/**
 * Pivot-compensated delta matrix (Three.js view space) combining both keyframes (`anim`) and ready
 * `motions` around `base` (e.g. a SceneGroup's Pivot). Returns null when idle at `beat`.
 */
export function movedLinkDelta(
  anim: SceneAnim | undefined,
  motions: readonly SceneMotion[],
  base: Placing,
  beat: number,
  audio: AudioSampler | null = null,
  outer?: Matrix4,
): Matrix4 | null {
  const effective = normalizeRigMotions(motions);
  const values = ANIM_PARTS.map((part) => movedValue(anim, effective, base, part, beat, audio));
  if (values.every((value) => value === null)) return null;
  const now = placingMatrix({
    position: values[0] ?? base.position,
    rotation: values[1] ?? base.rotation,
    scale: values[2] ?? base.scale,
  });
  const delta = now.multiply(placingMatrix(base).invert());
  return outer === undefined ? delta : outer.clone().multiply(delta).multiply(outer.clone().invert());
}

/**
 * Compiles a SceneGroup rig's keyframes + motions onto its AssignTrackParent rig track using exact
 * pivot compensation: `M_rig(t) = T(P_now) * R(R_now) * S(S_now) * T(-P_base)`, so rotating or scaling
 * the parent track revolves all children around `base.position` (the group Pivot) instead of [0,0,0].
 */
export function rigMotionEvents(
  anim: SceneAnim | undefined,
  motions: readonly SceneMotion[],
  base: Placing,
  track: string,
  audio: AudioSampler | null = null,
): Record<string, unknown>[] {
  const periodic = motions.filter((m) => isPeriodic(m) && m.end > m.start);
  const spans = ANIM_PARTS.map((part) => partSpan(anim, part)).filter((span) => span !== null);
  if (spans.length === 0 && periodic.length === 0) return [];
  const from = Math.min(...spans.map((s) => s.from), ...periodic.map((m) => m.start));
  const to = Math.max(...spans.map((s) => s.to), ...periodic.map((m) => m.end));
  const out: Record<string, unknown>[] = [];
  if (from > 1e-6 && periodic.some((m) => m.kind === 'visibility')) {
    const initDelta = movedLinkDelta(anim, periodic, base, 0, audio);
    if (initDelta !== null) {
      const p0 = new Vector3(), q0 = new Quaternion(), s0 = new Vector3();
      initDelta.decompose(p0, q0, s0);
      out.push({
        b: 0,
        t: 'AnimateTrack',
        d: {
          track,
          duration: 0,
          position: [[round(p0.x), round(p0.y), round(-p0.z), 0]],
          rotation: [[...chromaRotation(q0.toArray()), 0]],
          scale: [[round(s0.x), round(s0.y), round(s0.z), 0]],
        },
      });
    }
  }
  const minPeriod = periodic.length > 0 ? Math.min(...periodic.map((m) => Math.max(0.0625, m.period || 1) / (m.kind === 'shake' || m.kind === 'audio' ? 2 : 16))) : 0.25;
  const step = Math.max(1 / 16, Math.min(0.25, minPeriod), (to - from) / 800);
  const beats = new Set<number>();
  for (let beat = from; beat < to; beat += step) beats.add(round(beat));
  for (const m of periodic) {
    beats.add(round(m.start));
    beats.add(round(Math.max(m.start, m.end - 1e-3)));
    beats.add(round(m.end));
  }
  for (const part of ANIM_PARTS) for (const key of anim?.keys[part] ?? []) if (key.beat >= from && key.beat <= to) beats.add(round(key.beat));
  beats.add(round(to));
  const sorted = [...beats].filter((b) => b >= from - 1e-6 && b <= to + 1e-6).sort((a, b) => a - b);
  const length = to - from;
  const position: number[][] = [];
  const rotation: number[][] = [];
  const scale: number[][] = [];
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  for (const beat of sorted) {
    const delta = movedLinkDelta(anim, periodic, base, beat, audio) ?? new Matrix4();
    delta.decompose(p, q, s);
    const share = length <= 0 ? 0 : round((beat - from) / length);
    position.push([round(p.x), round(p.y), round(-p.z), share]);
    rotation.push([...chromaRotation(q.toArray()), share]);
    scale.push([round(s.x), round(s.y), round(s.z), share]);
  }
  const one = length <= 0;
  out.push({
    b: round(from),
    t: 'AnimateTrack',
    d: {
      track,
      duration: round(length),
      position: one ? [position[0]!] : position,
      rotation: one ? [rotation[0]!] : rotation,
      scale: one ? [scale[0]!] : scale,
    },
  });
  return out;
}

/** Whether a motion on a non-rig group involves rotation/orbit/scale that depends on the group's Pivot anchor. */
export function usesGroupPivot(motion: SceneMotion): boolean {
  if (motion.aroundPivot === false) return false;
  if (motion.kind === 'orbit' || motion.kind === 'spin' || motion.kind === 'swing' || motion.kind === 'pulse') return true;
  if (motion.kind === 'transform') {
    const hasRot = motion.deltaRot !== undefined && motion.deltaRot.some((v) => Math.abs(v) > 1e-6);
    const hasScale = motion.deltaScale !== undefined && motion.deltaScale.some((v) => Math.abs(v - 1) > 1e-6);
    return hasRot || hasScale;
  }
  if (motion.kind === 'shake' && motion.part === 'rotation') return true;
  if (motion.kind === 'audio' && (motion.part === 'rotation' || motion.part === 'scale')) return true;
  return false;
}

/**
 * Evaluates a non-rig group motion around `pivotPos` on a single member's `memberBase`.
 * For `orbit`, revolves the member's position cleanly around `pivotPos` along `motion.axis`;
 * for `spin/swing/pulse/transform/etc.`, applies the exact pivot delta matrix `T(P+dP)*R*S*T(-P)` to `memberBase`.
 */
export function pivotMemberPlacing(
  memberBase: Placing,
  pivotPos: readonly [number, number, number],
  motions: readonly SceneMotion[],
  beat: number,
  audio: AudioSampler | null = null,
): { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] } | null {
  const active = motions.filter((m) => isPeriodic(m) && (m.kind === 'visibility' || (beat >= m.start - 1e-6 && beat <= m.end + 1e-6)));
  if (active.length === 0) return null;
  let mat = placingMatrix(memberBase);
  const pivotBase: Placing = { position: [...pivotPos], rotation: [0, 0, 0], scale: [1, 1, 1] };
  let changed = false;

  for (const motion of active) {
    if (motion.kind === 'orbit' && motion.aroundPivot !== false) {
      if (beat >= motion.end - 1e-6) continue;
      const t = beat - motion.start;
      const period = Math.max(1e-3, motion.period);
      const deg = ((360 * t) / period) * (motion.reverse === true ? -1 : 1);
      const axis = Math.min(2, Math.max(0, Math.round(motion.axis)));
      const rot: [number, number, number] = [0, 0, 0];
      rot[axis] = deg;
      // Revolve position around pivot while preserving the member's own upright orientation
      // (a member sitting right on the pivot stays at the pivot — never flung off by motion.size)
      const curPos = new Vector3().setFromMatrixPosition(mat);
      const delta = placingMatrix({ position: pivotPos, rotation: rot, scale: [1, 1, 1] }).multiply(placingMatrix(pivotBase).invert());
      const rotatedPos = curPos.clone().applyMatrix4(delta);
      const p = new Vector3(), q = new Quaternion(), s = new Vector3();
      mat.decompose(p, q, s);
      mat = new Matrix4().compose(rotatedPos, q, s);
      changed = true;
      continue;
    }
    if (usesGroupPivot(motion)) {
      const delta = movedLinkDelta(undefined, [motion], pivotBase, beat, audio);
      if (delta !== null) {
        mat = delta.multiply(mat);
        changed = true;
      }
    } else {
      // Non-pivot motion (bob, visibility, pure position delta/shake/audio) applied cleanly in member's own space
      const p = new Vector3(), q = new Quaternion(), s = new Vector3();
      mat.decompose(p, q, s);
      const cur: Placing = { position: [p.x, p.y, -p.z], rotation: chromaRotation(q.toArray()), scale: [s.x, s.y, s.z] };
      const np = movedValue(undefined, [motion], cur, 'position', beat, audio) ?? [...cur.position];
      const nr = movedValue(undefined, [motion], cur, 'rotation', beat, audio) ?? [...cur.rotation];
      const ns = movedValue(undefined, [motion], cur, 'scale', beat, audio) ?? [...cur.scale];
      mat = placingMatrix({ position: np, rotation: nr, scale: ns });
      changed = true;
    }
  }
  if (!changed) return null;
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  mat.decompose(p, q, s);
  return {
    position: [round(p.x), round(p.y), round(-p.z)],
    rotation: chromaRotation(q.toArray()) as [number, number, number],
    scale: [round(s.x), round(s.y), round(s.z)],
  };
}

/**
 * Compiles non-rig group motions that revolve/scale around `pivotPos` into per-member AnimateTrack
 * events (Chroma-only, works with stagger!).
 */
export function pivotMemberEvents(
  memberBase: Placing,
  pivotPos: readonly [number, number, number],
  motions: readonly SceneMotion[],
  world: boolean,
  track: string,
  audio: AudioSampler | null = null,
): Record<string, unknown>[] {
  const periodic = motions.filter((m) => isPeriodic(m) && m.end > m.start);
  if (periodic.length === 0) return [];
  const from = Math.min(...periodic.map((m) => m.start));
  const to = Math.max(...periodic.map((m) => m.end));
  const posKey = world ? 'position' : 'localPosition';
  const rotKey = world ? 'rotation' : 'localRotation';
  const out: Record<string, unknown>[] = [];
  if (from > 1e-6 && periodic.some((m) => m.kind === 'visibility')) {
    const init = pivotMemberPlacing(memberBase, pivotPos, periodic, 0, audio);
    if (init !== null) {
      out.push({ b: 0, t: 'AnimateTrack', d: { track, duration: 0, [posKey]: [[...init.position, 0]], [rotKey]: [[...init.rotation, 0]], scale: [[...init.scale, 0]] } });
    }
  }
  const minPeriod = Math.min(...periodic.map((m) => Math.max(0.0625, m.period || 1) / (m.kind === 'shake' || m.kind === 'audio' ? 2 : 16)));
  const step = Math.max(1 / 16, minPeriod, (to - from) / 600);
  const beats = new Set<number>();
  for (let beat = from; beat < to; beat += step) beats.add(round(beat));
  for (const m of periodic) {
    beats.add(round(m.start));
    beats.add(round(Math.max(m.start, m.end - 1e-3)));
    beats.add(round(m.end));
  }
  beats.add(round(to));
  const sorted = [...beats].filter((b) => b >= from - 1e-6 && b <= to + 1e-6).sort((a, b) => a - b);
  const length = to - from;
  const posPts: number[][] = [];
  const rotPts: number[][] = [];
  const sclPts: number[][] = [];
  for (const beat of sorted) {
    const val = pivotMemberPlacing(memberBase, pivotPos, periodic, beat, audio) ?? {
      position: [...memberBase.position].map(round) as [number, number, number],
      rotation: [...memberBase.rotation].map(round) as [number, number, number],
      scale: [...memberBase.scale].map(round) as [number, number, number],
    };
    const share = length <= 0 ? 0 : round((beat - from) / length);
    posPts.push([...val.position, share]);
    rotPts.push([...val.rotation, share]);
    sclPts.push([...val.scale, share]);
  }
  const sameAll = (pts: number[][], ref: readonly number[]) => pts.every((pt) => Math.abs(pt[0]! - ref[0]!) < 1e-4 && Math.abs(pt[1]! - ref[1]!) < 1e-4 && Math.abs(pt[2]! - ref[2]!) < 1e-4);
  const d: Record<string, unknown> = { track, duration: round(length) };
  if (!sameAll(posPts, memberBase.position)) d[posKey] = length <= 0 ? [posPts[0]!] : posPts;
  if (!sameAll(rotPts, memberBase.rotation)) d[rotKey] = length <= 0 ? [rotPts[0]!] : rotPts;
  if (!sameAll(sclPts, memberBase.scale)) d.scale = length <= 0 ? [sclPts[0]!] : sclPts;
  if (Object.keys(d).length > 2) out.push({ b: round(from), t: 'AnimateTrack', d });
  return out;
}

/**
 * A parent's motion written onto the track its children hang on (`linkTrack`): sampled — a quarter of a
 * beat apart, and on every key — as places, turns and sizes from where it stands. Its children (put on
 * that track with AssignTrackParent, keeping where they stand) go along with it.
 */
export function linkEvents(anim: SceneAnim | undefined, base: Placing, track: string, outer?: Matrix4): Record<string, unknown>[] {
  if (anim === undefined) return [];
  const spans = ANIM_PARTS.map((part) => partSpan(anim, part)).filter((span) => span !== null);
  if (spans.length === 0) return [];
  const from = Math.min(...spans.map((span) => span.from));
  const to = Math.max(...spans.map((span) => span.to));
  const beats = new Set<number>();
  const step = Math.max(0.25, (to - from) / 400);
  for (let beat = from; beat < to; beat += step) beats.add(round(beat));
  beats.add(round(to));
  for (const part of ANIM_PARTS) for (const key of anim.keys[part] ?? []) if (key.beat >= from && key.beat <= to) beats.add(round(key.beat));
  const sorted = [...beats].sort((a, b) => a - b);
  const length = to - from;
  const position: number[][] = [];
  const rotation: number[][] = [];
  const scale: number[][] = [];
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  for (const beat of sorted) {
    const delta = linkDelta(anim, base, beat, outer) ?? new Matrix4();
    delta.decompose(p, q, s);
    const share = length <= 0 ? 0 : round((beat - from) / length);
    position.push([round(p.x), round(p.y), round(-p.z), share]);
    rotation.push([...chromaRotation(q.toArray()), share]);
    scale.push([round(s.x), round(s.y), round(s.z), share]);
  }
  const one = length <= 0;
  return [{ b: round(from), t: 'AnimateTrack', d: { track, duration: round(length), position: one ? [position[0]!] : position, rotation: one ? [rotation[0]!] : rotation, scale: one ? [scale[0]!] : scale } }];
}

/** An animation moved over to one of an array's others: as far aside, as much more turned, as many
 *  times bigger as that one is from the object itself. */
export function offsetAnim(anim: SceneAnim, base: Placing, other: Placing, target: string): SceneAnim {
  const out: SceneAnim = { ...structuredClone(anim), target, keys: {} };
  for (const part of ALL_PARTS) {
    const keys = anim.keys[part];
    if (keys === undefined) continue;
    out.keys[part] = keys.map((key) => {
      const value = key.value.map((number, k) => {
        if (part === 'position' || part === 'rotation') return round(number + (other[part][k]! - base[part][k]!));
        if (part === 'scale') return Math.abs(base.scale[k]!) < 1e-9 ? number : round((number * other.scale[k]!) / base.scale[k]!);
        return number;
      });
      return { ...key, value };
    });
  }
  return out;
}

// ----- ready motions: blocks on an object's timeline ------------------------------------------------------

/**
 * A ready motion: a block of beats on an object's timeline, over its keys. Round and round (orbit), to and
 * fro (swing), turning (spin), up and down (bob), growing and shrinking (pulse) — added to what its keys
 * have it do; or following the player's head or a hand, or a part going with a game value (energy,
 * combo, score, how far the song is) — in place of its keys while the block lasts.
 */
export type MotionKind = 'transform' | 'visibility' | 'orbit' | 'swing' | 'spin' | 'bob' | 'pulse' | 'shake' | 'audio' | 'parent' | 'follow' | 'depends';
export const MOTION_KINDS: readonly MotionKind[] = ['transform', 'visibility', 'bob', 'orbit', 'swing', 'spin', 'pulse', 'shake', 'audio', 'parent', 'follow', 'depends'];

export interface SceneMotion {
  id: string;
  /** What it moves: "o:<uid>", game Chroma id, or "grp:<groupId>". */
  target: string;
  kind: MotionKind;
  start: number;
  end: number;
  /** The axis it goes round, along or about (x, y, z); 3 = all axes. */
  axis: number;
  /** Beats per cycle / shake step. */
  period: number;
  /** Amplitude / radius / angle / rise height / audio strength. */
  size: number;
  /** Reverse direction. */
  reverse?: boolean;
  /** `follow`: 'head'|'left'|'right'; `depends`: 'energy'|'combo'|'score'|'progress'. */
  source?: string;
  smooth?: number;
  offset?: number[];
  turn?: boolean;
  part?: 'position' | 'rotation' | 'scale';
  // --- Stage C extended clip fields ---
  /** `transform`: relative offset / rotation / scale multiplier. */
  deltaPos?: [number, number, number];
  deltaRot?: [number, number, number];
  deltaScale?: [number, number, number];
  easing?: string;
  pingPong?: boolean;
  repeat?: number;
  /** `visibility`: appear / disappear / showOnly + entrance style. */
  visMode?: VisibilityMode;
  visStyle?: VisibilityStyle;
  /** `shake`: amplitude decay 0..1 across duration. */
  decay?: number;
  /** Deterministic seed for `shake` and `order: 'random'`. */
  seed?: number;
  /** `audio` (Equalizer): legacy single band ('bass'|'mid'|'high') when `eqMode === 'band'`. */
  band?: AudioBand;
  /** `audio` (Equalizer): full analog of Lights' Sound effect ('eq' | 'meter' | 'level' | 'band'). */
  eqMode?: 'eq' | 'meter' | 'level' | 'band';
  /** `audio` (Equalizer): for Scale mode, anchor bottom/base by shifting position along scaled axis by +Δscale/2. */
  eqAnchorBase?: boolean;
  /** `audio` (Equalizer): sensitivity multiplier after 10/97 percentile auto-ranging (default 1). */
  eqGain?: number;
  /** `audio` (Equalizer): lowest frequency in Hz (default 40). */
  eqLowHz?: number;
  /** `audio` (Equalizer): highest frequency in Hz (default 12000). */
  eqHighHz?: number;
  /** `audio` (Equalizer): decay time in beats (default 0.5). */
  eqRelease?: number;
  /** `audio` (Equalizer): sampling step in beats (default 1/8). */
  eqStep?: number;
  /** `audio` (Equalizer): per-member wave delay in beats for `eqMode === 'level'`. */
  eqDelay?: number;
  /** Runtime-only slot assigned per group/array member by scheduleMotionForMember (not persisted). */
  eqIndex?: number;
  eqCount?: number;
  /** `parent`: temporary AssignTrackParent parent target ("o:<uid>", game id, "grp:<id>", "player"). */
  parentTarget?: string;
  // --- MoGraph group/array cascade fields ---
  order?: GroupOrder;
  /** Total stagger window in beats across group/array members (0 = simultaneous). */
  spread?: number;
  /** Linear amplitude falloff along member order (-1..1). */
  falloff?: number;
  /** Group motions: revolve/rotate/scale around the group's Pivot anchor instead of each object's own center (default true). */
  aroundPivot?: boolean;
  /** Timeline layer for organizing overlapping scene effects (default 0; all layers combine additively in 3D). */
  layer?: number;
}

/** What a new motion/clip of a kind starts as. */
export function defaultMotion(kind: MotionKind, target: string, start: number, id: string): SceneMotion {
  const base = { id, target, kind, start, end: start + 8 };
  if (kind === 'transform') return { ...base, end: start + 4, axis: 1, period: 4, size: 0, deltaPos: [0, 2, 0], easing: 'easeInOutQuad' };
  if (kind === 'visibility') return { ...base, end: start + 4, axis: 1, period: 1, size: 6, visMode: 'appear', visStyle: 'pop', easing: 'easeOutBack' };
  if (kind === 'shake') return { ...base, end: start + 2, axis: 3, period: 0.25, size: 0.25, decay: 0.6, part: 'position', seed: 1 };
  if (kind === 'audio') return { ...base, axis: 1, period: 0.25, size: 2.5, part: 'scale', eqMode: 'eq', eqAnchorBase: true, eqGain: 1, eqLowHz: 40, eqHighHz: 12000, eqRelease: 0.5, eqStep: 1 / 8, order: 'bottomToTop' };
  if (kind === 'parent') return { ...base, end: start + 8, axis: 1, period: 1, size: 0, parentTarget: 'player' };
  if (kind === 'orbit') return { ...base, axis: 1, period: 8, size: 2 };
  if (kind === 'swing') return { ...base, axis: 2, period: 4, size: 30 };
  if (kind === 'spin') return { ...base, axis: 1, period: 8, size: 0 };
  if (kind === 'bob') return { ...base, axis: 1, period: 4, size: 0.5 };
  if (kind === 'pulse') return { ...base, axis: 3, period: 2, size: 0.3 };
  if (kind === 'follow') return { ...base, axis: 1, period: 1, size: 0, source: 'head', smooth: 10, offset: [0, 0, 3], turn: false };
  return { ...base, axis: 3, period: 1, size: 1, source: 'energy', part: 'scale' };
}

/** Sampled/evaluated motions & clips (vs base-value overrides and AssignTrackParent blocks). */
export const isPeriodic = (motion: SceneMotion) => motion.kind !== 'follow' && motion.kind !== 'depends' && motion.kind !== 'parent';

/** The parts a motion changes. */
export function motionParts(motion: SceneMotion): AnimPart[] {
  if (motion.kind === 'parent') return [];
  if (motion.kind === 'transform') {
    const out: AnimPart[] = [];
    if (motion.deltaPos !== undefined && motion.deltaPos.some((v) => Math.abs(v) > 1e-6)) out.push('position');
    if (motion.deltaRot !== undefined && motion.deltaRot.some((v) => Math.abs(v) > 1e-6)) out.push('rotation');
    if (motion.deltaScale !== undefined && motion.deltaScale.some((v) => Math.abs(v - 1) > 1e-6)) out.push('scale');
    return out.length > 0 ? out : ['position'];
  }
  if (motion.kind === 'visibility') {
    return motion.visStyle === 'rise' || motion.visStyle === 'drop' ? ['scale', 'position'] : ['scale'];
  }
  if (motion.kind === 'shake') return [motion.part ?? 'position'];
  if (motion.kind === 'audio') {
    const p = motion.part ?? 'scale';
    if (p === 'scale' && motion.eqAnchorBase === true) return ['scale', 'position'];
    return [p];
  }
  if (motion.kind === 'orbit' || motion.kind === 'bob') return ['position'];
  if (motion.kind === 'swing' || motion.kind === 'spin') return ['rotation'];
  if (motion.kind === 'pulse') return ['scale'];
  if (motion.kind === 'follow') return motion.turn === true ? ['position', 'rotation'] : ['position'];
  return [motion.part ?? 'scale'];
}

/** How far a ready motion has taken a part at a beat (null: it isn't on then, or isn't one added). */
function motionStep(motion: SceneMotion, part: AnimPart, beat: number, value: number[]): number[] {
  const t = beat - motion.start;
  const period = Math.max(1e-3, motion.period);
  const turn = (2 * Math.PI * t) / period;
  const way = motion.reverse === true ? -1 : 1;
  const axis = Math.min(2, Math.max(0, Math.round(motion.axis)));
  const out = [...value];
  if (motion.kind === 'orbit' && part === 'position') {
    // (round a centre `size` away: it starts where it stands)
    const [u, v] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    out[u!] = out[u!]! + motion.size * (Math.cos(turn * way) - 1);
    out[v!] = out[v!]! + motion.size * Math.sin(turn * way);
  } else if (motion.kind === 'bob' && part === 'position') out[axis] = out[axis]! + motion.size * Math.sin(turn) * way;
  else if (motion.kind === 'swing' && part === 'rotation') out[axis] = out[axis]! + motion.size * Math.sin(turn) * way;
  else if (motion.kind === 'spin' && part === 'rotation') out[axis] = out[axis]! + ((360 * t) / period) * way;
  else if (motion.kind === 'pulse' && part === 'scale') {
    const grow = 1 + motion.size * (0.5 - 0.5 * Math.cos(turn));
    for (let k = 0; k < 3; k++) if (motion.axis >= 3 || k === axis) out[k] = out[k]! * grow;
  }
  return out.map(round);
}

/** A part's value at a beat with its keys and the ready motions on then (null: neither — the thing's
 *  own value). `base`: its own values. */
export function movedValue(anim: SceneAnim | undefined, motions: readonly SceneMotion[], base: Placing, part: AnimPart, beat: number, audio: AudioSampler | null = null): number[] | null {
  const keyed = animValue(anim, part, beat);
  if (part !== 'position' && part !== 'rotation' && part !== 'scale') return keyed;
  const on = motions.filter((motion) => {
    if (!isPeriodic(motion) || !motionParts(motion).includes(part)) return false;
    if (motion.kind === 'visibility') return true;
    return beat >= motion.start - 1e-6 && beat <= motion.end + 1e-6;
  });
  if (on.length === 0) return keyed;
  let value = keyed ?? [...base[part]];
  for (const motion of on) {
    if (motion.kind === 'transform' || motion.kind === 'visibility' || motion.kind === 'shake' || motion.kind === 'audio') {
      const next = evalExtendedMotion(motion, part, beat, value, base, audio);
      if (next !== null) value = next;
    } else if (beat < motion.end - 1e-6) {
      value = motionStep(motion, part, beat, value);
    }
  }
  return value;
}

/**
 * The parts with ready motions written as one event each: uses native Heck `repeat` for clean single
 * periodic cycles, otherwise samples keys + motions together. Returns events and handled parts.
 */
export function motionEvents(anim: SceneAnim | undefined, motions: readonly SceneMotion[], base: Placing, world: boolean, track: string, audio: AudioSampler | null = null): { events: Record<string, unknown>[]; parts: Set<AnimPart> } {
  const events: Record<string, unknown>[] = [];
  const parts = new Set<AnimPart>();
  const periodic = motions.filter(isPeriodic);
  for (const part of ANIM_PARTS) {
    const own = periodic.filter((motion) => motionParts(motion).includes(part) && motion.end > motion.start);
    if (own.length === 0) continue;
    parts.add(part);
    // Stage D: Native Heck repeat for a clean single periodic motion without conflicting manual keys
    if (own.length === 1) {
      const native = tryNativeRepeatEvent(anim, own[0]!, part, base, world, track, (beat) => motionStep(own[0]!, part, beat, [...base[part as 'position']]));
      if (native !== null) {
        events.push(native);
        continue;
      }
    }
    const span = partSpan(anim, part);
    const name = part === 'scale' ? 'scale' : world ? part : part === 'position' ? 'localPosition' : 'localRotation';
    const from = Math.min(...own.map((motion) => motion.start), span?.from ?? Infinity);
    const to = Math.max(...own.map((motion) => motion.end), span?.to ?? -Infinity);
    // For visibility clips starting after beat 0, emit a clean b:0 initial state event (merged across all group members!)
    // so the actual [from, to] animation keeps identical normalized duration and deduplicates into 1 pointDefinition.
    if (from > 1e-6 && own.some((m) => m.kind === 'visibility')) {
      const initVal = movedValue(anim, motions, base, part, 0, audio);
      if (initVal !== null) {
        events.push({ b: 0, t: 'AnimateTrack', d: { track, duration: 0, [name]: [[...initVal.map(round), 0]] } });
      }
    }
    const step = Math.max(1 / 16, Math.min(...own.map((motion) => Math.max(0.0625, motion.period || 1) / (motion.kind === 'shake' || motion.kind === 'audio' ? 2 : 16))), (to - from) / 1500);
    const beats = new Set<number>();
    for (let beat = from; beat < to; beat += step) beats.add(round(beat));
    for (const motion of own) {
      beats.add(round(motion.start));
      beats.add(round(Math.max(motion.start, motion.end - 1e-3)));
      beats.add(round(motion.end));
    }
    for (const key of anim?.keys[part] ?? []) if (key.beat >= from && key.beat <= to) beats.add(round(key.beat));
    beats.add(round(to));
    const length = to - from;
    const points = [...beats]
      .filter((beat) => beat >= from - 1e-6 && beat <= to + 1e-6)
      .sort((a, b) => a - b)
      .map((beat) => [...(movedValue(anim, motions, base, part, beat, audio) ?? [...base[part as 'position']]).map(round), length <= 0 ? 0 : round((beat - from) / length)]);
    events.push({ b: round(from), t: 'AnimateTrack', d: { track, duration: round(length), [name]: points } });
  }
  return { events, parts };
}

const FOLLOWED: Record<string, string> = { head: 'Head', left: 'LeftHand', right: 'RightHand' };
const DEPENDS: Record<string, (string | (string | number)[])[]> = {
  energy: ['baseEnergy.xxx'],
  score: ['baseRelativeScore.xxx'],
  combo: ['baseCombo.xxx', [0.01, 0.01, 0.01, 'opMul']],
  progress: ['baseSongTime.xxx', ['baseSongLength.xxx', 'opDiv']],
};

/** The events of the motions that follow the player or a game value: one each, for its block. */
export function baseMotionEvents(motions: readonly SceneMotion[], base: Placing, world: boolean, track: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const motion of motions) {
    if (isPeriodic(motion) || motion.kind === 'parent' || motion.end <= motion.start) continue;
    const d: Record<string, unknown> = { track, duration: round(motion.end - motion.start) };
    if (motion.kind === 'follow') {
      const who = FOLLOWED[motion.source ?? 'head'] ?? 'Head';
      const smooth = (motion.smooth ?? 0) > 0 ? `.s${String(Math.round((motion.smooth ?? 0) * 100) / 100).replace('.', '_')}` : '';
      const offset = (motion.offset ?? [0, 0, 0]).map(round);
      d.position = [`base${who}Position${smooth}`, ...(offset.some((value) => value !== 0) ? [[...offset, 'opAdd']] : [])];
      if (motion.turn === true) d.rotation = [`base${who}Rotation${smooth}`];
    } else {
      const part = motion.part ?? 'scale';
      const own = base[part].map(round);
      const all = motion.axis >= 3;
      const axis = Math.min(2, Math.max(0, Math.round(motion.axis)));
      // (scale: as many times bigger as the value says; place and turn: so far on, so much more)
      const by = own.map((value, k) => (all || k === axis ? round(part === 'scale' ? value * motion.size : motion.size) : 0));
      const name = part === 'scale' ? 'scale' : world ? part : part === 'position' ? 'localPosition' : 'localRotation';
      d[name] = [...(DEPENDS[motion.source ?? 'energy'] ?? DEPENDS.energy!), [...by, 'opMul'], [...own, 'opAdd']];
    }
    out.push({ b: round(motion.start), t: 'AnimateTrack', d });
  }
  return out;
}
