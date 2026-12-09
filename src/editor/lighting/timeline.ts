// SPDX-License-Identifier: GPL-2.0-only
import { adjustDialog, selectByDialog } from './adjust-dialog';
import { noteSelectDialog } from '../notes/note-select-dialog';
import { soundDialog } from '../audio/sound-dialog';
import { ringStepsDialog } from './ring-steps-dialog';
import { laserDialog, lastLaserMove } from './laser-dialog';
import { ringGlitchDialog } from './ring-glitch-dialog';
import { BPM_EVENT_TYPE, isLightRow, RING_EVENT_TYPE, ZOOM_EVENT_TYPE, type Editor, type Row, type ShownClip, type SortKey } from '../editor';
import type { Effect } from './effects';
import { ask, showMenu, showPanel, type MenuItem } from '../ui/menu';
import { setGroupSync } from './presets';
import { cloneClip, findGroup, groupLights, lightKey, newId, type ClipColor, type LightClip, type RawEvent } from '../model';
import { classicGroupName, groupHue, lightGroupName, otherEventName } from '../map/names';
import { tr } from '../i18n';
import { chromaMoveBeats, fitRingBlock, isBarRing, isLasers, isSingleRing, isTurn, isZoom, laserBlockMove, newLaserBlock, newPose, newRingBlock, newZoomBlock, placeRingTemplate, poseBase, ringDelay, type RingBlock, type RingPose } from './rings';
import { buildLightRowDrag, clampLightRowShift, type LightRowDragPlan } from './light-id-move';
import { ringSpeedFor } from '../../engine/core/lighting/ring-motion';
import { isGridWheel, isZoomWheel, settings } from '../ui/settings';
import { GRIDS, nextGrid } from '../ui/grids';
import { layerDrum } from '../ui/layer-drum';
import { AnimLanes, MOTION_NAMES, type AnimHost, type SceneTimelineLine } from '../scene/anim-lanes';
import { MOTION_KINDS } from '../scene/env-anim';
import { AXIS_NAMES, BoxGroupLanes, KIND_NAMES } from './box-group-lanes';
import { colorBlockClips } from './box-group-clips';
import { splitGroupName, stackBlocks, type BoxGroupBlock, type BoxGroupKind, type BoxGroupRow, type GroupNameParts } from './box-groups';
import { renderBoxBlockPanel } from './box-group-inspector';
import { PreviewBoxGroups } from './box-group-view';
import { ACTIVE_TAB_ID, BASIC_TAB_ID, GlsTabsBar } from './gls-tabs-bar';
import { addLaneToGlsTab, allLanesForGroup, prettyGlsGroupName, removeLaneFromGlsTab, sameGlsLane } from './gls-tabs';
import { NotesLanes, type LaneHost } from '../notes/notes-timeline';
import { bandOfHz, DEFAULT_LOOK, paintSpectrogram, type Spectrogram, type SpectrogramLook } from '../audio/spectrogram';
import { drawTimelineEffectChild, timelineClipColor } from './timeline-effect-clips';

/**
 * The timeline: a ruler, the rows (each light group, opened up into its lights on request, and the
 * other events), the song's spectrogram at the bottom. Light clips are rectangles from their start
 * to their end — the colour they light, a ramp where they fade in or out, a bright edge for a
 * flash; a clip on a higher layer is drawn over the ones under it but lower, so they still show
 * above it. A clip for only some lights of a group shows striped on the group's row.
 *
 * Mouse: drag on an empty spot of a row to draw a clip; drag a clip to move it, its edges to
 * resize; Shift/Ctrl+drag on an empty spot selects a box; Alt+drag copies; right click deletes (on
 * something picked: a menu — mirror, copy…).
 * Wheel: through time; Alt/Shift+wheel (or the wheel over the row names): through the rows;
 * Ctrl+wheel: zoom.
 *
 * Row names: ▸ opens a group up; a click picks lights (Ctrl adds, Shift a range) — for grouping
 * them (Ctrl+G) — right click: what can be done with it; the lights and subgroups of a group of the
 * user's can be dragged into another order.
 */

const RULER_H = 30;
/** The row scrollbar, left of the rows. */
const GUTTER = 14;
/** The song overview under the spectrogram. */
const NAV_H = 26;
/** How tall the spectrogram's name area must be for the grid and speed to stand in it. */
const PLAY_ROOM = 74;
/** The grids offered (beats; 0: none) — down to 1/64, triplets too. */
export { GRIDS } from '../ui/grids';

export { nextGrid } from '../ui/grids';

/** The playback speed's range. */
export const MIN_RATE = 0.1;
export const MAX_RATE = 2;
/** Grips at the ends of a scrollbar's thumb (dragged: zoom). */
const GRIP = 7;
const GROUP_H = 28;
const LIGHT_H = 20;
const RAW_H = 22;
/** A group of the game's own lighting (GLS): its blocks drawn as effects are, with room for the lanes of its elements. */
const BOX_H = 34;
const EDGE_PX = 6;

const baseRowHeight = (row: Row) => (row.kind === 'box' ? (row.element === null ? BOX_H : LIGHT_H) : row.kind === 'group' || row.kind === 'custom' || row.kind === 'poses' || (row.kind === 'raw' && (row.type === 8 || row.type === 9 || row.type === 12 || row.type === 13)) ? GROUP_H : row.kind === 'light' ? LIGHT_H : RAW_H);

/** A colour per user group (from its name). */
export function customHue(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 3600;
  return (hash * 7) % 360;
}

const SORTS: [SortKey, string][] = [
  ['id', 'by light ID'],
  ['x', 'left to right'],
  ['y', 'bottom to top'],
  ['z', 'near to far'],
  ['angle', 'in a circle (clockwise from the top)'],
  ['reverse', 'reverse order'],
];
const LAYER_FACTOR = [1, 0.8, 0.64, 0.52, 0.44];

/** Where a dragged effect and its events were. */
interface EffectOrigin {
  start: number;
  end: number;
  children: Map<string, { start: number; end: number }>;
  target: Pick<Effect, 'target' | 'type' | 'ids'>;
}

type Drag =
  /** Drawing a new event: it is made only when the mouse has moved (a click alone makes nothing). */
  | { kind: 'create'; row: Row; from: number; to: number; x0: number; moved: boolean }
  | { kind: 'move'; origin: Map<string, LightClip>; rawOrigin: Map<string, { beat: number; type: number }>; effectOrigin: Map<string, EffectOrigin>; blockOrigin: Map<string, { start: number; end: number; sides?: 'left' | 'right' | 'both' }>; grabBeat: number; anchor: number; moved: boolean; rowKey: string; lightDrag: LightRowDragPlan | null; rowShift: number }
  | { kind: 'resize'; edge: 'start' | 'end'; origin: Map<string, { start: number; end: number }>; effectOrigin: Map<string, EffectOrigin>; blockOrigin: Map<string, { start: number; end: number; poses: Map<string, number> }>; anchor: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: 'seek' }
  /** The notes side: the song swiped under its fixed cursor (a click alone: the song goes there). */
  | { kind: 'swipe'; x0: number; beat0: number; clickBeat: number; moved: boolean }
  | { kind: 'scroll'; grabY: number; scrollY: number }
  | { kind: 'rowZoom'; edge: 'top' | 'bottom'; grabY: number; thumb: number; scale: number; scrollY: number }
  | { kind: 'nav'; part: 'body' | 'left' | 'right'; grabX: number; viewStart: number; pxPerBeat: number }
  | { kind: 'spectro'; grabY: number; height: number }
  | { kind: 'range'; from: number }
  | { kind: 'bookmark'; id: string; grab: number; origin: number; moved: boolean }
  /** The end of a ring event's bar dragged: its move's length (a pose's time, a spin's or the lasers'
   *  block's end) — or, a Chroma event's, its speed. */
  | { kind: 'barEnd'; blockId: string | null; rawId: string | null; origin: number; to: number }
  /** A ring or zoom pose's mark on its events' row moved along (the pose with it). */
  | { kind: 'pose'; blockId: string; poseId: string; origin: number; to: number; grab: number; moved: boolean }
  /** Dragging one or more native GLS blocks horizontally along the timeline. */
  | { kind: 'glsMove'; ids: string[]; grabBeat: number; delta: number; x0: number; moved: boolean }
  /** Dragging on empty space of a GLS row to paint a simple clip (color) or motion/FX card (rot/trans/fx). */
  | { kind: 'glsCreate'; row: Extract<Row, { kind: 'box' }>; from: number; to: number; x0: number; moved: boolean };

/** The edge between the rows and the spectrogram is grabbed within this many pixels of it. */
const SPECTRO_GRIP = 4;
const LOOK_KEY = 'chroeditor.spectrogram';

function loadLook(): SpectrogramLook {
  try {
    const saved = JSON.parse(localStorage.getItem(LOOK_KEY) ?? 'null') as Partial<SpectrogramLook> | null;
    return { ...DEFAULT_LOOK, ...(saved ?? {}) };
  } catch {
    return { ...DEFAULT_LOOK };
  }
}

/** Hz as people write it. */
function hzLabel(hz: number) {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1).replace(/\.0$/u, '')} kHz` : `${String(Math.round(hz))} Hz`;
}

/** The rows of ring events (the turns, the zoom, the lasers' speeds): Lumatic's events on them too. */
const isRingRow = (type: number) => type === RING_EVENT_TYPE || type === ZOOM_EVENT_TYPE || type === 12 || type === 13;

/** How far before the song's start the timeline goes (px). */
const LEAD_PX = 14;

export class Timeline {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly headers: HTMLElement;
  /** Map beat at the left edge (no further left than a few pixels before the song's start), pixels
   *  per beat, rows scrolled by. */
  private start = -1;
  get viewStart() {
    // (the notes side keeps its cursor a quarter of the way in, before the song's start too)
    return this.notesMode ? this.start : Math.max(this.start, -LEAD_PX / this.pxPerBeat);
  }
  set viewStart(beat: number) {
    this.start = Math.max(beat, -LEAD_PX / this.pxPerBeat);
  }
  pxPerBeat = 60;
  scrollY = 0;
  /** How tall the rows are (1: normal). */
  rowScale = 1;
  private fillSpace = false;
  private savedRowScale = 1;
  private drag: Drag | null = null;
  private needsDraw = true;
  private hover: { x: number; y: number } | null = null;
  /** The wheel turned so far towards the next grid step (the wheel moving the song cursor). */
  private cursorWheel = 0;
  private followPlayhead = true;
  private headerKey = '';
  /** How the spectrogram is shown (kept between sessions). */
  look: SpectrogramLook = loadLook();
  /** The look each spectrogram was last painted with. */
  private painted = new WeakMap<Spectrogram, string>();

  /** The notes side's lanes (drawn in place of the rows when the notes side is open). */
  readonly lanes: NotesLanes;

  /** The scene side's animation lines (drawn in place of the rows when the Scene side is open). */
  readonly anim: AnimLanes;

  private get notesMode() {
    return this.editor.tab === 'notes';
  }

  private get animMode() {
    return this.editor.envMode && !this.notesMode;
  }

  /** The map's own light groups (GLS) shown in place of the rows, on the lights' tab (colour) or the
   *  scene's (turning, moving, FX): switched on by a button in the row names' heading. */
  boxView = false;

  private boxSource: PreviewBoxGroups | null = null;
  private boxLanes: { light: BoxGroupLanes; scene: BoxGroupLanes } | null = null;
  readonly glsTabsBar: GlsTabsBar | null = null;

  private get boxMode() {
    return this.boxView && this.animMode;
  }

  /** Scene animation mode using Lights-style #track-headers and shared vertical scrollbar. */
  private get animTree() {
    return this.animMode && !this.boxMode;
  }

  /** The groups' lanes for the tab that is open (made when first asked for: the 3D view is there by then). */
  private get boxes(): BoxGroupLanes {
    if (this.boxLanes === null) {
      this.boxLanes = { light: new BoxGroupLanes(this.laneHost, this.boxData, 'light'), scene: new BoxGroupLanes(this.laneHost, this.boxData, 'scene') };
    }
    return this.animMode ? this.boxLanes.scene : this.boxLanes.light;
  }

  /** What's drawn in place of the rows (null: the lights' rows are). */
  private get alt(): NotesLanes | AnimLanes | BoxGroupLanes | null {
    return this.notesMode ? this.lanes : this.boxMode ? this.boxes : this.animMode ? this.anim : null;
  }

  /** The switch between the rows (or the scene's animation) and the map's own light groups. */
  private boxToggle() {
    const button = document.createElement('button');
    button.className = 'th-tool';
    button.textContent = this.boxView ? '◂ Rows' : 'GLS groups';
    button.title = this.boxView ? 'Back to rows' : 'Game light groups (GLS): map blocks grouped by environment. Read-only';
    button.addEventListener('click', () => {
      this.boxView = !this.boxView;
      this.scrollY = 0;
      this.renderHeaders(true);
    });
    return button;
  }

  private laneHost!: LaneHost;

  // ----- the game's own light groups (GLS) as rows of the lights' tab -------------------------------------

  /** The groups opened up into their elements. */
  private boxOpen = new Set<number>();
  /** The categories of groups opened up into their groups ("Top Cones" → Local Left, …). */
  private boxCats = new Set<string>();
  private boxCache: { key: string; rows: Row[] } | null = null;
  private boxMerged: { base: Row[]; box: Row[]; length: number; rows: Row[] } | null = null;
  /** Each group row's blocks in strips (overlapping ones don't hide each other). */
  private boxStacks = new Map<string, Map<string, { index: number; of: number }>>();
  /** A block's clips (and, for an element's row, that element's), and where it ends: for this version of the map's groups. */
  private boxClipCache = new Map<string, LightClip[]>();
  private boxEnds = new Map<string, number>();
  private boxClipVersion = -1;
  private seenBoxVersion = -1;

  private get boxData(): PreviewBoxGroups {
    if (this.boxSource === null) {
      this.boxSource = new PreviewBoxGroups(
        this.editor.preview,
        (beat) => this.editor.seek(beat),
        () => ({ base: this.editor.glsBase, delta: this.editor.glsDelta(), chromaGls: this.editor.glsChromaEnabled() }),
      );
      this.boxSource.onPick = (id) => this.inspectBox(id);
    }
    return this.boxSource;
  }

  private static compactKindBadge(kind: BoxGroupKind, axis?: number): string {
    if (kind === 'color') return '';
    const ax = axis !== undefined ? ` ${AXIS_NAMES[axis] ?? String(axis)}` : '';
    if (kind === 'rotation') return ` · ↻${ax}`;
    if (kind === 'translation') return ` · ↕${ax}`;
    return ' · FX';
  }
  /** The game's name of a group, with its words spaced ("TopConesLocalLeft" → "Top Cones Local Left"). */
  private static prettyGroupName(name: string) {
    return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  }

  /** A GLS group's row (and, opened up, one per element): its label from the game's name, its blocks in strips. */
  private boxGroupRow(
    row: BoxGroupRow,
    blocks: BoxGroupBlock[],
    label: string,
    depth: number,
    boxKind: BoxGroupKind = 'color',
    boxAxis?: number,
  ): Row[] {
    const id = `box:${String(row.group)}:${boxKind}:${boxAxis === undefined ? '' : String(boxAxis)}`;
    const canExpand = boxKind === 'color' && row.count > 0;
    const expanded = canExpand && this.boxOpen.has(row.group);
    const shared = { group: row.group, count: row.count, missing: row.missing, blocks, boxKind, ...(boxAxis !== undefined ? { boxAxis } : {}) };
    const out: Row[] = [{ kind: 'box', key: id, label, expanded, element: null, depth, ...shared }];
    this.boxStacks.set(id, stackBlocks(blocks));
    if (expanded) for (let element = 0; element < row.count; element++) out.push({ kind: 'box', key: `${id}:${String(element)}`, label: `Element ${String(element + 1)}`, expanded: false, element, depth: depth + 1, ...shared });
    return out;
  }

  /** A map block picked on a GLS row (or let go): editable properties + "How it's written" JSON in the inspector. */
  private inspectBox(id: string | null) {
    const editor = this.editor;
    if (id === null || editor.glsInspect?.box === true) {
      if (editor.glsInspect?.box === true) {
        editor.glsInspect = null;
        editor.emit('selection');
      }
      if (id === null) return;
    }
    const block = this.boxData.blocks().find((item) => item.id === id);
    if (block === undefined) return;
    const row = this.boxData.rows().find((item) => item.group === block.group);
    const label = row === undefined ? `Group ${String(block.group)}` : Timeline.prettyGroupName(row.name !== '' ? row.name : `Group ${String(block.group)}`);
    editor.glsInspect = { box: true, render: (root) => renderBoxBlockPanel(root, block, label, row?.count ?? 0, editor) };
    editor.emit('selection');
  }

  /** Opens the native GLS block editor for any GLS block (promoting simple clips / motion cards if needed). */
  private openNativeGlsBlock(id: string) {
    const editor = this.editor;
    if (id.startsWith('sclip:')) {
      const promoted = editor.promoteGlsSimpleClip(id.slice('sclip:'.length));
      if (promoted !== null) editor.nativeGlsEditorHook?.(promoted.id);
      return;
    }
    if (id.startsWith('mcard:')) {
      const promoted = editor.promoteGlsMotionCard(id.slice('mcard:'.length));
      if (promoted !== null) editor.nativeGlsEditorHook?.(promoted.id);
      return;
    }
    editor.nativeGlsEditorHook?.(id);
  }

  /** Every row the timeline shows: on GLS environments uses the active editable GLS tab (including empty lanes and mixed kinds); on classic environments preserves the classic rows. */
  private allRows(): Row[] {
    const editor = this.editor;
    if (this.notesMode || this.animMode || editor.project === null) return editor.rows;

    if (editor.isGlsEnvironment()) {
      const activeTabId = editor.activeGlsTabId('light');
      if (activeTabId === BASIC_TAB_ID) {
        return editor.rows.filter((row) => row.kind === 'raw');
      }
      const tabs = editor.glsTabs('light');
      const activeTab = tabs.find((t) => t.id === activeTabId);
      const tabSig = activeTab === undefined ? activeTabId : `${activeTab.id}:${activeTab.lanes.map((l) => `${String(l.group)}.${l.kind}.${String(l.axis ?? '')}`).join(',')}`;
      const key = `gls|${String(editor.preview.boxGroupsVersion)}|${tabSig}|${[...this.boxOpen].join(',')}|${[...this.boxCats].join(',')}`;
      if (this.boxCache?.key !== key) {
        this.boxStacks.clear();
        const boxRowsByGroup = new Map(this.boxData.rows().map((r) => [r.group, r]));
        const groupsById = new Map(editor.glsGroups().map((g) => [g.id, g]));
        const rows: Row[] = [];

        if (activeTabId === ACTIVE_TAB_ID || activeTab === undefined) {
          for (const row of this.boxData.rows()) {
            for (const lane of row.lanes) {
              if (lane.blocks.length === 0) continue;
              const baseName = row.name !== '' ? Timeline.prettyGroupName(row.name) : `Group ${String(row.group)}`;
              const kindSuffix = Timeline.compactKindBadge(lane.kind, lane.axis);
              rows.push(...this.boxGroupRow(row, lane.blocks, `${baseName}${kindSuffix}${row.missing ? ' (missing)' : ''}`, 0, lane.kind, lane.axis));
            }
          }
        } else {
          for (const laneRef of activeTab.lanes) {
            const boxRow = boxRowsByGroup.get(laneRef.group);
            const desc = groupsById.get(laneRef.group);
            const resolvedRow: BoxGroupRow = boxRow ?? {
              group: laneRef.group,
              name: desc?.name ?? `Group ${String(laneRef.group)}`,
              count: desc?.count ?? 0,
              missing: desc === undefined,
              lanes: [],
            };
            const matching = resolvedRow.lanes.find((l) => l.kind === laneRef.kind && (l.axis ?? -1) === (laneRef.axis ?? -1));
            const blocks = matching?.blocks ?? [];
            const baseName = prettyGlsGroupName(resolvedRow.name, resolvedRow.group);
            const kindSuffix = Timeline.compactKindBadge(laneRef.kind, laneRef.axis);
            rows.push(...this.boxGroupRow(resolvedRow, blocks, `${baseName}${kindSuffix}${resolvedRow.missing ? ' (missing)' : ''}`, 0, laneRef.kind, laneRef.axis));
          }
        }
        this.boxCache = { key, rows };
      }
      return this.boxCache.rows;
    }

    const key = `${String(editor.preview.boxGroupsVersion)}|${[...this.boxOpen].join(',')}|${[...this.boxCats].join(',')}`;
    if (this.boxCache?.key !== key) {
      this.boxStacks.clear();
      interface flatRow {
        row: BoxGroupRow;
        blocks: BoxGroupBlock[];
        parts: GroupNameParts | null;
      }
      const flat: flatRow[] = [];
      for (const row of this.boxData.rows()) {
        const blocks: BoxGroupBlock[] = [];
        for (const lane of row.lanes) if (lane.kind === 'color') blocks.push(...lane.blocks);
        if (blocks.length === 0) continue;
        flat.push({ row, blocks, parts: row.name === '' ? null : splitGroupName(row.name) });
      }
      const categories = new Map<string, flatRow[]>();
      for (const item of flat) {
        if (item.parts === null) continue;
        const siblings = categories.get(item.parts.base) ?? [];
        siblings.push(item);
        categories.set(item.parts.base, siblings);
      }
      const rows: Row[] = [];
      const placed = new Set<flatRow>();
      for (const item of flat) {
        if (placed.has(item)) continue;
        const siblings = item.parts === null ? undefined : categories.get(item.parts.base);
        if (item.parts === null || siblings === undefined || siblings.length < 2) {
          const name = item.row.name !== '' ? Timeline.prettyGroupName(item.row.name) : `Group ${String(item.row.group)}`;
          rows.push(...this.boxGroupRow(item.row, item.blocks, `${name}${item.row.missing ? ' (not in the environment)' : ''}`, 0));
          placed.add(item);
          continue;
        }
        const open = this.boxCats.has(item.parts.base);
        rows.push({ kind: 'box', key: `boxcat:${item.parts.base}`, group: -1, label: item.parts.base, count: siblings.length, missing: false, blocks: [], expanded: open, element: null, depth: 0, category: true });
        for (const sibling of siblings) placed.add(sibling);
        if (open) for (const sibling of siblings) rows.push(...this.boxGroupRow(sibling.row, sibling.blocks, `${sibling.parts!.sub}${sibling.row.missing ? ' (not in the environment)' : ''}`, 1));
      }
      this.boxCache = { key, rows };
    }
    const merged = this.boxMerged;
    if (merged === null || merged.base !== editor.rows || merged.length !== editor.rows.length || merged.box !== this.boxCache.rows) {
      let tail = editor.rows.length;
      while (tail > 0 && (editor.rows[tail - 1]!.kind === 'raw' || editor.rows[tail - 1]!.kind === 'poses')) tail--;
      this.boxMerged = { base: editor.rows, length: editor.rows.length, box: this.boxCache.rows, rows: [...editor.rows.slice(0, tail), ...this.boxCache.rows, ...editor.rows.slice(tail)] };
    }
    return this.boxMerged!.rows;
  }

  /** Offscreen sketches of detailed GLS colour blocks (w >= 16), cleared on boxGroupsVersion change. */
  private readonly boxPictures = new Map<string, { key: string; canvas: HTMLCanvasElement }>();
  /** Sorted block index with prefixMaxEnd for O(log N) horizontal range culling on GLS rows. */
  private boxRowIndexCache = new WeakMap<readonly BoxGroupBlock[], { sorted: readonly BoxGroupBlock[]; ends: Float64Array; prefixMaxEnd: Float64Array }>();

  /** A GLS colour block's clips — or those of one of its elements. */
  private boxClips(block: BoxGroupBlock, count: number, element: number | null): LightClip[] {
    const version = this.editor.preview.boxGroupsVersion;
    if (version !== this.boxClipVersion) {
      this.boxClipCache.clear();
      this.boxEnds.clear();
      this.boxPictures.clear();
      this.boxRowIndexCache = new WeakMap();
      this.boxClipVersion = version;
    }
    let all = this.boxClipCache.get(block.id);
    if (all === undefined) {
      all = colorBlockClips(block, count);
      this.boxClipCache.set(block.id, all);
    }
    if (element === null) return all;
    const key = `${block.id}|${String(element)}`;
    let own = this.boxClipCache.get(key);
    if (own === undefined) {
      own = all.filter((clip) => clip.slot === element).map((clip) => ({ ...clip, slot: 0 }));
      this.boxClipCache.set(key, own);
    }
    return own;
  }

  /** Where a block ends on the song: its last event on any element, and what lasts after it. */
  private boxEnd(block: BoxGroupBlock, count: number): number {
    let end = this.boxEnds.get(block.id);
    if (end === undefined) {
      end = block.beat + block.length;
      for (const clip of this.boxClips(block, count, null)) end = Math.max(end, clip.end);
      this.boxEnds.set(block.id, end);
    }
    return end;
  }

  private boxRowIndex(row: Extract<Row, { kind: 'box' }>) {
    const version = this.editor.preview.boxGroupsVersion;
    if (version !== this.boxClipVersion) {
      this.boxClipCache.clear();
      this.boxEnds.clear();
      this.boxPictures.clear();
      this.boxRowIndexCache = new WeakMap();
      this.boxClipVersion = version;
    }
    let idx = this.boxRowIndexCache.get(row.blocks);
    if (idx === undefined) {
      let alreadySorted = true;
      for (let i = 1; i < row.blocks.length; i++) {
        if (row.blocks[i]!.beat < row.blocks[i - 1]!.beat) {
          alreadySorted = false;
          break;
        }
      }
      const sorted = alreadySorted ? row.blocks : [...row.blocks].sort((a, b) => a.beat - b.beat);
      const n = sorted.length;
      const ends = new Float64Array(n);
      const prefixMaxEnd = new Float64Array(n);
      let maxEnd = -Infinity;
      for (let i = 0; i < n; i++) {
        const end = this.boxEnd(sorted[i]!, row.count);
        ends[i] = end;
        if (end > maxEnd) maxEnd = end;
        prefixMaxEnd[i] = maxEnd;
      }
      idx = { sorted, ends, prefixMaxEnd };
      this.boxRowIndexCache.set(row.blocks, idx);
    }
    return idx;
  }

  /** A GLS group's row: O(log N) binary-searched range culling, pixel-column dedup when zoomed out, and offscreen sketch caching when zoomed in. */
  private drawBoxRow(row: Extract<Row, { kind: 'box' }>, top: number, height: number) {
    const { sorted, ends, prefixMaxEnd } = this.boxRowIndex(row);
    const n = sorted.length;
    if (n === 0) return;
    const stacks = this.boxStacks.get(row.key);
    const from = this.xToBeat(GUTTER);
    const to = this.xToBeat(this.width);
    // Binary search for first index i where prefixMaxEnd[i] >= from
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (prefixMaxEnd[mid]! < from) lo = mid + 1;
      else hi = mid;
    }
    const pickedId = this.boxData.picked();
    const glsSel = this.editor.glsSelected;
    const glsMoveDelta = this.drag?.kind === 'glsMove' && this.drag.moved ? this.drag.delta : 0;
    const glsMovingIds = this.drag?.kind === 'glsMove' && this.drag.moved ? new Set(this.drag.ids) : null;
    const pxPerBeat = this.pxPerBeat;
    const tinyCols = new Map<number, number>();
    for (let i = lo; i < n; i++) {
      const block = sorted[i]!;
      const shift = glsMovingIds?.has(block.id) ? glsMoveDelta : 0;
      const startBeat = Math.max(0, block.beat + shift);
      if (startBeat > to && shift === 0) break;
      const end = Math.max(startBeat, ends[i]! + shift);
      if (end < from) continue;
      const lane = row.element === null ? (stacks?.get(block.id) ?? { index: 0, of: 1 }) : { index: 0, of: 1 };
      const x = this.beatToX(startBeat);
      const w = Math.max(4, (end - startBeat) * pxPerBeat);
      const y = top + (height * lane.index) / lane.of + 2;
      const h = height / lane.of - 4;
      const picked = pickedId === block.id || glsSel.has(block.id);
      if (w < 4 && !picked) {
        const col = Math.floor(x);
        if (tinyCols.get(lane.index) === col) continue;
        tinyCols.set(lane.index, col);
      }
      this.drawBoxBlock(row, block, x, y, w, h, picked);
    }
  }

  private drawBoxBlock(row: Extract<Row, { kind: 'box' }>, block: BoxGroupBlock, x: number, y: number, w: number, h: number, picked = this.boxData.picked() === block.id || this.editor.glsSelected.has(block.id)) {
    const ctx = this.context;
    if (block.kind !== 'color') {
      const palette: Record<BoxGroupKind, [string, string]> = {
        color: ['#e58cff', '#341f3c'],
        rotation: ['#ffb45a', '#352616'],
        translation: ['#6aa6ff', '#16253b'],
        fx: ['#7fdc9a', '#153020'],
      };
      const [stroke, fill] = palette[block.kind];
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, Math.max(4, w), h);
      ctx.fillStyle = stroke;
      ctx.fillRect(x, y, Math.min(3, Math.max(2, w)), h);
      ctx.strokeStyle = picked ? '#ffffff' : stroke;
      ctx.lineWidth = picked ? 2 : 1;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(4, w) - 1, h - 1);
      if (w > 26 && h >= 12) {
        const ev = block.boxes[0]?.events[block.boxes[0].events.length - 1] as { rotation?: number; translation?: number; value?: number } | undefined;
        const val =
          block.kind === 'rotation'
            ? `${String(Math.round((ev?.rotation ?? 0) * 10) / 10)}°`
            : block.kind === 'translation'
              ? String(Math.round((ev?.translation ?? 0) * 100) / 100)
              : String(Math.round((ev?.value ?? 0) * 100) / 100);
        const label = block.boxes.length > 1 ? `${val} ×${String(block.boxes.length)}` : val;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 3, y, Math.max(0, w - 6), h);
        ctx.clip();
        ctx.font = '600 10px ui-monospace, Consolas, monospace';
        ctx.fillStyle = '#eef2fb';
        ctx.fillText(label, x + 5, y + h - Math.max(3, (h - 10) * 0.5));
        ctx.restore();
      }
      return;
    }
    const clips = this.boxClips(block, row.count, row.element);
    const first = clips[0];
    if (w < 16) {
      // (too narrow to make out its events: a plain block in its colour)
      this.boosted = this.editor.boostAt(block.beat);
      ctx.fillStyle = first === undefined ? '#6a7080' : this.colorCss(first.color, 0.85);
      this.boosted = false;
      ctx.fillRect(x, y, Math.max(1.5, w), h);
      if (picked) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1.5, w) - 1, h - 1);
      }
      return;
    }
    const rw = Math.max(1, Math.round(w));
    const rh = Math.max(1, Math.round(h));
    const ratio = window.devicePixelRatio || 1;
    if (rw * ratio <= 4096 && rh * ratio <= 512 && first !== undefined) {
      const slotKey = `${block.id}|${String(row.element ?? -1)}|${String(rh)}`;
      const picKey = `${String(this.boxClipVersion)}|${String(rw)}|${String(rh)}|${this.cssScheme}|${String(ratio)}`;
      let picture = this.boxPictures.get(slotKey);
      if (picture === undefined || picture.key !== picKey) {
        if (this.boxPictures.size > 500) this.boxPictures.clear();
        const canvas = picture?.canvas ?? document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(rw * ratio));
        canvas.height = Math.max(1, Math.ceil(rh * ratio));
        const own = canvas.getContext('2d')!;
        own.setTransform(ratio, 0, 0, ratio, 0, 0);
        own.fillStyle = '#14151b';
        own.fillRect(0, 0, rw, rh);
        own.fillStyle = this.colorCss(first.color, 0.1);
        own.fillRect(0, 0, rw, rh);
        this.effectLeft = x;
        this.drawEffectChildren(own, clips, 0, 0, rw, rh, false);
        picture = { key: picKey, canvas };
        this.boxPictures.set(slotKey, picture);
      }
      ctx.drawImage(picture.canvas, x, y, w, h);
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.fillStyle = '#14151b';
      ctx.fillRect(x, y, w, h);
      if (first !== undefined) {
        ctx.fillStyle = this.colorCss(first.color, 0.1);
        ctx.fillRect(x, y, w, h);
        this.effectLeft = x;
        this.drawEffectChildren(ctx, clips, x, y, w, h, true);
      } else {
        // (the group's number of elements is not known, or the block lights nothing: no sketch of it)
        ctx.fillStyle = 'rgba(160,170,190,0.25)';
        ctx.fillRect(x, y, w, h);
      }
      ctx.restore();
    }
    ctx.strokeStyle = picked ? '#ffffff' : first === undefined ? '#6a7080' : this.colorCss(first.color, 0.9);
    ctx.lineWidth = picked ? 2 : 1.2;
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
    if (row.element === null && w > 40 && h >= 12) {
      const type = block.boxes[0]?.beatDistributionType;
      const label = `≋ ${type === 1 ? 'Wave' : type === 2 ? 'Steps' : 'Block'}${block.boxes.length > 1 ? ` ×${String(block.boxes.length)}` : ''}`;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w - 4, h);
      ctx.clip();
      ctx.font = '600 10px system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      // (the name sits at the bottom right, as an effect's does)
      const lx = Math.max(x + 3, x + w - tw - 9);
      ctx.fillStyle = 'rgba(10,11,15,0.8)';
      ctx.fillRect(lx, y + h - 14, tw + 6, 12);
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(label, lx + 3, y + h - 4);
      ctx.restore();
    }
  }

  /** Finds the GLS block under `x` on a GLS row (null if empty space). */
  private boxBlockAt(row: Extract<Row, { kind: 'box' }>, x: number): BoxGroupBlock | null {
    const beat = this.xToBeat(x);
    const slack = 4 / this.pxPerBeat;
    const { sorted, ends, prefixMaxEnd } = this.boxRowIndex(row);
    const n = sorted.length;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (prefixMaxEnd[mid]! < beat - slack) lo = mid + 1;
      else hi = mid;
    }
    let hit: BoxGroupBlock | null = null;
    for (let i = lo; i < n; i++) {
      const block = sorted[i]!;
      if (block.beat > beat + slack) break;
      if (ends[i]! >= beat - slack) hit = block;
    }
    return hit;
  }

  /** A click on a GLS group's row: returns the block under it (selecting + inspecting it), or null. */
  private pickBox(row: Extract<Row, { kind: 'box' }>, x: number, additive = false): BoxGroupBlock | null {
    const hit = this.boxBlockAt(row, x);
    if (hit === null) {
      if (!additive) {
        this.editor.glsSelected.clear();
        this.boxData.pick(null, null);
      }
      return null;
    }
    if (additive) {
      if (this.editor.glsSelected.has(hit.id)) this.editor.glsSelected.delete(hit.id);
      else this.editor.glsSelected.add(hit.id);
    } else if (!this.editor.glsSelected.has(hit.id)) {
      this.editor.glsSelected = new Set([hit.id]);
    }
    this.boxData.pick(hit.id, hit.beat);
    return hit;
  }

  constructor(private readonly editor: Editor, root: HTMLElement) {
    const timeline = this;
    const laneHost: LaneHost = {
      editor,
      beatToX: (beat: number) => this.beatToX(beat),
      xToBeat: (x: number) => this.xToBeat(x),
      get lanesTop() {
        return timeline.rowsTop;
      },
      get lanesBottom() {
        return timeline.rowsBottom;
      },
      left: GUTTER,
      get width() {
        return timeline.width;
      },
      get pxPerBeat() {
        return timeline.pxPerBeat;
      },
      redraw: () => this.redraw(),
    };
    this.laneHost = laneHost;
    const animHost: AnimHost = {
      editor,
      beatToX: (beat: number) => this.beatToX(beat),
      xToBeat: (x: number) => this.xToBeat(x),
      get lanesTop() {
        return timeline.rowsTop;
      },
      get lanesBottom() {
        return timeline.rowsBottom;
      },
      get left() {
        return GUTTER;
      },
      get width() {
        return timeline.width;
      },
      get pxPerBeat() {
        return timeline.pxPerBeat;
      },
      get scrollY() {
        return timeline.scrollY;
      },
      get rowScale() {
        return timeline.rowScale;
      },
      redraw: () => {
        timeline.needsDraw = true;
      },
      renderHeaders: (force?: boolean) => timeline.renderHeaders(force),
      snapView: (beat: number) => timeline.snapView(beat),
      gridStep: () => Math.max(1 / 64, timeline.editor.viewSnap ?? (timeline.editor.snap || 0.25)),
    };
    const tabsBarEl = root.querySelector<HTMLElement>('#gls-tabs-bar');
    if (tabsBarEl !== null) {
      this.glsTabsBar = new GlsTabsBar(editor, tabsBarEl, () => this.boxData.blocks());
    }
    this.lanes = new NotesLanes(laneHost);
    this.anim = new AnimLanes(animHost);
    this.headers = root.querySelector<HTMLElement>('#track-headers')!;
    this.canvas = root.querySelector<HTMLCanvasElement>('#tracks')!;
    this.context = this.canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(this.canvas.parentElement!);
    this.resize();
    // (the grid and speed controls follow keys and other changes)
    editor.onChange(() => this.syncPlayControls());
    editor.onChange((what) => {
      if (what === 'rows' || what === 'all') this.renderHeaders(true);
      this.needsDraw = true;
    });
    this.bindMouse();
    // Accept dragged Scene effect / custom preset cards dropped directly onto a Scene timeline row
    this.canvas.addEventListener('dragover', (event) => {
      if (!this.animTree || !event.dataTransfer?.types.includes('text/scene-tool')) return;
      event.preventDefault();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
    });
    this.canvas.addEventListener('drop', (event) => {
      if (!this.animTree) return;
      const raw = event.dataTransfer?.getData('text/scene-tool');
      if (!raw) return;
      event.preventDefault();
      try {
        const tool = JSON.parse(raw) as NonNullable<Editor['sceneTool']>;
        const rect = this.canvas.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const rowKey = this.anim.dropTargetAt(y) ?? (editor.selectedSceneGroupId !== null ? `grp:${editor.selectedSceneGroupId}` : editor.envSelection[0]);
        if (rowKey !== undefined) {
          const beat = Math.max(0, this.snapView(this.xToBeat(x)));
          editor.applySceneTool(rowKey, beat, undefined, tool);
        }
      } catch {
        /* ignore invalid drag payload */
      }
    });
    let lastPlayhead = 0;
    const loop = () => {
      // (the song cursor moved by something else — the notes grid's wheel, a jump to a beat: brought
      // into view)
      const playhead = this.editor.playhead();
      if (this.notesMode) {
        // (the notes side: the song cursor stays a quarter of the way in — the song goes by under it;
        // the overview dragged: the song goes there)
        const quarter = (this.trackWidth / this.pxPerBeat) * 0.25;
        if (this.drag?.kind === 'nav') this.editor.seek(Math.max(0, this.viewStart + quarter));
        else if (Math.abs(this.start - (playhead - quarter)) > 1e-6) {
          this.start = playhead - quarter;
          this.needsDraw = true;
        }
      } else if (!this.editor.isPlaying() && Math.abs(playhead - lastPlayhead) > 1e-6 && this.drag === null) {
        const width = this.trackWidth / this.pxPerBeat;
        if (playhead > this.viewStart + width * 0.95 || playhead < this.viewStart) {
          this.viewStart = playhead - width * 0.3;
          this.needsDraw = true;
        }
      }
      lastPlayhead = playhead;
      if (this.editor.isPlaying()) {
        this.needsDraw = true;
        if (this.followPlayhead && settings().follow && !this.notesMode) {
          const beat = this.editor.playhead();
          const width = this.trackWidth / this.pxPerBeat;
          if (beat > this.viewStart + width * 0.85 || beat < this.viewStart) this.viewStart = beat - width * 0.15;
        }
      }
      // (the map's light groups or the environment's changed: their rows are made again)
      if (this.seenBoxVersion !== this.editor.preview.boxGroupsVersion) {
        this.seenBoxVersion = this.editor.preview.boxGroupsVersion;
        this.renderHeaders(true);
      }
      this.autoScroll();
      if (this.needsDraw) {
        this.needsDraw = false;
        this.draw();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** A group's row clicked: its lights picked (they flash) — and, when a stretch of the song is picked,
   *  its own events in it selected; clicked again, with them still selected: nothing selected.
   *  `add` (Ctrl / Shift): its lights and events added to what's picked — or, picked already, taken
   *  out of it. */
  private pickRow(row: Row, lights: string[], parent: string | null = null, add = false) {
    const editor = this.editor;
    const range = editor.songRange;
    // (no stretch of the song picked: only its lights, as before)
    if (range === null) {
      editor.selectLights(lights, add ? 'add' : 'replace', parent);
      return;
    }
    if (add) {
      const from = Math.min(range.start, range.end);
      const to = Math.max(range.start, range.end);
      const ids = [...new Set(editor.rowClips(row).filter((shown) => shown.role === 'own' && shown.clip.end > from + 1e-9 && shown.clip.start < to - 1e-9).map((shown) => shown.clip.id))];
      const all = ids.length > 0 && ids.every((id) => editor.selection.has(id));
      editor.select(ids, all ? 'remove' : 'add');
      editor.selectLights(lights, 'add', parent);
      editor.setStatus(all ? `Deselected: ${String(ids.length)}` : `Selected events in the segment: ${String(editor.selection.size)}`);
      return;
    }
    const from = range === null ? -Infinity : Math.min(range.start, range.end);
    const to = range === null ? Infinity : Math.max(range.start, range.end);
    const ids = [...new Set(editor.rowClips(row).filter((shown) => shown.role === 'own' && shown.clip.end > from + 1e-9 && shown.clip.start < to - 1e-9).map((shown) => shown.clip.id))];
    const again = ids.length > 0 && ids.length === editor.selection.size && ids.every((id) => editor.selection.has(id));
    if (again) {
      editor.select([]);
      editor.selectLights([]);
      editor.setStatus('Selection cleared');
      return;
    }
    editor.selectLights(lights, 'replace', parent);
    editor.select(ids);
    editor.setStatus(`Selected events in the segment: ${String(ids.length)}`);
  }

  /** The mouse's last move while dragging (dragged up to an edge, the timeline scrolls on its own). */
  private lastMove: MouseEvent | null = null;

  /** Dragging (a box, events, a new event, an edge, a stretch of the song) with the mouse near the
   *  timeline's left or right edge — or near the top or bottom of the rows: it scrolls that way, faster
   *  the nearer, and the drag goes on as if the mouse moved. */
  private autoScroll() {
    const drag = this.drag;
    const animDrag = this.animTree && this.anim.isDragging();
    const event = this.lastMove;
    if (event === null || (!animDrag && (drag === null || !['box', 'move', 'create', 'resize', 'range'].includes(drag.kind)))) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const EDGE = 36;
    const left = GUTTER + EDGE - x;
    const right = x - (this.width - EDGE);
    const push = left > 0 ? -Math.min(1.5, left / EDGE) : right > 0 ? Math.min(1.5, right / EDGE) : 0;
    let dy = 0;
    if (animDrag || drag?.kind === 'box' || drag?.kind === 'move') {
      const up = this.rowsTop + EDGE * 0.6 - y;
      const down = y - (this.rowsBottom - EDGE * 0.6);
      dy = up > 0 ? -Math.min(1.5, up / (EDGE * 0.6)) * 10 : down > 0 ? Math.min(1.5, down / (EDGE * 0.6)) * 10 : 0;
    }
    if (push === 0 && dy === 0) return;
    const pixels = push * 14;
    if (pixels !== 0) {
      const before = this.viewStart;
      this.viewStart = Math.max(-1, this.viewStart + pixels / this.pxPerBeat);
      const moved = (this.viewStart - before) * this.pxPerBeat;
      // (the box keeps its first corner where it was on the song)
      if (drag?.kind === 'box') drag.x0 -= moved;
      this.followPlayhead = false;
    }
    if (dy !== 0) {
      const before = this.scrollY;
      this.scrollRows(dy);
      if (drag?.kind === 'box') drag.y0 -= this.scrollY - before;
    }
    this.needsDraw = true;
    // (the drag updated for where the mouse now is on the song)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey }));
  }

  /** The canvas's size, read once a frame (reading it from the page for each of thousands of events
   *  made the browser work out the layout again and again). */
  private sizeCache: { width: number; height: number } | null = null;
  private frameCount = 0;

  private get width() {
    return this.sizeCache?.width ?? this.canvas.clientWidth;
  }

  private get height() {
    return this.sizeCache?.height ?? this.canvas.clientHeight;
  }

  /** The width time is drawn across (right of the row scrollbar). */
  private get trackWidth() {
    return Math.max(10, this.width - GUTTER);
  }

  private rowHeight(row: Row) {
    return Math.round(baseRowHeight(row) * this.rowScale);
  }

  private get rowsTop() {
    return RULER_H;
  }

  private get rowsBottom() {
    return this.height - this.spectroHeight - NAV_H;
  }

  /** The spectrogram's height as drawn: what was asked for, leaving the rows some room. */
  private get spectroHeight() {
    return Math.max(0, Math.min(this.look.height, this.height - NAV_H - RULER_H - 60));
  }

  /** Changes how the spectrogram looks (and keeps it). */
  setLook(patch: Partial<SpectrogramLook>) {
    const heightChanged = patch.height !== undefined && patch.height !== this.look.height;
    this.look = { ...this.look, ...patch };
    this.look.lowHz = Math.max(DEFAULT_LOOK.lowHz, Math.min(this.look.lowHz, DEFAULT_LOOK.highHz / 1.5));
    this.look.highHz = Math.min(DEFAULT_LOOK.highHz, Math.max(this.look.highHz, this.look.lowHz * 1.5));
    try {
      localStorage.setItem(LOOK_KEY, JSON.stringify(this.look));
    } catch {
      // (only a convenience)
    }
    // (while its edge is dragged, draw() keeps the heading's height up)
    if (heightChanged && this.drag?.kind !== 'spectro') this.renderHeaders(true);
    this.needsDraw = true;
  }

  /** Over the spectrogram's top edge (its height is dragged there). */
  private onSpectroEdge(x: number, y: number) {
    return x >= GUTTER && Math.abs(y - this.rowsBottom) <= SPECTRO_GRIP;
  }

  private get navTop() {
    return this.height - NAV_H;
  }

  redraw() {
    this.needsDraw = true;
  }

  setFillSpace(fill: boolean) {
    if (this.fillSpace === fill) return;
    if (fill) {
      this.savedRowScale = this.rowScale;
      this.fillSpace = true;
      this.scrollY = 0;
    } else {
      this.fillSpace = false;
      this.rowScale = this.savedRowScale;
    }
    this.renderHeaders(true);
    this.needsDraw = true;
  }

  private fitRows() {
    if (!this.fillSpace) return;
    const natural = this.allRows().reduce((sum, row) => sum + baseRowHeight(row), 0);
    const available = this.rowsBottom - this.rowsTop;
    this.rowScale = natural > 0 ? Math.min(4, Math.max(1, available / natural)) : 1;
  }

  private resize() {
    const ratio = window.devicePixelRatio || 1;
    const rect = this.canvas.parentElement!.getBoundingClientRect();
    this.canvas.style.width = `${String(Math.max(10, rect.width))}px`;
    this.canvas.style.height = `${String(rect.height)}px`;
    this.canvas.width = Math.round(rect.width * ratio);
    this.canvas.height = Math.round(rect.height * ratio);
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.headers.style.height = `${String(rect.height)}px`;
    this.renderHeaders(true);
    this.needsDraw = true;
  }

  // ----- coordinates ---------------------------------------------------------------------------------

  beatToX(beat: number) {
    return GUTTER + (beat - this.viewStart) * this.pxPerBeat;
  }

  xToBeat(x: number) {
    return this.viewStart + (x - GUTTER) / this.pxPerBeat;
  }

  /** Each row's top (in canvas pixels, scrolled). */
  private layout(): { row: Row; top: number; height: number }[] {
    let y = this.rowsTop - this.scrollY;
    return this.allRows().map((row) => {
      const height = this.rowHeight(row);
      const item = { row, top: y, height };
      y += height;
      return item;
    });
  }

  private rowsHeight() {
    if (this.animTree) return this.anim.totalHeight();
    return this.allRows().reduce((sum, row) => sum + this.rowHeight(row), 0);
  }

  private rowAt(y: number) {
    if (y < this.rowsTop || y >= this.rowsBottom) return null;
    return this.layout().find((item) => y >= item.top && y < item.top + item.height) ?? null;
  }

  private maxScroll() {
    return Math.max(0, this.rowsHeight() - (this.rowsBottom - this.rowsTop) + 20);
  }

  scrollRows(delta: number) {
    this.scrollY = Math.min(this.maxScroll(), Math.max(0, this.scrollY + delta));
    this.needsDraw = true;
  }

  /** The wheel turned so far towards the next row (the rows scroll a row a wheel notch). */
  private rowsWheel = 0;

  /** The wheel through the rows: a row a notch — the next row's edge brought to the top, not the raw
   *  pixels of the wheel (a group a step, as the song cursor a grid step). A notch is one wheel
   *  event, however many units it reports: two or three steps a notch felt like a jump. */
  wheelRows(delta: number) {
    this.rowsWheel += delta;
    if (Math.abs(this.rowsWheel) < 12) {
      this.needsDraw = true;
      return;
    }
    this.rowsWheel = 0;
    this.scrollY = Math.min(this.maxScroll(), Math.max(0, this.rowStepScroll(delta > 0)));
    this.needsDraw = true;
  }

  /** The scroll that puts the next row's edge at the top of the rows (a wheel step's target). */
  private rowStepScroll(down: boolean) {
    const rows = this.animTree ? this.anim.lines() : this.layout();
    // (a row's top on the canvas already has the scroll taken out: its place in the rows is
    //  top + scrollY − rowsTop, which is what the scroll must be set to)
    if (down) {
      const next = rows.find((item) => item.top > this.rowsTop + 0.5);
      return next === undefined ? this.scrollY : next.top + this.scrollY - this.rowsTop;
    }
    let previous: number | null = null;
    for (const item of rows) {
      if (item.top >= this.rowsTop - 0.5) break;
      previous = item.top;
    }
    return previous === null ? this.scrollY : previous + this.scrollY - this.rowsTop;
  }

  /** Rows taller or shorter (the rows at `anchorY` stay where they are). */
  zoomRows(scale: number, anchorY = this.rowsTop) {
    this.fillSpace = false;
    const next = Math.min(3, Math.max(0.6, scale));
    if (Math.abs(next - this.rowScale) < 1e-4) return;
    const offset = anchorY - this.rowsTop + this.scrollY;
    const ratio = next / this.rowScale;
    this.rowScale = next;
    this.scrollY = Math.min(this.maxScroll(), Math.max(0, offset * ratio - (anchorY - this.rowsTop)));
    this.renderHeaders(true);
    this.needsDraw = true;
  }

  /** The row scrollbar: its track and thumb (null: everything fits). */
  private vbar() {
    const total = this.rowsHeight() + 20;
    const visible = this.rowsBottom - this.rowsTop;
    const thumb = Math.min(visible, Math.max(28, (visible / total) * visible));
    const max = this.maxScroll();
    const thumbTop = this.rowsTop + (max <= 0 ? 0 : (this.scrollY / max) * (visible - thumb));
    return { visible, total, thumb, thumbTop, fits: total <= visible };
  }

  /** The song overview: the beats it spans and where the view is in it. */
  private nav() {
    const from = -1;
    const to = Math.max(16, this.editor.endBeat + 2);
    const width = this.trackWidth;
    const toX = (beat: number) => GUTTER + ((beat - from) / (to - from)) * width;
    const toBeat = (x: number) => from + ((x - GUTTER) / width) * (to - from);
    const viewEnd = this.viewStart + this.trackWidth / this.pxPerBeat;
    return { from, to, toX, toBeat, x0: toX(this.viewStart), x1: toX(viewEnd) };
  }

  /** Clips shown on a row (lowest first). */
  private clipsOf(row: Row): ShownClip[] {
    // (a GLS group's blocks are drawn by drawBoxRow, not as the editor's clips)
    if (row.kind === 'box') return [];
    return this.editor.rowClips(row);
  }

  private clipRect(shown: ShownClip, top: number, height: number) {
    const clip = shown.clip;
    const focusedFull = this.editor.activeLightLayer !== null && shown.dimmed !== true;
    const factor = focusedFull ? 1 : LAYER_FACTOR[Math.min(shown.level, LAYER_FACTOR.length - 1)]!;
    const inner = height - 4;
    const h = Math.max(6, inner * factor);
    return { x: this.beatToX(clip.start), y: top + 2 + (inner - h), w: (clip.end - clip.start) * this.pxPerBeat, h };
  }

  /** What's under the mouse in the rows area. */
  private hit(x: number, y: number): { clip: LightClip; edge: 'start' | 'end' | null; row: Row } | { raw: RawEvent; row: Row } | { block: RingBlock; edge: 'start' | 'end' | null; row: Row } | null {
    const item = this.rowAt(y);
    if (item === null) return null;
    const { row, top, height } = item;
    if (row.kind === 'box') return null;
    if (row.kind === 'poses') {
      const lanes = this.blockLanes(row);
      for (const block of [...this.blocksOf(row)].reverse()) {
        const x0 = this.beatToX(block.start);
        const x1 = this.beatToX(block.end);
        // (blocks over each other: each in its own strip of the row)
        const lane = lanes.get(block.id) ?? { index: 0, of: 1 };
        const laneTop = top + (height * lane.index) / lane.of;
        if (x < x0 - 2 || x > x1 + 2 || y < laneTop + 2 || y > laneTop + height / lane.of - 2) continue;
        const edge = x1 - x0 > EDGE_PX * 3 ? (x - x0 < EDGE_PX ? 'start' : x1 - x < EDGE_PX ? 'end' : null) : x > x1 - EDGE_PX ? 'end' : null;
        return { block, edge, row };
      }
      return null;
    }
    if (row.kind === 'raw') {
      const events = this.visibleRaw(row.type);
      const found = events.find((event) => Math.abs(this.beatToX(event.beat) - x) <= 6);
      if (found !== undefined) return { raw: found, row };
      if (!isRingRow(row.type)) return null;
      // a ring row's groups (by their box) and spins, lasers' moves (by their bar): moved, stretched
      const { bars, groups } = this.ringLayout(row.type);
      for (const block of [...groups].reverse()) {
        const x0 = this.beatToX(block.start);
        const x1 = this.beatToX(block.end);
        if (x < x0 - 2 || x > x1 + 2) continue;
        const edge = x1 - x0 > EDGE_PX * 3 ? (x - x0 < EDGE_PX ? 'start' : x1 - x < EDGE_PX ? 'end' : null) : x > x1 - EDGE_PX ? 'end' : null;
        return { block, edge, row };
      }
      for (const bar of bars) {
        if (bar.block === null) continue;
        const x0 = this.beatToX(bar.from);
        const x1 = this.beatToX(bar.to);
        const single = isSingleRing(bar.block);
        const onIcon = single && Math.abs(x - x0) <= 7;
        if (!onIcon && (x < x0 - 3 || x > x1 + 3)) continue;
        if (!onIcon && Math.abs(this.barY(top, height, bar.lane, bar.of) - y) > 7 && Math.abs(x - x0) > 6) continue;
        return { block: bar.block, edge: null, row };
      }
      return null;
    }
    const clips = this.clipsOf(row);
    // (the top layer wins; within its height)
    for (let i = clips.length - 1; i >= 0; i--) {
      const shown = clips[i]!;
      if (shown.role === 'background' || shown.dimmed === true) continue;
      const clip = shown.clip;
      const rect = this.clipRect(shown, top, height);
      if (x < rect.x - 2 || x > rect.x + rect.w + 2 || y < rect.y || y > rect.y + rect.h) continue;
      const edge = rect.w > EDGE_PX * 3 ? (x - rect.x < EDGE_PX ? 'start' : rect.x + rect.w - x < EDGE_PX ? 'end' : null) : x > rect.x + rect.w - EDGE_PX ? 'end' : null;
      return { clip, edge, row };
    }
    return null;
  }

  // ----- drawing ---------------------------------------------------------------------------------------

  private readonly cssCache = new Map<string, string>();

  /** The colours being drawn are the boost's (set while drawing a clip that starts with the boost on). */
  private boosted = false;

  /** The scheme's colours the cached ones were worked out with (changed: the cache starts again). */
  private cssScheme = '';
  private cssSchemeChecked = -1;

  private colorCss(color: ClipColor, alpha = 1) {
    // (worked out once per colour: thousands of clips in view ask again and again; the scheme looked
    // at once a frame, not for every clip)
    const frame = this.frameCount;
    if (this.cssSchemeChecked !== frame) {
      this.cssSchemeChecked = frame;
      const colors = this.editor.preview.colors;
      const scheme = `${colors.environmentLeft.join(',')}|${colors.environmentRight.join(',')}|${colors.environmentWhite.join(',')}|${colors.environmentLeftBoost.join(',')}|${colors.environmentRightBoost.join(',')}|${colors.environmentWhiteBoost.join(',')}`;
      if (scheme !== this.cssScheme) {
        this.cssScheme = scheme;
        this.cssCache.clear();
      }
    }
    const rgb = color.rgb;
    const key = `${this.boosted ? 'b' : ''}${color.ref}|${rgb === undefined ? '' : `${String(rgb[0])},${String(rgb[1])},${String(rgb[2])}`}|${String(color.brightness)}|${String(alpha)}`;
    const known = this.cssCache.get(key);
    if (known !== undefined) return known;
    if (this.cssCache.size > 5000) this.cssCache.clear();
    const css = this.colorCssOf(color, alpha);
    this.cssCache.set(key, css);
    return css;
  }

  private colorCssOf(color: ClipColor, alpha: number) {
    const colors = this.editor.preview.colors;
    // (the scheme's colours — the boost's while it's on: the game shows those then)
    return timelineClipColor(
      color,
      this.boosted
        ? { left: [...colors.environmentLeftBoost], right: [...colors.environmentRightBoost], white: [...colors.environmentWhiteBoost] }
        : { left: [...colors.environmentLeft], right: [...colors.environmentRight], white: [...colors.environmentWhite] },
      alpha,
    );
  }

  private draw() {
    this.sizeCache = null;
    this.sizeCache = { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
    this.frameCount++;
    try {
      this.drawFrame();
    } finally {
      this.sizeCache = null;
    }
  }

  private drawFrame() {
    const ctx = this.context;
    const width = this.width;
    const height = this.height;
    const editor = this.editor;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#15161b';
    ctx.fillRect(0, 0, width, height);
    this.tinyColumns.clear();
    if (editor.project === null) {
      ctx.fillStyle = '#7a7f8c';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillText('Open a map folder (Ctrl+O)', 20, 60);
      return;
    }
    const beatsVisible = this.trackWidth / this.pxPerBeat;
    const first = Math.floor(this.viewStart);
    const last = Math.ceil(this.viewStart + beatsVisible);

    const alt = this.alt;
    if (alt !== null) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, this.rowsTop, width, this.rowsBottom - this.rowsTop);
      ctx.clip();
      alt.draw(ctx);
      this.drawGrid(first, last, this.rowsTop, this.rowsBottom);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, this.rowsTop, width - GUTTER, this.rowsBottom - this.rowsTop);
      ctx.clip();
      alt.drawObjects(ctx);
      ctx.restore();
    }
    if (alt === null) {
      // rows
      this.scrollY = Math.min(this.scrollY, this.maxScroll());
      let rowsLayout = this.layout();
      if (editor.reveal !== null) {
        const wanted = rowsLayout.find((item) => item.row.key === editor.reveal);
        editor.reveal = null;
        if (wanted !== undefined && (wanted.top < this.rowsTop || wanted.top + wanted.height > this.rowsBottom)) {
          this.scrollY = Math.min(this.maxScroll(), Math.max(0, this.scrollY + wanted.top - (this.rowsTop + this.rowsBottom) / 2));
          rowsLayout = this.layout();
        }
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, this.rowsTop, width, this.rowsBottom - this.rowsTop);
      ctx.clip();
      for (const { row, top, height: h } of rowsLayout) {
        if (top + h < this.rowsTop || top > this.rowsBottom) continue;
        ctx.fillStyle = row.kind === 'group' || (row.kind === 'box' && row.element === null) ? '#1b1d24' : row.kind === 'custom' ? '#1a1c26' : row.kind === 'light' || row.kind === 'box' ? '#17181e' : '#191a1f';
        ctx.fillRect(0, top, width, h);
        if (row.kind === 'light' && editor.lightSelection.has(lightKey(row.type, row.id))) {
          ctx.fillStyle = 'rgba(90,170,255,0.07)';
          ctx.fillRect(0, top, width, h);
        }
        if (editor.pickedLight !== null && row.kind === 'light' && row.type === editor.pickedLight.type && row.id === editor.pickedLight.id) {
          ctx.fillStyle = 'rgba(60,255,120,0.07)';
          ctx.fillRect(0, top, width, h);
        }
        ctx.fillStyle = '#25272f';
        ctx.fillRect(0, top + h - 1, width, 1);
      }
      // grid
      this.drawGrid(first, last, this.rowsTop, this.rowsBottom);
      this.drawBoostLines(first, last, this.rowsTop, this.rowsBottom);
      // clips and events
      const visibleFrom = this.xToBeat(GUTTER);
      const visibleTo = this.xToBeat(width);
      for (const { row, top, height: h } of rowsLayout) {
        if (top + h < this.rowsTop || top > this.rowsBottom) continue;
        if (row.kind === 'box') {
          this.drawBoxRow(row, top, h);
          continue;
        }
        if (row.kind === 'raw') this.drawRaw(row, top, h);
        else if (row.kind === 'poses') {
          const lanes = this.blockLanes(row);
          for (const block of this.blocksOf(row)) {
            if (block.end < visibleFrom || block.start > visibleTo) continue;
            const lane = lanes.get(block.id) ?? { index: 0, of: 1 };
            this.drawRingBlock(block, top + (h * lane.index) / lane.of, h / lane.of, lane.of > 1);
          }
        }
        this.drawVisibleClips(this.clipsOf(row), visibleFrom, visibleTo, top, h);
      }
      // the clip being drawn
      const creating = this.drag?.kind === 'create' && this.drag.moved ? this.drag : null;
      if (creating !== null) {
        const item = rowsLayout.find((entry) => entry.row.key === creating.row.key);
        if (item !== undefined && item.row.kind === 'raw') {
          // (a Lumatic event being drawn along a ring row: its bar)
          const [a, b] = [Math.min(creating.from, creating.to), Math.max(creating.from, creating.to)];
          ctx.fillStyle = 'rgba(255,255,255,0.5)';
          ctx.fillRect(this.beatToX(a), item.top + item.height / 2 - 1.5, Math.max(2, (b - a) * this.pxPerBeat), 3);
        } else if (item !== undefined && isLightRow(item.row)) {
          const [a, b] = [Math.min(creating.from, creating.to), Math.max(creating.from, creating.to)];
          const end = Math.max(b, a + Math.max(editor.snap, 0.0625));
          const shown = this.clipsOf(item.row);
          const level = Math.min(shown.length === 0 ? 0 : Math.max(...shown.map((entry) => entry.level)) + 1, 1);
          const tool = editor.tool;
          if (tool.kind === 'effect') {
            const effect = editor.makeEffect(tool.effect, tool.params, item.row, a, end, tool.name);
            if (effect !== null) {
              this.ghostChildren = editor.previewEffectChildren(effect);
              this.drawClip({ clip: editor.effectProxy(effect), effect, partial: false, level, role: 'own' }, item.top, item.height, true);
              this.ghostChildren = null;
            }
          } else if (tool.kind === 'clip') {
            const ghost = editor.newClipForRow(item.row, a, end);
            if (ghost !== null) this.drawClip({ clip: ghost, partial: false, level, role: 'own' }, item.top, item.height, true);
          }
        }
      }
      if (this.barHint !== null) {
        // (a Chroma event's speed as its bar is dragged)
        ctx.font = '600 11px system-ui, sans-serif';
        const w = ctx.measureText(this.barHint.text).width + 10;
        ctx.fillStyle = 'rgba(10,11,15,0.88)';
        ctx.fillRect(this.barHint.x, this.barHint.y - 13, w, 18);
        ctx.fillStyle = '#ffe9a8';
        ctx.fillText(this.barHint.text, this.barHint.x + 5, this.barHint.y);
      }
      if (this.drag?.kind === 'glsCreate' && this.drag.moved) {
        const item = this.layout().find((entry) => entry.row.key === (this.drag as { row: Row }).row.key);
        if (item !== undefined) {
          const a = Math.min(this.drag.from, this.drag.to);
          const b = Math.max(this.drag.from, this.drag.to);
          const x = this.beatToX(a);
          const w = Math.max(6, (b - a) * this.pxPerBeat);
          ctx.fillStyle = this.drag.row.boxKind === 'rotation' ? 'rgba(255,180,90,0.32)' : this.drag.row.boxKind === 'translation' ? 'rgba(106,166,255,0.32)' : this.drag.row.boxKind === 'fx' ? 'rgba(127,220,154,0.32)' : 'rgba(229,140,255,0.32)';
          ctx.fillRect(x, item.top + 2, w, item.height - 4);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x + 0.5, item.top + 2.5, w - 1, item.height - 5);
        }
      }
      if (this.drag?.kind === 'box') {
        const { x0, y0, x1, y1 } = this.drag;
        ctx.fillStyle = 'rgba(120,170,255,0.12)';
        ctx.strokeStyle = 'rgba(140,180,255,0.8)';
        ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
      }
      ctx.restore();

    }

    // ruler
    ctx.fillStyle = '#101115';
    ctx.fillRect(0, 0, width, RULER_H);
    ctx.font = '11px system-ui, sans-serif';
    const step = this.labelStep();
    for (let beat = Math.floor(first / step) * step; beat <= last; beat += step) {
      const x = this.beatToX(beat);
      ctx.fillStyle = beat % 4 === 0 ? '#9aa0ad' : '#5d6270';
      ctx.fillRect(x, RULER_H - (beat % 4 === 0 ? 10 : 6), 1, beat % 4 === 0 ? 10 : 6);
      if (beat % 4 === 0 || step < 4) ctx.fillText(String(beat), x + 3, 12);
    }
    ctx.fillStyle = '#2a2c34';
    ctx.fillRect(0, RULER_H - 1, width, 1);

    // spectrogram
    this.drawSpectrogram(this.rowsBottom, this.spectroHeight);

    // the picked stretch of the song over all
    const range = editor.songRange;
    if (range !== null) {
      const x0 = this.beatToX(Math.min(range.start, range.end));
      const x1 = this.beatToX(Math.max(range.start, range.end));
      ctx.fillStyle = 'rgba(110,170,255,0.13)';
      ctx.fillRect(x0, 0, x1 - x0, this.navTop);
      ctx.fillStyle = 'rgba(140,190,255,0.9)';
      ctx.fillRect(x0, 0, 1, this.navTop);
      ctx.fillRect(x1, 0, 1, this.navTop);
      ctx.fillRect(x0, 0, x1 - x0, 3);
    }
    // bookmarks: a line down the rows, a flag with the name on the ruler
    ctx.font = '600 10px system-ui, sans-serif';
    for (const flag of this.bookmarkFlags()) {
      const css = `rgb(${flag.bookmark.color.map((v) => Math.round(v * 255)).join(',')})`;
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = css;
      for (let y = RULER_H; y < this.navTop; y += 6) ctx.fillRect(flag.x, y, 1, 3);
      ctx.globalAlpha = 1;
      ctx.fillStyle = css;
      ctx.fillRect(flag.x, 0, 2, RULER_H);
      ctx.fillRect(flag.x, 0, flag.w, 14);
      ctx.fillStyle = '#0d0e12';
      ctx.fillText(flag.label, flag.x + 4, 10.5);
    }
    // playhead
    const px = this.beatToX(editor.playhead());
    if (px >= GUTTER - 6) {
      ctx.fillStyle = '#ff4d6d';
      ctx.fillRect(Math.round(px), 0, 1.5, this.navTop);
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px, 8);
      ctx.fill();
    }
    // the row scrollbar (left), the song overview (bottom)
    this.drawScrollbar();
    this.drawNav();
    // headers follow the rows
    const list = this.headers.querySelector<HTMLElement>('.th-rows');
    if (list !== null) {
      list.style.height = `${String(Math.max(0, this.rowsBottom - this.rowsTop))}px`;
      list.scrollTop = this.alt === null || this.animTree ? this.scrollY : 0;
      const spectro = this.headers.querySelector<HTMLElement>('.th-spectro');
      if (spectro !== null) spectro.style.height = `${String(this.spectroHeight)}px`;
      // (the grid and speed: moved when the spectrogram grows or shrinks past their room)
      if ((this.spectroHeight >= PLAY_ROOM) !== this.playPlacedRoomy) this.renderHeaders(true);
      else this.syncPlayControls();
    }
  }

  private labelStep() {
    const minPx = 46;
    for (const step of [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64]) if (step * this.pxPerBeat >= minPx) return step;
    return 128;
  }

  /**
   * The grid events go to on the timeline: the chosen one — or, seen from so far that its lines would
   * be closer than 8 px, the finest of a beat, 2, 4 (a bar), 8… that isn't: what's seen is what's hit.
   */
  gridStep(): number {
    const snap = this.editor.snap;
    if (snap <= 0) return 0;
    if (snap * this.pxPerBeat >= 8) return snap;
    for (const step of [1, 2, 4, 8, 16, 32, 64, 128, 256]) if (step >= snap && step * this.pxPerBeat >= 8) return step;
    return 512;
  }

  /** A beat on the timeline's grid (see gridStep). */
  private snapView(beat: number) {
    const step = this.gridStep();
    return step <= 0 ? beat : Math.round(beat / step) * step;
  }

  private drawGrid(first: number, last: number, top: number, bottom: number) {
    const ctx = this.context;
    const snap = this.editor.snap;
    const step = this.gridStep();
    // (the grid in use when it isn't the chosen one: shown by the grid's own badge)
    this.editor.viewSnap = step > 0 && Math.abs(step - snap) > 1e-9 ? step : null;
    if (step > 0 && step < 1) {
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      for (let beat = Math.floor(first / step) * step; beat <= last; beat += step) ctx.fillRect(this.beatToX(beat), top, 1, bottom - top);
    }
    // the beats (every so many of them, seen from far) and the bars brighter
    const every = Math.max(1, step);
    for (let beat = Math.floor(first / every) * every; beat <= last; beat += every) {
      ctx.fillStyle = beat % 4 === 0 ? 'rgba(255,255,255,0.13)' : 'rgba(255,255,255,0.06)';
      ctx.fillRect(this.beatToX(beat), top, 1, bottom - top);
    }
  }

  private drawScrollbar() {
    const ctx = this.context;
    ctx.fillStyle = '#121318';
    ctx.fillRect(0, 0, GUTTER, this.navTop);
    if (this.alt !== null && !this.animTree) return;
    ctx.fillStyle = '#2a2c34';
    ctx.fillRect(GUTTER - 1, this.rowsTop, 1, this.rowsBottom - this.rowsTop);
    const bar = this.vbar();
    const active = this.drag?.kind === 'scroll' || this.drag?.kind === 'rowZoom';
    const x = 3;
    const w = GUTTER - 7;
    ctx.fillStyle = active ? '#6f7588' : '#454a58';
    roundRect(ctx, x, bar.thumbTop + 1, w, bar.thumb - 2, 4);
    // the grips: drag them to make the rows taller / shorter
    ctx.fillStyle = active ? '#c3c8d6' : '#8a90a0';
    roundRect(ctx, x + 1, bar.thumbTop + 2, w - 2, GRIP - 2, 3);
    roundRect(ctx, x + 1, bar.thumbTop + bar.thumb - GRIP, w - 2, GRIP - 2, 3);
  }

  private drawNav() {
    const ctx = this.context;
    const top = this.navTop;
    const width = this.width;
    ctx.fillStyle = '#0d0e12';
    ctx.fillRect(0, top, width, NAV_H);
    ctx.fillStyle = '#2a2c34';
    ctx.fillRect(0, top, width, 1);
    if (this.editor.project === null) return;
    const nav = this.nav();
    // the whole song, small: its spectrogram, and where the lights are
    const spectrogram = this.editor.spectrogram;
    if (spectrogram !== null) {
      const x0 = nav.toX(this.editor.secondsToBeat(0));
      const x1 = nav.toX(this.editor.secondsToBeat(spectrogram.frames * spectrogram.secondsPerFrame));
      ctx.globalAlpha = 0.55;
      ctx.drawImage(spectrogram.image, 0, 0, spectrogram.frames, spectrogram.image.height, x0, top + 2, Math.max(1, x1 - x0), NAV_H - 3);
      ctx.globalAlpha = 1;
    }
    // bookmarks
    for (const bookmark of this.editor.bookmarks) {
      ctx.fillStyle = `rgb(${bookmark.color.map((v) => Math.round(v * 255)).join(',')})`;
      ctx.fillRect(Math.round(nav.toX(bookmark.beat)), top + 2, 2, NAV_H - 4);
    }
    // the view
    const vx0 = Math.max(GUTTER, nav.x0);
    const vx1 = Math.min(width, Math.max(vx0 + 6, nav.x1));
    ctx.fillStyle = 'rgba(140,170,230,0.16)';
    ctx.fillRect(vx0, top + 2, vx1 - vx0, NAV_H - 4);
    ctx.strokeStyle = this.drag?.kind === 'nav' ? 'rgba(200,215,255,0.95)' : 'rgba(160,180,230,0.7)';
    ctx.lineWidth = 1;
    ctx.strokeRect(vx0 + 0.5, top + 2.5, vx1 - vx0 - 1, NAV_H - 5);
    ctx.fillStyle = 'rgba(200,215,255,0.85)';
    ctx.fillRect(vx0, top + 2, 3, NAV_H - 4);
    ctx.fillRect(vx1 - 3, top + 2, 3, NAV_H - 4);
    // where the cursor is: red
    const px = nav.toX(this.editor.playhead());
    ctx.fillStyle = '#ff3355';
    ctx.fillRect(Math.round(px) - 1, top + 1, 2, NAV_H - 1);
    ctx.beginPath();
    ctx.moveTo(px - 4, top + 1);
    ctx.lineTo(px + 4, top + 1);
    ctx.lineTo(px, top + 6);
    ctx.fill();
    ctx.fillStyle = '#121318';
    ctx.fillRect(0, top + 1, GUTTER, NAV_H - 1);
  }

  /** A clip too narrow to show its look (the whole song in view): one plain column a pixel wide, and
   *  only one per pixel per row — so thousands of them draw quickly. */
  private readonly tinyColumns = new Map<number, number>();
  private readonly clipRangeCache = new WeakMap<readonly ShownClip[], { sorted: readonly ShownClip[]; prefixMaxEnd: Float64Array }>();

  /** Binary-searched horizontal culling for row clips (skips offscreen clips in O(log N)). */
  private drawVisibleClips(clips: readonly ShownClip[], from: number, to: number, top: number, height: number) {
    const n = clips.length;
    if (n === 0) return;
    if (n <= 24) {
      for (const shown of clips) this.drawClip(shown, top, height);
      return;
    }
    let idx = this.clipRangeCache.get(clips);
    if (idx === undefined) {
      let sortedFlag = true;
      for (let i = 1; i < n; i++) {
        if (clips[i]!.clip.start < clips[i - 1]!.clip.start) {
          sortedFlag = false;
          break;
        }
      }
      const sorted = sortedFlag ? clips : [...clips].sort((a, b) => a.clip.start - b.clip.start);
      const prefixMaxEnd = new Float64Array(n);
      let maxEnd = -Infinity;
      for (let i = 0; i < n; i++) {
        const end = sorted[i]!.clip.end;
        if (end > maxEnd) maxEnd = end;
        prefixMaxEnd[i] = maxEnd;
      }
      idx = { sorted, prefixMaxEnd };
      this.clipRangeCache.set(clips, idx);
    }
    const { sorted, prefixMaxEnd } = idx;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (prefixMaxEnd[mid]! < from) lo = mid + 1;
      else hi = mid;
    }
    if (this.editor.activeLightLayer !== null) {
      // Draw dimmed (non-active layer) clips behind active-layer clips while keeping binary-search culling
      for (let i = lo; i < n; i++) {
        const shown = sorted[i]!;
        if (shown.clip.start > to) break;
        if (shown.clip.end < from || shown.dimmed !== true) continue;
        this.drawClip(shown, top, height);
      }
      for (let i = lo; i < n; i++) {
        const shown = sorted[i]!;
        if (shown.clip.start > to) break;
        if (shown.clip.end < from || shown.dimmed === true) continue;
        this.drawClip(shown, top, height);
      }
      return;
    }
    for (let i = lo; i < n; i++) {
      const shown = sorted[i]!;
      if (shown.clip.start > to) break;
      if (shown.clip.end < from) continue;
      this.drawClip(shown, top, height);
    }
  }

  private drawTinyClip(shown: ShownClip, x: number, y: number, h: number) {
    const column = Math.floor(x);
    if (this.tinyColumns.get(y) === column) return;
    this.tinyColumns.set(y, column);
    const ctx = this.context;
    ctx.globalAlpha = (shown.role === 'background' ? 0.28 : 1) * (shown.dimmed === true ? 0.22 : 1);
    this.boosted = this.editor.boostAt(shown.clip.start);
    ctx.fillStyle = this.colorCss(shown.effect !== undefined ? shown.effect.params.color : shown.clip.color, 1);
    this.boosted = false;
    ctx.fillRect(column, y, 1.5, h);
    ctx.globalAlpha = 1;
  }

  private drawClip(shown: ShownClip, top: number, height: number, ghost = false) {
    const ctx = this.context;
    const clip = shown.clip;
    const { x, y, w, h } = this.clipRect(shown, top, height);
    if (x > this.width || x + w < GUTTER) return;
    if (w < 2.5 && !ghost && !this.editor.selection.has(clip.id)) {
      this.drawTinyClip(shown, x, y, h);
      return;
    }
    if (shown.effect !== undefined) {
      this.drawEffect(shown, x, y, w, h, ghost);
      return;
    }
    // (with the boost on where it starts: in the boost's colours)
    this.boosted = this.editor.boostAt(clip.start);
    try {
      this.drawPlainClip(shown, x, y, w, h, ghost);
    } finally {
      this.boosted = false;
    }
  }

  private drawPlainClip(shown: ShownClip, x: number, y: number, w: number, h: number, ghost: boolean) {
    const ctx = this.context;
    const clip = shown.clip;
    const partial = shown.partial;
    const bpm = this.editor.songBpm;
    // (narrow — the song seen from afar: a plain block, no gradient or outline; thousands of them
    // drawn fully would take tens of milliseconds a frame)
    if (w < 8 && !ghost && !this.editor.selection.has(clip.id)) {
      // (some lights of the group: paler, not striped)
      ctx.globalAlpha = (shown.role === 'background' ? 0.28 : 1) * (partial ? 0.6 : 1) * (shown.dimmed === true ? 0.22 : 1);
      ctx.fillStyle = this.colorCss(clip.color, clip.startMode === 'fadeIn' ? 0.5 : 1);
      ctx.fillRect(x, y, w, h);
      if ((clip.startMode === 'flash' || clip.startMode === 'fade') && w >= 3) {
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fillRect(x, y, 1, h);
      }
      ctx.globalAlpha = 1;
      return;
    }
    const gradient = ctx.createLinearGradient(x, 0, x + Math.max(1, w), 0);
    const startColor = this.colorCss(clip.color, 1);
    const endColor = this.colorCss(clip.endColor ?? clip.color, 1);
    const stop = (t: number) => Math.max(0, Math.min(1, t));
    if (clip.startMode === 'fade') {
      // the game's fade: dying out over 1.5 s
      const fadeBeats = (1.5 * bpm) / 60;
      gradient.addColorStop(0, startColor);
      gradient.addColorStop(stop(fadeBeats / Math.max(1e-6, clip.end - clip.start)), this.colorCss(clip.color, 0.08));
      gradient.addColorStop(1, this.colorCss(clip.color, 0.08));
    } else {
      const rise = clip.startMode === 'fadeIn' ? stop(clip.fadeIn / Math.max(1e-6, clip.end - clip.start)) : 0;
      gradient.addColorStop(0, rise > 0 ? this.colorCss(clip.color, 0.08) : startColor);
      if (rise > 0) gradient.addColorStop(rise, startColor);
      // (a fade out over the clip's last beats only: lit until it starts)
      const span = Math.max(1e-6, clip.end - clip.start);
      if (clip.endMode === 'fade' && clip.fadeOut !== undefined && clip.fadeOut > 0 && clip.fadeOut < span) gradient.addColorStop(stop(Math.max(rise, 1 - clip.fadeOut / span)), clip.endColor === null ? startColor : endColor);
      gradient.addColorStop(1, clip.endMode === 'fade' ? this.colorCss(clip.endColor ?? clip.color, 0.08) : endColor);
    }
    const background = shown.role === 'background';
    const dimFactor = shown.dimmed === true ? 0.22 : 1;
    ctx.globalAlpha = (ghost ? 0.6 : background ? 0.28 : 1) * dimFactor;
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, w, h);
    if (partial) {
      // some lights of the group: striped
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 3;
      for (let sx = x - h; sx < x + w; sx += 9) {
        ctx.beginPath();
        ctx.moveTo(sx, y + h);
        ctx.lineTo(sx + h, y);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (clip.startMode === 'flash' || clip.startMode === 'fade') {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillRect(x, y, Math.min(3, w), h);
    }
    // the end: off (a hard edge) / stays (an arrow on)
    if (clip.endMode === 'stay' && w > 28) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.moveTo(x + w - 7, y + h / 2 - 4);
      ctx.lineTo(x + w - 1, y + h / 2);
      ctx.lineTo(x + w - 7, y + h / 2 + 4);
      ctx.fill();
    }
    if (background) {
      ctx.globalAlpha = 1;
      return;
    }
    ctx.strokeStyle = this.editor.selection.has(clip.id) ? '#ffffff' : 'rgba(0,0,0,0.55)';
    ctx.lineWidth = this.editor.selection.has(clip.id) ? 2 : 1;
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
    if (w > 26 && h >= 12) {
      // (the group's name where it shows on another row; the layer when it isn't the usual)
      const target = clip.target === undefined || shown.role === 'own' ? null : findGroup(this.editor.groups, clip.target)?.group.name ?? null;
      const label = [clip.layer >= 2 ? `L${String(clip.layer)}` : '', w > 70 && target !== null ? target : ''].filter((part) => part !== '').join(' · ');
      if (label !== '') {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w - 8, h);
        ctx.clip();
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(label, x + 5, y + h - 4);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** An effect: one block — inside it, a sketch of its events (a line per item it goes through). */
  /** Pictures of effects' events (see drawEffect), by effect. */
  private readonly effectPictures = new Map<string, { key: string; canvas: HTMLCanvasElement }>();

  /** An effect's events in lanes, one per item: into `ctx` with the effect's left edge at `x` (on
   *  the timeline, or 0 on a picture of its own; `cull`: only what's in view). */
  private drawEffectChildren(ctx: CanvasRenderingContext2D, children: readonly LightClip[], x: number, y: number, w: number, h: number, cull: boolean) {
    const slots = Math.max(1, ...children.map((child) => (child.slot ?? 0) + 1));
    const laneH = Math.max(1, (h - 4) / slots);
    // (crowded — the song seen from afar: each lane a plain column per pixel, no gradients)
    const crowded = w < children.length * 1.5;
    const lastColumn = new Map<number, number>();
    const shift = x - this.effectLeft;
    const width = this.width;
    for (const child of children) {
      const cx = this.beatToX(child.start) + shift;
      const cw = Math.max(1.5, (child.end - child.start) * this.pxPerBeat);
      if (cull && (cx > width || cx + cw < x)) continue;
      const slot = child.slot ?? 0;
      const ly = slot < 0 ? y + 2 : Math.floor(y + 2 + slot * laneH);
      const lh = slot < 0 ? h - 4 : Math.max(1.5, Math.round(laneH - (laneH > 3 ? 1 : 0)));
      this.boosted = this.editor.boostAt(child.start);
      drawTimelineEffectChild(
        ctx,
        child,
        (color, alpha) => this.colorCss(color, alpha),
        cx,
        ly,
        cw,
        lh,
        crowded,
        lastColumn,
      );
    }
    this.boosted = false;
  }

  /** Where the effect being drawn starts on the timeline (its events are placed from there). */
  private effectLeft = 0;

  private drawEffect(shown: ShownClip, x: number, y: number, w: number, h: number, ghost: boolean) {
    this.effectLeft = x;
    const ctx = this.context;
    const effect = shown.effect!;
    const background = shown.role === 'background';
    // (an effect of a group inside this one: dimmer, and striped when it lights only some of it)
    const inner = shown.role === 'inner';
    const dimFactor = shown.dimmed === true ? 0.22 : 1;
    if (w < 16 && !ghost) {
      // (too narrow to make out its events: a plain block in its colour)
      ctx.globalAlpha = (background ? 0.3 : inner ? 0.6 : 1) * dimFactor;
      this.boosted = this.editor.boostAt(effect.start);
      ctx.fillStyle = this.colorCss(effect.params.color, 0.85);
      this.boosted = false;
      ctx.fillRect(x, y, Math.max(1.5, w), h);
      ctx.globalAlpha = 1;
      return;
    }
    ctx.save();
    ctx.globalAlpha = (ghost ? 0.6 : background ? 0.3 : inner ? 0.6 : 1) * dimFactor;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = '#14151b';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = this.colorCss(effect.params.color, 0.1);
    ctx.fillRect(x, y, w, h);
    const children = ghost ? (this.ghostChildren ?? []) : this.editor.effectChildren(effect.id);
    // its events drawn into a picture of its own once, then only placed as the view scrolls (a
    // vibrato over many lamps is thousands of events: drawn anew each frame, they cost the frame
    // rate); too wide a picture (zoomed far in) — drawn straight, only what's in view
    const ratio = window.devicePixelRatio || 1;
    const rw = Math.max(1, Math.round(w));
    const rh = Math.max(1, Math.round(h));
    if (!ghost && rw * ratio <= 8192 && rh * ratio <= 1024 && children.length > 0) {
      const key = `${String(this.editor.version)}|${String(rw)}|${String(rh)}|${this.cssScheme}|${String(ratio)}|${String(children.length)}`;
      // (one picture for each height it's drawn at: the same effect shows on several rows)
      const slotKey = `${effect.id}|${String(rh)}`;
      let picture = this.effectPictures.get(slotKey);
      if (picture === undefined || picture.key !== key) {
        if (this.effectPictures.size > 400) this.effectPictures.clear();
        const canvas = picture?.canvas ?? document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(w * ratio));
        canvas.height = Math.max(1, Math.ceil(h * ratio));
        const own = canvas.getContext('2d')!;
        own.setTransform(ratio, 0, 0, ratio, 0, 0);
        own.clearRect(0, 0, w, h);
        this.drawEffectChildren(own, children, 0, 0, w, h, false);
        picture = { key, canvas };
        this.effectPictures.set(slotKey, picture);
      }
      ctx.drawImage(picture.canvas, x, y, w, h);
    } else this.drawEffectChildren(ctx, children, x, y, w, h, true);
    if (shown.partial) {
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 3;
      for (let sx = x - h; sx < x + w; sx += 9) {
        ctx.beginPath();
        ctx.moveTo(sx, y + h);
        ctx.lineTo(sx + h, y);
        ctx.stroke();
      }
    }
    ctx.restore();
    if (background) return;
    ctx.globalAlpha = ghost ? 0.6 : inner ? 0.7 : 1;
    const selected = this.editor.selection.has(effect.id);
    ctx.strokeStyle = selected ? '#ffffff' : this.colorCss(effect.params.color, 0.9);
    ctx.lineWidth = selected ? 2 : 1.2;
    ctx.setLineDash(effect.custom === true ? [4, 3] : []);
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
    ctx.setLineDash([]);
    if (w > 40 && h >= 12) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w - 4, h);
      ctx.clip();
      ctx.font = '600 10px system-ui, sans-serif';
      const label = `${effect.custom === true ? '✎ ' : '≋ '}${effect.name}`;
      const tw = ctx.measureText(label).width;
      // (the name sits at the bottom right, where a forward wave has already passed)
      const lx = Math.max(x + 3, x + w - tw - 9);
      ctx.fillStyle = 'rgba(10,11,15,0.8)';
      ctx.fillRect(lx, y + h - 14, tw + 6, 12);
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(label, lx + 3, y + h - 4);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  /** Where the rings turn too fast: a strip along the top of the ring rows — amber past 1500°/s (a
   *  sixth of a turn between a headset's frames: it starts to look jerky), red past 3000°/s (more than a
   *  third: a jumble, different in every headset, nothing like on the monitor). */
  private drawRingSpeed(top: number) {
    const profile = this.editor.ringSpeeds();
    if (profile === null) return;
    const ctx = this.context;
    const { step, speeds } = profile;
    const first = Math.max(0, Math.floor(this.xToBeat(GUTTER) / step));
    const last = Math.min(speeds.length - 1, Math.ceil(this.xToBeat(this.width) / step));
    for (let k = first; k <= last; k++) {
      const speed = speeds[k]!;
      if (speed < 1500) continue;
      ctx.fillStyle = speed >= 3000 ? 'rgba(255,70,70,0.9)' : 'rgba(255,190,60,0.85)';
      const x = this.beatToX(k * step);
      ctx.fillRect(x, top + 1, Math.max(1, step * this.pxPerBeat), 3);
    }
  }

  /** The blocks a ring poses row shows (turns or zooms). */
  private blocksOf(row: Extract<Row, { kind: 'poses' }>) {
    return this.editor.ringBlocks.filter((block) => (row.ring === 'zoom' ? isZoom(block) : row.ring === 'lasers' ? isLasers(block) : isTurn(block)));
  }

  /**
   * Blocks of a ring row that overlap (the same rings: both play at once — the game takes the one
   * whose wave is faster, say): each a strip of the row, so neither hides under the other.
   */
  private blockLanes(row: Extract<Row, { kind: 'poses' }>) {
    const lanes = new Map<string, { index: number; of: number }>();
    const blocks = [...this.blocksOf(row)].sort((a, b) => a.start - b.start);
    // (clusters of blocks overlapping one another, each block in the first strip free at its start)
    let cluster: { block: RingBlock; index: number }[] = [];
    let clusterEnd = -Infinity;
    const close = () => {
      const of = Math.max(1, ...cluster.map((item) => item.index + 1));
      for (const item of cluster) lanes.set(item.block.id, { index: item.index, of });
      cluster = [];
    };
    for (const block of blocks) {
      if (block.start >= clusterEnd - 1e-6) {
        close();
        clusterEnd = -Infinity;
      }
      const busy = new Set(cluster.filter((item) => item.block.end > block.start + 1e-6 && (item.block.system === block.system || item.block.system === '' || block.system === '')).map((item) => item.index));
      let index = 0;
      while (busy.has(index)) index++;
      cluster.push({ block, index });
      clusterEnd = Math.max(clusterEnd, block.end);
    }
    close();
    return lanes;
  }

  /** A new block for a ring poses row. */
  private newBlockFor(row: Extract<Row, { kind: 'poses' }>, start: number, end: number) {
    const editor = this.editor;
    if (row.ring === 'lasers') return newLaserBlock(start, { ...lastLaserMove(), mode: 'spin', length: Math.max(0.25, end - start) });
    if (row.ring === 'zoom') return newZoomBlock(editor.zoomInfo[0], start, end, editor.zoomInfo.length > 1 ? (editor.zoomInfo[0]?.name ?? '') : '');
    // (rings drawn from geometry only turn ring by ring)
    const system = editor.ringInfo.find((item) => editor.geometryRings.has(item.name))?.name ?? editor.ringInfo[0]?.name ?? '';
    return newRingBlock(system, editor.geometryRings.has(system) ? 'tracks' : 'event', start, end);
  }

  /** A ring pose block: its poses as small rings at their times (a line out to where the turn ends);
   *  a zoom block: each pose's spacing as bars that close in or spread out. */
  private drawRingBlock(block: RingBlock, top: number, height: number, overlapped = false) {
    const ctx = this.context;
    const x = this.beatToX(block.start);
    const w = (block.end - block.start) * this.pxPerBeat;
    if (x > this.width || x + w < GUTTER) return;
    const y = top + 3;
    const h = height - 6;
    const selected = this.editor.selection.has(block.id);
    const hue = isLasers(block) ? 18 : isZoom(block) ? 190 : block.mode === 'tracks' ? 275 : 300;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = `hsl(${String(hue)} 35% 17%)`;
    ctx.fillRect(x, y, w, h);
    const cy = y + h / 2;
    const r = Math.max(3, Math.min(8, h / 2 - 3));
    const rings = this.editor.ringInfo.find((system) => system.name === block.system)?.rings ?? this.editor.ringInfo[0]?.rings ?? 1;
    const zoom = isZoom(block);
    if (isLasers(block) && block.lasers !== undefined) {
      // (the lasers: a mark at each step and how far it turns; a spin as a line with its arrows)
      const move = laserBlockMove(block);
      ctx.strokeStyle = `hsl(${String(hue)} 80% 68%)`;
      ctx.fillStyle = `hsla(${String(hue)} 80% 65% / 0.35)`;
      ctx.lineWidth = 1.5;
      if (move.mode === 'sway') {
        // (a sine, there and back)
        ctx.beginPath();
        for (let px = x; px <= x + w; px += 2) {
          const t = (px - x) / this.pxPerBeat;
          const py = cy - Math.sin((2 * Math.PI * t) / Math.max(1 / 16, move.every)) * r * 0.9;
          if (px === x) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      } else if (move.mode === 'steps') {
        for (let k = 0; k < move.steps; k++) {
          const px = this.beatToX(block.start + k * move.every);
          ctx.fillRect(px, cy - 1, Math.max(1, Math.min(move.turn, move.every) * this.pxPerBeat), 2);
          ctx.beginPath();
          ctx.moveTo(px, cy + r);
          ctx.lineTo(px + Math.sin((Math.min(80, Math.abs(move.angle)) * Math.PI) / 180) * r * 1.4, cy + r - Math.cos((Math.min(80, Math.abs(move.angle)) * Math.PI) / 180) * r * 2);
          ctx.stroke();
        }
      } else {
        ctx.fillRect(x, cy - 1, w, 2);
        for (let px = x + 10; px < x + w - 6; px += 26) {
          ctx.beginPath();
          ctx.moveTo(px, cy - 4);
          ctx.lineTo(px + 5, cy);
          ctx.lineTo(px, cy + 4);
          ctx.stroke();
        }
      }
    }
    if (block.spin !== undefined) {
      // (on and on: a line with arrows for a turn, a wave for the zoom there and back, a widening
      // wedge for the zoom one way)
      const spin = block.spin;
      ctx.strokeStyle = `hsl(${String(hue)} 75% 72%)`;
      ctx.fillStyle = `hsl(${String(hue)} 75% 72%)`;
      ctx.lineWidth = 1.5;
      if (zoom && spin.zoom === 'breathe') {
        ctx.beginPath();
        for (let px = x; px <= x + w; px += 2) {
          const t = (px - x) / this.pxPerBeat;
          const py = cy - Math.sin((2 * Math.PI * t) / Math.max(0.25, spin.period)) * r * 0.9;
          if (px === x) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      } else if (zoom) {
        const grow = spin.rate >= 0;
        ctx.beginPath();
        ctx.moveTo(x, cy - (grow ? 1 : r));
        ctx.lineTo(x + w, cy - (grow ? r : 1));
        ctx.moveTo(x, cy + (grow ? 1 : r));
        ctx.lineTo(x + w, cy + (grow ? r : 1));
        ctx.stroke();
      } else {
        ctx.fillRect(x, cy - 1, w, 2);
        const back = spin.speed < 0;
        for (let px = x + 10; px < x + w - 6; px += 26) {
          ctx.beginPath();
          ctx.moveTo(px + (back ? 5 : 0), cy - 4);
          ctx.lineTo(px + (back ? 0 : 5), cy);
          ctx.lineTo(px + (back ? 5 : 0), cy + 4);
          ctx.stroke();
        }
      }
    }
    const widest = Math.max(1e-3, ...block.poses.map((pose) => Math.abs(pose.step)));
    for (const pose of block.poses) {
      if (pose.beat > block.end - block.start + 1e-6) continue;
      const px = this.beatToX(block.start + pose.beat);
      if (zoom) {
        // (bars a pose's spacing apart: wider — the rings further from each other)
        const gap = 1.5 + (Math.abs(pose.step) / widest) * 5;
        ctx.fillStyle = `hsla(${String(hue)} 70% 65% / 0.35)`;
        ctx.fillRect(px, cy - 1, Math.max(0, pose.duration * this.pxPerBeat), 2);
        ctx.fillStyle = `hsl(${String(hue)} 75% 72%)`;
        for (let k = 0; k < 4; k++) ctx.fillRect(px + k * gap, cy - r, 1.5, r * 2);
        continue;
      }
      const span = (pose.duration + ringDelay(pose, pose.reverse ? 0 : rings - 1, rings)) * this.pxPerBeat;
      ctx.fillStyle = `hsla(${String(hue)} 70% 65% / 0.35)`;
      ctx.fillRect(px, cy - 1, Math.max(0, span), 2);
      ctx.strokeStyle = `hsl(${String(hue)} 75% 72%)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      // (a relative pose: where it puts the first ring)
      const angle = ((pose.relative === true ? poseBase(this.editor.ringBlocks, block, pose) + pose.angle : pose.angle) * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(px, cy);
      ctx.lineTo(px - Math.sin(angle) * r, cy - Math.cos(angle) * r);
      ctx.stroke();
    }
    if (w > 60 && h >= 12) {
      ctx.font = '600 10px system-ui, sans-serif';
      const label = isLasers(block) ? `✳ ${block.name}` : `${isZoom(block) ? '⇹' : '◎'} ${block.name}${!isZoom(block) && block.mode === 'tracks' ? ' · by rings' : ''}`;
      const tw = ctx.measureText(label).width;
      const lx = Math.max(x + 3, x + w - tw - 9);
      ctx.fillStyle = 'rgba(10,11,15,0.8)';
      ctx.fillRect(lx, y + h - 13, tw + 6, 12);
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(label, lx + 3, y + h - 3);
    }
    ctx.restore();
    // (over another block of the same rings: a warning outline)
    ctx.strokeStyle = selected ? '#ffffff' : overlapped ? '#ff6b6b' : `hsl(${String(hue)} 60% 60%)`;
    ctx.lineWidth = selected ? 2 : overlapped ? 1.6 : 1.2;
    if (overlapped && !selected) ctx.setLineDash([4, 3]);
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
    ctx.setLineDash([]);
  }

  /** The events of the effect being drawn (for its ghost). */
  private ghostChildren: LightClip[] | null = null;

  private drawRaw(row: Extract<Row, { kind: 'raw' }>, top: number, height: number) {
    const ctx = this.context;
    const events = this.visibleRaw(row.type);
    const hue = row.type === 8 ? 300 : row.type === 9 ? 190 : row.type === 5 ? 45 : 140;
    if (isRingRow(row.type)) this.drawRingRow(row.type, top, height, hue);
    // (the boost: on — a filled diamond, off — a hollow one; one that changes nothing, red-rimmed; the
    // rings' and zoom's own game events hollow, Chroma's filled)
    const boost = row.type === 5 ? this.boostStates() : null;
    for (const event of events) {
      const x = this.beatToX(event.beat);
      if (x < -10 || x > this.width + 10) continue;
      const selected = this.editor.selection.has(event.id);
      const color = selected ? '#ffffff' : `hsl(${String(hue)} 70% 60%)`;
      const cy = top + height / 2;
      ctx.beginPath();
      ctx.moveTo(x, cy - 6);
      ctx.lineTo(x + 5, cy);
      ctx.lineTo(x, cy + 6);
      ctx.lineTo(x - 5, cy);
      ctx.closePath();
      const state = boost?.get(event.id);
      // (a ring or zoom event of the game's own — no Chroma numbers: hollow; with them: filled)
      const plainRing = (row.type === 8 || row.type === 9) && (event.customData === undefined || Object.keys(event.customData).length === 0);
      if ((state !== undefined && !state.on) || plainRing) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
      if (state?.idle === true) {
        ctx.strokeStyle = '#ff5a5a';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, cy, 8, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // the tempo changes: the BPM beside each
    if (row.type === BPM_EVENT_TYPE) {
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillStyle = '#e8ffe8';
      for (const event of events) {
        const x = this.beatToX(event.beat);
        if (x < -40 || x > this.width + 10) continue;
        ctx.fillText(`${String(Math.round(event.floatValue * 100) / 100)} BPM`, x + 7, top + height / 2 + 4);
      }
    }
    // the lasers' speed: its number beside each speed event (where there's room for it)
    if (row.type === 12 || row.type === 13) {
      const speedOf = (event: { value: number; customData?: Record<string, unknown> }) => {
        const precise = event.customData?.preciseSpeed ?? event.customData?._preciseSpeed ?? event.customData?.speed ?? event.customData?._speed;
        return typeof precise === 'number' ? precise : event.value;
      };
      const marks = [...events.map((event) => ({ beat: event.beat, speed: speedOf(event as never) })), ...this.editor.poseEvents().filter((event) => event.type === row.type).map((event) => ({ beat: event.beat, speed: speedOf(event as never) }))].sort((a, b) => a.beat - b.beat);
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillStyle = '#e8ffe8';
      let last = -Infinity;
      for (const mark of marks) {
        const x = this.beatToX(mark.beat);
        if (x < -20 || x > this.width + 10 || x - last < 22) continue;
        last = x;
        ctx.fillText(String(Math.round(mark.speed * 10) / 10), x + 6, top + height / 2 - 3);
      }
    }
  }

  /** The ring blocks a row of ring events shows: the turns on the turns' row, the zooms on the zoom's,
   *  the lasers on their side's (both sides: on both). */
  private blocksOnRow(type: number) {
    return this.editor.ringBlocks.filter((block) =>
      type === RING_EVENT_TYPE ? isTurn(block) : type === ZOOM_EVENT_TYPE ? isZoom(block) : isLasers(block) && (laserBlockMove(block).sides === 'both' || (laserBlockMove(block).sides === 'left') === (type === 12)),
    );
  }

  /**
   * What a ring row draws, laid out: each Lumatic event (one pose) an icon with its move's bar, each
   * spin and lasers' move a bar, each group a box; the Chroma events with a speed of their own a bar
   * of how long they take. Bars over each other each a lane of their own — the earlier above —
   * the icons where they are.
   */
  private ringLayout(type: number) {
    const editor = this.editor;
    const drag = this.drag?.kind === 'barEnd' ? this.drag : null;
    type Bar = { id: string; block: RingBlock | null; raw: RawEvent | null; from: number; to: number; lane: number; of: number };
    const bars: Bar[] = [];
    const groups: RingBlock[] = [];
    const rings = editor.ringInfo[0]?.rings ?? 1;
    for (const block of this.blocksOnRow(type)) {
      if (isSingleRing(block)) {
        const pose = block.poses[0]!;
        const from = block.start + pose.beat;
        const length = drag?.blockId === block.id ? Math.max(0, drag.to - from) : pose.duration + (isZoom(block) ? 0 : ringDelay(pose, pose.reverse ? 0 : rings - 1, rings));
        bars.push({ id: block.id, block, raw: null, from, to: from + length, lane: 0, of: 1 });
      } else if (isBarRing(block)) bars.push({ id: block.id, block, raw: null, from: block.start, to: drag?.blockId === block.id ? Math.max(block.start + 0.25, drag.to) : block.end, lane: 0, of: 1 });
      else groups.push(block);
    }
    // (a Chroma event with a speed of its own: how long it takes to get there)
    if (type === RING_EVENT_TYPE || type === ZOOM_EVENT_TYPE) {
      for (const event of this.visibleRaw(type)) {
        const to = drag?.rawId === event.id ? drag.to : event.beat + chromaMoveBeats(event, 60 / editor.bpmAt(event.beat));
        if (to - event.beat > 1e-3) bars.push({ id: event.id, block: null, raw: event, from: event.beat, to, lane: 0, of: 1 });
      }
    }
    // lanes: each bar in the first lane free at its start (the earlier ones above), per cluster
    bars.sort((a, b) => a.from - b.from);
    let cluster: Bar[] = [];
    let clusterEnd = -Infinity;
    const close = () => {
      const of = Math.max(1, ...cluster.map((bar) => bar.lane + 1));
      for (const bar of cluster) bar.of = of;
      cluster = [];
    };
    for (const bar of bars) {
      if (bar.from >= clusterEnd - 1e-6) {
        close();
        clusterEnd = -Infinity;
      }
      const busy = new Set(cluster.filter((other) => other.to > bar.from + 1e-6).map((other) => other.lane));
      while (busy.has(bar.lane)) bar.lane++;
      cluster.push(bar);
      clusterEnd = Math.max(clusterEnd, bar.to);
    }
    close();
    return { bars, groups };
  }

  /** A bar's height on its row (lane 0 the top one). */
  private barY(top: number, height: number, lane: number, of: number) {
    const middle = top + height / 2;
    return of <= 1 ? middle : middle + (lane - (of - 1) / 2) * Math.min(5, (height - 6) / of);
  }

  /** A ring row's Lumatic events: groups as boxes, spins and lasers as bars, poses as icons with bars. */
  private drawRingRow(type: number, top: number, height: number, hue: number) {
    const ctx = this.context;
    const { bars, groups } = this.ringLayout(type);
    for (const block of groups) this.drawRingBlock(block, top, height);
    const cy = top + height / 2;
    for (const bar of bars) {
      const x0 = this.beatToX(bar.from);
      const x1 = this.beatToX(bar.to);
      if (x1 < -10 || x0 > this.width + 10) continue;
      const y = this.barY(top, height, bar.lane, bar.of);
      const selected = bar.block !== null ? this.editor.selection.has(bar.block.id) || this.editor.posePick?.blockId === bar.block.id : bar.raw !== null && this.editor.selection.has(bar.raw.id);
      ctx.fillStyle = selected ? 'rgba(255,255,255,0.75)' : `hsla(${String(hue)} 70% 65% / ${bar.raw !== null ? '0.35' : '0.55'})`;
      ctx.fillRect(x0, y - 1, Math.max(1, x1 - x0), bar.raw !== null ? 2 : 3);
      // (its end: a grip to drag)
      ctx.fillRect(x1 - 1, y - 3, 2, 7);
      const block = bar.block;
      if (block === null) continue;
      if (block.spin !== undefined || isLasers(block)) {
        // (on and on: arrows along it — the way it turns)
        const back = block.spin !== undefined ? (isZoom(block) ? block.spin.rate < 0 : block.spin.speed < 0) : laserBlockMove(block).direction === 1;
        ctx.strokeStyle = selected ? '#ffffff' : `hsl(${String(hue)} 75% 72%)`;
        ctx.lineWidth = 1.3;
        for (let px = x0 + 8; px < x1 - 6; px += 22) {
          ctx.beginPath();
          ctx.moveTo(px + (back ? 4 : 0), y - 3);
          ctx.lineTo(px + (back ? 0 : 4), y);
          ctx.lineTo(px + (back ? 4 : 0), y + 3);
          ctx.stroke();
        }
        ctx.fillStyle = selected ? '#ffffff' : `hsl(${String(hue)} 75% 72%)`;
        ctx.fillRect(x0 - 1, cy - 6, 2, 12);
        continue;
      }
      this.drawRingIcon(block, block.poses[0]!, x0, cy, hue, selected);
    }
    // the poses' labels (their angle or spacing), where there's room
    this.drawPoseLabels(type, top, height, hue);
  }

  /** A Lumatic ring event's icon: a ring with its first ring's angle; a zoom's: bars its spacing apart. */
  private drawRingIcon(block: RingBlock, pose: RingPose, x: number, cy: number, hue: number, selected: boolean) {
    const ctx = this.context;
    const r = 6;
    ctx.fillStyle = '#121318';
    ctx.strokeStyle = selected ? '#ffffff' : `hsl(${String(hue)} 75% 72%)`;
    ctx.lineWidth = selected ? 2 : 1.5;
    if (isZoom(block)) {
      // (three bars as far apart as its spacing says)
      const gap = Math.max(1.5, Math.min(3, Math.abs(pose.step) * 0.7 + 1));
      ctx.fillRect(x - 1.5, cy - r, gap * 2 + 3, 2 * r);
      ctx.fillStyle = ctx.strokeStyle;
      for (let k = 0; k < 3; k++) ctx.fillRect(x - 0.5 + k * gap, cy - r + 1, 1.2, 2 * r - 2);
      return;
    }
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const angle = ((pose.relative === true ? poseBase(this.editor.ringBlocks, block, pose) + pose.angle : pose.angle) * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(x, cy);
    ctx.lineTo(x - Math.sin(angle) * r, cy - Math.cos(angle) * r);
    ctx.stroke();
  }

  /** The end of a bar under the mouse on a ring row (a pose's, a spin's, the lasers', a Chroma event's
   *  speed). */
  private barEndAt(x: number, y: number): { blockId: string | null; rawId: string | null; from: number; to: number } | null {
    const item = this.rowAt(y);
    if (item === null || item.row.kind !== 'raw' || !isRingRow(item.row.type)) return null;
    let best: { blockId: string | null; rawId: string | null; from: number; to: number } | null = null;
    let bestD = 6;
    for (const bar of this.ringLayout(item.row.type).bars) {
      const x1 = this.beatToX(bar.to);
      const d = Math.abs(x1 - x);
      if (d >= bestD || x1 - this.beatToX(bar.from) < 10) continue;
      if (Math.abs(this.barY(item.top, item.height, bar.lane, bar.of) - y) > 6) continue;
      bestD = d;
      best = { blockId: bar.block?.id ?? null, rawId: bar.raw?.id ?? null, from: bar.from, to: bar.to };
    }
    return best;
  }

  /** The ring (or zoom) poses on their events' row (icons — in a group's box too; dragged, the pose
   *  moves), with their angle or spacing to label them. */
  private poseMarks(type: number) {
    const blocks = this.editor.ringBlocks.filter((block) => (type === ZOOM_EVENT_TYPE ? isZoom(block) : isTurn(block)) && block.spin === undefined);
    const drag = this.drag?.kind === 'pose' && this.drag.moved ? this.drag : null;
    return blocks.flatMap((block) =>
      block.poses.map((pose) => {
        const beat = drag !== null && drag.poseId === pose.id ? drag.to : block.start + pose.beat;
        const relative = pose.relative === true && pose.shape !== 'manual';
        const label = isZoom(block) ? String(round3(pose.step)) : relative ? `${pose.angle >= 0 ? '+' : '−'}${String(Math.abs(round3(pose.angle)))}°` : `${String(round3(pose.angle))}°`;
        // (a spiral's step too, where there's room: it's what tells such poses apart)
        const step = pose.relativeStep === true ? `${pose.step >= 0 ? '+' : '−'}${String(Math.abs(round3(pose.step)))}` : String(round3(pose.step));
        const full = !isZoom(block) && pose.shape === 'spiral' && (pose.step !== 0 || pose.relativeStep !== true) ? `${label} · ${tr('step')} ${step}` : label;
        return { block, pose, beat, label, full };
      }),
    );
  }

  /** The poses' labels on their row: the angle (and a spiral's step) or the spacing, where there's room
   *  for it before the next. */
  private drawPoseLabels(type: number, top: number, height: number, hue: number) {
    if (type !== RING_EVENT_TYPE && type !== ZOOM_EVENT_TYPE) return;
    const ctx = this.context;
    const cy = top + height / 2;
    const marks = this.poseMarks(type).sort((a, b) => a.beat - b.beat);
    ctx.font = '600 10px system-ui, sans-serif';
    let lastLabel = -Infinity;
    marks.forEach((mark, index) => {
      const x = this.beatToX(mark.beat);
      if (x < -40 || x > this.width + 10) return;
      let after = index + 1;
      while (after < marks.length && marks[after]!.beat <= mark.beat + 1e-9) after++;
      const next = marks[after];
      const room = (next === undefined ? Infinity : this.beatToX(next.beat) - x) - 16;
      const text = ctx.measureText(mark.full).width <= room ? mark.full : ctx.measureText(mark.label).width <= room ? mark.label : null;
      if (height >= 14 && text !== null && x - lastLabel >= 10) {
        ctx.fillStyle = `hsl(${String(hue)} 60% 82%)`;
        ctx.fillText(text, x + 10, cy - 3);
        lastLabel = x;
      }
    });
  }

  /** A marker for the other events (ring turns, zoom, laser speed, the boost, the tempo…) placed by a
   *  click: the game's own event, no values of Lumatic's or Chroma's. */
  private placeRaw(type: number, beat: number) {
    const project = this.editor.project;
    if (project === null) return;
    if (type === BPM_EVENT_TYPE && !this.editor.guardBpmChange(() => this.placeRaw(type, beat))) return;
    this.editor.checkpoint();
    const at = this.snapView(beat);
    // (the boost: switched the other way from how it is just before; a tempo change: the tempo there
    // to start with — changed on the right)
    const raw: RawEvent = { id: newId('r'), beat: at, type, value: type === 5 ? (this.editor.boostAt(at - 1e-6) ? 0 : 1) : 0, floatValue: type === BPM_EVENT_TYPE ? this.editor.bpmAt(at) : 1 };
    project.raw.push(raw);
    this.editor.select([raw.id]);
    this.editor.changed();
  }

  /** A Lumatic event drawn along a ring row (from `a` to `b`): a pose of the rings (like the one before
   *  it) or of the zoom, its move that long; the lasers spinning that long — picked, its settings on the
   *  right. */
  private createRingEvent(type: number, a: number, b: number) {
    const editor = this.editor;
    const length = Math.max(editor.snap > 0 ? editor.snap : 0.25, b - a);
    if (type === 12 || type === 13) {
      const block = newLaserBlock(a, { ...lastLaserMove(), mode: 'spin', sides: type === 12 ? 'left' : 'right', length });
      editor.addRingBlock(block);
      editor.select([block.id]);
      return;
    }
    const zoom = type === ZOOM_EVENT_TYPE;
    // (like the pose before it on the row, else the usual)
    const before = editor.ringBlocks
      .filter((block) => (zoom ? isZoom(block) : isTurn(block)) && block.spin === undefined)
      .flatMap((block) => block.poses.map((pose) => ({ block, pose, at: block.start + pose.beat })))
      .filter((entry) => entry.at <= a + 1e-6)
      .sort((x, y) => y.at - x.at)[0];
    const system = before?.block.system ?? (zoom ? (editor.zoomInfo.length > 1 ? (editor.zoomInfo[0]?.name ?? '') : '') : (editor.ringInfo[0]?.name ?? ''));
    const pose = before === undefined ? newPose(0, zoom ? { step: Math.round((editor.zoomInfo[0]?.initialStep ?? 2) * 100) / 100, duration: length } : { shape: 'spiral', angle: 0, step: 15, duration: length }) : { ...structuredClone(before.pose), id: newId('p'), beat: 0, duration: length };
    const block: RingBlock = zoom ? { ...newZoomBlock(editor.zoomInfo[0], a, a + length, system), poses: [pose] } : { ...newRingBlock(system, 'event', a, a + length), poses: [pose] };
    editor.addRingBlock(block);
    editor.pickPose({ blockId: block.id, poseId: pose.id });
  }

  /** A Chroma event's speed as its bar is dragged: shown by the mouse. */
  private barHint: { x: number; y: number; text: string } | null = null;

  private speedHint(drag: Extract<Drag, { kind: 'barEnd' }>) {
    const seconds = (drag.to - drag.origin) * (60 / this.editor.bpmAt(drag.origin));
    const hover = this.hover ?? { x: this.beatToX(drag.to), y: 0 };
    return { x: hover.x + 12, y: hover.y - 10, text: seconds <= 1e-6 ? tr('speed: at once (50)') : tr('speed {0}', Math.round(ringSpeedFor(seconds) * 1000) / 1000) };
  }

  /** A bar's end let go: the pose's move (or the spin's, the lasers' block) that long — or a Chroma
   *  event the speed that gets there in that time. One undo step. */
  private dropBarEnd(drag: Extract<Drag, { kind: 'barEnd' }>) {
    const editor = this.editor;
    const length = Math.max(0, drag.to - drag.origin);
    if (drag.rawId !== null) {
      const seconds = length * (60 / editor.bpmAt(drag.origin));
      editor.updateRaw([drag.rawId], (event) => {
        event.customData = { ...(event.customData ?? {}), speed: Math.round(ringSpeedFor(seconds) * 1000) / 1000 };
        delete event.customData._speed;
      });
      return;
    }
    if (drag.blockId === null) return;
    editor.updateRingBlock(drag.blockId, (block) => {
      if (isSingleRing(block)) {
        const pose = block.poses[0]!;
        // (the bar shows the wave over the rings too: the move's time is what's left of it)
        const rings = editor.ringInfo.find((system) => system.name === block.system)?.rings ?? editor.ringInfo[0]?.rings ?? 1;
        const wave = isZoom(block) ? 0 : ringDelay(pose, pose.reverse ? 0 : rings - 1, rings);
        pose.duration = round3(Math.max(0, length - wave));
      } else {
        block.end = round3(Math.max(block.start + 0.25, drag.origin + length));
        // (the lasers spinning or swaying: for as long as their block)
        if (block.lasers !== undefined) block.lasers = { ...block.lasers, length: block.end - block.start };
      }
    });
  }

  /** The pose mark under the mouse on a ring or zoom events row (within a few pixels). */
  private poseMarkAt(x: number, y: number) {
    const item = this.rowAt(y);
    if (item === null || item.row.kind !== 'raw' || (item.row.type !== RING_EVENT_TYPE && item.row.type !== ZOOM_EVENT_TYPE)) return null;
    let best: ReturnType<Timeline['poseMarks']>[number] | null = null;
    let bestD = 7;
    for (const mark of this.poseMarks(item.row.type)) {
      if (isSingleRing(mark.block)) continue;
      const d = Math.abs(this.beatToX(mark.beat) - x);
      if (d < bestD) {
        bestD = d;
        best = mark;
      }
    }
    return best;
  }

  /** A pose's duration bar under the mouse on a ring or zoom events row: clicking it picks the
   *  pose (its settings on the right) instead of placing a new event on top of it. */
  private poseBarAt(x: number, type: number) {
    const beat = this.xToBeat(x);
    let best: ReturnType<Timeline['poseMarks']>[number] | null = null;
    let bestStart = Number.NEGATIVE_INFINITY;
    for (const mark of this.poseMarks(type)) {
      const block = this.editor.ringBlocks.find((item) => item.id === mark.block.id);
      if (block === undefined) continue;
      const rings = this.editor.ringInfo.find((system) => system.name === block.system)?.rings ?? this.editor.ringInfo[0]?.rings ?? 1;
      const span = isZoom(block)
        ? mark.pose.duration
        : mark.pose.duration + ringDelay(mark.pose, mark.pose.reverse === true ? 0 : rings - 1, rings);
      if (span <= 0) continue;
      if (beat >= mark.beat - 1e-6 && beat <= mark.beat + span + 1e-6 && mark.beat > bestStart) {
        bestStart = mark.beat;
        best = mark;
      }
    }
    return best;
  }

  /** A pose moved to `to` (song beat): its block grows to take it (or starts there, before it); its
   *  move as long as a beat, shortened to end where the next pose on the row starts — and the pose
   *  before it, if it would run over it, shortened to end where this one starts. */
  private dropPose(blockId: string, poseId: string, to: number) {
    const editor = this.editor;
    const block = editor.ringBlocks.find((item) => item.id === blockId);
    const pose = block?.poses.find((item) => item.id === poseId);
    if (block === undefined || pose === undefined) return;
    const type = isZoom(block) ? ZOOM_EVENT_TYPE : RING_EVENT_TYPE;
    // (the poses on the same row that turn the same rings)
    const sameRings = (other: RingBlock) => other.system === '' || block.system === '' || other.system === block.system;
    const others = this.poseMarks(type)
      .filter((mark) => mark.pose.id !== poseId && sameRings(mark.block))
      .map((mark) => ({ ...mark, beat: mark.block.start + mark.pose.beat }));
    const next = others.filter((mark) => mark.beat > to + 1e-6).sort((a, b) => a.beat - b.beat)[0];
    const before = others.filter((mark) => mark.beat < to - 1e-6).sort((a, b) => b.beat - a.beat)[0];
    editor.checkpoint();
    if (isSingleRing(block)) {
      // (one Lumatic event: the block goes with its pose)
      block.start = to;
      pose.beat = 0;
    } else if (to < block.start) {
      const shift = block.start - to;
      for (const item of block.poses) item.beat = round3(item.beat + shift);
      block.start = to;
    }
    pose.beat = round3(to - block.start);
    pose.duration = round3(next === undefined ? 1 : Math.max(0, Math.min(1, next.beat - to)));
    if (before !== undefined && before.beat + before.pose.duration > to + 1e-6) before.pose.duration = round3(Math.max(0, to - before.beat));
    fitRingBlock(block);
    if (before !== undefined && before.block !== block) fitRingBlock(before.block);
    editor.changed();
    editor.setStatus(tr('Pose at beat {0}: move {1} beats', round3(to), pose.duration));
  }

  /** Each boost event: on or off, and whether it changes nothing (the boost already so before it). */
  private boostStates() {
    const events = (this.editor.project?.raw ?? []).filter((event) => event.type === 5).sort((a, b) => a.beat - b.beat);
    const out = new Map<string, { on: boolean; idle: boolean }>();
    let on = false;
    for (const event of events) {
      const next = event.value === 1;
      out.set(event.id, { on: next, idle: next === on });
      on = next;
    }
    return out;
  }

  /** A thin line down the timeline where the boost goes on or off. */
  private drawBoostLines(first: number, last: number, top: number, bottom: number) {
    const ctx = this.context;
    const states = this.boostStates();
    for (const event of this.editor.project?.raw ?? []) {
      if (event.type !== 5 || event.beat < first - 1 || event.beat > last + 1) continue;
      const state = states.get(event.id);
      if (state === undefined || state.idle) continue;
      ctx.fillStyle = state.on ? 'rgba(255,205,80,0.45)' : 'rgba(255,205,80,0.22)';
      ctx.fillRect(Math.round(this.beatToX(event.beat)), top, 1, bottom - top);
    }
    // (and where the tempo changes)
    ctx.fillStyle = 'rgba(120,255,160,0.4)';
    for (const event of this.editor.project?.raw ?? []) {
      if (event.type !== BPM_EVENT_TYPE || event.beat < first - 1 || event.beat > last + 1) continue;
      ctx.fillRect(Math.round(this.beatToX(event.beat)), top, 1, bottom - top);
    }
  }

  private drawSpectrogram(top: number, height: number) {
    const ctx = this.context;
    if (height <= 0) {
      ctx.fillStyle = this.drag?.kind === 'spectro' ? '#6f7588' : '#2a2c34';
      ctx.fillRect(0, top - 1, this.width, 2);
      return;
    }
    ctx.fillStyle = '#0b0b10';
    ctx.fillRect(0, top, this.width, height);
    const spectrogram = this.editor.spectrogram;
    if (spectrogram !== null) {
      const look = this.look;
      const key = `${String(look.floor)}|${String(look.contrast)}`;
      if (this.painted.get(spectrogram) !== key) {
        paintSpectrogram(spectrogram, look);
        this.painted.set(spectrogram, key);
      }
      // the stretch of frequencies asked for: rows of the picture (its top is the highest band)
      const b0 = Math.max(-0.5, bandOfHz(spectrogram, look.lowHz));
      const b1 = Math.min(spectrogram.bands - 0.5, bandOfHz(spectrogram, look.highHz));
      const sy = spectrogram.bands - 0.5 - b1;
      const sh = Math.max(0.5, b1 - b0);
      // Fast path: constant BPM draws the entire spectrogram in 1 drawImage() call instead of ~200 slices
      const bStart = this.xToBeat(GUTTER);
      const bEnd = this.xToBeat(this.width);
      const sStart = this.editor.beatToSeconds(bStart);
      const sEnd = this.editor.beatToSeconds(bEnd);
      const hasBpmChanges = this.visibleRaw(BPM_EVENT_TYPE).length > 0 || (this.editor.row?.difficulty?.bpmEvents?.length ?? 0) > 1;
      if (!hasBpmChanges && sEnd > sStart) {
        const f0 = sStart / spectrogram.secondsPerFrame;
        const f1 = sEnd / spectrogram.secondsPerFrame;
        if (f1 > 0 && f0 < spectrogram.frames) {
          const a = Math.max(0, f0);
          const b = Math.min(spectrogram.frames, f1);
          const span = this.width - GUTTER;
          const dx = GUTTER + ((a - f0) / (f1 - f0)) * span;
          const dw = ((b - a) / (f1 - f0)) * span;
          ctx.drawImage(spectrogram.image, a, sy, Math.max(0.01, b - a), sh, dx, top, dw, height);
        }
      } else {
        // (chunks of 8 px: each drawn with the time it covers — exact also where the BPM changes)
        for (let x = GUTTER; x < this.width; x += 8) {
          const s0 = this.editor.beatToSeconds(this.xToBeat(x));
          const s1 = this.editor.beatToSeconds(this.xToBeat(x + 8));
          const f0 = s0 / spectrogram.secondsPerFrame;
          const f1 = s1 / spectrogram.secondsPerFrame;
          if (f1 <= 0 || f0 >= spectrogram.frames) continue;
          const a = Math.max(0, f0);
          const b = Math.min(spectrogram.frames, f1);
          const dx = x + ((a - f0) / (f1 - f0)) * 8;
          const dw = ((b - a) / (f1 - f0)) * 8;
          ctx.drawImage(spectrogram.image, a, sy, Math.max(0.01, b - a), sh, dx, top, dw + 0.5, height);
        }
      }
      // frequencies at the left
      if (height >= 46) {
        ctx.font = '10px system-ui, sans-serif';
        let lastY = Infinity;
        for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
          const band = bandOfHz(spectrogram, hz);
          if (band <= b0 || band >= b1) continue;
          const y = top + height - ((band - b0) / (b1 - b0)) * height;
          if (lastY - y < 16 || y < top + 8) continue;
          lastY = y;
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect(GUTTER, Math.round(y), 6, 1);
          ctx.fillStyle = 'rgba(220,225,240,0.55)';
          ctx.fillText(hzLabel(hz), GUTTER + 8, y + 3);
        }
      }
    } else {
      ctx.fillStyle = '#4b4f5c';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(this.editor.clock === null ? '' : 'Computing the spectrogram…', 12, top + Math.min(height / 2 + 4, height - 3));
    }
    ctx.fillStyle = this.drag?.kind === 'spectro' ? '#6f7588' : '#2a2c34';
    ctx.fillRect(0, top, this.width, this.drag?.kind === 'spectro' ? 2 : 1);
    // bars over it
    const first = Math.floor(this.viewStart);
    const last = Math.ceil(this.viewStart + this.trackWidth / this.pxPerBeat);
    for (let beat = Math.ceil(first / 4) * 4; beat <= last; beat += 4) {
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(this.beatToX(beat), top, 1, height);
    }
  }

  private bookmarkCache: { key: string; flags: { bookmark: Editor['bookmarks'][number]; x: number; w: number; label: string }[] } | null = null;

  /** Where the bookmarks' flags are on the ruler (name cut to fit, cached per view). */
  private bookmarkFlags() {
    const key = `${String(this.editor.version)}|${String(this.editor.bookmarks.length)}|${String(this.viewStart)}|${String(this.pxPerBeat)}|${String(this.width)}`;
    if (this.bookmarkCache?.key === key) return this.bookmarkCache.flags;
    const ctx = this.context;
    ctx.font = '600 10px system-ui, sans-serif';
    const fromBeat = this.xToBeat(GUTTER - 130);
    const toBeat = this.xToBeat(this.width + 10);
    const flags = this.editor.bookmarks
      .filter((b) => b.beat >= fromBeat && b.beat <= toBeat)
      .sort((a, b) => a.beat - b.beat)
      .map((bookmark) => {
        let label = bookmark.name;
        while (label.length > 1 && ctx.measureText(label).width > 110) label = label.slice(0, -1);
        if (label !== bookmark.name) label += '…';
        return { bookmark, x: Math.round(this.beatToX(bookmark.beat)), w: ctx.measureText(label).width + 8, label };
      })
      .filter((flag) => flag.x + flag.w > GUTTER && flag.x < this.width);
    this.bookmarkCache = { key, flags };
    return flags;
  }

  /** The bookmark whose flag is under a point of the ruler. */
  private bookmarkAt(x: number, y: number) {
    if (y > 15) return null;
    return [...this.bookmarkFlags()].reverse().find((flag) => x >= flag.x - 3 && x <= flag.x + flag.w)?.bookmark ?? null;
  }

  /** A bookmark at the song's place (asks its name). */
  async addBookmarkHere() {
    const editor = this.editor;
    if (editor.project === null) return;
    const name = await ask('Bookmark name', `Bookmark ${String(editor.bookmarks.length + 1)}`);
    if (name !== null) editor.addBookmark(editor.snapBeat(editor.playhead()), name);
  }

  private bookmarkMenu(x: number, y: number, id: string) {
    const editor = this.editor;
    const bookmark = editor.bookmarks.find((item) => item.id === id);
    if (bookmark === undefined) return;
    const colors: [string, [number, number, number]][] = [
      ['Light blue', [0.35, 0.75, 1]],
      ['Orange', [1, 0.55, 0.3]],
      ['Green', [0.5, 1, 0.5]],
      ['Pink', [1, 0.4, 0.75]],
      ['Yellow', [1, 0.9, 0.35]],
      ['Lilac', [0.7, 0.55, 1]],
    ];
    showMenu(x, y, [
      { label: bookmark.name, heading: true },
      { label: 'Rename…', hint: 'double click', action: () => void ask('Bookmark name', bookmark.name).then((name) => name !== null && editor.updateBookmark(id, (item) => (item.name = name))) },
      { label: 'Delete bookmark', action: () => editor.deleteBookmark(id) },
      null,
      { label: 'Color', heading: true },
      ...colors.map(([label, color]) => ({ label, action: () => editor.updateBookmark(id, (item) => (item.color = [...color])) })),
    ]);
  }

  /** What can be done with what is picked: mirrored, copied, deleted. */
  /** `clicked`: the event right-clicked (its colour copied, its row's events picked…). */
  private selectionMenu(x: number, y: number, clicked: LightClip | null = null) {
    const editor = this.editor;
    const count = editor.selection.size;
    const clips = editor.selectedClips().length;
    const lanes = editor.selectionLanes();
    const sides = clips + editor.selectedRaw().length === 0;
    const mirrored = (mode: 'both' | 'side' | 'color') => () => editor.setStatus(`Mirrored: ${String(editor.mirrorSides(mode))}`);
    const own = clicked !== null && editor.clipById(clicked.id) !== undefined ? clicked : null;
    showMenu(x, y, [
      { label: `Selected: ${String(count)}`, heading: true },
      { label: 'Copy colour', disabled: clicked === null, action: () => clicked !== null && editor.copyColor(clicked) },
      { label: 'Paste colour', hint: clips > 0 ? `into ${String(clips)}` : '', disabled: editor.copiedColor === null || clips === 0, action: () => editor.pasteColor() },
      null,
      { label: 'To the other side, in the other colour', hint: 'left ↔ right', disabled: sides, action: mirrored('both') },
      { label: 'Only to the other side', hint: 'same colour', disabled: sides, action: mirrored('side') },
      { label: 'Only the other colour', hint: 'left ↔ right', disabled: clips === 0, action: mirrored('color') },
      { label: 'Mirror across rows', hint: 'first row ↔ last', disabled: lanes < 2, action: () => {
        const moved = editor.mirrorAcrossRows();
        editor.setStatus(`Mirrored across rows: ${String(moved)} events`);
      } },
      { label: 'Mirror in time', hint: 'start ↔ end', disabled: clips + editor.selectedRaw().length === 0, action: () => editor.mirrorInTime() },
      null,
      { label: 'Select the whole row', hint: 'this row\'s events', disabled: own === null, action: () => own !== null && editor.selectRowOf(own) },
      { label: 'Select the same colour', disabled: own === null, action: () => own !== null && editor.selectSameColor(own) },
      { label: 'Select by criteria…', action: () => selectByDialog(editor) },
      { label: 'Adjust lights…', hint: 'brightness, hue, gradient', disabled: clips === 0, action: () => adjustDialog(editor) },
      null,
      { label: 'Gather into a group…', hint: 'one block, like an effect', disabled: clips + editor.selectedRaw().length === 0, action: () => {
        void ask('Group name', 'Group').then((name) => {
          if (name !== null && editor.groupSelection(name) !== null) editor.setStatus(`Group «${name}»`);
        });
      } },
      { label: 'Save to presets…', hint: 'and gather into a group', action: () => window.dispatchEvent(new Event('lumatic-save-preset')) },
      ...editor
        .selectedEffects()
        .filter((effect) => effect.kind === 'group' && effect.preset !== undefined)
        .slice(0, 1)
        .map((effect) => ({
          label: effect.presetSync === true ? 'Untie from the preset' : 'Like the preset again',
          hint: effect.presetSync === true ? 'changes on its own' : 'changes with all its copies',
          action: () => setGroupSync(editor, effect, effect.presetSync !== true),
        })),
      null,
      { label: 'Copy', hint: 'Ctrl+C', action: () => editor.copy() },
      { label: 'Duplicate', hint: 'Ctrl+D', action: () => editor.duplicateSelection() },
      { label: `Delete (${String(count)})`, hint: 'Delete', action: () => editor.deleteSelection() },
    ]);
  }

  /** A right click on an empty place: what was copied pasted there — into the row under the mouse
   *  (several rows copied: from it downwards, in their order) or each into the row it came from. */
  private pasteMenu(clientX: number, clientY: number, x: number, y: number) {
    const editor = this.editor;
    const info = editor.clipboardInfo();
    if (info === null) return;
    const at = this.snapView(Math.max(0, this.xToBeat(x)));
    const row = this.rowAt(y)?.row ?? null;
    const target = row !== null && (isLightRow(row) || row.kind === 'raw') ? row : null;
    const at3 = String(Math.round(at * 1000) / 1000);
    showMenu(clientX, clientY, [
      { label: `Insert (${String(info.count)}) at beat ${at3}`, heading: true },
      {
        label: target === null ? 'Into this row' : `Into the row "${target.label}"`,
        hint: info.rows > 1 ? `${String(info.rows)} rows — from this one down` : 'here',
        disabled: target === null,
        action: () => target !== null && editor.paste(at, target.key),
      },
      { label: 'As it was — into their own rows', hint: settings().paste === 'own' ? 'Ctrl+V — at the song cursor' : '', action: () => editor.paste(at) },
    ]);
  }

  /** What can be done with the picked stretch of the song. */
  private rangeMenu(x: number, y: number) {
    const editor = this.editor;
    const range = editor.songRange;
    if (range === null) return;
    const start = Math.min(range.start, range.end);
    const end = Math.max(range.start, range.end);
    const seconds = editor.beatToSeconds(end) - editor.beatToSeconds(start);
    showMenu(x, y, [
      { label: `Selected: ${seconds.toFixed(2)} from`, heading: true },
      { label: 'Make it the song preview', hint: 'Info.dat — right away', action: () => void editor.previewFromRange() },
      { label: 'Play in a loop', hint: 'L, Esc to stop', action: () => editor.toggleLoop() },
      { label: 'Deselect', hint: 'Esc', action: () => editor.setSongRange(null) },
      ...(this.notesMode
        ? [{ label: 'Select objects in it…', hint: 'by kind, colour, direction, cells', action: () => noteSelectDialog(editor) }]
        : [
            { label: 'Select events in it…', hint: 'by rows, color', action: () => selectByDialog(editor) },
            { label: 'Lights from sound…', hint: 'kick, snare, hi-hat hits', action: () => soundDialog(editor) },
            { label: 'Ring glitch here…', hint: 'scratches, glitches', disabled: editor.ringInfo.length === 0, action: () => ringGlitchDialog(editor, null) },
          ]),
      null,
      { label: 'Spectrogram settings…', action: () => this.openSpectroPanel(x, y - 200) },
    ]);
  }

  private gridWheel = 0;

  /** The grid a step finer or coarser (Alt+wheel, the keys). */
  stepGrid(finer: boolean) {
    const editor = this.editor;
    editor.snap = nextGrid(editor.snap, finer);
    this.redraw();
    this.syncPlayControls();
    editor.setStatus(`Grid: ${GRIDS.find(([value]) => Math.abs(value - editor.snap) < 1e-9)?.[1] ?? ''}`);
  }

  /** Where the grid and speed stand now (under the spectrogram's name or in the overview line). */
  private playPlacedRoomy = true;

  /** The grid and the playback speed (a slider; double click — 1×). */
  private playControls(compact: boolean) {
    const editor = this.editor;
    const box = document.createElement('div');
    box.className = `th-play${compact ? ' compact' : ''}`;
    const grid = document.createElement('select');
    grid.className = 'th-grid';
    grid.title = 'Grid: which beats events snap to';
    for (const [value, label] of GRIDS) grid.append(Object.assign(document.createElement('option'), { value: String(value), textContent: label }));
    grid.addEventListener('change', () => {
      editor.snap = Number(grid.value);
      this.redraw();
      grid.blur();
    });
    const speed = document.createElement('input');
    speed.type = 'range';
    speed.className = 'th-speed';
    speed.min = String(MIN_RATE);
    speed.max = String(MAX_RATE);
    speed.step = '0.05';
    speed.title = 'Playback speed (the pitch changes along with it). Double click — normal';
    const value = document.createElement('span');
    value.className = 'th-speed-value';
    speed.addEventListener('input', () => editor.setRate(Number(speed.value)));
    speed.addEventListener('dblclick', () => editor.setRate(1));
    const label = (text: string, ...items: HTMLElement[]) => {
      const wrap = document.createElement('label');
      wrap.append(Object.assign(document.createElement('span'), { className: 'th-play-name', textContent: text }), ...items);
      return wrap;
    };
    if (!this.notesMode) {
      const layerRow = document.createElement('div');
      layerRow.className = 'th-layer-row';
      const sceneSide = this.animMode;
      const layers = sceneSide ? editor.sceneLayers() : editor.lightLayers();
      const active = sceneSide ? editor.activeSceneLayer : editor.activeLightLayer;
      layerRow.dataset.layerKey = `${sceneSide ? 'scene' : 'lights'}|${layers.join(',')}|${String(active)}`;
      layerRow.append(
        Object.assign(document.createElement('span'), { className: 'th-play-name', textContent: tr('Layer') }),
        layerDrum({
          key: sceneSide ? 'scene' : 'lights',
          layers,
          active,
          onSelect: (layer) => (sceneSide ? editor.setActiveSceneLayer(layer) : editor.setActiveLightLayer(layer)),
          onCreate: () => (sceneSide ? editor.createSceneLayer() : editor.createLightLayer()),
        }),
      );
      box.append(layerRow);
    }
    box.append(label(tr('Grid'), grid), label(compact ? '' : tr('Speed'), speed, value));
    queueMicrotask(() => this.syncPlayControls());
    return box;
  }

  /** The grid, speed and layer drum controls showing what the editor has. */
  syncPlayControls() {
    const editor = this.editor;
    const grid = this.headers.querySelector<HTMLSelectElement>('.th-grid');
    if (grid !== null && document.activeElement !== grid) {
      const known = GRIDS.find(([value]) => Math.abs(value - editor.snap) < 1e-9);
      grid.value = String(known?.[0] ?? 0.25);
    }
    const speed = this.headers.querySelector<HTMLInputElement>('.th-speed');
    if (speed !== null && document.activeElement !== speed) speed.value = String(editor.rate);
    const value = this.headers.querySelector<HTMLElement>('.th-speed-value');
    if (value !== null) value.textContent = `${String(Math.round(editor.rate * 100) / 100)}×`;
    const layerRow = this.headers.querySelector<HTMLElement>('.th-layer-row');
    if (layerRow !== null) {
      layerRow.hidden = this.notesMode;
      if (!this.notesMode) {
        const sceneSide = this.animMode;
        const layers = sceneSide ? editor.sceneLayers() : editor.lightLayers();
        const active = sceneSide ? editor.activeSceneLayer : editor.activeLightLayer;
        const nextKey = `${sceneSide ? 'scene' : 'lights'}|${layers.join(',')}|${String(active)}`;
        if (layerRow.dataset.layerKey !== nextKey) {
          layerRow.dataset.layerKey = nextKey;
          const oldDrum = layerRow.querySelector('.layer-drum');
          const fresh = layerDrum({
            key: sceneSide ? 'scene' : 'lights',
            layers,
            active,
            onSelect: (layer) => (sceneSide ? editor.setActiveSceneLayer(layer) : editor.setActiveLightLayer(layer)),
            onCreate: () => (sceneSide ? editor.createSceneLayer() : editor.createLightLayer()),
          });
          if (oldDrum !== null) oldDrum.replaceWith(fresh);
          else layerRow.append(fresh);
        }
      }
    }
  }

  /** The spectrogram's settings: height, frequencies, level floor, contrast. */
  openSpectroPanel(x: number, y: number) {
    const body = document.createElement('div');
    body.className = 'ce-panel-body';
    const title = document.createElement('div');
    title.className = 'ce-menu-heading';
    title.style.padding = '0';
    title.textContent = 'Spectrogram';
    const presets = document.createElement('div');
    presets.className = 'ce-panel-buttons';
    for (const [label, height] of [['Hide', 0], ['Low', 50], ['Medium', 110], ['High', 200], ['Very high', 320]] as const) {
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', () => {
        this.setLook({ height });
        sync();
      });
      presets.append(button);
    }
    // (frequencies on a log scale: a slider position 0…1000 ↔ 30 Hz…16 kHz)
    const toHz = (value: number) => DEFAULT_LOOK.lowHz * (DEFAULT_LOOK.highHz / DEFAULT_LOOK.lowHz) ** (value / 1000);
    const fromHz = (hz: number) => (Math.log(hz / DEFAULT_LOOK.lowHz) / Math.log(DEFAULT_LOOK.highHz / DEFAULT_LOOK.lowHz)) * 1000;
    const rows: { input: HTMLInputElement; value: HTMLElement; read: () => number; show: () => string }[] = [];
    const slider = (label: string, min: number, max: number, step: number, read: () => number, show: () => string, write: (value: number) => void, hint: string) => {
      const row = document.createElement('label');
      row.className = 'ce-panel-row';
      row.title = hint;
      const name = document.createElement('span');
      name.textContent = label;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      const value = document.createElement('span');
      value.className = 'ce-panel-value';
      input.addEventListener('input', () => {
        write(Number(input.value));
        sync();
      });
      row.append(name, input, value);
      rows.push({ input, value, read, show });
      return row;
    };
    const look = () => this.look;
    body.append(
      title,
      presets,
      slider('Height', 0, 400, 2, () => look().height, () => `${String(Math.round(look().height))} px`, (value) => this.setLook({ height: value }), 'The height can also be changed with the mouse: drag the spectrogram\'s top edge'),
      slider('Frequencies from', 0, 1000, 1, () => fromHz(look().lowHz), () => hzLabel(look().lowHz), (value) => this.setLook({ lowHz: Math.min(toHz(value), look().highHz / 1.5) }), 'The lower edge of the shown frequencies'),
      slider('to', 0, 1000, 1, () => fromHz(look().highHz), () => hzLabel(look().highHz), (value) => this.setLook({ highHz: Math.max(toHz(value), look().lowHz * 1.5) }), 'The upper edge of the shown frequencies'),
      slider('Threshold', 0, 0.85, 0.01, () => look().floor, () => `${String(Math.round(look().floor * 100))} %`, (value) => this.setLook({ floor: value }), 'Quiet sound below the threshold stays dark: hits and vocals stand out'),
      slider('Contrast', 0.4, 3, 0.05, () => look().contrast, () => look().contrast.toFixed(2), (value) => this.setLook({ contrast: value }), 'More — darker background and brighter loud parts'),
    );
    const reset = document.createElement('div');
    reset.className = 'ce-panel-buttons';
    const resetButton = document.createElement('button');
    resetButton.textContent = 'As it was';
    resetButton.addEventListener('click', () => {
      this.setLook({ ...DEFAULT_LOOK });
      sync();
    });
    reset.append(resetButton);
    body.append(reset);
    const sync = () => {
      for (const row of rows) {
        if (document.activeElement !== row.input) row.input.value = String(row.read());
        row.value.textContent = row.show();
      }
    };
    sync();
    showPanel(x, y, body);
  }

  // ----- headers -------------------------------------------------------------------------------------

  renderHeaders(force = false) {
    this.fitRows();
    const editor = this.editor;
    const rows = this.allRows();
    const key = `${editor.tab}|${String(this.animTree)}|${String(editor.activeLightLayer)}:${editor.lightLayers().join(',')}|${String(editor.activeSceneLayer)}:${editor.sceneLayers().join(',')}|${this.animTree ? this.anim.layoutKey() : ''}|${[...this.boxOpen].join(',')}|${[...this.boxCats].join(',')}|${rows.map((row) => row.key + (row.kind === 'group' || row.kind === 'custom' ? (row.expanded ? '+' : '-') + row.label : '')).join(',')}|${String(editor.pickedLight?.type)}:${String(editor.pickedLight?.id)}|${[...editor.lightSelection].join(',')}|${String(editor.focus)}|${String(editor.project !== null)}|${String(this.boxView)}`;
    if (!force && key === this.headerKey) return;
    this.headerKey = key;
    const box = this.headers;
    box.replaceChildren();
    const list = document.createElement('div');
    list.className = 'th-rows';
    if (this.notesMode) {
      // (the notes side: its four lanes, the grid's columns left to right)
      const tools = document.createElement('div');
      tools.className = 'th-ruler';
      tools.style.height = `${String(RULER_H)}px`;
      tools.style.lineHeight = `${String(RULER_H)}px`;
      tools.textContent = 'Grid columns (left to right)';
      box.append(tools);
      list.classList.add('th-lanes');
      for (let lane = 0; lane < 4; lane++) {
        const item = document.createElement('div');
        item.className = 'th-lane';
        item.innerHTML = `<b>${String(lane + 1)}</b><span>${lane < 2 ? 'left half' : 'right half'}</span>`;
        item.title = 'The dots right of a note show its row: lower — bottom, middle — middle, upper — top';
        list.append(item);
      }
    } else if (this.boxMode) {
      // (the map's own light groups: named on the timeline itself)
      const tools = document.createElement('div');
      tools.className = 'th-ruler';
      tools.style.height = `${String(RULER_H)}px`;
      tools.style.lineHeight = `${String(RULER_H)}px`;
      tools.append(this.boxToggle());
      box.append(tools);
      const hint = document.createElement('div');
      hint.className = 'nm-dim';
      hint.style.cssText = 'padding:8px 10px;font-size:11px;line-height:1.5;white-space:normal';
      hint.textContent = this.animMode ? 'Game rotation, translation and light-effect blocks. Read-only: click a block to jump to it. Shift + wheel scrolls groups.' : 'Game light-colour blocks. Read-only: click a block to jump to it. Shift + wheel scrolls groups.';
      list.append(hint);
    } else if (this.animMode) {
      box.append(this.sceneHeaderTools());
      list.addEventListener('wheel', (event) => {
        event.preventDefault();
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        this.wheelRows(event.deltaY !== 0 ? event.deltaY : event.deltaX);
      }, { passive: false });
      const lines = this.anim.lines();
      if (lines.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'nm-dim';
        empty.style.cssText = 'padding:10px;font-size:11.5px;line-height:1.45;white-space:normal';
        empty.textContent = tr('No rows shown. Select an object in 3D/tree, create a group (＋ Group), or switch the filter to “All”.');
        list.append(empty);
      } else {
        for (const line of lines) list.append(this.sceneHeaderRow(line));
        const tail = document.createElement('div');
        tail.style.height = this.fillSpace ? '0px' : '400px';
        list.append(tail);
      }
    } else box.append(this.headerTools());
    if (this.alt === null) {
      list.addEventListener('wheel', (event) => {
        event.preventDefault();
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        this.wheelRows(event.deltaY !== 0 ? event.deltaY : event.deltaX);
      }, { passive: false });
      for (const row of rows) list.append(this.headerRow(row));
      const tail = document.createElement('div');
      tail.style.height = this.fillSpace ? '0px' : '400px';
      list.append(tail);
    }
    const spectro = document.createElement('div');
    spectro.className = 'th-spectro';
    const spectroHeight = this.spectroHeight;
    spectro.style.height = `${String(spectroHeight)}px`;
    spectro.style.display = spectroHeight <= 0 ? 'none' : '';
    if (spectroHeight >= 22) {
      const settings = document.createElement('button');
      settings.textContent = '⚙';
      settings.title = 'Spectrogram settings: height, frequencies, brightness';
      settings.addEventListener('click', (event) => {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        this.openSpectroPanel(rect.right + 4, rect.top);
      });
      const head = document.createElement('div');
      head.className = 'th-spectro-head';
      head.append(Object.assign(document.createElement('span'), { textContent: 'Spectrogram' }), settings);
      spectro.append(head);
    }
    // the grid and the playback speed: under the rows' names (in the overview line when there is no room)
    const roomy = spectroHeight >= PLAY_ROOM;
    this.playPlacedRoomy = roomy;
    if (roomy) spectro.append(this.playControls(false));
    spectro.title = 'Drag the spectrogram\'s top edge with the mouse; right click — settings';
    spectro.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.openSpectroPanel(event.clientX, event.clientY);
    });
    const nav = document.createElement('div');
    nav.className = 'th-nav';
    nav.style.height = `${String(NAV_H)}px`;
    if (roomy) nav.textContent = 'Whole song';
    else nav.append(this.playControls(true));
    if (spectroHeight <= 0) {
      // (the spectrogram hidden: brought back from here)
      const show = document.createElement('button');
      show.className = 'th-tool';
      show.textContent = '▴ spectr.';
      show.title = 'Show the spectrogram (its settings — right click here)';
      show.style.cssText = 'float:right;margin-top:-3px;padding:0 6px;font-size:11px';
      show.addEventListener('click', () => this.setLook({ height: DEFAULT_LOOK.height }));
      nav.append(show);
    }
    nav.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.openSpectroPanel(event.clientX, event.clientY - 220);
    });
    nav.title = 'Song overview: drag the frame to scroll, its edges to zoom; click — go there. The red line is the cursor';
    box.append(list, spectro, nav);
    this.needsDraw = true;
  }

  /** Toolbar over Scene timeline row names (mirrors Lights headerTools). */
  private sceneHeaderTools() {
    const editor = this.editor;
    const tools = document.createElement('div');
    tools.className = 'th-ruler th-scene-ruler';
    tools.style.height = `${String(RULER_H)}px`;
    const btn = (label: string, title: string, action: (event: MouseEvent) => void, disabled = false) => {
      const item = document.createElement('button');
      item.className = 'th-tool';
      item.textContent = label;
      item.title = title;
      item.disabled = disabled;
      item.addEventListener('click', action);
      return item;
    };
    const filterNames = { animated: 'Active', selected: 'Picked', all: 'All' } as const;
    if (editor.sceneFocusPath.length > 0) {
      tools.append(btn('←', tr('Back to all groups and objects'), () => editor.leaveSceneGroup(editor.sceneFocusPath.length - 1)));
      const curGroup = editor.sceneGroupById(editor.sceneFocusPath.at(-1)!);
      const crumb = Object.assign(document.createElement('span'), { className: 'th-crumb', textContent: curGroup?.name ?? tr('Group') });
      crumb.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;font-weight:600;padding:0 4px';
      crumb.title = editor.sceneFocusPath.map((id) => editor.sceneGroupById(id)?.name ?? id).join(' / ');
      tools.append(crumb);
    } else {
      tools.append(
        btn(`${tr(filterNames[editor.sceneFilter])} ▾`, tr('Which Scene rows to show on the timeline'), (event) => {
          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
          showMenu(rect.left, rect.bottom + 2, [
            { label: `${editor.sceneFilter === 'animated' ? '● ' : ''}${tr('Animated & picked')}`, action: () => editor.setSceneFilter('animated') },
            { label: `${editor.sceneFilter === 'selected' ? '● ' : ''}${tr('Selected only')}`, action: () => editor.setSceneFilter('selected') },
            { label: `${editor.sceneFilter === 'all' ? '● ' : ''}${tr('All objects & groups')}`, action: () => editor.setSceneFilter('all') },
          ]);
        }),
      );
    }
    const selCount = editor.envSelection.filter((k) => k.startsWith('o:') || k.startsWith('g:') || k.startsWith('m:')).length;
    tools.append(
      btn(selCount > 0 ? `＋ Group (${String(selCount)})` : '＋ Group', tr('Create a group or nested subgroup from selected objects (Ctrl+G)'), () => {
        editor.groupSelectedScene();
      }, editor.project === null),
    );
    // Allow dropping a dragged subgroup onto the ruler bar to move it back to top-level root
    tools.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes('text/scene-group')) return;
      event.preventDefault();
      tools.classList.add('drop-target');
    });
    tools.addEventListener('dragleave', () => tools.classList.remove('drop-target'));
    tools.addEventListener('drop', (event) => {
      tools.classList.remove('drop-target');
      const dragged = event.dataTransfer?.getData('text/scene-group');
      if (!dragged) return;
      event.preventDefault();
      editor.moveSceneGroup(dragged, null);
    });
    tools.append(
      btn('⋯', tr('Timeline channels, grouping templates, GLS groups and shortcuts'), (event) => {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        const prefs = editor.sceneTimelinePrefs;
        const hidden = new Set(prefs.hiddenChannels);
        const chanItem = (id: 'position' | 'rotation' | 'scale' | 'color' | 'motions', label: string) => ({
          label: `${hidden.has(id) ? '   ' : '● '}${tr(label)}`,
          action: () => editor.toggleSceneChannelHidden(id),
        });
        showMenu(rect.left, rect.bottom + 2, [
          { label: tr('Visible timeline channels'), heading: true },
          chanItem('position', 'Position'),
          chanItem('rotation', 'Turn'),
          chanItem('scale', 'Scale'),
          chanItem('color', 'Color'),
          chanItem('motions', 'Effects / motions'),
          ...(hidden.size > 0 ? [{ label: tr('Show all channels'), action: () => editor.setSceneTimelinePrefs({ hiddenChannels: [] }) }] : []),
          null,
          { label: `${prefs.hideEmptyChannels ? '● ' : '   '}${tr('Hide empty channels')}`, action: () => editor.setSceneTimelinePrefs({ hideEmptyChannels: !prefs.hideEmptyChannels }) },
          { label: `${prefs.compactRows ? '● ' : '   '}${tr('Compact rows')}`, action: () => editor.setSceneTimelinePrefs({ compactRows: !prefs.compactRows }) },
          { label: `${prefs.showArrayCopies ? '● ' : '   '}${tr('Show array copies')}`, action: () => editor.setSceneTimelinePrefs({ showArrayCopies: !prefs.showArrayCopies }) },
          null,
          { label: tr('Auto-group templates'), heading: true },
          { label: tr('By base name'), hint: tr('same-name objects'), action: () => editor.createSceneGroupsFromTemplate('byName') },
          { label: tr('Left / Right sides'), hint: 'X < 0 / X > 0', action: () => editor.createSceneGroupsFromTemplate('sides') },
          { label: tr('All custom shapes'), action: () => editor.createSceneGroupsFromTemplate('shapes') },
          { label: tr('All scene lights'), action: () => editor.createSceneGroupsFromTemplate('lamps') },
          null,
          { label: this.boxView ? tr('◂ Back to Scene rows') : tr('GLS groups (read-only)'), action: () => { this.boxView = !this.boxView; this.scrollY = 0; this.renderHeaders(true); } },
          null,
          { label: tr('? Timeline tips'), action: () => editor.setStatus(tr('▸ expands groups, channels & curves · Alt+drag copies motion blocks · Double-click adds key/motion · Ctrl+G groups selected')) },
        ]);
      }, editor.project === null),
    );
    return tools;
  }

  /** One DOM row inside #track-headers for the Scene timeline (pixel-aligned with AnimLanes). */
  private sceneHeaderRow(line: SceneTimelineLine) {
    const editor = this.editor;
    const item = document.createElement('div');
    const isGroup = line.kind === 'group';
    const isObj = line.kind === 'object';
    const isPart = line.kind === 'part';
    const selected = isGroup ? editor.selectedSceneGroupId === line.group?.id : isObj ? editor.envSelection.includes(line.key) : false;
    item.className = `th-row ${isGroup ? 'th-custom' : isObj ? 'th-group' : 'th-light'}${line.height < 25 ? ' compact' : ''}${selected ? ' selected' : ''}${line.open === true ? ' th-curve-open' : ''}`;
    item.style.height = `${String(line.height)}px`;
    item.style.paddingLeft = `${String(6 + line.depth * 14)}px`;
    if (line.expandable) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'th-toggle';
      toggle.textContent = line.expanded ? '▾' : '▸';
      toggle.title = isPart ? tr('Show or hide value curves') : tr('Expand or collapse');
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        if (isPart && line.part !== undefined) editor.toggleCurve(line.key, line.part);
        else editor.toggleSceneRow(line.key);
        this.renderHeaders(true);
      });
      item.append(toggle);
    } else {
      const spacer = document.createElement('span');
      spacer.style.cssText = 'width:16px;flex-shrink:0';
      item.append(spacer);
    }
    const swatch = document.createElement('span');
    swatch.className = 'th-swatch';
    swatch.style.background = line.color;
    item.append(swatch);
    const label = document.createElement('span');
    label.className = 'th-name';
    label.textContent = line.name;
    label.title = line.name;
    item.append(label);
    if (line.rig === true) {
      const badge = document.createElement('span');
      badge.className = 'th-rig-badge';
      badge.textContent = 'NE';
      badge.title = tr('Pivot rig (AssignTrackParent — requires Noodle Extensions)');
      item.append(badge);
    }
    if (line.count !== undefined) {
      const count = document.createElement('span');
      count.className = 'th-count';
      count.textContent = String(line.count);
      item.append(count);
    }
    if (isGroup && line.group !== undefined) {
      const gid = line.group.id;
      const enter = document.createElement('button');
      enter.type = 'button';
      enter.className = 'th-enter';
      enter.textContent = '⤵';
      enter.title = tr('Focus on this group and its subgroups');
      enter.addEventListener('click', (event) => {
        event.stopPropagation();
        editor.enterSceneGroup(gid);
        this.renderHeaders(true);
      });
      item.append(enter);
    }
    item.addEventListener('click', (event) => {
      if (isGroup && line.group !== undefined) {
        editor.selectSceneGroup(line.group.id);
      } else if (line.key.startsWith('m:')) {
        editor.showMaterial(line.key.slice(2));
      } else if (line.key.startsWith('grp:')) {
        editor.selectSceneGroup(line.key.slice(4));
      } else {
        editor.selectEnv([line.key], event.ctrlKey || event.metaKey ? 'toggle' : 'replace');
      }
    });
    item.addEventListener('dblclick', () => {
      if (isPart && line.part !== undefined) editor.toggleCurve(line.key, line.part);
      else if (line.expandable) editor.toggleSceneRow(line.key);
      this.renderHeaders(true);
    });
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (isGroup && line.group !== undefined) {
        const g = line.group;
        const picked = editor.envSelection.filter((k) => k.startsWith('o:') || k.startsWith('g:') || k.startsWith('m:'));
        const parentId = editor.sceneGroupParentId(g.id);
        const canSplit = editor.sceneGroupElementCount(g.id) >= 2 && g.members.length > 0;
        showMenu(event.clientX, event.clientY, [
          { label: g.name, heading: true },
          { label: tr('Select members'), action: () => editor.selectSceneGroup(g.id) },
          { label: tr('⤵ Enter group'), action: () => { editor.enterSceneGroup(g.id); this.renderHeaders(true); } },
          { label: tr('Rename…'), action: () => void ask(tr('Group name'), g.name).then((next) => next !== null && editor.updateSceneGroup(g.id, { name: next })) },
          null,
          { label: picked.length > 0 ? tr('＋ Subgroup from selected ({0})', picked.length) : tr('＋ New subgroup'), action: () => editor.addSceneGroup('', picked, { parentId: g.id }) },
          { label: tr('＋ Add selected to group'), disabled: picked.length === 0, action: () => editor.setSceneGroupMembers(g.id, picked, 'add') },
          ...(canSplit
            ? [
                null,
                { label: tr('Split into subgroups'), heading: true },
                { label: tr('Left / Right'), hint: 'X < 0 / X ≥ 0', action: () => editor.splitSceneGroup(g.id, 'sides') },
                { label: tr('Odd / Even'), hint: '1,3… / 2,4…', action: () => editor.splitSceneGroup(g.id, 'alternate') },
                { label: tr('First / Second half'), action: () => editor.splitSceneGroup(g.id, 'halves') },
                { label: tr('Equal parts'), action: () => editor.splitSceneGroup(g.id, 'chunks') },
              ]
            : []),
          ...(parentId !== null ? [null, { label: tr('↖ Move to top level'), action: () => editor.moveSceneGroup(g.id, null) }] : []),
          null,
          { label: tr('⧉ Duplicate group (with objects)'), hint: 'Ctrl+D', action: () => editor.duplicateSceneGroup(g.id, false) },
          { label: tr('⇋ Mirror copy of group (X)'), hint: tr('left to right'), action: () => editor.duplicateSceneGroup(g.id, true) },
          null,
          { label: g.rig === true ? tr('● Pivot rig (Noodle)') : tr('Enable pivot rig (Noodle)'), action: () => editor.updateSceneGroup(g.id, { rig: g.rig !== true }) },
          null,
          ...(editor.hasMotionClipboard() ? [{ label: tr('Paste effect'), hint: 'Ctrl+V', action: () => editor.pasteMotion(`grp:${g.id}`) }] : []),
          { label: tr('＋ Motion from playhead'), heading: true },
          ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(`grp:${g.id}`, kind) })),
          null,
          { label: tr('Ungroup (keep members)'), action: () => editor.ungroupSceneGroup(g.id) },
          { label: tr('🗑 Delete group'), action: () => editor.removeSceneGroup(g.id) },
        ]);
      } else if (isObj) {
        const allGroups = editor.allSceneGroupsFlat();
        const parts = editor.partsOfKey(line.key);
        const canMotion = line.key.startsWith('o:') || line.key.startsWith('g:');
        showMenu(event.clientX, event.clientY, [
          { label: line.name, heading: true },
          ...(parts.length > 0 ? [{ label: tr('◆ Key all at playhead'), action: () => editor.addAnimKeys([line.key], parts.slice(0, 3)) }] : []),
          ...(canMotion
            ? [
                null,
                ...(editor.hasMotionClipboard() ? [{ label: tr('Paste effect'), hint: 'Ctrl+V', action: () => editor.pasteMotion(line.key) }] : []),
                { label: tr('＋ Motion from playhead'), heading: true },
                ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(line.key, kind) })),
              ]
            : []),
          null,
          { label: tr('＋ New group with this'), action: () => editor.addSceneGroup(line.name, [line.key]) },
          ...(allGroups.length > 0 ? [null, { label: tr('Add to group'), heading: true }, ...allGroups.map(({ group: g, depth }) => ({ label: `${'  '.repeat(depth)}${depth > 0 ? '↳ ' : ''}${g.name}`, action: () => editor.setSceneGroupMembers(g.id, [line.key], 'add') }))] : []),
          null,
          { label: tr('✕ Remove animation'), disabled: editor.animOf(line.key) === undefined, action: () => editor.clearAnims([line.key]) },
        ]);
      } else if (line.kind === 'part' && line.part !== undefined) {
        showMenu(event.clientX, event.clientY, [
          { label: line.name, heading: true },
          { label: tr('Hide “{0}” row everywhere', line.name), action: () => editor.toggleSceneChannelHidden(line.part!) },
        ]);
      } else if (line.kind === 'motions') {
        showMenu(event.clientX, event.clientY, [
          { label: line.name, heading: true },
          { label: tr('Hide “{0}” row everywhere', line.name), action: () => editor.toggleSceneChannelHidden('motions') },
        ]);
      }
    });
    // Drag-to-reorder OR nest into any SceneGroup/subgroup (top/bottom 25% = reorder, middle 50% = nest as subgroup!)
    if (isGroup && line.group !== undefined) {
      const gid = line.group.id;
      item.draggable = true;
      item.addEventListener('dragstart', (event) => {
        event.dataTransfer?.setData('text/scene-group', gid);
      });
      item.addEventListener('dragover', (event) => {
        if (!event.dataTransfer?.types.includes('text/scene-group') && !event.dataTransfer?.types.includes('text/scene-tool')) return;
        event.preventDefault();
        item.classList.add('drop-target');
      });
      item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
      item.addEventListener('drop', (event) => {
        item.classList.remove('drop-target');
        const toolRaw = event.dataTransfer?.getData('text/scene-tool');
        if (toolRaw) {
          event.preventDefault();
          try {
            const tool = JSON.parse(toolRaw) as NonNullable<Editor['sceneTool']>;
            editor.applySceneTool(`grp:${gid}`, editor.snapBeat(editor.playhead()), undefined, tool);
          } catch {
            /* ignore */
          }
          return;
        }
        const dragged = event.dataTransfer?.getData('text/scene-group');
        if (!dragged || dragged === gid) return;
        event.preventDefault();
        const rect = item.getBoundingClientRect();
        const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
        if (ratio < 0.25) editor.reorderSceneGroup(dragged, gid, true);
        else if (ratio > 0.75) editor.reorderSceneGroup(dragged, gid, false);
        else editor.moveSceneGroup(dragged, gid);
      });
    }
    return item;
  }

  /** Over the row names: going back out of a group, or making groups. */
  private headerTools() {
    const editor = this.editor;
    const tools = document.createElement('div');
    tools.className = 'th-ruler';
    tools.style.height = `${String(RULER_H)}px`;
    const button = (label: string, title: string, action: (event: MouseEvent) => void, disabled = false) => {
      const item = document.createElement('button');
      item.className = 'th-tool';
      item.textContent = label;
      item.title = title;
      item.disabled = disabled;
      item.addEventListener('click', action);
      return item;
    };
    if (editor.focus !== null) {
      tools.append(button('◂', 'Leave the group (Esc)', () => editor.enterGroup(null)));
      const path = editor.focusPath();
      path.forEach((group, index) => {
        const crumb = document.createElement('button');
        crumb.className = `th-crumb${index === path.length - 1 ? ' current' : ''}`;
        crumb.textContent = group.name;
        crumb.title = group.name;
        crumb.addEventListener('click', () => editor.enterGroup(group.id));
        if (index > 0) tools.append(Object.assign(document.createElement('span'), { className: 'th-crumb-sep', textContent: '›' }));
        tools.append(crumb);
      });
      return tools;
    }
    const count = editor.lightSelection.size;
    tools.append(
      button(count > 0 ? `＋ Group (${String(count)})` : '＋ Group', 'Group the picked light IDs (Ctrl+G). Pick them in the light rows or on the mini map', () => void this.groupSelected(), count === 0 || editor.project === null),
    );
    tools.append(
      button('Templates ▾', 'Ready-made groups: rings, lasers in pairs, lights in order', (event) => {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        showMenu(rect.left, rect.bottom + 2, this.templateMenu());
      }, editor.project === null),
    );
    return tools;
  }

  /** The templates menu: ring groups, laser pairs, lights in order. */
  private templateMenu(): MenuItem[] {
    const editor = this.editor;
    const items: MenuItem[] = [];
    const types = [...editor.lightsByType.keys()].sort((a, b) => a - b);
    for (const type of editor.ringTypes()) {
      items.push({ label: `Rings — ${lightGroupName(type)}`, heading: true });
      items.push({ label: 'By rings', hint: 'one event — one ring', action: () => editor.ringPreset(type, 'rings') });
      items.push({ label: 'By lines', hint: 'one event — one line', action: () => editor.ringPreset(type, 'lines') });
    }
    const moving = editor.movingLasers();
    if (moving.left.length + moving.right.length > 0) {
      items.push({ label: `Moving lasers (${String(moving.left.length + moving.right.length)})`, heading: true });
      items.push({ label: 'By sides', hint: 'rotating ones only: left, right', action: () => editor.movingLasersPreset('sides') });
      items.push({ label: 'In pairs', hint: 'near left with near right…', action: () => editor.movingLasersPreset('pairs') });
    }
    if (types.includes(2) && types.includes(3)) {
      items.push({ label: 'Left + right lasers', heading: true });
      items.push({ label: 'In pairs', hint: 'near left with near right…', action: () => editor.laserPreset('pairs', 2, 3) });
      items.push({ label: 'By sides', hint: 'left, then right', action: () => editor.laserPreset('sides', 2, 3) });
    }
    if (types.includes(0)) {
      items.push({ label: lightGroupName(0), heading: true });
      items.push({ label: 'Mirrored pairs', hint: 'left and right halves', action: () => editor.laserPreset('pairs', 0, null) });
      items.push({ label: 'By sides', action: () => editor.laserPreset('sides', 0, null) });
    }
    const replaced = editor.replacedTypes();
    const removed = editor.removedTypes();
    if (replaced.size > 0 || removed.length > 0) {
      items.push({ label: 'Hidden rows', heading: true });
      for (const [type, id] of replaced) items.push({ label: `Redo "${lightGroupName(type)}"`, hint: `in its place — "${findGroup(editor.groups, id)?.group.name ?? ''}"`, action: () => editor.restoreType(type) });
      for (const type of removed) items.push({ label: `Redo «${lightGroupName(type)}»`, hint: 'deleted', action: () => editor.bringBackType(type) });
    }
    items.push({ label: 'A group\'s lights in order', heading: true });
    for (const type of types) {
      items.push({ label: `${lightGroupName(type)}: left to right`, action: () => editor.orderedPreset(type, 'x') });
      items.push({ label: `${lightGroupName(type)}: near to far`, action: () => editor.orderedPreset(type, 'z') });
    }
    return items;
  }

  async groupSelected() {
    const editor = this.editor;
    if (editor.lightSelection.size === 0) return;
    const name = await ask('Group name', `Group ${String(editor.groups.length + 1)}`);
    if (name !== null) editor.groupSelectedLights(name);
  }

  private headerRow(row: Row) {
    const editor = this.editor;
    const item = document.createElement('div');
    item.className = `th-row th-${row.kind}`;
    item.style.height = `${String(this.rowHeight(row))}px`;
    if (this.rowScale < 0.85) item.classList.add('compact');
    item.style.paddingLeft = `${String(8 + row.depth * 14 + (row.kind === 'light' ? 22 : 0))}px`;
    item.dataset.key = row.key;
    const toggle = (expanded: boolean, enabled: boolean, title: string, act: () => void) => {
      const button = document.createElement('button');
      button.className = 'th-toggle';
      button.textContent = expanded ? '▾' : '▸';
      button.title = title;
      button.disabled = !enabled;
      button.addEventListener('mousedown', (event) => event.stopPropagation());
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        act();
      });
      return button;
    };
    const swatch = (hue: number) => {
      const mark = document.createElement('span');
      mark.className = 'th-swatch';
      mark.style.background = `hsl(${String(hue)} 70% 55%)`;
      return mark;
    };
    const text = (value: string, className: string) => {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = value;
      return span;
    };
    if (row.kind === 'group') {
      item.append(
        toggle(row.expanded, row.lights.length > 0, row.expanded ? 'Collapse' : `Expand (${String(row.lights.length)} light ID)`, () => editor.toggleExpanded(row.type)),
        swatch(groupHue(row.type)),
        text(row.label, 'th-name'),
        text(row.lights.length > 0 ? String(row.lights.length) : '', 'th-count'),
      );
      item.title = `${tr('Light group (event type {0}; in other environments — “{1}”).', row.type, classicGroupName(row.type))} ${tr('Click — pick its lights; with a stretch of the song picked — also select its events in it (click again — clear). Right click — actions')}`;
      item.addEventListener('click', (event) => {
        if (!this.headerDragged) this.pickRow(row, editor.rowLights(row).map((light) => lightKey(light.type, light.id)), null, event.ctrlKey || event.metaKey || event.shiftKey);
      });
      item.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        showMenu(event.clientX, event.clientY, [
          { label: row.expanded ? 'Collapse' : 'Expand light IDs', action: () => editor.toggleExpanded(row.type), disabled: row.lights.length === 0 },
          { label: 'Pick all lights', action: () => editor.selectLights(row.lights.map((id) => lightKey(row.type, id))) },
          { label: 'Group of all its lights', action: () => void ask('Group name', row.label).then((name) => name !== null && editor.addGroup(name, row.lights.map((id) => ({ kind: 'light', type: row.type, id })))) },
          ...(editor.ringTypes().includes(row.type)
            ? [null, { label: 'Group by rings', hint: 'one event — one ring', action: () => editor.ringPreset(row.type, 'rings') }, { label: 'Group by lines', hint: 'one event — one line', action: () => editor.ringPreset(row.type, 'lines') }]
            : []),
          null,
          { label: 'Lights from sound…', hint: 'kick, snare, hi-hat hits', action: () => soundDialog(editor, row) },
          null,
          { label: 'Delete row', hint: 'bring it back — in “Templates”', action: () => {
            if (window.confirm(`Remove the row "${row.label}" from the timeline? Its events stay in the map (visible in the groups with its lamps); the row can be restored in "Templates" → "Hidden rows".`)) editor.removeType(row.type);
          } },
        ]);
      });
    } else if (row.kind === 'custom') {
      const group = row.group;
      const lights = groupLights(group);
      const enter = document.createElement('button');
      enter.className = 'th-enter';
      enter.textContent = '⤵';
      enter.title = 'Enter the group (double click)';
      enter.addEventListener('mousedown', (event) => event.stopPropagation());
      enter.addEventListener('click', (event) => {
        event.stopPropagation();
        editor.enterGroup(group.id);
      });
      item.append(
        toggle(row.expanded, group.items.length > 0, row.expanded ? 'Collapse' : 'Expand', () => editor.toggleGroupExpanded(group.id)),
        swatch(customHue(group.name)),
        text(row.label, 'th-name'),
        text(String(lights.length), 'th-count'),
      );
      if (editor.focus !== group.id) item.append(enter);
      item.title = tr('{0}: {1} lights. Click to pick its lights; with a stretch of the song picked, also select its events in it (click again to let go); double-click to go in, right-click for actions', group.name, lights.length);
      item.addEventListener('click', (event) => {
        if (!this.headerDragged) this.pickRow(row, lights.map((light) => lightKey(light.type, light.id)), row.parent, event.ctrlKey || event.metaKey || event.shiftKey);
      });
      item.addEventListener('dblclick', () => editor.enterGroup(group.id));
      item.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this.groupMenu(event.clientX, event.clientY, row);
      });
    } else if (row.kind === 'light') {
      item.textContent = row.label;
      const key = lightKey(row.type, row.id);
      if (editor.lightSelection.has(key)) item.classList.add('selected');
      if (editor.pickedLight?.type === row.type && editor.pickedLight.id === row.id) item.classList.add('picked');
      item.title = 'Click — pick a light (Ctrl — add, Shift — range), right click — actions';
      item.addEventListener('click', (event) => {
        if (this.headerDragged) return;
        if (event.shiftKey && this.lastLightRow !== null) {
          const lightRows = editor.rows.filter((other): other is Extract<Row, { kind: 'light' }> => other.kind === 'light');
          const a = lightRows.findIndex((other) => other.key === this.lastLightRow);
          const b = lightRows.findIndex((other) => other.key === row.key);
          if (a >= 0 && b >= 0) {
            const range = lightRows.slice(Math.min(a, b), Math.max(a, b) + 1).map((other) => lightKey(other.type, other.id));
            editor.selectLights(range, 'add', row.parent);
          }
        } else {
          editor.selectLights([key], event.ctrlKey || event.metaKey ? 'toggle' : 'replace', row.parent);
          this.lastLightRow = row.key;
        }
        editor.pickLight(row.type, row.id);
      });
      item.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        if (!editor.lightSelection.has(key)) editor.selectLights([key], 'replace', row.parent);
        const picked = editor.selectedLights();
        const groups = editor.groups;
        const addTo: MenuItem[] = [];
        const walk = (list: typeof groups, depth: number) => {
          for (const group of list) {
            addTo.push({ label: `${'  '.repeat(depth)}${group.name}`, action: () => editor.addLightsToGroup(group.id, picked) });
            walk(group.items.filter((child): child is (typeof groups)[number] => child.kind === 'group'), depth + 1);
          }
        };
        walk(groups, 0);
        showMenu(event.clientX, event.clientY, [
          { label: `Group the selection (${String(picked.length)})`, hint: 'Ctrl+G', action: () => void this.groupSelected() },
          ...(row.parent !== null ? [{ label: 'Remove from the group', action: () => editor.removeLightsFromGroup(row.parent!, picked) }] : []),
          ...(addTo.length > 0 ? [null, { label: 'Add to the group', heading: true }, ...addTo] : []),
        ]);
      });
    } else if (row.kind === 'box') {
      // (a group of the game's own lighting: opened up into its elements, as a group of lights is;
      // a category row holds several groups of one part of the environment)
      item.className = `th-row th-${row.element === null ? 'group' : 'light'}`;
      if (this.rowScale < 0.85) item.classList.add('compact');
      if (row.category === true) {
        const base = row.key.slice('boxcat:'.length);
        item.append(
          toggle(row.expanded, true, row.expanded ? 'Collapse' : `Expand (groups: ${String(row.count)})`, () => {
            if (this.boxCats.has(base)) this.boxCats.delete(base);
            else this.boxCats.add(base);
            this.renderHeaders(true);
          }),
          swatch(customHue(row.key)),
          text(row.label, 'th-name'),
          text(String(row.count), 'th-count'),
        );
        item.title = 'The light groups of one part of the environment (Left/Right, Local/Global). ▸ opens their rows';
      } else if (row.element === null) {
        item.append(
          toggle(row.expanded, row.count > 0, row.expanded ? 'Collapse' : `Expand (items: ${String(row.count)})`, () => {
            if (this.boxOpen.has(row.group)) this.boxOpen.delete(row.group);
            else this.boxOpen.add(row.group);
            this.renderHeaders(true);
          }),
          swatch(customHue(`gls${String(row.group)}`)),
          text(row.label, 'th-name'),
          text(row.count > 0 ? String(row.count) : '', 'th-count'),
        );
        item.title = row.missing
          ? 'This light group is missing from the environment: its map blocks light nothing'
          : 'Game light group (GLS). Click — flash in 3D · Right-click — tab lanes & actions';
        item.addEventListener('click', () => {
          if (row.missing) return;
          editor.flashLights(Array.from({ length: row.count }, (_, id) => ({ kind: 'light', type: row.group, id })));
        });
        item.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          const mode: 'light' | 'scene' = this.animMode ? 'scene' : 'light';
          const activeId = editor.activeGlsTabId(mode);
          const activeTab = editor.glsTabs(mode).find((t) => t.id === activeId);
          const desc = editor.glsGroups().find((g) => g.id === row.group);
          const laneRef = { group: row.group, kind: row.boxKind ?? 'color', ...(row.boxAxis !== undefined ? { axis: row.boxAxis } : {}) };
          const items: (MenuItem | null)[] = [
            {
              label: tr('New GLS block at playhead'),
              action: () => {
                const created = editor.createGlsBlock(laneRef.kind, laneRef.group, editor.playhead(), laneRef.axis ?? 0);
                if (created !== null) editor.nativeGlsEditorHook?.(created.id);
              },
            },
          ];
          if (activeTab !== undefined && activeTab.system === undefined) {
            if (desc !== undefined) {
              const more = allLanesForGroup(desc).filter((l) => !activeTab.lanes.some((existing) => sameGlsLane(existing, l)));
              if (more.length > 0) {
                items.push(null, { label: tr('Add lane to this tab'), heading: true });
                for (const l of more) {
                  const ax = l.axis !== undefined ? ` ${AXIS_NAMES[l.axis] ?? String(l.axis)}` : '';
                  items.push({
                    label: `+ ${tr(KIND_NAMES[l.kind])}${ax}`,
                    action: () => editor.updateGlsTabs(mode, (cur) => addLaneToGlsTab(cur, activeTab.id, l)),
                  });
                }
              }
            }
            items.push(null, {
              label: tr('Remove lane from this tab'),
              action: () => editor.updateGlsTabs(mode, (cur) => removeLaneFromGlsTab(cur, activeTab.id, laneRef)),
            });
          }
          showMenu(event.clientX, event.clientY, items);
        });
      } else {
        item.textContent = row.label;
        item.title = 'Click — flash this GLS element in 3D';
        item.addEventListener('click', () => {
          if (!row.missing) editor.flashLights([{ kind: 'light', type: row.group, id: row.element! }]);
        });
      }
    } else if (row.kind === 'poses') {
      item.textContent = `${row.ring === 'zoom' ? '⇹' : row.ring === 'lasers' ? '✳' : '◎'} ${row.label}`;
      item.title = row.ring === 'lasers' ? 'Rotating lasers: drag along the row to make a block; double click a block — its settings (spin in a row, turns in steps). The block\'s length — how long they spin / how many steps' : row.ring === 'zoom' ? 'Ring zoom: drag along the row to make a block; double click a block — the ring distance editor' : 'Exact ring poses: drag along the row to make a block; double click a block — the pose editor';
    } else {
      item.textContent = row.label;
      if (row.kind === 'raw' && isRingRow(row.type)) item.title = tr('Click: the game\'s own event (a diamond). Drag along: a Lumatic event that long (a pose, the zoom, the lasers). Drag a bar\'s end: the move\'s length; for Chroma events with a speed of their own, the speed.');
    }
    // the lights and subgroups of a user's group, and the top rows of lights: dragged into another order
    const top = editor.focus === null && row.depth === 0 && (row.kind === 'group' || row.kind === 'custom');
    if (top) item.classList.add('th-draggable');
    if (((row.kind === 'light' || row.kind === 'custom') && row.parent !== null) || top) {
      item.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        this.headerDrag = { row, startY: event.clientY, active: false };
        this.headerDragged = false;
      });
    }
    return item;
  }

  private headerDrag: { row: Extract<Row, { kind: 'light' | 'custom' | 'group' }>; startY: number; active: boolean } | null = null;
  private headerDragged = false;
  private lastLightRow: string | null = null;

  /** Where a dragged row would go: the gap among its siblings nearest the mouse. */
  private headerDropTarget(clientY: number): { parent: string; from: number; to: number; y: number; top?: boolean } | null {
    const drag = this.headerDrag;
    if (drag === null) return null;
    if (drag.row.depth === 0 && (drag.row.kind === 'group' || (drag.row.kind === 'custom' && drag.row.parent === null))) return this.topDropTarget(clientY, drag.row.key);
    const dragged = drag.row;
    if (dragged.kind === 'group' || dragged.parent === null) return null;
    const parentId = dragged.parent;
    const parent = findGroup(this.editor.groups, parentId)?.group;
    if (parent === undefined) return null;
    const indexOf = (row: Row) => parent.items.findIndex((item) => (row.kind === 'custom' ? item.kind === 'group' && item.id === row.group.id : row.kind === 'light' && item.kind === 'light' && item.type === row.type && item.id === row.id));
    const from = indexOf(dragged);
    const list = this.headers.querySelector<HTMLElement>('.th-rows');
    if (from < 0 || list === null) return null;
    const siblings = this.editor.rows.filter((row) => (row.kind === 'light' || row.kind === 'custom') && row.parent === parentId);
    const listRect = list.getBoundingClientRect();
    let best: { to: number; y: number; d: number } | null = null;
    for (const row of siblings) {
      const element = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.key)}"]`);
      if (element === null) continue;
      const rect = element.getBoundingClientRect();
      const index = indexOf(row);
      // (a subgroup that is opened up: its rows below it belong to it)
      let bottom = rect.bottom;
      if (row.kind === 'custom' && row.expanded) {
        const at = this.editor.rows.indexOf(row);
        for (let i = at + 1; i < this.editor.rows.length && this.editor.rows[i]!.depth > row.depth; i++) {
          const inner = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(this.editor.rows[i]!.key)}"]`);
          if (inner !== null) bottom = inner.getBoundingClientRect().bottom;
        }
      }
      for (const [edge, to] of [[rect.top, index], [bottom, index + 1]] as const) {
        const d = Math.abs(clientY - edge);
        if (best === null || d < best.d) best = { to, y: edge - listRect.top, d };
      }
    }
    return best === null ? null : { parent: parentId, from, to: best.to, y: best.y };
  }

  /** Where a dragged top row would go: the gap among the top rows nearest the mouse (a top row with
   *  everything opened up under it counts as one). */
  private topDropTarget(clientY: number, key: string): { parent: string; from: number; to: number; y: number; top: true } | null {
    const list = this.headers.querySelector<HTMLElement>('.th-rows');
    const keys = this.editor.topRowKeys();
    const from = keys.indexOf(key);
    if (list === null || from < 0) return null;
    const listRect = list.getBoundingClientRect();
    const rows = this.editor.rows;
    let best: { to: number; y: number; d: number } | null = null;
    keys.forEach((topKey, index) => {
      const element = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(topKey)}"]`);
      if (element === null) return;
      const rect = element.getBoundingClientRect();
      let bottom = rect.bottom;
      const at = rows.findIndex((row) => row.key === topKey);
      for (let i = at + 1; i < rows.length && rows[i]!.depth > 0; i++) {
        const inner = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(rows[i]!.key)}"]`);
        if (inner !== null) bottom = inner.getBoundingClientRect().bottom;
      }
      for (const [edge, to] of [[rect.top, index], [bottom, index + 1]] as const) {
        const d = Math.abs(clientY - edge);
        if (best === null || d < best.d) best = { to, y: edge - listRect.top, d };
      }
    });
    return best === null ? null : { parent: '', from, to: (best as { to: number }).to, y: (best as { y: number }).y, top: true };
  }

  private groupMenu(x: number, y: number, row: Extract<Row, { kind: 'custom' }>) {
    const editor = this.editor;
    const group = row.group;
    const picked = editor.selectedLights();
    const lamps = editor.sceneLampKeys(groupLights(group));
    showMenu(x, y, [
      { label: 'Enter the group', action: () => editor.enterGroup(group.id), disabled: editor.focus === group.id },
      ...(lamps.length > 0 ? [{ label: '🏛 Show in the environment', hint: 'scene lights', action: () => editor.showInScene(lamps) }] : []),
      { label: 'Rename…', action: () => void ask('New name', group.name).then((name) => name !== null && editor.renameGroup(group.id, name)) },
      { label: 'Pick its lights', action: () => editor.selectLights(groupLights(group).map((light) => lightKey(light.type, light.id)), 'replace', group.id) },
      group.takesLights === true
        ? { label: 'Give the lights back to the environment rows', hint: 'they\'re there again too', action: () => editor.setTakesLights(group.id, false) }
        : { label: 'Take the lights from the environment rows', hint: 'the rest stay there', action: () => editor.setTakesLights(group.id, true) },
      { label: 'Lights from sound…', hint: 'kick, snare, hi-hat hits', action: () => soundDialog(editor, row) },
      null,
      { label: 'Sort', heading: true },
      ...SORTS.map(([key, label]) => ({ label, action: () => editor.sortGroup(group.id, key) })),
      null,
      { label: `Add the selected lights (${String(picked.length)})`, action: () => editor.addLightsToGroup(group.id, picked), disabled: picked.length === 0 },
      { label: `Remove the picked lights`, action: () => editor.removeLightsFromGroup(group.id, picked), disabled: picked.length === 0 },
      { label: 'Subgroup from the picked ones', hint: 'Ctrl+G', action: () => void this.groupSelected(), disabled: picked.length === 0 },
      null,
      ...[...editor.replacedTypes()].filter(([, id]) => id === group.id).map(([type]) => ({ label: `Redo the row "${lightGroupName(type)}"`, hint: 'the group stands in its place', action: () => editor.restoreType(type) })),
      ...(row.parent !== null ? [{ label: 'Ungroup', hint: 'lights — into the group above', action: () => editor.deleteGroup(group.id, true) }] : []),
      { label: 'Delete group', hint: 'events stay on the lights', action: () => {
        if (window.confirm(`Delete the group "${group.name}"? Its events stay on the same lights.`)) editor.deleteGroup(group.id, false);
      } },
    ]);
  }

  // ----- mouse ---------------------------------------------------------------------------------------------

  private bindMouse() {
    const canvas = this.canvas;
    const local = (event: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    canvas.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (this.editor.project === null) return;
      const { x, y } = local(event);
      if (!(y < RULER_H || (y >= this.rowsBottom && y < this.navTop))) {
        if (this.boxMode) return;
        if (this.animMode) {
          event.preventDefault();
          this.anim.contextMenu(x, y, event.clientX, event.clientY);
          return;
        }
        if (this.notesMode) return;
        const boxRowCtx = this.rowAt(y)?.row;
        if (boxRowCtx?.kind === 'box' && boxRowCtx.category !== true) {
          const hitBlock = this.boxBlockAt(boxRowCtx, x);
          const beatAt = Math.max(0, this.snapView(this.xToBeat(x)));
          if (hitBlock !== null) {
            if (!this.editor.glsSelected.has(hitBlock.id)) this.pickBox(boxRowCtx, x, false);
            const ids = [...this.editor.glsSelected];
            showMenu(event.clientX, event.clientY, [
              { label: tr('Edit Boxes (GLS Editor)'), action: () => this.openNativeGlsBlock(hitBlock.id) },
              { label: tr('Duplicate'), hint: 'Ctrl+D', action: () => this.editor.duplicateGlsBlocks(ids, Math.max(this.editor.snap, 1)) },
              { label: tr('Copy'), hint: 'Ctrl+C', action: () => void this.editor.copyGlsBlocks(ids) },
              null,
              { label: tr('Delete'), hint: 'Del', action: () => this.editor.deleteGlsBlocks(ids) },
            ]);
          } else {
            const laneKind = boxRowCtx.boxKind ?? 'color';
            const laneAxis = boxRowCtx.boxAxis ?? 0;
            showMenu(event.clientX, event.clientY, [
              {
                label: tr('New GLS block here'),
                action: () => {
                  const created = this.editor.createGlsBlock(laneKind, boxRowCtx.group, beatAt, laneAxis);
                  if (created !== null) this.editor.nativeGlsEditorHook?.(created.id);
                },
              },
              ...(this.editor.glsClipboard !== null
                ? [{ label: tr('Paste GLS blocks here'), hint: 'Ctrl+V', action: () => void this.editor.pasteGlsBlocks(beatAt, boxRowCtx.group) }]
                : []),
            ]);
          }
          return;
        }
        const hit = this.hit(x, y);
        if (hit !== null && this.editor.selection.has(hitId(hit))) this.selectionMenu(event.clientX, event.clientY, 'clip' in hit ? hit.clip : null);
        else if (hit === null) this.pasteMenu(event.clientX, event.clientY, x, y);
        return;
      }
      const beat = this.xToBeat(x);
      const flag = y < RULER_H ? this.bookmarkAt(x, y) : null;
      if (flag !== null) {
        this.bookmarkMenu(event.clientX, event.clientY, flag.id);
        return;
      }
      const range = this.editor.songRange;
      if (range !== null && beat >= Math.min(range.start, range.end) && beat <= Math.max(range.start, range.end)) this.rangeMenu(event.clientX, event.clientY);
      else if (y >= this.rowsBottom) this.openSpectroPanel(event.clientX, event.clientY - 200);
    });
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      const { x, y } = local(event);
      if (this.alt !== null && y >= this.rowsTop && y < this.rowsBottom && this.alt.wheel(event, x, y)) return;
      if ((event.ctrlKey || event.metaKey) && event.altKey) {
        // Ctrl+Alt+wheel: the rows taller / shorter
        this.zoomRows(this.rowScale * Math.exp(-event.deltaY * 0.0015), Math.max(this.rowsTop, Math.min(this.rowsBottom, y)));
      } else if (isZoomWheel(event)) {
        const beat = this.xToBeat(x);
        this.pxPerBeat = Math.min(800, Math.max(0.5, this.pxPerBeat * Math.exp(-event.deltaY * 0.0015)));
        this.viewStart = beat - (x - GUTTER) / this.pxPerBeat;
        this.followPlayhead = false;
      } else if (isGridWheel(event)) {
        // Grid finer / coarser (a wheel's notch a step)
        this.gridWheel += event.deltaY;
        if (Math.abs(this.gridWheel) >= 40) {
          this.stepGrid(this.gridWheel < 0);
          this.gridWheel = 0;
        }
      } else if (event.shiftKey || x < GUTTER) {
        // (Shift+wheel comes as a sideways wheel on some systems)
        this.wheelRows(event.deltaY !== 0 ? event.deltaY : event.deltaX);
      } else if (this.notesMode) {
        // (the notes side: the wheel takes the song on or back — the cursor stays where it is)
        // (as the 3D track: up — on through the song; a grid step a notch, landing on the grid)
        const delta = event.deltaX !== 0 ? event.deltaX : -event.deltaY;
        this.cursorWheel += delta * settings().wheelSpeed;
        if (Math.abs(this.cursorWheel) >= 40) {
          // (one step a notch, as on the 3D track)
          const editor = this.editor;
          const step = editor.snap || 0.25;
          const sign = Math.sign(this.cursorWheel);
          this.cursorWheel = 0;
          editor.seek(Math.max(0, editor.snapBeat(editor.playhead()) + sign * step));
        }
      } else if (settings().wheel === 'cursor' && event.deltaX === 0) {
        // (as in ChroMapper: the wheel moves the song cursor a grid step — up: later in the song)
        this.cursorWheel += event.deltaY * settings().wheelSpeed;
        if (Math.abs(this.cursorWheel) >= 40) {
          const editor = this.editor;
          const step = editor.snap || 0.25;
          const beat = Math.max(0, editor.snapBeat(editor.playhead()) + (this.cursorWheel < 0 ? step : -step));
          this.cursorWheel = 0;
          editor.seek(beat);
          const width = this.trackWidth / this.pxPerBeat;
          if (beat > this.viewStart + width * 0.9 || beat < this.viewStart) this.viewStart = beat - width * 0.5;
        }
      } else {
        // (as the 3D track: the wheel up goes on through the song)
        this.viewStart += ((event.deltaX !== 0 ? event.deltaX : -event.deltaY) / this.pxPerBeat) * 0.9 * settings().wheelSpeed;
        this.followPlayhead = false;
      }
      this.needsDraw = true;
    }, { passive: false });

    canvas.addEventListener('mousedown', (event) => {
      this.lastMove = event;
      if (this.editor.project === null) return;
      const { x, y } = local(event);
      const beat = this.xToBeat(x);
      if ((this.alt === null || this.animTree) && x < GUTTER && y >= this.rowsTop && y < this.rowsBottom) {
        // the row scrollbar: its grips zoom the rows, its thumb scrolls, a click beside it jumps
        const bar = this.vbar();
        if (y >= bar.thumbTop && y < bar.thumbTop + GRIP) this.drag = { kind: 'rowZoom', edge: 'top', grabY: y, thumb: bar.thumb, scale: this.rowScale, scrollY: this.scrollY };
        else if (y > bar.thumbTop + bar.thumb - GRIP && y <= bar.thumbTop + bar.thumb) this.drag = { kind: 'rowZoom', edge: 'bottom', grabY: y, thumb: bar.thumb, scale: this.rowScale, scrollY: this.scrollY };
        else {
          if ((y < bar.thumbTop || y > bar.thumbTop + bar.thumb) && this.maxScroll() > 0) {
            this.scrollY = Math.min(this.maxScroll(), Math.max(0, ((y - this.rowsTop - bar.thumb / 2) / Math.max(1, bar.visible - bar.thumb)) * this.maxScroll()));
          }
          this.drag = { kind: 'scroll', grabY: y, scrollY: this.scrollY };
        }
        this.needsDraw = true;
        return;
      }
      if (this.onSpectroEdge(x, y) && event.button === 0) {
        this.drag = { kind: 'spectro', grabY: y, height: this.spectroHeight };
        this.needsDraw = true;
        return;
      }
      const onSong = y < RULER_H || (y >= this.rowsBottom && y < this.navTop);
      // (right click there: a menu — opened on contextmenu, below, or this click would close it)
      if (onSong && event.button === 2) return;
      const flag = y < RULER_H && event.button === 0 ? this.bookmarkAt(x, y) : null;
      if (flag !== null) {
        this.editor.checkpoint();
        this.drag = { kind: 'bookmark', id: flag.id, grab: beat, origin: flag.beat, moved: false };
        return;
      }
      if (onSong && event.shiftKey && event.button === 0) {
        // Shift + drag over the ruler or the spectrogram: a stretch of the song
        const from = this.snapView(Math.max(0, beat));
        this.drag = { kind: 'range', from };
        this.editor.setSongRange({ start: from, end: from });
        return;
      }
      if (y >= this.navTop) {
        // the song overview: drag the view (its ends: zoom), click elsewhere: go there
        const nav = this.nav();
        const x0 = Math.max(GUTTER, nav.x0);
        const x1 = Math.max(x0 + 6, nav.x1);
        let part: 'body' | 'left' | 'right';
        if (Math.abs(x - x0) <= 5) part = 'left';
        else if (Math.abs(x - x1) <= 5) part = 'right';
        else if (x > x0 && x < x1) part = 'body';
        else {
          const visibleBeats = this.trackWidth / this.pxPerBeat;
          this.viewStart = nav.toBeat(x) - visibleBeats / 2;
          part = 'body';
        }
        this.followPlayhead = false;
        this.drag = { kind: 'nav', part, grabX: x, viewStart: this.viewStart, pxPerBeat: this.pxPerBeat };
        this.needsDraw = true;
        return;
      }
      if (y < RULER_H || y >= this.rowsBottom) {
        if (this.notesMode) {
          this.drag = { kind: 'swipe', x0: x, beat0: this.editor.playhead(), clickBeat: beat, moved: false };
          return;
        }
        this.drag = { kind: 'seek' };
        this.editor.seek(Math.max(0, beat));
        this.followPlayhead = true;
        return;
      }
      if (this.alt !== null) {
        this.alt.mouseDown(event, x, y);
        this.needsDraw = true;
        return;
      }
      const end = event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey ? this.barEndAt(x, y) : null;
      if (end !== null) {
        // a ring event's bar by its end: its move made longer or shorter (a Chroma event's: its speed)
        this.drag = { kind: 'barEnd', blockId: end.blockId, rawId: end.rawId, origin: end.from, to: end.to };
        if (end.rawId !== null) this.editor.select([end.rawId]);
        else if (end.blockId !== null) {
          const block = this.editor.ringBlockById(end.blockId);
          this.editor.select([end.blockId]);
          if (block !== undefined && isSingleRing(block)) this.editor.pickPose({ blockId: block.id, poseId: block.poses[0]!.id });
        }
        this.needsDraw = true;
        return;
      }
      const mark = event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey ? this.poseMarkAt(x, y) : null;
      if (mark !== null) {
        // a pose's mark: dragged along — the pose moves (a click alone: the song goes there)
        this.drag = { kind: 'pose', blockId: mark.block.id, poseId: mark.pose.id, origin: mark.beat, to: mark.beat, grab: this.xToBeat(x), moved: false };
        // (picked: its settings on the right)
        this.editor.pickPose({ blockId: mark.block.id, poseId: mark.pose.id });
        this.needsDraw = true;
        return;
      }
      // GLS row interaction: click/drag block to select & move; drag empty space to paint simple clip or motion/FX card
      const boxRow = this.rowAt(y)?.row;
      if (boxRow?.kind === 'box' && event.button === 0) {
        if (boxRow.category === true) return;
        const hitBlock = this.pickBox(boxRow, x, event.ctrlKey || event.metaKey || event.shiftKey);
        if (hitBlock !== null) {
          const ids = this.editor.glsSelected.has(hitBlock.id) ? [...this.editor.glsSelected] : [hitBlock.id];
          this.drag = { kind: 'glsMove', ids, grabBeat: this.xToBeat(x), delta: 0, x0: x, moved: false };
        } else {
          const start = Math.max(0, this.snapView(this.xToBeat(x)));
          this.drag = { kind: 'glsCreate', row: boxRow, from: start, to: start, x0: x, moved: false };
        }
        this.needsDraw = true;
        return;
      }
      // (a pose was picked: let go)
      if (this.editor.posePick !== null && event.button === 0) this.editor.pickPose(null);
      const hit = this.hit(x, y);
      const under = this.rowAt(y);
      if (under !== null && isLightRow(under.row)) this.editor.setActiveRow(under.row.key);
      if (event.button === 2) {
        // right click: on an event — it picked (if it wasn't), and a menu of what can be done with
        // the picked ones (opened on contextmenu: a menu opened here would close at once)
        if (hit !== null && !this.editor.selection.has(hitId(hit))) this.editor.select([hitId(hit)]);
        return;
      }
      if (hit === null) {
        const item = this.rowAt(y);
        if (event.shiftKey || event.ctrlKey || event.metaKey || item === null) {
          this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, additive: event.shiftKey || event.ctrlKey || event.metaKey };
          return;
        }
        if (item.row.kind === 'raw' && !isRingRow(item.row.type)) {
          this.placeRaw(item.row.type, beat);
          return;
        }
        // (a ring or zoom events row: a pose's duration bar under the cursor — the pose is picked
        // instead of a new event being placed on top of it; empty space still draws a new one)
        if (item.row.kind === 'raw' && isRingRow(item.row.type)) {
          const pose = this.poseBarAt(x, item.row.type);
          if (pose !== null) {
            this.editor.pickPose({ blockId: pose.block.id, poseId: pose.pose.id });
            this.needsDraw = true;
            return;
          }
        }
        const from = this.snapView(beat);
        this.drag = { kind: 'create', row: item.row, from, to: from, x0: x, moved: false };
        this.needsDraw = true;
        return;
      }
      const id = hitId(hit);
      if (event.shiftKey || event.ctrlKey || event.metaKey) this.editor.select([id], 'toggle');
      else if (!this.editor.selection.has(id)) this.editor.select([id]);
      if ('block' in hit && isSingleRing(hit.block) && this.editor.selection.size === 1 && this.editor.selection.has(hit.block.id)) {
        this.editor.pickPose({ blockId: hit.block.id, poseId: hit.block.poses[0]!.id });
      }
      const edged = 'clip' in hit ? { edge: hit.edge, start: hit.clip.start, end: hit.clip.end } : 'block' in hit ? { edge: hit.edge, start: hit.block.start, end: hit.block.end } : null;
      if (edged !== null && edged.edge !== null) {
        const origin = new Map<string, { start: number; end: number }>();
        for (const clip of this.editor.selectedClips()) origin.set(clip.id, { start: clip.start, end: clip.end });
        this.editor.checkpoint();
        this.drag = { kind: 'resize', edge: edged.edge, origin, effectOrigin: this.effectOrigins(), blockOrigin: this.blockOrigins(true), anchor: edged.edge === 'start' ? edged.start : edged.end };
        return;
      }
      this.editor.checkpoint();
      if (event.altKey) {
        // Alt: drag a copy
        const project = this.editor.project;
        const copies = this.editor.selectedClips().map((clip) => cloneClip(clip));
        const rawCopies = project.raw.filter((event) => this.editor.selection.has(event.id)).map((event) => ({ ...event, id: newId('r') }));
        const effectCopies = this.editor.cloneEffectsInPlace(this.editor.selectedEffects());
        const blockCopies = this.editor.cloneRingBlocksInPlace(this.editor.selectedRingBlocks());
        project.clips.push(...copies);
        project.raw.push(...rawCopies);
        this.editor.selection = new Set([...copies.map((clip) => clip.id), ...rawCopies.map((event) => event.id), ...effectCopies, ...blockCopies]);
      }
      const origin = new Map<string, LightClip>();
      for (const clip of this.editor.selectedClips()) origin.set(clip.id, cloneClip(clip, { id: clip.id }));
      const rawOrigin = new Map<string, { beat: number; type: number }>();
      for (const raw of this.editor.project.raw) if (this.editor.selection.has(raw.id)) rawOrigin.set(raw.id, { beat: raw.beat, type: raw.type });
      const effectOrigin = this.effectOrigins();
      const blockOrigin = this.blockOrigins(false);
      const grabbed = 'clip' in hit ? hit.clip.start : 'block' in hit ? hit.block.start : hit.raw.beat;
      const visibleLights = this.editor.rows.filter((row): row is Extract<Row, { kind: 'light' }> => row.kind === 'light');
      const lightDrag = hit.row.kind === 'light' && rawOrigin.size === 0 && blockOrigin.size === 0
        ? buildLightRowDrag(visibleLights, hit.row.key, [...origin.values()], effectOrigin, this.editor.openEffect)
        : null;
      this.drag = { kind: 'move', origin, rawOrigin, effectOrigin, blockOrigin, grabBeat: beat, anchor: grabbed, moved: false, rowKey: hit.row.key, lightDrag, rowShift: 0 };
    });

    canvas.addEventListener('mouseleave', () => this.lanes.leave());
    canvas.addEventListener('dblclick', (event) => {
      const { x, y } = local(event);
      const flag = y < RULER_H ? this.bookmarkAt(x, y) : null;
      if (flag !== null) {
        void ask('Bookmark name', flag.name).then((name) => name !== null && this.editor.updateBookmark(flag.id, (item) => (item.name = name)));
        return;
      }
      const dblBoxRow = this.rowAt(y)?.row;
      if (dblBoxRow?.kind === 'box' && dblBoxRow.category !== true) {
        const hitBlock = this.boxBlockAt(dblBoxRow, x);
        if (hitBlock !== null) {
          this.openNativeGlsBlock(hitBlock.id);
        } else {
          const beatAt = Math.max(0, this.snapView(this.xToBeat(x)));
          const created = this.editor.createGlsBlock(dblBoxRow.boxKind ?? 'color', dblBoxRow.group, beatAt, dblBoxRow.boxAxis ?? 0);
          if (created !== null) this.editor.nativeGlsEditorHook?.(created.id);
        }
        return;
      }
      const hit = this.hit(x, y);
      if (hit !== null && 'block' in hit) {
        // (a block made by "Rings in steps": its simple window; others: the pose editor)
        if (hit.block.spin !== undefined) this.editor.select([hit.block.id]);
        else if (isLasers(hit.block)) laserDialog(this.editor, hit.block.id);
        else if (hit.block.steps !== undefined) ringStepsDialog(this.editor, hit.block.id);
        else if (hit.block.glitch !== undefined) ringGlitchDialog(this.editor, hit.block.id);
        else this.editor.ringEditorHook?.(hit.block.id);
        return;
      }
      if (hit === null || !('clip' in hit)) return;
      const effect = this.editor.effectById(hit.clip.id);
      if (effect === undefined) return;
      // (a GLS block opens its own editor; other effects are gone into)
      if (effect.kind === 'gls' && effect.custom !== true && this.editor.glsEditorHook !== null) this.editor.glsEditorHook(effect.id);
      else this.editor.enterEffect(effect.id);
    });

    window.addEventListener('mousemove', (event) => {
      const { x, y } = local(event);
      this.hover = { x, y };
      if (event.isTrusted) this.lastMove = event;
      this.anim.shift = event.shiftKey;
      if (this.alt !== null && this.alt.mouseMove(x, y)) {
        canvas.style.cursor = this.alt.cursor(x, y);
        return;
      }
      if (this.headerDrag !== null) {
        this.moveHeaderDrag(event.clientY);
        return;
      }
      const drag = this.drag;
      if (drag === null) {
        let cursor = 'default';
        if (x >= 0 && x <= this.width && y >= 0 && y <= this.height) {
          if (this.onSpectroEdge(x, y)) cursor = 'ns-resize';
          else if (y < RULER_H && this.bookmarkAt(x, y) !== null) cursor = 'grab';
          else if (this.alt === null && this.barEndAt(x, y) !== null) cursor = 'ew-resize';
          else if (this.alt === null && this.poseMarkAt(x, y) !== null) cursor = 'grab';
          else if (x < GUTTER && y >= this.rowsTop && y < this.rowsBottom) {
            const bar = this.vbar();
            cursor = (y >= bar.thumbTop && y < bar.thumbTop + GRIP) || (y > bar.thumbTop + bar.thumb - GRIP && y <= bar.thumbTop + bar.thumb) ? 'ns-resize' : 'default';
          } else if (y >= this.navTop) {
            const nav = this.nav();
            const x0 = Math.max(GUTTER, nav.x0);
            const x1 = Math.max(x0 + 6, nav.x1);
            cursor = Math.abs(x - x0) <= 5 || Math.abs(x - x1) <= 5 ? 'ew-resize' : x > x0 && x < x1 ? 'grab' : 'pointer';
          } else if (this.alt !== null) {
            cursor = this.alt.cursor(x, y);
            this.needsDraw = true;
          } else {
            const hit = this.hit(x, y);
            cursor = hit !== null && !('raw' in hit) && hit.edge !== null ? 'ew-resize' : hit !== null ? 'grab' : 'default';
          }
        }
        canvas.style.cursor = cursor;
        return;
      }
      const beat = this.xToBeat(x);
      const free = event.altKey && drag.kind !== 'move';
      const snap = (value: number) => (free ? value : this.snapView(value));
      if (drag.kind === 'barEnd') {
        // a bar's end: the move's length (no shorter than nothing; a spin's, the lasers' a quarter)
        drag.to = Math.max(drag.origin, snap(beat));
        this.barHint = drag.rawId !== null ? this.speedHint(drag) : null;
        this.needsDraw = true;
      } else if (drag.kind === 'pose') {
        if (Math.abs(beat - drag.grab) * this.pxPerBeat > 3) drag.moved = true;
        drag.to = Math.max(0, snap(drag.origin + beat - drag.grab));
        this.needsDraw = true;
      } else if (drag.kind === 'bookmark') {
        if (Math.abs(beat - drag.grab) * this.pxPerBeat > 3) drag.moved = true;
        const to = event.altKey ? drag.origin + beat - drag.grab : this.snapView(drag.origin + beat - drag.grab);
        if (drag.moved) this.editor.updateBookmark(drag.id, (item) => (item.beat = Math.max(0, to)), false);
      } else if (drag.kind === 'range') {
        this.editor.setSongRange({ start: drag.from, end: event.altKey ? Math.max(0, beat) : this.snapView(Math.max(0, beat)) });
        // (the notes side: what's in the stretch picked as it grows)
        const range = this.editor.songRange;
        if (this.notesMode && range !== null) this.editor.selectNotes(this.editor.objectsInRange(range.start, range.end));
      } else if (drag.kind === 'spectro') {
        const height = Math.round(drag.height - (y - drag.grabY));
        this.setLook({ height: height < 16 ? 0 : Math.min(this.height - NAV_H - RULER_H - 60, height) });
      } else if (drag.kind === 'rowZoom') {
        // the thumb's length follows the grip; the rows grow or shrink to match it
        const length = Math.max(20, drag.thumb + (drag.edge === 'bottom' ? y - drag.grabY : drag.grabY - y));
        this.zoomRows(drag.scale * (drag.thumb / length), drag.edge === 'bottom' ? this.rowsTop : this.rowsBottom);
      } else if (drag.kind === 'nav') {
        const nav = this.nav();
        const perPx = (nav.to - nav.from) / this.trackWidth;
        const delta = (x - drag.grabX) * perPx;
        const viewEnd = drag.viewStart + this.trackWidth / drag.pxPerBeat;
        if (drag.part === 'body') this.viewStart = drag.viewStart + delta;
        else if (drag.part === 'left') {
          const start = Math.min(viewEnd - 2, drag.viewStart + delta);
          this.pxPerBeat = Math.min(800, this.trackWidth / (viewEnd - start));
          this.viewStart = viewEnd - this.trackWidth / this.pxPerBeat;
        } else {
          const end = Math.max(drag.viewStart + 2, viewEnd + delta);
          this.pxPerBeat = Math.min(800, this.trackWidth / (end - drag.viewStart));
          this.viewStart = drag.viewStart;
        }
      } else if (drag.kind === 'scroll') {
        const bar = this.vbar();
        this.scrollY = Math.min(this.maxScroll(), Math.max(0, drag.scrollY + ((y - drag.grabY) / Math.max(1, bar.visible - bar.thumb)) * this.maxScroll()));
      } else if (drag.kind === 'seek') {
        this.editor.seek(Math.max(0, beat));
      } else if (drag.kind === 'swipe') {
        // (as a tape: dragged left, the song goes on)
        if (Math.abs(x - drag.x0) > 3) drag.moved = true;
        if (drag.moved) this.editor.seek(Math.max(0, drag.beat0 - (x - drag.x0) / this.pxPerBeat));
      } else if (drag.kind === 'glsMove') {
        if (Math.abs(x - drag.x0) > 4) drag.moved = true;
        if (drag.moved) {
          const rawDelta = beat - drag.grabBeat;
          drag.delta = event.altKey ? rawDelta : snap(rawDelta);
        }
      } else if (drag.kind === 'glsCreate') {
        drag.to = Math.max(0, snap(beat));
        if (Math.abs(x - drag.x0) > 4) drag.moved = true;
      } else if (drag.kind === 'create') {
        drag.to = snap(beat);
        if (Math.abs(x - drag.x0) > 4) drag.moved = true;
      } else if (drag.kind === 'box') {
        drag.x1 = x;
        drag.y1 = y;
      } else if (drag.kind === 'resize') {
        const delta = snap(beat) - drag.anchor;
        for (const [id, origin] of drag.effectOrigin) {
          const effect = this.editor.effectById(id);
          if (effect === undefined) continue;
          const min = Math.max(this.editor.snap, 1 / 16);
          if (drag.edge === 'start') this.editor.resizeEffect(effect, origin, Math.min(origin.end - min, origin.start + delta), origin.end);
          else this.editor.resizeEffect(effect, origin, origin.start, Math.max(origin.start + min, origin.end + delta));
        }
        for (const [id, origin] of drag.origin) {
          const clip = this.editor.clipById(id);
          if (clip === undefined) continue;
          const min = Math.max(this.editor.snap, 1 / 64);
          if (drag.edge === 'start') clip.start = Math.min(origin.end - min, origin.start + delta);
          else clip.end = Math.max(origin.start + min, origin.end + delta);
        }
        for (const [id, origin] of drag.blockOrigin) {
          // (a ring pose block: its poses stay where they are in the song)
          const block = this.editor.ringBlockById(id);
          if (block === undefined) continue;
          const min = Math.max(this.editor.snap, 0.25);
          if (drag.edge === 'start') {
            block.start = Math.min(origin.end - min, origin.start + delta);
            for (const pose of block.poses) pose.beat = Math.max(0, (origin.poses.get(pose.id) ?? pose.beat) - (block.start - origin.start));
          } else block.end = Math.max(origin.start + min, origin.end + delta);
        }
        this.editor.changed();
      } else {
        const delta = (event.shiftKey ? this.xToBeat(x) : snap(drag.anchor + (beat - drag.grabBeat))) - drag.anchor;
        if (Math.abs(delta) > 1e-6 || Math.abs(beat - drag.grabBeat) * this.pxPerBeat > 2) drag.moved = true;
        for (const [id, origin] of drag.origin) {
          const clip = this.editor.clipById(id);
          if (clip === undefined) continue;
          clip.start = origin.start + delta;
          clip.end = origin.end + delta;
        }
        for (const [id, origin] of drag.rawOrigin) {
          const raw = this.editor.rawById(id);
          if (raw !== undefined) raw.beat = Math.max(0, origin.beat + delta);
        }
        for (const [id, origin] of drag.effectOrigin) {
          const effect = this.editor.effectById(id);
          if (effect !== undefined) this.editor.moveEffect(effect, origin, delta);
        }
        for (const [id, origin] of drag.blockOrigin) {
          const block = this.editor.ringBlockById(id);
          if (block === undefined) continue;
          const shift = Math.max(-origin.start, delta);
          block.start = origin.start + shift;
          block.end = origin.end + Math.max(-origin.start, delta);
        }
        const target = this.rowAt(y)?.row;
        // laser speed events & laser blocks dragged between left (12) and right (13) rows
        if (drag.origin.size === 0 && drag.effectOrigin.size === 0 && target !== undefined && target.kind === 'raw' && (target.type === 12 || target.type === 13)) {
          for (const [id, origin] of drag.rawOrigin) {
            if (origin.type !== 12 && origin.type !== 13) continue;
            const raw = this.editor.rawById(id);
            if (raw === undefined) continue;
            const nextType = target.key === drag.rowKey ? origin.type : target.type;
            if (raw.type !== nextType) {
              raw.type = nextType;
              drag.moved = true;
            }
          }
          for (const [id, origin] of drag.blockOrigin) {
            const block = this.editor.ringBlockById(id);
            if (block === undefined || !isLasers(block) || block.lasers === undefined) continue;
            const nextSides = target.key === drag.rowKey ? (origin.sides ?? block.lasers.sides) : target.type === 12 ? 'left' : 'right';
            if (block.lasers.sides !== nextSides) {
              block.lasers = { ...block.lasers, sides: nextSides };
              drag.moved = true;
            }
          }
        }
        // light clips & single-light effects dragged across visible Light ID rows (e.g. IDs 1–3 -> IDs 8–10)
        let handledLightVertical = false;
        if (drag.lightDrag !== null && drag.rawOrigin.size === 0 && drag.blockOrigin.size === 0 && target?.kind === 'light') {
          const overIdx = drag.lightDrag.rows.findIndex((row) => row.key === target.key);
          if (overIdx >= 0) {
            handledLightVertical = true;
            const shift = clampLightRowShift(drag.lightDrag, overIdx - drag.lightDrag.grabIndex);
            if (shift !== drag.rowShift) {
              for (const [id, indices] of drag.lightDrag.clipIndices) {
                const clip = this.editor.clipById(id);
                const origin = drag.origin.get(id);
                if (clip === undefined || origin === undefined) continue;
                if (shift === 0) {
                  clip.type = origin.type;
                  clip.ids = origin.ids === null ? null : [...origin.ids];
                  if (origin.target === undefined) delete clip.target;
                  else clip.target = origin.target;
                  if (origin.scope === undefined) delete clip.scope;
                  else clip.scope = origin.scope;
                } else {
                  const mapped = indices.map((i) => drag.lightDrag!.rows[i + shift]!);
                  clip.type = mapped[0]!.type;
                  clip.ids = mapped.map((row) => row.id);
                  delete clip.target;
                  if (origin.scope === undefined) delete clip.scope;
                  else clip.scope = origin.scope;
                }
              }
              for (const [id, idx] of drag.lightDrag.effectIndices) {
                const effect = this.editor.effectById(id);
                const origin = drag.effectOrigin.get(id);
                if (effect === undefined || origin === undefined) continue;
                const destRef = drag.lightDrag.rows[idx + shift]!;
                const destRow = this.editor.rows.find((row) => row.key === destRef.key);
                if (destRow === undefined || !isLightRow(destRow)) continue;
                if (shift === 0) {
                  delete effect.target;
                  Object.assign(effect, structuredClone(origin.target));
                }
                this.editor.retargetEffect(effect, destRow);
                origin.children = new Map(this.editor.effectChildren(effect.id).map((clip) => [clip.id, { start: clip.start - (effect.start - origin.start), end: clip.end - (effect.start - origin.start) }]));
              }
              drag.rowShift = shift;
              if (shift !== 0) drag.moved = true;
            }
          }
        }
        if (!handledLightVertical) {
          const sameIds = (a: readonly number[] | null, b: readonly number[] | null) =>
            a === b || (a !== null && b !== null && a.length === b.length && a.every((v, i) => v === b[i]));
          // one effect dragged onto another row: it runs over that row's lights now
          if (drag.effectOrigin.size === 1 && drag.origin.size === 0 && drag.rawOrigin.size === 0 && drag.blockOrigin.size === 0) {
            const [[id, origin]] = [...drag.effectOrigin];
            const effect = this.editor.effectById(id!);
            if (effect !== undefined && origin !== undefined && target !== undefined && isLightRow(target)) {
              if (target.key === drag.rowKey) {
                if (effect.target !== origin.target.target || effect.type !== origin.target.type || !sameIds(effect.ids, origin.target.ids)) {
                  delete effect.target;
                  Object.assign(effect, structuredClone(origin.target));
                  this.editor.retargetEffect(effect, target);
                }
              } else {
                this.editor.retargetEffect(effect, target);
                drag.moved = true;
                drag.rowShift = Number.NaN;
              }
              // (made anew: the events' starting places follow the effect)
              origin.children = new Map(this.editor.effectChildren(effect.id).map((clip) => [clip.id, { start: clip.start - (effect.start - origin.start), end: clip.end - (effect.start - origin.start) }]));
            }
          }
          // one clip dragged onto another row: it goes there (it lights what that row stands for);
          // back on its own row: as it was
          if (drag.origin.size === 1 && drag.effectOrigin.size === 0 && drag.rawOrigin.size === 0 && drag.blockOrigin.size === 0) {
            const [[id, origin]] = [...drag.origin];
            const clip = this.editor.clipById(id!);
            if (clip !== undefined && origin !== undefined && target !== undefined && isLightRow(target)) {
              if (target.key === drag.rowKey) {
                clip.type = origin.type;
                clip.ids = origin.ids === null ? null : [...origin.ids];
                if (origin.target === undefined) delete clip.target;
                else clip.target = origin.target;
                if (origin.scope === undefined) delete clip.scope;
                else clip.scope = origin.scope;
              } else {
                this.editor.retarget(clip, target);
                drag.moved = true;
                drag.rowShift = Number.NaN;
              }
            }
          }
        }
        this.editor.changed();
      }
      this.needsDraw = true;
    });

    window.addEventListener('mouseup', (event) => {
      if (this.alt !== null) this.alt.mouseUp(event);
      if (this.headerDrag !== null) {
        this.dropHeaderDrag(event.clientY);
        return;
      }
      const drag = this.drag;
      this.drag = null;
      if (drag === null) return;
      if (drag.kind === 'swipe') {
        // (a click: the song goes there; a swipe: it lands on the grid)
        this.editor.seek(Math.max(0, this.snapView(drag.moved ? this.editor.playhead() : drag.clickBeat)));
        return;
      }
      if (drag.kind === 'spectro') this.renderHeaders(true);
      if (drag.kind === 'barEnd') {
        this.barHint = null;
        this.dropBarEnd(drag);
        this.needsDraw = true;
        return;
      }
      if (drag.kind === 'pose') {
        if (drag.moved && Math.abs(drag.to - drag.origin) > 1e-6) this.dropPose(drag.blockId, drag.poseId, drag.to);
        else if (!drag.moved) this.editor.seek(drag.origin);
        this.needsDraw = true;
        return;
      }
      if (drag.kind === 'bookmark' && !drag.moved) {
        // (a click on a flag: the song goes there)
        this.editor.undoDiscard();
        this.editor.seek(drag.origin);
      }
      if (drag.kind === 'range') {
        const range = this.editor.songRange;
        if (range !== null && Math.abs(range.end - range.start) * this.pxPerBeat < 3) {
          this.editor.setSongRange(null);
          if (this.notesMode) this.editor.selectNotes([]);
        } else if (range !== null && this.notesMode) this.editor.setStatus(tr('Selected: beats {0}–{1}, objects: {2}. L to loop', round3(Math.min(range.start, range.end)), round3(Math.max(range.start, range.end)), this.editor.noteSelection.size));
        else if (range !== null) this.editor.setStatus(`Selected: beats ${String(round3(Math.min(range.start, range.end)))}–${String(round3(Math.max(range.start, range.end)))}. Right-click the selection for the song preview, play it in a loop`);
      }
      const brush = this.editor.tool;
      if (drag.kind === 'create' && brush.kind === 'ring') {
        // a ring tool is the brush: its block put in its own row — a click: as long as it is; drawn
        // along: that long
        const type = drag.row.kind === 'raw' ? drag.row.type : null;
        if (type === null || !brush.types.includes(type)) {
          this.editor.setStatus(tr('The "{0}" brush goes on the "{1}" row', tr(brush.name), brush.types.map((item) => otherEventName(item)).join(' / ')));
          this.needsDraw = true;
          return;
        }
        const [a, b] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
        const drawn = drag.moved && b - a > 1e-6 ? b - a : null;
        const block = placeRingTemplate(brush.template, a, drawn);
        // (the lasers put on one side's row: that side, unless they turn both)
        if (block.lasers !== undefined && block.lasers.sides !== 'both') block.lasers = { ...block.lasers, sides: type === 12 ? 'left' : 'right' };
        this.editor.addRingBlock(block);
        if (brush.open === true) this.editor.ringEditorHook?.(block.id);
        else this.editor.select([block.id]);
        this.needsDraw = true;
        return;
      }
      if (drag.kind === 'create' && drag.row.kind === 'raw') {
        // a ring row: a click — the game's own event; drawn along — a Lumatic event that long
        // (moved by less than a grid step: still a click)
        if (!drag.moved || Math.abs(drag.to - drag.from) < 1e-6) this.placeRaw(drag.row.type, drag.from);
        else this.createRingEvent(drag.row.type, Math.min(drag.from, drag.to), Math.max(drag.from, drag.to));
        this.needsDraw = true;
        return;
      }
      if (drag.kind === 'create') {
        const row = drag.row;
        // (a click on an empty place: nothing made, what was selected let go)
        if (!drag.moved) {
          if (this.editor.selection.size > 0) this.editor.select([]);
          this.needsDraw = true;
          return;
        }
        if (row.kind === 'poses') {
          const [a, b] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
          const block = this.newBlockFor(row, a, Math.max(b, a + 1));
          this.editor.addRingBlock(block);
          if (isLasers(block)) laserDialog(this.editor, block.id);
          else this.editor.ringEditorHook?.(block.id);
          this.needsDraw = true;
          return;
        }
        if (!isLightRow(row)) return;
        const [a, b] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
        const end = b - a < 1e-6 ? a + Math.max(this.editor.snap, 0.25) : b;
        const tool = this.editor.tool;
        if (tool.kind === 'effect') {
          const effect = this.editor.makeEffect(tool.effect, tool.params, row, a, Math.max(end, a + 1), tool.name);
          if (effect !== null) {
            this.editor.addEffect(effect);
            if (effect.kind === 'gls') {
              // (a new GLS block opens its editor; the tool goes back to plain light)
              this.editor.tool = { kind: 'clip' };
              this.editor.glsEditorHook?.(effect.id);
            }
          }
        } else {
          const clip = this.editor.newClipForRow(row, a, end);
          if (clip !== null) this.editor.addClip(clip);
        }
      } else if (drag.kind === 'glsMove') {
        if (drag.moved && Math.abs(drag.delta) > 1e-6) {
          this.editor.moveGlsBlocks(drag.ids, drag.delta);
        }
      } else if (drag.kind === 'glsCreate') {
        if (drag.moved) {
          const a = Math.min(drag.from, drag.to);
          const b = Math.max(drag.from, drag.to);
          const len = Math.max(this.editor.snap || 0.25, b - a);
          const laneKind = drag.row.boxKind ?? 'color';
          if (laneKind === 'color') {
            const brush = this.editor.brush;
            const created = this.editor.addGlsSimpleClip({
              group: drag.row.group,
              element: drag.row.element,
              start: a,
              end: a + len,
              color: { ...brush.color },
              endColor: null,
              startMode: brush.startMode === 'fade' ? 'flash' : brush.startMode,
              fadeIn: brush.fadeIn,
              endMode: brush.endMode,
              strobe: 0,
            });
            if (created !== null) this.boxData.pick(`sclip:${created.id}`, created.start);
          } else {
            const created = this.editor.addGlsMotionCard({
              group: drag.row.group,
              kind: laneKind,
              axis: drag.row.boxAxis ?? 0,
              beat: a,
              duration: len,
              preset: 'set',
              value: laneKind === 'rotation' ? 45 : laneKind === 'translation' ? 0.5 : 1,
              spread: 0,
              loops: 0,
              direction: 0,
              easing: 3,
              flip: false,
              reverse: false,
            });
            if (created !== null) this.boxData.pick(`mcard:${created.id}`, created.beat);
          }
        }
      } else if (drag.kind === 'box') {
        const beats = [this.xToBeat(Math.min(drag.x0, drag.x1)), this.xToBeat(Math.max(drag.x0, drag.x1))];
        const ys = [Math.min(drag.y0, drag.y1), Math.max(drag.y0, drag.y1)];
        const picked: string[] = [];
        for (const { row, top, height } of this.layout()) {
          if (top + height < ys[0]! || top > ys[1]!) continue;
          if (row.kind === 'raw') {
            for (const event of this.visibleRaw(row.type)) if (event.beat >= beats[0]! && event.beat <= beats[1]!) picked.push(event.id);
            if (isRingRow(row.type)) for (const block of this.blocksOnRow(row.type)) if (block.end > beats[0]! && block.start < beats[1]!) picked.push(block.id);
          } else if (row.kind === 'poses') {
            for (const block of this.blocksOf(row)) if (block.end > beats[0]! && block.start < beats[1]!) picked.push(block.id);
          } else for (const { clip, role, dimmed } of this.clipsOf(row)) if (role !== 'background' && dimmed !== true && clip.end > beats[0]! && clip.start < beats[1]!) picked.push(clip.id);
        }
        this.editor.select(picked, drag.additive ? 'add' : 'replace');
      } else if (drag.kind === 'move' && !drag.moved) {
        // just a click: nothing moved — no undo step for it
        this.editor.undoDiscard();
      } else if (drag.kind === 'move') {
        if (Number.isFinite(drag.rowShift) && drag.rowShift !== 0) {
          this.editor.changed(true);
          this.editor.setStatus(`Light-ID shift: ${drag.rowShift > 0 ? '+' : ''}${String(drag.rowShift)}`);
        }
        // (effects by sound: made anew from the song where they are now)
        this.editor.remakeSoundEffects([...drag.effectOrigin.keys()]);
      }
      this.needsDraw = true;
    });
  }

  private rawCache: { version: number; open: string | null; byType: Map<number, RawEvent[]> } | null = null;

  /** The other events of a type shown on its row (cached per editor version). */
  private visibleRaw(type: number) {
    const version = this.editor.version;
    const open = this.editor.openEffect;
    if (this.rawCache === null || this.rawCache.version !== version || this.rawCache.open !== open) {
      const byType = new Map<number, RawEvent[]>();
      for (const event of this.editor.project?.raw ?? []) {
        if (event.group !== undefined && event.group !== open) continue;
        let list = byType.get(event.type);
        if (list === undefined) byType.set(event.type, (list = []));
        list.push(event);
      }
      this.rawCache = { version, open, byType };
    }
    return this.rawCache.byType.get(type) ?? [];
  }

  /** Where the selected effects (and their events) are now — before a drag. */
  private effectOrigins(): Map<string, EffectOrigin> {
    const out = new Map<string, EffectOrigin>();
    for (const effect of this.editor.selectedEffects()) {
      out.set(effect.id, {
        start: effect.start,
        end: effect.end,
        children: new Map([
          ...this.editor.effectChildren(effect.id).map((clip): [string, { start: number; end: number }] => [clip.id, { start: clip.start, end: clip.end }]),
          ...this.editor.effectRaw(effect.id).map((event): [string, { start: number; end: number }] => [event.id, { start: event.beat, end: event.beat }]),
        ]),
        target: { ...(effect.target === undefined ? {} : { target: effect.target }), type: effect.type, ids: effect.ids === null ? null : [...effect.ids] },
      });
    }
    return out;
  }

  /** Where the selected ring pose blocks are now — before a drag (`poses`: their poses too). */
  private blockOrigins(poses: boolean) {
    const out = new Map<string, { start: number; end: number; sides?: 'left' | 'right' | 'both'; poses: Map<string, number> }>();
    for (const block of this.editor.selectedRingBlocks()) {
      out.set(block.id, {
        start: block.start,
        end: block.end,
        ...(block.lasers === undefined ? {} : { sides: block.lasers.sides }),
        poses: new Map(poses ? block.poses.map((pose) => [pose.id, pose.beat]) : []),
      });
    }
    return out;
  }

  private moveHeaderDrag(clientY: number) {
    const drag = this.headerDrag!;
    if (!drag.active && Math.abs(clientY - drag.startY) < 5) return;
    drag.active = true;
    this.headerDragged = true;
    const list = this.headers.querySelector<HTMLElement>('.th-rows');
    if (list === null) return;
    let marker = list.querySelector<HTMLElement>('.th-drop');
    if (marker === null) {
      marker = document.createElement('div');
      marker.className = 'th-drop';
      list.append(marker);
    }
    const target = this.headerDropTarget(clientY);
    marker.style.display = target === null ? 'none' : 'block';
    if (target !== null) marker.style.top = `${String(target.y + list.scrollTop - 1)}px`;
  }

  private dropHeaderDrag(clientY: number) {
    const drag = this.headerDrag!;
    const target = drag.active ? this.headerDropTarget(clientY) : null;
    this.headerDrag = null;
    this.headers.querySelector('.th-drop')?.remove();
    if (target !== null && target.top === true) this.editor.moveTopRow(drag.row.key, target.to);
    else if (target !== null) this.editor.moveGroupItem(target.parent, target.from, target.to);
    // (the click that ends a drag doesn't pick the light)
    window.setTimeout(() => (this.headerDragged = false), 0);
  }

  /** Zoom so the whole song fits. */
  /** Where the timeline was on this map's difficulty when it was last open (kept in this computer's
   *  storage): its start, zoom and the song's place; on a map never opened before — its first quarter. */
  restoreView() {
    const key = this.viewKey();
    const read = (): { start: number; px: number; beat: number } | null => {
      try {
        return key === null ? null : (JSON.parse(localStorage.getItem(key) ?? 'null') as { start: number; px: number; beat: number } | null);
      } catch {
        return null;
      }
    };
    const saved = read();
    if (saved !== null && Number.isFinite(saved.start) && Number.isFinite(saved.px)) {
      this.pxPerBeat = Math.min(800, Math.max(0.5, saved.px));
      this.viewStart = saved.start;
      if (Number.isFinite(saved.beat)) this.editor.seek(saved.beat);
    } else {
      const end = Math.max(16, this.editor.endBeat);
      this.pxPerBeat = Math.min(800, Math.max(0.5, this.trackWidth / (end / 4 + 2)));
      this.viewStart = -1;
    }
    this.needsDraw = true;
  }

  /** Keeps where the timeline is now for `restoreView` (said often: on every change of the view). */
  saveView() {
    const key = this.viewKey();
    if (key === null) return;
    try {
      localStorage.setItem(key, JSON.stringify({ start: Math.round(this.viewStart * 1000) / 1000, px: Math.round(this.pxPerBeat * 1000) / 1000, beat: Math.round(this.editor.playhead() * 1000) / 1000 }));
    } catch {
      // (only a convenience)
    }
  }

  private viewKey() {
    const map = this.editor.map;
    const row = this.editor.row;
    return map === null || row === null ? null : `lumatic.view:${map.folder.name}|${row.key}`;
  }

  fit() {
    const end = Math.max(16, this.editor.endBeat);
    this.pxPerBeat = Math.max(0.5, this.trackWidth / (end + 4));
    this.viewStart = -1;
    this.needsDraw = true;
  }

  zoom(factor: number) {
    const center = this.editor.playhead();
    this.pxPerBeat = Math.min(800, Math.max(2, this.pxPerBeat * factor));
    this.viewStart = center - this.trackWidth / this.pxPerBeat / 2;
    this.needsDraw = true;
  }

  hoverBeat() {
    return this.hover === null ? null : this.xToBeat(this.hover.x);
  }

  /** Where the mouse is over the timeline's rows: its beat, and the light (or other events') row under
   *  it if any; null when it's elsewhere. */
  pointer(): { beat: number; row: string | null } | null {
    const hover = this.hover;
    if (hover === null || hover.x < GUTTER || hover.x > this.width || hover.y < this.rowsTop || hover.y >= this.rowsBottom) return null;
    const row = this.rowAt(hover.y)?.row;
    return { beat: Math.max(0, this.xToBeat(hover.x)), row: row !== undefined && (isLightRow(row) || row.kind === 'raw') ? row.key : null };
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (w <= 0 || h <= 0) return;
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.fill();
}

/** The id of what a click hit. */
function hitId(hit: { clip: LightClip } | { raw: RawEvent } | { block: RingBlock }) {
  return 'clip' in hit ? hit.clip.id : 'block' in hit ? hit.block.id : hit.raw.id;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;
