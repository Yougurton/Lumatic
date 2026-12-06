// SPDX-License-Identifier: GPL-2.0-only
/**
 * Lumatic MapNote adapter for MapCheck/bsmap parity analysis
 * (MIT; see THIRD_PARTY_NOTICES.md).
 */
import type { MapBomb, MapNote } from './notes';
import {
  mapCheckDirectionAngle,
  mapCheckDirectionDifference,
  mapCheckIsEndNote,
  mapCheckNextSwing,
  mapCheckPrecalculatedAngle,
} from './mapcheck-swing';

export interface MapCheckParityIssue {
  note: MapNote;
  status: 'warning' | 'error';
}

type ParityState = 'forehand' | 'backhand' | 'neutral';
type ParityStatus = 'none' | 'warning' | 'error';

const INITIAL_PARITY: Record<0 | 1, { forehand: readonly number[]; backhand: readonly number[] }> = {
  0: { forehand: [1, 3, 6, 7], backhand: [0, 2, 4, 5] },
  1: { forehand: [1, 2, 6, 7], backhand: [0, 3, 4, 5] },
};

const INITIAL_ROTATION: Record<0 | 1, readonly number[]> = {
  0: [0, 0, 90, 90, 45, -45, 45, -45],
  1: [0, 0, -90, -90, -45, 45, -45, 45],
};

const PARITY_ROTATION: Record<0 | 1, { forehand: readonly number[]; backhand: readonly number[] }> = {
  0: {
    forehand: [180, 0, -90, 90, -135, 135, -45, 45],
    backhand: [0, 180, 90, -90, 45, -45, 135, -135],
  },
  1: {
    forehand: [-180, 0, -90, 90, -135, 135, -45, 45],
    backhand: [0, -180, 90, -90, 45, -45, 135, -135],
  },
};

const ROTATION_CONSTRAINT: Record<0 | 1, [number, number]> = {
  0: [-155, 195],
  1: [-195, 155],
};

const oppositeParity = (state: Exclude<ParityState, 'neutral'>): Exclude<ParityState, 'neutral'> =>
  state === 'forehand' ? 'backhand' : 'forehand';

function isCenterBomb(bomb: MapBomb, color: 0 | 1): boolean {
  return bomb.x === (color === 0 ? 1 : 2);
}

/** Match bsmap's placement.predictDirection for an ANY/dot note in a swing. */
function predictDirection(end: MapNote, start: MapNote): number {
  if (mapCheckIsEndNote(end, start, 8)) return end.d === 8 ? start.d : end.d;
  if (end.d !== 8) return end.d;
  if (end.b <= start.b) return 8;

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const horizontal = Math.abs(dy) < 0.001;
  const vertical = Math.abs(dx) < 0.001;
  if (end.x > start.x && horizontal) return 3;
  if (end.x < start.x && horizontal) return 2;
  if (end.y > start.y) {
    if (vertical) return 0;
    if (end.x > start.x) return 5;
    if (end.x < start.x) return 4;
  }
  if (end.y < start.y) {
    if (vertical) return 1;
    if (end.x > start.x) return 7;
    if (end.x < start.x) return 6;
  }
  return 8;
}

function expectedDirection(context: readonly MapNote[]): number {
  let expected = 8;
  let previous: MapNote | undefined;
  for (const note of context) {
    if (note.d !== 8) expected = note.d;
    if (previous !== undefined && expected === 8) expected = predictDirection(note, previous);
    previous = note;
  }
  return expected;
}

class HandParity {
  state: ParityState;
  rotation: number;

  constructor(notes: readonly MapNote[], bombs: readonly MapBomb[], readonly color: 0 | 1) {
    this.state = this.predictStartState(notes, bombs);
    this.rotation = this.predictStartRotation(notes);
  }

  check(noteContext: readonly MapNote[], bombContext: readonly MapBomb[]): ParityStatus {
    if (this.state === 'neutral' || noteContext.length === 0) return 'none';

    const startTime = noteContext[0]!.b;
    let currentState: ParityState = this.state;
    let currentRotation = this.rotation;
    for (const bomb of bombContext) {
      if (bomb.b - 0.001 > startTime || !isCenterBomb(bomb, this.color)) continue;
      if (bomb.y === 0) {
        currentState = 'backhand';
        currentRotation = 0;
      } else if (bomb.y === 2) {
        currentState = 'forehand';
        currentRotation = 0;
      }
    }

    const direction = expectedDirection(noteContext);
    if (direction === 8) return 'none';
    const parity = oppositeParity(currentState as Exclude<ParityState, 'neutral'>);
    const expectedRotation = PARITY_ROTATION[this.color][parity][direction] ?? 0;
    const [minRotation, maxRotation] = ROTATION_CONSTRAINT[this.color];
    if (Math.abs(currentRotation - expectedRotation) > 180) return 'error';
    if (expectedRotation < minRotation + 45 || expectedRotation > maxRotation - 45) return 'error';
    if (expectedRotation < minRotation + 90 || expectedRotation > maxRotation - 90) return 'warning';
    if (Math.abs(currentRotation - expectedRotation) > 90) return 'warning';
    return 'none';
  }

  next(noteContext: readonly MapNote[], bombContext: readonly MapBomb[]): void {
    if (this.check(noteContext, bombContext) !== 'error') {
      if (this.state === 'forehand') this.state = 'backhand';
      else if (this.state === 'backhand') this.state = 'forehand';
      else {
        for (const note of noteContext) {
          if (INITIAL_PARITY[note.c as 0 | 1]?.forehand.includes(note.d)) {
            this.state = 'backhand';
            break;
          }
          if (INITIAL_PARITY[note.c as 0 | 1]?.backhand.includes(note.d)) {
            this.state = 'forehand';
            break;
          }
          if (note.d === 8) {
            this.state = note.y === 0 ? 'backhand' : 'forehand';
            break;
          }
        }
      }
    }

    // MapCheck's parity component expects the first swing to establish a state. Keep
    // malformed/uninformative input safe here instead of throwing through the editor.
    if (this.state === 'neutral') return;

    const startTime = noteContext[0]?.b ?? 0;
    for (const bomb of bombContext) {
      if (bomb.b - 0.001 > startTime || !isCenterBomb(bomb, this.color)) continue;
      if (bomb.y === 0) {
        this.state = 'forehand';
        this.rotation = 0;
      } else if (bomb.y === 2) {
        this.state = 'backhand';
        this.rotation = 0;
      }
    }

    const direction = expectedDirection(noteContext);
    if (direction !== 8) this.rotation = PARITY_ROTATION[this.color][this.state][direction] ?? this.rotation;
  }

  private predictStartState(notes: readonly MapNote[], bombs: readonly MapBomb[]): ParityState {
    const timeline = [
      ...notes.map((item) => ({ kind: 'note' as const, item })),
      ...bombs.map((item) => ({ kind: 'bomb' as const, item })),
    ].sort((a, b) => a.item.b - b.item.b);

    let state: ParityState = 'neutral';
    for (let i = 0; i < timeline.length; i++) {
      const current = timeline[i]!;
      if (current.kind === 'bomb') {
        // Keep bsmap 2.3.5's start-state handling for bombs, including its legacy
        // ternary behavior; subsequent per-swing bomb resets use the center lanes.
        if (current.item.y === 0) state = 'backhand';
        else if (current.item.y === 2) state = 'forehand';
        continue;
      }

      const note = current.item;
      if (note.c !== this.color) continue;
      if (state !== 'neutral') break;
      for (let j = i; j < timeline.length && timeline[j]!.item.b <= note.b + 0.001; j++) {
        const sameBeat = timeline[j]!;
        if (sameBeat.kind !== 'note') continue;
        const init = INITIAL_PARITY[sameBeat.item.c as 0 | 1];
        if (init?.forehand.includes(sameBeat.item.d)) return 'backhand';
        if (init?.backhand.includes(sameBeat.item.d)) return 'forehand';
        if (sameBeat.item.d === 8) return sameBeat.item.y === 0 ? 'backhand' : 'forehand';
      }
      break;
    }
    return state;
  }

  private predictStartRotation(notes: readonly MapNote[]): number {
    const own = notes.filter((note) => note.c === this.color).sort((a, b) => a.b - b.b);
    for (let i = 0; i < own.length; i++) {
      let note = own[i]!;
      const startBeat = note.b;
      for (let j = i; j < own.length; j++) {
        if (own[j]!.b > startBeat + 0.001) break;
        note = own[j]!;
        if (note.d !== 8) return INITIAL_ROTATION[this.color][note.d] ?? 0;
        if (note.y === 0) {
          if (note.x === 0) return INITIAL_ROTATION[this.color][6]!;
          if (note.x === 3) return INITIAL_ROTATION[this.color][7]!;
        }
        if (note.y === 1) {
          if (note.x === 0) return INITIAL_ROTATION[this.color][2]!;
          if (note.x === 3) return INITIAL_ROTATION[this.color][3]!;
        }
        // Match the source's legacy duplicate bottom-row branch.
        if (note.y === 0) {
          if (note.x === 0) return INITIAL_ROTATION[this.color][4]!;
          if (note.x === 3) return INITIAL_ROTATION[this.color][5]!;
        }
      }
      break;
    }
    return 0;
  }
}

/** Returns the swing-head warnings/errors produced by MapCheck's default parity settings. */
export function mapCheckParity(
  notes: readonly MapNote[],
  bombs: readonly MapBomb[],
  seconds: (beat: number) => number,
): MapCheckParityIssue[] {
  const states: [HandParity, HandParity] = [new HandParity(notes, bombs, 0), new HandParity(notes, bombs, 1)];
  const lastNotes: [MapNote | undefined, MapNote | undefined] = [undefined, undefined];
  const swingContexts: [MapNote[], MapNote[]] = [[], []];
  const bombContexts: [MapBomb[], MapBomb[]] = [[], []];
  const lastBombContexts: [MapBomb[], MapBomb[]] = [[], []];
  const output: MapCheckParityIssue[] = [];
  const timeline = [
    ...notes.map((item) => ({ kind: 'note' as const, item })),
    ...bombs.map((item) => ({ kind: 'bomb' as const, item })),
  ].sort((a, b) => a.item.b - b.item.b);

  const checkSwing = (color: 0 | 1, noteContext: MapNote[], bombContext: MapBomb[]) => {
    const status = states[color].check(noteContext, bombContext);
    if (status !== 'none' && noteContext[0] !== undefined) {
      output.push({ note: noteContext[0], status });
    }
    states[color].next(noteContext, bombContext);
  };

  for (const event of timeline) {
    if (event.kind === 'bomb') {
      bombContexts[0].push(event.item);
      bombContexts[1].push(event.item);
      continue;
    }

    const note = event.item;
    const color = note.c as 0 | 1;
    const previous = lastNotes[color];
    if (previous !== undefined && mapCheckNextSwing(note, previous, swingContexts[color], seconds)) {
      checkSwing(color, swingContexts[color], lastBombContexts[color]);
      lastBombContexts[color] = bombContexts[color];
      bombContexts[color] = [];
      swingContexts[color] = [];
    }
    lastNotes[color] = note;
    swingContexts[color].push(note);
  }

  // MapCheck checks the final swing but does not advance its parity afterward.
  for (const color of [0, 1] as const) {
    if (lastNotes[color] === undefined || swingContexts[color].length === 0) continue;
    const status = states[color].check(swingContexts[color], bombContexts[color]);
    if (status !== 'none') output.push({ note: swingContexts[color][0]!, status });
  }
  return output;
}
