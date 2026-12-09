/**
 * The game view's smooth wheel: a notch glides about a grid step and lands on the grid; quick notches
 * go further and further; the song never goes before its start.
 *
 * npx tsx tests/smooth.ts
 */
let now = 0;
const frames: ((time: number) => void)[] = [];
Object.assign(globalThis, {
  requestAnimationFrame: (callback: (time: number) => void) => frames.push(callback),
  performance: { now: () => now },
  localStorage: { getItem: () => null, setItem: () => undefined },
});
const { SmoothScroll } = await import('../src/editor/ui/smooth-scroll');

let checks = 0;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, detail ?? '');
  }
};

let listener: ((event: WheelEvent) => void) | null = null;
const canvas = { addEventListener: (_type: string, callback: (event: WheelEvent) => void) => (listener = callback) } as unknown as HTMLCanvasElement;
let head = 8;
const seen: number[] = [];
const editor = { snap: 0.25, endBeat: 400, isPlaying: () => false, playhead: () => head, seek: (beat: number) => { head = beat; seen.push(beat); }, stepSnap: () => undefined } as never;
new SmoothScroll(editor, canvas, () => true);
const wheel = (deltaY: number, shiftKey = false) =>
  listener!({ deltaY, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey, defaultPrevented: false, preventDefault: () => undefined } as unknown as WheelEvent);
/** Runs the frames (60 a second) for `seconds`. */
const run = (seconds: number) => {
  for (let k = 0; k < seconds * 60; k++) {
    now += 1000 / 60;
    const due = frames.splice(0);
    for (const frame of due) frame(now);
  }
};

const STEP = 1 / 32;
const FINE = 1 / 64;

wheel(-100);
run(1.5);
check('one notch: fixed 1/32 step independent of 1/4 grid', Math.abs(head - (8 + STEP)) < 1e-9, head);
const steps = seen.slice(1).map((beat, k) => beat - seen[k]!);
check('smooth: many small moves', seen.length > 6 && Math.max(...steps) < 0.02, { frames: seen.length, most: Math.max(...steps) });
check('no going back while gliding on', steps.every((step) => step >= -1e-9), steps.filter((step) => step < 0));

const from = head;
for (let k = 0; k < 6; k++) {
  wheel(-100);
  run(0.06);
}
run(3);
check('quick notches: further than a step each', head - from > 6 * STEP + 1e-9, head - from);
check('settled on the 1/32 step', Math.abs(head / STEP - Math.round(head / STEP)) < 1e-9, head);

// changing the timeline grid does not affect SmoothScroll's fixed 1/32 step
(editor as { snap: number }).snap = 0.5;
const at = head;
wheel(-100);
run(1.5);
check('grid 1/2: still fixed 1/32 step', Math.abs(head - at - STEP) < 1e-9, head - at);

// Shift+wheel steps by 1/64 beat for ultra-fine frame inspection
const beforeFine = head;
wheel(-100, true);
run(1.5);
check('Shift+wheel: fixed 1/64 step', Math.abs(head - beforeFine - FINE) < 1e-9, head - beforeFine);
(editor as { snap: number }).snap = 0.25;

head = 0.05;
wheel(500);
run(3);
check('never before the song', head === 0, head);

console.log('checks', checks, 'failures', failures);
if (failures > 0) process.exit(1);
