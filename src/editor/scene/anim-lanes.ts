// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { ALL_PARTS, animRuns, animValue, hasKeys, isPeriodic, MOTION_KINDS, PART_SIZE, sortedKeys, type AnimKey, type AnimPart, type MotionKind, type SceneAnim, type SceneMotion } from './env-anim';
import { arrayCount } from './env-array';
import { expandObjects, findSceneGroup, isLightShader, sceneGroupMembers, walkSceneGroups, type SceneGroup } from './environment-mods';
import { tr } from '../i18n';
import { showMenu } from '../ui/menu';
import type { LaneHost } from '../notes/notes-timeline';
import { EASINGS } from '../lighting/rings';

/** How each part is called. */
export const PART_NAMES: Record<AnimPart, string> = {
  position: 'position',
  rotation: 'rotation',
  scale: 'scale',
  color: 'colour',
  attenuation: 'density',
  offset: 'offset',
  startY: 'lower edge',
  height: 'fade height',
  alpha: 'brightness',
  bloom: 'glow in the fog',
};
export const PART_COLOURS: Record<AnimPart, string> = {
  position: '#6aa6ff',
  rotation: '#ffb45a',
  scale: '#7fdc9a',
  color: '#e58cff',
  attenuation: '#9fb4c8',
  offset: '#9fb4c8',
  startY: '#9fb4c8',
  height: '#9fb4c8',
  alpha: '#ffe27a',
  bloom: '#ffd0a0',
};
export const MOTION_NAMES: Record<MotionKind, string> = {
  transform: 'Move / Pose',
  visibility: 'Show / Hide',
  bob: 'Bob',
  orbit: 'Orbit',
  swing: 'Swing',
  spin: 'Spin',
  pulse: 'Pulse',
  shake: 'Shake',
  audio: 'Equalizer',
  parent: 'Temp parent (NE)',
  follow: 'Follow the player',
  depends: 'Depends on the game',
};
const MOTION_COLOURS: Record<MotionKind, string> = {
  transform: '#5b9bff',
  visibility: '#54c89b',
  orbit: '#5e8de0',
  swing: '#e0a35e',
  spin: '#d9884a',
  bob: '#5ec0e0',
  pulse: '#6fcf8e',
  shake: '#e86f6f',
  audio: '#5de0c5',
  parent: '#b894ff',
  follow: '#c48ae8',
  depends: '#e07a9a',
};
const AXIS_COLOURS = ['#ff6b6b', '#6be07a', '#6aa6ff', '#e8eaf2'];

const GROUP_H = 30;
const OBJECT_H = 28;
const PART_H = 22;
const MOTION_H = 24;
/** Layer height ratios when viewing "All" layers (matches Lights timeline LAYER_FACTOR). */
const SCENE_LAYER_FACTOR = [1, 0.8, 0.64, 0.52, 0.44];
/** Above the curves of an open line: the band its keys' diamonds are in. */
const BAND = 18;

export interface AnimHost extends LaneHost {
  readonly scrollY: number;
  readonly rowScale: number;
  renderHeaders(force?: boolean): void;
  /** Snaps a beat to the currently visible grid (same as Lights `timeline.snapView`). */
  snapView(beat: number): number;
  /** Current grid step in beats (respecting viewSnap coarsening when zoomed out). */
  gridStep(): number;
}

export interface SceneTimelineLine {
  id: string;
  kind: 'group' | 'object' | 'part' | 'motions';
  /** "grp:<id>", "g:<idx>", "o:<uid>", "m:<name>", "f:fog", "p:player". */
  key: string;
  name: string;
  depth: number;
  color: string;
  expandable: boolean;
  expanded: boolean;
  count?: number;
  rig?: boolean;
  part?: AnimPart;
  anim?: SceneAnim;
  group?: SceneGroup;
  top: number;
  height: number;
  /** A part's line opened: its curves shown. */
  open?: boolean;
}

type Drag =
  | { kind: 'move'; grab: number; origin: Map<string, number>; delta: number; moved: boolean; id: string; bucketIds?: string[]; groupId?: string; additive: boolean }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: 'value'; id: string; axis: number; grab: number; beat0: number; moved: boolean; line: string }
  | { kind: 'resize'; row: string; y0: number; height0: number }
  | { kind: 'motion'; id: string; edge: 'start' | 'end' | 'body'; grab: number; start0: number; end0: number; start: number; end: number; moved: boolean; copy: boolean; targetKey: string; originRowKey: string; dropTargetKey: string }
  | { kind: 'paint'; rowKey: string; from: number; to: number; x0: number; moved: boolean };

/**
 * Unified Scene timeline in the Lights timeline style:
 * - Row labels, collapse arrows, swatches and drag-reordering live in DOM `#track-headers`.
 * - Each `SceneGroup` and scene object defaults to ONE hybrid summary row (Lights-style clip bars +
 *   Dope Sheet summary diamonds for manual keyframes).
 * - Expanding a group reveals nested subgroups and member objects; expanding an object reveals its
 *   channels (`position`, `rotation`, `scale`, …) and `motions` row; expanding a channel opens curves.
 */
export class AnimLanes {
  private readonly editor: Editor;
  private drag: Drag | null = null;
  /** An open line's value range while a dot is dragged (kept: the dot stays under the mouse). */
  private frozen = new Map<string, { lo: number; hi: number }>();

  constructor(private readonly host: AnimHost) {
    this.editor = host.editor;
  }

  private rowId(key: string, part: AnimPart) {
    return `${key}|${part}`;
  }

  private baseLaidOut: { key: string; lines: SceneTimelineLine[]; total: number } | null = null;
  private laidOut: { key: string; scrollY: number; lanesTop: number; lines: SceneTimelineLine[]; total: number } | null = null;
  private ranges = new Map<string, { lo: number; hi: number }>();
  private summaryCache = { version: -1, selSize: -1, buckets: new Map<string, { beat: number; ids: string[]; color: string; selected: boolean }[]>(), motions: new Map<string, { motion: SceneMotion; targetKey: string; partial: boolean }[]>() };

  isDragging(): boolean {
    return this.drag !== null && (this.drag.kind === 'motion' || this.drag.kind === 'move' || this.drag.kind === 'box' || this.drag.kind === 'paint');
  }

  layoutKey(): string {
    const editor = this.editor;
    const prefs = editor.sceneTimelinePrefs;
    const draggingMotion = this.drag?.kind === 'motion' ? '1' : '0';
    return [
      String(editor.version),
      String(this.host.rowScale),
      editor.sceneFilter,
      draggingMotion,
      String(editor.activeSceneLayer),
      prefs.hiddenChannels.join(','),
      String(prefs.hideEmptyChannels),
      String(prefs.compactRows),
      String(prefs.showArrayCopies),
      editor.sceneFocusPath.join(','),
      String(editor.selectedSceneGroupId),
      editor.envSelection.join(','),
      String(editor.envMaterialOpen),
      [...editor.expandedSceneRows].join(','),
      [...editor.curveRows].join(','),
      String(editor.project?.environmentMods?.anims?.length ?? 0),
      String(editor.project?.environmentMods?.groups?.length ?? 0),
    ].join('|');
  }

  /** Header/row layout for both canvas rendering and DOM `#track-headers` (vertical scroll shifts tops without rebuilding tree). */
  lines(): SceneTimelineLine[] {
    const key = this.layoutKey();
    const scrollY = this.host.scrollY;
    const lanesTop = this.host.lanesTop;
    if (this.laidOut?.key === key && this.laidOut.scrollY === scrollY && this.laidOut.lanesTop === lanesTop) return this.laidOut.lines;
    if (this.baseLaidOut?.key !== key) {
      this.ranges.clear();
      this.baseLaidOut = { key, ...this.layout() };
    }
    const offset = lanesTop - scrollY;
    const shifted = this.baseLaidOut.lines.map((line) => ({ ...line, top: line.top + offset }));
    this.laidOut = { key, scrollY, lanesTop, lines: shifted, total: this.baseLaidOut.total };
    return shifted;
  }

  /** Total scrollable content height in px (for Timeline's shared vertical scrollbar). */
  totalHeight(): number {
    this.lines();
    return this.laidOut?.total ?? 0;
  }

  private swatchColor(key: string): string {
    const editor = this.editor;
    if (key.startsWith('grp:')) return editor.sceneGroupById(key.slice(4))?.color ?? '#6aa6ff';
    if (key === 'f:fog') return '#8ea4bd';
    if (key === 'p:player') return '#e89b6a';
    if (key.startsWith('m:')) {
      const mat = editor.sceneMaterials()[key.slice(2)];
      if (mat !== undefined) {
        const [r, g, b] = mat.color.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255));
        return `rgb(${String(r)},${String(g)},${String(b)})`;
      }
      return '#e58cff';
    }
    if (key.startsWith('o:')) {
      const baseKey = key.includes('#') ? key.slice(0, key.indexOf('#')) : key;
      const obj = editor.sceneObjects().find((o) => `o:${o.uid}` === baseKey);
      const mat = obj?.material === undefined ? undefined : editor.sceneMaterials()[obj.material];
      if (mat !== undefined && isLightShader(mat.shader)) return '#ffe27a';
      return obj?.kind === 'copy' ? '#6ad8e8' : '#6aa6ff';
    }
    return '#8f98b0';
  }

  private countSummary(key: string): number {
    const anim = this.editor.animOf(key);
    const keyCount = anim === undefined ? 0 : ALL_PARTS.reduce((sum, part) => sum + (anim.keys[part]?.length ?? 0), 0);
    return keyCount + this.editor.motionsOf(key).length;
  }

  private layout(): { lines: SceneTimelineLine[]; total: number } {
    const editor = this.editor;
    const prefs = editor.sceneTimelinePrefs;
    const hiddenSet = new Set(prefs.hiddenChannels);
    const scale = this.host.rowScale * (prefs.compactRows ? 0.8 : 1);
    const draggingMotion = this.drag?.kind === 'motion';
    const out: SceneTimelineLine[] = [];
    const seen = new Set<string>();
    const startY = 0;
    let top = 0;
    const picked = new Set(editor.envSelection);
    const hasActivity = (key: string) => hasKeys(editor.animOf(key)) || editor.motionsOf(key).length > 0;

    const pushChannels = (key: string, name: string, depth: number, anim: SceneAnim | undefined) => {
      const isPicked = picked.has(key);
      for (const part of editor.partsOfKey(key)) {
        if (hiddenSet.has(part)) continue;
        const partKeys = anim?.keys[part] ?? [];
        const customH = editor.curveRows.get(this.rowId(key, part));
        if (prefs.hideEmptyChannels && partKeys.length === 0 && customH === undefined) continue;
        if ((part === 'alpha' || part === 'bloom') && !isPicked && partKeys.length === 0) continue;
        const h = customH ?? Math.round(PART_H * scale);
        out.push({
          id: this.rowId(key, part),
          kind: 'part',
          key,
          name: tr(PART_NAMES[part]),
          depth,
          color: PART_COLOURS[part],
          expandable: true,
          expanded: customH !== undefined,
          part,
          anim,
          top,
          height: h,
          open: customH !== undefined,
        });
        top += h;
      }
      if (!hiddenSet.has('motions') && (key.startsWith('o:') || key.startsWith('g:') || key.startsWith('grp:'))) {
        if (!prefs.hideEmptyChannels || editor.motionsOf(key).length > 0) {
          const h = Math.round(MOTION_H * scale);
          out.push({
            id: `${key}|motions`,
            kind: 'motions',
            key,
            name: tr('motions'),
            depth,
            color: '#a892e6',
            expandable: false,
            expanded: false,
            anim,
            top,
            height: h,
          });
          top += h;
        }
      }
    };

    const pushObject = (key: string, depth: number, allowDuplicate = false) => {
      if (!allowDuplicate && seen.has(key)) return;
      seen.add(key);
      const anim = editor.animOf(key);
      const rawName = editor.thingName(key);
      if (rawName === '') return;
      const arrObj = key.startsWith('o:') && !key.includes('#') ? editor.sceneObjects().find((o) => `o:${o.uid}` === key && o.array !== undefined) : undefined;
      const name = arrObj?.array !== undefined ? `${rawName} ×${String(arrayCount(arrObj.array))}` : rawName;
      const expanded = editor.expandedSceneRows.has(key);
      const h = Math.round(OBJECT_H * scale);
      const count = this.countSummary(key);
      out.push({
        id: `${key}@${String(depth)}@${String(out.length)}`,
        kind: 'object',
        key,
        name,
        depth,
        color: this.swatchColor(key),
        expandable: true,
        expanded,
        count: count > 0 ? count : undefined,
        anim,
        top,
        height: h,
      });
      top += h;
      if (expanded) {
        pushChannels(key, name, depth + 1, anim);
        if (prefs.showArrayCopies && key.startsWith('o:') && !key.includes('#')) {
          const prefix = `${key}#`;
          const childKeys = new Set<string>();
          if (arrObj !== undefined) {
            const copies = expandObjects([arrObj]).filter((item) => item.of !== undefined);
            for (const copy of copies.slice(0, 64)) childKeys.add(`o:${copy.uid}`);
          }
          for (const a of editor.sceneAnims()) if (a.target.startsWith(prefix)) childKeys.add(a.target);
          for (const m of editor.sceneMotions()) if (m.target.startsWith(prefix)) childKeys.add(m.target);
          for (const s of editor.envSelection) if (s.startsWith(prefix)) childKeys.add(s);
          for (const ck of [...childKeys].sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)))) {
            pushObject(ck, depth + 1, true);
          }
        }
      }
    };

    const pushGroup = (group: SceneGroup, depth: number) => {
      const gKey = `grp:${group.id}`;
      const memberKeys = editor.sceneGroupKeys(group.id);
      const hasGroupWork = hasActivity(gKey) || memberKeys.some((k) => hasActivity(k));
      const descendantPicked = editor.selectedSceneGroupId !== null && findSceneGroup(group.children, editor.selectedSceneGroupId) !== undefined;
      const groupPicked = editor.selectedSceneGroupId === group.id || descendantPicked || memberKeys.some((k) => picked.has(k));
      // Keep ALL groups visible while dragging a motion so the user can drop onto any group even under "Selected only" filter!
      if (editor.sceneFilter === 'selected' && !groupPicked && !draggingMotion) return;
      const expanded = editor.expandedSceneRows.has(gKey);
      const h = Math.round(GROUP_H * scale);
      out.push({
        id: gKey,
        kind: 'group',
        key: gKey,
        name: group.name,
        depth,
        color: group.color ?? '#6aa6ff',
        expandable: true,
        expanded,
        count: editor.sceneGroupElementCount(group.id),
        rig: group.rig === true,
        anim: editor.animOf(gKey),
        group,
        top,
        height: h,
      });
      top += h;
      for (const mk of memberKeys) seen.add(mk);
      if (expanded) {
        if (group.rig === true || hasActivity(gKey)) {
          pushChannels(gKey, group.name, depth + 1, editor.animOf(gKey));
        }
        for (const child of group.children ?? []) pushGroup(child, depth + 1);
        for (const memberTarget of group.members) {
          const mk = editor.animKeyOf({ target: memberTarget, keys: {} });
          if (mk === null) continue;
          if (editor.sceneFilter === 'selected' && !picked.has(mk) && editor.selectedSceneGroupId !== group.id) continue;
          pushObject(mk, depth + 1, true);
        }
      }
    };

    // If focused into a SceneGroup (breadcrumb focus, like Lights tab ⤵), show only that group subtree
    const focusId = editor.sceneFocusPath.at(-1) ?? null;
    const focusedGroup = focusId === null ? undefined : editor.sceneGroupById(focusId);
    if (focusedGroup !== undefined) {
      editor.expandedSceneRows.add(`grp:${focusedGroup.id}`);
      pushGroup(focusedGroup, 0);
      return { lines: out, total: Math.max(0, top - startY) };
    }

    // 1. Scene Groups first (just like LightGroups at top of Lights timeline)
    for (const group of editor.sceneGroups()) pushGroup(group, 0);

    // 2. Ungrouped items based on active filter
    if (editor.sceneFilter === 'all') {
      for (const obj of editor.sceneObjects()) pushObject(`o:${obj.uid}`, 0);
      for (const name of Object.keys(editor.sceneMaterials())) pushObject(`m:${name}`, 0);
      pushObject('f:fog', 0);
      pushObject('p:player', 0);
    }
    if (editor.sceneFilter !== 'selected') {
      for (const anim of editor.sceneAnims()) {
        const key = editor.animKeyOf(anim);
        if (key !== null && !key.startsWith('grp:')) pushObject(key, 0);
      }
      for (const motion of editor.sceneMotions()) {
        const key = editor.animKeyOf({ target: motion.target, keys: {} });
        if (key !== null && !key.startsWith('grp:')) pushObject(key, 0);
      }
    }
    for (const key of editor.envSelection) {
      if (!key.startsWith('grp:') && editor.animTarget(key) !== null) pushObject(key, 0);
    }
    if (editor.envMaterialOpen !== null) pushObject(`m:${editor.envMaterialOpen}`, 0);

    return { lines: out, total: Math.max(0, top - startY) };
  }

  /** Keys of all targets represented by a summary row (an object, or a group + its members). */
  private summaryKeysFor(line: SceneTimelineLine): string[] {
    if (line.kind === 'group' && line.group !== undefined) {
      return [line.key, ...this.editor.sceneGroupKeys(line.group.id)];
    }
    return [line.key];
  }

  private syncSummaryCache() {
    const ver = this.editor.version;
    const selSize = this.editor.animSelection.size;
    if (this.summaryCache.version !== ver || this.summaryCache.selSize !== selSize) {
      this.summaryCache.version = ver;
      this.summaryCache.selSize = selSize;
      this.summaryCache.buckets.clear();
      this.summaryCache.motions.clear();
    }
  }

  /** Collects keyframe beat buckets for a hybrid summary row (cached per editor version). */
  private summaryKeyBuckets(line: SceneTimelineLine): { beat: number; ids: string[]; color: string; selected: boolean }[] {
    this.syncSummaryCache();
    const cached = this.summaryCache.buckets.get(line.key);
    if (cached !== undefined) return cached;
    const editor = this.editor;
    const keys = this.summaryKeysFor(line);
    const buckets = new Map<number, { beat: number; ids: string[]; color: string; selected: boolean }>();
    for (const k of keys) {
      const anim = editor.animOf(k);
      if (anim === undefined) continue;
      for (const part of ALL_PARTS) {
        for (const item of anim.keys[part] ?? []) {
          const rounded = Math.round(item.beat * 1000) / 1000;
          const b = buckets.get(rounded);
          const sel = editor.animSelection.has(item.id);
          if (b === undefined) buckets.set(rounded, { beat: item.beat, ids: [item.id], color: PART_COLOURS[part], selected: sel });
          else {
            b.ids.push(item.id);
            b.selected ||= sel;
          }
        }
      }
    }
    const list = [...buckets.values()].sort((a, b) => a.beat - b.beat);
    this.summaryCache.buckets.set(line.key, list);
    return list;
  }

  /** Collects motions shown on a summary row (cached per editor version). */
  private summaryMotions(line: SceneTimelineLine): { motion: SceneMotion; targetKey: string; partial: boolean }[] {
    this.syncSummaryCache();
    const cached = this.summaryCache.motions.get(line.key);
    if (cached !== undefined) return cached;
    const editor = this.editor;
    const out: { motion: SceneMotion; targetKey: string; partial: boolean }[] = [];
    for (const m of editor.motionsOf(line.key)) out.push({ motion: m, targetKey: line.key, partial: false });
    if (line.kind === 'group' && line.group !== undefined) {
      walkSceneGroups(line.group.children, (child) => {
        const cKey = `grp:${child.id}`;
        for (const m of editor.motionsOf(cKey)) out.push({ motion: m, targetKey: cKey, partial: true });
      });
      for (const mk of editor.sceneGroupKeys(line.group.id)) {
        for (const m of editor.motionsOf(mk)) out.push({ motion: m, targetKey: mk, partial: true });
      }
    }
    this.summaryCache.motions.set(line.key, out);
    return out;
  }

  /** An open line's curves: where its values go up and down (fitted to its keys and its curve). */
  private range(line: SceneTimelineLine): { lo: number; hi: number } {
    const id = this.rowId(line.key, line.part!);
    const frozen = this.frozen.get(id);
    if (frozen !== undefined) return frozen;
    this.lines();
    const known = this.ranges.get(id);
    if (known !== undefined) return known;
    const found = this.measure(line);
    this.ranges.set(id, found);
    return found;
  }

  private measure(line: SceneTimelineLine): { lo: number; hi: number } {
    let lo = Infinity;
    let hi = -Infinity;
    const keys = sortedKeys(line.anim?.keys[line.part!]);
    for (const key of keys)
      for (const value of key.value) {
        lo = Math.min(lo, value);
        hi = Math.max(hi, value);
      }
    const first = keys[0];
    const last = keys[keys.length - 1];
    if (first !== undefined && last !== undefined && last.beat > first.beat)
      for (let n = 0; n <= 80; n++)
        for (const value of animValue(line.anim, line.part!, first.beat + ((last.beat - first.beat) * n) / 80) ?? []) {
          lo = Math.min(lo, value);
          hi = Math.max(hi, value);
        }
    if (!Number.isFinite(lo)) {
      const now = this.editor.shownValue(line.key, line.part!) ?? [0];
      lo = Math.min(...now);
      hi = Math.max(...now);
    }
    if (hi - lo < 1e-6) [lo, hi] = [lo - 1, hi + 1];
    const pad = (hi - lo) * 0.12;
    return { lo: lo - pad, hi: hi + pad };
  }

  private area(line: SceneTimelineLine) {
    return { top: line.top + BAND, bottom: line.top + line.height - 6 };
  }

  private yOf(line: SceneTimelineLine, value: number) {
    const range = this.range(line);
    const { top, bottom } = this.area(line);
    return top + (1 - (value - range.lo) / Math.max(1e-9, range.hi - range.lo)) * (bottom - top);
  }

  private valueOf(line: SceneTimelineLine, y: number) {
    const range = this.range(line);
    const { top, bottom } = this.area(line);
    return range.lo + (1 - (y - top) / Math.max(1, bottom - top)) * (range.hi - range.lo);
  }

  private diamondY(line: SceneTimelineLine) {
    return line.open === true ? line.top + BAND / 2 : line.top + line.height / 2;
  }

  draw(ctx: CanvasRenderingContext2D) {
    const host = this.host;
    ctx.fillStyle = '#14151a';
    ctx.fillRect(0, host.lanesTop, host.width, host.lanesBottom - host.lanesTop);
    const picked = new Set(this.editor.envSelection);
    for (const line of this.lines()) {
      if (line.top + line.height < host.lanesTop || line.top > host.lanesBottom) continue;
      const isGroupPicked = line.kind === 'group' && line.group !== undefined && this.editor.selectedSceneGroupId === line.group.id;
      const isObjPicked = line.kind === 'object' && picked.has(line.key);
      if (line.kind === 'group') ctx.fillStyle = isGroupPicked ? '#24314a' : '#1b1d26';
      else if (line.kind === 'object') ctx.fillStyle = isObjPicked ? '#212b3f' : '#181a21';
      else if (line.kind === 'motions') ctx.fillStyle = '#16171d';
      else ctx.fillStyle = line.open === true ? '#14151b' : '#16181f';
      ctx.fillRect(host.left, line.top, host.width - host.left, line.height - 1);
      // Subtle Lights-style divider line
      ctx.fillStyle = 'rgba(255,255,255,0.04)';
      ctx.fillRect(host.left, line.top + line.height - 1, host.width - host.left, 1);
    }
  }

  drawObjects(ctx: CanvasRenderingContext2D) {
    const host = this.host;
    const lines = this.lines();
    ctx.save();
    ctx.textBaseline = 'middle';
    if (lines.length === 0) {
      ctx.fillStyle = '#8a90a0';
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText(tr('Select an object or create a group (＋ Group / Ctrl+G) to animate it on the timeline'), host.left + 14, host.lanesTop + 26);
      ctx.restore();
      return;
    }
    for (const line of lines) {
      if (line.top + line.height < host.lanesTop || line.top > host.lanesBottom) continue;
      if (line.kind === 'group' || line.kind === 'object') this.drawSummaryRow(ctx, line);
      else if (line.kind === 'part') this.drawPart(ctx, line);
      else if (line.kind === 'motions') this.drawMotions(ctx, line);
    }
    const drag = this.drag;
    if (drag?.kind === 'motion' && drag.moved && drag.dropTargetKey !== drag.originRowKey) {
      const destLine = lines.find((l) => (l.kind === 'group' || l.kind === 'object' || l.kind === 'motions') && l.key === drag.dropTargetKey);
      const srcMotion = this.editor.sceneMotions().find((m) => m.id === drag.id);
      if (destLine !== undefined) {
        const gx0 = host.beatToX(drag.start);
        const gx1 = host.beatToX(drag.end);
        const col = srcMotion !== undefined ? (MOTION_COLOURS[srcMotion.kind] ?? '#a892e6') : '#ffe27a';
        ctx.fillStyle = 'rgba(106,166,255,0.14)';
        ctx.fillRect(host.left, destLine.top, host.width - host.left, destLine.height - 1);
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.roundRect(gx0, destLine.top + 3, Math.max(8, gx1 - gx0), destLine.height - 7, 4);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#ffe27a';
        ctx.lineWidth = 2;
        ctx.stroke();
        if (srcMotion !== undefined && gx1 - gx0 > 36) {
          ctx.fillStyle = '#0d0e12';
          ctx.font = '600 11px system-ui, sans-serif';
          ctx.fillText(`${drag.copy ? '＋ ' : ''}${tr(MOTION_NAMES[srcMotion.kind])}`, Math.max(gx0 + 6, host.left + 6), destLine.top + destLine.height / 2);
        }
      }
    }
    if (drag?.kind === 'paint' && drag.moved) {
      const destLine = lines.find((l) => (l.kind === 'group' || l.kind === 'object' || l.kind === 'motions') && l.key === drag.rowKey);
      if (destLine !== undefined) {
        const a = Math.min(drag.from, drag.to);
        const b = Math.max(drag.from, drag.to);
        const gx0 = host.beatToX(a);
        const gx1 = host.beatToX(Math.max(b, a + host.gridStep()));
        ctx.fillStyle = 'rgba(106, 166, 255, 0.38)';
        ctx.beginPath();
        ctx.roundRect(gx0, destLine.top + 3, Math.max(8, gx1 - gx0), destLine.height - 7, 4);
        ctx.fill();
        ctx.strokeStyle = '#ffe27a';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    if (drag?.kind === 'box') {
      ctx.fillStyle = 'rgba(110,170,255,0.15)';
      ctx.strokeStyle = 'rgba(140,190,255,0.9)';
      const [x, y, w, h] = [Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0)];
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    }
    ctx.restore();
  }

  /** Hybrid summary row (Lights-style clip blocks + Blender Dope Sheet summary diamonds). */
  private drawSummaryRow(ctx: CanvasRenderingContext2D, line: SceneTimelineLine) {
    const host = this.host;
    const editor = this.editor;
    // 1. Keyframe span tint across animated range (Lights-style bar feel)
    const buckets = this.summaryKeyBuckets(line);
    if (buckets.length >= 2) {
      const x0 = host.beatToX(buckets[0]!.beat);
      const x1 = host.beatToX(buckets[buckets.length - 1]!.beat);
      ctx.fillStyle = line.color;
      ctx.globalAlpha = line.kind === 'group' ? 0.14 : 0.16;
      ctx.beginPath();
      ctx.roundRect(x0, line.top + 4, Math.max(4, x1 - x0), line.height - 9, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 2. Motion/clip blocks (Lights-style layered clips + layer focus mode)
    this.drawLayeredMotions(ctx, this.summaryMotions(line), line.top, line.height);

    // 3. Dope Sheet summary diamonds on top
    const dragDelta = this.drag?.kind === 'move' && this.drag.moved ? this.drag.delta : 0;
    const midY = line.top + line.height / 2;
    const size = line.kind === 'group' ? 5.5 : 5;
    let lastDiamondCol = -1e9;
    for (const bucket of buckets) {
      const shifted = bucket.selected && dragDelta !== 0 ? bucket.beat + dragDelta : bucket.beat;
      const x = host.beatToX(shifted);
      if (x < host.left - 10 || x > host.width + 10) continue;
      if (!bucket.selected) {
        const col = Math.floor(x * 0.5);
        if (col === lastDiamondCol) continue;
        lastDiamondCol = col;
      }
      ctx.beginPath();
      ctx.moveTo(x, midY - size);
      ctx.lineTo(x + size, midY);
      ctx.lineTo(x, midY + size);
      ctx.lineTo(x - size, midY);
      ctx.closePath();
      ctx.fillStyle = bucket.selected ? '#ffe27a' : bucket.ids.length > 1 ? '#dce7ff' : bucket.color;
      ctx.fill();
      ctx.lineWidth = bucket.selected ? 1.8 : 1;
      ctx.strokeStyle = bucket.selected ? '#ffffff' : '#0d0e12';
      ctx.stroke();
    }
  }

  /** Computes layer vertical rect & draws dimmed layers behind active layer (matching Lights layer behavior). */
  private drawLayeredMotions(ctx: CanvasRenderingContext2D, items: readonly { motion: SceneMotion; partial: boolean }[], rowTop: number, rowHeight: number) {
    if (items.length === 0) return;
    const editor = this.editor;
    const activeLayer = editor.activeSceneLayer;
    const inner = Math.max(6, rowHeight - 7);
    const layers = [...new Set(items.map((it) => it.motion.layer ?? 0))].sort((a, b) => a - b);
    const sorted = [...items].sort((a, b) => {
      const la = a.motion.layer ?? 0;
      const lb = b.motion.layer ?? 0;
      if (activeLayer !== null) {
        const ad = la !== activeLayer ? 0 : 1;
        const bd = lb !== activeLayer ? 0 : 1;
        if (ad !== bd) return ad - bd;
      }
      return la - lb || a.motion.start - b.motion.start;
    });
    for (const { motion, partial } of sorted) {
      const mLayer = motion.layer ?? 0;
      const dimmed = activeLayer !== null && mLayer !== activeLayer;
      const level = activeLayer !== null && !dimmed ? 0 : layers.indexOf(mLayer);
      const factor = activeLayer !== null && !dimmed ? 1 : SCENE_LAYER_FACTOR[Math.min(level, SCENE_LAYER_FACTOR.length - 1)]!;
      const h = Math.max(6, inner * factor);
      const y = rowTop + 3 + (inner - h);
      this.drawMotionClip(ctx, motion, y, h, partial, editor.motionSelection === motion.id, dimmed);
    }
  }

  /** Renders a Lights-style rounded motion/clip bar with stagger staircase, top sheen, period ticks, layer badge, and live drag preview. */
  private drawMotionClip(ctx: CanvasRenderingContext2D, motion: SceneMotion, y: number, h: number, partial: boolean, chosen: boolean, dimmed = false) {
    const host = this.host;
    const motionDrag = this.drag?.kind === 'motion' && this.drag.id === motion.id && !this.drag.copy ? this.drag : null;
    const movingToOtherRow = motionDrag !== null && motionDrag.moved && motionDrag.dropTargetKey !== motionDrag.originRowKey;
    const mStart = motionDrag !== null && !movingToOtherRow ? motionDrag.start : motion.start;
    const mEnd = motionDrag !== null && !movingToOtherRow ? motionDrag.end : motion.end;
    const x0 = host.beatToX(mStart);
    const x1 = host.beatToX(mEnd);
    const w = Math.max(6, x1 - x0);
    if (x0 + w < host.left || x0 > host.width) return;
    const col = MOTION_COLOURS[motion.kind];
    const dimAlpha = dimmed ? 0.22 : movingToOtherRow ? 0.25 : 1;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x0, y, w, h, 4);
    ctx.fillStyle = col;
    ctx.globalAlpha = (chosen ? 0.82 : partial ? 0.34 : 0.54) * dimAlpha;
    ctx.fill();
    ctx.clip();
    // Subtle top sheen (matches Lights clips)
    ctx.globalAlpha = (partial ? 0.12 : 0.22) * dimAlpha;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x0, y, w, 2);
    // MoGraph stagger staircase preview inside group/array clips (matches Lights effect child lanes!)
    const spread = motion.spread ?? 0;
    const totalDur = Math.max(0.0625, mEnd - mStart);
    if (spread > 0 && w > 24 && h >= 14) {
      const lanes = Math.min(6, Math.max(3, Math.floor((h - 4) / 3)));
      const clamped = Math.min(totalDur * 0.9, spread);
      const laneH = (h - 4) / lanes;
      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = 0.24 * dimAlpha;
      for (let i = 0; i < lanes; i++) {
        const ratio = i / (lanes - 1);
        const sx = host.beatToX(mStart + clamped * ratio);
        const ex = host.beatToX(mStart + clamped * ratio + (totalDur - clamped));
        ctx.fillRect(sx, y + 2 + i * laneH, Math.max(2, ex - sx), Math.max(1.5, laneH - 1));
      }
    }
    // Partial coverage diagonal hatching (like Lights ShownClip.partial on collapsed group)
    if (partial) {
      ctx.globalAlpha = 0.18 * dimAlpha;
      ctx.strokeStyle = '#0b0c10';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let sx = x0 - h; sx < x0 + w + h; sx += 8) {
        ctx.moveTo(sx, y + h);
        ctx.lineTo(sx + h, y);
      }
      ctx.stroke();
    }
    // Period ticks
    if (motion.kind !== 'transform' && motion.kind !== 'visibility' && motion.kind !== 'shake' && motion.kind !== 'audio' && isPeriodic(motion) && motion.period > 0 && motion.period * host.pxPerBeat > 8) {
      ctx.globalAlpha = 0.28 * dimAlpha;
      ctx.fillStyle = '#0b0c10';
      for (let beat = mStart + motion.period; beat < mEnd - 1e-6; beat += motion.period) {
        ctx.fillRect(host.beatToX(beat), y + 2, 1, h - 4);
      }
    }
    // Label (+ layer badge when layer >= 1 and viewing "All")
    if (w > 42 && h >= 11) {
      ctx.globalAlpha = dimAlpha;
      ctx.fillStyle = partial ? '#dfe5f5' : '#0d0e12';
      ctx.font = '600 11px system-ui, sans-serif';
      const suffix = spread > 0 ? ` ≋${String(Math.round(spread * 10) / 10)}` : '';
      const layerTag = (motion.layer ?? 0) >= 1 && this.editor.activeSceneLayer === null ? ` L${String(motion.layer)}` : '';
      ctx.fillText(`${tr(MOTION_NAMES[motion.kind])}${suffix}${layerTag}`, Math.max(x0 + 6, host.left + 6), y + h / 2);
    }
    ctx.restore();
    // Crisp border / selection ring
    ctx.beginPath();
    ctx.roundRect(x0 + 0.5, y + 0.5, w - 1, h - 1, 4);
    ctx.strokeStyle = chosen && !dimmed ? '#ffe27a' : col;
    ctx.lineWidth = chosen && !dimmed ? 2 : 1;
    ctx.globalAlpha = (chosen ? 1 : 0.7) * dimAlpha;
    ctx.stroke();
    ctx.globalAlpha = 1;
    // Alt+drag ghost preview for same-row copy drag
    if (this.drag?.kind === 'motion' && this.drag.id === motion.id && this.drag.copy && this.drag.moved && this.drag.dropTargetKey === this.drag.originRowKey) {
      const gx0 = host.beatToX(this.drag.start);
      const gx1 = host.beatToX(this.drag.end);
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.roundRect(gx0, y, Math.max(6, gx1 - gx0), h, 4);
      ctx.fill();
      ctx.strokeStyle = '#ffe27a';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawPart(ctx: CanvasRenderingContext2D, line: SceneTimelineLine) {
    const host = this.host;
    const editor = this.editor;
    const keys = sortedKeys(line.anim?.keys[line.part!]);
    const colour = PART_COLOURS[line.part!];
    const middle = this.diamondY(line);
    const open = line.open === true;
    for (let at = 0; at + 1 < keys.length; at++) {
      const x0 = host.beatToX(keys[at]!.beat);
      const x1 = host.beatToX(keys[at + 1]!.beat);
      const picked = editor.animSelection.has(keys[at + 1]!.id) && open;
      ctx.globalAlpha = open ? (picked ? 0.14 : 0.06) : 0.35;
      ctx.fillStyle = picked ? '#ffe27a' : colour;
      if (open) ctx.fillRect(x0, this.area(line).top, x1 - x0, this.area(line).bottom - this.area(line).top);
      else ctx.fillRect(x0, middle - 3, x1 - x0, 6);
      ctx.globalAlpha = 1;
      const easing = keys[at + 1]!.easing;
      if (easing !== undefined && easing !== 'easeLinear' && x1 - x0 > 90) {
        ctx.fillStyle = '#c9ccd6';
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(tr(EASINGS.find(([id]) => id === easing)?.[1] ?? easing), x0 + 10, middle);
      }
    }
    const last = keys[keys.length - 1];
    const runs = animRuns(line.anim, line.part!);
    if (last !== undefined && runs > 1 && keys.length > 1) {
      const length = last.beat - keys[0]!.beat;
      const x0 = host.beatToX(last.beat);
      const x1 = host.beatToX(last.beat + length * (runs - 1));
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = colour;
      ctx.fillRect(x0, middle - 3, x1 - x0, 6);
      ctx.globalAlpha = 0.5;
      for (let run = 1; run < runs; run++) ctx.fillRect(host.beatToX(last.beat + length * run) - 1, middle - 6, 2, 12);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#c9ccd6';
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillText(`↻×${String(runs)}`, x0 + 10, middle);
    } else if (last !== undefined && !open) {
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = colour;
      ctx.fillRect(host.beatToX(last.beat), middle - 1, host.width, 2);
      ctx.globalAlpha = 1;
    }
    if (open) this.drawCurves(ctx, line, keys);
    const dragDelta = this.drag?.kind === 'move' && this.drag.moved ? this.drag.delta : 0;
    const size = open ? 5 : 6.5;
    for (const key of keys) {
      const chosen = editor.animSelection.has(key.id);
      const x = host.beatToX(chosen && dragDelta !== 0 ? key.beat + dragDelta : key.beat);
      if (x < host.left - 10 || x > host.width + 10) continue;
      ctx.beginPath();
      ctx.moveTo(x, middle - size);
      ctx.lineTo(x + size, middle);
      ctx.lineTo(x, middle + size);
      ctx.lineTo(x - size, middle);
      ctx.closePath();
      ctx.fillStyle = chosen ? '#ffe27a' : colour;
      ctx.fill();
      ctx.lineWidth = chosen ? 2 : 1;
      ctx.strokeStyle = chosen ? '#ffffff' : '#0d0e12';
      ctx.stroke();
    }
    if (open) {
      ctx.fillStyle = '#2a2c34';
      ctx.fillRect(host.left, line.top + line.height - 2, host.width - host.left, 2);
    }
  }

  private drawCurves(ctx: CanvasRenderingContext2D, line: SceneTimelineLine, keys: AnimKey[]) {
    const host = this.host;
    const editor = this.editor;
    const part = line.part!;
    const size = PART_SIZE[part];
    const { top, bottom } = this.area(line);
    const range = this.range(line);
    if (range.lo < 0 && range.hi > 0) {
      ctx.fillStyle = '#2a2c34';
      ctx.fillRect(host.left, this.yOf(line, 0), host.width - host.left, 1);
    }
    const from = host.xToBeat(host.left);
    const to = host.xToBeat(host.width);
    const step = 3 / Math.max(1e-6, host.pxPerBeat);
    for (let axis = 0; axis < size; axis++) {
      ctx.strokeStyle = size === 1 ? PART_COLOURS[part] : AXIS_COLOURS[axis]!;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let started = false;
      for (let beat = Math.max(from, keys[0]?.beat ?? Infinity); beat <= to + step; beat += step) {
        const value = animValue(line.anim, part, beat);
        if (value === null) continue;
        const [x, y] = [host.beatToX(beat), this.yOf(line, value[axis]!)];
        if (!started) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        started = true;
      }
      ctx.stroke();
      for (const key of keys) {
        const chosen = editor.animSelection.has(key.id);
        ctx.beginPath();
        ctx.arc(host.beatToX(key.beat), this.yOf(line, key.value[axis]!), chosen ? 5 : 4, 0, Math.PI * 2);
        ctx.fillStyle = chosen ? '#ffe27a' : size === 1 ? PART_COLOURS[part] : AXIS_COLOURS[axis]!;
        ctx.fill();
        ctx.strokeStyle = '#0d0e12';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = '#6c7080';
    const round = (value: number) => String(Math.round(value * 100) / 100);
    ctx.fillText(round(range.hi), host.width - 44, top + 6);
    ctx.fillText(round(range.lo), host.width - 44, bottom - 6);
    if (size > 1) {
      const names = part === 'color' ? ['R', 'G', 'B', 'A'] : ['X', 'Y', 'Z'];
      names.forEach((name, axis) => {
        ctx.fillStyle = AXIS_COLOURS[axis]!;
        ctx.fillText(name, host.width - 44 + axis * 10, top + 18);
      });
    }
  }

  private drawMotions(ctx: CanvasRenderingContext2D, line: SceneTimelineLine) {
    const items = this.editor.motionsOf(line.key).map((motion) => ({ motion, partial: false }));
    this.drawLayeredMotions(ctx, items, line.top, line.height);
  }

  private lineAt(y: number): SceneTimelineLine | null {
    if (y < this.host.lanesTop || y > this.host.lanesBottom) return null;
    return this.lines().find((line) => y >= line.top && y < line.top + line.height) ?? null;
  }

  /** Public helper for dropping effect/preset cards onto a Scene timeline row by canvas Y coordinate. */
  dropTargetAt(y: number): string | null {
    const line = this.lineAt(y);
    if (line === null) return null;
    if (line.kind === 'group' || line.kind === 'object' || line.kind === 'motions') {
      const t = this.editor.animTarget(line.key);
      if (t !== null && !t.startsWith('m:') && t !== 'fog' && t !== 'player') return line.key;
    }
    return null;
  }

  private at(x: number, y: number): { line: SceneTimelineLine; key: AnimKey | null; bar: AnimKey | null; axis: number | null } | null {
    const line = this.lineAt(y);
    if (line === null) return null;
    if (line.kind !== 'part') return { line, key: null, bar: null, axis: null };
    const keys = sortedKeys(line.anim?.keys[line.part!]);
    const band = line.open !== true || y < line.top + BAND;
    let key: AnimKey | null = null;
    let axis: number | null = null;
    if (band) key = keys.map((item) => ({ item, far: Math.abs(this.host.beatToX(item.beat) - x) })).filter((item) => item.far <= 8).sort((a, b) => a.far - b.far)[0]?.item ?? null;
    else {
      let best = Infinity;
      for (const item of keys)
        for (let k = 0; k < PART_SIZE[line.part!]; k++) {
          const far = Math.hypot(this.host.beatToX(item.beat) - x, this.yOf(line, item.value[k]!) - y);
          if (far <= 8 && far < best) [best, key, axis] = [far, item, k];
        }
    }
    let bar: AnimKey | null = null;
    if (key === null) for (let at = 0; at + 1 < keys.length; at++) if (x > this.host.beatToX(keys[at]!.beat) && x < this.host.beatToX(keys[at + 1]!.beat)) bar = keys[at + 1]!;
    return { line, key, bar, axis };
  }

  private motionAt(line: SceneTimelineLine, x: number): { motion: SceneMotion; targetKey: string; edge: 'start' | 'end' | 'body' } | null {
    const activeLayer = this.editor.activeSceneLayer;
    const raw = line.kind === 'motions' ? this.editor.motionsOf(line.key).map((motion) => ({ motion, targetKey: line.key })) : this.summaryMotions(line);
    const list = activeLayer === null ? raw : raw.filter((item) => (item.motion.layer ?? 0) === activeLayer);
    // Highest layer wins on overlap
    const ordered = [...list].sort((a, b) => (a.motion.layer ?? 0) - (b.motion.layer ?? 0));
    for (const { motion, targetKey } of ordered.reverse()) {
      const [x0, x1] = [this.host.beatToX(motion.start), this.host.beatToX(motion.end)];
      if (x < x0 - 4 || x > x1 + 4) continue;
      // Scale edge handle width dynamically so even narrow clips have a draggable body in the middle
      const edgeW = Math.min(5, Math.max(2, (x1 - x0) * 0.22));
      return { motion, targetKey, edge: x - x0 <= edgeW ? 'start' : x1 - x <= edgeW ? 'end' : 'body' };
    }
    return null;
  }

  private summaryBucketAt(line: SceneTimelineLine, x: number) {
    return this.summaryKeyBuckets(line).map((bucket) => ({ bucket, far: Math.abs(this.host.beatToX(bucket.beat) - x) })).filter((item) => item.far <= 6).sort((a, b) => a.far - b.far)[0]?.bucket ?? null;
  }

  private edgeAt(y: number): SceneTimelineLine | null {
    return this.lines().find((line) => line.kind === 'part' && line.open === true && Math.abs(y - (line.top + line.height - 1)) <= 3) ?? null;
  }

  cursor(x: number, y: number) {
    if (this.drag !== null) {
      if (this.drag.kind === 'motion') return this.drag.edge === 'body' ? (this.drag.copy ? 'copy' : 'grabbing') : 'ew-resize';
      if (this.drag.kind === 'paint') return 'crosshair';
      if (this.drag.kind === 'move') return 'grabbing';
      if (this.drag.kind === 'resize') return 'ns-resize';
    }
    if (this.edgeAt(y) !== null) return 'ns-resize';
    const line = this.lineAt(y);
    if (line === null) return 'default';
    if (line.kind === 'motions') {
      const found = this.motionAt(line, x);
      return found === null ? (this.editor.sceneTool !== null ? 'crosshair' : 'default') : found.edge === 'body' ? 'grab' : 'ew-resize';
    }
    if (line.kind === 'group' || line.kind === 'object') {
      if (this.summaryBucketAt(line, x) !== null) return 'grab';
      const m = this.motionAt(line, x);
      return m === null ? (this.editor.sceneTool !== null ? 'crosshair' : 'default') : m.edge === 'body' ? 'grab' : 'ew-resize';
    }
    const found = this.at(x, y);
    return found?.key != null ? (found.axis !== null ? 'ns-resize' : 'grab') : found?.bar != null ? 'pointer' : 'default';
  }

  mouseDown(event: MouseEvent, x: number, y: number) {
    if (event.button !== 0) return;
    const editor = this.editor;
    const edge = this.edgeAt(y);
    if (edge !== null) {
      const row = this.rowId(edge.key, edge.part!);
      this.drag = { kind: 'resize', row, y0: y, height0: edge.height };
      return;
    }
    const found = this.at(x, y);
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    if (found === null) {
      this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, additive };
      return;
    }
    const line = found.line;

    // Hybrid summary rows (SceneGroup or collapsed object): summary keyframe diamonds + motion clips
    if (line.kind === 'group' || line.kind === 'object') {
      const bucket = this.summaryBucketAt(line, x);
      if (bucket !== null) {
        const already = bucket.ids.every((id) => editor.animSelection.has(id));
        if (!already) editor.selectAnimKeys(bucket.ids, additive ? 'add' : 'replace');
        if (line.kind === 'group' && line.group !== undefined) editor.selectSceneGroup(line.group.id);
        const origin = new Map<string, number>();
        for (const anim of editor.sceneAnims()) for (const part of ALL_PARTS) for (const key of anim.keys[part] ?? []) if (editor.animSelection.has(key.id)) origin.set(key.id, key.beat);
        this.drag = { kind: 'move', grab: this.host.snapView(this.host.xToBeat(x)), origin, delta: 0, moved: false, id: bucket.ids[0]!, bucketIds: bucket.ids, groupId: line.kind === 'group' ? line.group?.id : undefined, additive };
        return;
      }
      const hit = this.motionAt(line, x);
      if (hit !== null) {
        // Do NOT replace group/object selection yet when dragging body — keeps all other groups visible under "Selected only" filter!
        editor.selectMotion(hit.motion.id);
        this.drag = { kind: 'motion', id: hit.motion.id, edge: hit.edge, grab: this.host.xToBeat(x), start0: hit.motion.start, end0: hit.motion.end, start: hit.motion.start, end: hit.motion.end, moved: false, copy: event.altKey && hit.edge === 'body', targetKey: hit.targetKey, originRowKey: line.key, dropTargetKey: line.key };
        this.host.renderHeaders(true);
        return;
      }
      if (event.detail >= 2) {
        this.summaryMenu(line, x, event.clientX, event.clientY);
        return;
      }
      if (editor.sceneTool !== null && !additive && (line.key.startsWith('grp:') || line.key.startsWith('o:') || line.key.startsWith('g:'))) {
        const from = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
        this.drag = { kind: 'paint', rowKey: line.key, from, to: from, x0: x, moved: false };
        return;
      }
      if (line.kind === 'group' && line.group !== undefined) editor.selectSceneGroup(line.group.id);
      else if (line.key.startsWith('m:')) editor.showMaterial(line.key.slice(2));
      else editor.selectEnv([line.key], additive ? 'toggle' : 'replace');
      this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, additive };
      return;
    }

    if (line.kind === 'motions') {
      const hit = this.motionAt(line, x);
      if (hit === null) {
        editor.selectMotion(null);
        if (event.detail >= 2) {
          this.motionMenu(line, x, event.clientX, event.clientY);
          return;
        }
        if (editor.sceneTool !== null && !additive) {
          const from = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
          this.drag = { kind: 'paint', rowKey: line.key, from, to: from, x0: x, moved: false };
        }
        return;
      }
      editor.selectMotion(hit.motion.id);
      this.drag = { kind: 'motion', id: hit.motion.id, edge: hit.edge, grab: this.host.xToBeat(x), start0: hit.motion.start, end0: hit.motion.end, start: hit.motion.start, end: hit.motion.end, moved: false, copy: event.altKey && hit.edge === 'body', targetKey: line.key, originRowKey: line.key, dropTargetKey: line.key };
      this.host.renderHeaders(true);
      return;
    }

    if (found.key !== null && found.axis !== null) {
      editor.selectAnimKeys([found.key.id]);
      this.frozen.set(this.rowId(line.key, line.part!), this.range(line));
      this.drag = { kind: 'value', id: found.key.id, axis: found.axis, grab: this.host.xToBeat(x), beat0: found.key.beat, moved: false, line: this.rowId(line.key, line.part!) };
      return;
    }
    if (found.key !== null) {
      if (!editor.animSelection.has(found.key.id)) editor.selectAnimKeys([found.key.id], additive ? 'add' : 'replace');
      const origin = new Map<string, number>();
      for (const anim of editor.sceneAnims()) for (const part of ALL_PARTS) for (const key of anim.keys[part] ?? []) if (editor.animSelection.has(key.id)) origin.set(key.id, key.beat);
      this.drag = { kind: 'move', grab: this.host.snapView(this.host.xToBeat(x)), origin, delta: 0, moved: false, id: found.key.id, additive };
      return;
    }
    if (event.detail >= 2) {
      const beat = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
      if (!line.key.startsWith('grp:') && !editor.envSelection.includes(line.key)) editor.selectEnv([line.key]);
      editor.addAnimKeys([line.key], [line.part!], beat);
      editor.seek(beat);
      return;
    }
    if (line.open === true && found.bar !== null && y >= line.top + BAND) {
      editor.selectAnimKeys([found.bar.id]);
      return;
    }
    this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, additive };
  }

  /** Shift held while dragging (set by the timeline). */
  shift = false;

  mouseMove(x: number, y: number): boolean {
    const drag = this.drag;
    const shift = this.shift;
    if (drag === null) return false;
    const editor = this.editor;
    if (drag.kind === 'box') {
      drag.x1 = x;
      drag.y1 = y;
      this.host.redraw();
      return true;
    }
    if (drag.kind === 'resize') {
      const [key, part] = [drag.row.slice(0, drag.row.lastIndexOf('|')), drag.row.slice(drag.row.lastIndexOf('|') + 1) as AnimPart];
      editor.setCurveHeight(key, part, Math.max(50, Math.min(400, drag.height0 + y - drag.y0)));
      this.host.renderHeaders(true);
      this.host.redraw();
      return true;
    }
    if (drag.kind === 'paint') {
      drag.to = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
      if (Math.abs(x - drag.x0) > 4) drag.moved = true;
      this.host.redraw();
      return true;
    }
    if (drag.kind === 'value') {
      const line = this.lines().find((item) => item.kind === 'part' && this.rowId(item.key, item.part!) === drag.line);
      if (line === undefined) return true;
      drag.moved = true;
      const beat = shift ? drag.beat0 : Math.max(0, this.host.snapView(drag.beat0 + this.host.xToBeat(x) - drag.grab));
      const value = this.valueOf(line, y);
      const rounded = Math.round(value * (line.part === 'rotation' ? 10 : 1000)) / (line.part === 'rotation' ? 10 : 1000);
      editor.changeAnimKeys(new Set([drag.id]), (key) => {
        key.beat = beat;
        key.value[drag.axis] = rounded;
      }, 'curve:drag');
      this.host.redraw();
      return true;
    }
    if (drag.kind === 'motion') {
      const beatNow = this.host.xToBeat(x);
      const minLen = Math.max(1 / 64, this.host.gridStep());
      const span = Math.max(minLen, drag.end0 - drag.start0);
      // Allow dragging / Alt+dragging a motion body vertically onto another group, subgroup, or object row
      let nextTarget = drag.dropTargetKey;
      if (drag.edge === 'body') {
        const over = this.lineAt(y);
        if (over !== null && (over.kind === 'group' || over.kind === 'object' || over.kind === 'motions')) {
          const t = editor.animTarget(over.key);
          if (t !== null && !t.startsWith('m:') && t !== 'fog' && t !== 'player') nextTarget = over.key;
        }
      }
      // Snap start/end directly to visible grid (identical to Lights timeline!)
      let nextStart = drag.start0;
      let nextEnd = drag.end0;
      if (drag.edge === 'body') {
        nextStart = Math.max(0, this.host.snapView(drag.start0 + beatNow - drag.grab));
        nextEnd = nextStart + span;
      } else if (drag.edge === 'start') {
        nextStart = Math.max(0, Math.min(drag.end0 - minLen, this.host.snapView(beatNow)));
      } else {
        nextEnd = Math.max(drag.start0 + minLen, this.host.snapView(beatNow));
      }
      const changedTime = Math.abs(nextStart - drag.start0) >= 1e-6 || Math.abs(nextEnd - drag.end0) >= 1e-6;
      const changedRow = nextTarget !== drag.originRowKey;
      if (!drag.moved && !changedTime && !changedRow) return true;
      drag.moved = true;
      drag.dropTargetKey = nextTarget;
      drag.start = nextStart;
      drag.end = nextEnd;
      this.host.redraw();
      return true;
    }
    const shiftBy = this.host.snapView(this.host.xToBeat(x)) - drag.grab;
    if (!drag.moved && Math.abs(shiftBy) < 1e-6) return true;
    drag.moved = true;
    const least = Math.min(...drag.origin.values());
    drag.delta = Math.max(shiftBy, -least);
    this.host.redraw();
    return true;
  }

  mouseUp(_event: MouseEvent) {
    const drag = this.drag;
    this.drag = null;
    if (drag === null) return;
    const editor = this.editor;
    if (drag.kind === 'paint') {
      if (drag.moved && editor.sceneTool !== null) {
        const a = Math.min(drag.from, drag.to);
        const b = Math.max(drag.from, drag.to);
        const end = Math.max(b, a + Math.max(this.host.gridStep(), 0.25));
        editor.applySceneTool(drag.rowKey, a, end);
      } else if (!drag.moved) {
        if (drag.rowKey.startsWith('grp:')) editor.selectSceneGroup(drag.rowKey.slice(4));
        else editor.selectEnv([drag.rowKey]);
      }
      this.host.redraw();
      return;
    }
    if (drag.kind === 'value') {
      this.frozen.clear();
      if (!drag.moved) editor.seek(drag.beat0);
      this.host.redraw();
      return;
    }
    if (drag.kind === 'resize') return;
    if (drag.kind === 'motion') {
      const destKey = drag.dropTargetKey !== drag.originRowKey ? drag.dropTargetKey : drag.targetKey;
      if (!drag.moved) {
        if (drag.targetKey.startsWith('grp:')) editor.selectSceneGroup(drag.targetKey.slice(4));
        else if (!editor.envSelection.includes(drag.targetKey)) editor.selectEnv([drag.targetKey]);
        this.host.renderHeaders(true);
        this.host.redraw();
        return;
      }
      if (drag.copy) {
        editor.copyMotionTo(drag.id, destKey, drag.start);
      } else if (destKey !== drag.targetKey) {
        editor.moveMotionTo(drag.id, destKey, drag.start, drag.end);
      } else {
        editor.changeMotion(drag.id, (motion) => {
          motion.start = drag.start;
          motion.end = drag.end;
        });
      }
      this.host.renderHeaders(true);
      this.host.redraw();
      return;
    }
    if (drag.kind === 'move') {
      if (drag.moved) {
        editor.changeAnimKeys(new Set(drag.origin.keys()), (key) => (key.beat = Math.max(0, Math.round(this.host.snapView(drag.origin.get(key.id)! + drag.delta) * 10000) / 10000)));
        this.host.redraw();
        return;
      }
      const pickIds = drag.bucketIds ?? [drag.id];
      if (drag.additive) editor.selectAnimKeys(pickIds, 'add');
      else editor.selectAnimKeys(pickIds);
      const beat = drag.origin.get(drag.id);
      if (beat !== undefined) editor.seek(beat);
      if (drag.groupId !== undefined) {
        editor.selectSceneGroup(drag.groupId);
      } else {
        for (const anim of editor.sceneAnims()) {
          if (!ALL_PARTS.some((part) => (anim.keys[part] ?? []).some((key) => key.id === drag.id))) continue;
          const key = editor.animKeyOf(anim);
          if (key === null) continue;
          if (key.startsWith('grp:')) editor.selectSceneGroup(key.slice(4));
          else if (!key.startsWith('m:') && !editor.envSelection.includes(key)) editor.selectEnv([key]);
        }
      }
      return;
    }
    const [x0, x1, y0, y1] = [Math.min(drag.x0, drag.x1), Math.max(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.max(drag.y0, drag.y1)];
    if (x1 - x0 < 4 && y1 - y0 < 4) {
      if (!drag.additive) editor.selectAnimKeys([]);
      this.host.redraw();
      return;
    }
    const ids: string[] = [];
    for (const line of this.lines()) {
      if (line.top + line.height < y0 || line.top > y1) continue;
      if (line.kind === 'part') {
        for (const key of line.anim?.keys[line.part!] ?? []) {
          const x = this.host.beatToX(key.beat);
          if (x >= x0 && x <= x1) ids.push(key.id);
        }
      } else if (line.kind === 'object' || line.kind === 'group') {
        for (const bucket of this.summaryKeyBuckets(line)) {
          const x = this.host.beatToX(bucket.beat);
          if (x >= x0 && x <= x1) ids.push(...bucket.ids);
        }
      }
    }
    editor.selectAnimKeys(ids, drag.additive ? 'add' : 'replace');
    this.host.redraw();
  }

  private motionMenu(line: SceneTimelineLine, x: number, clientX: number, clientY: number) {
    const editor = this.editor;
    const beat = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
    const clip = editor.motionClipboardInfo();
    setTimeout(() =>
      showMenu(clientX, clientY, [
        ...(clip !== null
          ? [
              { label: tr('Paste effect here'), hint: 'Ctrl+V', action: () => editor.pasteMotion(line.key, beat, false) },
              { label: tr('Paste effect (beat {0})', Math.round(clip.start * 100) / 100), action: () => editor.pasteMotion(line.key, undefined, true) },
              null,
            ]
          : []),
        { label: tr('＋ Motion from here'), heading: true },
        ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(line.key, kind, beat) })),
      ]),
    );
  }

  private motionClipMenu(motion: SceneMotion, clientX: number, clientY: number) {
    const editor = this.editor;
    const allGroups = editor.allSceneGroupsFlat();
    const copyTargets: { label: string; action: () => void }[] = [
      ...allGroups
        .filter(({ group }) => `grp:${group.id}` !== motion.target)
        .map(({ group, depth }) => ({
          label: `${'  '.repeat(depth)}${depth > 0 ? '↳ ' : ''}${group.name}`,
          action: () => editor.copyMotionTo(motion.id, `grp:${group.id}`),
        })),
      ...editor
        .sceneObjects()
        .filter((obj) => obj.ghost !== true && `o:${obj.uid}` !== motion.target)
        .slice(0, 20)
        .map((obj) => ({
          label: obj.name,
          action: () => editor.copyMotionTo(motion.id, `o:${obj.uid}`),
        })),
    ];
    showMenu(clientX, clientY, [
      { label: tr(MOTION_NAMES[motion.kind]), heading: true },
      { label: tr('⧉ Copy effect'), hint: 'Ctrl+C', action: () => editor.copyMotion(motion.id) },
      { label: tr('Duplicate effect'), action: () => editor.copyMotionTo(motion.id, editor.animKeyOf({ target: motion.target, keys: {} }) ?? motion.target, motion.end) },
      ...(copyTargets.length > 0 ? [null, { label: tr('Copy effect to'), heading: true }, ...copyTargets] : []),
      null,
      ...(isPeriodic(motion) ? [{ label: tr('Turn into keys'), hint: tr('every quarter beat'), action: () => editor.bakeMotion(motion.id) }] : []),
      { label: tr('🗑 Delete motion'), hint: 'Delete', action: () => editor.removeMotion(motion.id) },
    ]);
  }

  private summaryMenu(line: SceneTimelineLine, x: number, clientX: number, clientY: number) {
    const editor = this.editor;
    const beat = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
    const canMotion = line.key.startsWith('o:') || line.key.startsWith('g:') || line.key.startsWith('grp:');
    const parts = editor.partsOfKey(line.key);
    const clip = canMotion ? editor.motionClipboardInfo() : null;
    setTimeout(() =>
      showMenu(clientX, clientY, [
        { label: line.name, heading: true },
        ...(parts.length > 0 ? [{ label: tr('◆ Key all at beat'), action: () => editor.addAnimKeys([line.key], parts.slice(0, 3), beat) }] : []),
        { label: line.expanded ? tr('▴ Collapse channels') : tr('▾ Expand channels'), action: () => editor.toggleSceneRow(line.key) },
        ...(clip !== null
          ? [
              null,
              { label: tr('Paste effect here'), hint: 'Ctrl+V', action: () => editor.pasteMotion(line.key, beat, false) },
              { label: tr('Paste effect (beat {0})', Math.round(clip.start * 100) / 100), action: () => editor.pasteMotion(line.key, undefined, true) },
            ]
          : []),
        ...(canMotion
          ? [
              null,
              { label: tr('＋ Motion from here'), heading: true },
              ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(line.key, kind, beat) })),
            ]
          : []),
      ]),
    );
  }

  contextMenu(x: number, y: number, clientX: number, clientY: number) {
    const editor = this.editor;
    const line = this.lineAt(y);
    if (line === null) return;
    if (line.kind === 'group' || line.kind === 'object') {
      const hit = this.motionAt(line, x);
      if (hit !== null) {
        editor.selectMotion(hit.motion.id);
        this.motionClipMenu(hit.motion, clientX, clientY);
        return;
      }
      this.summaryMenu(line, x, clientX, clientY);
      return;
    }
    if (line.kind === 'motions') {
      const hit = this.motionAt(line, x);
      if (hit === null) return this.motionMenu(line, x, clientX, clientY);
      editor.selectMotion(hit.motion.id);
      this.motionClipMenu(hit.motion, clientX, clientY);
      return;
    }
    const found = this.at(x, y);
    if (found === null || found.line.kind !== 'part') return;
    const part = found.line.part!;
    const anim = found.line.anim;
    const key = found.key ?? found.bar;
    const curveItems = [
      { label: `${found.line.open === true ? '● ' : ''}${tr('〰 Curves in the row')}`, hint: tr('▸ on the left'), action: () => editor.toggleCurve(found.line.key, part) },
      ...(part !== 'rotation' && anim !== undefined ? [{ label: `${anim.spline?.[part] === true ? '● ' : ''}${tr('Smooth curve through the keys')}`, action: () => editor.setAnimSpline(anim.target, part, anim.spline?.[part] !== true) }] : []),
    ];
    if (key === null) {
      const beat = Math.max(0, this.host.snapView(this.host.xToBeat(x)));
      showMenu(clientX, clientY, [
        { label: '◆ Key here', action: () => editor.addAnimKeys([found.line.key], [part], beat) },
        { label: 'Paste keys here', hint: 'Ctrl+V', action: () => {
          editor.seek(beat);
          editor.pasteAnimKeys();
        } },
        null,
        ...curveItems,
      ]);
      return;
    }
    if (found.key !== null && !editor.animSelection.has(key.id)) editor.selectAnimKeys([key.id]);
    const ids = found.key !== null ? new Set(editor.animSelection) : new Set([key.id]);
    showMenu(clientX, clientY, [
      ...curveItems,
      null,
      { label: 'How it arrives at the key', heading: true },
      ...EASINGS.map(([id, name]) => ({ label: `${(key.easing ?? 'easeLinear') === id ? '● ' : ''}${tr(name)}`, action: () => editor.changeAnimKeys(ids, (item) => (id === 'easeLinear' ? delete item.easing : (item.easing = id))) })),
      null,
      { label: 'How many times in a row', heading: true },
      ...[1, 2, 4, 8, 16].map((runs) => ({ label: `${animRuns(anim, part) === runs ? '● ' : ''}${runs === 1 ? tr('Once') : `↻ ×${String(runs)}`}`, action: () => anim !== undefined && editor.setAnimRuns(anim.target, part, runs) })),
      null,
      ...(found.key !== null ? [{ label: '⧉ Copy keys', hint: 'Ctrl+C', action: () => void editor.copyAnimKeys() }] : []),
      ...(found.key !== null ? [{ label: '🗑 Delete keys', hint: 'Delete', action: () => editor.removeAnimKeys(ids) }] : []),
    ]);
  }

  wheel(_event: WheelEvent, _x: number, _y: number): boolean {
    // Timeline's own Shift+wheel / header-wheel / scrollbar handles scrolling cleanly for Scene too!
    return false;
  }

  leave() {}
}
