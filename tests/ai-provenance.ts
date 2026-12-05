import {
  absorbAiSummary,
  decodeHiddenAiMarker,
  detectAiProvenanceFromTexts,
  encodeHiddenAiMarker,
  recordAiEdit,
  summarizeAiProvenance,
  writeAiProvenanceToInfo,
  writeHiddenAiMarkerToDifficulty,
} from '../src/editor/ai-provenance';
import { packForBeatSaver } from '../src/editor/beatsaver';

let checks = 0;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, detail ?? '');
  }
};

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

// 2. Hidden CRC marker roundtrip + tamper rejection
const marker = encodeHiddenAiMarker(sum);
check('marker compact format', marker !== null && /^lm1\.[0-9a-f]{2}\.[0-9a-f]{4}$/.test(marker), marker);
const decoded = decodeHiddenAiMarker(marker);
check('marker roundtrips exactly', decoded !== null && decoded.notes === 'full' && decoded.lights === 'partial' && decoded.scene === 'none', decoded);
check('tampered marker rejected', decodeHiddenAiMarker(`${marker!.slice(0, -1)}${marker!.endsWith('0') ? '1' : '0'}`) === null);
check('empty provenance produces null marker', encodeHiddenAiMarker(summarizeAiProvenance(undefined)) === null);

// 3. Info.dat v2.1 writing (visible + hidden, no environmentColorW)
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
      ],
    },
  ],
});
const outInfoV2 = writeAiProvenanceToInfo(infoV2, 'ExpertStandard.dat', prov, '0.2.0');
const parsedV2 = JSON.parse(outInfoV2) as Record<string, unknown>;
const editors = ((parsedV2._customData as Record<string, unknown>)?._editors as Record<string, unknown>)?.Lumatic as Record<string, unknown>;
const aiBlock = editors?.aiAssisted as Record<string, unknown> | undefined;
check('v2 visible _editors.Lumatic.aiAssisted written', aiBlock?.scope === 'partial' && aiBlock?.notes === 'full' && aiBlock?.lights === 'partial', editors);
check('v2 difficulty _aiNotes flag written', ((parsedV2._difficultyBeatmapSets as Record<string, unknown>[])[0]!._difficultyBeatmaps as Record<string, unknown>[])[0]!._customData && (((parsedV2._difficultyBeatmapSets as Record<string, unknown>[])[0]!._difficultyBeatmaps as Record<string, unknown>[])[0]!._customData as Record<string, unknown>)._aiNotes === 'full');
check('v2 does not inject environmentColorW', !outInfoV2.includes('environmentColorW'));

// 4. Hidden marker recovery when visible Info.dat flags were manually stripped
const diffRoot: Record<string, unknown> = { version: '3.3.0', colorNotes: [] };
writeHiddenAiMarkerToDifficulty(diffRoot, prov, false);
const diffText = JSON.stringify(diffRoot);
const strippedDetected = detectAiProvenanceFromTexts(infoV2, [diffText]);
check('hidden difficulty marker recovers AI notes even if Info.dat cleaned', strippedDetected.detected && strippedDetected.notes === 'full' && strippedDetected.lights === 'partial', strippedDetected);
const absorbed = absorbAiSummary(undefined, strippedDetected);
check('absorbAiSummary restores sticky provenance', summarizeAiProvenance(absorbed).notes === 'full');

// 5. Info.dat v4 safety
const infoV4 = JSON.stringify({
  version: '4.0.1',
  song: { title: 'V4 Test', author: 'A' },
  audio: { songFilename: 'song.ogg', audioDataFilename: 'AudioData.dat' },
  coverImageFilename: 'cover.png',
  difficultyBeatmaps: [{ beatmapDataFilename: 'Expert.dat', lightshowDataFilename: 'Light.dat', customData: { suggestions: ['Chroma'] } }],
});
const outInfoV4 = writeAiProvenanceToInfo(infoV4, 'Expert.dat', prov, '0.2.0');
check('v4 writes customData cleanly', outInfoV4.includes('aiAssisted') && !outInfoV4.includes('_customData'));

// 6. BeatSaver export warnings (required mods + AI notes mandatory warning)
void (async () => {
  const files: Record<string, string> = {
    'Info.dat': outInfoV2,
    'ExpertStandard.dat': diffText,
    'song.ogg': 'OggS',
    'cover.jpg': 'JPG',
  };
  const packed = await packForBeatSaver(
    Object.keys(files),
    async (name) => new TextEncoder().encode(files[name] ?? '').buffer,
  );
  check('BeatSaver warns about required Chroma mod in game', packed.warnings.some((w) => w.includes('Chroma') && w.includes('Beat Saber')), packed.warnings);
  check('BeatSaver strongly warns about AI notes', packed.warnings.some((w) => w.includes('BeatSaver') && (w.includes('fully AI-edited') || w.includes('полностью через ИИ'))), packed.warnings);

  console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
  if (failures > 0) process.exit(1);
})();
