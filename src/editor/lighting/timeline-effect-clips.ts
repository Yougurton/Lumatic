// SPDX-License-Identifier: GPL-2.0-only
import type { SchemeColors } from './bake';
import { resolveRgb } from './bake';
import type { ClipColor, LightClip } from '../model';

/** The timeline's brightness-aware colour, shared by the editor and the web demo. */
export function timelineClipColor(
  color: ClipColor,
  scheme: SchemeColors,
  alpha = 1,
): string {
  const rgb = resolveRgb(color, scheme);
  const k = Math.min(1.25, 0.35 + 0.65 * Math.min(1.5, color.brightness));
  const c = rgb.map((value) =>
    Math.round(Math.min(1, value * k) * 255),
  );
  return `rgba(${String(c[0])},${String(c[1])},${String(c[2])},${String(alpha)})`;
}

export type TimelineClipColor = (color: ClipColor, alpha?: number) => string;

/**
 * One generated effect clip in an item lane. This is the editor's effect-child
 * rendering: narrow clips collapse to one column per lane; the others carry
 * their colour brightness and fade-out as a gradient.
 */
export function drawTimelineEffectChild(
  ctx: CanvasRenderingContext2D,
  child: LightClip,
  colorCss: TimelineClipColor,
  x: number,
  y: number,
  w: number,
  h: number,
  crowded: boolean,
  lastColumn: Map<number, number>,
): void {
  if (crowded && w < 3) {
    const column = Math.floor(x);
    if (lastColumn.get(y) === column) return;
    lastColumn.set(y, column);
    ctx.fillStyle = colorCss(child.color, 1);
    ctx.fillRect(column, y, 1.5, h);
    return;
  }
  if (child.endMode === 'fade') {
    const gradient = ctx.createLinearGradient(x, 0, x + w, 0);
    gradient.addColorStop(0, colorCss(child.color, 1));
    gradient.addColorStop(1, colorCss(child.color, 0.1));
    ctx.fillStyle = gradient;
  } else {
    ctx.fillStyle = colorCss(child.color, 1);
  }
  ctx.fillRect(x, y, w, h);
}
