// SPDX-License-Identifier: GPL-2.0-only
import { newId } from '../model';
import { splitGroupName, type BoxGroupKind } from './box-groups';
import type { LightGroupDescription } from './gls-environment';

/**
 * Editable workspace tabs for GLS timelines (inspired by Beat Saber's official editor tab bar,
 * upgraded with smart category grouping and full user customization).
 *
 * Each tab holds an ordered list of `(group, kind, axis?)` lanes — users can freely mix color,
 * rotation, translation, and FX lanes in one tab, create/rename/reorder/duplicate tabs, and save
 * a tab layout as the default template for an environment.
 */

export interface GlsTabLaneRef {
  group: number;
  kind: BoxGroupKind;
  /** 0 = X, 1 = Y, 2 = Z (rotation and translation only). */
  axis?: number;
}

export interface GlsLaneTab {
  id: string;
  name: string;
  /** System tabs: 'active' (used lanes in the map), 'basic' (working non-GLS rows: Boost, switches, BPM). */
  system?: 'active' | 'basic';
  /** Optional accent color hex for custom user tabs. */
  color?: string;
  lanes: GlsTabLaneRef[];
}

export interface GlsTabsProjectState {
  light?: GlsLaneTab[];
  scene?: GlsLaneTab[];
  activeLightId?: string;
  activeSceneId?: string;
}

export const ACTIVE_TAB_ID = '__active__';
export const BASIC_TAB_ID = '__basic__';

export function glsLaneKey(lane: GlsTabLaneRef): string {
  return `${String(lane.group)}:${lane.kind}:${lane.axis === undefined ? '' : String(lane.axis)}`;
}

export function sameGlsLane(a: GlsTabLaneRef, b: GlsTabLaneRef): boolean {
  return a.group === b.group && a.kind === b.kind && (a.axis ?? -1) === (b.axis ?? -1);
}

/** Human-readable group title ("TopConesLocalLeft" -> "Top Cones Local Left"). */
export function prettyGlsGroupName(name: string, groupId: number): string {
  const trimmed = name.trim();
  if (trimmed === '') return `Group ${String(groupId)}`;
  return trimmed.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

/** Category bucket for auto-grouping environment groups into compact default tabs. */
function categoryKeyForGroup(group: LightGroupDescription): string {
  const name = group.name.trim();
  // Spatial numbered names like "0 · Outer Left", "12 · Back Long Top" (WeaveEnvironment)
  const dotIdx = name.indexOf('·');
  if (dotIdx >= 0) {
    const spatial = name.slice(dotIdx + 1).trim();
    if (/^Back Long/i.test(spatial)) return 'Back Long';
    if (/^Top/i.test(spatial)) return 'Top Lasers';
    return 'Side & Bottom';
  }
  const split = splitGroupName(name);
  if (split !== null) {
    // Collapse numbered suffixes ("Lasers Top Set 01" -> "Lasers Top")
    const base = split.base.replace(/\s*(Set|Group|Part)?\s*\d+$/i, '').trim();
    if (base !== '') return base;
  }
  const tokens = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_]+/)
    .filter((token) => token !== '' && !/^\d+$/.test(token));
  if (tokens.length === 0) return 'Groups';
  if (tokens.length >= 2) return `${tokens[0]} ${tokens[1]}`.replace(/\s+(Left|Right|Local|Global|L|R)$/i, '');
  return tokens[0]!;
}

/** All lanes a group supports for a given mode ('light' = color; 'scene' = rotation/translation/fx). */
export function defaultLanesForGroup(group: LightGroupDescription, mode: 'light' | 'scene'): GlsTabLaneRef[] {
  const out: GlsTabLaneRef[] = [];
  if (mode === 'light') {
    if (group.color) out.push({ group: group.id, kind: 'color' });
  } else {
    for (const axis of group.rotationAxes) out.push({ group: group.id, kind: 'rotation', axis });
    for (const axis of group.translationAxes) out.push({ group: group.id, kind: 'translation', axis });
    if (group.fx) out.push({ group: group.id, kind: 'fx' });
  }
  return out;
}

/** All lanes a group supports across all 4 kinds (for the "+ Add lane…" picker). */
export function allLanesForGroup(group: LightGroupDescription): GlsTabLaneRef[] {
  return [...defaultLanesForGroup(group, 'light'), ...defaultLanesForGroup(group, 'scene')];
}

/**
 * Builds clean, compact default tabs for any GLS environment (built-in or imported).
 * Keeps tab count manageable (typically 2–8 themed tabs) while giving instant access to every group.
 */
export function buildDefaultGlsTabs(groups: readonly LightGroupDescription[], mode: 'light' | 'scene'): GlsLaneTab[] {
  const tabs: GlsLaneTab[] = [
    { id: ACTIVE_TAB_ID, name: 'Active', system: 'active', lanes: [] },
  ];

  const eligible = groups
    .map((group) => ({ group, lanes: defaultLanesForGroup(group, mode) }))
    .filter((item) => item.lanes.length > 0);

  if (eligible.length <= 8 && eligible.reduce((sum, item) => sum + item.lanes.length, 0) <= 12) {
    if (eligible.length > 0) {
      tabs.push({
        id: `auto:${mode}:all`,
        name: mode === 'light' ? 'All lights' : 'All motion',
        lanes: eligible.flatMap((item) => item.lanes),
      });
    }
  } else {
    // Group by category preserving environment order
    const buckets = new Map<string, GlsTabLaneRef[]>();
    const order: string[] = [];
    for (const { group, lanes } of eligible) {
      const cat = categoryKeyForGroup(group);
      let list = buckets.get(cat);
      if (list === undefined) {
        list = [];
        buckets.set(cat, list);
        order.push(cat);
      }
      list.push(...lanes);
    }

    // If too many tiny 1-lane categories, fold singletons into "Other" so the strip stays crisp
    const MAX_THEMED = 9;
    if (order.length > MAX_THEMED) {
      const keep: { name: string; lanes: GlsTabLaneRef[] }[] = [];
      const other: GlsTabLaneRef[] = [];
      for (const name of order) {
        const lanes = buckets.get(name)!;
        if (lanes.length <= 2 && keep.length + 1 >= MAX_THEMED) other.push(...lanes);
        else keep.push({ name, lanes });
      }
      for (const item of keep) {
        tabs.push({ id: `auto:${mode}:${item.name}`, name: item.name, lanes: item.lanes });
      }
      if (other.length > 0) {
        tabs.push({ id: `auto:${mode}:other`, name: 'Other', lanes: other });
      }
    } else {
      for (const name of order) {
        tabs.push({ id: `auto:${mode}:${name}`, name, lanes: buckets.get(name)! });
      }
    }
  }

  if (mode === 'light') {
    tabs.push({ id: BASIC_TAB_ID, name: 'Basic', system: 'basic', lanes: [] });
  }
  return tabs;
}

export function cloneGlsTabs(tabs: readonly GlsLaneTab[]): GlsLaneTab[] {
  return tabs.map((tab) => ({
    ...tab,
    lanes: tab.lanes.map((lane) => ({ ...lane })),
  }));
}

export function addCustomTab(tabs: readonly GlsLaneTab[], name: string, lanes: readonly GlsTabLaneRef[] = []): { tabs: GlsLaneTab[]; created: GlsLaneTab } {
  const next = cloneGlsTabs(tabs);
  const created: GlsLaneTab = {
    id: newId('gtab'),
    name: name.trim() || 'New tab',
    lanes: lanes.map((lane) => ({ ...lane })),
  };
  const basicIdx = next.findIndex((tab) => tab.system === 'basic');
  if (basicIdx >= 0) next.splice(basicIdx, 0, created);
  else next.push(created);
  return { tabs: next, created };
}

export function renameGlsTab(tabs: readonly GlsLaneTab[], id: string, name: string): GlsLaneTab[] {
  const clean = name.trim();
  if (clean === '') return cloneGlsTabs(tabs);
  return tabs.map((tab) => (tab.id === id && tab.system === undefined ? { ...tab, name: clean, lanes: tab.lanes.map((l) => ({ ...l })) } : { ...tab, lanes: tab.lanes.map((l) => ({ ...l })) }));
}

export function duplicateGlsTab(tabs: readonly GlsLaneTab[], id: string): { tabs: GlsLaneTab[]; created: GlsLaneTab | null } {
  const source = tabs.find((tab) => tab.id === id);
  if (source === undefined || source.system !== undefined) return { tabs: cloneGlsTabs(tabs), created: null };
  const next = cloneGlsTabs(tabs);
  const idx = next.findIndex((tab) => tab.id === id);
  const created: GlsLaneTab = {
    id: newId('gtab'),
    name: `${source.name} (copy)`,
    ...(source.color !== undefined ? { color: source.color } : {}),
    lanes: source.lanes.map((lane) => ({ ...lane })),
  };
  next.splice(idx + 1, 0, created);
  return { tabs: next, created };
}

export function deleteGlsTab(tabs: readonly GlsLaneTab[], id: string): GlsLaneTab[] {
  return cloneGlsTabs(tabs).filter((tab) => tab.id !== id || tab.system !== undefined);
}

export function reorderGlsTab(tabs: readonly GlsLaneTab[], fromId: string, toId: string): GlsLaneTab[] {
  if (fromId === toId) return cloneGlsTabs(tabs);
  const next = cloneGlsTabs(tabs);
  const from = next.findIndex((tab) => tab.id === fromId);
  const to = next.findIndex((tab) => tab.id === toId);
  if (from < 0 || to < 0) return next;
  if (next[from]!.system !== undefined || next[to]!.system !== undefined) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

export function addLaneToGlsTab(tabs: readonly GlsLaneTab[], tabId: string, lane: GlsTabLaneRef): GlsLaneTab[] {
  return tabs.map((tab) => {
    if (tab.id !== tabId || tab.system !== undefined) return { ...tab, lanes: tab.lanes.map((l) => ({ ...l })) };
    if (tab.lanes.some((existing) => sameGlsLane(existing, lane))) return { ...tab, lanes: tab.lanes.map((l) => ({ ...l })) };
    return { ...tab, lanes: [...tab.lanes.map((l) => ({ ...l })), { ...lane }] };
  });
}

export function removeLaneFromGlsTab(tabs: readonly GlsLaneTab[], tabId: string, lane: GlsTabLaneRef): GlsLaneTab[] {
  return tabs.map((tab) => {
    if (tab.id !== tabId || tab.system !== undefined) return { ...tab, lanes: tab.lanes.map((l) => ({ ...l })) };
    return { ...tab, lanes: tab.lanes.filter((existing) => !sameGlsLane(existing, lane)).map((l) => ({ ...l })) };
  });
}

export function moveLaneInGlsTab(tabs: readonly GlsLaneTab[], tabId: string, fromIndex: number, toIndex: number): GlsLaneTab[] {
  return tabs.map((tab) => {
    if (tab.id !== tabId || tab.system !== undefined) return { ...tab, lanes: tab.lanes.map((l) => ({ ...l })) };
    const lanes = tab.lanes.map((l) => ({ ...l }));
    if (fromIndex < 0 || fromIndex >= lanes.length || toIndex < 0 || toIndex >= lanes.length || fromIndex === toIndex) return { ...tab, lanes };
    const [moved] = lanes.splice(fromIndex, 1);
    lanes.splice(toIndex, 0, moved!);
    return { ...tab, lanes };
  });
}

/** Finds the first editable tab containing the given lane (or group, if kind/axis omitted). */
export function findTabForGlsGroup(tabs: readonly GlsLaneTab[], group: number, kind?: BoxGroupKind): GlsLaneTab | null {
  for (const tab of tabs) {
    if (tab.system !== undefined) continue;
    if (tab.lanes.some((lane) => lane.group === group && (kind === undefined || lane.kind === kind))) return tab;
  }
  return null;
}

const TEMPLATE_PREFIX = 'lumatic.glsTabs.v1.';

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function saveEnvGlsTabTemplate(environmentId: string, mode: 'light' | 'scene', tabs: readonly GlsLaneTab[]): boolean {
  const store = storage();
  if (store === null || environmentId === '') return false;
  try {
    store.setItem(`${TEMPLATE_PREFIX}${environmentId}.${mode}`, JSON.stringify(tabs));
    return true;
  } catch {
    return false;
  }
}

export function loadEnvGlsTabTemplate(environmentId: string, mode: 'light' | 'scene'): GlsLaneTab[] | null {
  const store = storage();
  if (store === null || environmentId === '') return null;
  try {
    const raw = store.getItem(`${TEMPLATE_PREFIX}${environmentId}.${mode}`);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (item): item is GlsLaneTab =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as GlsLaneTab).id === 'string' &&
        typeof (item as GlsLaneTab).name === 'string' &&
        Array.isArray((item as GlsLaneTab).lanes),
    );
    return valid.length > 0 ? cloneGlsTabs(valid) : null;
  } catch {
    return null;
  }
}

export function clearEnvGlsTabTemplate(environmentId: string, mode: 'light' | 'scene'): void {
  const store = storage();
  if (store === null || environmentId === '') return;
  try {
    store.removeItem(`${TEMPLATE_PREFIX}${environmentId}.${mode}`);
  } catch {
    // ignore
  }
}
