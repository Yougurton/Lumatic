// SPDX-License-Identifier: GPL-2.0-only
import type { Effect } from './effects';
import type { LightClip } from '../model';

export interface LightRowRef {
  key: string;
  type: number;
  id: number;
  parent: string | null;
}

export interface LightRowDragPlan {
  rows: readonly LightRowRef[];
  grabIndex: number;
  clipIndices: Map<string, number[]>;
  effectIndices: Map<string, number>;
}

/**
 * Plans a vertical Light-ID drag over the currently visible `light` rows (inside a group,
 * across nested subgroups, or across expanded built-in groups).
 * Preserves each selected clip/effect's relative row offset so e.g. IDs 1–3 move cleanly onto IDs 8–10.
 */
export function buildLightRowDrag(
  rows: readonly LightRowRef[],
  grabRowKey: string,
  clips: readonly LightClip[],
  effects: ReadonlyMap<string, { target: Pick<Effect, 'target' | 'type' | 'ids'> }>,
  openEffect: string | null = null,
): LightRowDragPlan | null {
  const grabIndex = rows.findIndex((row) => row.key === grabRowKey);
  if (grabIndex < 0) return null;
  const grabParent = rows[grabIndex]!.parent;

  const indexOf = (type: number, id: number): number => {
    const inSameParent = rows.findIndex((row) => row.type === type && row.id === id && row.parent === grabParent);
    if (inSameParent >= 0) return inSameParent;
    return rows.findIndex((row) => row.type === type && row.id === id);
  };

  const clipIndices = new Map<string, number[]>();
  for (const clip of clips) {
    if (clip.target !== undefined || (clip.group !== undefined && clip.group !== openEffect) || clip.ids === null || clip.ids.length === 0) return null;
    const indices: number[] = [];
    for (const id of clip.ids) {
      const idx = indexOf(clip.type, id);
      if (idx < 0) return null;
      indices.push(idx);
    }
    clipIndices.set(clip.id, indices);
  }

  const effectIndices = new Map<string, number>();
  for (const [id, origin] of effects) {
    if (origin.target.target !== undefined || origin.target.ids === null || origin.target.ids.length !== 1) return null;
    const idx = indexOf(origin.target.type, origin.target.ids[0]!);
    if (idx < 0) return null;
    effectIndices.set(id, idx);
  }

  if (clipIndices.size + effectIndices.size === 0) return null;
  return { rows, grabIndex, clipIndices, effectIndices };
}

/** Clamps a requested visual row shift so every selected clip/effect stays within `plan.rows`
 *  and every multi-ID clip stays on a single event type. */
export function clampLightRowShift(plan: LightRowDragPlan, requested: number): number {
  if (requested === 0 || plan.rows.length === 0) return 0;
  const all: number[] = [];
  for (const indices of plan.clipIndices.values()) all.push(...indices);
  for (const idx of plan.effectIndices.values()) all.push(idx);
  if (all.length === 0) return 0;
  const minIdx = Math.min(...all);
  const maxIdx = Math.max(...all);
  const wanted = Math.max(-minIdx, Math.min(plan.rows.length - 1 - maxIdx, Math.trunc(requested)));
  if (wanted === 0) return 0;

  const valid = (shift: number): boolean => {
    for (const indices of plan.clipIndices.values()) {
      if (indices.length <= 1) continue;
      const firstType = plan.rows[indices[0]! + shift]!.type;
      if (indices.some((idx) => plan.rows[idx + shift]!.type !== firstType)) return false;
    }
    return true;
  };

  const step = wanted < 0 ? -1 : 1;
  for (let shift = wanted; shift !== 0; shift -= step) {
    if (valid(shift)) return shift;
  }
  return 0;
}
