import { checkMap, CHECK_RULES, type CheckLightEvent, type CheckSource, type DetectedBeatGrid } from '../src/editor/checks';
import { cardNeedsChroma, EFFECTS } from '../src/editor/effect-cards';
import { effectNeedsChroma, generateEffect, type Effect, type EffectItem } from '../src/editor/effects';
import { findAttachedArcs, syncAttachedArcs, type MapArc, type MapObjects } from '../src/editor/notes';

/**
 * The map checker: each rule caught on a small made-up pattern, false positives fixed, and left quiet on a clean map.
 *
 * npx tsx tests/checks.ts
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
let id = 0;
const n = (b: number, x: number, y: number, c: number, d: number, a = 0) => ({ id: `n${String(id++)}`, b, x, y, c, d, a });
const bomb = (b: number, x: number, y: number) => ({ id: `b${String(id++)}`, b, x, y });
const wall = (b: number, x: number, y: number, d: number, w: number, h: number) => ({ id: `w${String(id++)}`, b, x, y, d, w, h });
const chain = (b: number, x: number, y: number, c: number, d: number, tb: number, tx: number, ty: number, sc = 4, s = 1) => ({
  id: `ch${String(id++)}`,
  b,
  x,
  y,
  c,
  d,
  tb,
  tx,
  ty,
  sc,
  s,
});
const map = (part: Partial<MapObjects>): MapObjects => ({ notes: [], bombs: [], walls: [], arcs: [], chains: [], ...part });
// 120 BPM: a beat is half a second
const run = (
  part: Partial<MapObjects>,
  songSeconds = 130,
  extra?: { standards?: CheckSource[]; halfJump?: number; events?: CheckLightEvent[]; detectedGrid?: DetectedBeatGrid | null; songBpm?: number; bpmChangeBeats?: number[]; seconds?: (beat: number) => number },
) => checkMap({ objects: map(part), seconds: extra?.seconds ?? ((beat) => beat / 2), songSeconds, difficulty: 'Expert', ...extra });
const rules = (
  part: Partial<MapObjects>,
  songSeconds?: number,
  extra?: { standards?: CheckSource[]; halfJump?: number; events?: CheckLightEvent[]; detectedGrid?: DetectedBeatGrid | null; songBpm?: number; bpmChangeBeats?: number[]; seconds?: (beat: number) => number },
) => new Set(run(part, songSeconds, extra).map((issue) => issue.rule));
/** Notes enough to fill the map (from beat 8 to 200, down/up alternating) — no issue of their own;
 *  the patterns tried go after them (from beat 210). */
const filler = () => {
  const out = [];
  for (let b = 8; b <= 200; b += 2) {
    if (b % 4 === 0) out.push(n(b, 1, 0, 0, b % 8 === 0 ? 1 : 0));
    else out.push(n(b, 2, 0, 1, b % 8 === 2 ? 1 : 0));
  }
  return out;
};

check('rules have names', CHECK_RULES.every((rule) => rule.name.length > 0));
const clean = rules({ notes: filler() }, 110);
check('clean map', clean.size === 0, [...clean]);
check('stacked', rules({ notes: [...filler(), n(210.5, 0, 0, 0, 1), n(210.5, 0, 0, 1, 1)] }).has('stacked'));
check('handclap', rules({ notes: [...filler(), n(211, 1, 1, 0, 3), n(211, 2, 1, 1, 2)] }).has('handclap'));
check('parallel', rules({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211, 1, 2, 0, 1)] }).has('parallel'));
check('stack ok', !rules({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211, 0, 1, 0, 1)] }).has('parallel'));
check('same swing angle', rules({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211, 0, 1, 0, 0)] }).has('sameSwingAngle'));
const preSwingIssues = run({ notes: [...filler(), n(211, 1, 1, 0, 1), n(211, 1, 2, 1, 8)] }).filter((issue) => issue.rule === 'preSwing');
check('pre swing', preSwingIssues.length === 1 && preSwingIssues[0]!.text.includes('blue note') && preSwingIssues[0]!.text.includes('red note'), preSwingIssues);
check('double directional', rules({ notes: [...filler(), n(211, 0, 0, 0, 1), n(211.5, 0, 0, 0, 1)] }).has('doubleDirectional'));
check('bomb reset', !run({ notes: [...filler(), n(211, 0, 0, 0, 1), n(212.5, 0, 0, 0, 1)], bombs: [bomb(211.75, 0, 2)] }).some((issue) => issue.rule === 'doubleDirectional' && issue.beat === 212.5));
check('far DD warns', run({ notes: [...filler(), n(211, 0, 0, 0, 1), n(214, 0, 0, 0, 1)] }).some((issue) => issue.rule === 'doubleDirectional' && issue.beat === 214 && issue.level === 'warn'));
check('close DD errs', run({ notes: [...filler(), n(211, 0, 0, 0, 1), n(211.5, 0, 0, 0, 1)] }).some((issue) => issue.rule === 'doubleDirectional' && issue.beat === 211.5 && issue.level === 'error'));
check('vision block', rules({ notes: [...filler(), n(211, 1, 1, 0, 1), n(211.25, 0, 0, 1, 1)] }).has('visionBlock'));
check('vision block: the other half free', !rules({ notes: [...filler(), n(211, 1, 1, 0, 1), n(211.25, 3, 0, 1, 1)] }).has('visionBlock'));
check('vision block: the right one hides the right half', rules({ notes: [...filler(), n(211, 2, 1, 1, 1), n(211.25, 3, 0, 1, 1)] }).has('visionBlock'));
check('angle offset', rules({ notes: [...filler(), n(211, 0, 0, 0, 1, 15)] }).has('angleOffset'));
check('hammer hit', rules({ notes: [...filler(), n(211, 0, 1, 0, 1)], bombs: [bomb(211, 0, 0)] }).has('hammerHit'));
check('bomb spacing', rules({ notes: filler(), bombs: [bomb(211, 0, 2), bomb(211.02, 0, 2)] }).has('bombSpacing'));
check('in wall', rules({ notes: [...filler(), n(221, 3, 0, 1, 1)], walls: [wall(220, 3, 0, 4, 1, 5)] }).has('inWall'));
check('wall short', rules({ notes: filler(), walls: [wall(220, 0, 0, 0.01, 1, 5)] }).has('wallShape'));
check('danger dash', rules({ notes: filler(), walls: [wall(220, 1, 0, 2, 2, 5)] }).has('dangerDash'));
check('crouch fine', !rules({ notes: filler(), walls: [wall(220, 0, 2, 2, 4, 3)] }).has('dangerDash'));
check('rapid dodge', rules({ notes: filler(), walls: [wall(220, 1, 0, 0.3, 1, 5), wall(220.5, 2, 0, 0.3, 1, 5), wall(221, 1, 0, 0.3, 1, 5), wall(221.5, 2, 0, 0.3, 1, 5)] }).has('rapidDodge'));
check('hot start', rules({ notes: [n(1, 0, 0, 0, 1), ...filler()] }).has('hotStart'));
check('cold end', rules({ notes: filler() }, 101).has('coldEnd'));
check('short map', rules({ notes: [n(8, 1, 0, 0, 1), n(20, 1, 0, 0, 0)] }).has('mapLength'));
// a fast stream: one hand every 0.08 s for 4 s (375 BPM)
const fast = [];
for (let t = 105; t < 109; t += 0.08) fast.push(n(t * 2, 0, 0, 0, Math.round(t / 0.08) % 2));
check('fast stream', rules({ notes: [...filler(), ...fast] }).has('fastStream'));
check('switched off', !checkMap({ objects: map({ notes: [n(1, 0, 0, 0, 1), ...filler()] }), seconds: (beat) => beat / 2, songSeconds: 120, disabled: ['hotStart'] }).some((issue) => issue.rule === 'hotStart'));

check('DD by parity', run({ notes: [...filler(), n(211, 0, 0, 0, 6), n(212, 1, 0, 0, 7)] }).some((issue) => issue.rule === 'doubleDirectional' && issue.beat === 212));
check('cross', rules({ notes: [...filler(), n(211, 2, 1, 0, 2), n(211, 1, 1, 1, 3)] }).has('cross'));
check('visual clutter', rules({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211, 0, 1, 0, 8)] }).has('visualClutter'));
const sky = [];
for (let k = 0; k < 9; k++) sky.push(n(211 + k, 0, 2, 0, k % 2));
check('sky stream', rules({ notes: [...filler(), ...sky] }).has('skyStream'));
const donut = [];
for (let x = 0; x < 4; x++) for (let y = 0; y < 3; y++) if (!(x === 1 && y === 1)) donut.push(bomb(211, x, y));
check('bomb wall', rules({ notes: filler(), bombs: donut }).has('bombWall'));
check('detached walls', rules({ notes: filler(), walls: [wall(205, 0, 0, 1, 1, 5), wall(205, 1, 0, 1, 1, 5)] }).has('detachedWalls'));
check('keys stable', run({ notes: [n(1, 0, 0, 0, 1), ...filler()] })[0]!.key === run({ notes: [n(1, 0, 0, 0, 1), ...filler()] })[0]!.key);

// ----- False-positive fixes -----
check('FP fixed: center top-row down double is NOT wideInward', !rules({ notes: [...filler(), n(211, 1, 2, 0, 1), n(211, 2, 2, 1, 1)] }).has('wideInward'));
check('outer top-row down double IS wideInward', rules({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211, 3, 2, 1, 1)] }).has('wideInward'));
check('FP fixed: side framing wall extending past x<0 or x+w>4 is NOT bad wallShape', !rules({ notes: filler(), walls: [wall(215, -1, 0, 2, 2, 5), wall(215, 3, 0, 2, 2, 5)] }).has('wallShape'));
check('FP fixed: long pause (>=2s) resets hand parity (no DD)', !rules({ notes: [...filler(), n(211, 0, 0, 0, 1), n(216, 0, 0, 0, 1)] }).has('doubleDirectional'));
check('FP fixed: chain flips parity between opposite notes (no DD)', !rules({ notes: [...filler(), n(211, 0, 0, 0, 0), n(213, 0, 0, 0, 0)], chains: [chain(212, 0, 0, 0, 1, 212.25, 0, 0)] }).has('doubleDirectional'));
check('FP fixed: VB exempts <75ms quick notes', !rules({ notes: [...filler(), n(211, 1, 1, 0, 1), n(211.1, 0, 0, 1, 1)] }).has('visionBlock'));
check('FP fixed: VB capped at 750ms even with huge halfJump', !rules({ notes: [...filler(), n(211, 1, 1, 0, 1), n(213, 0, 0, 1, 1)] }, 130, { halfJump: 4 }).has('visionBlock'));
check('FP fixed: uncrossing hands on different rows is NOT cross error', !rules({ notes: [...filler(), n(211, 2, 2, 0, 2), n(211, 1, 0, 1, 3)] }).has('cross'));
check('FP fixed: rapidCrossover ignores staying on other side (x=3 -> x=2)', !rules({ notes: [...filler(), n(211, 3, 0, 0, 1), n(211.5, 2, 0, 0, 0)] }).has('rapidCrossover'));
check('rapidCrossover catches returning to own side (x=3 -> x=1)', rules({ notes: [...filler(), n(211, 3, 0, 0, 1), n(211.5, 1, 0, 0, 0)] }).has('rapidCrossover'));
check('FP fixed: aligned arrow+dot stack is info (not warn)', run({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211, 0, 1, 0, 8)] }).find((issue) => issue.rule === 'visualClutter')?.level === 'info');
check('FP fixed: fmt uses "s" not "from"', run({ notes: [n(1, 0, 0, 0, 1), ...filler()] }).some((issue) => issue.rule === 'hotStart' && issue.text.includes('0.50 s') && !issue.text.includes('0.50 from')));
check('FP fixed: standards gating skips coldEnd/longOutro/mapLength when only BSMG', !rules({ notes: [n(8, 1, 0, 0, 1), n(20, 1, 0, 0, 0)] }, 11, { standards: ['BSMG'] }).has('coldEnd'));

// ----- New MapCheck / BSMG / BL / SS rules -----
check('hitboxInline', rules({ notes: [...filler(), n(211, 1, 0, 0, 1), n(211.2, 1, 0, 1, 0)] }).has('hitboxInline'));
check('hitboxStaircase', rules({ notes: [...filler(), n(211, 1, 1, 0, 1), n(211.2, 2, 0, 1, 0)] }).has('hitboxStaircase'));
check('shradoAngle', rules({ notes: [...filler(), n(211, 0, 0, 0, 1), n(211.5, 2, 1, 0, 5)] }).has('shradoAngle'));
check('inlineSharpAngle', rules({ notes: [...filler(), n(211, 1, 0, 0, 1), n(211.375, 1, 0, 0, 3)] }).has('inlineSharpAngle'));
check('varyingSwingSpeed', rules({ notes: [...filler(), n(211, 0, 0, 0, 1), n(211.25, 0, 0, 0, 0), n(211.75, 0, 0, 0, 1)] }).has('varyingSwingSpeed'));
check('slowSlider', rules({ notes: [...filler(), n(211, 0, 2, 0, 1), n(211.25, 0, 1, 0, 1)] }).has('slowSlider'));
check('offbeatPrecision catches odd fraction', rules({ notes: [...filler(), n(211.137, 0, 0, 0, 1)] }).has('offbeatPrecision'));
check('offbeatPrecision allows 1/3 triplet', !rules({ notes: [...filler(), n(211 + 1 / 3, 0, 0, 0, 1)] }).has('offbeatPrecision'));
check('centerWallRecovery', rules({ notes: filler(), walls: [wall(215, 1, 0, 0.5, 1, 5), wall(215.75, 2, 0, 0.5, 1, 5)] }).has('centerWallRecovery'));
check('improperChain catches bad link count as info', run({ notes: filler(), chains: [chain(211, 0, 0, 0, 1, 211.5, 0, 0, 1, 1)] }).some((i) => i.rule === 'improperChain' && i.level === 'info'));
check('FP fixed: valid v3 chain on head note is NOT improperChain', !rules({ notes: [...filler(), n(211, 0, 0, 0, 1)], chains: [chain(211, 0, 0, 0, 1, 211.5, 0, 0, 4, 1)] }).has('improperChain'));
check('handclap catches diagonal inward clash (↗ + ↖)', rules({ notes: [...filler(), n(211, 1, 2, 0, 5), n(211, 2, 2, 1, 4)] }).has('handclap'));
check('handclap catches adjacent outward clash (↖ + ↗)', rules({ notes: [...filler(), n(211, 1, 0, 0, 4), n(211, 2, 0, 1, 5)] }).has('handclap'));
check('preSwing catches 2-cell hitbox path (blue ← behind red)', rules({ notes: [...filler(), n(211, 2, 0, 0, 0), n(211, 0, 0, 1, 2)] }).has('preSwing'));
check('FP fixed: horizontal -> 135° diagonal is NOT doubleDirectional', !rules({ notes: [...filler(), n(211, 1, 0, 0, 1), n(212, 2, 1, 0, 3), n(214, 1, 0, 0, 4)] }).has('doubleDirectional'));
check('excessiveDouble flags map with >45% doubles', rules({ notes: Array.from({ length: 24 }, (_, k) => [n(8 + k * 2, 1, 0, 0, k % 2), n(8 + k * 2, 2, 0, 1, k % 2)]).flat() }, 110).has('excessiveDouble'));
check('vision block catches center bomb', rules({ notes: [...filler(), n(211.25, 0, 0, 0, 1)], bombs: [bomb(211, 1, 1)] }).has('visionBlock'));
check('unlitBomb catches bomb in prolonged dark', rules({ notes: filler(), bombs: [bomb(20, 0, 0)] }, 110, { events: [{ beat: 2, type: 0, value: 1 }, { beat: 4, type: 0, value: 0 }] }).has('unlitBomb'));
check('insufficientLight catches empty lightshow', rules({ notes: filler() }, 110, { events: [] }).has('insufficientLight'));
check('longOutro suppressed when lights active near end', !rules({ notes: filler() }, 130, { events: [{ beat: 240, type: 0, value: 1 }] }).has('longOutro'));

// ----- Measured beat-grid sync (beatSync) & anti-false-positive guards -----
const grid120: DetectedBeatGrid = { bpm: 120, firstBeat: 0, confidence: 0.92, steadyRanges: [[0, 120]] };
check('beatSync quiet on clean constant-BPM map', !rules({ notes: filler() }, 110, { detectedGrid: grid120, songBpm: 120 }).has('beatSync'));
// 20ms constant detector bias on an aligned constant-BPM map must NOT false-positive
check(
  'beatSync quiet on tiny constant detector offset (20ms)',
  !rules({ notes: filler() }, 110, { detectedGrid: { bpm: 120, firstBeat: 0.02, confidence: 0.92, steadyRanges: [[0, 120]] }, songBpm: 120 }).has('beatSync'),
);
// Fast 1/8 stream on 120 BPM (every 0.125 beats = 62.5 ms) must NOT false-positive
const eighthStream = [];
for (let k = 0; k < 12; k++) eighthStream.push(n(210 + k * 0.125, k % 2, 0, k % 2, k % 2));
check('beatSync quiet on fast 1/8 stream', !rules({ notes: [...filler(), ...eighthStream] }, 130, { detectedGrid: grid120, songBpm: 120 }).has('beatSync'));
// Real 1/3 triplets on 120 BPM must NOT false-positive
const triplets = [];
for (let k = 0; k < 9; k++) triplets.push(n(210 + k / 3, k % 2, 0, k % 2, k % 2));
check('beatSync quiet on real 1/3 triplets', !rules({ notes: [...filler(), ...triplets] }, 130, { detectedGrid: grid120, songBpm: 120 }).has('beatSync'));
// Isolated single off-grid grace note must NOT trigger cluster
check('beatSync quiet on single isolated off-grid note', !rules({ notes: [...filler(), n(211.13, 0, 0, 0, 1)] }, 130, { detectedGrid: grid120, songBpm: 120 }).has('beatSync'));
// Genuine variable-BPM section outside steadyRanges must NOT false-positive
const driftedNotes = [n(60, 1, 0, 0, 1), n(61, 2, 0, 1, 0), n(62, 1, 0, 0, 1), n(63, 2, 0, 1, 0)];
const driftSec = (b: number) => (b < 52 ? b * 0.5 : 26 + (b - 52) * (60 / 130));
check(
  'beatSync quiet outside steadyRanges (real tempo change)',
  !rules({ notes: [...filler().filter((x) => x.b < 50), ...driftedNotes] }, 110, {
    seconds: driftSec,
    detectedGrid: { bpm: 120, firstBeat: 0, confidence: 0.85, steadyRanges: [[0, 25]] },
    songBpm: 120,
    bpmChangeBeats: [52],
  }).has('beatSync'),
);
// Erroneous mid-song BPM change (120 -> 130) inside a steady 120 BPM song MUST be caught cleanly after beat 52 (and 0 before 52)
const bpmDriftIssues = run({ notes: [...filler().filter((x) => x.b < 50), ...driftedNotes] }, 110, {
  seconds: driftSec,
  detectedGrid: grid120,
  songBpm: 120,
  bpmChangeBeats: [52],
}).filter((issue) => issue.rule === 'beatSync');
check('beatSync catches mid-song BPM drift after change (0 before)', bpmDriftIssues.length >= 2 && bpmDriftIssues.every((i) => i.beat >= 52) && bpmDriftIssues[0]!.text.includes('BPM change'), bpmDriftIssues);
// Wrong initial song offset (60 ms off-grid) caught with Map Properties hint
const offsetIssues = run({ notes: filler() }, 110, {
  detectedGrid: { bpm: 120, firstBeat: 0.06, confidence: 0.95, steadyRanges: [[0, 120]] },
  songBpm: 120,
}).filter((issue) => issue.rule === 'beatSync');
check('beatSync catches large song offset error with Properties hint', offsetIssues.length >= 3 && offsetIssues[0]!.text.includes('Map Properties'), offsetIssues.slice(0, 3));

// ----- Arcs follow attached notes (findAttachedArcs / syncAttachedArcs) -----
const arcHeadNote = n(4, 1, 0, 0, 1);
const arcTailNote = n(8, 2, 1, 0, 0);
const attachedArc: MapArc = { id: 'a1', c: 0, b: 4, x: 1, y: 0, d: 1, mu: 1, tb: 8, tx: 2, ty: 1, tc: 0, tmu: 1.2, m: 0 };
const arcObj = map({ notes: [arcHeadNote, arcTailNote], arcs: [attachedArc] });
const headBindings = findAttachedArcs([arcHeadNote], arcObj.arcs, new Set([arcHeadNote.id]));
check('findAttachedArcs binds head note', headBindings.length === 1 && headBindings[0]!.headNoteId === arcHeadNote.id && headBindings[0]!.tailNoteId === null);
arcHeadNote.b = 5;
arcHeadNote.x = 0;
arcHeadNote.y = 2;
arcHeadNote.d = 6;
syncAttachedArcs(arcObj, headBindings);
check('arc head follows note beat, position, direction', attachedArc.b === 5 && attachedArc.x === 0 && attachedArc.y === 2 && attachedArc.d === 6 && attachedArc.tb === 8 && attachedArc.tx === 2, attachedArc);
// Drag head note past tail note -> chronological order preserved (b <= tb) without reversing
arcHeadNote.b = 10;
syncAttachedArcs(arcObj, headBindings);
check('arc stays ordered (b <= tb) when head dragged past tail', attachedArc.b === 8 && attachedArc.tb === 10 && attachedArc.tx === 0 && attachedArc.ty === 2 && attachedArc.tc === 6, attachedArc);
// Drag back before tail -> original orientation & multipliers restored cleanly
arcHeadNote.b = 4.5;
syncAttachedArcs(arcObj, headBindings);
check('arc restores original head/tail when dragged back', attachedArc.b === 4.5 && attachedArc.tb === 8 && attachedArc.mu === 1 && attachedArc.tmu === 1.2, attachedArc);
// When both note and arc are explicitly selected together, arc is NOT double-bound
check('explicitly selected arc is skipped by findAttachedArcs', findAttachedArcs([arcHeadNote], arcObj.arcs, new Set([arcHeadNote.id, attachedArc.id])).length === 0);
// Colour swap on both notes updates arc colour
const bothBindings = findAttachedArcs([arcHeadNote, arcTailNote], arcObj.arcs, new Set([arcHeadNote.id, arcTailNote.id]));
arcHeadNote.c = 1;
arcTailNote.c = 1;
syncAttachedArcs(arcObj, bothBindings);
check('arc colour follows when both attached notes swap colour', attachedArc.c === 1, attachedArc);

// ----- Handclap MapCheck distance & angle parity -----
// Outer-lane inward (x=0 -> and x=3 <-, dist=3) is NOT a handclap in MapCheck
check('handclap ignores outer-lane inward at dist 3', !rules({ notes: [...filler(), n(10, 0, 1, 0, 3), n(10, 3, 1, 1, 2)] }).has('handclap'));
// Dist=2 diagonal inward (x=0 down-right and x=2 down-left, 45° off axis) is NOT a handclap in MapCheck
check('handclap ignores dist-2 45° diagonals', !rules({ notes: [...filler(), n(10, 0, 1, 0, 7), n(10, 2, 1, 1, 6)] }).has('handclap'));
// Adjacent inward (x=1 -> and x=2 <-) IS a handclap
check('handclap catches adjacent inward clash', rules({ notes: [...filler(), n(10, 1, 1, 0, 3), n(10, 2, 1, 1, 2)] }).has('handclap'));
// Adjacent outward (x=1 <- and x=2 ->) IS a handclap
check('handclap catches adjacent outward clash', rules({ notes: [...filler(), n(10, 1, 1, 0, 2), n(10, 2, 1, 1, 3)] }).has('handclap'));

// ----- Vanilla vs Chroma lighting effects -----
const vanillaCardNames = EFFECTS.filter((card) => !cardNeedsChroma(card)).map((card) => card.name);
check(
  'vanilla-ready library cards are Strobe, Two-color strobe, Pulse, Light by loudness',
  JSON.stringify(vanillaCardNames) === JSON.stringify(['Strobe', 'Two-color strobe', 'Pulse', 'Light by loudness']),
  vanillaCardNames,
);
const loudnessCard = EFFECTS.find((c) => c.name === 'Light by loudness')!;
const loudnessEffect: Effect = {
  id: 'e-loud',
  name: loudnessCard.name,
  kind: loudnessCard.kind,
  type: 0,
  ids: null,
  start: 0,
  end: 2,
  layer: 1,
  params: {
    color: { ref: 'right', brightness: 1 },
    color2: null,
    hsv: false,
    startMode: 'on',
    endMode: 'off',
    fadeIn: 0.25,
    pulse: 1,
    repeats: 1,
    direction: 'forward',
    rate: 0.25,
    duty: 0.5,
    pattern: 'all',
    density: 0.3,
    seed: 1,
    ...loudnessCard.params({ main: { ref: 'right', brightness: 1 }, other: { ref: 'left', brightness: 1 } }),
  },
};
check('effectNeedsChroma is false for vanilla Light by loudness', !effectNeedsChroma(loudnessEffect));
check('effectNeedsChroma is true when targeted to custom group', effectNeedsChroma({ ...loudnessEffect, target: 'grp-1' }));
check('effectNeedsChroma is true when using custom RGB', effectNeedsChroma({ ...loudnessEffect, params: { ...loudnessEffect.params, color: { ref: 'custom', rgb: [1, 0, 0], brightness: 1 } } }));
const fakeItems: EffectItem[] = [0, 1, 2, 3].map((id) => ({ kind: 'light', type: 0, id }));
const fakeSound = {
  secondsPerFrame: 0.05,
  frames: 40,
  bands: 4,
  values: Uint8Array.from({ length: 160 }, (_, idx) => ((idx % 4) === 0 ? (idx % 20 < 10 ? 220 : 40) : 100)),
  lowHz: 30,
  highHz: 16000,
};
const loudClips = generateEffect(loudnessEffect, fakeItems, { left: [1, 0, 0], right: [0, 0.5, 1], white: [1, 1, 1] }, { secondsPerBeat: 0.5, ringCount: () => 1, sound: fakeSound });
check('Light by loudness generates whole-group vanilla clips (ids === null, scheme color)', loudClips.length > 0 && loudClips.every((c) => c.ids === null && c.color.ref === 'right'), loudClips.slice(0, 3));

console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
if (failures > 0) process.exit(1);
