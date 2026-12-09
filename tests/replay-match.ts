import { BEATLEADER_REPLAY_MAGIC } from '../src/engine/core/replay/parse-beatleader';
import { matchReplayToNotes, parseReplayBuffer } from '../src/editor/notes/replay-match';
import { describeReplayFilename } from '../src/editor/map/replay-dialog';
import type { MapObjects } from '../src/editor/notes/notes';

/**
 * Playtest replay parsing (BSOR), note matching, cut telemetry diagnostics, and filename metadata.
 *
 * bun run tests/replay-match.ts
 */

let checks = 0;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, detail ?? '');
  }
};

class BsorBuilder {
  private readonly chunks: Uint8Array[] = [];

  byte(v: number) {
    this.chunks.push(Uint8Array.of(v & 0xff));
  }
  bool(v: boolean) {
    this.byte(v ? 1 : 0);
  }
  int32(v: number) {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setInt32(0, v, true);
    this.chunks.push(new Uint8Array(buf));
  }
  float32(v: number) {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, v, true);
    this.chunks.push(new Uint8Array(buf));
  }
  vec3(x: number, y: number, z: number) {
    this.float32(x);
    this.float32(y);
    this.float32(z);
  }
  quat(x: number, y: number, z: number, w: number) {
    this.vec3(x, y, z);
    this.float32(w);
  }
  string(text: string) {
    const encoded = new TextEncoder().encode(text);
    this.int32(encoded.byteLength);
    this.chunks.push(encoded);
  }
  build(): Uint8Array {
    const total = this.chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
}

function encodeNoteId(scoringType: number, lineIndex: number, lineLayer: number, colorType: number, cutDirection: number) {
  return scoringType * 10_000 + lineIndex * 1_000 + lineLayer * 100 + colorType * 10 + cutDirection;
}

function buildSyntheticBsor(): Uint8Array {
  const b = new BsorBuilder();
  b.int32(BEATLEADER_REPLAY_MAGIC);
  b.byte(1);

  // Section 0: info
  b.byte(0);
  b.string('0.8.64');
  b.string('1.37.0');
  b.string('1700000000');
  b.string('76561198298922006');
  b.string('MapperPlayer');
  b.string('oculus');
  b.string('Oculus');
  b.string('Quest 3');
  b.string('Touch');
  b.string('ABCDEF0123456789ABCDEF0123456789ABCDEF01');
  b.string('Test Song Title');
  b.string('TestMapper');
  b.string('ExpertPlus');
  b.int32(500);
  b.string('Standard');
  b.string('DefaultEnvironment');
  b.string('');
  b.float32(20);
  b.bool(false);
  b.float32(1.75);
  b.float32(0);
  b.float32(0);
  b.float32(1);

  // Section 1: poses (2 frames)
  b.byte(1);
  b.int32(2);
  for (const t of [0, 3]) {
    b.float32(t);
    b.int32(90);
    b.vec3(0, 1.7, 0);
    b.quat(0, 0, 0, 1);
    b.vec3(-0.3, 1.1, 0.4);
    b.quat(0, 0, 0, 1);
    b.vec3(0.3, 1.1, 0.4);
    b.quat(0, 0, 0, 1);
  }

  // Section 2: notes (5 events at 120 BPM => 0.5s/beat: beats 2, 3, 4, 5, 6 => times 1.0, 1.5, 2.0, 2.5, 3.0)
  b.byte(2);
  b.int32(5);

  // 1) Good full-swing cut on beat 2 (1.0s), x=1, y=0, red, down
  b.int32(encodeNoteId(3, 1, 0, 0, 1));
  b.float32(0.985); // eventTime (15ms early)
  b.float32(1.0); // spawnTime
  b.int32(0); // good
  b.bool(true);
  b.bool(true);
  b.bool(true);
  b.bool(false);
  b.float32(24);
  b.vec3(0, -1, 0);
  b.int32(0);
  b.float32(0.015); // timeDeviation (+15ms early)
  b.float32(-4.5); // cutDirectionDeviation
  b.vec3(-0.3, 0.85, 0.5);
  b.vec3(1, 0, 0);
  b.float32(0.02); // near center -> acc 14
  b.float32(0);
  b.float32(1.05); // pre 70
  b.float32(1.02); // post 30

  // 2) Good underswing + off-angle on beat 3 (1.5s), x=2, y=1, blue, up
  b.int32(encodeNoteId(3, 2, 1, 1, 0));
  b.float32(1.525); // eventTime (25ms late)
  b.float32(1.5);
  b.int32(0); // good
  b.bool(true);
  b.bool(true);
  b.bool(true);
  b.bool(false);
  b.float32(18);
  b.vec3(0.5, 0.866, 0);
  b.int32(1);
  b.float32(-0.025); // late
  b.float32(31.2); // >= 25° off-angle
  b.vec3(0.3, 1.4, 0.5);
  b.vec3(-0.866, 0.5, 0);
  b.float32(0.06);
  b.float32(0);
  b.float32(0.8); // pre 56 (< 63 underswing)
  b.float32(0.75); // post 22 (< 27 underswing)

  // 3) Bad cut on beat 4 (2.0s), x=0, y=2, red, up
  b.int32(encodeNoteId(3, 0, 2, 0, 0));
  b.float32(2.03);
  b.float32(2.0);
  b.int32(1); // bad cut
  b.bool(true);
  b.bool(false); // wrong direction
  b.bool(true);
  b.bool(false);
  b.float32(28);
  b.vec3(0, -1, 0);
  b.int32(0);
  b.float32(-0.03);
  b.float32(165);
  b.vec3(-0.9, 1.9, 0.4);
  b.vec3(1, 0, 0);
  b.float32(0.1);
  b.float32(0);
  b.float32(0.3);
  b.float32(0.4);

  // 4) Miss on beat 5 (2.5s), x=3, y=0, blue, down
  b.int32(encodeNoteId(3, 3, 0, 1, 1));
  b.float32(2.62);
  b.float32(2.5);
  b.int32(2); // miss

  // 5) Bomb hit on beat 6 (3.0s), x=1, y=1
  b.int32(encodeNoteId(2, 1, 1, 3, 0));
  b.float32(3.01);
  b.float32(3.0);
  b.int32(3); // bomb

  // Section 3: walls (1 wall hit at 3.5s => beat 7)
  b.byte(3);
  b.int32(1);
  b.int32(101); // lineIndex=1, type=0, width=1
  b.float32(0.35);
  b.float32(3.5);
  b.float32(3.5);

  return b.build();
}

async function main() {
  const bytes = buildSyntheticBsor();
  const replay = await parseReplayBuffer(bytes);
  check('BSOR songName preserved', replay.metadata.songName === 'Test Song Title', replay.metadata.songName);
  check('BSOR mapper preserved', replay.metadata.mapper === 'TestMapper', replay.metadata.mapper);
  check('BSOR difficulty rank ExpertPlus = 9', replay.metadata.difficulty === 9, replay.metadata.difficulty);
  check('BSOR parsed 5 notes & 1 wall', replay.notes.length === 5 && replay.walls.length === 1);

  const objects: MapObjects = {
    notes: [
      { id: 'n1', b: 2, x: 1, y: 0, c: 0, d: 1, a: 0 },
      { id: 'n2', b: 3, x: 2, y: 1, c: 1, d: 0, a: 0 },
      { id: 'n3', b: 4, x: 0, y: 2, c: 0, d: 0, a: 0 },
      { id: 'n4', b: 5, x: 3, y: 0, c: 1, d: 1, a: 0 },
    ],
    bombs: [{ id: 'b1', b: 6, x: 1, y: 1 }],
    walls: [],
    arcs: [],
    chains: [],
  };

  const beatToSec = (beat: number) => beat * 0.5;
  const secToBeat = (sec: number) => sec * 2;
  const analysis = matchReplayToNotes(replay, objects, beatToSec, secToBeat, 'ExpertPlus');

  check('all 4 notes matched', analysis.summary.matchedCount === 4 && analysis.summary.matchRatio === 1, analysis.summary);
  check('no difficulty mismatch on ExpertPlus', analysis.summary.difficultyMismatch === false);

  const o1 = analysis.byNoteId.get('n1');
  check('n1 good cut telemetry', o1?.status === 'good' && o1.pre === 70 && o1.post === 30 && o1.acc === 14 && o1.score === 114, o1);
  check('n1 early timing negative ms', o1 !== undefined && Math.round(o1.timeOffsetMs) === -15, o1?.timeOffsetMs);
  check('n1 not flagged as problem', o1 !== undefined && !o1.isUnderswing && !o1.isOffAngle);

  const o2 = analysis.byNoteId.get('n2');
  check('n2 flagged underswing and off-angle', o2 !== undefined && o2.isUnderswing && o2.isOffAngle && Math.round(o2.angleDeviationDeg) === 31, o2);
  check('n2 late timing positive ms', o2 !== undefined && Math.round(o2.timeOffsetMs) === 25, o2?.timeOffsetMs);

  const o3 = analysis.byNoteId.get('n3');
  check('n3 bad cut with directionOk=false and cutNormal', o3 !== undefined && o3.isBadCut && !o3.directionOk && o3.cutNormal.x === 1, o3);

  const o4 = analysis.byNoteId.get('n4');
  check('n4 miss', o4 !== undefined && o4.isMiss, o4);

  const ob1 = analysis.byBombId.get('b1');
  check('b1 bomb hit matched', ob1 !== undefined && ob1.isBombHit, ob1);

  check('wall hit recorded at beat 7', analysis.wallBeats.length === 1 && analysis.wallBeats[0]?.beat === 7, analysis.wallBeats);
  check(
    'problems sorted chronologically (n2, n3, n4, b1, wall)',
    analysis.problems.length === 5 &&
      analysis.problems.map((p) => p.kind).join(',') === 'angle,bad,miss,bomb,wall',
    analysis.problems.map((p) => p.kind),
  );

  const mismatch = matchReplayToNotes(replay, objects, beatToSec, secToBeat, 'Hard');
  check('difficulty mismatch flagged when ExpertPlus replay opened on Hard', mismatch.summary.difficultyMismatch === true);

  // Filename metadata parsing (real Quest BeatLeader format)
  const parsed = describeReplayFilename(
    '76561198298922006-practice-Messages from the stars-ExpertPlus-Standard-1C24BBF68ABDEAE0CEB434E66A0039DF59105035 WIP.bsor',
    'Messages From The Stars',
  );
  check(
    'Quest WIP practice filename parsed & matched',
    parsed.song === 'Messages from the stars' &&
      parsed.difficulty === 'ExpertPlus' &&
      parsed.tag === 'practice' &&
      parsed.matchesCurrentMap === true,
    parsed,
  );

  const parsed2 = describeReplayFilename(
    '76561198298922006-exit-September-ExpertPlus-Standard-04540C37DC4924FC53D92B9FD940D1DE90152196.bsor',
    'Other Song',
  );
  check(
    'Quest exit filename parsed & non-matching map false',
    parsed2.song === 'September' && parsed2.difficulty === 'ExpertPlus' && parsed2.tag === 'exit' && parsed2.matchesCurrentMap === false,
    parsed2,
  );

  console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
