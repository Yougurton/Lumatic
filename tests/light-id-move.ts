import { buildLightRowDrag, clampLightRowShift, type LightRowRef } from '../src/editor/lighting/light-id-move';
import type { LightClip } from '../src/editor/model';

/** bun tests/light-id-move.ts */
let checks = 0;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, detail ?? '');
  }
};

const clip = (id: string, type: number, ids: number[] | null): LightClip => ({
  id,
  type,
  ids,
  start: 2,
  end: 4,
  startMode: 'on',
  fadeIn: 0.5,
  endMode: 'off',
  color: { ref: 'left', brightness: 1 },
  endColor: null,
  layer: 1,
});

const rows: LightRowRef[] = [
  ...Array.from({ length: 20 }, (_, i) => ({ key: `t5:${String(i + 1)}`, type: 5, id: i + 1, parent: 'g5' })),
  { key: 't6:1', type: 6, id: 1, parent: 'g6' },
  { key: 't6:2', type: 6, id: 2, parent: 'g6' },
];
const noEffects = new Map();
const selected = [clip('a', 5, [10]), clip('b', 5, [11, 12])];

const plan = buildLightRowDrag(rows, 't5:10', selected, noEffects);
check('explicit Light-ID clips build a drag plan', plan !== null && plan.grabIndex === 9);
check('all-lights clip returns null', buildLightRowDrag(rows, 't5:10', [clip('a', 5, null)], noEffects) === null);
check('custom-group clip returns null', buildLightRowDrag(rows, 't5:10', [{ ...selected[0]!, target: 'group' }], noEffects) === null);
check('effect child clip returns null when effect is not open', buildLightRowDrag(rows, 't5:10', [{ ...selected[0]!, group: 'eff-1' }], noEffects) === null);
check('effect child clip is allowed when its effect is open', buildLightRowDrag(rows, 't5:10', [{ ...selected[0]!, group: 'eff-1' }], noEffects, 'eff-1') !== null);
check('missing Light ID returns null', buildLightRowDrag(rows, 't5:10', [clip('a', 5, [99])], noEffects) === null);

check('IDs 10–12 move down 2 rows cleanly', plan !== null && clampLightRowShift(plan, -2) === -2);
check('lower boundary clamps to -9 (index 0)', plan !== null && clampLightRowShift(plan, -99) === -9);
check('multi-ID clip cannot split across event types', plan !== null && clampLightRowShift(plan, 9) === 8);

const singleClipPlan = buildLightRowDrag(rows, 't5:19', [clip('s', 5, [19])], noEffects)!;
check('single-ID clip can move across event type boundary', clampLightRowShift(singleClipPlan, 2) === 2);
check('upper boundary clamps to last visible row', clampLightRowShift(singleClipPlan, 99) === 3);

console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
if (failures > 0) process.exit(1);
