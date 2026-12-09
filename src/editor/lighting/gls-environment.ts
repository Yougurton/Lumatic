// SPDX-License-Identifier: GPL-2.0-only
import type { EnvironmentData, EnvironmentObjectData, GroupEffectManagerData, ObjectReference } from '../../engine/renderer/environment/types';
import { lightGroupsOf, type LightGroupInfo } from './box-groups';

/**
 * What an environment says of its light groups (the game's Group Lighting System): which groups it
 * has, how many elements each has, and what each can do — colour, turning and moving on which axes,
 * an FX value. The map doesn't say any of it, so a map can't be shown (or edited) right without it.
 *
 * It is read from the environment's own data: the group effect managers list their groups, each
 * group's effect holds its number of elements and, for turning and moving, the axes of its entries.
 * The game's names of the groups are not in that data; they are looked up by `lightGroupsOf`.
 */

export interface LightGroupDescription extends LightGroupInfo {
  /** It can be given a colour (a colour block on it plays). */
  color: boolean;
  /** The axes it turns on (0 x, 1 y, 2 z), in order: none, it doesn't turn. */
  rotationAxes: number[];
  /** The axes it moves on. */
  translationAxes: number[];
  /** It takes an FX value. */
  fx: boolean;
}

type ManagerKey = 'LightColorGroupEffectManager' | 'LightRotationGroupEffectManager' | 'LightTranslationGroupEffectManager' | 'FloatFxGroupEffectManager';
type EffectKey = 'LightColorGroupEffect' | 'LightRotationGroupEffect' | 'LightTranslationGroupEffect' | 'FloatFxGroupEffect';

type Components = NonNullable<EnvironmentObjectData['components']>;

/** The effect a manager's entry points to (undefined: it points to nothing the environment has). */
function effectOf<K extends EffectKey>(objects: readonly EnvironmentObjectData[], reference: ObjectReference, key: K): NonNullable<Components[K]>[number] | undefined {
  const list = objects[reference.obj]?.components?.[key] as Components[K];
  return list?.[reference.componentIndex ?? 0] as NonNullable<Components[K]>[number] | undefined;
}

/** Every (group number, effect reference) the environment's managers of one kind list. */
function entriesOf(objects: readonly EnvironmentObjectData[], key: ManagerKey): { group: number; effect: ObjectReference }[] {
  const entries: { group: number; effect: ObjectReference }[] = [];
  for (const object of objects) {
    for (const manager of (object.components?.[key] ?? []) as GroupEffectManagerData[]) {
      if (manager.enabled === false) continue;
      for (const entry of manager.effectEntries) entries.push({ group: entry.Group, effect: entry.Effect });
    }
  }
  return entries;
}

/** Approximate world position of an environment object by summing ancestor translations. */
function approxWorldPos(objects: readonly EnvironmentObjectData[], startIdx: number): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  let current = startIdx;
  let guard = objects.length;
  while (current >= 0 && guard-- > 0) {
    const obj = objects[current];
    if (obj === undefined) break;
    const pos = obj.position;
    if (pos !== undefined) {
      x += pos[0] ?? 0;
      y += pos[1] ?? 0;
      z += pos[2] ?? 0;
    }
    current = obj.parent ?? -1;
  }
  return [x, y, z];
}

/** Spatial hint from average object coordinates when a group's official name is only a number. */
export function spatialHintForObjects(objects: readonly EnvironmentObjectData[], indices: readonly number[]): string {
  if (indices.length === 0) return '';
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const idx of indices) {
    const [x, y, z] = approxWorldPos(objects, idx);
    sx += x;
    sy += y;
    sz += z;
  }
  const n = indices.length;
  const ax = sx / n;
  const ay = sy / n;
  const az = sz / n;
  const parts: string[] = [];
  if (az < -15) parts.push('Back');
  else if (az > -3) parts.push('Front');
  if (ay > 3.2) parts.push('Top');
  else if (ay < -0.5) parts.push('Bottom');
  if (ax < -1.2) parts.push(ax < -8 ? 'Outer Left' : 'Left');
  else if (ax > 1.2) parts.push(ax > 8 ? 'Outer Right' : 'Right');
  else if (parts.length === 0) parts.push('Center');
  return parts.join(' ');
}

/**
 * The light groups of a loaded environment, by number. `names`: the game's names and the sizes it
 * is known by (`lightGroupsOf` of the environment), for the groups' names; the number of elements
 * is the effect's own when it has one.
 */
export function describeLightGroups(data: Pick<EnvironmentData, 'objects'>, names: readonly LightGroupInfo[] = []): LightGroupDescription[] {
  const known = new Map(names.map((group) => [group.id, group]));
  const groups = new Map<number, LightGroupDescription>();
  const sampleObjects = new Map<number, number[]>();
  const recordObj = (groupId: number, objIdx: number) => {
    let list = sampleObjects.get(groupId);
    if (list === undefined) {
      list = [];
      sampleObjects.set(groupId, list);
    }
    if (list.length < 32) list.push(objIdx);
  };
  const get = (id: number): LightGroupDescription => {
    let group = groups.get(id);
    if (group === undefined) {
      group = { id, name: known.get(id)?.name ?? String(id), count: known.get(id)?.count ?? 0, color: false, rotationAxes: [], translationAxes: [], fx: false };
      groups.set(id, group);
    }
    return group;
  };
  const axesOf = (entries: readonly { Axis: number }[]) => [...new Set(entries.map((entry) => entry.Axis))].sort((a, b) => a - b);
  const merge = (into: number[], axes: number[]) => {
    for (const axis of axes) if (!into.includes(axis)) into.push(axis);
    into.sort((a, b) => a - b);
  };

  for (const { group, effect } of entriesOf(data.objects, 'LightColorGroupEffectManager')) {
    const item = effectOf(data.objects, effect, 'LightColorGroupEffect');
    if (item === undefined || item.enabled === false) continue;
    const description = get(group);
    description.color = true;
    if (item.Count > 0) description.count = Math.max(description.count, item.Count);
    for (const entry of item.lightEntries ?? []) recordObj(group, entry.obj);
  }
  for (const { group, effect } of entriesOf(data.objects, 'LightRotationGroupEffectManager')) {
    const item = effectOf(data.objects, effect, 'LightRotationGroupEffect');
    if (item === undefined || item.enabled === false) continue;
    const description = get(group);
    merge(description.rotationAxes, axesOf(item.transformEntries));
    if (item.Count > 0) description.count = Math.max(description.count, item.Count);
    for (const entry of item.transformEntries ?? []) {
      for (const ref of entry.Transforms ?? []) recordObj(group, ref.obj);
    }
  }
  for (const { group, effect } of entriesOf(data.objects, 'LightTranslationGroupEffectManager')) {
    const item = effectOf(data.objects, effect, 'LightTranslationGroupEffect');
    if (item === undefined || item.enabled === false) continue;
    const description = get(group);
    merge(description.translationAxes, axesOf(item.transformEntries));
    if (item.Count > 0) description.count = Math.max(description.count, item.Count);
    for (const entry of item.transformEntries ?? []) {
      for (const ref of entry.Transforms ?? []) recordObj(group, ref.obj);
    }
  }
  for (const { group, effect } of entriesOf(data.objects, 'FloatFxGroupEffectManager')) {
    const item = effectOf(data.objects, effect, 'FloatFxGroupEffect');
    if (item === undefined || item.enabled === false) continue;
    const description = get(group);
    description.fx = true;
    if (item.Count > 0) description.count = Math.max(description.count, item.Count);
  }
  // If any group still has a bare numeric name (e.g. an imported environment with numbered groups),
  // enrich it with a geometry-derived spatial hint.
  for (const group of groups.values()) {
    if (/^\d+$/.test(group.name.trim())) {
      const hint = spatialHintForObjects(data.objects, sampleObjects.get(group.id) ?? []);
      if (hint !== '') group.name = `${group.name.trim()} · ${hint}`;
    }
  }
  return [...groups.values()].sort((a, b) => a.id - b.id);
}

/** The environment data shape used to resolve canonical GLS group descriptions (built-in or imported). */
export type GroupCapableEnvironmentData = Pick<EnvironmentData, 'objects'> & {
  id?: string;
  lightGroups?: readonly LightGroupInfo[];
};

/**
 * Canonical resolver for any loaded environment (built-in or game-imported):
 * merges `gls-groups.json` (built-in) or `data.lightGroups` (imported) with active effect managers.
 */
export function resolveEnvironmentGroups(data: GroupCapableEnvironmentData | null | undefined, environmentId?: string): LightGroupDescription[] {
  if (data === null || data === undefined) return [];
  const id = environmentId ?? data.id;
  const fromTable = id !== undefined ? lightGroupsOf(id) : [];
  const names = fromTable.length > 0 ? fromTable : (data.lightGroups ?? []);
  return describeLightGroups(data, names);
}

/** Whether the loaded environment has any active GLS group effect managers. */
export function isGlsEnvironmentData(data: GroupCapableEnvironmentData | null | undefined, environmentId?: string): boolean {
  return resolveEnvironmentGroups(data, environmentId).length > 0;
}

/** The groups of a built-in environment with what the engine's data of it says (see `describeLightGroups`). */
export function describeEnvironmentGroups(environment: string, data: Pick<EnvironmentData, 'objects'>): LightGroupDescription[] {
  return describeLightGroups(data, lightGroupsOf(environment));
}

/** Whether a block of a kind (and, for turning and moving, an axis) on this group plays anything. */
export function groupCan(group: LightGroupDescription, kind: 'color' | 'rotation' | 'translation' | 'fx', axis?: number): boolean {
  switch (kind) {
    case 'color':
      return group.color;
    case 'fx':
      return group.fx;
    case 'rotation':
      return axis === undefined ? group.rotationAxes.length > 0 : group.rotationAxes.includes(axis);
    case 'translation':
      return axis === undefined ? group.translationAxes.length > 0 : group.translationAxes.includes(axis);
  }
}
