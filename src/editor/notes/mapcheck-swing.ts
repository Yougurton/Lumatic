// SPDX-License-Identifier: GPL-2.0-only
/**
 * Lumatic's local MapNote adapter for the swing rules used by
 * KivalEvan/BeatSaber-MapCheck (MIT; see THIRD_PARTY_NOTICES.md).
 *
 * This follows bsmap 2.3.5's swing segmentation/metrics without importing its
 * map parser or changing Lumatic's MapObjects model.
 */
import type { MapChain, MapNote } from './notes';

export interface MapCheckSwing {
  color: number;
  notes: MapNote[];
  first: MapNote;
  last: MapNote;
  /** Highest seconds-per-cell inside the swing (slowest movement). */
  minSpeed: number;
  /** Lowest seconds-per-cell inside the swing (fastest movement). */
  maxSpeed: number;
  ebpm: number;
  ebpmSwing: number;
}

const DIRECTION_ANGLE = [180, 0, 270, 90, 225, 135, 315, 45, 0] as const;
const gridDistance = (a: Pick<MapNote, 'x' | 'y'>, b: Pick<MapNote, 'x' | 'y'>) =>
  Math.hypot(a.x - b.x, a.y - b.y);
export const mapCheckDirectionDifference = (a: number, b: number) => {
  const delta = Math.abs(((a - b) % 360 + 360) % 360);
  return Math.min(delta, 360 - delta);
};
const mod = (value: number, base: number) => ((value % base) + base) % base;

export function mapCheckDirectionAngle(direction: number): number {
  return DIRECTION_ANGLE[direction] ?? 0;
}

/** Angle stored by MapCheck's precomputation for parallel/DD/inline-angle checks. */
export function mapCheckPrecalculatedAngle(note: MapNote): number {
  return mapCheckDirectionAngle(note.d) + (note.d === 8 ? 180 : 0) - (note.a ?? 0);
}

/** Whether the current note starts a new swing, matching bsmap's `swing.next`. */
export function mapCheckNextSwing(
  current: MapNote,
  previous: MapNote,
  context: readonly MapNote[],
  seconds: (beat: number) => number,
): boolean {
  const dt = seconds(current.b) - seconds(previous.b);
  if (context.length > 0) {
    if (dt > 0.005 && current.d !== 8) {
      const angle = mapCheckDirectionAngle(current.d);
      if (context.some((note) => note.d !== 8 && mapCheckDirectionDifference(angle, mapCheckDirectionAngle(note.d)) >= 90)) {
        return true;
      }
    }
    // bsmap's `isInline` uses a 0.5-cell grid-distance boundary.
    if (context.some((note) => gridDistance(current, note) <= 0.5)) return true;
  }
  return (gridDistance(current, previous) > 1.8 && dt > 0.08) || dt > 0.07;
}

/** bsmap's grid-space `isInline` predicate (distinct from world-space hitbox distance). */
export function mapCheckInline(a: Pick<MapNote, 'x' | 'y'>, b: Pick<MapNote, 'x' | 'y'>): boolean {
  return gridDistance(a, b) <= 0.5;
}

export interface MapCheckChainLink {
  id: string;
  b: number;
  x: number;
  y: number;
}

/** Chain links as MapCheck's container has them: between the head and the tail along the curve. */
export function mapCheckChainLinks(chains: readonly MapChain[]): MapCheckChainLink[] {
  const out: MapCheckChainLink[] = [];
  for (const chain of chains) {
    if (chain.sc < 2) continue;
    const head = mapCheckPosition(chain);
    const tailCustom = chain.customData?.tailCoordinates ?? chain.customData?._tailPosition;
    const tail: [number, number] =
      Array.isArray(tailCustom) && typeof tailCustom[0] === 'number' && typeof tailCustom[1] === 'number'
        ? [tailCustom[0], tailCustom[1]]
        : [chain.tx, chain.ty];
    const dx = tail[0] - head[0];
    const dy = tail[1] - head[1];
    const magnitude = Math.hypot(dx, dy);
    const angle = ((mapCheckPrecalculatedAngle({ id: chain.id, b: chain.b, x: chain.x, y: chain.y, c: chain.c, d: chain.d, a: 0 }) - 90) * Math.PI) / 180;
    const control: [number, number] = [Math.cos(angle) * magnitude * 0.5, Math.sin(angle) * magnitude * 0.5];
    for (let index = 1; index < chain.sc; index++) {
      const alpha = index / (chain.sc - 1);
      const t = alpha * chain.s;
      const inverse = 1 - t;
      out.push({
        id: chain.id,
        b: chain.b + (chain.tb - chain.b) * alpha,
        x: head[0] + 2 * inverse * t * control[0] + t * t * dx,
        y: head[1] + 2 * inverse * t * control[1] + t * t * dy,
      });
    }
  }
  return out;
}

function minSliderSpeed(notes: readonly MapNote[], seconds: (beat: number) => number): number {
  let hasStraight = false;
  let hasDiagonal = false;
  let curvedSpeed = 0;
  let speed = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < notes.length; i++) {
    if (i === 0) {
      speed = Math.max(speed, 0);
      continue;
    }
    const previous = notes[i - 1]!;
    const current = notes[i]!;
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    const cellDistance = Math.hypot(dx, dy) || 1;
    const horizontalOrVertical = Math.abs(dx) < 0.001 || Math.abs(dy) < 0.001;
    const diagonal = Math.abs(dx) >= 0.001 && Math.abs(dy) >= 0.001 && Math.abs(Math.abs(dx) - Math.abs(dy)) < 0.001;
    const slantedWindow = cellDistance > 1.8 && !horizontalOrVertical && !diagonal;
    if (horizontalOrVertical && !hasStraight) {
      hasStraight = true;
      curvedSpeed = (seconds(current.b) - seconds(previous.b)) / cellDistance;
    }
    hasDiagonal ||= diagonal || slantedWindow;
    speed = Math.max(speed, (seconds(current.b) - seconds(previous.b)) / cellDistance);
  }
  return hasStraight && hasDiagonal ? curvedSpeed : speed;
}

function maxSliderSpeed(notes: readonly MapNote[], seconds: (beat: number) => number): number {
  let hasStraight = false;
  let hasDiagonal = false;
  let curvedSpeed = Number.MAX_SAFE_INTEGER;
  let speed = Number.POSITIVE_INFINITY;
  for (let i = 0; i < notes.length; i++) {
    if (i === 0) {
      speed = Math.min(speed, Number.MAX_SAFE_INTEGER);
      continue;
    }
    const previous = notes[i - 1]!;
    const current = notes[i]!;
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    const cellDistance = Math.hypot(dx, dy) || 1;
    const horizontalOrVertical = Math.abs(dx) < 0.001 || Math.abs(dy) < 0.001;
    const diagonal = Math.abs(dx) >= 0.001 && Math.abs(dy) >= 0.001 && Math.abs(Math.abs(dx) - Math.abs(dy)) < 0.001;
    const slantedWindow = cellDistance > 1.8 && !horizontalOrVertical && !diagonal;
    if (horizontalOrVertical && !hasStraight) {
      hasStraight = true;
      curvedSpeed = (seconds(current.b) - seconds(previous.b)) / cellDistance;
    }
    hasDiagonal ||= diagonal || slantedWindow;
    speed = Math.min(speed, (seconds(current.b) - seconds(previous.b)) / cellDistance);
  }
  return hasStraight && hasDiagonal ? curvedSpeed : speed;
}

type MapCheckPoint = Pick<MapNote, 'x' | 'y' | 'customData'>;

export function mapCheckPosition(note: MapCheckPoint): [number, number] {
  const custom = note.customData;
  const position = custom?.coordinates ?? custom?._position;
  if (Array.isArray(position) && typeof position[0] === 'number' && typeof position[1] === 'number') {
    return [position[0], position[1]];
  }
  // MapCheck's default grid position is in note-cell units, not Unity metres.
  return [note.x, note.y];
}

/** MapCheck's note-to-note distance in precomputed grid coordinates (including Noodle positions). */
export function mapCheckDistance(a: MapCheckPoint, b: MapCheckPoint): number {
  const [ax, ay] = mapCheckPosition(a);
  const [bx, by] = mapCheckPosition(b);
  return Math.hypot(bx - ax, by - ay);
}

/** Same angle test used by MapCheck's `isNotePointing`. */
export function mapCheckPointsAt(note: MapNote, target: MapCheckPoint, tolerance: number): boolean {
  const [nx, ny] = mapCheckPosition(note);
  const [tx, ty] = mapCheckPosition(target);
  const targetAngle = (Math.atan2(ty - ny, tx - nx) * 180) / Math.PI + 90;
  const noteAngle = mapCheckPrecalculatedAngle(note);
  return mapCheckDirectionDifference(noteAngle, targetAngle) <= tolerance;
}

export function mapCheckSwingable(a: MapNote, b: MapNote, tolerance: number): boolean {
  return mapCheckPointsAt(a, b, tolerance) || mapCheckPointsAt(b, a, tolerance);
}

function angleInRange(angle: number, lower: number, upper: number): boolean {
  return mod(angle - lower, 360) <= mod(upper - lower, 360);
}

function gridAngle(from: MapNote, to: MapNote): number {
  return (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
}

/** bsmap placement.isEndNote, expressed in Lumatic's note-grid coordinates. */
export function mapCheckIsEndNote(end: MapNote, start: MapNote, previousDirection: number, tolerance = 85): boolean {
  const angleFromStart = gridAngle(start, end);
  const angleFromEnd = gridAngle(end, start);
  if (start.d === 8) {
    const direction = mod(mapCheckDirectionAngle(end.d) + 180, 360);
    return angleInRange(angleFromEnd, direction - tolerance, direction + tolerance);
  }
  if (previousDirection !== 8) {
    const direction = mapCheckDirectionAngle(previousDirection);
    return angleInRange(angleFromStart, direction - tolerance, direction + tolerance) ||
      angleInRange(angleFromEnd, direction - tolerance, direction + tolerance);
  }
  const direction = mapCheckDirectionAngle(start.d);
  return angleInRange(angleFromStart, direction - tolerance, direction + tolerance);
}

function mapCheckTimeEbpms(current: MapNote, previous: MapNote, seconds: (beat: number) => number): number {
  const dt = seconds(current.b) - seconds(previous.b);
  return dt > 0 ? 30 / dt : Number.POSITIVE_INFINITY;
}

/** Produces the same per-hand swing segmentation and metrics used by MapCheck's checks. */
export function mapCheckSwings(notes: readonly MapNote[], seconds: (beat: number) => number): MapCheckSwing[] {
  const output: MapCheckSwing[] = [];
  const first: [MapNote | undefined, MapNote | undefined] = [undefined, undefined];
  const previous: [MapNote | undefined, MapNote | undefined] = [undefined, undefined];
  const contexts: [MapNote[], MapNote[]] = [[], []];
  let ebpm = 0;
  let ebpmSwing = 0;
  const push = (color: 0 | 1, group: MapNote[], start: MapNote, end: MapNote, swingEbpm: number, swingStartEbpm: number) => {
    let minSpeed = minSliderSpeed(group, seconds);
    let maxSpeed = maxSliderSpeed(group, seconds);
    if (!(minSpeed > 0 && maxSpeed !== Number.POSITIVE_INFINITY)) {
      minSpeed = 0;
      maxSpeed = 0;
    }
    output.push({ color, notes: [...group], first: start, last: end, minSpeed, maxSpeed, ebpm: swingEbpm, ebpmSwing: swingStartEbpm });
  };

  for (const note of [...notes].sort((a, b) => a.b - b.b)) {
    const color = note.c as 0 | 1;
    const last = previous[color];
    if (last !== undefined) {
      if (mapCheckNextSwing(note, last, contexts[color], seconds)) {
        const start = first[color]!;
        ebpmSwing = mapCheckTimeEbpms(note, start, seconds);
        ebpm = mapCheckTimeEbpms(note, last, seconds);
        push(color, contexts[color], start, last, ebpm, ebpmSwing);
        first[color] = note;
        contexts[color] = [];
      }
    } else {
      first[color] = note;
    }
    previous[color] = note;
    contexts[color].push(note);
  }

  // bsmap emits final swings after iteration and carries the most recently calculated EBPM values.
  for (const color of [0, 1] as const) {
    const start = first[color];
    const end = previous[color];
    if (start !== undefined && end !== undefined) push(color, contexts[color], start, end, ebpm, ebpmSwing);
  }
  return output.sort((a, b) => a.first.b - b.first.b || a.color - b.color);
}
