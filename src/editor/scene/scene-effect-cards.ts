// SPDX-License-Identifier: GPL-2.0-only
import type { MotionKind, SceneMotion } from './env-anim';
import type { SceneEffectPreset } from './scene-presets';

export interface SceneEffectCard {
  id: string;
  name: string;
  hint: string;
  category: 'sound' | 'motion' | 'events';
  kind: MotionKind;
  length: number;
  patch?: Partial<SceneMotion>;
}

/** Curated built-in Scene animation effects shown with live animated preview cards in Tab 2 ("Effects"). */
export const SCENE_EFFECT_CARDS: readonly SceneEffectCard[] = [
  // Sound / Equalizer (analog of Lights' Sound cards)
  {
    id: 'eq-bars',
    name: 'Equalizer',
    hint: 'Low frequencies on lower/near objects, high on upper/far',
    category: 'sound',
    kind: 'audio',
    length: 8,
    patch: { eqMode: 'eq', part: 'scale', axis: 1, size: 2.6, eqAnchorBase: true, eqGain: 1, eqLowHz: 40, eqHighHz: 12000, eqRelease: 0.5, eqStep: 1 / 8, order: 'bottomToTop' },
  },
  {
    id: 'eq-meter',
    name: 'Level meter',
    hint: 'VU bar stack rising and falling with song loudness',
    category: 'sound',
    kind: 'audio',
    length: 8,
    patch: { eqMode: 'meter', part: 'scale', axis: 1, size: 2.2, eqAnchorBase: true, eqGain: 1, eqLowHz: 40, eqHighHz: 8000, eqRelease: 0.4, eqStep: 1 / 8, order: 'bottomToTop' },
  },
  {
    id: 'eq-wave',
    name: 'Loudness wave',
    hint: 'Audio pulse travelling across objects with a delay',
    category: 'sound',
    kind: 'audio',
    length: 8,
    patch: { eqMode: 'level', part: 'position', axis: 1, size: 1.8, eqGain: 1, eqLowHz: 40, eqHighHz: 4000, eqRelease: 0.35, eqStep: 1 / 8, eqDelay: 0.125, order: 'leftToRight' },
  },
  {
    id: 'eq-bass',
    name: 'Bass punch',
    hint: 'All objects kick in scale on low bass hits',
    category: 'sound',
    kind: 'audio',
    length: 8,
    patch: { eqMode: 'band', band: 'bass', part: 'scale', axis: 3, size: 0.55 },
  },
  // Periodic & procedural motions
  {
    id: 'orbit',
    name: 'Orbit',
    hint: 'Revolve around group pivot or circle center',
    category: 'motion',
    kind: 'orbit',
    length: 8,
    patch: { axis: 1, period: 8, size: 2 },
  },
  {
    id: 'bob',
    name: 'Bob',
    hint: 'Smooth floating wave up and down',
    category: 'motion',
    kind: 'bob',
    length: 8,
    patch: { axis: 1, period: 4, size: 0.6, spread: 1 },
  },
  {
    id: 'spin',
    name: 'Spin',
    hint: 'Continuous 360° rotation around an axis',
    category: 'motion',
    kind: 'spin',
    length: 8,
    patch: { axis: 1, period: 8 },
  },
  {
    id: 'swing',
    name: 'Swing',
    hint: 'Back-and-forth pendulum tilt',
    category: 'motion',
    kind: 'swing',
    length: 8,
    patch: { axis: 2, period: 4, size: 28 },
  },
  {
    id: 'pulse',
    name: 'Pulse',
    hint: 'Rhythmic breathing scale pulse',
    category: 'motion',
    kind: 'pulse',
    length: 8,
    patch: { axis: 3, period: 2, size: 0.35, spread: 0.5 },
  },
  {
    id: 'shake',
    name: 'Shake',
    hint: 'Impact tremor decaying smoothly over time',
    category: 'motion',
    kind: 'shake',
    length: 2,
    patch: { axis: 3, period: 0.2, size: 0.3, decay: 0.65, part: 'position' },
  },
  // Events & composition
  {
    id: 'transform',
    name: 'Transform / Pose',
    hint: 'Smooth relative move, rotation or scale transition',
    category: 'events',
    kind: 'transform',
    length: 4,
    patch: { deltaPos: [0, 2, 0], easing: 'easeInOutQuad' },
  },
  {
    id: 'appear',
    name: 'Appear (pop)',
    hint: 'Objects pop or rise into view with stagger',
    category: 'events',
    kind: 'visibility',
    length: 4,
    patch: { visMode: 'appear', visStyle: 'pop', easing: 'easeOutBack', spread: 1 },
  },
  {
    id: 'disappear',
    name: 'Disappear',
    hint: 'Objects shrink or drop cleanly out of the scene',
    category: 'events',
    kind: 'visibility',
    length: 4,
    patch: { visMode: 'disappear', visStyle: 'drop', size: 6, easing: 'easeInQuad', spread: 1 },
  },
  {
    id: 'follow',
    name: 'Follow player',
    hint: 'Tracks player head or saber hands',
    category: 'events',
    kind: 'follow',
    length: 8,
    patch: { source: 'head', smooth: 10, offset: [0, 0, 3] },
  },
];

const KIND_ACCENT: Record<MotionKind, string> = {
  audio: '#5de0c5',
  orbit: '#70a4ff',
  bob: '#5ec0e0',
  spin: '#e89b5a',
  swing: '#70b8ff',
  pulse: '#6fcf8e',
  shake: '#e86f6f',
  transform: '#5ca8ff',
  visibility: '#9ad468',
  parent: '#b894ff',
  follow: '#c48ae8',
  depends: '#e07a9a',
};

/** Draws a crisp 200x64 (or custom-sized) animated mini-stage preview of a built-in SceneEffectCard or custom SceneEffectPreset. */
export function drawSceneEffectSketch(
  ctx: CanvasRenderingContext2D,
  source: SceneEffectCard | SceneEffectPreset,
  time: number | null,
) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.clearRect(0, 0, W, H);

  // Dark stage backdrop + subtle horizon line
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#10121a');
  bg.addColorStop(1, '#171b27');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const floorY = H * 0.78;
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(8, floorY);
  ctx.lineTo(W - 8, floorY);
  ctx.stroke();

  const isPreset = 'motions' in source;
  const length = Math.max(1, isPreset ? source.duration : source.length);
  const t = time === null ? length * 0.42 : time % length;
  const norm = t / length;

  const motions: { kind: MotionKind; patch: Partial<SceneMotion> }[] = isPreset
    ? source.motions.map((m) => ({ kind: m.kind, patch: m }))
    : [{ kind: source.kind, patch: source.patch ?? {} }];

  const primaryKind: MotionKind = motions[0]?.kind ?? 'transform';
  const accent = KIND_ACCENT[primaryKind] ?? '#6aa6ff';

  const count = primaryKind === 'audio' ? 7 : 5;
  const spacing = (W - 44) / Math.max(1, count - 1);
  const startX = 22;

  // Pivot indicator for orbit
  if (motions.some((m) => m.kind === 'orbit')) {
    const cx = W * 0.5;
    const cy = H * 0.46;
    ctx.strokeStyle = 'rgba(214,176,255,0.45)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, W * 0.32, H * 0.24, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#d6b0ff';
    ctx.beginPath();
    ctx.moveTo(cx - 4, cy);
    ctx.lineTo(cx + 4, cy);
    ctx.moveTo(cx, cy - 4);
    ctx.lineTo(cx, cy + 4);
    ctx.stroke();
  }

  for (let i = 0; i < count; i++) {
    const ratio = count <= 1 ? 0.5 : i / (count - 1);
    let bx = startX + i * spacing;
    let by = H * 0.52;
    let bw = primaryKind === 'audio' ? 14 : 16;
    let bh = primaryKind === 'audio' ? 10 : 16;
    let rot = 0;
    let alpha = 1;
    let anchorBottom = false;

    for (const { kind, patch } of motions) {
      const period = Math.max(0.5, patch.period ?? 4);
      const phase = ((t - ratio * (patch.spread ?? 0)) / period) * Math.PI * 2;
      if (kind === 'audio') {
        const mode = patch.eqMode ?? 'eq';
        let lvl = 0;
        if (mode === 'eq') {
          // Bass pulses slower & stronger on left/lower bars, treble sparkles faster on right/upper bars
          const beatPulse = Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * (1 + ratio * 2.2) - ratio * 1.4), 2);
          const harmonic = 0.5 + 0.5 * Math.cos(t * Math.PI * (2.5 + ratio * 3.1) + i * 0.9);
          lvl = Math.min(1, beatPulse * 0.72 + harmonic * 0.28);
        } else if (mode === 'meter') {
          const loud = 0.2 + 0.8 * Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 1.5), 1.6);
          lvl = Math.max(0, Math.min(1, loud * count - i));
        } else if (mode === 'level') {
          const delay = patch.eqDelay ?? 0.125;
          lvl = Math.pow(0.5 + 0.5 * Math.sin((t - i * delay * 3) * Math.PI * 1.8), 2);
          by -= lvl * 18;
          continue;
        } else {
          lvl = Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 2), 2.5);
        }
        anchorBottom = true;
        bh = 6 + lvl * (H * 0.58);
        by = floorY;
      } else if (kind === 'orbit') {
        const ang = norm * Math.PI * 2 + ratio * Math.PI * 2;
        bx = W * 0.5 + Math.cos(ang) * (W * 0.32);
        by = H * 0.46 + Math.sin(ang) * (H * 0.24);
        const depthScale = 0.78 + 0.28 * Math.sin(ang);
        bw *= depthScale;
        bh *= depthScale;
      } else if (kind === 'bob') {
        by += Math.sin(phase) * 14;
      } else if (kind === 'spin') {
        rot += norm * Math.PI * 2 + ratio * 0.4;
      } else if (kind === 'swing') {
        rot += Math.sin(phase) * 0.65;
      } else if (kind === 'pulse') {
        const s = 0.8 + 0.45 * (0.5 - 0.5 * Math.cos(phase));
        bw *= s;
        bh *= s;
      } else if (kind === 'shake') {
        const env = 1 - norm * (patch.decay ?? 0.6);
        bx += Math.sin(t * 42 + i * 7) * 5 * env;
        by += Math.cos(t * 53 + i * 11) * 5 * env;
      } else if (kind === 'transform') {
        const u = 0.5 - 0.5 * Math.cos(norm * Math.PI);
        const dp = patch.deltaPos ?? [0, 2, 0];
        bx += Math.max(-18, Math.min(18, dp[0] * 4 * u));
        by -= Math.max(-16, Math.min(16, dp[1] * 6 * u));
        if (patch.deltaRot !== undefined) rot += ((patch.deltaRot[2] ?? patch.deltaRot[1] ?? 0) * Math.PI * u) / 180;
        if (patch.deltaScale !== undefined) {
          bw *= 1 + (patch.deltaScale[0] - 1) * u;
          bh *= 1 + (patch.deltaScale[1] - 1) * u;
        }
      } else if (kind === 'visibility') {
        const localU = Math.max(0, Math.min(1, (norm - ratio * 0.45) / 0.55));
        const appear = (patch.visMode ?? 'appear') !== 'disappear';
        const s = appear ? localU : 1 - localU;
        bw *= Math.max(0.05, s);
        bh *= Math.max(0.05, s);
        alpha *= Math.max(0.08, s);
        if (patch.visStyle === 'drop') by += (1 - s) * 16;
        else if (patch.visStyle === 'rise') by += (1 - s) * 16;
      } else if (kind === 'follow') {
        const fx = W * 0.5 + Math.sin(norm * Math.PI * 2) * (W * 0.26);
        const fy = H * 0.42 + Math.cos(norm * Math.PI * 4) * 10;
        bx = bx * 0.35 + fx * 0.65;
        by = by * 0.35 + fy * 0.65;
      }
    }

    // Apply custom preset deltaKeys if any
    if (isPreset && source.deltaKeys !== undefined) {
      const sampleDelta = (list: { t: number; delta: [number, number, number] }[] | undefined): [number, number, number] | null => {
        if (list === undefined || list.length === 0) return null;
        if (norm <= list[0]!.t) return list[0]!.delta;
        for (let k = 0; k + 1 < list.length; k++) {
          const a = list[k]!;
          const b = list[k + 1]!;
          if (norm >= a.t && norm <= b.t) {
            const u = b.t <= a.t ? 1 : (norm - a.t) / (b.t - a.t);
            return [a.delta[0] + (b.delta[0] - a.delta[0]) * u, a.delta[1] + (b.delta[1] - a.delta[1]) * u, a.delta[2] + (b.delta[2] - a.delta[2]) * u];
          }
        }
        return list[list.length - 1]!.delta;
      };
      const dp = sampleDelta(source.deltaKeys.position);
      if (dp !== null) {
        bx += Math.max(-22, Math.min(22, dp[0] * 4));
        by -= Math.max(-18, Math.min(18, dp[1] * 5));
      }
      const dr = sampleDelta(source.deltaKeys.rotation);
      if (dr !== null) rot += ((dr[2] + dr[1] * 0.5) * Math.PI) / 180;
      const ds = sampleDelta(source.deltaKeys.scale);
      if (ds !== null) {
        bw *= Math.max(0.2, Math.min(2.2, 1 + ds[0] * 0.4));
        bh *= Math.max(0.2, Math.min(2.2, 1 + ds[1] * 0.4));
      }
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(bx, anchorBottom ? by - bh * 0.5 : by);
    ctx.rotate(rot);
    const barGrad = ctx.createLinearGradient(0, -bh * 0.5, 0, bh * 0.5);
    if (primaryKind === 'audio') {
      // Frequency color gradient: warm cyan/blue (low) → violet/pink (high)
      const hue = 165 + ratio * 135;
      barGrad.addColorStop(0, `hsl(${String(Math.round(hue))}, 85%, 72%)`);
      barGrad.addColorStop(1, `hsl(${String(Math.round(hue))}, 70%, 38%)`);
    } else {
      barGrad.addColorStop(0, accent);
      barGrad.addColorStop(1, 'rgba(30, 38, 56, 0.95)');
    }
    ctx.fillStyle = barGrad;
    ctx.beginPath();
    ctx.roundRect(-bw * 0.5, -bh * 0.5, bw, bh, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  // Pink progress playhead line at bottom (matches Lights' drawEffectSketch)
  if (time !== null) {
    ctx.fillStyle = '#ff6aa2';
    ctx.fillRect(0, H - 2, W * norm, 2);
  }
}
