// SPDX-License-Identifier: GPL-2.0-only
import type { Difficulty } from '../../engine/core/beatmap/types';
import { convertLegacyScoreSaberReplay } from '../../engine/core/replay/legacy-scoresaber';
import { isBeatLeaderReplay, parseBeatLeaderReplay } from '../../engine/core/replay/parse-beatleader';
import { parseScoreSaberReplay } from '../../engine/core/replay/parse-scoresaber';
import { buildReplayScoreTimeline, replayCutScore, replayNoteMaximumScore } from '../../engine/core/replay/scoring';
import type { Replay, ReplayNoteEvent, ReplayPauseEvent, ReplayVector3, ReplayWallEvent } from '../../engine/core/replay/types';
import type { MapBomb, MapNote, MapObjects } from './notes';

export type ReplayOutcomeStatus = 'good' | 'bad' | 'miss' | 'bomb';

export type ReplayProblemKind = 'miss' | 'bad' | 'bomb' | 'wall' | 'underswing' | 'angle' | 'acc';

export interface NoteReplayOutcome {
  /** Matched editor MapNote.id or MapBomb.id (null if no matching object exists in the current map). */
  objectId: string | null;
  kind: 'note' | 'bomb';
  beat: number;
  event: ReplayNoteEvent;
  status: ReplayOutcomeStatus;
  score: number;
  maxScore: number;
  pre: number;
  post: number;
  acc: number;
  /** Signed deviation of cut angle from expected note direction (degrees). */
  angleDeviationDeg: number;
  /** Signed cut timing offset in milliseconds: negative = early, positive = late. */
  timeOffsetMs: number;
  cutDistanceToCenter: number;
  directionOk: boolean;
  saberSpeed: number;
  saberType: number;
  cutPoint: ReplayVector3;
  cutNormal: ReplayVector3;
  saberDirection: ReplayVector3;
  isMiss: boolean;
  isBadCut: boolean;
  isBombHit: boolean;
  isUnderswing: boolean;
  isOffAngle: boolean;
  isLowAcc: boolean;
}

export interface ReplayProblem {
  id: string;
  kind: ReplayProblemKind;
  beat: number;
  time: number;
  objectId: string | null;
  color: number;
  outcome?: NoteReplayOutcome;
  wall?: ReplayWallEvent;
}

export interface ReplaySummary {
  accuracy: number;
  score: number;
  maxScore: number;
  replayNoteCount: number;
  matchedCount: number;
  matchRatio: number;
  goodCuts: number;
  misses: number;
  badCuts: number;
  bombHits: number;
  wallHits: number;
  pauses: number;
  underswings: number;
  offAngles: number;
  lowAccs: number;
  avgPre: number;
  avgPost: number;
  avgAcc: number;
  avgScore: number;
  songName: string;
  mapper: string;
  playerName: string;
  difficultyName: string;
  difficultyMismatch: boolean;
  characteristic: string;
  modifiers: string[];
  songSpeed: number;
  leftHanded: boolean;
  failTime: number;
  durationSec: number;
}

export interface ReplayAnalysis {
  byNoteId: Map<string, NoteReplayOutcome>;
  byBombId: Map<string, NoteReplayOutcome>;
  outcomes: NoteReplayOutcome[];
  problems: ReplayProblem[];
  wallBeats: { beat: number; wall: ReplayWallEvent }[];
  pauseBeats: { beat: number; pause: ReplayPauseEvent }[];
  summary: ReplaySummary;
}

const DIFFICULTY_NAMES: Record<number, string> = {
  1: 'Easy',
  3: 'Normal',
  5: 'Hard',
  7: 'Expert',
  9: 'ExpertPlus',
};

export function difficultyRankToName(rank: number): string {
  return DIFFICULTY_NAMES[rank] ?? `Diff ${String(rank)}`;
}

export function normalizeDifficultyName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/gu, '');
}

/** Parses BeatLeader `.bsor` or ScoreSaber `.dat` (modern or legacy) replay bytes. */
export async function parseReplayBuffer(
  data: Uint8Array,
  difficulty?: Difficulty,
  songBpm?: number,
): Promise<Replay> {
  if (isBeatLeaderReplay(data)) {
    return parseBeatLeaderReplay(data);
  }
  const replay = await parseScoreSaberReplay(data);
  if (replay.legacyScoreSaber !== undefined && !replay.legacyScoreSaber.converted && difficulty !== undefined && songBpm !== undefined && songBpm > 0) {
    convertLegacyScoreSaberReplay(replay, difficulty, songBpm);
  }
  return replay;
}

/**
 * Matches replay note/bomb/wall events to the currently opened editor `MapObjects` and computes
 * mapper-oriented diagnostics (miss, bad cut, pre/post underswing, angle deviation, accuracy).
 */
export function matchReplayToNotes(
  replay: Replay,
  objects: MapObjects,
  beatToSeconds: (beat: number) => number,
  secondsToBeat: (seconds: number) => number,
  expectedDifficulty?: string,
): ReplayAnalysis {
  const byNoteId = new Map<string, NoteReplayOutcome>();
  const byBombId = new Map<string, NoteReplayOutcome>();
  const outcomes: NoteReplayOutcome[] = [];
  const problems: ReplayProblem[] = [];

  const noteEntries = objects.notes
    .map((note) => ({ note, sec: beatToSeconds(note.b) }))
    .sort((a, b) => a.sec - b.sec);
  const bombEntries = objects.bombs
    .map((bomb) => ({ bomb, sec: beatToSeconds(bomb.b) }))
    .sort((a, b) => a.sec - b.sec);

  const usedNotes = new Set<string>();
  const usedBombs = new Set<string>();

  function lowerBound(list: { sec: number }[], target: number): number {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid]?.sec ?? 0) < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function findNoteMatch(event: ReplayNoteEvent, targetSec: number): MapNote | null {
    const start = lowerBound(noteEntries, targetSec - 0.18);
    let bestExact: { note: MapNote; dt: number } | null = null;
    let bestPos: { note: MapNote; dt: number } | null = null;
    let bestColor: { note: MapNote; dt: number } | null = null;

    for (let i = start; i < noteEntries.length; i++) {
      const entry = noteEntries[i]!;
      const dt = entry.sec - targetSec;
      if (dt > 0.18) break;
      if (usedNotes.has(entry.note.id)) continue;
      const absDt = Math.abs(dt);
      const samePos = entry.note.x === event.noteId.lineIndex && entry.note.y === event.noteId.lineLayer;
      const sameColor = entry.note.c === event.noteId.colorType;

      if (samePos && sameColor && absDt <= 0.16) {
        if (bestExact === null || absDt < bestExact.dt) bestExact = { note: entry.note, dt: absDt };
      } else if (samePos && absDt <= 0.06) {
        if (bestPos === null || absDt < bestPos.dt) bestPos = { note: entry.note, dt: absDt };
      } else if (sameColor && absDt <= 0.03) {
        if (bestColor === null || absDt < bestColor.dt) bestColor = { note: entry.note, dt: absDt };
      }
    }
    return (bestExact ?? bestPos ?? bestColor)?.note ?? null;
  }

  function findBombMatch(event: ReplayNoteEvent, targetSec: number): MapBomb | null {
    const start = lowerBound(bombEntries, targetSec - 0.18);
    let best: { bomb: MapBomb; dt: number } | null = null;
    for (let i = start; i < bombEntries.length; i++) {
      const entry = bombEntries[i]!;
      const dt = entry.sec - targetSec;
      if (dt > 0.18) break;
      if (usedBombs.has(entry.bomb.id)) continue;
      const absDt = Math.abs(dt);
      if (entry.bomb.x === event.noteId.lineIndex && entry.bomb.y === event.noteId.lineLayer && absDt <= 0.16) {
        if (best === null || absDt < best.dt) best = { bomb: entry.bomb, dt: absDt };
      }
    }
    return best?.bomb ?? null;
  }

  let matchedCount = 0;
  let replayNoteCount = 0;
  let goodCuts = 0;
  let misses = 0;
  let badCuts = 0;
  let bombHits = 0;
  let underswings = 0;
  let offAngles = 0;
  let lowAccs = 0;
  let preSum = 0;
  let postSum = 0;
  let accSum = 0;
  let scoreSum = 0;
  let standardGoodCount = 0;

  let problemSeq = 0;

  for (const event of replay.notes) {
    if (event.eventType < 1 || event.eventType > 4) continue;
    const isBomb = event.eventType === 4;
    if (!isBomb) replayNoteCount++;

    const targetSec = event.noteId.time > 0 ? event.noteId.time : event.time;
    const status: ReplayOutcomeStatus =
      event.eventType === 1 ? 'good' : event.eventType === 2 ? 'bad' : event.eventType === 3 ? 'miss' : 'bomb';

    let matchedNote: MapNote | null = null;
    let matchedBomb: MapBomb | null = null;
    if (isBomb) {
      matchedBomb = findBombMatch(event, targetSec);
      if (matchedBomb !== null) usedBombs.add(matchedBomb.id);
    } else {
      matchedNote = findNoteMatch(event, targetSec);
      if (matchedNote !== null) {
        usedNotes.add(matchedNote.id);
        matchedCount++;
      }
    }

    const cutScore = replayCutScore(event);
    const maxScore = isBomb ? 0 : replayNoteMaximumScore(event);
    const pre = cutScore?.before ?? 0;
    const post = cutScore?.after ?? 0;
    const acc = cutScore?.accuracy ?? 0;
    const score = cutScore?.total ?? 0;

    // BeatLeader timeDeviation = spawnTime - eventTime (positive when cut early); invert so negative = early, positive = late
    const rawTimeDev = event.timeDeviation ?? (event.noteId.time > 0 ? event.noteId.time - event.time : 0);
    const timeOffsetMs = -rawTimeDev * 1000;
    const angleDeviationDeg = Number.isFinite(event.cutDirectionDeviation) ? event.cutDirectionDeviation : 0;

    const noteCutDir = matchedNote?.d ?? event.noteId.cutDirection;
    const isStandardScoringNote = maxScore >= 100;

    const isMiss = status === 'miss';
    const isBadCut = status === 'bad';
    const isBombHit = status === 'bomb';
    const isUnderswing = status === 'good' && isStandardScoringNote && (pre < 63 || post < 27);
    const isOffAngle = status === 'good' && noteCutDir !== 8 && Math.abs(angleDeviationDeg) >= 25;
    const isLowAcc = status === 'good' && isStandardScoringNote && acc <= 8;

    if (status === 'good') {
      goodCuts++;
      if (isStandardScoringNote) {
        preSum += pre;
        postSum += post;
        accSum += acc;
        scoreSum += score;
        standardGoodCount++;
      }
    } else if (isMiss) misses++;
    else if (isBadCut) badCuts++;
    else if (isBombHit) bombHits++;

    if (isUnderswing) underswings++;
    if (isOffAngle) offAngles++;
    if (isLowAcc) lowAccs++;

    const beat = matchedNote?.b ?? matchedBomb?.b ?? secondsToBeat(targetSec);
    const outcome: NoteReplayOutcome = {
      objectId: matchedNote?.id ?? matchedBomb?.id ?? null,
      kind: isBomb ? 'bomb' : 'note',
      beat,
      event,
      status,
      score,
      maxScore,
      pre,
      post,
      acc,
      angleDeviationDeg,
      timeOffsetMs,
      cutDistanceToCenter: event.cutDistanceToCenter,
      directionOk: event.directionOk,
      saberSpeed: event.saberSpeed,
      saberType: event.saberType,
      cutPoint: event.cutPoint,
      cutNormal: event.cutNormal,
      saberDirection: event.saberDirection,
      isMiss,
      isBadCut,
      isBombHit,
      isUnderswing,
      isOffAngle,
      isLowAcc,
    };
    outcomes.push(outcome);
    if (matchedNote !== null) byNoteId.set(matchedNote.id, outcome);
    if (matchedBomb !== null) byBombId.set(matchedBomb.id, outcome);

    let problemKind: ReplayProblemKind | null = null;
    if (isMiss) problemKind = 'miss';
    else if (isBadCut) problemKind = 'bad';
    else if (isBombHit) problemKind = 'bomb';
    else if (isOffAngle) problemKind = 'angle';
    else if (isUnderswing) problemKind = 'underswing';
    else if (isLowAcc) problemKind = 'acc';

    if (problemKind !== null) {
      problems.push({
        id: `rp-${String(++problemSeq)}`,
        kind: problemKind,
        beat,
        time: event.time,
        objectId: outcome.objectId,
        color: isBomb ? 3 : (matchedNote?.c ?? event.noteId.colorType),
        outcome,
      });
    }
  }

  const wallBeats = replay.walls.map((wall) => ({
    beat: secondsToBeat(wall.time),
    wall,
  }));
  for (const entry of wallBeats) {
    problems.push({
      id: `rp-${String(++problemSeq)}`,
      kind: 'wall',
      beat: entry.beat,
      time: entry.wall.time,
      objectId: null,
      color: -1,
      wall: entry.wall,
    });
  }

  const pauseBeats = replay.pauses.map((pause) => ({
    beat: secondsToBeat(pause.time),
    pause,
  }));

  problems.sort((a, b) => a.beat - b.beat || a.time - b.time);

  const timeline = buildReplayScoreTimeline(replay);
  const difficultyName = difficultyRankToName(replay.metadata.difficulty);
  const difficultyMismatch =
    expectedDifficulty !== undefined &&
    expectedDifficulty.trim() !== '' &&
    normalizeDifficultyName(expectedDifficulty) !== normalizeDifficultyName(difficultyName);

  const durationSec = Math.max(
    replay.poses.at(-1)?.time ?? 0,
    replay.notes.at(-1)?.time ?? 0,
    replay.scores.at(-1)?.time ?? 0,
  );

  const summary: ReplaySummary = {
    accuracy: timeline.final.accuracy,
    score: timeline.final.score,
    maxScore: timeline.final.maximumScore,
    replayNoteCount,
    matchedCount,
    matchRatio: replayNoteCount === 0 ? 1 : matchedCount / replayNoteCount,
    goodCuts,
    misses,
    badCuts,
    bombHits,
    wallHits: replay.walls.length,
    pauses: replay.pauses.length,
    underswings,
    offAngles,
    lowAccs,
    avgPre: standardGoodCount === 0 ? 0 : preSum / standardGoodCount,
    avgPost: standardGoodCount === 0 ? 0 : postSum / standardGoodCount,
    avgAcc: standardGoodCount === 0 ? 0 : accSum / standardGoodCount,
    avgScore: standardGoodCount === 0 ? 0 : scoreSum / standardGoodCount,
    songName: replay.metadata.songName ?? '',
    mapper: replay.metadata.mapper ?? '',
    playerName: replay.metadata.player?.name ?? '',
    difficultyName,
    difficultyMismatch,
    characteristic: replay.metadata.characteristic,
    modifiers: replay.metadata.modifiers,
    songSpeed: replay.metadata.songSpeed ?? 1,
    leftHanded: replay.metadata.leftHanded,
    failTime: replay.metadata.failTime,
    durationSec,
  };

  return {
    byNoteId,
    byBombId,
    outcomes,
    problems,
    wallBeats,
    pauseBeats,
    summary,
  };
}
