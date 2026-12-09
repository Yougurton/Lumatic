import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDifficulty } from '../src/engine/core/beatmap/types';
import { parseV3Gls } from '../src/engine/core/beatmap/parse-gls';
import { writeDifficulty } from '../src/editor/map/map-io';
import {
  applyV3GlsToRoot,
  buildLiveBoxGroups,
  compileMotionCard,
  compileSimpleClip,
  createBaseSnapshot,
  defaultBoxForKind,
  emptyGlsDelta,
  promoteMotionCardInDelta,
  promoteSimpleClipInDelta,
  readEditableBoxGroups,
  removeBlockFromDelta,
  upsertBlockInDelta,
  type EditableGlsBlock,
  type GlsMotionPreset,
} from '../src/editor/lighting/gls-document';
import { resolveEnvironmentGroups, type GroupCapableEnvironmentData } from '../src/editor/lighting/gls-environment';
import {
  ACTIVE_TAB_ID,
  addCustomTab,
  addLaneToGlsTab,
  BASIC_TAB_ID,
  buildDefaultGlsTabs,
  deleteGlsTab,
  duplicateGlsTab,
  removeLaneFromGlsTab,
  renameGlsTab,
  reorderGlsTab,
} from '../src/editor/lighting/gls-tabs';

/**
 * Unit tests for Phases 0-2 of the native GLS editor:
 * - Box & float-event customData parsing (ChromaGLS)
 * - WeaveEnvironment spatial names & fallback spatial hints
 * - Editable GLS timeline tabs (auto-grouping, mixing kinds, CRUD, system tab protection)
 * - Copy-on-write GlsDocument delta, stable IDs, simple clip & motion card compilation/promotion
 * - Lossless v3 writeDifficulty roundtrip preserving untouched blocks & _fxEventsCollection
 *
 * npx tsx tests/gls-editor-core.ts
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

// 1. Box-level & float-event customData parsing (ChromaGLS)
const sampleV3 = {
  version: '3.3.0',
  bpmEvents: [],
  basicBeatmapEvents: [],
  colorBoostBeatmapEvents: [],
  lightColorEventBoxGroups: [
    {
      b: 4,
      g: 0,
      unknownGroupField: 'keep-me',
      e: [
        {
          f: { f: 1, p: 1, t: 0 },
          w: 2,
          d: 1,
          r: 0,
          t: 1,
          b: 0,
          i: 0,
          customData: { colorDistributions: [[1, 0, 0, 1], [0, 0, 1, 1]] },
          e: [{ b: 0, i: 0, c: 1, s: 1, customData: { color: [0.2, 0.8, 1, 1] } }],
        },
      ],
    },
    {
      b: 8,
      g: 1,
      extraMarker: 42,
      e: [{ f: { f: 1, p: 1, t: 0 }, w: 0, d: 1, r: 0, t: 1, b: 0, i: 0, e: [{ b: 0, i: 0, c: 0, s: 1 }] }],
    },
  ],
  lightRotationEventBoxGroups: [],
  lightTranslationEventBoxGroups: [],
  vfxEventBoxGroups: [
    {
      b: 12,
      g: 2,
      t: 0,
      e: [{ f: { f: 1, p: 1, t: 0 }, w: 0, d: 1, s: 0, t: 1, b: 0, i: 0, l: [0] }],
    },
  ],
  _fxEventsCollection: {
    _fl: [{ b: 0, p: 0, v: 0.75, i: 0, customData: { tag: 'fx-keep' } }],
  },
};

const parsed = createDifficulty('3.3.0');
parseV3Gls(sampleV3, parsed);
check('parses box-level customData', Array.isArray(parsed.lightColorEventBoxGroups[0]?.boxes[0]?.customData?.colorDistributions));
check('parses event-level customData', Array.isArray(parsed.lightColorEventBoxGroups[0]?.boxes[0]?.events[0]?.customData?.color));
check('parses float FX event customData', parsed.fxEventBoxGroups[0]?.boxes[0]?.events[0]?.customData?.tag === 'fx-keep');

// 2. WeaveEnvironment spatial names & fallback
const weaveJson = JSON.parse(readFileSync(join('public', 'environments', 'WeaveEnvironment.json'), 'utf8')) as GroupCapableEnvironmentData;
const weaveGroups = resolveEnvironmentGroups(weaveJson, 'WeaveEnvironment');
check('WeaveEnvironment has 16 groups with spatial hints', weaveGroups.length === 16 && weaveGroups[0]!.name === '0 · Outer Left' && weaveGroups[12]!.name === '12 · Back Long Top', weaveGroups.map((g) => g.name));

// 3. Editable GLS timeline tabs
const lightTabs = buildDefaultGlsTabs(weaveGroups, 'light');
check('Weave light tabs include Active, themed tabs, and Basic', lightTabs[0]!.id === ACTIVE_TAB_ID && lightTabs.at(-1)!.id === BASIC_TAB_ID && lightTabs.length >= 4, lightTabs.map((t) => t.name));
const { tabs: withCustom, created: customTab } = addCustomTab(lightTabs, 'Chorus');
check('addCustomTab inserts before Basic', withCustom.some((t) => t.id === customTab.id) && withCustom.at(-1)!.id === BASIC_TAB_ID);
const renamed = renameGlsTab(withCustom, customTab.id, 'Drop');
check('renameGlsTab updates custom tab name', renamed.find((t) => t.id === customTab.id)?.name === 'Drop');
const mixed = addLaneToGlsTab(
  addLaneToGlsTab(renamed, customTab.id, { group: 0, kind: 'color' }),
  customTab.id,
  { group: 0, kind: 'rotation', axis: 1 },
);
check('custom tab mixes color and rotation lanes', mixed.find((t) => t.id === customTab.id)?.lanes.length === 2);
const deduped = addLaneToGlsTab(mixed, customTab.id, { group: 0, kind: 'color' });
check('addLaneToGlsTab deduplicates identical lane', deduped.find((t) => t.id === customTab.id)?.lanes.length === 2);
const removedLane = removeLaneFromGlsTab(deduped, customTab.id, { group: 0, kind: 'color' });
check('removeLaneFromGlsTab removes only target lane', removedLane.find((t) => t.id === customTab.id)?.lanes.length === 1);
const dupRes = duplicateGlsTab(removedLane, customTab.id);
check('duplicateGlsTab clones tab and lanes', dupRes.created !== null && dupRes.created.lanes.length === 1);
const reordered = reorderGlsTab(dupRes.tabs, dupRes.created!.id, customTab.id);
check('reorderGlsTab moves custom tabs', reordered.findIndex((t) => t.id === dupRes.created!.id) < reordered.findIndex((t) => t.id === customTab.id));
const afterDel = deleteGlsTab(deleteGlsTab(reordered, ACTIVE_TAB_ID), customTab.id);
check('deleteGlsTab protects system tabs and deletes custom tabs', afterDel.some((t) => t.id === ACTIVE_TAB_ID) && !afterDel.some((t) => t.id === customTab.id));

// 4. Copy-on-write GlsDocument + lossless v3 save
const origText = JSON.stringify(sampleV3);
const base = createBaseSnapshot(parsed, origText);
let delta = emptyGlsDelta();
// Edit only block color:1 (leave color:0 untouched!)
const mod1: EditableGlsBlock = {
  ...base.blocks.get('color:1')!,
  beat: 10,
};
delta = upsertBlockInDelta(base, delta, mod1);
const addedBlock: EditableGlsBlock = {
  id: 'gls_new_1',
  kind: 'color',
  group: 3,
  beat: 6,
  boxes: [defaultBoxForKind('color')],
};
delta = upsertBlockInDelta(base, delta, addedBlock);

const live = buildLiveBoxGroups(base, delta, false);
check('live box groups merges base + modified + created sorted by beat', live.lightColorEventBoxGroups.map((g) => g.jsonTime).join(',') === '4,6,10', live.lightColorEventBoxGroups.map((g) => g.jsonTime));

const editableView = readEditableBoxGroups(base, delta, weaveGroups, false);
check('readEditableBoxGroups preserves stable IDs across edits', editableView.some((b) => b.id === 'color:0') && editableView.some((b) => b.id === 'color:1') && editableView.some((b) => b.id === 'gls_new_1'));

const savedText = writeDifficulty(origText, [], undefined, undefined, undefined, undefined, undefined, { base, delta, chromaGls: false });
const savedRoot = JSON.parse(savedText) as typeof sampleV3;
check('untouched color:0 keeps unknownGroupField verbatim on save', (savedRoot.lightColorEventBoxGroups[0] as unknown as Record<string, unknown>).unknownGroupField === 'keep-me');
check('modified color:1 saves at new beat 10', savedRoot.lightColorEventBoxGroups[2]?.b === 10);
check('untouched fx group and _fxEventsCollection remain completely intact', savedRoot.vfxEventBoxGroups.length === 1 && savedRoot._fxEventsCollection._fl[0]?.customData?.tag === 'fx-keep');

// Delete color:0 and verify removal
const afterRemove = removeBlockFromDelta(base, delta, 'color:0');
const liveAfterRemove = buildLiveBoxGroups(base, afterRemove, false);
check('removeBlockFromDelta removes base block cleanly', liveAfterRemove.lightColorEventBoxGroups.length === 2);

// 5. Simple clips & motion cards compilation + promotion
const sclip = compileSimpleClip(
  {
    id: 'c1',
    group: 0,
    element: 2,
    start: 2,
    end: 4,
    color: { ref: 'custom', rgb: [1, 0.2, 0.5], brightness: 1.2 },
    endColor: null,
    startMode: 'fadeIn',
    fadeIn: 0.5,
    endMode: 'fade',
    fadeOut: 1,
    strobe: 4,
  },
  true,
);
check('simple clip targets single element via Step filter', sclip.boxes[0]!.indexFilter.type === 2 && sclip.boxes[0]!.indexFilter.param0 === 2);
check('simple clip emits ChromaGLS color when enabled', Array.isArray((sclip.boxes[0]!.events[1] as { customData?: { color?: number[] } }).customData?.color));

const deltaWithClip = { ...emptyGlsDelta(), simpleClips: [{ id: 'c1', group: 0, element: null, start: 1, end: 3, color: { ref: 'right' as const, brightness: 1 }, startMode: 'on' as const, fadeIn: 0, endMode: 'off' as const, strobe: 0 }] };
const promotedClip = promoteSimpleClipInDelta(deltaWithClip, 'c1', false);
check('promoteSimpleClipInDelta converts clip to native created block', promotedClip.block !== null && promotedClip.delta.simpleClips.length === 0 && promotedClip.delta.created.length === 1);

const presets: GlsMotionPreset[] = ['set', 'fan', 'wave', 'alternate', 'spin', 'pulse', 'reset'];
for (const preset of presets) {
  const compiled = compileMotionCard({
    id: `m_${preset}`,
    group: 0,
    kind: 'rotation',
    axis: 1,
    beat: 4,
    duration: 2,
    preset,
    value: 90,
    spread: 15,
    loops: 1,
    direction: 1,
    easing: 3,
    flip: false,
    reverse: false,
  });
  check(`motion card preset "${preset}" compiles valid rotation box`, compiled.boxes.length >= 1 && compiled.boxes[0]!.axis === 1 && compiled.boxes[0]!.events.length >= 1);
}

const deltaWithMotion = {
  ...emptyGlsDelta(),
  motionCards: [{ id: 'm1', group: 0, kind: 'fx' as const, axis: 0, beat: 8, duration: 1, preset: 'pulse' as const, value: 1, spread: 0, loops: 0, direction: 0, easing: 2, flip: false, reverse: false }],
};
const promotedMotion = promoteMotionCardInDelta(deltaWithMotion, 'm1');
check('promoteMotionCardInDelta converts FX card to native FX block', promotedMotion.block !== null && promotedMotion.block.kind === 'fx' && promotedMotion.delta.motionCards.length === 0);

// FX serialization appends to _fxEventsCollection without breaking existing indices
const fxRoot = structuredClone(sampleV3) as unknown as Record<string, unknown>;
applyV3GlsToRoot(fxRoot, base, promotedMotion.delta, false);
const outFl = (fxRoot._fxEventsCollection as { _fl: unknown[] })._fl;
check('FX serialization preserves original _fl[0] and appends new float events', outFl.length === 4 && (outFl[0] as { customData?: { tag?: string } }).customData?.tag === 'fx-keep');

console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
if (failures > 0) process.exit(1);
