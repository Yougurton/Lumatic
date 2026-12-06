// SPDX-License-Identifier: GPL-2.0-only
import { wallKindOf, type MapNote, type MapObjects, type MapWall } from './notes';
import {
  mapCheckChainLinks,
  mapCheckDistance,
  mapCheckDirectionDifference,
  mapCheckDirectionAngle,
  mapCheckInline,
  mapCheckIsEndNote,
  mapCheckPrecalculatedAngle,
  mapCheckNextSwing,
  mapCheckPosition,
  mapCheckPointsAt,
  mapCheckSwingable,
  mapCheckSwings,
} from './mapcheck-swing';
import { mapCheckParity } from './mapcheck-parity';
import type { CheckProfile } from './check-presets';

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
  { id: 'stacked', name: 'Merged objects', source: 'BSMG · BL · SS', group: 'notes', about: 'Notes overlap within 10 ms, or bombs overlap within one NJS hitbox' },
  { id: 'handclap', name: 'Handclap', source: 'BSMG · BL', group: 'notes', about: 'A red and a blue note within 10 ms may cause the hands to clash during a swing' },
  { id: 'parallel', name: 'Parallel notes', source: 'BL · SS', group: 'notes', about: 'Same-colour notes within 10 ms point in similar directions but cannot be part of one swing' },
  { id: 'sameSwingAngle', name: 'Cut direction within a swing', source: 'BL · SS', group: 'notes', about: 'Arrows of one colour at the same time differ by more than 45°' },
  { id: 'preSwing', name: 'Pre-swing path', source: 'BL · SS', group: 'notes', about: 'Opposite-colour objects overlap a note\'s pre-swing hitbox' },
  { id: 'postSwing', name: 'Hitbox abuse', source: 'BSMG · SS', group: 'notes', about: 'A note occupies the other colour\'s saber exit shortly after a swing' },
  { id: 'hitboxInline', name: 'Inline hitbox clash', source: 'BSMG · BL · SS', group: 'notes', about: 'Opposite-colour notes in one inline cell overlap under the difficulty NJS' },
  { id: 'hitboxStaircase', name: 'Staircase hitbox clash', source: 'BSMG · BL', group: 'notes', about: 'An opposite-colour note intersects a reverse-stair swing hitbox under the difficulty NJS' },
  { id: 'doubleDirectional', name: 'Double directional (DD)', source: 'BSMG · BL · SS', group: 'notes', about: 'Same-direction swings; MapCheck parity results are shown as their own Parity sub-groups within this rule' },
  { id: 'shradoAngle', name: 'Shrado angle', source: 'BSMG · BL · SS', group: 'notes', about: 'A red down-right or blue down-left swing followed by an up swing within 150 ms' },
  { id: 'inlineSharpAngle', name: 'Sharp inline angle', source: 'BSMG · BL · SS', group: 'notes', about: 'A note within 0.25 grid units of another note within 150 ms changes swing direction sharply' },
  { id: 'varyingSwingSpeed', name: 'Varying swing speed', source: 'BSMG · BL', group: 'notes', about: 'Different note-to-note speeds within one detected swing' },
  { id: 'slowSlider', name: 'Slow slider', source: 'BSMG · BL', group: 'notes', about: 'A swing requires more than 25 ms per grid cell' },
  { id: 'visionBlock', name: 'Vision block (VB)', source: 'BSMG · BL · SS', group: 'notes', about: 'A middle-row note or bomb blocks its side within a difficulty-specific and half-jump timing window' },
  { id: 'angleOffset', name: 'Angle offset', source: 'SS', group: 'notes', about: 'Arrow notes need an angle offset of 0, dot notes a multiple of 45°' },
  { id: 'sliderSpacing', name: 'Uneven slider', source: 'BL', group: 'notes', about: 'A slider of 3+ notes has unequal spacing' },
  { id: 'fastStream', name: 'Effective BPM', source: 'SS', group: 'notes', about: 'MapCheck profile uses its EBPM and EBPM-swing limits; Lumatic profile flags >350 sustained or >425 EBPM' },
  { id: 'hammerHit', name: 'Hammer hit', source: 'BSMG · BL · SS', group: 'bombs', about: 'An arrow note points at a bomb in its follow-through or pre-swing (error ≤ 60 ms, warning ≤ 250 ms)' },
  { id: 'bombSpacing', name: 'Bombs too close', source: 'BL · SS', group: 'bombs', about: 'Bombs in one cell closer than 20 ms (SS) or 30 ms (BL)' },
  { id: 'inWall', name: 'Note in a wall', source: 'BL · SS', group: 'walls', about: 'A note or bomb inside a wall' },
  { id: 'wallShape', name: 'Bad wall', source: 'BL · SS', group: 'walls', about: 'Zero/negative width, height or duration, shorter than 15 ms (BL: 13.8 ms), neither full nor crouch, or out of vertical bounds' },
  { id: 'dangerDash', name: 'Danger dash', source: 'BSMG · SS', group: 'walls', about: 'Full walls cover both middle lanes — the player is pushed to the edge (3-wide wall)' },
  { id: 'centerWallRecovery', name: 'Center obstacle and wall recovery', source: 'BSMG · BL · SS', group: 'walls', about: 'A wide center obstacle or less than 250 ms (SS) / 235 ms (BL) recovery between opposing walls' },
  { id: 'rapidDodge', name: 'Rapid dodge walls', source: 'BSMG · BL', group: 'walls', about: 'Dodge walls move the head more than 3 times a second' },
  { id: 'arcs', name: 'Arcs', source: 'BSMG · BL · SS', group: 'arcs', about: 'Improperly attached, disconnected, or intersecting arcs; reversed or overlapping arcs and SS multiplier limits' },
  { id: 'improperChain', name: 'Improper chain', source: 'BSMG · BL · SS', group: 'arcs', about: 'A chain head has no compatible note, or the tail beat, link count, or squish is invalid' },
  { id: 'chains', name: 'Chains', source: 'SS', group: 'arcs', about: 'ScoreSaber doesn\'t rank maps with chains' },
  { id: 'hotStart', name: 'Hot start', source: 'BSMG · BL · SS', group: 'timing', about: 'First objects before 1.5 s (SS), 1.33 s (BL) or 2 s (BSMG)' },
  { id: 'coldEnd', name: 'Cold end', source: 'BL · SS', group: 'timing', about: 'Less than 2 s of song after the last object' },
  { id: 'longOutro', name: 'Long outro', source: 'SS', group: 'timing', about: 'More than 15 s without notes and lights after the last object' },
  { id: 'mapLength', name: 'Map length', source: 'BL · SS', group: 'timing', about: 'Under 45 s from the first note to the last (BL); a song under 20 s or over 10 minutes (SS)' },
  { id: 'offbeatPrecision', name: 'Offbeat precision', source: 'BSMG', group: 'timing', about: 'Swing starts fall outside 1/8 and 1/6 beat precision; bombs retain Lumatic snap checks' },
  { id: 'beatSync', name: 'Off measured beat grid', source: 'BSMG · BL · SS', group: 'timing', about: 'Notes drift off the audio beat grid measured by Lumatic (often caused by mid-song BPM changes or wrong song offset)' },
  { id: 'unlitBomb', name: 'Unlit bomb', source: 'BL · SS', group: 'lights', about: 'No basic lighting near a bomb, or all basic lights have been dark for over 1.5 s' },
  { id: 'insufficientLight', name: 'Insufficient lighting', source: 'BL · SS', group: 'lights', about: 'Ten or fewer lit events, too few events for the song length, or a long dark stretch during gameplay' },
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
  { id: 'excessiveDouble', name: 'Excessive doubles', source: 'BSMG · BL', group: 'situational', about: 'Simultaneous red and blue swing starts exceed 60% of the larger hand\'s swing count' },
  { id: 'jump', name: 'NJS, JD and NPS', source: 'BSMG', group: 'timing', about: 'MapCheck profile checks NJS, jump distance and reaction time; Lumatic profile also compares BSMG ranges and NPS' },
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
  color?: [number, number, number, number];
  customData?: Record<string, unknown>;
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
  /** MapCheck Default's matching algorithms in both profiles; the Lumatic profile adds Lumatic's own extra checks and thresholds. */
  checkProfile?: CheckProfile;
  /** Whose thresholds (default: all — the strictest of each). */
  standards?: Iterable<CheckSource>;
  /** The difficulty's half jump (beats): BSMG's vision blocks last that long. */
  halfJump?: number;
  /** Baked lighting events (optional — enables unlitBomb, insufficientLight, and lighting-aware longOutro). */
  events?: readonly CheckLightEvent[];
  /** The difficulty's environment, used for MapCheck's environment-specific basic light types. */
  environment?: string;
  /** Editor-measured audio beat grid (optional — enables beatSync drift detection independent of map BPM changes). */
  detectedGrid?: DetectedBeatGrid | null;
  /** Base song BPM from Info.dat (optional — used to calibrate constant-BPM maps against minor detector bias). */
  songBpm?: number;
  /** Effective NJS for hitbox checks (Lumatic fallback: 16; MapCheck profile uses its difficulty fallback). */
  njs?: number;
  /** Raw Info.dat value: zero means MapCheck should report that fallback NJS is in use. */
  njsDeclared?: number;
  /** NJS offset from Info.dat. */
  njsOffset?: number;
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
const MAPCHECK_V2_ENVIRONMENTS = new Set([
  'DefaultEnvironment', 'OriginsEnvironment', 'TriangleEnvironment', 'NiceEnvironment',
  'BigMirrorEnvironment', 'DragonsEnvironment', 'KDAEnvironment', 'MonstercatEnvironment',
  'CrabRaveEnvironment', 'PanicEnvironment', 'RocketEnvironment', 'GreenDayEnvironment',
  'GreenDayGrenadeEnvironment', 'TimbalandEnvironment', 'FitBeatEnvironment',
  'LinkinParkEnvironment', 'BTSEnvironment', 'KaleidoscopeEnvironment', 'InterscopeEnvironment',
  'SkrillexEnvironment', 'BillieEnvironment', 'HalloweenEnvironment', 'GagaEnvironment',
  'Halloween2Environment',
]);
/** Non-light BasicTrackDefinitions entries adapted from bsmap 2.3.5, used by pinned MapCheck. */
const MAPCHECK_NONLIGHT_TYPES: Record<string, readonly number[]> = {
  DefaultEnvironment: [8, 9, 12, 13],
  OriginsEnvironment: [8, 12, 13],
  TriangleEnvironment: [8, 9, 12, 13],
  NiceEnvironment: [8, 9, 12, 13],
  BigMirrorEnvironment: [8, 9, 12, 13],
  DragonsEnvironment: [8, 9, 12, 13],
  KDAEnvironment: [12, 13],
  MonstercatEnvironment: [8, 9, 12, 13],
  CrabRaveEnvironment: [8, 9, 12, 13],
  PanicEnvironment: [8, 9, 12, 13],
  RocketEnvironment: [12, 13],
  GreenDayGrenadeEnvironment: [12, 13],
  GreenDayEnvironment: [8, 9, 12, 13],
  TimbalandEnvironment: [8, 9, 12, 13],
  FitBeatEnvironment: [8, 9, 12, 13],
  LinkinParkEnvironment: [8, 12, 13],
  BTSEnvironment: [8, 9, 12, 13, 40],
  InterscopeEnvironment: [8, 9, 12, 13, 16, 17],
  SkrillexEnvironment: [8, 9, 12, 13],
  BillieEnvironment: [8, 9, 12, 13],
  HalloweenEnvironment: [12, 13],
  GagaEnvironment: [12, 13, 16, 17, 18, 19],
  PyroEnvironment: [40],
  TheSecondEnvironment: [9],
  LizzoEnvironment: [16, 17],
  QueenEnvironment: [40],
  LinkinPark2Environment: [40, 41],
  TheRollingStonesEnvironment: [40],
  DaftPunkEnvironment: [40, 41, 42, 43],
  BritneyEnvironment: [12],
  MetallicaEnvironment: [13],
  Halloween2Environment: [12, 13],
  GlassDesertEnvironment: [8, 9, 12, 13],
};

function isMapCheckLightType(type: number, environment = 'DefaultEnvironment'): boolean {
  return !(MAPCHECK_NONLIGHT_TYPES[environment] ?? []).includes(type);
}

function isMapCheckLowBrightness(event: CheckLightEvent): boolean {
  if ((event.floatValue ?? 1) < 0.25) return true;
  const customColor = event.color ?? event.customData?._color ?? event.customData?.color;
  if (!Array.isArray(customColor)) return false;
  const rgb = customColor.slice(0, 3).filter((value): value is number => typeof value === 'number');
  const alpha = customColor[3];
  return (typeof alpha === 'number' && alpha < 0.25) || (rgb.length === 3 && Math.max(...rgb) < 0.25);
}

export function checkMap(input: CheckInput): MapIssue[] {
  const off = new Set(input.disabled ?? []);
  const mapCheckProfile = input.checkProfile === 'mapcheck';
  const picked = new Set<CheckSource>(input.standards ?? CHECK_SOURCES);
  const bl = picked.has('BL');
  const ss = picked.has('SS');
  const bsmgOn = picked.has('BSMG');
  const issues: MapIssue[] = [];
  const counts = new Map<string, number>();
  const countLimits = new Map<string, number>();
  const add = (rule: string, level: IssueLevel, beat: number, ids: string[], text: string, limit = CAP) => {
    if (off.has(rule)) return;
    countLimits.set(rule, Math.max(countLimits.get(rule) ?? CAP, limit));
    if (mapCheckProfile) {
      issues.push({ rule, level, beat, ids, text, key: '' });
      return;
    }
    const count = (counts.get(rule) ?? 0) + 1;
    counts.set(rule, count);
    if (count <= limit) issues.push({ rule, level, beat, ids, text, key: '' });
  };
  const on = (rule: string) => !off.has(rule);
  const { objects } = input;
  const sec = input.seconds;
  const mapCheckFallbackNjs: Record<string, number> = {
    Easy: 10,
    Normal: 10,
    Hard: 10,
    Expert: 12,
    ExpertPlus: 16,
  };
  const declaredNjs = input.njsDeclared ?? input.njs ?? 0;
  const mapCheckNjs = declaredNjs > 0 ? declaredNjs : mapCheckFallbackNjs[input.difficulty ?? ''] ?? 16;
  const njs = mapCheckProfile
    ? mapCheckNjs
    : input.njs !== undefined && input.njs > 0
      ? input.njs
      : 16;
  const songBpm = input.songBpm && input.songBpm > 0 ? input.songBpm : 120;
  let baseMapCheckHalfJump = 4;
  while (mapCheckNjs * (60 / songBpm) * baseMapCheckHalfJump > 17.999) baseMapCheckHalfJump /= 2;
  if (baseMapCheckHalfJump < 1) baseMapCheckHalfJump = 1;
  const mapCheckHalfJump = Math.max(baseMapCheckHalfJump + (input.njsOffset ?? 0), 0.25);
  const visionHalfJump = mapCheckProfile ? mapCheckHalfJump : input.halfJump ?? 1;
  const notes = [...objects.notes].sort((a, b) => a.b - b.b);
  const bombs = [...objects.bombs].sort((a, b) => a.b - b.b);
  const walls = [...objects.walls].sort((a, b) => a.b - b.b);
  const chains = [...objects.chains].sort((a, b) => a.b - b.b);
  const mapCheckSwingRules = [
    'varyingSwingSpeed',
    'slowSlider',
    'offbeatPrecision',
    'excessiveDouble',
  ];
  const alignedSwings =
    mapCheckSwingRules.some(on) || (mapCheckProfile && on('fastStream')) ? mapCheckSwings(notes, sec) : [];
  const doubleNoteIds = new Set<string>();
  if (on('postSwing')) {
    for (let i = 0; i < notes.length; i++) {
      for (let j = i + 1; j < notes.length && notes[j]!.b - notes[i]!.b < 0.01; j++) {
        if (notes[i]!.c !== notes[j]!.c) {
          doubleNoteIds.add(notes[i]!.id);
          doubleNoteIds.add(notes[j]!.id);
        }
      }
    }
  }
  const hasLocalBombReset = (before: Pick<MapNote, 'b' | 'x'>, after: Pick<MapNote, 'b' | 'x'>) => {
    let low = 0;
    let high = bombs.length;
    const firstPossibleBeat = before.b + SAME;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (bombs[mid]!.b <= firstPossibleBeat) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < bombs.length && bombs[i]!.b < after.b - SAME; i++) {
      const bomb = bombs[i]!;
      if (
        sec(bomb.b) - sec(before.b) >= 0.04 &&
        bomb.x >= Math.min(before.x, after.x) - 1 &&
        bomb.x <= Math.max(before.x, after.x) + 1
      ) {
        return true;
      }
    }
    return false;
  };
  const postSwingPairs = new Set<string>();
  const addPostSwing = (beat: number, ids: string[], text: string) => {
    const key = [...ids].sort().join('|');
    if (postSwingPairs.has(key)) return;
    postSwingPairs.add(key);
    add('postSwing', 'warn', beat, ids, text);
  };

  // ----- objects in one another --------------------------------------------------------------
  if (on('stacked')) {
    // MapCheck stacked notes: color notes within 10 ms in the same inline hitbox.
    let lastStackedNoteTime = 0;
    for (let i = 0; i < notes.length; i++) {
      const current = notes[i]!;
      const currentTime = sec(current.b);
      if (currentTime < lastStackedNoteTime + 0.01) continue;
      for (let j = i + 1; j < notes.length; j++) {
        const other = notes[j]!;
        const dt = sec(other.b) - currentTime;
        if (dt > 0.01) break;
        if (mapCheckInline(current, other)) {
          add('stacked', 'error', other.b, [current.id, other.id], 'Two notes overlap in one cell at the same time');
          lastStackedNoteTime = currentTime;
        }
      }
    }

    // MapCheck stacked bombs: same cell and either under 20 ms apart or visible in one NJS hitbox.
    for (let i = 0; i < bombs.length; i++) {
      const current = bombs[i]!;
      for (let j = i + 1; j < bombs.length; j++) {
        const other = bombs[j]!;
        const dt = sec(other.b) - sec(current.b);
        if (dt > 1) break;
        if (mapCheckInline(current, other) && (njs < dt * 2 || dt < 0.02)) {
          add('stacked', 'error', current.b, [current.id, other.id], 'Bombs overlap in one cell');
        }
      }
    }

    if (!mapCheckProfile) {
      // Lumatic's extra note/bomb same-cell collision is not part of MapCheck's stacked checks.
      const cells = new Map<string, { id: string; b: number; bomb: boolean }[]>();
      const put = (item: { id: string; b: number; x: number; y: number }, isBomb: boolean) => {
        const cell = `${String(item.x)},${String(item.y)}`;
        let list = cells.get(cell);
        if (list === undefined) cells.set(cell, (list = []));
        list.push({ id: item.id, b: item.b, bomb: isBomb });
      };
      for (const note of notes) put(note, false);
      for (const bomb of bombs) put(bomb, true);
      for (const list of cells.values()) {
        list.sort((a, b) => a.b - b.b);
        for (let i = 1; i < list.length; i++) {
          const a = list[i - 1]!;
          const b = list[i]!;
          if (a.bomb === b.bomb) continue;
          if (Math.abs(sec(b.b) - sec(a.b)) < 0.01) {
            add('stacked', 'error', b.b, [a.id, b.id], 'A note and a bomb in one cell at the same time');
          }
        }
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
  // MapCheck handclap and parallel-note checks use a 10 ms timing window.
  if (on('handclap') || on('parallel')) {
    let lastHandclapTime = 0;
    let lastParallelTime = 0;
    for (let i = 0; i < notes.length; i++) {
      const current = notes[i]!;
      const currentTime = sec(current.b);
      for (let j = i + 1; j < notes.length; j++) {
        const other = notes[j]!;
        const dt = sec(other.b) - currentTime;
        if (dt > 0.01) break;

        if (
          on('handclap') &&
          current.c !== other.c &&
          current.d !== 8 &&
          other.d !== 8 &&
          currentTime >= lastHandclapTime + 0.01
        ) {
          const distance = mapCheckDistance(current, other);
          const points = (tolerance: number) =>
            mapCheckPointsAt(current, other, tolerance) && mapCheckPointsAt(other, current, tolerance);
          const forwardClash =
            (distance <= 1 && points(45)) ||
            (distance <= 1.5 && points(30)) ||
            (distance <= 2 && points(15));
          const reverseClash =
            (distance <= 1 && !mapCheckPointsAt(current, other, 134.999) && !mapCheckPointsAt(other, current, 134.999)) ||
            (distance <= 1.5 && !mapCheckPointsAt(current, other, 159.999) && !mapCheckPointsAt(other, current, 159.999));
          if (forwardClash || reverseClash) {
            add('handclap', 'error', current.b, [current.id, other.id], 'Handclap: red and blue swing into each other');
            lastHandclapTime = currentTime;
          }
        }

        if (
          on('parallel') &&
          current.c === other.c &&
          current.d !== 8 &&
          other.d !== 8 &&
          mapCheckDirectionDifference(mapCheckPrecalculatedAngle(current), mapCheckPrecalculatedAngle(other)) <= 45 &&
          !mapCheckSwingable(current, other, 30) &&
          currentTime >= lastParallelTime + 0.01
        ) {
          add('parallel', 'error', current.b, [current.id, other.id], 'Parallel notes: notes of one colour in one swing sit across the swing');
          lastParallelTime = currentTime;
        }
      }
    }
  }
  for (const moment of moments) {
    const beat = moment[0]!.b;
    for (let i = 0; i < moment.length; i++) {
      for (let j = i + 1; j < moment.length; j++) {
        const a = moment[i]!;
        const b = moment[j]!;
        const ca = cutOf(a);
        const cb = cutOf(b);
        if (a.c === b.c && ca !== null && cb !== null) {
          if (angleBetween(ca, cb) > 45.5) add('sameSwingAngle', 'error', beat, [a.id, b.id], `Cut direction diverges by ${String(Math.round(angleBetween(ca, cb)))}° within one swing`);
        }
      }
    }
  }

  // ----- MapCheck hitbox family ---------------------------------------------------------------
  const swingContexts: [MapNote[], MapNote[]] = [[], []];
  const lastHandNote: [MapNote | undefined, MapNote | undefined] = [undefined, undefined];
  const lastHandDirection: [number, number] = [8, 8];
  const lastHandSpeed: [number, number] = [0, 0];
  const occupiedAfterSwing: [{ x: number; y: number } | null, { x: number; y: number } | null] = [null, null];
  const directionSpace: readonly [number, number][] = [
    [0, 1], [0, -1], [-1, 0], [1, 0], [-1, 1], [1, 1], [-1, -1], [1, -1], [0, 0],
  ];

  const hitboxNotes = on('postSwing') || on('hitboxInline') || on('hitboxStaircase') ? notes : [];
  for (const note of hitboxNotes) {
    const color = note.c as 0 | 1;
    const otherColor = (1 - color) as 0 | 1;
    const previous = lastHandNote[color];
    const currentTime = sec(note.b);
    if (previous !== undefined) {
      if (mapCheckNextSwing(note, previous, swingContexts[color], sec)) {
        lastHandSpeed[color] = sec(note.b) - sec(previous.b);
        const [dx, dy] = directionSpace[note.d] ?? [0, 0];
        occupiedAfterSwing[color] = note.d === 8 ? null : { x: note.x + dx, y: note.y + dy };
        swingContexts[color] = [];
        lastHandDirection[color] = note.d;
      } else if (mapCheckIsEndNote(note, previous, lastHandDirection[color])) {
        const [dx, dy] = directionSpace[note.d === 8 ? lastHandDirection[color] : note.d] ?? [0, 0];
        occupiedAfterSwing[color] = { x: note.x + dx, y: note.y + dy };
        if (note.d !== 8) lastHandDirection[color] = note.d;
      }

      if (on('postSwing') && lastHandNote[otherColor] !== undefined) {
        const opposing = lastHandNote[otherColor]!;
        const dt = currentTime - sec(opposing.b);
        const occupied = occupiedAfterSwing[otherColor];
        if (
          dt > 0 &&
          dt < Math.min(0.15, lastHandSpeed[otherColor]) &&
          occupied !== null &&
          note.x === occupied.x &&
          note.y === occupied.y &&
          !doubleNoteIds.has(note.id)
        ) {
          addPostSwing(note.b, [opposing.id, note.id], 'Hitbox abuse: the note occupies the opposing swing exit');
        }
      }
    } else {
      const [dx, dy] = directionSpace[note.d] ?? [0, 0];
      occupiedAfterSwing[color] = note.d === 8 ? null : { x: note.x + dx, y: note.y + dy };
      lastHandDirection[color] = note.d;
    }

    if (on('hitboxInline')) {
      for (const other of swingContexts[otherColor]) {
        const dt = currentTime - sec(other.b);
        if (mapCheckInline(note, other) && njs < 1.425 / dt) {
          add('hitboxInline', 'error', note.b, [other.id, note.id], `Inline hitbox clash: opposite-hand notes overlap ${ms(dt)} apart`);
        }
      }
    }

    if (on('hitboxStaircase')) {
      for (const other of swingContexts[otherColor]) {
        const dt = currentTime - sec(other.b);
        if (
          other.d !== 8 &&
          dt > 0.01 &&
          njs < 1.425 / (dt + 0.03414823529) &&
          mapCheckDistance(note, other) <= 1.5 &&
          mapCheckPointsAt(note, other, 15)
        ) {
          add('hitboxStaircase', 'warn', note.b, [other.id, note.id], `Reverse-stair hitbox clash ${ms(dt)} after the opposing swing`);
          break;
        }
      }
    }

    lastHandNote[color] = note;
    swingContexts[color].push(note);
  }

  // MapCheck hitbox path: an arrow's pre-swing can overlap an opposite-colour note or bomb
  // within the same 10 ms moment. Keep it in Lumatic's existing preSwing issue group.
  if (on('preSwing')) {
    const timeline = [
      ...notes.map((item) => ({ kind: 'note' as const, item, time: sec(item.b) })),
      ...bombs.map((item) => ({ kind: 'bomb' as const, item, time: sec(item.b) })),
    ].sort((a, b) => a.time - b.time);
    let lastTime = 0;
    let from = 0;
    const seenPairs = new Set<string>();
    for (let i = 0; i < timeline.length; i++) {
      const current = timeline[i]!;
      if (current.kind !== 'note' || current.item.d === 8 || current.time < lastTime + 0.01) continue;
      const currentCut = cutOf(current.item);
      // MapCheck's Hitbox Path component only compares the current note with
      // subsequent objects in the same 10 ms window. The wider look-behind is
      // Lumatic's additional back-swing heuristic and must not run in this profile.
      for (let j = mapCheckProfile ? i + 1 : from; j < timeline.length; j++) {
        const other = timeline[j]!;
        if (!mapCheckProfile && other.time + 0.125 < current.time) {
          from = j;
          continue;
        }
        if (other.time > current.time + 0.01) break;
        if (other.kind === 'note' && current.item.c === other.item.c) continue;
        const dx = other.item.x - current.item.x;
        const dy = other.item.y - current.item.y;
        const gridDistance = Math.hypot(dx, dy);
        const backSwing =
          !mapCheckProfile &&
          other.kind === 'note' &&
          currentCut !== null &&
          gridDistance > 0 &&
          gridDistance <= 2.2 &&
          (dx * -currentCut[0] + dy * -currentCut[1]) / gridDistance > 0.94 &&
          ((Math.round(current.item.x - currentCut[0]) === other.item.x &&
            Math.round(current.item.y - currentCut[1]) === other.item.y) ||
            (Math.round(current.item.x - currentCut[0] * 2) === other.item.x &&
              Math.round(current.item.y - currentCut[1] * 2) === other.item.y));
        const mapCheckPath =
          mapCheckDistance(current.item, other.item) <= 2 &&
          (!mapCheckPointsAt(current.item, other.item, 150) ||
            (other.kind === 'note' && other.item.d !== 8 && !mapCheckPointsAt(other.item, current.item, 150)));
        const pairKey = [current.item.id, other.item.id].sort().join('|');
        if ((mapCheckPath || backSwing) && !seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          const subject = other.kind === 'bomb' ? 'bomb' : `the ${other.item.c === 0 ? 'red' : 'blue'} note`;
          const hand = current.item.c === 0 ? 'red' : 'blue';
          const detail = backSwing
            ? `${subject} is in the back-swing of a ${hand} note`
            : `${subject} overlaps a ${hand} note's pre-swing hitbox`;
          add('preSwing', 'error', current.item.b, [current.item.id, other.item.id], `Pre-swing path: ${detail}`);
          lastTime = current.time;
        }
      }
    }
  }

  // ----- a hand's swings one after another ---------------------------------------------------
  for (const colour of [0, 1]) {
    const swings: MapNote[][] = [];
    for (const moment of moments) {
      const own = moment.filter((note) => note.c === colour);
      if (own.length > 0) swings.push(own);
    }
    const ddReported = new Set<string>();
    const addDoubleDirectional = (level: IssueLevel, beat: number, ids: string[], text: string) => {
      const key = [...ids].sort().join('|');
      if (ddReported.has(key)) return;
      ddReported.add(key);
      add('doubleDirectional', level, beat, ids, text);
    };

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

    // ScoreSaber-specific sustained EBPM rule is Lumatic-only; MapCheck's separate
    // Effective BPM module is intentionally not substituted for this check.
    if (on('fastStream') && !mapCheckProfile) {
      let start = -1;
      let peak = 0;
      const close = (end: number) => {
        if (start < 0) return;
        const swingsIn = end - start;
        if (swingsIn / 2 > 8 || peak > 425) {
          add(
            'fastStream',
            'error',
            swings[start]![0]!.b,
            swings.slice(start, end + 1).map((swing) => swing[0]!.id).slice(0, 64),
            `${colour === 0 ? 'The red' : 'The blue'} hand: ${String(Math.round(peak))} EBPM sustained over ${String(Math.round(swingsIn / 2))} beats`,
          );
        }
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

    // MapCheck double-directional: compare each new swing direction to the previous
    // direction, with dot-note and center-bomb resets handled by the upstream logic.
    if (on('doubleDirectional')) {
      let lastAngle: number | undefined;
      let dot: MapNote | null = null;
      let last: MapNote | undefined;
      let context: MapNote[] = [];
      const timeline = [
        ...notes.filter((note) => note.c === colour).map((item) => ({ kind: 'note' as const, item })),
        ...bombs.map((item) => ({ kind: 'bomb' as const, item })),
        ...(!mapCheckProfile ? chains.filter((chain) => chain.c === colour) : []).map((chain) => ({
          kind: 'chain' as const,
          item: { id: chain.id, b: chain.b, x: chain.x, y: chain.y, c: chain.c, d: chain.d, a: 0 },
        })),
      ].sort((a, b) => a.item.b - b.item.b);
      for (const entry of timeline) {
        if (entry.kind === 'bomb') {
          const bomb = entry.item;
          if (bomb.x === (colour === 0 ? 1 : 2) && (bomb.y === 0 || bomb.y === 2)) {
            lastAngle = bomb.y === 0 ? 180 : 0;
            dot = null;
          }
          continue;
        }
        if (entry.kind === 'chain') {
          if (lastAngle !== undefined) lastAngle = (lastAngle + 180) % 360;
          dot = null;
          continue;
        }
        const note = entry.item;
        if (last !== undefined) {
          const elapsed = sec(note.b) - sec(last.b);
          const beatGap = note.b - last.b;
          const localReset = !mapCheckProfile && (elapsed >= 2 || hasLocalBombReset(last, note));
          if (localReset) {
            lastAngle = mapCheckPrecalculatedAngle(note);
            dot = null;
            context = [];
          } else if (mapCheckNextSwing(note, last, context, sec)) {
            if (dot !== null && lastAngle !== undefined) {
              dot = null;
              lastAngle = (lastAngle + 180) % 360;
            }
            const currentAngle = mapCheckDirectionAngle(note.d);
            if (note.d !== 8 && lastAngle !== undefined && mapCheckDirectionDifference(currentAngle, lastAngle) <= 45) {
              addDoubleDirectional(mapCheckProfile ? 'warn' : beatGap < 1.5 ? 'error' : 'warn', note.b, [last.id, note.id], 'Double directional: the same hand swings in the same direction twice');
            }
            if (note.d === 8) dot = note;
            else {
              lastAngle = mapCheckPrecalculatedAngle(note);
              dot = null;
            }
            context = [];
          } else {
            const currentAngle = mapCheckDirectionAngle(note.d);
            if (dot !== null && note.d !== 8 && lastAngle !== undefined && mapCheckDirectionDifference(currentAngle, lastAngle) <= 45) {
              addDoubleDirectional(mapCheckProfile ? 'warn' : beatGap < 1.5 ? 'error' : 'warn', note.b, [dot.id, note.id], 'Double directional: the same hand swings in the same direction twice');
              dot = null;
              lastAngle = mapCheckPrecalculatedAngle(note);
            }
            if (note.d !== 8) {
              dot = null;
              lastAngle = mapCheckPrecalculatedAngle(note);
            }
          }
        } else {
          lastAngle = mapCheckPrecalculatedAngle(note);
        }
        last = note;
        context.push(note);
      }
    }

    // Keep Lumatic's additional parity model (chain flips, long-pause reset and its
    // error/warning severity) alongside MapCheck's direction-angle detector.
    if (on('doubleDirectional') && !mapCheckProfile) {
      type ParitySwing = { notes: MapNote[]; b: number };
      const paritySwings: ParitySwing[] = [
        ...swings.map((list) => ({ notes: list, b: list[0]!.b })),
        ...chains
          .filter((chain) => chain.c === colour)
          .map((chain) => ({
            notes: [{ id: chain.id, b: chain.b, x: chain.x, y: chain.y, c: chain.c, d: chain.d, a: 0 }],
            b: chain.b,
          })),
      ].sort((a, b) => a.b - b.b);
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
        if (dt >= 2) {
          parity = curPol;
          continue;
        }

        const dx = curNote.x - prevNote.x;
        const dy = curNote.y - prevNote.y;
        const alongCut = a !== null && (dx !== 0 || dy !== 0) && dx * a[0] + dy * a[1] > 0;
        if (dt < 0.09 || (dt <= 0.11 && alongCut && a !== null && b !== null && angleBetween(a, b) <= 45.5)) {
          if (curPol !== 0) parity = curPol;
          continue;
        }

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

        if (b === null) {
          if (parity !== 0) parity = (-parity) as -1 | 1;
          continue;
        }

        const prevPol: -1 | 0 | 1 = a === null ? 0 : a[1] < -0.3 ? 1 : a[1] > 0.3 ? -1 : 0;
        const sameHorizontal = curPol === 0 && a !== null && angleBetween(a, b) <= 45.5;
        const prevHorizontalValidTurn = prevPol === 0 && a !== null && angleBetween(a, b) >= 89;
        const sameVerticalParity = !prevHorizontalValidTurn && curPol !== 0 && parity !== 0 && curPol === parity;
        if (sameVerticalParity || sameHorizontal) {
          addDoubleDirectional(
            gap < 1.5 ? 'error' : 'warn',
            after.b,
            [prevNote.id, curNote.id],
            `Double directional: ${colour === 0 ? 'the red' : 'the blue'} note goes the same way twice ${String(Math.round(gap * 100) / 100)} beats apart without a bomb reset`,
          );
          parity = curPol !== 0 ? curPol : parity;
        } else if (curPol !== 0) {
          parity = curPol;
        } else if (parity !== 0) {
          parity = (-parity) as -1 | 1;
        }
      }
    }

  }

  // MapCheck has a separate Parity module. Keep its default warnings/errors under
  // Lumatic's existing doubleDirectional ID rather than introducing a new check ID.
  if (mapCheckProfile && on('doubleDirectional')) {
    for (const issue of mapCheckParity(notes, bombs, sec)) {
      const level: IssueLevel = issue.status === 'error' ? 'error' : 'warn';
      add(
        'doubleDirectional',
        level,
        issue.note.b,
        [issue.note.id],
        issue.status === 'error' ? 'Parity error' : 'Parity warning',
        500,
      );
    }
  }

  const mapCheckByColor = [
    alignedSwings.filter((swing) => swing.color === 0),
    alignedSwings.filter((swing) => swing.color === 1),
  ] as const;
  for (const [color, swings] of mapCheckByColor.entries()) {
    if (on('varyingSwingSpeed')) {
      for (const swing of swings) {
        if (Math.abs(swing.minSpeed - swing.maxSpeed) > 0.001) {
          add('varyingSwingSpeed', 'error', swing.first.b, swing.notes.map((note) => note.id), 'Varying swing speed within one swing');
        }
      }
    }
    if (on('slowSlider')) {
      for (const swing of swings) {
        if (swing.maxSpeed > 0.025 || swing.minSpeed > 0.025) {
          add('slowSlider', 'warn', swing.first.b, swing.notes.map((note) => note.id), `Slow slider: swing speed exceeds 25 ms per cell (${color === 0 ? 'red' : 'blue'})`);
        }
      }
    }
  }

  if (mapCheckProfile && on('fastStream')) {
    const bpm = input.songBpm && input.songBpm > 0 ? input.songBpm : 120;
    const ebpmThreshold = Math.min(450, bpm * 2 * 1.285714);
    const swingThreshold = Math.min(350, bpm * 2);
    for (const swing of alignedSwings) {
      if (swing.ebpm > ebpmThreshold + 0.001) {
        add('fastStream', 'warn', swing.first.b, swing.notes.map((note) => note.id), `Effective BPM ${swing.ebpm.toFixed(1)} exceeds ${ebpmThreshold.toFixed(1)} (${swing.color === 0 ? 'red' : 'blue'})`);
      }
      if (swing.ebpmSwing > swingThreshold + 0.001) {
        add('fastStream', 'warn', swing.first.b, swing.notes.map((note) => note.id), `Effective BPM swing ${swing.ebpmSwing.toFixed(1)} exceeds ${swingThreshold.toFixed(1)} (${swing.color === 0 ? 'red' : 'blue'})`);
      }
    }
  }

  if (on('shradoAngle')) {
    const flipped: Record<number, number> = { 0: 1, 1: 0, 2: 3, 3: 2, 4: 7, 5: 6, 6: 5, 7: 4, 8: 8 };
    for (const color of [0, 1]) {
      const own = notes.filter((note) => note.c === color);
      let previous: MapNote | undefined;
      let previousDirection = 8;
      let startDot: MapNote | null = null;
      let context: MapNote[] = [];
      for (const note of own) {
        if (previous !== undefined) {
          const next = mapCheckNextSwing(note, previous, context, sec);
          const elapsed = sec(note.b) - sec(previous.b);
          const shrado = (candidate: MapNote) =>
            Math.hypot(candidate.x - previous!.x, candidate.y - previous!.y) >= 1 &&
            elapsed <= 0.15 &&
            ((color === 0 && previousDirection === 7 && candidate.d === 0) ||
              (color === 1 && previousDirection === 6 && candidate.d === 0));
          if (next) {
            if (startDot !== null) {
              startDot = null;
              previousDirection = flipped[previousDirection] ?? 8;
            }
            if (shrado(note)) add('shradoAngle', 'warn', note.b, [previous.id, note.id], 'Shrado angle: fast diagonal-to-up transition');
            if (note.d === 8) startDot = note;
            else previousDirection = note.d;
            context = [];
          } else {
            if (startDot !== null && shrado(note)) {
              add('shradoAngle', 'warn', note.b, [startDot.id, note.id], 'Shrado angle: fast diagonal-to-up transition');
              startDot = null;
            }
            if (note.d !== 8) previousDirection = note.d;
          }
        } else previousDirection = note.d;
        previous = note;
        context.push(note);
      }
    }
  }

  if (on('inlineSharpAngle')) {
    const timeline = [
      ...notes.map((item) => ({ kind: 'note' as const, item, time: sec(item.b) })),
      ...bombs.map((item) => ({ kind: 'bomb' as const, item, time: sec(item.b) })),
    ].sort((a, b) => a.time - b.time);
    for (const color of [0, 1]) {
      type RecentInline = { note: MapNote; time: number; bucket: string };
      const recent: RecentInline[] = [];
      const buckets = new Map<string, { entries: RecentInline[]; head: number }>();
      let recentHead = 0;
      const bucketKey = (x: number, y: number) => `${String(x)},${String(y)}`;
      let lastAngle: number | undefined;
      let previous: MapNote | undefined;
      let startDot: MapNote | null = null;
      let context: MapNote[] = [];
      for (const entry of timeline) {
        while (recentHead < recent.length && recent[recentHead]!.time < entry.time - 0.15) {
          const expired = recent[recentHead++]!;
          const bucket = buckets.get(expired.bucket);
          if (bucket !== undefined && bucket.entries[bucket.head] === expired) bucket.head++;
        }
        if (entry.kind === 'bomb') {
          const bomb = entry.item;
          if (bomb.y === 0 && bomb.x === (color === 0 ? 1 : 2)) {
            lastAngle = 180;
            startDot = null;
          } else if (bomb.y === 2 && bomb.x === (color === 0 ? 1 : 2)) {
            lastAngle = 0;
            startDot = null;
          }
          continue;
        }
        const note = entry.item;
        if (note.c === color) {
          const [x, y] = mapCheckPosition(note);
          const bx = Math.floor(x / 0.25);
          const by = Math.floor(y / 0.25);
          let inlineBefore = false;
          for (let dx = -1; dx <= 1 && !inlineBefore; dx++) {
            for (let dy = -1; dy <= 1 && !inlineBefore; dy++) {
              const bucket = buckets.get(bucketKey(bx + dx, by + dy));
              if (bucket === undefined) continue;
              for (let i = bucket.head; i < bucket.entries.length; i++) {
                const candidate = bucket.entries[i]!;
                if (candidate.time >= entry.time) continue;
                if (mapCheckDistance(note, candidate.note) < 0.25) {
                  inlineBefore = true;
                  break;
                }
              }
            }
          }

          const currentAngle = mapCheckDirectionAngle(note.d);
          if (previous === undefined) {
            lastAngle = mapCheckPrecalculatedAngle(note);
          } else if (mapCheckNextSwing(note, previous, context, sec)) {
            if (startDot !== null && lastAngle !== undefined) {
              startDot = null;
              lastAngle = (lastAngle + 180) % 360;
            }
            if (note.d !== 8 && lastAngle !== undefined && inlineBefore && mapCheckDirectionDifference(currentAngle, lastAngle) <= 90) {
              add('inlineSharpAngle', 'warn', note.b, [note.id], 'Inline angle change within 150 ms');
            }
            if (note.d === 8) startDot = note;
            else lastAngle = mapCheckPrecalculatedAngle(note);
            context = [];
          } else {
            if (startDot !== null && note.d !== 8 && lastAngle !== undefined && inlineBefore && mapCheckDirectionDifference(currentAngle, lastAngle) <= 90) {
              add('inlineSharpAngle', 'warn', note.b, [startDot.id], 'Inline angle change within 150 ms');
              startDot = null;
            }
            if (note.d !== 8) lastAngle = mapCheckPrecalculatedAngle(note);
          }
          previous = note;
          context.push(note);
        }

        if (entry.kind === 'note') {
          const [x, y] = mapCheckPosition(note);
          const key = bucketKey(Math.floor(x / 0.25), Math.floor(y / 0.25));
          const stored: RecentInline = { note, time: entry.time, bucket: key };
          recent.push(stored);
          let bucket = buckets.get(key);
          if (bucket === undefined) buckets.set(key, (bucket = { entries: [], head: 0 }));
          bucket.entries.push(stored);
        }
      }
    }
  }

  // ----- the other colour right on a swing's way out -----------------------------------------
  if (on('postSwing') && !mapCheckProfile) {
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
        if (other.x === tx && other.y === ty) addPostSwing(other.b, [note.id, other.id], `Hitbox abuse: a note coming through ${ms(dt)} after the follow-through of a differently-coloured note`);
      }
    }
  }

  // ----- vision blocks: a face note or center bomb, then notes behind it ---------------------
  if (on('visionBlock')) {
    const vbByDifficulty: Record<string, { min: number; max: number }> = {
      Easy: { min: 0.025, max: 1.2 },
      Normal: { min: 0.05, max: 1 },
      Hard: { min: 0.08, max: 0.75 },
      Expert: { min: 0.1, max: 0.625 },
      ExpertPlus: { min: 0.1, max: 0.5 },
    };
    const range = vbByDifficulty[input.difficulty ?? 'Expert'] ?? vbByDifficulty.Expert!;
    if (mapCheckProfile) {
      // Original Vision Block: the window's far end is capped once by the map's spawn
      // distance (the red line, half of the approach time) — not per note — blockers are
      // the latest middle-row object of each side, and an object sitting on the red line
      // itself is not hidden yet: only closer ones count.
      const vbHjdSeconds = sec(visionHalfJump);
      const maxTime = Math.min(vbHjdSeconds, range.max);
      const cappedByRedLine = vbHjdSeconds <= range.max;
      type VbObject = { item: { id: string; b: number; x: number; y: number }; kind: 'note' | 'bomb' | 'chain' | 'link' };
      const containers: VbObject[] = [
        ...notes.map((item) => ({ item, kind: 'note' as const })),
        ...bombs.map((item) => ({ item, kind: 'bomb' as const })),
        ...chains.map((item) => ({ item, kind: 'chain' as const })),
        ...mapCheckChainLinks(chains).map((item) => ({ item, kind: 'link' as const })),
      ].sort((a, b) => sec(a.item.b) - sec(b.item.b));
      let lastMidLeft: VbObject | null = null;
      let lastMidRight: VbObject | null = null;
      const passSide = (last: VbObject | null, object: VbObject, sameSide: boolean): VbObject | null => {
        if (last === null) return null;
        const dt = sec(object.item.b) - sec(last.item.b);
        if (dt >= range.min && dt <= maxTime && !(cappedByRedLine && dt >= vbHjdSeconds)) {
          if (sameSide) {
            add('visionBlock', 'warn', object.item.b, [last.item.id, object.item.id], `Vision block: a middle ${last.kind} hides its half of the grid — an object ${ms(dt)} later`);
          }
          return last;
        }
        return dt > maxTime ? null : last;
      };
      for (const object of containers) {
        lastMidLeft = passSide(lastMidLeft, object, object.item.x < 2);
        lastMidRight = passSide(lastMidRight, object, object.item.x > 1);
        if (object.item.y === 1 && object.item.x === 1) lastMidLeft = object;
        else if (object.item.y === 1 && object.item.x === 2) lastMidRight = object;
      }
    } else {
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
    if (!mapCheckProfile) {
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

    // MapCheck's shared hammer-hit component uses a short ±125/75 ms window and
    // a two-cell pointing test. Keep Lumatic's exact cut-cell check above as well.
    if (mapCheckProfile) {
    const timeline = [
      ...notes.map((item) => ({ kind: 'note' as const, item, time: sec(item.b) })),
      ...bombs.map((item) => ({ kind: 'bomb' as const, item, time: sec(item.b) })),
    ].sort((a, b) => a.time - b.time);
    let mapCheckLastTime = 0;
    let mapCheckFrom = 0;
    const hammerPairs = new Set<string>();
    const hasHammerPair = (noteId: string, bombId: string) => hammerPairs.has(`${noteId}|${bombId}`);
    const addHammerPair = (noteId: string, bombId: string) => hammerPairs.add(`${noteId}|${bombId}`);
    for (let i = 0; i < timeline.length; i++) {
      const current = timeline[i]!;
      if (current.kind !== 'note' || current.item.d === 8 || current.time < mapCheckLastTime + 0.01) continue;
      for (let j = mapCheckFrom; j < timeline.length; j++) {
        const other = timeline[j]!;
        if (other.time + 0.125 < current.time) {
          mapCheckFrom = j;
          continue;
        }
        if (other.time > current.time + 0.075) break;
        if (other.kind !== 'bomb') continue;
        if (
          mapCheckDistance(current.item, other.item) <= 2 &&
          (mapCheckPointsAt(current.item, other.item, 15) ||
            !mapCheckPointsAt(current.item, other.item, 164.999))
        ) {
          if (!hasHammerPair(current.item.id, other.item.id)) {
            addHammerPair(current.item.id, other.item.id);
            add('hammerHit', 'error', current.item.b, [current.item.id, other.item.id], 'Hammer hit: the bomb intersects the note swing hitbox');
          }
          mapCheckLastTime = current.time;
        }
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
    const mapCheckShortIds = new Set<string>();
    if (mapCheckProfile) {
      let lastFullLeft: MapWall | undefined;
      let lastFullRight: MapWall | undefined;
      let lastHalfLeft: MapWall | undefined;
      let lastHalfRight: MapWall | undefined;
      const wallDurationSeconds = (wall: MapWall) => sec(wall.b + wall.d) - sec(wall.b);
      const longerThanPrevious = (wall: MapWall, previous: MapWall | undefined, offset = 0) =>
        sec(wall.b + wall.d) > (previous === undefined ? 0 : sec(previous.b + previous.d) + offset);
      const reportMapCheckShort = (wall: MapWall) => {
        if (wallDurationSeconds(wall) < 0.015) mapCheckShortIds.add(wall.id);
      };

    // MapCheck Default's Short Obstacle check tracks four overlap lanes so a short wall
    // hidden beneath a longer wall on the same side does not produce a duplicate warning.
    for (const wall of walls) {
      const duration = wallDurationSeconds(wall);
      if (Math.abs(duration) < SAME) continue; // Lumatic's zero/negative-value check reports this.
      if (wall.y === 0 && wall.h > 2) {
        const bothSides = wall.w > 2 || (wall.w > 1 && wall.x === 1);
        const leftOnly = wall.w === 2 ? wall.x === 0 : wall.w === 1 && wall.x === 1;
        const rightOnly = wall.w === 2 ? wall.x === 2 : wall.w === 1 && wall.x === 2;
        if (bothSides) {
          if (longerThanPrevious(wall, lastFullLeft)) {
            reportMapCheckShort(wall);
            lastFullLeft = wall;
          }
          if (longerThanPrevious(wall, lastFullRight)) {
            reportMapCheckShort(wall);
            lastFullRight = wall;
          }
        } else if (leftOnly && longerThanPrevious(wall, lastFullLeft)) {
          reportMapCheckShort(wall);
          lastFullLeft = wall;
        } else if (rightOnly && longerThanPrevious(wall, lastFullRight)) {
          reportMapCheckShort(wall);
          lastFullRight = wall;
        }
      } else if (wall.y === 2 && wall.h > 2 && wall.d > 0) {
        const bothSides = wall.w > 2 || (wall.w > 1 && wall.x === 1);
        const leftOnly = wall.w === 2 ? wall.x === 0 : wall.w === 1 && wall.x === 1;
        const rightOnly = wall.w === 2 ? wall.x === 2 : wall.w === 1 && wall.x === 2;
        const considerHalf = (previousHalf: MapWall | undefined, previousFull: MapWall | undefined) =>
          duration < 0.015 &&
          longerThanPrevious(wall, previousFull, 0.015) &&
          longerThanPrevious(wall, previousHalf, 0.015);
        if (bothSides) {
          if (longerThanPrevious(wall, lastHalfLeft)) {
            if (considerHalf(lastHalfLeft, lastFullLeft)) reportMapCheckShort(wall);
            lastHalfLeft = wall;
          }
          if (longerThanPrevious(wall, lastHalfRight)) {
            if (considerHalf(lastHalfRight, lastFullRight)) reportMapCheckShort(wall);
            lastHalfRight = wall;
          }
        } else if (leftOnly && longerThanPrevious(wall, lastHalfLeft)) {
          if (considerHalf(lastHalfLeft, lastFullLeft)) reportMapCheckShort(wall);
          lastHalfLeft = wall;
        } else if (rightOnly && longerThanPrevious(wall, lastHalfRight)) {
          if (considerHalf(lastHalfRight, lastFullRight)) reportMapCheckShort(wall);
          lastHalfRight = wall;
        }
      }
    }
    }

    for (const wall of walls) {
      const length = sec(wall.b + wall.d) - sec(wall.b);
      const zeroValue = mapCheckProfile
        ? wall.w === 0 || wall.h === 0 || wall.d === 0
        : wall.w <= 0 || wall.h <= 0 || wall.d <= 0;
      if (zeroValue) add('wallShape', 'error', wall.b, [wall.id], 'Fake wall: width, height or duration is 0 or less');
      else if (mapCheckProfile && mapCheckShortIds.has(wall.id)) {
        add('wallShape', 'warn', wall.b, [wall.id], `The wall is shorter than 15 ms (${ms(length)})`);
      } else if (!mapCheckProfile && length < (ss ? 0.015 : 0.0138) && (ss || (wall.x < 3 && wall.x + wall.w > 1))) {
        add('wallShape', 'error', wall.b, [wall.id], ss ? `The wall is shorter than 15 ms (${ms(length)})` : `The wall is shorter than 13.8 ms (${ms(length)}) in the middle lanes`);
      }
      // Decorative/framing walls extending past outer x < 0 or x + w > 4 are legal in Beat Saber; only vertical bounds & middle-lane height are restricted
      const inCenter = wall.x < 3 && wall.x + wall.w > 1;
      const inGrid = wall.x < 4 && wall.x + wall.w > 0;
      if (!mapCheckProfile) {
        if (inGrid && wall.w > 0 && (wall.y < 0 || wall.y + wall.h > 5)) add('wallShape', 'error', wall.b, [wall.id], 'A wall goes out of vertical grid bounds (y: 0–5)');
        else if (inCenter && wall.w > 0 && wallKindOf(wall) === 'deep') add('wallShape', 'warn', wall.b, [wall.id], 'A wall neither full nor crouch — ranking needs one of the two');
      }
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
    const recoveryPairs = new Set<string>();
    const addRecovery = (level: IssueLevel, beat: number, ids: string[], text: string) => {
      const key = [...ids].sort().join('|');
      if (recoveryPairs.has(key)) return;
      recoveryPairs.add(key);
      add('centerWallRecovery', level, beat, ids, text);
    };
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
        if (!mapCheckProfile) {
          addRecovery('warn', cur.wall.b, [prev.wall.id, cur.wall.id], `Wall recovery: only ${ms(dt)} between opposing dodge walls (${ss ? 'SS: ≥ 250 ms' : 'BL: ≥ 235 ms'})`);
        }
      }
    }

    // MapCheck's Default center-obstacle component also treats overlapping or closely
    // sequenced left/right obstacles as a recovery conflict (250 ms).
    if (mapCheckProfile) {
      const mapCheckRecovery = 0.25;
    let leftFull: MapWall | undefined;
    let rightFull: MapWall | undefined;
    const longerThan = (wall: MapWall, other: MapWall | undefined) =>
      sec(wallEnd(wall)) > (other === undefined ? 0 : sec(wallEnd(other)));
    const conflictsWith = (wall: MapWall, other: MapWall | undefined) => {
      if (other === undefined) return false;
      const start = sec(wall.b);
      return start > sec(other.b) - mapCheckRecovery && start < sec(wallEnd(other)) + mapCheckRecovery;
    };
    for (const wall of walls) {
      if (wall.y >= 2 || wall.h <= 1) continue;
      if (wall.w > 2 || (wall.w === 2 && wall.x === 1)) {
        addRecovery('error', wall.b, [wall.id], 'Center obstacle covers both middle lanes');
      }
      let left = false;
      let right = false;
      if (wall.w > 2) {
        left = true;
        right = true;
      } else if (wall.w === 2) {
        if (wall.x === 0) left = true;
        else if (wall.x === 1) {
          left = true;
          right = true;
        } else if (wall.x === 2) right = true;
      } else if (wall.w === 1) {
        if (wall.x === 1) left = true;
        else if (wall.x === 2) right = true;
      }

      if (left && right) {
        if (longerThan(wall, leftFull)) leftFull = wall;
        if (longerThan(wall, rightFull)) rightFull = wall;
      } else if (left && longerThan(wall, leftFull)) {
        if (conflictsWith(wall, rightFull) && rightFull !== undefined) {
          addRecovery('error', wall.b, [rightFull.id, wall.id], `Center-obstacle recovery is under 250 ms (${ms(sec(wall.b) - sec(wallEnd(rightFull)))})`);
        }
        leftFull = wall;
      } else if (right && longerThan(wall, rightFull)) {
        if (conflictsWith(wall, leftFull) && leftFull !== undefined) {
          addRecovery('error', wall.b, [leftFull.id, wall.id], `Center-obstacle recovery is under 250 ms (${ms(sec(wall.b) - sec(wallEnd(leftFull)))})`);
        }
        rightFull = wall;
      }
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
    const intersectReported = new Set<string>();
    // built once for every arc: MapCheck's intersect candidates are notes, bombs and chain links
    const intersectCandidates: { id: string; b: number; x: number; y: number; customData?: MapNote['customData'] }[] = [
      ...notes.map((item) => ({ id: item.id, b: item.b, x: item.x, y: item.y, customData: item.customData })),
      ...bombs.map((item) => ({ id: item.id, b: item.b, x: item.x, y: item.y, customData: item.customData })),
      ...mapCheckChainLinks(chains).map((item) => ({
        id: item.id,
        b: item.b,
        x: item.x,
        y: item.y,
      })),
    ];
    const hasBombAt = (b: number, x: number, y: number) =>
      bombs.some((bomb) => Math.abs(bomb.b - b) < SAME && bomb.x === x && bomb.y === y);
    const arcPoint = (arc: (typeof objects.arcs)[number], tail: boolean): MapNote => {
      const position = tail
        ? arc.customData?.tailCoordinates ?? arc.customData?._tailPosition
        : arc.customData?.coordinates ?? arc.customData?._position;
      const customData =
        Array.isArray(position) && typeof position[0] === 'number' && typeof position[1] === 'number'
          ? { coordinates: [position[0], position[1]] }
          : undefined;
      return {
        id: arc.id,
        b: tail ? arc.tb : arc.b,
        x: tail ? arc.tx : arc.x,
        y: tail ? arc.ty : arc.y,
        c: arc.c,
        d: tail ? arc.tc : arc.d,
        a: 0,
        ...(customData === undefined ? {} : { customData }),
      };
    };
    const arcsSorted = [...objects.arcs].sort((a, b) => a.b - b.b);
    for (let i = 0; i < arcsSorted.length; i++) {
      const arc = arcsSorted[i]!;
      if (mapCheckProfile) {
        if (Math.abs(arc.tb - arc.b) < 0.001) {
          add('arcs', 'error', arc.b, [arc.id], 'Improper arc: head and tail have the same time');
        }
      } else {
        if (arc.tb <= arc.b) add('arcs', 'error', arc.b, [arc.id], 'Reversed arc: tail beat is before or equal to head beat');
        if (!at(arc.c, arc.b, arc.x, arc.y) && !at(arc.c, arc.tb, arc.tx, arc.ty)) add('arcs', 'error', arc.b, [arc.id], 'The arc isn\'t attached to any note');
      }
      const wrongColorAtHead = notes.some(
        (note) => note.c !== arc.c && Math.abs(note.b - arc.b) < SAME && note.x === arc.x && note.y === arc.y,
      );
      const wrongColorAtTail = notes.some(
        (note) => note.c !== arc.c && Math.abs(note.b - arc.tb) < SAME && note.x === arc.tx && note.y === arc.ty,
      );
      if (
        mapCheckProfile &&
        (wrongColorAtHead || wrongColorAtTail || hasBombAt(arc.b, arc.x, arc.y) || hasBombAt(arc.tb, arc.tx, arc.ty))
      ) {
        add('arcs', 'error', arc.b, [arc.id], 'Improper arc: an endpoint overlaps an opposite-colour note or bomb');
      }

      // MapCheck also treats a near-tail cross-colour note or bomb on the tail cut as improper
      // when the tail has no exact attached note. Lumatic's direct attachment/reversal checks remain.
      if (mapCheckProfile && !at(arc.c, arc.tb, arc.tx, arc.ty)) {
        const tail = arcPoint(arc, true);
        const nearbyWrongColor = notes.some(
          (note) =>
            note.c !== arc.c &&
            Math.abs(sec(note.b) - sec(arc.tb)) <= 0.25 &&
            mapCheckDistance(tail, note) <= 1.5 &&
            mapCheckPointsAt(tail, note, 15),
        );
        const nearbyBomb = bombs.some(
          (bomb) =>
            Math.abs(sec(bomb.b) - sec(arc.tb)) <= 0.25 &&
            mapCheckDistance(tail, bomb) <= 1.5 &&
            mapCheckPointsAt(tail, bomb, 15),
        );
        if (nearbyWrongColor || nearbyBomb) {
          add('arcs', 'error', arc.b, [arc.id], 'Improper arc: the unattached tail points into another object');
        }
      }

      const arcTailPoint = arcPoint(arc, true);
      const disconnectedNote = notes.find(
        (note) =>
          note.c === arc.c &&
          note.b > arc.b &&
          note.b < arc.tb,
      );
      // Upstream's disconnected check flags any colour the unattached tail points into.
      const nearTailObject =
        !at(arc.c, arc.tb, arc.tx, arc.ty) &&
        notes.some(
          (note) =>
            Math.abs(sec(note.b) - sec(arc.tb)) <= 0.25 &&
            mapCheckDistance(arcTailPoint, note) <= 1.5 &&
            mapCheckPointsAt(arcTailPoint, note, 15),
        );
      if (mapCheckProfile && (disconnectedNote !== undefined || nearTailObject)) {
        add(
          'arcs',
          'warn',
          arc.b,
          [arc.id, ...(disconnectedNote === undefined ? [] : [disconnectedNote.id])],
          'Disconnected arc',
        );
      }

      // MapCheck samples the arc curve against notes, bombs and chain links. Approximate
      // that path locally with its head/tail cut vectors and control-point multipliers.
      if (mapCheckProfile && arc.tb > arc.b) {
        const head = arcPoint(arc, false);
        const tail = arcTailPoint;
        const headPosition = mapCheckPosition(head);
        const tailPosition = mapCheckPosition(tail);
        const cutVector = (direction: number): [number, number] => {
          const angle = (mapCheckDirectionAngle(direction) * Math.PI) / 180;
          return [Math.sin(angle), -Math.cos(angle)];
        };
        const headVector = cutVector(arc.d);
        const tailVector = cutVector(arc.tc);
        const headAttached = at(arc.c, arc.b, arc.x, arc.y);
        const tailAttached = at(arc.c, arc.tb, arc.tx, arc.ty);
        const noteAnchor = 0.1125;
        const headAnchorScale = headAttached ? 1 : 0.1;
        const tailAnchorScale = tailAttached ? 1 : 0.1;
        const start: [number, number, number] = [
          headPosition[0] + headVector[0] * noteAnchor * headAnchorScale,
          headPosition[1] + headVector[1] * noteAnchor * headAnchorScale,
          sec(arc.b) + noteAnchor,
        ];
        const end: [number, number, number] = [
          tailPosition[0] - tailVector[0] * noteAnchor * tailAnchorScale,
          tailPosition[1] - tailVector[1] * noteAnchor * tailAnchorScale,
          sec(arc.tb) + noteAnchor,
        ];
        const firstControl: [number, number, number] = [
          start[0] + headVector[0] * 3.5 * arc.mu,
          start[1] + headVector[1] * 3.5 * arc.mu,
          start[2] - 0.00001 * 3.5 * arc.mu,
        ];
        const endControl: [number, number, number] = [
          end[0] - tailVector[0] * 3.5 * arc.tmu,
          end[1] - tailVector[1] * 3.5 * arc.tmu,
          end[2] + 0.00001 * 3.5 * arc.tmu,
        ];
        const midAngleDifference = Math.abs((((mapCheckDirectionAngle(arc.d) - mapCheckDirectionAngle(arc.tc)) % 180) + 180) % 180);
        const allowMidAnchor =
          midAngleDifference < 0.001 &&
          headPosition[0] === tailPosition[0] &&
          (arc.m === 1 || arc.m === 2);
        const midPoint: [number, number, number] = [
          (start[0] + end[0]) * 0.5,
          (start[1] + end[1]) * 0.5,
          (start[2] + end[2]) * 0.5,
        ];
        let segments: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]][] = [
          [start, firstControl, endControl, end],
        ];
        if (allowMidAnchor) {
          const radians = arc.m === 1 ? -Math.PI / 2 : Math.PI / 2;
          const rotated: [number, number] = [
            headVector[0] * Math.cos(radians) - headVector[1] * Math.sin(radians),
            headVector[0] * Math.sin(radians) + headVector[1] * Math.cos(radians),
          ];
          midPoint[0] += rotated[0] * 3.5;
          midPoint[1] += rotated[1] * 3.5;
          const relativeHead = [firstControl[0] - midPoint[0], firstControl[1] - midPoint[1], firstControl[2] - midPoint[2]];
          const relativeTail = [endControl[0] - midPoint[0], endControl[1] - midPoint[1], endControl[2] - midPoint[2]];
          const zOffset = (Math.abs(relativeHead[2]!) + Math.abs(relativeTail[2]!)) * 0.15;
          const yOffset = (Math.abs(relativeHead[1]!) + Math.abs(relativeTail[1]!)) * 0.25;
          const xOffset = (Math.abs(relativeHead[0]!) + Math.abs(relativeTail[0]!)) * 0.25;
          let yStart = yOffset;
          let yEnd = -yOffset;
          if (firstControl[1] < endControl[1]) {
            yStart = -yStart;
            yEnd = -yEnd;
          }
          if (Math.abs(firstControl[1] - endControl[1]) < 0.001) yStart = yEnd = 0;
          let xStart = xOffset;
          let xEnd = -xOffset;
          if (firstControl[0] < endControl[0]) {
            xStart = -xStart;
            xEnd = -xEnd;
          }
          if (Math.abs(firstControl[0] - endControl[0]) < 0.001) xStart = xEnd = 0;
          const middleControlHead: [number, number, number] = [
            midPoint[0] + xStart,
            midPoint[1] + yStart,
            midPoint[2] - zOffset,
          ];
          const middleControlTail: [number, number, number] = [
            midPoint[0] + xEnd,
            midPoint[1] + yEnd,
            midPoint[2] + zOffset,
          ];
          segments = [
            [start, firstControl, middleControlHead, midPoint],
            [midPoint, middleControlTail, endControl, end],
          ];
        }
        const pointAt = (
          segment: (typeof segments)[number],
          t: number,
        ): [number, number, number] => {
          const u = 1 - t;
          return [
            u ** 3 * segment[0][0] + 3 * u ** 2 * t * segment[1][0] + 3 * u * t ** 2 * segment[2][0] + t ** 3 * segment[3][0],
            u ** 3 * segment[0][1] + 3 * u ** 2 * t * segment[1][1] + 3 * u * t ** 2 * segment[2][1] + t ** 3 * segment[3][1],
            u ** 3 * segment[0][2] + 3 * u ** 2 * t * segment[1][2] + 3 * u * t ** 2 * segment[2][2] + t ** 3 * segment[3][2],
          ];
        };
        const intersects = (object: { id: string; b: number; x: number; y: number; customData?: MapNote['customData'] }) => {
          // Original Intersecting arc: only the arc's own head/tail anchor notes (same time,
          // same cell) are exempt; everything else in the path's time span can intersect.
          const atAnchor =
            (object.b === arc.b && object.x === arc.x && object.y === arc.y) ||
            (object.b === arc.tb && object.x === arc.tx && object.y === arc.ty);
          if (atAnchor) return false;
          const [x, y] = mapCheckPosition(object);
          const z = sec(object.b);
          for (const segment of segments) {
            for (let step = 0; step < 16; step++) {
              const point = pointAt(segment, step / 16);
              const next = pointAt(segment, (step + 1) / 16);
              if (z < point[2] || z > next[2]) continue;
              const span = next[2] - point[2];
              const t = span > 0 ? Math.max(0, Math.min(1, (z - point[2]) / span)) : 0;
              const px = point[0] + (next[0] - point[0]) * t;
              const py = point[1] + (next[1] - point[1]) * t;
              if (Math.hypot(x - px, y - py, z - (point[2] + span * t)) < 0.5) return true;
            }
          }
          return false;
        };
        for (const intersection of intersectCandidates) {
          // fast time pre-filter: the path's seconds stay inside [head, tail + note size]
          if (intersection.b <= arc.b || intersection.b > arc.tb + 0.5) continue;
          if (!intersects(intersection)) continue;
          const key = `${intersection.id}@${intersection.b.toFixed(4)}`;
          if (intersectReported.has(key)) continue;
          intersectReported.add(key);
          add('arcs', 'warn', intersection.b, [arc.id, intersection.id], 'Arc intersects another object');
        }
      }
      if (!mapCheckProfile) {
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
  }
  if (on('improperChain')) {
    for (const chain of chains) {
      if (!mapCheckProfile) {
        if (chain.tb <= chain.b) add('improperChain', 'info', chain.b, [chain.id], 'Improper chain: tail beat is before or equal to head beat');
        if (chain.sc < 2) add('improperChain', 'info', chain.b, [chain.id], `Improper chain: link count (${String(chain.sc)}) is below 2`);
        if (chain.s <= 0 || chain.s > 1) add('improperChain', 'info', chain.b, [chain.id], `Improper chain: squish factor (${String(chain.s)}) outside (0, 1]`);
      }

      const tailPosition = chain.customData?.tailCoordinates ?? chain.customData?._tailPosition;
      const tail: MapNote = {
        id: chain.id,
        b: chain.tb,
        x: chain.tx,
        y: chain.ty,
        c: chain.c,
        d: chain.d,
        a: 0,
        ...(Array.isArray(tailPosition) && typeof tailPosition[0] === 'number' && typeof tailPosition[1] === 'number'
          ? { customData: { coordinates: [tailPosition[0], tailPosition[1]] } }
          : {}),
      };
      const matchingHead = notes.filter(
        (note) => note.c === chain.c && Math.abs(note.b - chain.b) <= 0.001 && note.x === chain.x && note.y === chain.y,
      );
      const mapCheckAttached = matchingHead.some((head) => {
        const tailDistance = mapCheckDistance(head, tail);
        if (head.d !== 8 && chain.d === head.d) {
          return chain.sc === 1 || (tailDistance > 0.1 && chain.sc > 1 && mapCheckPointsAt(head, tail, 60));
        }
        return head.d === 8 && tailDistance > 0.1 && chain.sc > 1 &&
          mapCheckDirectionDifference(mapCheckPrecalculatedAngle(head), mapCheckPrecalculatedAngle(tail)) < 5;
      });
      if (mapCheckProfile && !mapCheckAttached) {
        add('improperChain', 'error', chain.b, [chain.id], 'Improper chain: no compatible color note is attached to its head');
      }
    }
  }
  if (on('chains') && ss && chains.length > 0) add('chains', 'info', chains[0]!.b, chains.map((chain) => chain.id), `Chains: ${String(chains.length)} — ScoreSaber does not rank maps with chains (BeatLeader does)`);
  if (mapCheckProfile && on('jump')) {
    const beat = notes[0]?.b ?? 0;
    const jumpDistance = mapCheckNjs * (60 / songBpm) * mapCheckHalfJump * 2;
    const reactionTime = sec(mapCheckHalfJump) - sec(0);
    const maxOptimalJumpDistance = 18 * (1 / 1.07) ** mapCheckNjs + 18;
    const declaredNjsUnset = declaredNjs === 0;
    if (declaredNjsUnset) {
      add('jump', 'error', beat, [], 'Unset NJS: MapCheck fallback NJS is in use');
    }
    if (mapCheckNjs > 23) add('jump', 'warn', beat, [], `NJS is too high (${mapCheckNjs.toFixed(2)}); MapCheck recommends 23 or lower`);
    if (mapCheckNjs < 3) add('jump', 'warn', beat, [], `NJS is too low (${mapCheckNjs.toFixed(2)}); timing is less significant below 3`);
    if (jumpDistance > 36) add('jump', 'warn', beat, [], `Very high jump distance (${jumpDistance.toFixed(2)} m)`);
    if (jumpDistance < 18) add('jump', 'warn', beat, [], `Very low jump distance (${jumpDistance.toFixed(2)} m)`);
    if (jumpDistance > maxOptimalJumpDistance) {
      add('jump', 'warn', beat, [], `High jump distance warning (>${maxOptimalJumpDistance.toFixed(2)} m)`);
    }
    if (reactionTime < 0.42) add('jump', 'warn', beat, [], `Very quick reaction time (${ms(reactionTime)})`);
    if (baseMapCheckHalfJump + (input.njsOffset ?? 0) < 0.25) {
      add('jump', 'warn', beat, [], 'Unnecessary negative offset; jump distance is clamped at 0.25 beats');
    }
  }

  // ----- offbeat precision (MapCheck) ----------------------------------------------------------
  if (on('offbeatPrecision')) {
    if (mapCheckProfile) {
      const mapCheckPrecision = (beat: number) =>
        [8, 6].some((precision) => ((beat + 0.001) % (1 / precision)) < 0.01);
      for (const swing of alignedSwings) {
        if (!mapCheckPrecision(swing.first.b)) {
          add('offbeatPrecision', 'warn', swing.first.b, [swing.first.id], `Offbeat precision: note at beat ${swing.first.b.toFixed(4)} is outside 1/8 and 1/6 precision`);
        }
      }
    } else {
      for (const note of notes) {
        if (!isPrecisionBeat(note.b)) add('offbeatPrecision', 'info', note.b, [note.id], `Offbeat precision: note at beat ${note.b.toFixed(4)} is off standard musical snap`);
      }
      for (const bomb of bombs) {
        if (!isPrecisionBeat(bomb.b)) add('offbeatPrecision', 'info', bomb.b, [bomb.id], `Offbeat precision: bomb at beat ${bomb.b.toFixed(4)} is off standard musical snap`);
      }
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
  if (on('excessiveDouble')) {
    const red = new Set(alignedSwings.filter((swing) => swing.color === 0).map((swing) => swing.first.b));
    const blue = new Set(alignedSwings.filter((swing) => swing.color === 1).map((swing) => swing.first.b));
    const max = Math.max(red.size, blue.size);
    const simultaneous = [...red].filter((beat) => blue.has(beat)).length;
    const ratio = max > 0 ? simultaneous / max : 0;
    if (ratio > 0.6) {
      const firstBeat = Math.min(...red, ...blue);
      add('excessiveDouble', 'warn', firstBeat, [], `Excessive doubles (${(ratio * 100).toFixed(1)}%): too many simultaneous doubles in the map`);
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
  const mapCheckEvents = input.events === undefined
    ? null
    : [...input.events].filter((event) => isMapCheckLightType(event.type, input.environment)).sort((a, b) => a.beat - b.beat);
  const isLitEvent = (ev: CheckLightEvent) => ev.value !== 0 && (ev.floatValue ?? 1) > 0.02;
  if (lightEvents !== null && (bl || ss)) {
    if (on('insufficientLight')) {
      const minEvents = Math.max(4, Math.floor(input.songSeconds / 4));
      if (mapCheckProfile) {
        const mapCheckLitEventCount = (mapCheckEvents ?? []).filter((event) => event.value !== 0).length;
        if (mapCheckLitEventCount <= 10) {
          add('insufficientLight', 'warn', notes[0]?.b ?? 0, [], `Insufficient lighting: only ${String(mapCheckLitEventCount)} lit events across ${fmt(input.songSeconds)}`);
        }
      } else if (notes.length > 0 && input.songSeconds >= 20 && lightEvents.length < minEvents) {
        add('insufficientLight', 'warn', notes[0]!.b, [], `Insufficient lighting: only ${String(lightEvents.length)} light events across ${fmt(input.songSeconds)}`);
      }
    }
    if (on('unlitBomb') && bombs.length > 0 && (lightEvents.length > 0 || (mapCheckEvents?.length ?? 0) > 0)) {
      type LightState = { mode: 'off' | 'on' | 'fade'; start: number | null; fadeEnd: number };
      const mapCheckStates = new Map<number, LightState>();
      const mapCheckIntervals: [number, number][] = [];
      const addMapCheckInterval = (start: number | null, end: number) => {
        if (start !== null && end >= start) mapCheckIntervals.push([start, end]);
      };
      for (const event of mapCheckEvents ?? []) {
        const time = sec(event.beat);
        const state = mapCheckStates.get(event.type) ?? { mode: 'off' as const, start: null, fadeEnd: -Infinity };
        const lowBrightness = isMapCheckLowBrightness(event);
        const isFade = [3, 7, 11].includes(event.value);
        const isOnOrFlash = [1, 2, 5, 6, 9, 10].includes(event.value);
        const previousFadeExpired = state.mode === 'fade' && time > state.fadeEnd;
        if (previousFadeExpired) addMapCheckInterval(state.start, state.fadeEnd);
        const activeStart = previousFadeExpired ? time : state.start ?? time;
        if (isFade) {
          mapCheckStates.set(event.type, { mode: 'fade', start: activeStart, fadeEnd: time + 1 });
        } else if (isOnOrFlash) {
          if (lowBrightness) {
            addMapCheckInterval(activeStart, time + 0.25);
            mapCheckStates.set(event.type, { mode: 'off', start: null, fadeEnd: -Infinity });
          } else {
            mapCheckStates.set(event.type, { mode: 'on', start: activeStart, fadeEnd: Infinity });
          }
        } else if (event.value === 0 || lowBrightness) {
          if (state.mode === 'on') addMapCheckInterval(state.start, time + 0.25);
          else if (state.mode === 'fade') continue;
          mapCheckStates.set(event.type, { mode: 'off', start: null, fadeEnd: -Infinity });
        }
      }
      for (const state of mapCheckStates.values()) {
        if (state.mode === 'on') addMapCheckInterval(state.start, Infinity);
        else if (state.mode === 'fade') addMapCheckInterval(state.start, state.fadeEnd);
      }
      mapCheckIntervals.sort((a, b) => a[0] - b[0]);
      const mergedLitIntervals: [number, number][] = [];
      for (const interval of mapCheckIntervals) {
        const last = mergedLitIntervals[mergedLitIntervals.length - 1];
        if (last !== undefined && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
        else mergedLitIntervals.push([...interval]);
      }
      const mapCheckLitAt = (time: number) => {
        let low = 0;
        let high = mergedLitIntervals.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (mergedLitIntervals[mid]![0] <= time) low = mid + 1;
          else high = mid;
        }
        const interval = mergedLitIntervals[low - 1];
        return interval !== undefined && interval[1] > time;
      };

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
        const lumaticUnlit = !mapCheckProfile && lightEvents.length > 0 && !anyLit && tBomb - darkSince > 1.5;
        const mapCheckUnlit =
          mapCheckProfile &&
          mapCheckEvents !== null &&
          mapCheckEvents.length > 0 &&
          !MAPCHECK_V2_ENVIRONMENTS.has(input.environment ?? 'DefaultEnvironment') &&
          !mapCheckLitAt(tBomb - 0.25);
        if (lumaticUnlit || mapCheckUnlit) {
          const text = mapCheckUnlit
            ? 'Unlit bomb: no basic lights were active in the preceding 250 ms'
            : `Unlit bomb: all basic lights have been dark for ${fmt(tBomb - darkSince)}`;
          add('unlitBomb', 'warn', bomb.b, [bomb.id], text);
        }
      }
    }
  }

  // ----- the start and the end ---------------------------------------------------------------
  /** What the player meets: notes, bombs, arcs, chains, walls in the middle lanes. */
  const starts: { b: number; end: number; id: string }[] = [
    ...notes.map((note) => ({ b: note.b, end: note.b, id: note.id })),
    ...bombs.map((bomb) => ({ b: bomb.b, end: bomb.b, id: bomb.id })),
    ...(!mapCheckProfile ? objects.arcs.map((arc) => ({ b: arc.b, end: arc.tb, id: arc.id })) : []),
    ...chains.map((chain) => ({ b: chain.b, end: chain.tb, id: chain.id })),
    ...walls.filter((wall) => wall.w > 0 && wall.x < 3 && wall.x + wall.w > 1).map((wall) => ({ b: wall.b, end: wallEnd(wall), id: wall.id })),
  ];
  if (starts.length > 0) {
    const first = starts.reduce((a, b) => (b.b < a.b ? b : a));
    const last = starts.reduce((a, b) => (b.end > a.end ? b : a));
    const begin = sec(first.b);
    if (mapCheckProfile) {
      if (begin < 1.5) add('hotStart', 'warn', first.b, [first.id], `Hot start: first interactive object at ${fmt(begin)} (1.5 s or more)`);
    } else {
      const hard = ss ? 1.5 : bl ? 1.33 : 0;
      if (begin < hard) add('hotStart', 'error', first.b, [first.id], `Hot start: the first object at ${fmt(begin)} (${ss && bl ? 'SS: from 1.5 s, BL: from 1.33 s' : ss ? 'SS: from 1.5 s' : 'BL: from 1.33 s'})`);
      else if (begin < 2 && bsmgOn) add('hotStart', 'warn', first.b, [first.id], `Hot start: the first object at ${fmt(begin)} — BSMG recommends 2 s or more`);
    }
    const lastSec = sec(last.end);
    const tail = input.songSeconds - lastSec;
    if (mapCheckProfile) {
      if (tail <= 2) {
        add('coldEnd', 'info', last.end, [last.id], `Quick outro: ${fmt(Math.max(0, tail))} after the last interactive object (2 s or more)`);
      }
      const objectEnd = Math.max(
        lastSec,
        ...(input.events ?? []).map((event) => sec(event.beat)),
      );
      const emptyOutro = input.songSeconds - objectEnd;
      if (emptyOutro > 15) {
        add('longOutro', 'info', last.end, [last.id], `Empty outro: ${fmt(emptyOutro)} after the final object or basic event (15 s or more)`);
      }
    } else if ((bl || ss) && tail < 2) {
      add('coldEnd', 'error', last.end, [last.id], `Cold end: ${fmt(Math.max(0, tail))} after the last object (2 s or more is needed)`);
    } else if (ss && tail > 15) {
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

  issues.sort((a, b) => a.beat - b.beat);
  // MapCheck's output collapses consecutive finds of one section at the same time into one
  // chip (its deduplicateTime default): a hidden double shows as a single Vision block.
  // Its parity warning and parity error are separate sections, so the same beat can appear
  // in both — the split follows the text the parity results carry.
  if (mapCheckProfile) {
    const sectionOf = (issue: MapIssue) => {
      if (issue.rule === 'doubleDirectional' && (issue.text === 'Parity error' || issue.text === 'Parity warning')) {
        return `${issue.rule}\u0000${issue.text}`;
      }
      // MapCheck reports the three arc findings as separate sections.
      if (issue.rule === 'arcs') {
        if (issue.text.startsWith('Disconnected arc')) return 'arcs\u0000disconnected';
        if (issue.text.startsWith('Arc intersects')) return 'arcs\u0000intersect';
        return 'arcs\u0000improper';
      }
      return issue.rule;
    };
    const lastBeatBySection = new Map<string, number>();
    const kept: MapIssue[] = [];
    counts.clear();
    for (const issue of issues) {
      const section = sectionOf(issue);
      if (lastBeatBySection.get(section) === issue.beat) continue;
      lastBeatBySection.set(section, issue.beat);
      const count = (counts.get(issue.rule) ?? 0) + 1;
      counts.set(issue.rule, count);
      const limit = countLimits.get(issue.rule) ?? CAP;
      if (count <= limit) kept.push(issue);
    }
    issues.length = 0;
    issues.push(...kept);
  }

  for (const [rule, count] of counts) {
    const limit = countLimits.get(rule) ?? CAP;
    if (count > limit) issues.push({ rule, level: 'info', beat: issues.find((issue) => issue.rule === rule)?.beat ?? 0, ids: [], text: `…and ${String(count - limit)} more`, key: `more:${rule}` });
  }
  // (a key made of what the issue is about, not of the ids, which are new each time the map is read)
  const described = new Map<string, string>();
  for (const kind of ['notes', 'bombs', 'walls', 'arcs', 'chains'] as const) for (const item of objects[kind] as { id: string; b: number; x: number; y: number }[]) described.set(item.id, `${kind[0]!}${item.b.toFixed(3)}:${String(item.x)}:${String(item.y)}`);
  for (const issue of issues) if (issue.key === '') issue.key = `${issue.rule}@${issue.beat.toFixed(3)}#${issue.ids.map((id) => described.get(id) ?? '').sort().join(';')}`;
  return issues;
}
