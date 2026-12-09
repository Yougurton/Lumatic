// SPDX-License-Identifier: GPL-2.0-only
import { BPM_EVENT_TYPE } from '../editor';
import { tr } from '../i18n';
import type { NoteReplayOutcome } from './replay-match';
import type { Editor } from '../editor';
import type { MapIssue } from './checks';
import { DIR_ANGLE, directionOf, findAttachedArcs, MIRROR_DIR, objectSpan, placeOf, setPlace, strobeWalls, syncAttachedArcs, wallFootprint, WALL_NAMES, WALL_SHAPES, wallKindOf, type AttachedArcBinding, type MapArc, type MapBomb, type MapChain, type MapNote, type MapObjects, type MapWall, type ObjectKind } from './notes';
import { newId } from '../model';
import { drawGameNote } from './note-draw';
import { jumpOf } from './jump';
import { objectRightClick } from '../ui/object-menu';
import { settings } from '../ui/settings';

/**
 * The notes side's timeline (as in ChroViewer): the grid's four columns as four lanes, time going right.
 * A note is a mark in its colour with its arrow (or dot), and three pips on its side — the lit one its
 * row (bottom, middle, top); a bomb a dark ball; a wall a band across its columns for its length; an arc
 * a curve from its head to its tail, a chain a line with its links. The timeline around it (the ruler,
 * the spectrogram, bookmarks, the song cursor, zoom) is the lights' one.
 *
 * A click on an empty lane puts in what the tool is (a wall: drawn along); a drag there picks
 * everything in its box. Objects: click — pick (Shift/Ctrl: add), drag — move in time and across
 * lanes (Alt: a copy), right click — delete, middle click — the other colour, Alt+wheel — turn.
 */

export interface LaneHost {
  readonly editor: Editor;
  beatToX(beat: number): number;
  xToBeat(x: number): number;
  readonly lanesTop: number;
  readonly lanesBottom: number;
  readonly left: number;
  readonly width: number;
  readonly pxPerBeat: number;
  redraw(): void;
}

type AnyObject = MapNote | MapBomb | MapWall | MapArc | MapChain;
type Found = { kind: ObjectKind; item: AnyObject };

type Drag =
  | { kind: 'move'; grabBeat: number; grabLane: number; anchor: number; origin: Map<string, { b: number; tb?: number; x: number; tx?: number; data?: Record<string, unknown> }>; attachedArcs: AttachedArcBinding[]; moved: boolean }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: 'wall'; from: number; to: number; lane: number; lane2: number }
  | { kind: 'place'; x0: number; y0: number; beat: number; lane: number; additive: boolean }
  | { kind: 'resize'; id: string; edge: 'start' | 'end'; b: number; d: number; moved: boolean }
  /** A chain's head or tail dragged along the lanes (the head's arrow turning to the tail). */
  | { kind: 'chainEnd'; id: string; end: 'head' | 'tail'; origin: MapChain; moved: boolean };

const ROW_NAMES = ['bottom', 'middle', 'top'];
const DIR_NAMES: Record<number, string> = { 0: '↑', 1: '↓', 2: '←', 3: '→', 4: '↖', 5: '↗', 6: '↙', 7: '↘', 8: '•' };
const VB_WINDOW_BY_DIFFICULTY: Record<string, { min: number; max: number }> = {
  Easy: { min: 0.025, max: 1.2 },
  Normal: { min: 0.05, max: 1 },
  Hard: { min: 0.08, max: 0.75 },
  Expert: { min: 0.1, max: 0.625 },
  ExpertPlus: { min: 0.1, max: 0.5 },
};

export class NotesLanes {
  private drag: Drag | null = null;
  hover: { x: number; y: number } | null = null;

  constructor(private readonly host: LaneHost) {}

  private get editor() {
    return this.host.editor;
  }

  laneHeight() {
    return Math.max(18, (this.host.lanesBottom - this.host.lanesTop) / 4);
  }

  laneTop(lane: number) {
    return this.host.lanesTop + lane * this.laneHeight();
  }

  laneAt(y: number): number | null {
    if (y < this.host.lanesTop || y >= this.host.lanesBottom) return null;
    return Math.max(0, Math.min(3, Math.floor((y - this.host.lanesTop) / this.laneHeight())));
  }

  // ----- what's where ------------------------------------------------------------------------------------

  /** The ticks drawn for the notes and bombs in view (as ChroViewer's): a thin stroke in its colour,
   *  in its lane's third that is its row (the top third: the top row). `w`, `h`: its box. */
  private marks(): { found: Found; x: number; y: number; w: number; h: number; free: { row: number; side: -1 | 0 | 1 } | null }[] {
    const host = this.host;
    const from = host.xToBeat(host.left - 8);
    const to = host.xToBeat(host.width + 8);
    const third = this.laneHeight() / 3;
    const out: { found: Found; x: number; y: number; w: number; h: number; free: { row: number; side: -1 | 0 | 1 } | null }[] = [];
    const put = (kind: ObjectKind, item: MapNote | MapBomb) => {
      if (item.b < from || item.b > to) return;
      // (placed freely — Noodle's coordinates: between the lanes where its column is, at the edge
      // beyond the grid; its row a little figure beside it)
      const place = placeOf(item);
      const lane = place.free ? Math.max(-0.4, Math.min(3.4, place.x)) : Math.max(0, Math.min(3, Math.round(item.x)));
      const row = place.free ? Math.max(0, Math.min(2, place.y)) : Math.max(0, Math.min(2, Math.round(item.y)));
      const side = place.x < -0.5 ? -1 : place.x > 3.5 ? 1 : 0;
      out.push({ found: { kind, item }, x: host.beatToX(item.b), y: this.laneTop(lane) + (2 - row + 0.5) * third, w: 4, h: Math.max(4, third - 3), free: place.free ? { row: place.y, side } : null });
    };
    for (const item of this.editor.objects.bombs) put('bombs', item);
    for (const item of this.editor.objects.notes) put('notes', item);
    return out;
  }

  /** How big the arcs' and chains' ends are drawn. */
  private markSize() {
    return Math.max(6, Math.min(14, this.laneHeight() * 0.3));
  }

  private wallRect(wall: MapWall) {
    const x0 = this.host.beatToX(wall.b);
    const x1 = this.host.beatToX(wall.b + Math.max(0, wall.d));
    // (Noodle's walls where their coordinates put them, kept on the lanes)
    const shape = wall.customData === undefined ? wall : wallFootprint(wall);
    const first = Math.max(0, Math.min(3, Math.floor(shape.x + 1e-6)));
    const last = Math.max(first, Math.min(3, Math.ceil(shape.x + shape.w - 1e-6) - 1));
    const top = this.laneTop(first) + 3;
    const bottom = this.laneTop(last) + this.laneHeight() - 3;
    return { x: x0, y: top, w: Math.max(3, x1 - x0), h: bottom - top };
  }

  private laneCenter(x: number) {
    const lane = Math.max(0, Math.min(3, Math.round(x)));
    return this.laneTop(lane) + this.laneHeight() / 2;
  }

  /** The object under the mouse (marks before walls, arcs and chains). */
  hit(x: number, y: number): Found | null {
    const marks = this.marks();
    for (let i = marks.length - 1; i >= 0; i--) {
      const mark = marks[i]!;
      if (Math.abs(x - mark.x) <= mark.w / 2 + 3 && Math.abs(y - mark.y) <= mark.h / 2 + 1) return mark.found;
    }
    // (an arc or a chain: by its head or its tail)
    for (const kind of ['chains', 'arcs'] as const) {
      for (const item of this.editor.objects[kind]) {
        const hx = this.host.beatToX(item.b);
        const tx = this.host.beatToX(item.tb);
        const reach = kind === 'chains' ? this.markSize() / 2 + 2 : 7;
        if (Math.hypot(x - hx, y - this.laneCenter(item.x)) <= reach || Math.hypot(x - tx, y - this.laneCenter(item.tx)) <= 7) return { kind, item };
        // (a chain: along its line too — dragged by it, it moves whole)
        if (kind === 'chains' && segmentDistance(x, y, hx, this.laneCenter(item.x), tx, this.laneCenter(item.tx)) <= 4) return { kind, item };
      }
    }
    for (const wall of this.editor.objects.walls) {
      const r = this.wallRect(wall);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return { kind: 'walls', item: wall };
    }
    return null;
  }

  // ----- drawing ------------------------------------------------------------------------------------------

  private rgb(color: readonly number[], alpha = 1) {
    return `rgba(${color
      .slice(0, 3)
      .map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255))
      .join(',')},${String(alpha)})`;
  }

  draw(ctx: CanvasRenderingContext2D) {
    const host = this.host;
    const editor = this.editor;
    const colors = editor.preview.colors;
    const noteColor = (c: number) => (c === 0 ? colors.leftNote : colors.rightNote);
    const h = this.laneHeight();
    // lanes
    for (let lane = 0; lane < 4; lane++) {
      const top = this.laneTop(lane);
      ctx.fillStyle = lane % 2 === 0 ? '#17181e' : '#191a20';
      ctx.fillRect(0, top, host.width, h);
      ctx.fillStyle = '#25272f';
      ctx.fillRect(0, top + h - 1, host.width, 1);
    }
    // (the middle: between the left hand's columns and the right hand's)
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(0, this.laneTop(2) - 1, host.width, 1);
    // vision block zones: shaded & hatched half-grid danger windows after middle-row center blockers
    this.drawVisionBlockZones(ctx);
    // the tempo changes (set on the lights' timeline): a line down the lanes, the BPM at its top
    ctx.font = '600 10px system-ui, sans-serif';
    for (const event of editor.project?.raw ?? []) {
      if (event.type !== BPM_EVENT_TYPE) continue;
      const x = Math.round(host.beatToX(event.beat));
      if (x < host.left - 60 || x > host.width + 10) continue;
      ctx.fillStyle = 'rgba(120,255,160,0.55)';
      ctx.fillRect(x, this.laneTop(0), 1, this.laneTop(3) + h - this.laneTop(0));
      ctx.fillStyle = '#b8ffd0';
      ctx.fillText(`${String(Math.round(event.floatValue * 100) / 100)} BPM`, x + 4, this.laneTop(0) + 11);
    }
    void noteColor;
  }

  /**
   * Highlights vision-block danger windows on the 2D timeline:
   * a middle-row center note/bomb/chain at (x=1, y=1) blocks lanes 0–1 (left half),
   * and (x=2, y=1) blocks lanes 2–3 (right half) for the difficulty's MapCheck VB window
   * capped by half-jump duration.
   */
  private drawVisionBlockZones(ctx: CanvasRenderingContext2D) {
    if (!settings().visionLine) return;
    const editor = this.editor;
    const bpm = editor.songBpm;
    if (!Number.isFinite(bpm) || bpm <= 0) return;
    const host = this.host;
    const info = editor.row?.infoDifficulty;
    const njs = info !== undefined && info.noteJumpSpeed > 0 ? info.noteJumpSpeed : 16;
    const halfJump = jumpOf(bpm, njs, info?.noteStartBeatOffset ?? 0).half;
    const range = VB_WINDOW_BY_DIFFICULTY[info?.difficulty ?? 'Expert'] ?? VB_WINDOW_BY_DIFFICULTY.Expert!;
    const hjdSeconds = (halfJump * 60) / bpm;
    const maxSec = Math.min(hjdSeconds, range.max);
    if (maxSec <= range.min) return;
    const minBeats = (range.min * bpm) / 60;
    const maxBeats = (maxSec * bpm) / 60;
    const from = host.xToBeat(host.left - 40);
    const to = host.xToBeat(host.width + 40);
    const scanFrom = from - maxBeats - 0.5;
    const leftRaw: [number, number][] = [];
    const rightRaw: [number, number][] = [];
    const collect = (items: readonly { b: number; x: number; y: number }[]) => {
      for (const item of items) {
        if (item.y !== 1 || (item.x !== 1 && item.x !== 2)) continue;
        if (item.b < scanFrom || item.b > to) continue;
        const span: [number, number] = [item.b + minBeats, item.b + maxBeats];
        if (item.x === 1) leftRaw.push(span);
        else rightRaw.push(span);
      }
    };
    collect(editor.objects.notes);
    collect(editor.objects.bombs);
    collect(editor.objects.chains);
    if (leftRaw.length === 0 && rightRaw.length === 0) return;

    const merge = (spans: [number, number][]): [number, number][] => {
      if (spans.length <= 1) return spans;
      spans.sort((a, b) => a[0] - b[0]);
      const merged: [number, number][] = [spans[0]!];
      for (let i = 1; i < spans.length; i++) {
        const cur = spans[i]!;
        const last = merged[merged.length - 1]!;
        if (cur[0] <= last[1] + 1e-4) last[1] = Math.max(last[1], cur[1]);
        else merged.push(cur);
      }
      return merged;
    };

    const h = this.laneHeight();
    const bandH = h * 2;
    const drawSide = (spans: [number, number][], top: number) => {
      for (const [startBeat, endBeat] of merge(spans)) {
        const x0 = Math.max(host.left, host.beatToX(startBeat));
        const x1 = Math.min(host.width, host.beatToX(endBeat));
        const w = x1 - x0;
        if (w < 1.5) continue;
        ctx.fillStyle = 'rgba(255, 176, 84, 0.085)';
        ctx.fillRect(x0, top, w, bandH);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, top, w, bandH);
        ctx.clip();
        ctx.strokeStyle = 'rgba(255, 184, 96, 0.14)';
        ctx.lineWidth = 1;
        const step = 10;
        const firstX = Math.floor((x0 - bandH) / step) * step;
        ctx.beginPath();
        for (let x = firstX; x < x1 + step; x += step) {
          ctx.moveTo(x, top + bandH);
          ctx.lineTo(x + bandH, top);
        }
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = 'rgba(255, 184, 96, 0.34)';
        ctx.fillRect(Math.round(x0), top, 1, bandH);
        ctx.fillRect(Math.round(x1) - 1, top, 1, bandH);
        if (w >= 26 && bandH >= 24) {
          ctx.fillStyle = 'rgba(255, 200, 128, 0.55)';
          ctx.font = '600 9px system-ui, sans-serif';
          ctx.fillText('VB', x0 + 4, top + 11);
        }
      }
    };
    drawSide(leftRaw, this.laneTop(0));
    drawSide(rightRaw, this.laneTop(2));
  }

  /** The objects over the lanes (and the grid drawn between). */
  drawObjects(ctx: CanvasRenderingContext2D) {
    const host = this.host;
    const editor = this.editor;
    const colors = editor.preview.colors;
    const noteColor = (c: number) => (c === 0 ? colors.leftNote : colors.rightNote);
    const h = this.laneHeight();
    const from = host.xToBeat(host.left - 40);
    const to = host.xToBeat(host.width + 40);
    // walls
    for (const wall of editor.objects.walls) {
      if (wall.b + wall.d < from || wall.b > to) continue;
      const r = this.wallRect(wall);
      const picked = editor.noteSelection.has(wall.id);
      const crouch = wall.y >= 1;
      ctx.fillStyle = this.rgb(colors.obstacle, picked ? 0.45 : 0.28);
      ctx.fillRect(r.x, r.y, r.w, r.h);
      if (crouch) {
        // (a crouch wall: hatched, the player ducks under it)
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.clip();
        ctx.strokeStyle = this.rgb(colors.obstacle, 0.55);
        ctx.lineWidth = 1;
        for (let x = r.x - r.h; x < r.x + r.w; x += 7) {
          ctx.beginPath();
          ctx.moveTo(x, r.y + r.h);
          ctx.lineTo(x + r.h, r.y);
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.strokeStyle = picked ? '#ffe27a' : this.rgb(colors.obstacle, 0.9);
      ctx.lineWidth = picked ? 2 : 1;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      if (r.w > 40 && r.h > 14) {
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(WALL_NAMES[wallKindOf(wall)], r.x + 4, r.y + 11);
      }
    }
    // arcs and chains
    for (const arc of editor.objects.arcs) {
      if (arc.tb < from || arc.b > to) continue;
      const x0 = host.beatToX(arc.b);
      const x1 = host.beatToX(arc.tb);
      const y0 = this.laneCenter(arc.x);
      const y1 = this.laneCenter(arc.tx);
      const picked = editor.noteSelection.has(arc.id);
      ctx.strokeStyle = picked ? '#ffe27a' : this.rgb(noteColor(arc.c), 0.8);
      ctx.lineWidth = picked ? 3 : 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      const bend = arc.m === 1 ? -h * 0.5 : arc.m === 2 ? h * 0.5 : 0;
      ctx.bezierCurveTo(x0 + (x1 - x0) * 0.35, y0 + bend, x0 + (x1 - x0) * 0.65, y1 + bend, x1, y1);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const [x, y] of [
        [x0, y0],
        [x1, y1],
      ] as const) {
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fillStyle = this.rgb(noteColor(arc.c), 1);
        ctx.fill();
      }
    }
    for (const chain of editor.objects.chains) {
      if (chain.tb < from || chain.b > to) continue;
      const x0 = host.beatToX(chain.b);
      const x1 = host.beatToX(chain.tb);
      const y0 = this.laneCenter(chain.x);
      const y1 = this.laneCenter(chain.tx);
      const picked = editor.noteSelection.has(chain.id);
      ctx.strokeStyle = picked ? '#ffe27a' : this.rgb(noteColor(chain.c), 0.9);
      ctx.lineWidth = picked ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      const links = Math.max(1, Math.round(chain.sc) - 1);
      ctx.fillStyle = this.rgb(noteColor(chain.c), 1);
      for (let k = 1; k <= links; k++) {
        const t = (k / links) * Math.max(0, Math.min(1, chain.s));
        ctx.fillRect(x0 + (x1 - x0) * t - 2, y0 + (y1 - y0) * t - 4, 4, 8);
      }
      // (its head: a note of its own, half a block — drawn as a note with a notch)
      const size = this.markSize() * 0.9;
      this.drawNote(ctx, { id: chain.id, b: chain.b, x: chain.x, y: chain.y, c: chain.c, d: chain.d, a: 0 }, x0, y0, size, this.rgb(noteColor(chain.c)), picked);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x0 - size / 2, y0 + size * 0.12, size, 2);
    }
    // notes and bombs (pixel-column deduplicated per lane when zoomed far out)
    const replayAnalysis = editor.replay?.analysis ?? null;
    const dedupCols = host.pxPerBeat < 10 ? new Map<number, number>() : null;
    for (const { found, x, y, w, h: tall, free } of this.marks()) {
      const picked = editor.noteSelection.has(found.item.id);
      const outcome: NoteReplayOutcome | undefined =
        replayAnalysis === null
          ? undefined
          : found.kind === 'bombs'
            ? replayAnalysis.byBombId.get(found.item.id)
            : replayAnalysis.byNoteId.get(found.item.id);
      const keepReplay = outcome !== undefined && (outcome.isMiss || outcome.isBadCut || outcome.isBombHit || outcome.isOffAngle);
      if (dedupCols !== null && !picked && !keepReplay && free === null) {
        const laneKey = Math.round(y);
        const col = Math.floor(x);
        if (dedupCols.get(laneKey) === col) continue;
        dedupCols.set(laneKey, col);
      }
      if (picked) {
        ctx.fillStyle = '#ffe27a';
        ctx.fillRect(x - w / 2 - 2, y - tall / 2 - 2, w + 4, tall + 4);
      }
      ctx.fillStyle = found.kind === 'bombs' ? '#9a9eaa' : this.rgb(noteColor((found.item as MapNote).c));
      ctx.fillRect(x - w / 2, y - tall / 2, w, tall);
      if (outcome !== undefined) {
        this.drawReplayOutcomeMark(ctx, outcome, x, y, w, tall, host.pxPerBeat);
      }
      if (free !== null) {
        // (placed freely: a ring of dots round it, its row beside it, an arrow off the grid's edge)
        ctx.strokeStyle = 'rgba(143,216,255,0.95)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.strokeRect(x - w / 2 - 3.5, y - tall / 2 - 3.5, w + 7, tall + 7);
        ctx.setLineDash([]);
        if (free.side !== 0) {
          const edge = free.side < 0 ? host.lanesTop + 1 : host.lanesBottom - 1;
          ctx.fillStyle = 'rgba(143,216,255,0.95)';
          ctx.beginPath();
          ctx.moveTo(x - 5, edge + (free.side < 0 ? 6 : -6));
          ctx.lineTo(x + 5, edge + (free.side < 0 ? 6 : -6));
          ctx.lineTo(x, edge);
          ctx.fill();
        }
        if (h >= 30) {
          ctx.fillStyle = 'rgba(143,216,255,0.95)';
          ctx.font = '9px system-ui, sans-serif';
          ctx.fillText(String(Math.round((free.row + 1) * 100) / 100), x + w / 2 + 4, y + 3);
        }
      }
    }
    // the map checker's finds: what's at fault ringed (red: an error, yellow: a warning), a mark over
    // the lanes where it is (the mouse over it tells what's wrong)
    const shown = editor.activeIssues().filter((issue) => issue.level !== 'info' && issue.beat >= from - 8 && issue.beat <= to);
    const faults = this.faults(shown);
    if (faults.size > 0) {
      const byId = new Map<string, { kind: 'notes' | 'bombs' | 'walls' | 'arcs' | 'chains'; item: MapNote | MapWall | { id: string; b: number; x: number } }>();
      for (const item of editor.objects.notes) if (faults.has(item.id)) byId.set(item.id, { kind: 'notes', item });
      for (const item of editor.objects.bombs) if (faults.has(item.id)) byId.set(item.id, { kind: 'bombs', item });
      for (const item of editor.objects.walls) if (faults.has(item.id)) byId.set(item.id, { kind: 'walls', item });
      for (const item of editor.objects.arcs) if (faults.has(item.id)) byId.set(item.id, { kind: 'arcs', item });
      for (const item of editor.objects.chains) if (faults.has(item.id)) byId.set(item.id, { kind: 'chains', item });
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      for (const [id, level] of faults) {
        const found = byId.get(id);
        if (found === undefined) continue;
        ctx.strokeStyle = level === 'error' ? '#ff4d4d' : '#ffc94a';
        if (found.kind === 'walls') {
          const r = this.wallRect(found.item as MapWall);
          ctx.strokeRect(r.x - 2.5, r.y - 2.5, r.w + 5, r.h + 5);
        } else {
          const x = host.beatToX(found.item.b);
          if (x < -20 || x > host.width + 20) continue;
          const y = this.laneCenter(found.item.x);
          ctx.beginPath();
          ctx.arc(x, y, Math.max(9, h * 0.42), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
    }
    let lastMark = -Infinity;
    for (const issue of shown) {
      if (issue.beat < from) continue;
      const x = host.beatToX(issue.beat);
      if (x - lastMark < 4) continue;
      lastMark = x;
      ctx.fillStyle = issue.level === 'error' ? 'rgba(255,77,77,0.22)' : 'rgba(255,201,74,0.16)';
      ctx.fillRect(x - 1, host.lanesTop, 3, host.lanesBottom - host.lanesTop);
      ctx.fillStyle = issue.level === 'error' ? '#ff4d4d' : '#ffc94a';
      ctx.beginPath();
      ctx.moveTo(x - 7, host.lanesTop);
      ctx.lineTo(x + 7, host.lanesTop);
      ctx.lineTo(x, host.lanesTop + 10);
      ctx.fill();
    }
    // replay wall hits and pause markers along the top of the lanes
    if (replayAnalysis !== null) {
      for (const entry of replayAnalysis.wallBeats) {
        if (entry.beat < from - 0.5 || entry.beat > to + 0.5) continue;
        const x = host.beatToX(entry.beat);
        ctx.fillStyle = 'rgba(255, 68, 102, 0.22)';
        ctx.fillRect(x - 1, host.lanesTop, 2, host.lanesBottom - host.lanesTop);
        ctx.fillStyle = '#ff4466';
        ctx.fillRect(x - 4, host.lanesTop, 8, 4);
      }
      for (const entry of replayAnalysis.pauseBeats) {
        if (entry.beat < from - 0.5 || entry.beat > to + 0.5) continue;
        const x = host.beatToX(entry.beat);
        ctx.strokeStyle = 'rgba(130, 190, 255, 0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x + 0.5, host.lanesTop);
        ctx.lineTo(x + 0.5, host.lanesBottom);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    // what's being drawn or boxed
    const drag = this.drag;
    if (drag?.kind === 'wall') {
      const [a, b] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
      const lane = Math.min(drag.lane, drag.lane2);
      const wall: MapWall = { id: '', b: a, d: Math.max(b - a, editor.snap || 0.25), x: lane, y: 0, w: Math.abs(drag.lane2 - drag.lane) + 1, h: 5 };
      const strobe = editor.wallStrobe;
      const pieces = strobe.on ? strobeWalls(wall, a, a + Math.max(wall.d, strobe.step), strobe.step, strobe.fill).map((item) => ({ ...item, id: '' })) : [wall];
      for (const piece of pieces) {
        const r = this.wallRect(piece);
        ctx.fillStyle = this.rgb(colors.obstacle, 0.3);
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = '#ffe27a';
        ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      }
    }
    if (drag?.kind === 'box') {
      const { x0, y0, x1, y1 } = drag;
      ctx.fillStyle = 'rgba(120,170,255,0.12)';
      ctx.strokeStyle = 'rgba(140,180,255,0.8)';
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    this.drawTip(ctx);
  }

  private drawReplayOutcomeMark(
    ctx: CanvasRenderingContext2D,
    outcome: NoteReplayOutcome,
    x: number,
    y: number,
    w: number,
    tall: number,
    pxPerBeat: number,
  ) {
    if (outcome.isMiss || outcome.isBadCut || outcome.isBombHit) {
      // User-specified palette: miss = white cross, bad cut (and bomb hit) = red cross
      const r = Math.max(5.5, Math.min(8.5, Math.max(w, tall) * 0.45));
      const drawX = (color: string, lineWidth: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - r, y - r);
        ctx.lineTo(x + r, y + r);
        ctx.moveTo(x + r, y - r);
        ctx.lineTo(x - r, y + r);
        ctx.stroke();
      };
      drawX('rgba(8, 10, 14, 0.92)', 4.2);
      drawX(outcome.isMiss ? '#ffffff' : '#ff2d43', 2.2);
      ctx.lineCap = 'butt';
      return;
    }
    if (outcome.isOffAngle || outcome.isUnderswing) {
      const dotX = x + w / 2 + 3.5;
      const dotY = y - tall / 2 + 2;
      ctx.fillStyle = outcome.isOffAngle ? '#ff9d2e' : '#ffd257';
      ctx.beginPath();
      ctx.arc(dotX, dotY, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    if (pxPerBeat >= 56 && outcome.maxScore >= 100) {
      ctx.font = '600 9px system-ui, sans-serif';
      ctx.fillStyle =
        outcome.score >= 110
          ? '#7df2b8'
          : outcome.score >= 100
            ? '#d9dce4'
            : outcome.score >= 90
              ? '#ffd166'
              : '#ff965a';
      ctx.textAlign = 'center';
      ctx.fillText(String(outcome.score), x, y + tall / 2 + 10);
      ctx.textAlign = 'left';
    }
  }

  private drawNote(ctx: CanvasRenderingContext2D, note: MapNote, x: number, y: number, size: number, color: string, picked: boolean) {
    drawGameNote(ctx, note, x, y, size, color, picked);
  }

  private drawBomb(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, picked: boolean) {
    const r = size * 0.42;
    ctx.fillStyle = '#2b2d33';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = picked ? '#ffe27a' : '#c9ccd6';
    ctx.lineWidth = picked ? 2.5 : 1.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - r * 0.6, y + r * 0.6);
    ctx.lineTo(x + r * 0.6, y - r * 0.6);
    ctx.stroke();
  }

  /** Three pips beside a mark, bottom to top: the lit one is the note's row. */
  private drawPips(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, row: number) {
    const gap = Math.max(3, size * 0.26);
    for (let k = 0; k < 3; k++) {
      ctx.fillStyle = k === Math.round(row) ? '#ffffff' : 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.arc(x, y + (1 - k) * gap, Math.max(1.3, size * 0.07), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** A note on what's under the mouse (what it is, when, where). */
  /** The objects at fault in these finds, each with its worst level. */
  private faults(issues: MapIssue[]) {
    const out = new Map<string, 'error' | 'warn'>();
    for (const issue of issues) {
      if (issue.level === 'info') continue;
      for (const id of issue.ids) if (out.get(id) !== 'error') out.set(id, issue.level);
    }
    return out;
  }

  /** The finds whose mark is under the mouse (the marks hang over the lanes' top). */
  private issuesAtMark(x: number, y: number) {
    const host = this.host;
    if (y < host.lanesTop - 2 || y > host.lanesTop + 14) return [];
    return this.editor.activeIssues().filter((issue) => issue.level !== 'info' && Math.abs(host.beatToX(issue.beat) - x) <= 8);
  }

  /** A box of lines by the mouse (long lines wrapped). */
  private tipBox(ctx: CanvasRenderingContext2D, at: { x: number; y: number }, lines: { text: string; colour: string; bold?: boolean }[], gridBeat?: number) {
    const most = Math.max(220, Math.min(420, this.host.width * 0.45));
    const wrapped: typeof lines = [];
    for (const line of lines) {
      ctx.font = line.bold === true ? '600 12px system-ui, sans-serif' : '12px system-ui, sans-serif';
      let current = '';
      for (const word of line.text.split(' ')) {
        const next = current === '' ? word : `${current} ${word}`;
        if (ctx.measureText(next).width > most && current !== '') {
          wrapped.push({ ...line, text: current });
          current = word;
        } else current = next;
      }
      wrapped.push({ ...line, text: current });
    }
    ctx.font = '600 12px system-ui, sans-serif';
    // (with a little wall: the grid as it is on this beat, beside the text)
    const cell = 17;
    const gridW = gridBeat === undefined ? 0 : cell * 4 + 12;
    const textW = Math.max(...wrapped.map((line) => ctx.measureText(line.text).width)) + 18;
    const w = textW + gridW;
    const hgt = Math.max(16 * wrapped.length + 10, gridBeat === undefined ? 0 : cell * 3 + 16);
    let x = at.x + 14;
    let y = at.y - hgt - 8;
    if (x + w > this.host.width) x = Math.max(2, at.x - w - 14);
    // (kept on the lanes: above the mouse, or below it when there's no room)
    if (y < this.host.lanesTop + 2) y = Math.min(at.y + 16, this.host.lanesBottom - hgt - 2);
    y = Math.max(this.host.lanesTop + 2, y);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(20,22,28,0.97)';
    roundRect(ctx, x, y, w, hgt, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();
    wrapped.forEach((line, index) => {
      ctx.font = line.bold === true ? '600 12px system-ui, sans-serif' : '12px system-ui, sans-serif';
      ctx.fillStyle = line.colour;
      ctx.fillText(line.text, x + 9 + gridW, y + 18 + index * 16);
    });
    if (gridBeat !== undefined) this.miniWall(ctx, x + 8, y + 8, cell, gridBeat);
  }

  /** The 4×3 wall as it is on a beat: its notes, bombs and walls (what's at the mouse among them). */
  private miniWall(ctx: CanvasRenderingContext2D, left: number, top: number, cell: number, beat: number) {
    const editor = this.editor;
    const colors = editor.preview.colors;
    const at = (row: number) => top + (2 - row) * cell;
    ctx.fillStyle = '#0e0f13';
    ctx.fillRect(left, top, cell * 4, cell * 3);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) ctx.strokeRect(left + k * cell + 0.5, top + 0.5, 0, cell * 3);
    for (let k = 0; k <= 3; k++) ctx.strokeRect(left + 0.5, top + k * cell + 0.5, cell * 4, 0);
    for (const wall of editor.objects.walls) {
      if (wall.b > beat + 1e-3 || wall.b + wall.d < beat - 1e-3) continue;
      ctx.fillStyle = this.rgb(colors.obstacle, 0.35);
      for (let row = 0; row < 3; row++) {
        if (row < wall.y || row >= wall.y + wall.h) continue;
        const x0 = Math.max(0, wall.x);
        const x1 = Math.min(4, wall.x + wall.w);
        if (x1 > x0) ctx.fillRect(left + x0 * cell, at(row), (x1 - x0) * cell, cell);
      }
    }
    for (const bomb of editor.objects.bombs) {
      if (Math.abs(bomb.b - beat) > 1e-3) continue;
      ctx.fillStyle = '#9a9eaa';
      ctx.beginPath();
      ctx.arc(left + (bomb.x + 0.5) * cell, at(bomb.y) + cell / 2, cell * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const note of editor.objects.notes) {
      if (Math.abs(note.b - beat) > 1e-3 || note.x < 0 || note.x > 3 || note.y < 0 || note.y > 2) continue;
      drawGameNote(ctx, note, left + (note.x + 0.5) * cell, at(note.y) + cell / 2, cell * 0.82, this.rgb(note.c === 0 ? colors.leftNote : colors.rightNote), editor.noteSelection.has(note.id), editor.noteRoll(note.id));
    }
  }

  private issueLines(issues: MapIssue[]) {
    return issues.map((issue) => ({ text: `${issue.level === 'error' ? '⛔' : '⚠'} ${issue.text}`, colour: issue.level === 'error' ? '#ff9a9a' : '#ffd77a' }));
  }

  private drawTip(ctx: CanvasRenderingContext2D) {
    const hover = this.hover;
    if (hover === null || this.drag !== null) return;
    const atMark = this.issuesAtMark(hover.x, hover.y);
    if (atMark.length > 0) {
      const beat = atMark[0]!.beat;
      this.tipBox(ctx, hover, [{ text: `Beat ${(Math.round(beat * 1000) / 1000).toString()}`, colour: '#fff', bold: true }, ...this.issueLines(atMark.slice(0, 8))]);
      return;
    }
    const found = this.hit(hover.x, hover.y);
    if (found === null) return;
    const editor = this.editor;
    const item = found.item;
    const seconds = editor.beatToSeconds(item.b);
    const time = `${String(Math.floor(seconds / 60))}:${(seconds % 60).toFixed(2).padStart(5, '0')} · beat ${item.b.toFixed(3)}`;
    let title: string;
    let where = `column ${String(item.x + 1)}, row ${ROW_NAMES[Math.round((item as MapNote).y)] ?? String((item as MapNote).y)}`;
    if (found.kind === 'notes') {
      const note = item as MapNote;
      title = `${note.c === 0 ? 'Red' : 'Blue'} note ${DIR_NAMES[note.d] ?? ''}`;
    } else if (found.kind === 'bombs') title = 'Bomb';
    else if (found.kind === 'walls') {
      const wall = item as MapWall;
      title = WALL_NAMES[wallKindOf(wall)];
      where = `columns ${String(wall.x + 1)}–${String(wall.x + wall.w)}, ${wall.d.toFixed(2)} beats long`;
    } else {
      const span = objectSpan(found.kind, item);
      title = found.kind === 'arcs' ? 'Arc' : `Chain (${String((item as MapChain).sc)} links)`;
      where = `${where} → beat ${span[1].toFixed(3)}`;
    }
    const issues = editor.activeIssues().filter((issue) => issue.level !== 'info' && issue.ids.includes(item.id));
    const replayLines = this.replayTipLines(found.kind, item.id);
    this.tipBox(ctx, hover, [{ text: title, colour: '#fff', bold: true }, { text: time, colour: '#9aa0ad' }, { text: where, colour: '#9aa0ad' }, ...replayLines, ...this.issueLines(issues.slice(0, 6))], found.kind === 'walls' ? Math.max(item.b, Math.min(item.b + (item as MapWall).d, this.host.xToBeat(hover.x))) : item.b);
  }

  private replayTipLines(kind: ObjectKind, id: string): { text: string; colour: string; bold?: boolean }[] {
    const analysis = this.editor.replay?.analysis;
    if (analysis === undefined) return [];
    const outcome = kind === 'bombs' ? analysis.byBombId.get(id) : kind === 'notes' ? analysis.byNoteId.get(id) : undefined;
    if (outcome === undefined) return [];
    if (outcome.isMiss) {
      return [{ text: tr('✕ Replay: MISS'), colour: '#ffffff', bold: true }];
    }
    if (outcome.isBombHit) {
      return [{ text: tr('✕ Replay: BOMB HIT'), colour: '#ff6b7a', bold: true }];
    }
    const signAngle = `${outcome.angleDeviationDeg >= 0 ? '+' : ''}${Math.round(outcome.angleDeviationDeg)}°`;
    const ms = Math.round(outcome.timeOffsetMs);
    const timing = ms === 0 ? '0 ms' : ms < 0 ? tr('{0} ms early', ms) : tr('+{0} ms late', ms);
    if (outcome.isBadCut) {
      const reason = outcome.directionOk ? tr('wrong saber') : tr('wrong direction');
      return [
        { text: tr('✕ Replay: BAD CUT ({0})', reason), colour: '#ff5268', bold: true },
        { text: tr('Angle: {0} · Timing: {1}', signAngle, timing), colour: '#ffb3bc' },
      ];
    }
    const scoreLine =
      outcome.maxScore >= 100
        ? tr('▶ Replay: {0}/{1} (pre {2} + post {3} + acc {4})', outcome.score, outcome.maxScore, outcome.pre, outcome.post, outcome.acc)
        : tr('▶ Replay: {0}/{1}', outcome.score, outcome.maxScore);
    const colour = outcome.isOffAngle || outcome.isUnderswing ? '#ffd166' : '#7df2b8';
    return [
      { text: scoreLine, colour, bold: true },
      { text: tr('Angle: {0} · Timing: {1}', signAngle, timing), colour: '#c5cbd8' },
    ];
  }

  // ----- the mouse -------------------------------------------------------------------------------------

  /** A wall's end under the mouse (its start or end, to stretch it as a light's clip is). */
  private wallEdge(x: number, y: number): { wall: MapWall; edge: 'start' | 'end' } | null {
    for (const wall of this.editor.objects.walls) {
      const r = this.wallRect(wall);
      if (y < r.y || y > r.y + r.h) continue;
      if (Math.abs(x - (r.x + r.w)) <= 6) return { wall, edge: 'end' };
      if (Math.abs(x - r.x) <= 6 && r.w > 12) return { wall, edge: 'start' };
    }
    return null;
  }

  cursor(x: number, y: number) {
    if (this.drag !== null) return this.drag.kind === 'move' ? 'grabbing' : this.drag.kind === 'resize' ? 'ew-resize' : 'default';
    if (this.wallEdge(x, y) !== null) return 'ew-resize';
    return this.hit(x, y) !== null ? 'grab' : this.laneAt(y) !== null ? 'crosshair' : 'default';
  }

  /** A mouse button down on the lanes. */
  mouseDown(event: MouseEvent, x: number, y: number) {
    const editor = this.editor;
    const lane = this.laneAt(y);
    if (lane === null) return;
    const beat = this.host.xToBeat(x);
    const found = this.hit(x, y);
    if (event.button === 1) {
      // middle click: the other colour (as in ChroMapper)
      event.preventDefault();
      if (found !== null && 'c' in found.item) editor.updateObjects([found.item.id], (_kind, item) => ((item as MapNote).c = 1 - (item as MapNote).c));
      return;
    }
    if (event.button === 2) {
      if (found !== null) objectRightClick(editor, event.clientX, event.clientY, found);
      return;
    }
    if (event.button !== 0) return;
    const edge = (found === null || found.kind === 'walls') && !(event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) ? this.wallEdge(x, y) : null;
    if (edge !== null) {
      // a wall's end: stretched or shrunk, as a light's clip is (one undo step)
      editor.selectNotes([edge.wall.id]);
      editor.noteCheckpoint();
      this.drag = { kind: 'resize', id: edge.wall.id, edge: edge.edge, b: edge.wall.b, d: edge.wall.d, moved: false };
      return;
    }
    if (found === null) {
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, additive: true };
        return;
      }
      if (editor.noteTool.kind === 'wall') {
        const from = editor.snapBeat(Math.max(0, beat));
        this.drag = { kind: 'wall', from, to: from, lane, lane2: lane };
        return;
      }
      // (a click puts in a note — a drag boxes)
      this.drag = { kind: 'place', x0: x, y0: y, beat: editor.snapBeat(Math.max(0, beat)), lane, additive: false };
      return;
    }
    const id = found.item.id;
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      editor.selectNotes([id], 'toggle');
      return;
    }
    if (found.kind === 'chains' && !event.altKey) {
      // a chain by its head or its tail: that end dragged (by the line between: the whole of it)
      const chain = found.item as MapChain;
      const nearTail = Math.hypot(x - this.host.beatToX(chain.tb), y - this.laneCenter(chain.tx)) <= 8;
      const nearHead = Math.hypot(x - this.host.beatToX(chain.b), y - this.laneCenter(chain.x)) <= this.markSize() / 2 + 3;
      if (nearTail || nearHead) {
        editor.selectNotes([id]);
        editor.noteCheckpoint();
        this.drag = { kind: 'chainEnd', id, end: nearTail ? 'tail' : 'head', origin: structuredClone(chain), moved: false };
        return;
      }
    }
    if (!editor.noteSelection.has(id)) editor.selectNotes([id]);
    editor.noteCheckpoint();
    if (event.altKey) {
      // Alt: drag a copy
      const copies = editor.selectedObjects().map(({ kind, item }) => ({ kind, item: { ...structuredClone(item), id: newId('n') } as AnyObject }));
      for (const { kind, item } of copies) (editor.objects[kind] as AnyObject[]).push(item);
      editor.noteSelection = new Set(copies.map(({ item }) => item.id));
    }
    const origin = new Map<string, { b: number; tb?: number; x: number; tx?: number; data?: Record<string, unknown> }>();
    for (const { item } of editor.selectedObjects()) origin.set(item.id, { b: item.b, x: item.x, ...('tb' in item ? { tb: item.tb, tx: item.tx } : {}), ...(item.customData !== undefined ? { data: structuredClone(item.customData) } : {}) });
    const attachedArcs = event.altKey ? [] : findAttachedArcs(editor.selectedObjects().filter((entry) => entry.kind === 'notes').map((entry) => entry.item as MapNote), editor.objects.arcs, editor.noteSelection);
    this.drag = { kind: 'move', grabBeat: beat, grabLane: lane, anchor: found.item.b, origin, attachedArcs, moved: event.altKey };
  }

  /** The mouse moved (a drag going on: true). */
  mouseMove(x: number, y: number): boolean {
    this.hover = { x, y };
    const drag = this.drag;
    if (drag === null) return false;
    const editor = this.editor;
    const beat = this.host.xToBeat(x);
    if (drag.kind === 'place') {
      if (Math.hypot(x - drag.x0, y - drag.y0) > 5) this.drag = { kind: 'box', x0: drag.x0, y0: drag.y0, x1: x, y1: y, additive: drag.additive };
      this.host.redraw();
      return true;
    }
    if (drag.kind === 'chainEnd') {
      const chain = editor.objects.chains.find((item) => item.id === drag.id);
      if (chain === undefined) return true;
      const o = drag.origin;
      const at = editor.snapBeat(Math.max(0, beat));
      const lane = this.laneAt(Math.max(this.host.lanesTop, Math.min(this.host.lanesBottom - 1, y))) ?? (drag.end === 'tail' ? o.tx : o.x);
      const least = 1 / 64;
      if (drag.end === 'tail') {
        chain.tb = round(Math.max(chain.b + least, at));
        chain.tx = lane;
      } else {
        chain.b = round(Math.min(chain.tb - least, at));
        chain.x = lane;
      }
      chain.d = directionOf(chain.tx - chain.x, chain.ty - chain.y, o.d);
      drag.moved = chain.b !== o.b || chain.tb !== o.tb || chain.x !== o.x || chain.tx !== o.tx;
      editor.noteVersion++;
      editor.rebuildPreview();
      this.host.redraw();
      return true;
    }
    if (drag.kind === 'resize') {
      const wall = editor.objects.walls.find((item) => item.id === drag.id);
      if (wall === undefined) return true;
      const at = editor.snapBeat(Math.max(0, beat));
      const least = Math.max(1 / 64, editor.snap || 1 / 16);
      const end = drag.b + drag.d;
      if (drag.edge === 'end') {
        wall.b = drag.b;
        wall.d = round(Math.max(least, at - drag.b));
      } else {
        wall.b = round(Math.min(at, end - least));
        wall.d = round(end - wall.b);
      }
      drag.moved = wall.b !== drag.b || wall.d !== drag.d;
      editor.noteVersion++;
      editor.rebuildPreview();
    } else if (drag.kind === 'box') {
      drag.x1 = x;
      drag.y1 = y;
    } else if (drag.kind === 'wall') {
      drag.to = editor.snapBeat(Math.max(0, beat));
      drag.lane2 = this.laneAt(Math.max(this.host.lanesTop, Math.min(this.host.lanesBottom - 1, y))) ?? drag.lane2;
    } else {
      const target = editor.snapBeat(drag.anchor + (beat - drag.grabBeat));
      const shift = Math.max(-Math.min(...[...drag.origin.values()].map((o) => o.b)), target - drag.anchor);
      const lane = this.laneAt(Math.max(this.host.lanesTop, Math.min(this.host.lanesBottom - 1, y))) ?? drag.grabLane;
      let laneShift = lane - drag.grabLane;
      // (nothing goes off the grid)
      for (const found of editor.selectedObjects()) {
        const o = drag.origin.get(found.item.id);
        if (o === undefined) continue;
        const width = found.kind === 'walls' ? (found.item as MapWall).w : 1;
        const lows = [o.x, o.tx ?? o.x];
        const highs = [o.x + width - 1, o.tx ?? o.x];
        laneShift = Math.max(laneShift, -Math.min(...lows));
        laneShift = Math.min(laneShift, 3 - Math.max(...highs));
      }
      if (shift !== 0 || laneShift !== 0) drag.moved = true;
      for (const found of editor.selectedObjects()) {
        const o = drag.origin.get(found.item.id);
        if (o === undefined) continue;
        const item = found.item;
        item.b = round(o.b + shift);
        item.x = o.x + laneShift;
        // (placed freely — Noodle's coordinates: moved by as many lanes)
        if (o.data !== undefined) {
          const data = structuredClone(o.data);
          item.customData = data;
          if (found.kind === 'notes' || found.kind === 'bombs') {
            const place = placeOf({ x: o.x, y: item.y, customData: o.data });
            if (place.free) setPlace(item, place.x + laneShift, place.y);
          } else if (found.kind === 'walls') {
            const position = data.coordinates ?? data._position;
            if (Array.isArray(position) && typeof position[0] === 'number') position[0] += laneShift;
          }
        }
        if ('tb' in item && o.tb !== undefined && o.tx !== undefined) {
          item.tb = round(o.tb + shift);
          item.tx = o.tx + laneShift;
        }
      }
      syncAttachedArcs(editor.objects, drag.attachedArcs);
      editor.noteVersion++;
      editor.rebuildPreview();
    }
    this.host.redraw();
    return true;
  }

  mouseUp(event: MouseEvent) {
    const drag = this.drag;
    this.drag = null;
    if (drag === null) return;
    const editor = this.editor;
    if (drag.kind === 'resize' || drag.kind === 'chainEnd') {
      if (drag.moved) editor.notesChanged(true);
      else editor.noteUndoDiscard();
    } else if (drag.kind === 'place') {
      this.place(drag.beat, drag.lane);
    } else if (drag.kind === 'box') {
      const [x0, x1] = [Math.min(drag.x0, drag.x1), Math.max(drag.x0, drag.x1)];
      const [y0, y1] = [Math.min(drag.y0, drag.y1), Math.max(drag.y0, drag.y1)];
      const inside = new Set<string>();
      for (const mark of this.marks()) if (mark.x >= x0 && mark.x <= x1 && mark.y >= y0 && mark.y <= y1) inside.add(mark.found.item.id);
      for (const wall of editor.objects.walls) {
        const r = this.wallRect(wall);
        if (r.x <= x1 && r.x + r.w >= x0 && r.y <= y1 && r.y + r.h >= y0) inside.add(wall.id);
      }
      for (const kind of ['arcs', 'chains'] as const) {
        for (const item of editor.objects[kind]) {
          const hx = this.host.beatToX(item.b);
          const hy = this.laneCenter(item.x);
          if (hx >= x0 && hx <= x1 && hy >= y0 && hy <= y1) inside.add(item.id);
        }
      }
      editor.selectNotes(inside, drag.additive || event.shiftKey ? 'add' : 'replace');
    } else if (drag.kind === 'wall') {
      const [a, b] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
      const lane = Math.min(drag.lane, drag.lane2);
      const wide = Math.abs(drag.lane2 - drag.lane) + 1;
      const length = Math.max(b - a, editor.snap || 0.25);
      const strobe = editor.wallStrobe;
      if (strobe.on) {
        // (a strobe: short walls one every step over the stretch drawn)
        const made = strobeWalls({ x: lane, ...WALL_SHAPES[editor.wallKind], w: wide }, a, a + Math.max(length, strobe.step), strobe.step, strobe.fill);
        editor.addObjects(made.map((item) => ({ kind: 'walls' as const, item: { ...item, id: newId('n') } })), false);
      } else editor.addObjects([{ kind: 'walls', item: { id: newId('n'), b: a, x: lane, ...WALL_SHAPES[editor.wallKind], d: round(length), w: wide } }], false);
    } else if (!drag.moved) {
      editor.noteUndoDiscard();
    } else {
      editor.notesChanged(true);
    }
    this.host.redraw();
  }

  /** What the tool puts in at a beat in a lane (its row: the one picked on the grid). */
  place(beat: number, lane: number, row = this.editor.noteRow) {
    const editor = this.editor;
    const tool = editor.noteTool;
    const same = (item: { b: number; x: number; y: number }) => Math.abs(item.b - beat) < 1e-4 && item.x === lane && item.y === row;
    const there = [...editor.objects.notes, ...editor.objects.bombs].find(same);
    if (there !== undefined) {
      editor.selectNotes([there.id]);
      return;
    }
    if (tool.kind === 'bomb') editor.addObjects([{ kind: 'bombs', item: { id: newId('n'), b: beat, x: lane, y: row } }], false);
    else if (tool.kind === 'wall') editor.addObjects([{ kind: 'walls', item: { id: newId('n'), b: beat, x: lane, ...WALL_SHAPES[editor.wallKind], d: 1, w: 1 } }], false);
    else editor.addObjects([{ kind: 'notes', item: { id: newId('n'), b: beat, x: lane, y: row, c: tool.kind === 'red' ? 0 : 1, d: tool.direction, a: 0 } }], false);
  }

  /** Alt+wheel over a note: its arrow turned an eighth (true: done). */
  wheel(event: WheelEvent, x: number, y: number) {
    if (!event.altKey || event.ctrlKey || event.metaKey) return false;
    const found = this.hit(x, y);
    if (found !== null && found.kind === 'chains') {
      // (a chain: its links one more or less)
      this.editor.updateObjects([found.item.id], (_kind, item) => ((item as MapChain).sc = Math.max(2, Math.min(32, (item as MapChain).sc + (event.deltaY < 0 ? 1 : -1)))), `links:${found.item.id}`);
      return true;
    }
    if (found === null || found.kind !== 'notes') return false;
    const order = [0, 5, 3, 7, 1, 6, 2, 4];
    this.editor.updateObjects(
      this.editor.noteSelection.has(found.item.id) ? this.editor.noteSelection : [found.item.id],
      (kind, item) => {
        if (kind !== 'notes') return;
        const note = item as MapNote;
        if (note.d === 8) return;
        const at = order.indexOf(note.d);
        note.d = order[(at + (event.deltaY > 0 ? 1 : -1) + 8) % 8]!;
      },
      `turn:${found.item.id}`,
    );
    return true;
  }

  leave() {
    this.hover = null;
    this.host.redraw();
  }
}

/** The selected objects mirrored left ↔ right: columns, directions, colours (as in ChroMapper). */
export function mirrorObjects(editor: Editor) {
  const ids = [...editor.noteSelection];
  if (ids.length === 0) return;
  editor.updateObjects(ids, (kind, item) => {
    if (kind === 'walls') {
      const wall = item as MapWall;
      const shape = wallFootprint(wall);
      wall.x = 4 - wall.x - wall.w;
      // (Noodle's place: mirrored about the grid's middle too)
      const position = wall.customData?.coordinates ?? wall.customData?._position;
      if (Array.isArray(position) && typeof position[0] === 'number') position[0] = 4 - shape.x - shape.w - 2;
      return;
    }
    const place = placeOf(item);
    item.x = 3 - item.x;
    if (place.free && (kind === 'notes' || kind === 'bombs')) setPlace(item, 3 - place.x, place.y);
    if ('c' in item) item.c = 1 - item.c;
    if ('d' in item) item.d = MIRROR_DIR[item.d] ?? item.d;
    if ('a' in item) item.a = -item.a;
    if ('tx' in item) item.tx = 3 - item.tx;
    if ('tc' in item) item.tc = MIRROR_DIR[item.tc] ?? item.tc;
    if ('m' in item && item.m !== 0) item.m = 3 - item.m;
  });
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** How far a point is from a line between two points. */
function segmentDistance(x: number, y: number, x0: number, y0: number, x1: number, y1: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export type { MapObjects };
