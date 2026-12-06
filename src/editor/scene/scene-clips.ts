// SPDX-License-Identifier: GPL-2.0-only
import { easingFromName } from '../../engine/core/easing';
import type { SongSpectrum } from '../../engine/core/lighting/spectrogram';
import type { AnimPart, Placing, SceneAnim, SceneMotion } from './env-anim';
import type { EnvironmentFragment } from './environment-mods';
import { soundLevels, type SoundMode, type SoundSource } from '../audio/sound-effect';

/**
 * Group stagger ordering, extended procedural clips (transform/pose, visibility/scene-act, shake,
 * audio-reactive, temporary AssignTrackParent), and Heck export optimizer (pointDefinitions
 * deduplication + multi-track event merging).
 */

export const GROUP_ORDERS = [
  'tree',
  'leftToRight',
  'rightToLeft',
  'nearToFar',
  'farToNear',
  'bottomToTop',
  'topToBottom',
  'centerOut',
  'outsideIn',
  'random',
] as const;
export type GroupOrder = (typeof GROUP_ORDERS)[number];

export const GROUP_ORDER_NAMES: Record<GroupOrder, string> = {
  tree: 'Group order',
  leftToRight: 'Left to right',
  rightToLeft: 'Right to left',
  nearToFar: 'Near to far',
  farToNear: 'Far to near',
  bottomToTop: 'Bottom to top',
  topToBottom: 'Top to bottom',
  centerOut: 'Center to edges',
  outsideIn: 'Edges to center',
  random: 'Random',
};

export type AudioBand = 'bass' | 'mid' | 'high';
export type VisibilityMode = 'appear' | 'disappear' | 'showOnly';
export type VisibilityStyle = 'instant' | 'pop' | 'rise' | 'drop';

export interface AudioSampler {
  /** Returns normalized band amplitude (0..1+) at a given beat. */
  sample(beat: number, band: AudioBand): number;
  /** Equalizer sampler (full analog of Lights' sound-effect.ts on 96-mel Spectrogram): returns 0..1+ level for member `index` of `count` at `beat`. */
  sampleEqualizer?(motion: SceneMotion, index: number, count: number, beat: number): number;
}

/** Wraps Lumatic's 96-mel Spectrogram (for Lights-parity Equalizer) + SongSpectrum fallback into a fast cached AudioSampler. */
export function createAudioSampler(
  spectrum: SongSpectrum | null,
  beatToSeconds: (beat: number) => number,
  spectrogram: SoundSource | null = null,
  secondsPerBeat = 0.5,
): AudioSampler | null {
  if (spectrum === null && spectrogram === null) return null;
  const bandAvg = (data: Float32Array, lo: number, hi: number): number => {
    let sum = 0;
    let count = 0;
    for (let i = lo; i <= hi && i < data.length; i++) {
      sum += data[i]!;
      count++;
    }
    return count === 0 ? 0 : Math.min(2, (sum / count) * 2.2);
  };
  const cache = new Map<number, readonly [number, number, number]>();
  const eqCache = new Map<string, { start: number; step: number; levels: number[][] }>();
  return {
    sample(beat: number, band: AudioBand): number {
      if (spectrum === null) {
        // Fallback through spectrogram when SongSpectrum is unavailable
        if (spectrogram !== null) {
          const lo = band === 'bass' ? 40 : band === 'mid' ? 250 : 2500;
          const hi = band === 'bass' ? 250 : band === 'mid' ? 2500 : 12000;
          const fakeMotion = { id: `b:${band}`, target: '', kind: 'audio', start: Math.max(0, Math.floor(beat / 8) * 8), end: Math.floor(beat / 8) * 8 + 8, axis: 1, period: 0.25, size: 1, eqMode: 'eq', eqLowHz: lo, eqHighHz: hi, eqStep: 1 / 8, eqRelease: 0.25 } as SceneMotion;
          return this.sampleEqualizer!(fakeMotion, 0, 1, beat);
        }
        return 0;
      }
      const sec = beatToSeconds(beat);
      const bucket = Math.round(sec * 60);
      let entry = cache.get(bucket);
      if (entry === undefined) {
        if (cache.size >= 8192) cache.clear();
        const data = spectrum.at(bucket / 60);
        entry = [bandAvg(data, 0, 7), bandAvg(data, 8, 27), bandAvg(data, 28, 63)];
        cache.set(bucket, entry);
      }
      return band === 'bass' ? entry[0] : band === 'mid' ? entry[1] : entry[2];
    },
    sampleEqualizer(motion: SceneMotion, index: number, count: number, beat: number): number {
      const safeCount = Math.max(1, count);
      const safeIdx = Math.max(0, Math.min(safeCount - 1, index));
      const mode: SoundMode = motion.eqMode === 'meter' || motion.eqMode === 'level' ? motion.eqMode : 'eq';
      const step = Math.max(1 / 64, motion.eqStep ?? 1 / 8);
      const lowHz = Math.max(20, motion.eqLowHz ?? 40);
      const highHz = Math.min(16000, Math.max(lowHz + 20, motion.eqHighHz ?? 12000));
      const gain = Math.max(0.05, motion.eqGain ?? 1);
      const release = Math.max(0, motion.eqRelease ?? 0.5);
      const delay = Math.max(0, motion.eqDelay ?? 0);
      if (spectrogram !== null) {
        const sig = `${motion.start.toFixed(4)}|${motion.end.toFixed(4)}|${String(safeCount)}|${mode}|${gain.toFixed(3)}|${String(lowHz)}|${String(highHz)}|${step.toFixed(5)}|${release.toFixed(3)}|${delay.toFixed(4)}`;
        let entry = eqCache.get(sig);
        if (entry === undefined) {
          if (eqCache.size >= 128) eqCache.clear();
          const times: number[] = [];
          for (let b = motion.start; b <= motion.end + 1e-6; b += step) times.push(b);
          if (times.length === 0) times.push(motion.start);
          const res = soundLevels(
            spectrogram,
            { mode, gain, lowHz, highHz, step, release, delay, peakFall: 0 },
            safeCount,
            times,
            beatToSeconds,
            secondsPerBeat,
          );
          entry = { start: motion.start, step, levels: res.levels };
          eqCache.set(sig, entry);
        }
        const series = entry.levels[safeIdx];
        if (series === undefined || series.length === 0) return 0;
        const f = (beat - entry.start) / entry.step;
        if (f <= 0) return series[0]!;
        const i0 = Math.floor(f);
        if (i0 >= series.length - 1) return series[series.length - 1]!;
        const frac = f - i0;
        return series[i0]! + (series[i0 + 1]! - series[i0]!) * frac;
      }
      // Fallback via 64-bin SongSpectrum if mel spectrogram isn't ready yet
      if (spectrum !== null) {
        const sec = beatToSeconds(mode === 'level' ? beat - delay * safeIdx : beat);
        const data = spectrum.at(Math.max(0, sec));
        if (mode === 'eq' && safeCount > 1) {
          const bins = data.length;
          const lo = Math.floor((safeIdx / safeCount) * bins);
          const hi = Math.max(lo, Math.floor(((safeIdx + 1) / safeCount) * bins) - 1);
          return Math.min(1, bandAvg(data, lo, hi) * 0.5 * gain);
        }
        const level = Math.min(1, bandAvg(data, 0, Math.min(24, data.length - 1)) * 0.5 * gain);
        if (mode === 'meter') return Math.max(0, Math.min(1, level * safeCount - safeIdx));
        return level;
      }
      return 0;
    },
  };
}

/** Deterministic Mulberry32 PRNG for random order & procedural shake. */
export function seededRandom(seed: number): () => number {
  let state = (Math.floor(seed) || 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic hash noise in [-1, 1] for shake keyframes. */
export function shakeNoise(seed: number, step: number, axis: number): number {
  let h = Math.imul((Math.floor(seed) || 1) ^ Math.imul(step + 1, 374761393) ^ Math.imul(axis + 1, 668265263), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) / 2147483647.5) - 1;
}

const round = (value: number) => {
  const r = Math.round(value * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
};

export interface OrderedMember {
  target: string;
  position: readonly [number, number, number];
}

/** Sorts group/array members according to MoGraph/Lights spatial order. */
export function orderMembers<T extends OrderedMember>(items: readonly T[], order: GroupOrder = 'tree', seed = 1): T[] {
  if (order === 'tree' || items.length <= 1) return [...items];
  const indexed = items.map((item, idx) => ({ item, idx }));
  if (order === 'random') {
    const rand = seededRandom(seed);
    for (let i = indexed.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [indexed[i], indexed[j]] = [indexed[j]!, indexed[i]!];
    }
    return indexed.map((entry) => entry.item);
  }
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const item of items) {
    cx += item.position[0];
    cy += item.position[1];
    cz += item.position[2];
  }
  cx /= items.length;
  cy /= items.length;
  cz /= items.length;
  const score = (p: readonly [number, number, number]): number => {
    if (order === 'leftToRight') return p[0];
    if (order === 'rightToLeft') return -p[0];
    if (order === 'nearToFar') return p[2];
    if (order === 'farToNear') return -p[2];
    if (order === 'bottomToTop') return p[1];
    if (order === 'topToBottom') return -p[1];
    const dist = Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz);
    return order === 'centerOut' ? dist : -dist;
  };
  indexed.sort((a, b) => score(a.item.position) - score(b.item.position) || a.idx - b.idx);
  return indexed.map((entry) => entry.item);
}

export interface MemberWindow {
  start: number;
  end: number;
  /** Amplitude scale factor from falloff (1.0 when falloff === 0). */
  weight: number;
}

/**
 * Computes staggered [start, end] beat window and amplitude weight for member `index` of `count`.
 * `spread` distributes element start times across [start, start + spread] while finishing cleanly
 * inside [start, end] so the visual timeline block always bounds the whole cascade.
 */
export function memberWindow(index: number, count: number, start: number, end: number, spread = 0, falloff = 0): MemberWindow {
  const total = Math.max(0.0625, end - start);
  const ratio = count <= 1 ? 0 : index / (count - 1);
  const clampedSpread = Math.max(0, Math.min(total * 0.9, spread));
  const mStart = round(start + clampedSpread * ratio);
  const dur = Math.max(0.0625, round(total - clampedSpread));
  const mEnd = round(mStart + dur);
  const f = Math.max(-1, Math.min(1, falloff));
  const weight = f >= 0 ? 1 + f * ratio : 1 + f * ratio; // f=-0.5 -> 1..0.5; f=+0.5 -> 1..1.5
  return { start: mStart, end: mEnd, weight: Math.max(0.05, round(weight)) };
}

/** Creates a member-specific copy of a group motion shifted, weighted, and frequency-slotted by its cascade index. */
export function scheduleMotionForMember(motion: SceneMotion, window: MemberWindow, index = 0, count = 1): SceneMotion {
  const out: SceneMotion = { ...motion, start: window.start, end: window.end, eqIndex: index, eqCount: count };
  if (Math.abs(window.weight - 1) > 1e-4) {
    out.size = round(motion.size * window.weight);
    if (motion.deltaPos !== undefined) out.deltaPos = motion.deltaPos.map((v) => round(v * window.weight)) as [number, number, number];
    if (motion.deltaRot !== undefined) out.deltaRot = motion.deltaRot.map((v) => round(v * window.weight)) as [number, number, number];
  }
  return out;
}

/** Evaluates extended clip kinds ('transform', 'visibility', 'shake', 'audio') on a single part at `beat`. */
export function evalExtendedMotion(
  motion: SceneMotion,
  part: AnimPart,
  beat: number,
  current: number[],
  base: Placing,
  audio: AudioSampler | null = null,
): number[] | null {
  if (motion.end <= motion.start) return null;
  const dur = motion.end - motion.start;

  if (motion.kind === 'visibility') {
    const mode: VisibilityMode = motion.visMode ?? 'appear';
    const style: VisibilityStyle = motion.visStyle ?? 'pop';
    const ease = easingFromName(motion.easing ?? 'easeOutBack');
    const inRange = beat >= motion.start - 1e-6 && beat <= motion.end + 1e-6;
    // Visibility state factor: 0 = hidden, 1 = visible
    let vis: number;
    if (mode === 'appear') {
      if (beat < motion.start) vis = 0;
      else if (beat >= motion.end) vis = 1;
      else vis = style === 'instant' ? 1 : ease((beat - motion.start) / dur);
    } else if (mode === 'disappear') {
      if (beat < motion.start) vis = 1;
      else if (beat >= motion.end) vis = 0;
      else vis = style === 'instant' ? 0 : 1 - ease((beat - motion.start) / dur);
    } else {
      // showOnly: visible during [start, end], hidden outside
      const edge = Math.min(0.5, dur * 0.2);
      if (!inRange) vis = 0;
      else if (style === 'instant' || edge <= 1e-4) vis = 1;
      else if (beat < motion.start + edge) vis = ease((beat - motion.start) / edge);
      else if (beat > motion.end - edge) vis = 1 - ease((beat - (motion.end - edge)) / edge);
      else vis = 1;
    }
    if (part === 'scale') {
      const s = style === 'instant' ? (vis > 0.5 ? 1 : 0) : Math.max(0, vis);
      return current.map((v) => round(v * s));
    }
    if (part === 'position' && (style === 'rise' || style === 'drop')) {
      const shift = (style === 'rise' ? -1 : 1) * (1 - vis) * (motion.size || 6);
      return [round(current[0]!), round(current[1]! + shift), round(current[2]!)];
    }
    return null;
  }

  if (beat < motion.start - 1e-6 || beat > motion.end + 1e-6) return null;

  if (motion.kind === 'transform') {
    const rawT = Math.min(1, Math.max(0, (beat - motion.start) / dur));
    const runs = Math.max(1, Math.round(motion.repeat ?? 1));
    const cycleT = (rawT * runs) % 1 === 0 && rawT > 0 ? 1 : (rawT * runs) % 1;
    const ping = motion.pingPong === true;
    const u = ping ? (cycleT <= 0.5 ? cycleT * 2 : (1 - cycleT) * 2) : cycleT;
    const t = easingFromName(motion.easing ?? 'easeInOutQuad')(u);
    if (part === 'position' && motion.deltaPos !== undefined) {
      return current.map((v, k) => round(v + motion.deltaPos![k]! * t));
    }
    if (part === 'rotation' && motion.deltaRot !== undefined) {
      return current.map((v, k) => round(v + motion.deltaRot![k]! * t));
    }
    if (part === 'scale' && motion.deltaScale !== undefined) {
      return current.map((v, k) => round(v * (1 + (motion.deltaScale![k]! - 1) * t)));
    }
    return null;
  }

  if (motion.kind === 'shake') {
    const targetPart = motion.part ?? 'position';
    if (part !== targetPart) return null;
    const progress = (beat - motion.start) / dur;
    const decay = Math.max(0, Math.min(1, motion.decay ?? 0.5));
    const env = 1 - decay * progress;
    const stepLen = Math.max(0.0625, motion.period || 0.25);
    const pos = (beat - motion.start) / stepLen;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const smooth = frac * frac * (3 - 2 * frac);
    const seed = motion.seed ?? 1;
    const allAxes = motion.axis >= 3;
    const axis = Math.min(2, Math.max(0, Math.round(motion.axis)));
    const amp = motion.size * env;
    return current.map((v, k) => {
      if (!allAxes && k !== axis) return round(v);
      const n0 = shakeNoise(seed, i0, k);
      const n1 = shakeNoise(seed, i0 + 1, k);
      return round(v + (n0 + (n1 - n0) * smooth) * amp);
    });
  }

  if (motion.kind === 'audio') {
    const targetPart = motion.part ?? 'scale';
    const anchorPos = targetPart === 'scale' && motion.eqAnchorBase === true && part === 'position';
    if (part !== targetPart && !anchorPos) return null;
    const eqMode = motion.eqMode ?? (motion.band !== undefined && motion.eqLowHz === undefined ? 'band' : 'eq');
    const idx = motion.eqIndex ?? 0;
    const count = Math.max(1, motion.eqCount ?? 1);
    let level: number;
    if (audio === null) {
      // Pleasant travelling equalizer wave fallback when song audio isn't loaded
      const phase = count <= 1 ? 0 : (idx / (count - 1)) * Math.PI * 1.6;
      level = 0.15 + 0.85 * Math.pow(0.5 + 0.5 * Math.sin(beat * Math.PI * 2 - phase), 2);
    } else if (eqMode === 'band' || audio.sampleEqualizer === undefined) {
      level = audio.sample(beat, (motion.band as AudioBand | undefined) ?? 'bass');
    } else {
      level = audio.sampleEqualizer(motion, idx, count, beat);
    }
    const allAxes = motion.axis >= 3;
    const axis = Math.min(2, Math.max(0, Math.round(motion.axis)));
    const out = [...current];
    for (let k = 0; k < 3; k++) {
      if (!allAxes && k !== axis) continue;
      if (anchorPos) {
        // Grow upward/outward from base instead of expanding symmetrically through the floor
        const deltaScale = base.scale[k]! * level * motion.size;
        out[k] = round(current[k]! + deltaScale * 0.5);
      } else if (part === 'scale') {
        out[k] = round(Math.max(0.001, base.scale[k]! * (1 + level * motion.size)));
      } else {
        out[k] = round(current[k]! + level * motion.size);
      }
    }
    return out;
  }

  return null;
}

/** Emits temporary AssignTrackParent events for 'parent' clips (SFM Dag Locking). */
export function tempParentEvents(
  motions: readonly SceneMotion[],
  childTracks: readonly string[],
  resolveParentTrack: (parentTarget: string) => string | null,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (childTracks.length === 0) return out;
  for (const motion of motions) {
    if (motion.kind !== 'parent' || motion.end <= motion.start || !motion.parentTarget) continue;
    const parentTrack = resolveParentTrack(motion.parentTarget);
    if (parentTrack === null) continue;
    out.push({
      b: round(motion.start),
      t: 'AssignTrackParent',
      d: { childrenTracks: [...childTracks], parentTrack, worldPositionStays: true },
    });
    // Detach back to a stationary world anchor track at motion.end
    out.push({
      b: round(motion.end),
      t: 'AssignTrackParent',
      d: { childrenTracks: [...childTracks], parentTrack: 'lumaticWorld', worldPositionStays: true },
    });
  }
  return out;
}

// ----- Stage D: Heck Export Optimizer (pointDefinitions dedup + multi-track merge) ----------------------

const ANIM_ARRAY_PROPS = ['position', 'localPosition', 'rotation', 'localRotation', 'scale', 'color'] as const;

/**
 * Optimizes a compiled EnvironmentFragment for Beat Saber / Heck v3:
 * 1. Merges identical simultaneous AnimateTrack events into multi-track events (`track: [t1, t2, ...]`).
 * 2. Deduplicates repeated point arrays (>= 3 points, used >= 2 times) into `fragment.pointDefinitions`
 *    under `lumatic_pd_<n>` keys so 200-object stagger cascades stay tiny and fast on Quest.
 */
export function optimizeHeckFragment(fragment: EnvironmentFragment): void {
  // Pass 1: Merge simultaneous AnimateTrack events with identical payload into track: string[]
  const merged: Record<string, unknown>[] = [];
  const buckets = new Map<string, { event: Record<string, unknown>; tracks: string[] }>();

  for (const event of fragment.customEvents) {
    if (event.t !== 'AnimateTrack' || typeof event.d !== 'object' || event.d === null) {
      merged.push(event);
      continue;
    }
    const d = event.d as Record<string, unknown>;
    const track = d.track;
    if (typeof track !== 'string' && !(Array.isArray(track) && track.every((x) => typeof x === 'string'))) {
      merged.push(event);
      continue;
    }
    const { track: _t, ...rest } = d;
    const sig = `${String(event.b ?? 0)}|${JSON.stringify(rest)}`;
    const list = typeof track === 'string' ? [track] : (track as string[]);
    const existing = buckets.get(sig);
    if (existing !== undefined) {
      for (const trk of list) if (!existing.tracks.includes(trk)) existing.tracks.push(trk);
      existing.event.d = { ...rest, track: existing.tracks.length === 1 ? existing.tracks[0]! : existing.tracks };
    } else {
      const tracks = [...list];
      const copy = { ...event, d: { ...rest, track: tracks.length === 1 ? tracks[0]! : tracks } };
      buckets.set(sig, { event: copy, tracks });
      merged.push(copy);
    }
  }
  fragment.customEvents = merged;

  // Pass 2: Hoist repeated point arrays (>= 3 keyframes, used >= 2 times) into pointDefinitions
  const counts = new Map<string, { value: unknown[]; count: number }>();
  const isPointArray = (val: unknown): val is unknown[] =>
    Array.isArray(val) && val.length >= 3 && val.every((item) => Array.isArray(item));

  for (const event of fragment.customEvents) {
    if (event.t !== 'AnimateTrack' || typeof event.d !== 'object' || event.d === null) continue;
    const d = event.d as Record<string, unknown>;
    for (const prop of ANIM_ARRAY_PROPS) {
      const val = d[prop];
      if (!isPointArray(val)) continue;
      const key = JSON.stringify(val);
      const entry = counts.get(key);
      if (entry !== undefined) entry.count++;
      else counts.set(key, { value: val, count: 1 });
    }
  }

  const names = new Map<string, string>();
  let pdIndex = 1;
  for (const [key, entry] of counts) {
    if (entry.count < 2) continue;
    let name = `lumatic_pd_${String(pdIndex++)}`;
    while (fragment.pointDefinitions[name] !== undefined) name = `lumatic_pd_${String(pdIndex++)}`;
    fragment.pointDefinitions[name] = entry.value;
    names.set(key, name);
  }

  if (names.size > 0) {
    for (const event of fragment.customEvents) {
      if (event.t !== 'AnimateTrack' || typeof event.d !== 'object' || event.d === null) continue;
      const d = event.d as Record<string, unknown>;
      for (const prop of ANIM_ARRAY_PROPS) {
        const val = d[prop];
        if (!isPointArray(val)) continue;
        const name = names.get(JSON.stringify(val));
        if (name !== undefined) d[prop] = name;
      }
    }
  }
}

/** Counts how many custom events a pure single periodic motion needs using Heck native `repeat`. */
export function tryNativeRepeatEvent(
  anim: SceneAnim | undefined,
  motion: SceneMotion,
  part: AnimPart,
  base: Placing,
  world: boolean,
  track: string,
  sampleAt: (beat: number) => number[],
): Record<string, unknown> | null {
  if (motion.kind !== 'orbit' && motion.kind !== 'swing' && motion.kind !== 'bob' && motion.kind !== 'pulse' && motion.kind !== 'spin') return null;
  if (motion.period <= 0 || motion.end <= motion.start) return null;
  // Must not overlap manual keys on this part
  const hasManual = (anim?.keys[part]?.length ?? 0) > 0;
  if (hasManual) return null;
  const total = motion.end - motion.start;
  const cycles = total / motion.period;
  // Only use native repeat when there are >= 2 clean integer cycles (within 1e-3)
  const whole = Math.round(cycles);
  if (whole < 2 || Math.abs(cycles - whole) > 1e-3) return null;
  const steps = 16;
  const points: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const beat = motion.start + (motion.period * i) / steps;
    points.push([...sampleAt(beat).map(round), round(i / steps)]);
  }
  const name = part === 'scale' ? 'scale' : world ? part : part === 'position' ? 'localPosition' : 'localRotation';
  return {
    b: round(motion.start),
    t: 'AnimateTrack',
    d: {
      track,
      duration: round(motion.period),
      repeat: whole - 1,
      [name]: points,
    },
  };
}
