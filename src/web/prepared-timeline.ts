// SPDX-License-Identifier: GPL-2.0-only
import { clipRank, type SchemeColors } from '../editor/lighting/bake';
import type { Effect } from '../editor/lighting/effects';
import { tr } from '../editor/i18n';
import { laserEvents } from '../editor/lighting/lasers';
import {
  clipLights,
  clipPriority,
  findGroup,
  groupLights,
  isLightType,
  type GroupItem,
  type LightClip,
  type LightGroup,
  type LightRef,
  type RawEvent,
} from '../editor/model';
import { lightGroupName, otherEventName } from '../editor/map/names';
import {
  chromaMoveBeats,
  isBarRing,
  isLasers,
  isSingleRing,
  isTurn,
  isZoom,
  laserBlockMove,
  poseBase,
  ringDelay,
  type RingBlock,
  type RingPose,
} from '../editor/lighting/rings';
import { drawTimelineEffectChild, timelineClipColor } from '../editor/lighting/timeline-effect-clips';

export type PreparedEventTuple = [
  beat: number,
  type: number,
  value: number,
  floatValue: number,
  customData?: Record<string, unknown>,
];

export interface PreparedTimelineData {
  bpm: number;
  startBeat: number;
  endBeat: number;
  clips: LightClip[];
  groups: LightGroup[];
  rowOrder: string[];
  effects: Effect[];
  ringBlocks: RingBlock[];
  raw: RawEvent[];
  expanded: number[];
  expandedGroups: string[];
  replacedTypes: Record<string, string>;
  removedTypes: Record<string, number>;
  events: PreparedEventTuple[];
}

type Row =
  | { kind: 'group'; key: string; type: number; label: string; lights: number[]; depth: number }
  | { kind: 'light'; key: string; type: number; id: number; label: string; depth: number }
  | { kind: 'custom'; key: string; group: LightGroup; label: string; depth: number }
  | { kind: 'raw'; key: string; type: number; label: string; depth: number };

interface ShownClip {
  clip: LightClip;
  effect?: Effect;
  partial: boolean;
  level: number;
  role: 'own' | 'inner' | 'background';
}

interface TimelineOptions {
  track: HTMLElement;
  canvas: HTMLCanvasElement;
  labels: HTMLElement;
  data: PreparedTimelineData;
  lights: Array<{ type: number; lightId: number }>;
  scheme: SchemeColors;
}

const ROW_H = 28;
const RULER_H = 22;
const LAYER_FACTOR = [1, 0.8, 0.64, 0.52, 0.44];
const RING_EVENT_TYPE = 8;
const ZOOM_EVENT_TYPE = 9;
const isRingRow = (type: number) => type === RING_EVENT_TYPE || type === ZOOM_EVENT_TYPE || type === 12 || type === 13;
const round3 = (value: number) => Math.round(value * 1000) / 1000;

function effectProxy(effect: Effect): LightClip {
  const params = effect.params;
  return {
    id: effect.id,
    type: effect.type,
    ids: effect.ids === null ? null : [...effect.ids],
    ...(effect.target === undefined ? {} : { target: effect.target }),
    ...(effect.ids !== null && effect.ids.length === 1 && effect.target === undefined ? { scope: 'light' as const } : {}),
    start: effect.start,
    end: effect.end,
    startMode: 'on',
    fadeIn: 0.5,
    endMode: 'stay',
    color: effect.kind === 'gls'
      ? (effect.gls?.boxes.find((box) => box.kind === 'color')?.blocks?.[0]?.color
        ?? effect.gls?.boxes.find((box) => box.kind === 'color')?.events[0]?.color
        ?? params.color)
      : params.color,
    endColor: effect.kind === 'gls' ? null : params.color2,
    layer: effect.layer,
  };
}

/**
 * A read-only, seekable picture of the prepared Lumatic project matching
 * Lumatic's real editor timeline (including ring rotation, ring zoom and laser
 * speed rows).
 */
export class PreparedTimeline {
  private readonly rows: Row[];
  private readonly children = new Map<string, LightClip[]>();
  private readonly resizeObserver: ResizeObserver;
  private cssWidth = 1;

  constructor(private readonly options: TimelineOptions) {
    for (const clip of options.data.clips) {
      if (clip.group === undefined) continue;
      const children = this.children.get(clip.group) ?? [];
      children.push(clip);
      this.children.set(clip.group, children);
    }
    this.rows = this.buildRows();
    const { labels, track } = options;
    labels.style.paddingTop = `${RULER_H}px`;
    labels.style.gridTemplateRows = `repeat(${this.rows.length}, ${ROW_H}px)`;
    labels.replaceChildren(...this.rows.map((row) => {
      const label = document.createElement('span');
      label.textContent = row.label;
      label.style.paddingLeft = `${8 + row.depth * 11}px`;
      label.title = row.kind === 'custom'
        ? `${row.label} · ${groupLights(row.group).length} Light IDs`
        : row.label;
      return label;
    }));
    track.style.height = `${RULER_H + this.rows.length * ROW_H}px`;
    this.resizeObserver = new ResizeObserver(this.draw);
    this.resizeObserver.observe(track);
    this.draw();
  }

  private buildRows(): Row[] {
    const { data, lights } = this.options;
    const openGroups = new Set(data.expandedGroups);
    const replaced = new Map<number, string>();
    for (const [type, id] of Object.entries(data.replacedTypes)) {
      if (findGroup(data.groups, id) !== null) replaced.set(Number(type), id);
    }
    const taken = new Map<number, Set<number>>();
    const takeLights = (items: readonly GroupItem[]) => {
      for (const item of items) {
        if (item.kind !== 'group') continue;
        if (item.takesLights === true) {
          for (const light of groupLights(item)) taken.set(light.type, (taken.get(light.type) ?? new Set()).add(light.id));
        }
        takeLights(item.items);
      }
    };
    takeLights(data.groups);

    const byType = new Map<number, number[]>();
    for (const light of lights) {
      if (!isLightType(light.type)) continue;
      byType.set(light.type, [...(byType.get(light.type) ?? []), light.lightId]);
    }
    for (const clip of data.clips) {
      if (clip.target !== undefined) continue;
      byType.set(clip.type, [...(byType.get(clip.type) ?? []), ...(clip.ids ?? [])]);
    }
    for (const [type, ids] of byType) byType.set(type, [...new Set(ids)].sort((a, b) => a - b));

    const rows: Row[] = [];
    const pushGroup = (group: LightGroup, depth: number) => {
      rows.push({ kind: 'custom', key: `u${group.id}`, group, label: group.name, depth });
      if (!openGroups.has(group.id)) return;
      const types = new Set(groupLights(group).map((light) => light.type));
      for (const item of group.items) {
        if (item.kind === 'group') pushGroup(item, depth + 1);
        else {
          const typeName = types.size > 1 ? ` · ${lightGroupName(item.type)}` : '';
          rows.push({ kind: 'light', key: `l${group.id}/${item.type}:${item.id}`, type: item.type, id: item.id, label: `ID ${item.id}${typeName}`, depth: depth + 1 });
        }
      }
    };

    const tops: { key: string; push: () => void }[] = [];
    for (const type of [...byType.keys()].sort((a, b) => a - b)) {
      if (replaced.has(type) || data.removedTypes[String(type)] !== undefined) continue;
      const all = byType.get(type) ?? [];
      const remaining = all.filter((id) => taken.get(type)?.has(id) !== true);
      if (remaining.length === 0 && all.length > 0) continue;
      tops.push({
        key: `g${type}`,
        push: () => rows.push({ kind: 'group', key: `g${type}`, type, label: lightGroupName(type), lights: remaining, depth: 0 }),
      });
    }
    for (const group of data.groups) tops.push({ key: `u${group.id}`, push: () => pushGroup(group, 0) });
    const rank = (key: string) => {
      const at = data.rowOrder.indexOf(key);
      return at < 0 ? Number.POSITIVE_INFINITY : at;
    };
    tops.map((top, index) => ({ top, index }))
      .sort((a, b) => rank(a.top.key) - rank(b.top.key) || a.index - b.index)
      .forEach(({ top }) => top.push());

    const rawTypes = new Set<number>([
      ...data.raw.map((event) => event.type),
      ...data.events.map((event) => event[1]).filter((type) => !isLightType(type)),
    ]);
    for (const block of data.ringBlocks) {
      if (block.kind === 'zoom') rawTypes.add(ZOOM_EVENT_TYPE);
      else if (block.kind === 'lasers') {
        rawTypes.add(12);
        rawTypes.add(13);
      } else rawTypes.add(RING_EVENT_TYPE);
    }
    for (const type of [...rawTypes].sort((a, b) => a - b)) {
      rows.push({ kind: 'raw', key: `r${type}`, type, label: tr(otherEventName(type)), depth: 0 });
    }
    return rows;
  }

  private rowClips(row: Row): ShownClip[] {
    if (row.kind === 'raw') return [];
    const { data } = this.options;
    const candidates: Array<{ clip: LightClip; effect?: Effect }> = [
      ...data.clips.filter((clip) => clip.group === undefined).map((clip) => ({ clip })),
      ...data.effects.map((effect) => ({ clip: effectProxy(effect), effect })),
    ];
    const rowPriority = row.kind === 'group' ? 0 : row.kind === 'light' ? 9 : Math.min(8, findGroup(data.groups, row.group.id)?.depth ?? 1);
    const members: LightRef[] = row.kind === 'custom' ? groupLights(row.group) : [];
    const memberIds = new Map<number, number[]>();
    for (const light of members) memberIds.set(light.type, [...(memberIds.get(light.type) ?? []), light.id]);
    const replaced = new Map<number, string>(Object.entries(data.replacedTypes).map(([type, id]) => [Number(type), id]));
    const found: Array<ShownClip & { rank: number }> = [];

    for (const candidate of candidates) {
      const { clip } = candidate;
      const lights = clipLights(clip, data.groups);
      let touched = false;
      let partial = false;
      if (row.kind === 'group') {
        if (!lights.has(row.type)) continue;
        const ids = lights.get(row.type)!;
        touched = ids === null || ids.some((id) => row.lights.includes(id));
        partial = ids !== null && !(row.lights.length > 0 && row.lights.every((id) => ids.includes(id)));
      } else if (row.kind === 'light') {
        if (!lights.has(row.type)) continue;
        const ids = lights.get(row.type)!;
        touched = ids === null || ids.includes(row.id);
      } else {
        let count = 0;
        for (const [type, ids] of memberIds) {
          if (!lights.has(type)) continue;
          const lit = lights.get(type)!;
          count += lit === null ? ids.length : ids.filter((id) => lit.includes(id)).length;
        }
        touched = count > 0;
        partial = count < members.length;
      }
      if (!touched) continue;
      const priority = clipPriority(clip, data.groups);
      let role: ShownClip['role'];
      if (row.kind === 'group') role = priority === 0 ? 'own' : 'inner';
      else if (row.kind === 'light') role = clip.scope === 'light' || (clip.target === undefined && clip.ids !== null) ? 'own' : 'background';
      else role = clip.target === row.group.id || (clip.target === undefined && clip.scope !== 'light' && replaced.get(clip.type) === row.group.id)
        ? 'own'
        : priority > rowPriority ? 'inner' : 'background';
      found.push({ ...candidate, partial, role, rank: clipRank(clip, data.groups), level: 0 });
    }
    const ranks = [...new Set(found.map((item) => item.rank))].sort((a, b) => a - b);
    return found.sort((a, b) => a.rank - b.rank || a.clip.start - b.clip.start).map((item) => ({
      clip: item.clip,
      ...(item.effect === undefined ? {} : { effect: item.effect }),
      partial: item.partial,
      role: item.role,
      level: ranks.indexOf(item.rank),
    }));
  }

  private x(beat: number, width: number) {
    const { data } = this.options;
    return ((beat - data.startBeat) / (data.endBeat - data.startBeat)) * width;
  }

  private pxPerBeat(width: number) {
    const { data } = this.options;
    return width / Math.max(1e-6, data.endBeat - data.startBeat);
  }

  private color(color: LightClip['color'], alpha = 1) {
    return timelineClipColor(color, this.options.scheme, alpha);
  }

  private drawClip(shown: ShownClip, x: number, y: number, w: number, h: number, ctx: CanvasRenderingContext2D) {
    const { clip } = shown;
    ctx.save();
    ctx.globalAlpha = shown.role === 'background' ? 0.28 : 1;
    const startColor = this.color(clip.color);
    const endColor = this.color(clip.endColor ?? clip.color);
    const gradient = ctx.createLinearGradient(x, 0, x + Math.max(1, w), 0);
    const stop = (value: number) => Math.max(0, Math.min(1, value));
    if (clip.startMode === 'fade') {
      const fadeBeats = (1.5 * this.options.data.bpm) / 60;
      gradient.addColorStop(0, startColor);
      gradient.addColorStop(stop(fadeBeats / Math.max(1e-6, clip.end - clip.start)), this.color(clip.color, 0.08));
      gradient.addColorStop(1, this.color(clip.color, 0.08));
    } else {
      const rise = clip.startMode === 'fadeIn' ? stop(clip.fadeIn / Math.max(1e-6, clip.end - clip.start)) : 0;
      gradient.addColorStop(0, rise > 0 ? this.color(clip.color, 0.08) : startColor);
      if (rise > 0) gradient.addColorStop(rise, startColor);
      const span = Math.max(1e-6, clip.end - clip.start);
      if (clip.endMode === 'fade' && clip.fadeOut !== undefined && clip.fadeOut > 0 && clip.fadeOut < span) {
        gradient.addColorStop(stop(Math.max(rise, 1 - clip.fadeOut / span)), clip.endColor === null ? startColor : endColor);
      }
      gradient.addColorStop(1, clip.endMode === 'fade' ? this.color(clip.endColor ?? clip.color, 0.08) : endColor);
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, Math.max(1.5, w), h);
    if (shown.partial) {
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
    }
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = shown.role === 'background' ? 0.28 : 1;
    if (clip.startMode === 'flash' || clip.startMode === 'fade') {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillRect(x, y, Math.min(3, Math.max(1, w)), h);
    }
    if (clip.endMode === 'stay' && w > 28) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.moveTo(x + w - 7, y + h / 2 - 4);
      ctx.lineTo(x + w - 1, y + h / 2);
      ctx.lineTo(x + w - 7, y + h / 2 + 4);
      ctx.fill();
    }
    if (shown.role !== 'background') {
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
    }
    ctx.restore();
  }

  private drawEffect(shown: ShownClip & { effect: Effect }, x: number, y: number, w: number, h: number, ctx: CanvasRenderingContext2D) {
    const { effect } = shown;
    const children = this.children.get(effect.id) ?? [];
    const background = shown.role === 'background';
    const inner = shown.role === 'inner';
    ctx.save();
    ctx.globalAlpha = background ? 0.3 : inner ? 0.6 : 1;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = '#14151b';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = this.color(effect.params.color, 0.1);
    ctx.fillRect(x, y, w, h);
    const slots = Math.max(1, ...children.map((child) => (child.slot ?? 0) + 1));
    const laneH = Math.max(1, (h - 4) / slots);
    const crowded = w < children.length * 1.5;
    const lastColumn = new Map<number, number>();
    for (const child of children) {
      const cx = this.x(child.start, this.cssWidth);
      const cw = Math.max(1.5, this.x(child.end, this.cssWidth) - cx);
      const slot = child.slot ?? 0;
      const ly = slot < 0 ? y + 2 : Math.floor(y + 2 + slot * laneH);
      const lh = slot < 0 ? h - 4 : Math.max(1.5, Math.round(laneH - (laneH > 3 ? 1 : 0)));
      drawTimelineEffectChild(ctx, child, (color, alpha) => this.color(color, alpha), cx, ly, cw, lh, crowded, lastColumn);
    }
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
    ctx.save();
    ctx.globalAlpha = inner ? 0.7 : 1;
    ctx.strokeStyle = this.color(effect.params.color, 0.9);
    ctx.lineWidth = 1.2;
    ctx.setLineDash(effect.custom === true ? [4, 3] : []);
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
    ctx.setLineDash([]);
    if (w > 40 && h >= 12) {
      ctx.beginPath();
      ctx.rect(x, y, w - 4, h);
      ctx.clip();
      ctx.font = '600 10px "Sofia Sans", system-ui, sans-serif';
      const label = `${effect.custom === true ? '✎ ' : '≋ '}${tr(effect.name)}`;
      const textWidth = ctx.measureText(label).width;
      const lx = Math.max(x + 3, x + w - textWidth - 9);
      ctx.fillStyle = 'rgba(10,11,15,0.8)';
      ctx.fillRect(lx, y + h - 14, textWidth + 6, 12);
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(label, lx + 3, y + h - 4);
    }
    ctx.restore();
  }

  private blocksOnRow(type: number): RingBlock[] {
    return this.options.data.ringBlocks.filter((block) =>
      type === RING_EVENT_TYPE
        ? isTurn(block)
        : type === ZOOM_EVENT_TYPE
          ? isZoom(block)
          : isLasers(block) && (laserBlockMove(block).sides === 'both' || (laserBlockMove(block).sides === 'left') === (type === 12)),
    );
  }

  private ringLayout(type: number) {
    type Bar = { id: string; block: RingBlock | null; raw: RawEvent | null; from: number; to: number; lane: number; of: number };
    const bars: Bar[] = [];
    const groups: RingBlock[] = [];
    const rings = 1;
    for (const block of this.blocksOnRow(type)) {
      if (isSingleRing(block)) {
        const pose = block.poses[0]!;
        const from = block.start + pose.beat;
        const length = pose.duration + (isZoom(block) ? 0 : ringDelay(pose, pose.reverse ? 0 : rings - 1, rings));
        bars.push({ id: block.id, block, raw: null, from, to: from + length, lane: 0, of: 1 });
      } else if (isBarRing(block)) {
        bars.push({ id: block.id, block, raw: null, from: block.start, to: block.end, lane: 0, of: 1 });
      } else {
        groups.push(block);
      }
    }
    if (type === RING_EVENT_TYPE || type === ZOOM_EVENT_TYPE) {
      const spb = 60 / this.options.data.bpm;
      for (const event of this.options.data.raw) {
        if (event.type !== type) continue;
        const to = event.beat + chromaMoveBeats(event, spb);
        if (to - event.beat > 1e-3) bars.push({ id: event.id, block: null, raw: event, from: event.beat, to, lane: 0, of: 1 });
      }
    }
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

  private barY(top: number, height: number, lane: number, of: number) {
    const middle = top + height / 2;
    return of <= 1 ? middle : middle + (lane - (of - 1) / 2) * Math.min(5, (height - 6) / of);
  }

  private drawRingBlock(block: RingBlock, top: number, height: number, width: number, ctx: CanvasRenderingContext2D) {
    const x = this.x(block.start, width);
    const pxPerBeat = this.pxPerBeat(width);
    const w = (block.end - block.start) * pxPerBeat;
    if (x > width || x + w < 0) return;
    const y = top + 3;
    const h = height - 6;
    const hue = isLasers(block) ? 18 : isZoom(block) ? 190 : block.mode === 'tracks' ? 275 : 300;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = `hsl(${hue} 35% 17%)`;
    ctx.fillRect(x, y, w, h);
    const cy = y + h / 2;
    const r = Math.max(3, Math.min(8, h / 2 - 3));
    const zoom = isZoom(block);
    const widest = Math.max(1e-3, ...block.poses.map((pose) => Math.abs(pose.step)));
    for (const pose of block.poses) {
      if (pose.beat > block.end - block.start + 1e-6) continue;
      const px = this.x(block.start + pose.beat, width);
      if (zoom) {
        const gap = 1.5 + (Math.abs(pose.step) / widest) * 5;
        ctx.fillStyle = `hsla(${hue} 70% 65% / 0.35)`;
        ctx.fillRect(px, cy - 1, Math.max(0, pose.duration * pxPerBeat), 2);
        ctx.fillStyle = `hsl(${hue} 75% 72%)`;
        for (let k = 0; k < 4; k++) ctx.fillRect(px + k * gap, cy - r, 1.5, r * 2);
        continue;
      }
      ctx.fillStyle = `hsla(${hue} 70% 65% / 0.35)`;
      ctx.fillRect(px, cy - 1, Math.max(0, pose.duration * pxPerBeat), 2);
      ctx.strokeStyle = `hsl(${hue} 75% 72%)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      const angle = ((pose.relative === true ? poseBase(this.options.data.ringBlocks, block, pose) + pose.angle : pose.angle) * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(px, cy);
      ctx.lineTo(px - Math.sin(angle) * r, cy - Math.cos(angle) * r);
      ctx.stroke();
    }
    if (w > 60 && h >= 12) {
      ctx.font = '600 10px "Sofia Sans", system-ui, sans-serif';
      const label = isLasers(block) ? `✳ ${tr(block.name)}` : `${zoom ? '⇹' : '◎'} ${tr(block.name)}`;
      const tw = ctx.measureText(label).width;
      const lx = Math.max(x + 3, x + w - tw - 9);
      ctx.fillStyle = 'rgba(10,11,15,0.8)';
      ctx.fillRect(lx, y + h - 13, tw + 6, 12);
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(label, lx + 3, y + h - 3);
    }
    ctx.restore();
    ctx.strokeStyle = `hsl(${hue} 60% 60%)`;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
  }

  private drawRingIcon(block: RingBlock, pose: RingPose, x: number, cy: number, hue: number, ctx: CanvasRenderingContext2D) {
    const r = 6;
    ctx.fillStyle = '#121318';
    ctx.strokeStyle = `hsl(${hue} 75% 72%)`;
    ctx.lineWidth = 1.5;
    if (isZoom(block)) {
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
    const angle = ((pose.relative === true ? poseBase(this.options.data.ringBlocks, block, pose) + pose.angle : pose.angle) * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(x, cy);
    ctx.lineTo(x - Math.sin(angle) * r, cy - Math.cos(angle) * r);
    ctx.stroke();
  }

  private drawPoseLabels(type: number, top: number, height: number, width: number, hue: number, ctx: CanvasRenderingContext2D) {
    if (type !== RING_EVENT_TYPE && type !== ZOOM_EVENT_TYPE) return;
    const cy = top + height / 2;
    const blocks = this.options.data.ringBlocks.filter((block) => (type === ZOOM_EVENT_TYPE ? isZoom(block) : isTurn(block)) && block.spin === undefined);
    const marks = blocks.flatMap((block) =>
      block.poses.map((pose) => {
        const beat = block.start + pose.beat;
        const relative = pose.relative === true && pose.shape !== 'manual';
        const label = isZoom(block)
          ? String(round3(pose.step))
          : relative
            ? `${pose.angle >= 0 ? '+' : '−'}${String(Math.abs(round3(pose.angle)))}°`
            : `${String(round3(pose.angle))}°`;
        const step = pose.relativeStep === true
          ? `${pose.step >= 0 ? '+' : '−'}${String(Math.abs(round3(pose.step)))}`
          : String(round3(pose.step));
        const full = !isZoom(block) && pose.shape === 'spiral' && (pose.step !== 0 || pose.relativeStep !== true)
          ? `${label} · ${tr('step')} ${step}`
          : label;
        return { beat, label, full };
      }),
    ).sort((a, b) => a.beat - b.beat);

    ctx.font = '600 10px "Sofia Sans", system-ui, sans-serif';
    let lastLabel = -Infinity;
    marks.forEach((mark, index) => {
      const x = this.x(mark.beat, width);
      if (x < -40 || x > width + 10) return;
      let after = index + 1;
      while (after < marks.length && marks[after]!.beat <= mark.beat + 1e-9) after++;
      const next = marks[after];
      const room = (next === undefined ? Infinity : this.x(next.beat, width) - x) - 16;
      const text = ctx.measureText(mark.full).width <= room ? mark.full : ctx.measureText(mark.label).width <= room ? mark.label : null;
      if (height >= 14 && text !== null && x - lastLabel >= 10) {
        ctx.fillStyle = `hsl(${hue} 60% 82%)`;
        ctx.fillText(text, x + 10, cy - 3);
        lastLabel = x;
      }
    });
  }

  private drawRingRow(type: number, top: number, height: number, width: number, hue: number, ctx: CanvasRenderingContext2D) {
    const { bars, groups } = this.ringLayout(type);
    for (const block of groups) this.drawRingBlock(block, top, height, width, ctx);
    const cy = top + height / 2;
    for (const bar of bars) {
      const x0 = this.x(bar.from, width);
      const x1 = this.x(bar.to, width);
      if (x1 < -10 || x0 > width + 10) continue;
      const y = this.barY(top, height, bar.lane, bar.of);
      ctx.fillStyle = `hsla(${hue} 70% 65% / ${bar.raw !== null ? '0.35' : '0.55'})`;
      ctx.fillRect(x0, y - 1, Math.max(1, x1 - x0), bar.raw !== null ? 2 : 3);
      ctx.fillRect(x1 - 1, y - 3, 2, 7);
      const block = bar.block;
      if (block === null) continue;
      if (block.spin !== undefined || isLasers(block)) {
        const back = block.spin !== undefined
          ? (isZoom(block) ? block.spin.rate < 0 : block.spin.speed < 0)
          : laserBlockMove(block).direction === 1;
        ctx.strokeStyle = `hsl(${hue} 75% 72%)`;
        ctx.lineWidth = 1.3;
        for (let px = x0 + 8; px < x1 - 6; px += 22) {
          ctx.beginPath();
          ctx.moveTo(px + (back ? 4 : 0), y - 3);
          ctx.lineTo(px + (back ? 0 : 4), y);
          ctx.lineTo(px + (back ? 4 : 0), y + 3);
          ctx.stroke();
        }
        ctx.fillStyle = `hsl(${hue} 75% 72%)`;
        ctx.fillRect(x0 - 1, cy - 6, 2, 12);
        continue;
      }
      this.drawRingIcon(block, block.poses[0]!, x0, cy, hue, ctx);
    }
    this.drawPoseLabels(type, top, height, width, hue, ctx);
  }

  private drawRaw(row: Extract<Row, { kind: 'raw' }>, top: number, width: number, ctx: CanvasRenderingContext2D) {
    const hue = row.type === 8 ? 300 : row.type === 9 ? 190 : row.type === 5 ? 45 : 140;
    if (isRingRow(row.type)) this.drawRingRow(row.type, top, ROW_H, width, hue, ctx);

    const rawEvents = this.options.data.raw.filter((event) => event.type === row.type);
    const cy = top + ROW_H / 2;
    for (const event of rawEvents) {
      const x = this.x(event.beat, width);
      if (x < -10 || x > width + 10) continue;
      const color = `hsl(${hue} 70% 60%)`;
      ctx.beginPath();
      ctx.moveTo(x, cy - 6);
      ctx.lineTo(x + 5, cy);
      ctx.lineTo(x, cy + 6);
      ctx.lineTo(x - 5, cy);
      ctx.closePath();
      const plainRing = (row.type === 8 || row.type === 9) && (event.customData === undefined || Object.keys(event.customData).length === 0);
      if (plainRing) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    }

    if (row.type === 12 || row.type === 13) {
      const speedOf = (event: { value: number; customData?: Record<string, unknown> }) => {
        const precise = event.customData?.preciseSpeed ?? event.customData?._preciseSpeed ?? event.customData?.speed ?? event.customData?._speed;
        return typeof precise === 'number' ? precise : event.value;
      };
      const beatToSec = (beat: number) => (beat * 60) / this.options.data.bpm;
      const blockMarks = this.options.data.ringBlocks
        .filter(isLasers)
        .flatMap((block) => laserEvents(laserBlockMove(block), block.start, beatToSec))
        .filter((event) => event.type === row.type)
        .map((event) => ({ beat: event.beat, speed: speedOf(event) }));
      const marks = [
        ...rawEvents.map((event) => ({ beat: event.beat, speed: speedOf(event) })),
        ...blockMarks,
      ].sort((a, b) => a.beat - b.beat);
      ctx.font = '600 10px "Sofia Sans", system-ui, sans-serif';
      ctx.fillStyle = '#e8ffe8';
      let last = -Infinity;
      for (const mark of marks) {
        const x = this.x(mark.beat, width);
        if (x < -20 || x > width + 10 || x - last < 22) continue;
        last = x;
        ctx.fillText(String(Math.round(mark.speed * 10) / 10), x + 6, cy - 3);
      }
    }
  }

  private readonly draw = () => {
    const { track, canvas, data } = this.options;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, track.clientWidth);
    const height = Math.max(1, track.clientHeight);
    this.cssWidth = width;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.fillStyle = '#101115';
    ctx.fillRect(0, 0, width, RULER_H);
    for (const [index, row] of this.rows.entries()) {
      const top = RULER_H + index * ROW_H;
      ctx.fillStyle = row.kind === 'group' ? '#1b1d24' : row.kind === 'custom' ? '#1a1c26' : row.kind === 'light' ? '#17181e' : '#191a1f';
      ctx.fillRect(0, top, width, ROW_H);
      ctx.fillStyle = '#25272f';
      ctx.fillRect(0, top + ROW_H - 1, width, 1);
    }

    for (let beat = Math.ceil(data.startBeat); beat <= data.endBeat; beat += 1) {
      const x = this.x(beat, width);
      const major = beat % 4 === 0;
      ctx.fillStyle = major ? 'rgba(255,255,255,0.105)' : 'rgba(255,255,255,0.045)';
      ctx.fillRect(x, RULER_H, 1, height - RULER_H);
      ctx.fillRect(x, RULER_H - 5, 1, 5);
    }
    const beatStep = width / (data.endBeat - data.startBeat) > 42 ? 2 : 4;
    ctx.font = '9px "Sofia Sans", system-ui, sans-serif';
    ctx.fillStyle = '#7f8a9e';
    for (let beat = Math.ceil(data.startBeat); beat <= data.endBeat; beat += beatStep) {
      ctx.fillText(String(beat), this.x(beat, width) + 4, 14);
    }

    for (const [index, row] of this.rows.entries()) {
      const top = RULER_H + index * ROW_H;
      if (row.kind === 'raw') {
        this.drawRaw(row, top, width, ctx);
        continue;
      }
      for (const shown of this.rowClips(row)) {
        const factor = LAYER_FACTOR[Math.min(shown.level, LAYER_FACTOR.length - 1)]!;
        const inner = ROW_H - 4;
        const h = Math.max(6, inner * factor);
        const x = this.x(shown.clip.start, width);
        const y = top + 2 + (inner - h);
        const w = Math.max(1.5, this.x(shown.clip.end, width) - x);
        if (shown.effect === undefined) this.drawClip(shown, x, y, w, h, ctx);
        else this.drawEffect({ ...shown, effect: shown.effect }, x, y, w, h, ctx);
      }
    }
  };
}
