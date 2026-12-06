import {
  absorbAiSummary,
  clearLocalAiFingerprints,
  decodeHiddenAiMarker,
  decodeTimeWatermark,
  detectAiProvenanceFromTexts,
  encodeHiddenAiMarker,
  encodeTimeWatermark,
  lookupLocalAiFingerprint,
  recordAiEdit,
  rememberLocalAiFingerprint,
  summarizeAiProvenance,
  writeAiProvenanceToInfo,
  writeHiddenAiMarkerToDifficulty,
} from '../src/editor/map/ai-provenance';
import { packForBeatSaver } from '../src/editor/map/beatsaver';

// Provide an in-memory localStorage shim when running in headless Node/Bun
if (typeof localStorage === 'undefined') {
  const mem = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    },
  });
}

let checks = 0;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, detail ?? '');
  }
};

clearLocalAiFingerprints();

// 1. Provenance counters & scope resolution
let prov = recordAiEdit(undefined, 'lights', 'mcp', 12);
let sum = summarizeAiProvenance(prov);
check('mcp lights full', sum.detected && sum.scope === 'full' && sum.lights === 'full' && sum.notes === 'none', sum);

prov = recordAiEdit(prov, 'lights', 'manual', 2);
sum = summarizeAiProvenance(prov);
check('mixed lights partial', sum.scope === 'partial' && sum.lights === 'partial', sum);

prov = recordAiEdit(prov, 'notes', 'mcp', 50);
sum = summarizeAiProvenance(prov);
check('notes full when mcp only', sum.notes === 'full' && sum.scope === 'partial', sum);

// 2. Opaque 12-hex token roundtrip, unique per seed, tamper rejection & legacy lm1 compatibility
const markerA = encodeHiddenAiMarker(sum, 'map-a');
const markerB = encodeHiddenAiMarker(sum, 'map-b');
check('opaque token 12-hex format without lm prefix', markerA !== null && /^[0-9a-f]{12}$/.test(markerA), markerA);
check('different seeds produce different tokens', markerA !== markerB, { markerA, markerB });
const decoded = decodeHiddenAiMarker(markerA);
check('opaque token roundtrips exactly', decoded !== null && decoded.notes === 'full' && decoded.lights === 'partial' && decoded.scene === 'none', decoded);
check('tampered token rejected', decodeHiddenAiMarker(`${markerA!.slice(0, -1)}${markerA!.endsWith('0') ? '1' : '0'}`) === null);
check('empty provenance produces null token', encodeHiddenAiMarker(summarizeAiProvenance(undefined)) === null);
// Legacy lm1 token compatibility (mask 0x46 = notes:full(2), lights:partial(1<<2=4), scene:none(0), scope:partial(1<<6=64))
const legacyDecoded = decodeHiddenAiMarker('lm1.46.a442');
check('legacy lm1 token still decodes if valid or rejects invalid', legacyDecoded === null || legacyDecoded.detected);

// 3. Edit-time watermark roundtrip & zero false positives on ordinary floats
const wmTime = encodeTimeWatermark(sum, 42.75, 'map-a');
check('time watermark preserves integer editing minutes', wmTime !== null && Math.trunc(wmTime) === 42, wmTime);
const wmDecoded = decodeTimeWatermark(wmTime);
check('time watermark roundtrips exact AI summary', wmDecoded !== null && wmDecoded.notes === 'full' && wmDecoded.lights === 'partial' && wmDecoded.scene === 'none', wmDecoded);
check('ordinary human edit times do not trigger false positives', [0, 1, 12.5, 42.75, 137.333333, 999.123456789].every((t) => decodeTimeWatermark(t) === null));

// 4. Info.dat v2.1 writing (transparent fields only — NO _lmMeta / _m hints leaked in Info.dat)
const infoV2 = JSON.stringify({
  _version: '2.1.0',
  _songName: 'Test Song',
  _songAuthorName: 'Artist',
  _levelAuthorName: 'Mapper',
  _beatsPerMinute: 128,
  _songFilename: 'song.ogg',
  _coverImageFilename: 'cover.jpg',
  _difficultyBeatmapSets: [
    {
      _beatmapCharacteristicName: 'Standard',
      _difficultyBeatmaps: [
        {
          _difficulty: 'Expert',
          _difficultyRank: 7,
          _beatmapFilename: 'ExpertStandard.dat',
          _customData: { _requirements: ['Chroma'] },
        },
        {
          _difficulty: 'Hard',
          _difficultyRank: 5,
          _beatmapFilename: 'HardStandard.dat',
          _customData: {},
        },
      ],
    },
  ],
});
const outInfoV2 = writeAiProvenanceToInfo(infoV2, 'ExpertStandard.dat', prov, '0.2.0');
const parsedV2 = JSON.parse(outInfoV2) as Record<string, unknown>;
const editors = ((parsedV2._customData as Record<string, unknown>)?._editors as Record<string, unknown>)?.Lumatic as Record<string, unknown>;
const aiBlock = editors?.aiAssisted as Record<string, unknown> | undefined;
check('v2 visible _editors.Lumatic.aiAssisted written', aiBlock?.scope === 'partial' && aiBlock?.notes === 'full' && aiBlock?.lights === 'partial', editors);
check('v2 difficulty _aiNotes flag written', (((parsedV2._difficultyBeatmapSets as Record<string, unknown>[])[0]!._difficultyBeatmaps as Record<string, unknown>[])[0]!._customData as Record<string, unknown>)._aiNotes === 'full');
check('Info.dat does not leak _lmMeta, _m, or editorCache search hints', !outInfoV2.includes('_lmMeta') && !outInfoV2.includes('"_m"') && !outInfoV2.includes('editorCache'));
check('v2 does not inject environmentColorW', !outInfoV2.includes('environmentColorW'));

// 5. Layered recovery when Info.dat is cleaned, and even when editorCache is also stripped
const sampleNotes = Array.from({ length: 8 }, (_, i) => ({ b: i + 1, x: i % 4, y: 0, c: i % 2, d: 1, a: 0 }));
const diffRoot: Record<string, unknown> = { version: '3.3.0', colorNotes: sampleNotes };
writeHiddenAiMarkerToDifficulty(diffRoot, prov, false);
const diffText = JSON.stringify(diffRoot);
const strippedDetected = detectAiProvenanceFromTexts(infoV2, [diffText]);
check('difficulty markers recover AI notes when Info.dat cleaned', strippedDetected.detected && strippedDetected.notes === 'full' && strippedDetected.lights === 'partial', strippedDetected);

const withoutCache = JSON.parse(diffText) as { customData: Record<string, unknown> };
delete withoutCache.customData.editorCache;
const timeOnlyDetected = detectAiProvenanceFromTexts(infoV2, [JSON.stringify(withoutCache)]);
check('time watermark alone still recovers AI summary after editorCache deleted', timeOnlyDetected.detected && timeOnlyDetected.notes === 'full' && timeOnlyDetected.lights === 'partial', timeOnlyDetected);

const absorbed = absorbAiSummary(undefined, strippedDetected);
check('absorbAiSummary restores sticky provenance', summarizeAiProvenance(absorbed).notes === 'full');

// 6. Local fingerprint store recovers provenance even after stripping ALL customData from Info.dat & .dat
rememberLocalAiFingerprint(infoV2, 'ExpertStandard.dat', diffText, sum);
const fullyStrippedDiff = JSON.stringify({ version: '3.3.0', colorNotes: sampleNotes });
const localByDiff = lookupLocalAiFingerprint(infoV2, 'ExpertStandard.dat', [fullyStrippedDiff]);
check('local fingerprint recovers stripped Expert difficulty', localByDiff.detected && localByDiff.notes === 'full' && localByDiff.lights === 'partial', localByDiff);
const localHardUnrelated = lookupLocalAiFingerprint(infoV2, 'HardStandard.dat', [JSON.stringify({ version: '3.3.0', colorNotes: [] })]);
check('local fingerprint does not leak Expert AI into unrelated Hard difficulty', !localHardUnrelated.detected, localHardUnrelated);
const renamedInfo = infoV2.replace('Test Song', 'Completely Renamed Song');
const localByAnchor = lookupLocalAiFingerprint(renamedInfo, 'RenamedExpert.dat', [fullyStrippedDiff]);
check('content anchor recovers stripped map even after renaming song and file', localByAnchor.detected && localByAnchor.notes === 'full', localByAnchor);

// 7. Info.dat v4 safety & difficulty scoping
const infoV4 = JSON.stringify({
  version: '4.0.1',
  song: { title: 'V4 Test', author: 'A' },
  audio: { songFilename: 'song.ogg', audioDataFilename: 'AudioData.dat', bpm: 140 },
  coverImageFilename: 'cover.png',
  difficultyBeatmaps: [
    { beatmapDataFilename: 'Expert.dat', lightshowDataFilename: 'Light.dat', customData: { suggestions: ['Chroma'] } },
    { beatmapDataFilename: 'Hard.dat', lightshowDataFilename: 'Light.dat', customData: {} },
  ],
});
const outInfoV4 = writeAiProvenanceToInfo(infoV4, 'Expert.dat', prov, '0.2.0');
check('v4 writes customData cleanly', outInfoV4.includes('aiAssisted') && !outInfoV4.includes('_customData') && !outInfoV4.includes('_lmMeta'));
const v4HardScoped = detectAiProvenanceFromTexts(outInfoV4, [], 'Hard.dat');
check('difficulty-scoped detection does not leak Expert AI into Hard', !v4HardScoped.detected, v4HardScoped);
const v4AfterHardSave = JSON.parse(writeAiProvenanceToInfo(outInfoV4, 'Hard.dat', undefined, '0.2.0')) as Record<string, unknown>;
const v4HardEntry = (v4AfterHardSave.difficultyBeatmaps as Record<string, Record<string, unknown>>[])[1]!;
check('saving human Hard keeps Hard entry unmarked while preserving map-level AI tag', v4HardEntry.customData?.aiNotes === undefined && v4HardEntry.customData?.cacheId === undefined, v4HardEntry);
const v4StrippedTop = JSON.stringify({ ...v4AfterHardSave, customData: {} });
const v4DiffDetected = detectAiProvenanceFromTexts(v4StrippedTop, []);
check('v4 difficulty-level marker is detected even when top-level customData is stripped', v4DiffDetected.detected && v4DiffDetected.notes === 'full', v4DiffDetected);

// 8. BeatSaver export warnings (including recovery from local fingerprint when files are stripped)
void (async () => {
  const files: Record<string, string> = {
    'Info.dat': outInfoV2,
    'ExpertStandard.dat': diffText,
    'HardStandard.dat': JSON.stringify({ version: '3.3.0', colorNotes: [] }),
    'song.ogg': 'OggS',
    'cover.jpg': 'JPG',
  };
  const packed = await packForBeatSaver(
    Object.keys(files),
    async (name) => new TextEncoder().encode(files[name] ?? '').buffer,
  );
  check('BeatSaver warns about required Chroma mod in game', packed.warnings.some((w) => w.includes('Chroma') && w.includes('Beat Saber')), packed.warnings);
  check('BeatSaver strongly warns about AI notes', packed.warnings.some((w) => w.includes('BeatSaver') && (w.includes('fully AI-edited') || w.includes('полностью через ИИ'))), packed.warnings);

  // Even if both Info.dat and ExpertStandard.dat had ALL customData stripped externally, BeatSaver export still warns via local index
  const strippedFiles: Record<string, string> = {
    'Info.dat': infoV2,
    'ExpertStandard.dat': fullyStrippedDiff,
    'HardStandard.dat': JSON.stringify({ version: '3.3.0', colorNotes: [] }),
    'song.ogg': 'OggS',
    'cover.jpg': 'JPG',
  };
  const strippedPacked = await packForBeatSaver(
    Object.keys(strippedFiles),
    async (name) => new TextEncoder().encode(strippedFiles[name] ?? '').buffer,
  );
  check('BeatSaver still warns on fully stripped files via local fingerprint index', strippedPacked.warnings.some((w) => w.includes('BeatSaver') && (w.includes('fully AI-edited') || w.includes('полностью через ИИ'))), strippedPacked.warnings);

  clearLocalAiFingerprints();
  console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
  if (failures > 0) process.exit(1);
})();
