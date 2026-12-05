// SPDX-License-Identifier: GPL-2.0-only
import { wallKindOf, type MapNote, type MapObjects, type MapWall } from './notes';

/**
 * What's wrong with a difficulty's notes, bombs, walls, arcs, chains and lights — aligned with
 * KivalEvan/BeatSaber-MapCheck, BSMG's mapping guide & glossary (bsmg.wiki/mapping), BeatLeader's
 * ranking criteria and ScoreSaber's mapping criteria and technical limitations.
 * Each rule can be switched off in Settings → Map check.
 */

export type IssueLevel = 'error' | 'warn' | 'info';

export interface MapIssue {
  rule: string;
  level: IssueLevel;
  /** Where (map beat) — the timeline and the list go there. */
  beat: number;
  /** The objects at fault (selected when the issue is clicked). */
  ids: string[];
  text: string;
  /** Stays the same from session to session while the issue does (for ignoring it). */
  key: string;
}

export interface CheckRule {
  id: string;
  name: string;
  /** Whose rule it is. */
  source: string;
  group: 'notes' | 'bombs' | 'walls' | 'arcs' | 'timing' | 'lights' | 'situational';
  about: string;
}

export const CHECK_RULES: CheckRule[] = [
  { id: 'stacked', name: 'Merged objects', source: 'BSMG · BL · SS', group: 'notes', about: 'Two notes, or a note and a bomb, in one cell at the same time' },
  { id: 'handclap', name: 'Handclap', source: 'BSMG · BL', group: 'notes', about: 'A red and a blue note at the same time swing the hands into each other (controller clash)' },
  { id: 'parallel', name: 'Parallel notes', source: 'BL · SS', group: 'notes', about: 'Notes of one colour in one swing sit side by side across the swing, not along it' },
  { id: 'sameSwingAngle', name: 'Cut direction within a swing', source: 'BL · SS', group: 'notes', about: 'Arrows of one colour at the same time differ by more than 45°' },
  { id: 'preSwing', name: 'Pre-swing path', source: 'BL · SS', group: 'notes', about: 'A note sits in the other colour saber\'s pre-swing' },
  { id: 'postSwing', name: 'Hitbox abuse', source: 'BSMG · SS', group: 'notes', about: 'Right after a hit, a note of the other colour sits in its follow-through' },
  { id: 'hitboxInline', name: 'Inline hitbox clash', source: 'BSMG · BL · SS', group: 'notes', about: 'Two consecutive notes in the exact same cell within 150 ms (MapCheck)' },
  { id: 'hitboxStaircase', name: 'Staircase hitbox clash', source: 'BSMG · BL', group: 'notes', about: 'A note appears within 150 ms diagonally beside the exit of a previous swing (reverse staircase)' },
  { id: 'doubleDirectional', name: 'Double directional (DD)', source: 'BSMG · BL · SS', group: 'notes', about: 'Two swings of one colour in the same parity without a bomb reset or pause: closer than 1.5 beats — error, farther (under 2 s) — warning' },
  { id: 'shradoAngle', name: 'Shrado angle', source: 'BSMG · BL · SS', group: 'notes', about: 'Fast cross-lane transition (< 350 ms) with a sharp 135°+ wrist snap (MapCheck)' },
  { id: 'inlineSharpAngle', name: 'Sharp inline angle', source: 'BSMG · BL · SS', group: 'notes', about: 'Fast consecutive notes on the same column (< 250 ms) turning sharply (90°–135°)' },
  { id: 'varyingSwingSpeed', name: 'Varying swing speed', source: 'BSMG · BL', group: 'notes', about: 'Sudden tempo/interval jump (≥ 1.65×) inside a fast single-hand stream without a pause (MapCheck)' },
  { id: 'slowSlider', name: 'Slow slider', source: 'BSMG · BL', group: 'notes', about: 'Same-colour, same-direction notes along a cut at an awkward 85–145 ms gap (too slow for a slider, too fast to reset)' },
  { id: 'visionBlock', name: 'Vision block (VB)', source: 'BSMG · BL · SS', group: 'notes', about: 'A note or bomb in the middle of the middle row hides its half of the grid (75 ms – half jump, capped at 750 ms)' },
  { id: 'angleOffset', name: 'Angle offset', source: 'SS', group: 'notes', about: 'Arrow notes need an angle offset of 0, dot notes a multiple of 45°' },
  { id: 'sliderSpacing', name: 'Uneven slider', source: 'BL', group: 'notes', about: 'A slider of 3+ notes has unequal spacing' },
  { id: 'fastStream', name: 'EBPM over 350', source: 'SS', group: 'notes', about: 'One hand faster than 350 EBPM for more than 8 beats (or faster than 425)' },
  { id: 'hammerHit', name: 'Hammer hit', source: 'BSMG · BL · SS', group: 'bombs', about: 'An arrow note points at a bomb in its follow-through or pre-swing (error ≤ 60 ms, warning ≤ 250 ms)' },
  { id: 'bombSpacing', name: 'Bombs too close', source: 'BL · SS', group: 'bombs', about: 'Bombs in one cell closer than 20 ms (SS) or 30 ms (BL)' },
  { id: 'inWall', name: 'Note in a wall', source: 'BL · SS', group: 'walls', about: 'A note or bomb inside a wall' },
  { id: 'wallShape', name: 'Bad wall', source: 'BL · SS', group: 'walls', about: 'Zero/negative width, height or duration, shorter than 15 ms (BL: 13.8 ms), neither full nor crouch, or out of vertical bounds' },
  { id: 'dangerDash', name: 'Danger dash', source: 'BSMG · SS', group: 'walls', about: 'Full walls cover both middle lanes — the player is pushed to the edge (3-wide wall)' },
  { id: 'centerWallRecovery', name: 'Wall recovery time', source: 'BSMG · BL · SS', group: 'walls', about: 'Less than 250 ms (SS) or 235 ms (BL) recovery between opposing dodge walls or after a center wall before a center note' },
  { id: 'rapidDodge', name: 'Rapid dodge walls', source: 'BSMG · BL', group: 'walls', about: 'Dodge walls move the head more than 3 times a second' },
  { id: 'arcs', name: 'Arcs', source: 'BSMG · BL · SS', group: 'arcs', about: 'An arc not attached to a note, reversed, overlapping, or with multiplier outside 0.1–1.5 (SS)' },
  { id: 'improperChain', name: 'Improper chain', source: 'BSMG · BL · SS', group: 'arcs', about: 'Info notice for a chain with unusual tail beat, link count < 2, or squish outside (0, 1]' },
  { id: 'chains', name: 'Chains', source: 'SS', group: 'arcs', about: 'ScoreSaber doesn\'t rank maps with chains' },
  { id: 'hotStart', name: 'Hot start', source: 'BSMG · BL · SS', group: 'timing', about: 'First objects before 1.5 s (SS), 1.33 s (BL) or 2 s (BSMG)' },
  { id: 'coldEnd', name: 'Cold end', source: 'BL · SS', group: 'timing', about: 'Less than 2 s of song after the last object' },
  { id: 'longOutro', name: 'Long outro', source: 'SS', group: 'timing', about: 'More than 15 s without notes and lights after the last object' },
  { id: 'mapLength', name: 'Map length', source: 'BL · SS', group: 'timing', about: 'Under 45 s from the first note to the last (BL); a song under 20 s or over 10 minutes (SS)' },
  { id: 'offbeatPrecision', name: 'Offbeat precision', source: 'BSMG', group: 'timing', about: 'Object timing not aligned to standard musical beat fractions (1/1–1/64, triplets, quintuplets)' },
  { id: 'beatSync', name: 'Off measured beat grid', source: 'BSMG · BL · SS', group: 'timing', about: 'Notes drift off the audio beat grid measured by Lumatic (often caused by mid-song BPM changes or wrong song offset)' },
  { id: 'unlitBomb', name: 'Unlit bomb', source: 'BL · SS', group: 'lights', about: 'A bomb appears while all basic lighting has been completely dark for over 1.5 s' },
  { id: 'insufficientLight', name: 'Insufficient lighting', source: 'BL · SS', group: 'lights', about: 'Too few light events or a long dark stretch (> 12 s) during active gameplay' },
  { id: 'cross', name: 'Cross', source: 'BSMG', group: 'notes', about: 'Crossed hands swing directly into each other on the same row or converging diagonally' },
  { id: 'disembodied', name: 'Disembodied notes', source: 'BSMG', group: 'walls', about: 'A note hidden behind a wall: a wall in its cell ends right before it' },
  { id: 'bombWall', name: 'Bomb wall', source: 'BSMG', group: 'bombs', about: 'Bombs at one time cover almost the whole grid (9+ cells of 12)' },
  { id: 'bombSpam', name: 'Bomb spam', source: 'BSMG', group: 'bombs', about: 'Too many bombs: more than 24 in 4 beats' },
  { id: 'widePrecision', name: 'Wide precision', source: 'BSMG', group: 'bombs', about: 'A double on the edges with bombs in the middle: the arms come in and hit the bombs' },
  { id: 'incorrectSide', name: 'Incorrect side hits', source: 'BSMG', group: 'situational', about: 'A sideways double crossover: slicing left, red goes on top; slicing right, blue' },
  { id: 'rapidCrossover', name: 'Rapid crossovers', source: 'BSMG', group: 'situational', about: 'A hand goes into the other side\'s far lane and returns to its own side in under 1 s' },
  { id: 'wideInward', name: 'Wide inward doubles', source: 'BSMG', group: 'situational', about: 'A double on the outer edges (lanes 0 & 3) pointing in, or both down on the top corners' },
  { id: 'towers', name: 'Excessive towers', source: 'BSMG', group: 'situational', about: 'Towers of 3+ notes of one colour over and over (3 in 4 beats)' },
  { id: 'detachedWalls', name: 'Detached walls', source: 'BSMG', group: 'situational', about: 'Adjacent identical walls at one time — better as one wide wall' },
  { id: 'extendedCrouch', name: 'Extended crouch', source: 'BSMG', group: 'situational', about: 'Crouching for more than 3 seconds' },
  { id: 'cornerCrouch', name: 'Corner crouch', source: 'BSMG', group: 'situational', about: 'A crouch wall with a dodge wall: crouch and move into a corner' },
  { id: 'skyStream', name: 'Sky streams', source: 'BSMG', group: 'situational', about: '8+ notes of one hand in a row on the top row' },
  { id: 'visualClutter', name: 'Visual clutter', source: 'BSMG', group: 'situational', about: 'An arrow and a dot of one colour in one swing (info when aligned, warning when off-axis)' },
  { id: 'armTangle', name: 'Arm tangle', source: 'BSMG', group: 'situational', about: 'Crossed hands swing opposite ways vertically' },
  { id: 'facePuncher', name: 'Face puncher', source: 'BSMG', group: 'situational', about: 'A crossover into the other side\'s top corner swinging up and out' },
  { id: 'excessiveDouble', name: 'Excessive doubles', source: 'BSMG · BL', group: 'situational', about: 'Over 45% of swings in the map are simultaneous red+blue doubles (MapCheck / BeatLeader)' },
  { id: 'jump', name: 'NJS, JD and NPS', source: 'BSMG', group: 'timing', about: 'Note jump speed, jump distance, reaction time and notes per second against BSMG\'s tables' },
];

/** The rules a standard has. */
export function rulesOf(standards: Iterable<CheckSource>) {
  const wanted = new Set(standards);
  return CHECK_RULES.filter((rule) => rule.source.split(' · ').some((source) => wanted.has(source as CheckSource))).map((rule) => rule.id);
}

/** The sites whose criteria can be checked against. */
export type CheckSource = 'BSMG' | 'BL' | 'SS';
export const CHECK_SOURCES: CheckSource[] = ['BSMG', 'BL', 'SS'];

export interface CheckLightEvent {
  beat: number;
  type: number;
  value: number;
  floatValue?: number;
}

export interface DetectedBeatGrid {
  bpm: number;
  firstBeat: number;
  confidence: number;
  steadyRanges?: [number, number][];
}

export interface CheckInput {
  objects: MapObjects;
  /** Map beat → seconds of the song. */
  seconds: (beat: number) => number;
  /** The song's length (seconds, with the silence put in front). */
  songSeconds: number;
  difficulty?: string;
  /** Rules switched off. */
  disabled?: Iterable<string>;
  /** Whose thresholds (default: all — the strictest of each). */
  standards?: Iterable<CheckSource>;
  /** The difficulty's half jump (beats): BSMG's vision blocks last that long. */
  halfJump?: number;
  /** Baked lighting events (optional — enables unlitBomb, insufficientLight, and lighting-aware longOutro). */
  events?: readonly CheckLightEvent[];
  /** Editor-measured audio beat grid (optional — enables beatSync drift detection independent of map BPM changes). */
  detectedGrid?: DetectedBeatGrid | null;
  /** Base song BPM from Info.dat (optional — used to calibrate constant-BPM maps against minor detector bias). */
  songBpm?: number;
  /** Beats where mid-song BPM change events occur (optional — improves beatSync diagnosis). */
  bpmChangeBeats?: readonly number[];
}

/** Cut directions (0 up … 7 down-right; 8 a dot) as steps on the grid (x right, y up). */
const DIR: [number, number][] = [
  [0, 1],
  [0, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1],
];

/** A note's cut (a unit step, turned by its angle offset), or null for a dot. */
function cutOf(note: { d: number; a?: number }): [number, number] | null {
  const step = DIR[note.d];
  if (step === undefined) return null;
  const angle = Math.atan2(step[1], step[0]) + ((note.a ?? 0) * Math.PI) / 180;
  return [Math.cos(angle), Math.sin(angle)];
}

const angleBetween = (a: [number, number], b: [number, number]) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * 180) / Math.PI;

/** Same moment: the same beat to within a thousandth. */
const SAME = 1e-3;
/** At most this many issues of one rule (the rest are summed up). */
const CAP = 150;

const fmt = (seconds: number) => `${seconds.toFixed(2)} s`;
const ms = (seconds: number) => `${String(Math.round(seconds * 1000))} ms`;

/** Whether a beat falls cleanly on a standard musical precision grid (1/1..1/32, triplets, quintuplets). */
const PRECISION_DIVS = [32, 24, 16, 12, 10, 8, 6, 5, 4, 3, 2];
function isPrecisionBeat(beat: number): boolean {
  const frac = Math.abs(beat - Math.round(beat));
  if (frac < 0.0015) return true;
  for (const div of PRECISION_DIVS) {
    const scaled = beat * div;
    if (Math.abs(scaled - Math.round(scaled)) / div < 0.0015) return true;
  }
  return false;
}

/** Basic lighting event types (Back Lasers, Ring Lights, Left/Right Lasers, Center Lights). */
const BASIC_LIGHT_TYPES = new Set([0, 1, 2, 3, 4]);

export function checkMap(input: CheckInput): MapIssue[] {
  const off = new Set(input.disabled ?? []);
  const picked = new Set<CheckSource>(input.standards ?? CHECK_SOURCES);
  const bl = picked.has('BL');
  const ss = picked.has('SS');
  const bsmgOn = picked.has('BSMG');
  const issues: MapIssue[] = [];
  const counts = new Map<string, number>();
  const add = (rule: string, level: IssueLevel, beat: number, ids: string[], text: string) => {
    if (off.has(rule)) return;
    const count = (counts.get(rule) ?? 0) + 1;
    counts.set(rule, count);
    if (count <= CAP) issues.push({ rule, level, beat, ids, text, key: '' });
  };
  const on = (rule: string) => !off.has(rule);
  const { objects } = input;
  const sec = input.seconds;
  const notes = [...objects.notes].sort((a, b) => a.b - b.b);
  const bombs = [...objects.bombs].sort((a, b) => a.b - b.b);
  const walls = [...objects.walls].sort((a, b) => a.b - b.b);
  const chains = [...objects.chains].sort((a, b) => a.b - b.b);

  // ----- objects in one another --------------------------------------------------------------
  if (on('stacked')) {
    const cells = new Map<string, { id: string; b: number; bomb: boolean }[]>();
    const put = (item: { id: string; b: number; x: number; y: number }, bomb: boolean) => {
      const cell = `${String(item.x)},${String(item.y)}`;
      let list = cells.get(cell);
      if (list === undefined) cells.set(cell, (list = []));
      list.push({ id: item.id, b: item.b, bomb });
    };
    for (const note of notes) put(note, false);
    for (const bomb of bombs) put(bomb, true);
    for (const list of cells.values()) {
      list.sort((a, b) => a.b - b.b);
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1]!;
        const b = list[i]!;
        if (a.bomb && b.bomb) continue;
        if (Math.abs(sec(b.b) - sec(a.b)) < 0.01) add('stacked', 'error', b.b, [a.id, b.id], a.bomb || b.bomb ? 'A note and a bomb in one cell at the same time' : 'Two notes in one cell at the same time');
      }
    }
  }

  // ----- notes at one moment -----------------------------------------------------------------
  const moments: MapNote[][] = [];
  for (const note of notes) {
    const last = moments[moments.length - 1];
    if (last !== undefined && Math.abs(last[0]!.b - note.b) < SAME) last.push(note);
    else moments.push([note]);
  }
  for (const moment of moments) {
    const beat = moment[0]!.b;
    for (let i = 0; i < moment.length; i++) {
      for (let j = i + 1; j < moment.length; j++) {
        const a = moment[i]!;
        const b = moment[j]!;
        const ca = cutOf(a);
        const cb = cutOf(b);
        if (a.c !== b.c) {
          const [red, blue] = a.c === 0 ? [a, b] : [b, a];
          const cr = cutOf(red);
          const cBlue = cutOf(blue);
          if (cr !== null && cBlue !== null) {
            const dx = blue.x - red.x;
            const dy = blue.y - red.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 0 && dist <= 2 + 1e-6) {
              const ab: [number, number] = [dx / dist, dy / dist];
              const ba: [number, number] = [-ab[0], -ab[1]];
              const angR = angleBetween(cr, ab);
              const angB = angleBetween(cBlue, ba);
              const isHandclap =
                (dist <= 1 + 1e-6 && angR <= 45.01 && angB <= 45.01) ||
                (dist <= 1.5 + 1e-6 && angR <= 30.01 && angB <= 30.01) ||
                (dist <= 2 + 1e-6 && angR <= 15.01 && angB <= 15.01) ||
                (dist <= 1 + 1e-6 && angR >= 134.99 && angB >= 134.99) ||
                (dist <= 1.5 + 1e-6 && angR >= 159.99 && angB >= 159.99);
              if (isHandclap) add('handclap', 'error', beat, [red.id, blue.id], 'Handclap: red and blue swing into each other');
            }
          }
          // Hitbox / pre-swing path: other colour sits 1–2 cells directly behind this note's cut ray
          for (const [note, other] of [
            [a, b],
            [b, a],
          ] as const) {
            const cut = cutOf(note);
            if (cut === null) continue;
            const dx = other.x - note.x;
            const dy = other.y - note.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 0 && dist <= 2.2) {
              const dot = (dx * -cut[0] + dy * -cut[1]) / dist;
              const onRay =
                (Math.round(note.x - cut[0]) === other.x && Math.round(note.y - cut[1]) === other.y) ||
                (Math.round(note.x - cut[0] * 2) === other.x && Math.round(note.y - cut[1] * 2) === other.y);
              if (dot > 0.94 && onRay) add('preSwing', 'error', beat, [note.id, other.id], `Pre-swing path: ${other.c === 0 ? 'the red' : 'the blue'} note is in the back-swing of a ${note.c === 0 ? 'red' : 'blue'} note`);
            }
          }
        } else if (ca !== null && cb !== null) {
          if (angleBetween(ca, cb) > 45.5) add('sameSwingAngle', 'error', beat, [a.id, b.id], `Cut direction diverges by ${String(Math.round(angleBetween(ca, cb)))}° within one swing`);
          else {
            // side by side across the average cut vector, not along it (avoids false positives on 45° curved stacks)
            const line: [number, number] = [b.x - a.x, b.y - a.y];
            const length = Math.hypot(line[0], line[1]);
            if (length > 0) {
              const avgX = ca[0] + cb[0];
              const avgY = ca[1] + cb[1];
              const avgLen = Math.hypot(avgX, avgY) || 1;
              const along = Math.abs((line[0] * (avgX / avgLen) + line[1] * (avgY / avgLen)) / length);
              if (along < Math.cos((50 * Math.PI) / 180)) add('parallel', 'error', beat, [a.id, b.id], 'Parallel notes: notes of one colour in one swing sit across the swing');
            }
          }
        }
      }
    }
  }

  // ----- inline hitbox clash & staircase hitbox clash (MapCheck) -----------------------------
  if (on('hitboxInline') || on('hitboxStaircase')) {
    for (let i = 0; i < notes.length; i++) {
      const a = notes[i]!;
      const ta = sec(a.b);
      const ca = cutOf(a);
      for (let j = i + 1; j < notes.length; j++) {
        const b = notes[j]!;
        const dt = sec(b.b) - ta;
        if (dt >= 0.15) break;
        if (dt < 0.01) continue;
        // Same exact cell within < 150ms (excluding true stacked already caught at <10ms)
        if (on('hitboxInline') && a.x === b.x && a.y === b.y) {
          add('hitboxInline', 'error', b.b, [a.id, b.id], `Inline hitbox clash: consecutive notes in the same cell ${ms(dt)} apart`);
          continue;
        }
        // Reverse staircase / diagonal hitbox clash: b sits diagonally adjacent to a's cut exit
        if (on('hitboxStaircase') && ca !== null && a.c !== b.c) {
          const ex = Math.round(a.x + ca[0]);
          const ey = Math.round(a.y + ca[1]);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          // Diagonal neighbor beside the cut exit (not directly on exit, which is postSwing)
          if (Math.abs(dx) === 1 && Math.abs(dy) === 1 && (b.x === ex || b.y === ey) && !(b.x === ex && b.y === ey)) {
            const cb = cutOf(b);
            if (cb !== null && angleBetween(ca, cb) > 90) {
              add('hitboxStaircase', 'warn', b.b, [a.id, b.id], `Staircase hitbox clash: diagonal note ${ms(dt)} after opposing swing`);
            }
          }
        }
      }
    }
  }

  // ----- a hand's swings one after another ---------------------------------------------------
  /** Each hand's swings: notes (and chain heads for parity) of its colour at one moment. */
  type ParitySwing = { notes: MapNote[]; b: number; isChain?: boolean };
  for (const colour of [0, 1]) {
    const swings: MapNote[][] = [];
    for (const moment of moments) {
      const own = moment.filter((note) => note.c === colour);
      if (own.length > 0) swings.push(own);
    }
    // Include chain heads in parity timeline so chains between opposite notes don't trigger false DDs
    const paritySwings: ParitySwing[] = [
      ...swings.map((list) => ({ notes: list, b: list[0]!.b })),
      ...chains
        .filter((ch) => ch.c === colour)
        .map((ch) => ({ notes: [{ id: ch.id, b: ch.b, x: ch.x, y: ch.y, c: ch.c, d: ch.d, a: 0 }], b: ch.b, isChain: true })),
    ].sort((a, b) => a.b - b.b);

    // sliders: three or more swings in quick succession going the same way — evenly spaced
    if (on('sliderSpacing')) {
      let run: MapNote[] = [];
      const flush = () => {
        if (run.length >= 3) {
          const gaps = run.slice(1).map((note, index) => note.b - run[index]!.b);
          if (Math.max(...gaps) - Math.min(...gaps) > 0.004) add('sliderSpacing', 'warn', run[0]!.b, run.map((note) => note.id), `Uneven slider: ${String(run.length)} notes with uneven gaps`);
        }
        run = [];
      };
      for (const swing of swings) {
        const note = swing[0]!;
        const last = run[run.length - 1];
        if (swing.length === 1 && last !== undefined && note.b - last.b <= 0.25 && sec(note.b) - sec(last.b) < 0.09) {
          const a = cutOf(last);
          const b = cutOf(note);
          if (a === null || b === null || angleBetween(a, b) <= 45.5) {
            run.push(note);
            continue;
          }
        }
        flush();
        if (swing.length === 1) run = [note];
      }
      flush();
    }

    // double directionals (parity state machine: forehand +1 / backhand -1, horizontal adaptable,
    // dot flips parity, chains included, bomb reset, natural reset after >= 2.0s downtime, slider exemption)
    if (on('doubleDirectional')) {
      let parity: -1 | 0 | 1 = 0;
      for (let i = 0; i < paritySwings.length; i++) {
        const after = paritySwings[i]!;
        const curNote = after.notes[0]!;
        const b = cutOf(curNote);
        const curPol: -1 | 0 | 1 = b === null ? 0 : b[1] < -0.3 ? 1 : b[1] > 0.3 ? -1 : 0;
        if (i === 0) {
          parity = curPol;
          continue;
        }
        const before = paritySwings[i - 1]!;
        const prevNote = before.notes[before.notes.length - 1]!;
        const a = cutOf(prevNote);
        const gap = after.b - before.b;
        const dt = sec(after.b) - sec(before.b);

        // Natural hand reset after >= 2.0 s pause (avoids false positives across song breaks)
        if (dt >= 2.0) {
          parity = curPol;
          continue;
        }

        // Slider exemption: <= 110 ms along the cut direction (or < 90 ms same-ish direction)
        const dx = curNote.x - prevNote.x;
        const dy = curNote.y - prevNote.y;
        const alongCut = a !== null && (dx !== 0 || dy !== 0) && dx * a[0] + dy * a[1] > 0;
        if (dt < 0.09 || (dt <= 0.11 && alongCut && a !== null && b !== null && angleBetween(a, b) <= 45.5)) {
          if (curPol !== 0) parity = curPol;
          continue;
        }

        // Bomb reset between swings
        const xs = [...before.notes, ...after.notes].map((note) => note.x);
        const reset = bombs.some(
          (bomb) =>
            bomb.b > before.b + SAME &&
            bomb.b < after.b - SAME &&
            sec(bomb.b) - sec(before.b) >= 0.04 &&
            bomb.x >= Math.min(...xs) - 1 &&
            bomb.x <= Math.max(...xs) + 1,
        );
        if (reset) {
          parity = curPol;
          continue;
        }

        // Dot note: flips parity cleanly
        if (b === null) {
          if (parity !== 0) parity = (-parity) as -1 | 1;
          continue;
        }

        const prevPol: -1 | 0 | 1 = a === null ? 0 : a[1] < -0.3 ? 1 : a[1] > 0.3 ? -1 : 0;
        const sameHorizontal = curPol === 0 && a !== null && angleBetween(a, b) <= 45.5;
        // If the previous swing was horizontal (← / →), it's adaptable: a 90°+ turn to diagonal/vertical is NOT a DD
        const prevHorizontalValidTurn = prevPol === 0 && a !== null && angleBetween(a, b) >= 89;
        const sameVerticalParity = !prevHorizontalValidTurn && curPol !== 0 && parity !== 0 && curPol === parity;
        if (sameVerticalParity || sameHorizontal) {
          add(
            'doubleDirectional',
            gap < 1.5 ? 'error' : 'warn',
            after.b,
            [prevNote.id, curNote.id],
            `Double directional: ${colour === 0 ? 'the red' : 'the blue'} note goes the same way twice ${String(Math.round(gap * 100) / 100)} beats apart without a bomb reset`,
          );
          parity = curPol !== 0 ? curPol : parity;
        } else {
          // Valid alternating swing (horizontal flips parity if known)
          if (curPol !== 0) parity = curPol;
          else if (parity !== 0) parity = (-parity) as -1 | 1;
        }
      }
    }

    // slow sliders, shrado angles, sharp inline angles, varying swing speed (MapCheck)
    for (let i = 1; i < swings.length; i++) {
      const prev = swings[i - 1]![swings[i - 1]!.length - 1]!;
      const cur = swings[i]![0]!;
      const dt = sec(cur.b) - sec(prev.b);
      const a = cutOf(prev);
      const b = cutOf(cur);
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;

      if (on('slowSlider') && a !== null && b !== null && dt >= 0.085 && dt <= 0.145 && angleBetween(a, b) <= 45.5) {
        const dist = Math.hypot(dx, dy);
        if (dist > 0 && (dx * a[0] + dy * a[1]) / dist > 0.65) {
          add('slowSlider', 'warn', cur.b, [prev.id, cur.id], `Slow slider: ${colour === 0 ? 'red' : 'blue'} notes ${ms(dt)} apart along the same cut (awkward between slider and reset)`);
        }
      }

      if (a !== null && b !== null && dt >= 0.09) {
        const ang = angleBetween(a, b);
        // Shrado angle: fast cross-lane jump (|dx| >= 2, < 350ms) with sharp 135°+ turn (excluding clean 180° straight back)
        if (on('shradoAngle') && dt < 0.35 && Math.abs(dx) >= 2 && ang >= 134 && ang <= 140) {
          // 135° cross-lane wrist-snap (classic Shrado: e.g., down-right on right -> up-left across lanes, or down -> up-outward)
          const inwardFirst = (colour === 0 && a[0] > 0.3) || (colour === 1 && a[0] < -0.3) || Math.abs(a[0]) < 0.2;
          const sharpOut = (dx > 0 && b[0] > 0.3) || (dx < 0 && b[0] < -0.3);
          if (inwardFirst && sharpOut) {
            add('shradoAngle', 'warn', cur.b, [prev.id, cur.id], `Shrado angle: fast cross-lane ${String(Math.round(ang))}° wrist snap in ${ms(dt)}`);
          }
        }
        // Sharp inline angle: same column (dx === 0, |dy| <= 1) turning 90°–135° within < 250 ms
        if (on('inlineSharpAngle') && dt < 0.25 && dx === 0 && Math.abs(dy) <= 1 && ang >= 89 && ang <= 136) {
          add('inlineSharpAngle', 'warn', cur.b, [prev.id, cur.id], `Sharp inline angle: ${String(Math.round(ang))}° turn on the same column in ${ms(dt)}`);
        }
      }

      // Varying swing speed inside a fast single-hand stream
      if (on('varyingSwingSpeed') && i >= 2) {
        const prevPrev = swings[i - 2]![swings[i - 2]!.length - 1]!;
        const dtPrev = sec(prev.b) - sec(prevPrev.b);
        const a0 = cutOf(prevPrev);
        const isSliderPrev = dtPrev < 0.09 || (a0 !== null && a !== null && angleBetween(a0, a) <= 45.5);
        const isSliderCur = dt < 0.09 || (a !== null && b !== null && angleBetween(a, b) <= 45.5);
        if (!isSliderPrev && !isSliderCur && dtPrev >= 0.09 && dtPrev < 0.3 && dt >= 0.09 && dt < 0.3) {
          const ratio = Math.max(dt / dtPrev, dtPrev / dt);
          if (ratio >= 1.65) {
            add('varyingSwingSpeed', 'warn', cur.b, [prevPrev.id, prev.id, cur.id], `Varying swing speed: ${colour === 0 ? 'red' : 'blue'} stream jumps from ${ms(dtPrev)} to ${ms(dt)} (${ratio.toFixed(2)}×)`);
          }
        }
      }
    }

    // too fast for one hand (SS: 350 BPM sustained; bursts to 8 beats, never over 425)
    if (on('fastStream')) {
      let start = -1;
      let peak = 0;
      const close = (end: number) => {
        if (start < 0) return;
        const swingsIn = end - start;
        if (swingsIn / 2 > 8 || peak > 425) add('fastStream', 'error', swings[start]![0]!.b, swings.slice(start, end + 1).map((swing) => swing[0]!.id).slice(0, 64), `${colour === 0 ? 'The red' : 'The blue'} hand: ${String(Math.round(peak))} EBPM sustained over ${String(Math.round(swingsIn / 2))} beats`);
        start = -1;
        peak = 0;
      };
      for (let i = 1; i < swings.length; i++) {
        const gap = sec(swings[i]![0]!.b) - sec(swings[i - 1]![0]!.b);
        const a = cutOf(swings[i - 1]![0]!);
        const b = cutOf(swings[i]![0]!);
        const slider = a === null || b === null || angleBetween(a, b) <= 45.5;
        const ebpm = gap > 0.005 && !slider ? 30 / gap : 0;
        if (ebpm > 350) {
          if (start < 0) start = i - 1;
          peak = Math.max(peak, ebpm);
        } else close(i - 1);
      }
      close(swings.length - 1);
    }
  }

  // ----- the other colour right on a swing's way out -----------------------------------------
  if (on('postSwing')) {
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i]!;
      const cut = cutOf(note);
      if (cut === null) continue;
      const t = sec(note.b);
      const tx = Math.round(note.x + cut[0]);
      const ty = Math.round(note.y + cut[1]);
      for (let j = i + 1; j < notes.length; j++) {
        const other = notes[j]!;
        const dt = sec(other.b) - t;
        if (dt > 0.15) break;
        if (dt < 0.005 || other.c === note.c) continue;
        if (other.x === tx && other.y === ty) add('postSwing', 'warn', other.b, [note.id, other.id], `Hitbox abuse: a note coming through ${ms(dt)} after the follow-through of a differently-coloured note`);
      }
    }
  }

  // ----- vision blocks: a face note or center bomb, then notes behind it ---------------------
  if (on('visionBlock')) {
    const blockers: { id: string; b: number; x: number; c?: number; bomb: boolean }[] = [
      ...notes.filter((n) => n.y === 1 && (n.x === 1 || n.x === 2)).map((n) => ({ id: n.id, b: n.b, x: n.x, c: n.c, bomb: false })),
      ...bombs.filter((b) => b.y === 1 && (b.x === 1 || b.x === 2)).map((b) => ({ id: b.id, b: b.b, x: b.x, bomb: true })),
    ].sort((a, b) => a.b - b.b);
    const seenVbBeats = new Set<string>();
    let noteStart = 0;
    for (const face of blockers) {
      const t = sec(face.b);
      // BeatLeader/MapCheck VB window: at least 500 ms (up to 750 ms for larger half-jumps); exempt < 75 ms
      const window = Math.min(0.75, Math.max(0.5, sec(face.b + (input.halfJump ?? 1)) - t));
      while (noteStart < notes.length && notes[noteStart]!.b <= face.b + SAME) noteStart++;
      for (let j = noteStart; j < notes.length; j++) {
        const hidden = notes[j]!;
        const dt = sec(hidden.b) - t;
        if (dt > window) break;
        if (dt < 0.075) continue;
        if (hidden.x < 2 !== face.x < 2) continue;
        if (!face.bomb && hidden.c === face.c && dt < 0.11) continue;
        const bk = hidden.b.toFixed(3);
        if (!seenVbBeats.has(bk)) {
          seenVbBeats.add(bk);
          add('visionBlock', 'warn', hidden.b, [face.id, hidden.id], `Vision block: a middle ${face.bomb ? 'bomb' : 'note'} hides its half of the grid — a note ${ms(dt)} later`);
        }
        break;
      }
    }
  }

  // ----- arrows' angle -----------------------------------------------------------------------
  if (on('angleOffset')) {
    for (const note of notes) {
      if (note.a === 0) continue;
      if (note.d !== 8) add('angleOffset', 'warn', note.b, [note.id], `Angle offset ${String(note.a)}° on an arrow note — ScoreSaber wants 0`);
      else if (note.a % 45 !== 0) add('angleOffset', 'warn', note.b, [note.id], `Angle offset ${String(note.a)}° on a dot note — ScoreSaber wants a multiple of 45°`);
    }
  }

  // ----- bombs ---------------------------------------------------------------------------------
  if (on('hammerHit')) {
    let from = 0;
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i]!;
      const cut = cutOf(note);
      if (cut === null) continue;
      const t = sec(note.b);
      while (from < bombs.length && sec(bombs[from]!.b) < t - 0.25) from++;
      for (let k = from; k < bombs.length; k++) {
        const bomb = bombs[k]!;
        const dt = sec(bomb.b) - t;
        if (dt > 0.25) break;
        const absDt = Math.abs(dt);
        if (bomb.x === Math.round(note.x + cut[0]) && bomb.y === Math.round(note.y + cut[1]) && dt >= -0.005) {
          add('hammerHit', absDt <= 0.06 ? 'error' : 'warn', note.b, [note.id, bomb.id], absDt <= 0.06 ? 'Hammer hit: an arrow note points straight at a bomb' : `Hammer hit: a bomb sits in the follow-through ${ms(dt)} after the note`);
        } else if (bomb.x === Math.round(note.x - cut[0]) && bomb.y === Math.round(note.y - cut[1]) && dt <= 0.005) {
          add('hammerHit', absDt <= 0.06 ? 'error' : 'warn', note.b, [note.id, bomb.id], absDt <= 0.06 ? 'A bomb in a note\'s pre-swing' : `A bomb sits in the pre-swing ${ms(absDt)} before the note`);
        }
      }
    }
  }
  if (on('bombSpacing')) {
    const last = new Map<string, { b: number; id: string }>();
    for (const bomb of bombs) {
      const cell = `${String(bomb.x)},${String(bomb.y)}`;
      const before = last.get(cell);
      if (before !== undefined) {
        const dt = sec(bomb.b) - sec(before.b);
        if (dt < 0.02 && ss) add('bombSpacing', 'error', bomb.b, [before.id, bomb.id], `Bombs in one cell ${ms(dt)} apart (ScoreSaber: 20 ms or more)`);
        else if (dt < 0.03 && bl) add('bombSpacing', 'error', bomb.b, [before.id, bomb.id], `Bombs in one cell ${ms(dt)} apart (BeatLeader: 30 ms or more)`);
      }
      last.set(cell, { b: bomb.b, id: bomb.id });
    }
  }

  // ----- walls ---------------------------------------------------------------------------------
  const wallEnd = (wall: MapWall) => wall.b + Math.max(0, wall.d);
  const covers = (wall: MapWall, x: number, y: number) => x >= wall.x && x < wall.x + wall.w && y >= wall.y && y < wall.y + wall.h;
  if (on('inWall')) {
    for (const wall of walls) {
      if (wall.w <= 0 || wall.d <= 0) continue;
      const end = wallEnd(wall);
      for (const [list, what] of [
        [notes, 'Note'],
        [bombs, 'Bomb'],
      ] as const) {
        for (const item of list) {
          if (item.b >= end) break;
          if (item.b <= wall.b + SAME || item.b >= end - SAME) continue;
          if (covers(wall, item.x, item.y)) add('inWall', 'error', item.b, [item.id, wall.id], `${what} is inside a wall`);
        }
      }
    }
  }
  if (on('wallShape')) {
    for (const wall of walls) {
      const length = sec(wall.b + wall.d) - sec(wall.b);
      if (wall.w <= 0 || wall.h <= 0 || wall.d <= 0) add('wallShape', 'error', wall.b, [wall.id], 'Fake wall: width, height or duration is 0 or less');
      else if (length < (ss ? 0.015 : 0.0138) && (ss || (wall.x < 3 && wall.x + wall.w > 1))) add('wallShape', 'error', wall.b, [wall.id], ss ? `The wall is shorter than 15 ms (${ms(length)})` : `The wall is shorter than 13.8 ms (${ms(length)}) in the middle lanes`);
      // Decorative/framing walls extending past outer x < 0 or x + w > 4 are legal in Beat Saber; only vertical bounds & middle-lane height are restricted
      const inCenter = wall.x < 3 && wall.x + wall.w > 1;
      const inGrid = wall.x < 4 && wall.x + wall.w > 0;
      if (inGrid && wall.w > 0 && (wall.y < 0 || wall.y + wall.h > 5)) add('wallShape', 'error', wall.b, [wall.id], 'A wall goes out of vertical grid bounds (y: 0–5)');
      else if (inCenter && wall.w > 0 && wallKindOf(wall) === 'deep') add('wallShape', 'warn', wall.b, [wall.id], 'A wall neither full nor crouch — ranking needs one of the two');
    }
  }
  /** Full walls (they make the player step aside). */
  const tall = walls.filter((wall) => wall.w > 0 && wall.d > 0 && wall.y === 0);
  if (on('dangerDash')) {
    for (const wall of tall) {
      const active = tall.filter((other) => other.b <= wall.b + SAME && wallEnd(other) > wall.b + SAME);
      const one = active.some((other) => covers(other, 1, 0));
      const two = active.some((other) => covers(other, 2, 0));
      if (one && two && sec(Math.min(...active.map(wallEnd))) - sec(wall.b) >= 0.015) add('dangerDash', 'error', wall.b, active.map((other) => other.id), 'Danger dash: full walls cover both middle lanes');
    }
  }
  if (on('centerWallRecovery')) {
    const minRecovery = ss ? 0.25 : 0.235;
    const dodgeWalls = tall
      .map((wall) => ({ wall, left: covers(wall, 1, 0), right: covers(wall, 2, 0) }))
      .filter((item) => item.left !== item.right);
    for (let i = 1; i < dodgeWalls.length; i++) {
      const prev = dodgeWalls[i - 1]!;
      const cur = dodgeWalls[i]!;
      if (prev.left === cur.left) continue;
      const dt = sec(cur.wall.b) - sec(wallEnd(prev.wall));
      if (dt >= 0 && dt < minRecovery) {
        add('centerWallRecovery', 'warn', cur.wall.b, [prev.wall.id, cur.wall.id], `Wall recovery: only ${ms(dt)} between opposing dodge walls (${ss ? 'SS: ≥ 250 ms' : 'BL: ≥ 235 ms'})`);
      }
    }
  }
  if (on('rapidDodge')) {
    // which way each face wall sends the head
    const moves: { t: number; beat: number; side: number; id: string }[] = [];
    for (const wall of tall) {
      const left = covers(wall, 1, 0);
      const right = covers(wall, 2, 0);
      if (left === right) continue;
      moves.push({ t: sec(wall.b), beat: wall.b, side: left ? 1 : -1, id: wall.id });
    }
    let side = 0;
    const changes: typeof moves = [];
    for (const move of moves) {
      if (move.side !== side) changes.push(move);
      side = move.side;
    }
    for (let i = 3; i < changes.length; i++) {
      if (changes[i]!.t - changes[i - 3]!.t < 1) add('rapidDodge', 'warn', changes[i]!.beat, changes.slice(i - 3, i + 1).map((move) => move.id), 'Rapid dodge walls: the head moves more than 3 times a second');
    }
  }

  // ----- arcs and chains -----------------------------------------------------------------------
  if (on('arcs')) {
    const at = (c: number, b: number, x: number, y: number) => notes.some((note) => note.c === c && Math.abs(note.b - b) < SAME && note.x === x && note.y === y);
    const arcsSorted = [...objects.arcs].sort((a, b) => a.b - b.b);
    for (let i = 0; i < arcsSorted.length; i++) {
      const arc = arcsSorted[i]!;
      if (arc.tb <= arc.b) add('arcs', 'error', arc.b, [arc.id], 'Reversed arc: tail beat is before or equal to head beat');
      if (!at(arc.c, arc.b, arc.x, arc.y) && !at(arc.c, arc.tb, arc.tx, arc.ty)) add('arcs', 'error', arc.b, [arc.id], 'The arc isn\'t attached to any note');
      if (ss && (arc.mu < 0.1 || arc.mu > 1.5 || ((arc.tmu < 0.1 || arc.tmu > 1.5) && arc.tc !== 8))) add('arcs', 'warn', arc.b, [arc.id], 'Arc multiplier outside 0.1–1.5 (SS)');
      for (let j = i + 1; j < arcsSorted.length; j++) {
        const other = arcsSorted[j]!;
        if (other.b >= arc.tb - SAME) break;
        if (other.c === arc.c && other.b > arc.b + SAME) {
          add('arcs', 'warn', other.b, [arc.id, other.id], 'Overlapping arcs of the same colour');
          break;
        }
      }
    }
  }
  if (on('improperChain')) {
    for (const chain of chains) {
      if (chain.tb <= chain.b) add('improperChain', 'info', chain.b, [chain.id], 'Improper chain: tail beat is before or equal to head beat');
      if (chain.sc < 2) add('improperChain', 'info', chain.b, [chain.id], `Improper chain: link count (${String(chain.sc)}) is below 2`);
      if (chain.s <= 0 || chain.s > 1) add('improperChain', 'info', chain.b, [chain.id], `Improper chain: squish factor (${String(chain.s)}) outside (0, 1]`);
    }
  }
  if (on('chains') && ss && chains.length > 0) add('chains', 'info', chains[0]!.b, chains.map((chain) => chain.id), `Chains: ${String(chains.length)} — ScoreSaber does not rank maps with chains (BeatLeader does)`);

  // ----- offbeat precision (MapCheck) ----------------------------------------------------------
  if (on('offbeatPrecision')) {
    for (const note of notes) {
      if (!isPrecisionBeat(note.b)) add('offbeatPrecision', 'info', note.b, [note.id], `Offbeat precision: note at beat ${note.b.toFixed(4)} is off standard musical snap`);
    }
    for (const bomb of bombs) {
      if (!isPrecisionBeat(bomb.b)) add('offbeatPrecision', 'info', bomb.b, [bomb.id], `Offbeat precision: bomb at beat ${bomb.b.toFixed(4)} is off standard musical snap`);
    }
  }

  // ----- measured audio beat-grid sync (detects BPM-change drift & wrong offset without false positives) ----
  if (on('beatSync') && input.detectedGrid != null && input.detectedGrid.confidence >= 0.45 && input.detectedGrid.bpm > 0 && moments.length >= 3) {
    const grid = input.detectedGrid;
    const ranges = grid.steadyRanges;
    const inSteady = (t: number) => ranges === undefined || ranges.some(([a, b]) => t >= a - 0.15 && t <= b + 0.15);
    if (ranges === undefined || ranges.length > 0) {
      // Normalize detected beat period into [0.35 s, 0.70 s] (~86–171 BPM) so 1/4 beat is always 87–175 ms
      let detPeriod = 60 / grid.bpm;
      while (detPeriod > 0.7) detPeriod /= 2;
      while (detPeriod < 0.35) detPeriod *= 2;
      const step4 = detPeriod / 4;
      const step3 = detPeriod / 3;
      const step6 = detPeriod / 6;
      const step8 = detPeriod / 8;
      const step16 = detPeriod / 16;

      const signedResidual = (t: number, phase: number, step: number) => {
        const rel = t - phase;
        return rel - Math.round(rel / step) * step;
      };
      const stats = (vals: number[]) => {
        const sorted = [...vals].sort((a, b) => a - b);
        const mid = sorted[Math.floor(sorted.length / 2)] ?? 0;
        const q1 = sorted[Math.floor(sorted.length * 0.25)] ?? mid;
        const q3 = sorted[Math.floor(sorted.length * 0.75)] ?? mid;
        return { median: mid, iqr: q3 - q1 };
      };

      const bpmChanges = [...(input.bpmChangeBeats ?? [])].filter((b) => b > SAME).sort((a, b) => a - b);
      const firstChange = bpmChanges[0];
      let phase = grid.firstBeat;

      // If the map has a clean initial section before the first BPM change matching the detected grid
      // within 25 ms, lock phase to that start so post-change drift is measured cleanly.
      if (firstChange !== undefined) {
        const pre = moments.filter((m) => m[0]!.b < firstChange - SAME && inSteady(sec(m[0]!.b)));
        if (pre.length >= 4) {
          const res = pre.map((m) => signedResidual(sec(m[0]!.b), phase, step4));
          const { median, iqr } = stats(res);
          if (Math.abs(median) <= 0.025 && iqr <= 0.015) phase += median;
        }
      }

      // Guard for clean constant-BPM maps with only a tiny detector onset offset (<= 35 ms, tight IQR):
      let skipConstantTinyBias = false;
      if (bpmChanges.length === 0 && input.songBpm !== undefined && input.songBpm > 0) {
        let ratio = input.songBpm / grid.bpm;
        while (ratio > 1.414) ratio /= 2;
        while (ratio < 0.707) ratio *= 2;
        if (Math.abs(ratio - 1) < 0.005) {
          const allSteady = moments.filter((m) => inSteady(sec(m[0]!.b)));
          if (allSteady.length >= 4) {
            const res = allSteady.map((m) => signedResidual(sec(m[0]!.b), phase, step4));
            const { median, iqr } = stats(res);
            if (Math.abs(median) <= 0.035 && iqr <= 0.015) skipConstantTinyBias = true;
          }
        }
      }

      if (!skipConstantTinyBias) {
        const times = moments.map((m) => sec(m[0]!.b));
        type OffCandidate = { idx: number; beat: number; t: number; err: number; ids: string[]; afterBpmChange: boolean };
        const offList: OffCandidate[] = [];
        for (let i = 0; i < moments.length; i++) {
          const m = moments[i]!;
          const t = times[i]!;
          if (!inSteady(t)) continue;
          const prevDt = i > 0 ? t - times[i - 1]! : Infinity;
          const nextDt = i + 1 < times.length ? times[i + 1]! - t : Infinity;
          const minNeighbor = Math.min(prevDt, nextDt);
          let err = Math.abs(signedResidual(t, phase, step4));
          // Allow triplet grids (1/3, 1/6) ONLY when adjacent spacing is genuinely a triplet (not 1/4)
          const isTripletDt = (dt: number) =>
            Number.isFinite(dt) &&
            dt <= detPeriod * 1.1 &&
            Math.abs(signedResidual(dt, 0, step4)) > 0.02 &&
            (Math.abs(signedResidual(dt, 0, step3)) < 0.015 || Math.abs(signedResidual(dt, 0, step6)) < 0.012);
          if (isTripletDt(prevDt) || isTripletDt(nextDt)) {
            err = Math.min(err, Math.abs(signedResidual(t, phase, step3)), Math.abs(signedResidual(t, phase, step6)));
          }
          // Allow 1/8 (and 1/16) grid ONLY when neighboring notes actually form a fast 1/8+ run/slider
          if (minNeighbor <= step6 + 0.025 && Math.abs(minNeighbor - step8) < 0.018) {
            err = Math.min(err, Math.abs(signedResidual(t, phase, step8)));
          }
          if (minNeighbor <= detPeriod / 10 + 0.02 && Math.abs(minNeighbor - step16) < 0.012) {
            err = Math.min(err, Math.abs(signedResidual(t, phase, step16)));
          }
          const afterBpmChange = firstChange !== undefined && m[0]!.b >= firstChange - SAME;
          const threshold = afterBpmChange ? 0.028 : 0.032;
          if (err > threshold) {
            offList.push({ idx: i, beat: m[0]!.b, t, err, ids: m.map((n) => n.id), afterBpmChange });
          }
        }
        // Cluster confirmation: ignore isolated syncopated grace notes — only flag sustained drift clusters
        const confirmed = new Set<number>();
        for (let i = 0; i < offList.length; i++) {
          const cur = offList[i]!;
          let neighbors = 1;
          for (let j = i - 1; j >= 0 && cur.t - offList[j]!.t <= 10; j--) neighbors++;
          for (let j = i + 1; j < offList.length && offList[j]!.t - cur.t <= 10; j++) neighbors++;
          const needed = cur.afterBpmChange ? 2 : 3;
          if (neighbors >= needed) confirmed.add(i);
        }
        for (let i = 0; i < offList.length; i++) {
          if (!confirmed.has(i)) continue;
          const cur = offList[i]!;
          const level: IssueLevel = cur.err >= 0.04 ? 'error' : 'warn';
          const bpmText = String(Math.round(grid.bpm * 100) / 100);
          add(
            'beatSync',
            level,
            cur.beat,
            cur.ids,
            cur.afterBpmChange
              ? `Off measured beat grid (~${ms(cur.err)} from ${bpmText} BPM) — a mid-song BPM change likely shifted the grid; use Grid snap instead of changing BPM`
              : `Off measured beat grid (~${ms(cur.err)} from ${bpmText} BPM) — check the song's BPM and start offset in Map Properties`,
          );
        }
      }
    }
  }

  // ----- BSMG's forbidden and situational patterns ---------------------------------------------
  const hand = (c: number) => (c === 0 ? 'red' : 'blue');
  for (const moment of moments) {
    const beat = moment[0]!.b;
    const red = moment.filter((note) => note.c === 0);
    const blue = moment.filter((note) => note.c === 1);
    for (const r of red) {
      for (const blNote of blue) {
        const cr = cutOf(r);
        const cb = cutOf(blNote);
        if (cr === null || cb === null) continue;
        // crossed: red right of blue
        if (r.x > blNote.x) {
          const sameRow = r.y === blNote.y;
          const convergingVertically = Math.abs(r.y - blNote.y) === 1 && (cr[1] * (blNote.y - r.y) > 0.2 || cb[1] * (r.y - blNote.y) > 0.2);
          if (cr[0] < -0.3 && cb[0] > 0.3 && (sameRow || convergingVertically)) add('cross', 'error', beat, [r.id, blNote.id], 'Cross: crossed hands swing into each other');
          else if ((cr[1] > 0.3 && cb[1] < -0.3) || (cr[1] < -0.3 && cb[1] > 0.3)) add('armTangle', 'warn', beat, [r.id, blNote.id], 'Arm tangle: crossed hands swing opposite ways vertically');
          // both crossed over and slicing sideways: red on top slicing left, blue on top slicing right
          if (r.x >= 2 && blNote.x <= 1 && Math.abs(cr[1]) < 0.75 && Math.abs(cb[1]) < 0.75 && cr[0] * cb[0] > 0 && r.y !== blNote.y) {
            const left = cr[0] < 0;
            if ((left && r.y < blNote.y) || (!left && blNote.y < r.y)) add('incorrectSide', 'warn', beat, [r.id, blNote.id], `Incorrect side hits: slicing ${left ? 'left, red should be on top' : 'right, blue should be on top'}`);
          }
        }
        // wide inward doubles: ONLY on the outer edges (lanes 0 & 3) — center top-row downs (1,2)+(2,2) are legal!
        if (r.x === 0 && blNote.x === 3 && ((cr[0] > 0.3 && cb[0] < -0.3) || (r.y === 2 && blNote.y === 2 && cr[1] < -0.3 && cb[1] < -0.3))) {
          add('wideInward', 'warn', beat, [r.id, blNote.id], 'Wide inward double: awkward for shorter players');
        }
        // wide precision: the double on the edges, bombs in the middle at the same time
        if (Math.min(r.x, blNote.x) === 0 && Math.max(r.x, blNote.x) === 3) {
          const middle = bombs.filter((bomb) => Math.abs(bomb.b - beat) < 0.26 && (bomb.x === 1 || bomb.x === 2));
          if (middle.length > 0) add('widePrecision', 'warn', beat, [r.id, blNote.id, ...middle.map((bomb) => bomb.id)], 'Wide precision: hits on the edges, bombs in the middle');
        }
      }
    }
    for (const own of [red, blue]) {
      if (own.length < 2) continue;
      const arrows = own.filter((note) => note.d !== 8);
      const dots = own.filter((note) => note.d === 8);
      if (arrows.length > 0 && dots.length > 0) {
        // Aligned arrow+dot stacks are legal style notes (info); off-axis arrow+dot is a real warning
        const arrow = arrows[0]!;
        const cut = cutOf(arrow);
        const offAxis =
          cut !== null &&
          dots.some((dot) => {
            const dx = dot.x - arrow.x;
            const dy = dot.y - arrow.y;
            const len = Math.hypot(dx, dy) || 1;
            const cross = Math.abs(dx * cut[1] - dy * cut[0]) / len;
            return cross > 0.5;
          });
        add('visualClutter', offAxis ? 'warn' : 'info', beat, own.map((note) => note.id), 'Visual clutter: an arrow and a dot of one colour in one swing');
      }
    }
    // face punchers: a crossover into the top corner, swinging up and out
    for (const note of moment) {
      if (note.y === 2 && ((note.c === 0 && note.x === 3 && note.d === 5) || (note.c === 1 && note.x === 0 && note.d === 4))) add('facePuncher', 'warn', beat, [note.id], `Face puncher: ${hand(note.c)} note punching up in the other hand's top corner`);
    }
  }
  if (on('excessiveDouble') && moments.length >= 20) {
    const doubles = moments.filter((m) => m.some((n) => n.c === 0) && m.some((n) => n.c === 1)).length;
    const pct = (doubles / moments.length) * 100;
    if (pct > 45) {
      add('excessiveDouble', 'warn', moments[0]![0]!.b, [], `Excessive doubles (${pct.toFixed(1)}%): too many simultaneous doubles in the map`);
    }
  }
  if (on('towers')) {
    const towers = moments.flatMap((moment) => [0, 1].map((c) => moment.filter((note) => note.c === c)).filter((own) => own.length >= 3));
    for (let i = 2; i < towers.length; i++) {
      if (towers[i]![0]!.b - towers[i - 2]![0]!.b <= 4) add('towers', 'warn', towers[i]![0]!.b, towers[i]!.map((note) => note.id), 'Excessive towers: the third tower in 4 beats');
    }
  }
  if (on('skyStream')) {
    for (const c of [0, 1]) {
      let run: MapNote[] = [];
      const flush = () => {
        if (run.length >= 8) add('skyStream', 'warn', run[0]!.b, run.map((note) => note.id).slice(0, 32), `Sky stream: ${String(run.length)} notes in a row in the top lane (${hand(c)})`);
        run = [];
      };
      for (const note of notes) {
        if (note.c !== c) continue;
        if (note.y === 2) run.push(note);
        else flush();
      }
      flush();
    }
  }
  if (on('rapidCrossover')) {
    for (const c of [0, 1]) {
      let since: { t: number; id: string } | null = null;
      for (const note of notes) {
        if (note.c !== c) continue;
        const farOther = c === 0 ? note.x === 3 : note.x === 0;
        const ownSide = c === 0 ? note.x <= 1 : note.x >= 2;
        const t = sec(note.b);
        if (farOther) {
          if (since === null) since = { t, id: note.id };
        } else if (ownSide && since !== null) {
          if (t - since.t < 1) add('rapidCrossover', 'warn', note.b, [since.id, note.id], `Rapid crossover: ${hand(c)} reaching to the far lane of the other side and back within ${ms(t - since.t)}`);
          since = null;
        }
      }
    }
  }
  if (on('bombWall') || on('bombSpam')) {
    const byMoment = new Map<string, typeof bombs>();
    for (const bomb of bombs) {
      const k = bomb.b.toFixed(3);
      byMoment.set(k, [...(byMoment.get(k) ?? []), bomb]);
    }
    for (const group of byMoment.values()) {
      const cells = new Set(group.map((bomb) => `${String(bomb.x)},${String(bomb.y)}`));
      if (cells.size >= 9) add('bombWall', 'error', group[0]!.b, group.map((bomb) => bomb.id), `Bomb wall: bombs covering ${String(cells.size)} of the 12 cells`);
    }
    let from = 0;
    let last = -Infinity;
    for (let i = 0; i < bombs.length; i++) {
      while (bombs[i]!.b - bombs[from]!.b > 4) from++;
      if (i - from + 1 > 24 && bombs[i]!.b - last > 4) {
        last = bombs[i]!.b;
        add('bombSpam', 'warn', bombs[from]!.b, [], `Bomb spam: ${String(i - from + 1)} bombs within 4 beats`);
      }
    }
  }
  if (on('disembodied')) {
    for (const wall of walls) {
      if (wall.w <= 0 || wall.d <= 0) continue;
      const end = wallEnd(wall);
      for (const note of notes) {
        if (note.b <= end + SAME) continue;
        if (note.b > end + Math.min(1, input.halfJump ?? 1)) break;
        if (covers(wall, note.x, note.y)) add('disembodied', 'warn', note.b, [note.id, wall.id], 'Disembodied note: a note hidden behind a wall');
      }
    }
  }
  if (on('detachedWalls') || on('cornerCrouch') || on('extendedCrouch')) {
    for (let i = 0; i < walls.length; i++) {
      const a = walls[i]!;
      if (a.w <= 0 || a.d <= 0) continue;
      for (let j = i + 1; j < walls.length && walls[j]!.b < wallEnd(a); j++) {
        const b = walls[j]!;
        if (b.w <= 0 || b.d <= 0) continue;
        if (Math.abs(a.b - b.b) < SAME && Math.abs(a.d - b.d) < SAME && a.y === b.y && a.h === b.h && (a.x + a.w === b.x || b.x + b.w === a.x)) add('detachedWalls', 'warn', a.b, [a.id, b.id], 'Detached walls: adjacent walls would be better as one');
        const kinds = [wallKindOf(a), wallKindOf(b)];
        if (kinds.includes('crouch') && kinds.includes('full') && Math.abs(a.b - b.b) < 1) add('cornerCrouch', 'warn', Math.max(a.b, b.b), [a.id, b.id], 'Corner crouch: a crouch with a dodge wall');
      }
    }
    // crouching for long: crouch walls joined end to end
    const crouch = walls.filter((wall) => wall.w > 0 && wall.d > 0 && wallKindOf(wall) === 'crouch' && wall.x <= 1 && wall.x + wall.w >= 3);
    let start: MapWall | null = null;
    let until = -Infinity;
    const close = () => {
      if (start !== null && sec(until) - sec(start.b) > 3) add('extendedCrouch', 'warn', start.b, [start.id], `Extended crouch: crouch ${fmt(sec(until) - sec(start.b))}`);
    };
    for (const wall of crouch) {
      if (start !== null && wall.b <= until + 0.25) until = Math.max(until, wallEnd(wall));
      else {
        close();
        start = wall;
        until = wallEnd(wall);
      }
    }
    close();
  }

  // ----- lighting checks (MapCheck / BL / SS) ------------------------------------------------
  const lightEvents = input.events === undefined ? null : [...input.events].filter((ev) => BASIC_LIGHT_TYPES.has(ev.type)).sort((a, b) => a.beat - b.beat);
  const isLitEvent = (ev: CheckLightEvent) => ev.value !== 0 && (ev.floatValue ?? 1) > 0.02;
  if (lightEvents !== null && (bl || ss)) {
    if (on('insufficientLight') && notes.length > 0 && input.songSeconds >= 20) {
      const minEvents = Math.max(4, Math.floor(input.songSeconds / 4));
      if (lightEvents.length < minEvents) {
        add('insufficientLight', 'warn', notes[0]!.b, [], `Insufficient lighting: only ${String(lightEvents.length)} light events across ${fmt(input.songSeconds)}`);
      }
    }
    if (on('unlitBomb') && bombs.length > 0 && lightEvents.length > 0) {
      const litState = new Map<number, boolean>();
      let evIdx = 0;
      let darkSince = 0;
      for (const bomb of bombs) {
        const tBomb = sec(bomb.b);
        while (evIdx < lightEvents.length && lightEvents[evIdx]!.beat <= bomb.b + SAME) {
          const ev = lightEvents[evIdx]!;
          const wasAnyLit = [...litState.values()].some(Boolean);
          litState.set(ev.type, isLitEvent(ev));
          const nowAnyLit = [...litState.values()].some(Boolean);
          if (wasAnyLit && !nowAnyLit) darkSince = sec(ev.beat);
          else if (nowAnyLit) darkSince = Infinity;
          evIdx++;
        }
        const anyLit = [...litState.values()].some(Boolean);
        if (!anyLit && tBomb - darkSince > 1.5) {
          add('unlitBomb', 'warn', bomb.b, [bomb.id], `Unlit bomb: all basic lights have been dark for ${fmt(tBomb - darkSince)}`);
        }
      }
    }
  }

  // ----- the start and the end ---------------------------------------------------------------
  /** What the player meets: notes, bombs, arcs, chains, walls in the middle lanes. */
  const starts: { b: number; end: number; id: string }[] = [
    ...notes.map((note) => ({ b: note.b, end: note.b, id: note.id })),
    ...bombs.map((bomb) => ({ b: bomb.b, end: bomb.b, id: bomb.id })),
    ...objects.arcs.map((arc) => ({ b: arc.b, end: arc.tb, id: arc.id })),
    ...chains.map((chain) => ({ b: chain.b, end: chain.tb, id: chain.id })),
    ...walls.filter((wall) => wall.w > 0 && wall.x < 3 && wall.x + wall.w > 1).map((wall) => ({ b: wall.b, end: wallEnd(wall), id: wall.id })),
  ];
  if (starts.length > 0) {
    const first = starts.reduce((a, b) => (b.b < a.b ? b : a));
    const last = starts.reduce((a, b) => (b.end > a.end ? b : a));
    const begin = sec(first.b);
    const hard = ss ? 1.5 : bl ? 1.33 : 0;
    if (begin < hard) add('hotStart', 'error', first.b, [first.id], `Hot start: the first object at ${fmt(begin)} (${ss && bl ? 'SS: from 1.5 s, BL: from 1.33 s' : ss ? 'SS: from 1.5 s' : 'BL: from 1.33 s'})`);
    else if (begin < 2 && bsmgOn) add('hotStart', 'warn', first.b, [first.id], `Hot start: the first object at ${fmt(begin)} — BSMG recommends 2 s or more`);
    const lastSec = sec(last.end);
    const tail = input.songSeconds - lastSec;
    if ((bl || ss) && tail < 2) add('coldEnd', 'error', last.end, [last.id], `Cold end: ${fmt(Math.max(0, tail))} after the last object (2 s or more is needed)`);
    else if (ss && tail > 15) {
      const outroLit = lightEvents !== null && lightEvents.some((ev) => ev.beat > last.end && isLitEvent(ev) && input.songSeconds - sec(ev.beat) <= 15);
      if (!outroLit) add('longOutro', 'info', last.end, [last.id], `Long outro: ${fmt(tail)} more after the last object — ScoreSaber wants under 15 s without notes and lights`);
    }
  }
  if (on('mapLength')) {
    if (bl && notes.length > 1) {
      const span = sec(notes[notes.length - 1]!.b) - sec(notes[0]!.b);
      if (span < 45) add('mapLength', 'warn', notes[0]!.b, [], `From the first note to the last one ${fmt(span)} — BeatLeader ranks maps from 45 s`);
    }
    if (ss && input.songSeconds < 20) add('mapLength', 'error', 0, [], `The song is shorter than 20 s (${fmt(input.songSeconds)}) — ScoreSaber does not rank it`);
    if (ss && input.songSeconds > 600) add('mapLength', 'warn', 0, [], `The song is over 10 minutes — SS doesn't rank it`);
  }

  for (const [rule, count] of counts) {
    if (count > CAP) issues.push({ rule, level: 'info', beat: issues.find((issue) => issue.rule === rule)?.beat ?? 0, ids: [], text: `…and ${String(count - CAP)} more`, key: `more:${rule}` });
  }
  // (a key made of what the issue is about, not of the ids, which are new each time the map is read)
  const described = new Map<string, string>();
  for (const kind of ['notes', 'bombs', 'walls', 'arcs', 'chains'] as const) for (const item of objects[kind] as { id: string; b: number; x: number; y: number }[]) described.set(item.id, `${kind[0]!}${item.b.toFixed(3)}:${String(item.x)}:${String(item.y)}`);
  for (const issue of issues) if (issue.key === '') issue.key = `${issue.rule}@${issue.beat.toFixed(3)}#${issue.ids.map((id) => described.get(id) ?? '').sort().join(';')}`;
  return issues.sort((a, b) => a.beat - b.beat);
}
