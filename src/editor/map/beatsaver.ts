// SPDX-License-Identifier: GPL-2.0-only
import { zipSync, type Zippable } from 'fflate';
import { detectAiProvenanceFromTexts, lookupLocalAiFingerprint, mergeAiSummary } from './ai-provenance';
import { tr } from '../i18n';

/**
 * A map packed for BeatSaver: a zip of Info.dat and only what it points to — the song, the cover, the
 * difficulties (in v4 also the audio data and the lightshows), the contributors' pictures — all at the
 * zip's top. Lumatic's own files (backups, the song's kept source) stay out — its projects of the
 * difficulties go in only when asked.
 */

type Json = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** The files Info.dat points to (as written there). */
export function referencedFiles(infoText: string): string[] {
  const info = JSON.parse(infoText) as Json;
  const out: (string | null)[] = [];
  if (String(info.version ?? '').startsWith('4')) {
    const audio = (info.audio ?? {}) as Json;
    out.push(text(audio.songFilename), text(audio.audioDataFilename), text(info.coverImageFilename));
    for (const entry of (info.difficultyBeatmaps ?? []) as Json[]) out.push(text(entry.beatmapDataFilename), text(entry.lightshowDataFilename));
  } else {
    out.push(text(info._songFilename), text(info._coverImageFilename));
    for (const set of (info._difficultyBeatmapSets ?? []) as Json[]) for (const entry of (set._difficultyBeatmaps ?? []) as Json[]) out.push(text(entry._beatmapFilename));
  }
  const custom = ((info._customData ?? info.customData) ?? {}) as Json;
  for (const person of (custom._contributors ?? custom.contributors ?? []) as Json[]) out.push(text(person._iconPath ?? person.iconPath));
  return [...new Set(out.filter((name): name is string => name !== null))];
}

export interface BeatSaverPack {
  /** The zip's bytes. */
  data: Uint8Array;
  /** What's in it. */
  files: string[];
  /** Files Info.dat points to that the folder hasn't. */
  missing: string[];
  /** What BeatSaver may not like. */
  warnings: string[];
}

/** BeatSaver's limit on a zip (bytes). */
export const BEATSAVER_LIMIT = 15 * 1024 * 1024;

export interface BeatSaverNotice {
  level: 'error' | 'warn' | 'info';
  text: string;
}

/**
 * Collects mod requirement/suggestion reminders and AI/MCP provenance warnings from Info.dat + difficulty JSONs.
 * Used both in the pre-export BeatSaver dialog and during `packForBeatSaver`.
 */
export function collectBeatSaverNotices(
  infoText: string,
  difficultyTexts: readonly string[] = [],
  extra?: {
    requiredMods?: readonly string[];
    suggestedMods?: readonly string[];
    aiNotes?: 'none' | 'partial' | 'full';
    aiAny?: 'none' | 'partial' | 'full';
    customEnvironment?: { name: string; author: string } | null;
  },
): BeatSaverNotice[] {
  const notices: BeatSaverNotice[] = [];
  const reqMods = new Set<string>(extra?.requiredMods ?? []);
  const sugMods = new Set<string>(extra?.suggestedMods ?? []);
  const envCredits = new Map<string, { name: string; author: string }>();
  if (extra?.customEnvironment != null) {
    envCredits.set(`${extra.customEnvironment.author}:${extra.customEnvironment.name}`, extra.customEnvironment);
  }
  try {
    const info = JSON.parse(infoText) as Json;
    const collectMods = (custom: Json | undefined) => {
      for (const mod of ((custom?._requirements ?? custom?.requirements ?? []) as unknown[])) if (typeof mod === 'string' && mod !== '') reqMods.add(mod);
      for (const mod of ((custom?._suggestions ?? custom?.suggestions ?? []) as unknown[])) if (typeof mod === 'string' && mod !== '') sugMods.add(mod);
    };
    if (String(info.version ?? '').startsWith('4')) {
      for (const entry of (info.difficultyBeatmaps ?? []) as Json[]) collectMods(entry.customData as Json | undefined);
    } else {
      for (const set of (info._difficultyBeatmapSets ?? []) as Json[]) {
        for (const entry of (set._difficultyBeatmaps ?? []) as Json[]) collectMods(entry._customData as Json | undefined);
      }
    }
    const rootCustom = ((info._customData ?? info.customData) ?? {}) as Json;
    for (const c of ((rootCustom._contributors ?? rootCustom.contributors ?? []) as Json[])) {
      const role = String(c._role ?? c.role ?? '');
      const author = String(c._name ?? c.name ?? '').trim();
      const match = /^Environment:\s*(.+)$/iu.exec(role);
      if (match !== null && author !== '') {
        const envName = match[1]!.trim();
        envCredits.set(`${author}:${envName}`, { name: envName, author });
      }
    }
  } catch {
    /* ignore malformed Info.dat */
  }
  for (const mod of reqMods) sugMods.delete(mod);
  if (reqMods.size > 0) {
    notices.push({
      level: 'warn',
      text: tr(
        'Players must have {0} installed in Beat Saber to play and display this map properly (written to requirements in Info.dat).',
        [...reqMods].join(', '),
      ),
    });
  }
  if (sugMods.size > 0) {
    notices.push({
      level: 'info',
      text: tr(
        'For full lighting/visual display in Beat Saber, players need the {0} mod installed (written to suggestions in Info.dat).',
        [...sugMods].join(', '),
      ),
    });
  }
  for (const env of envCredits.values()) {
    notices.push({
      level: 'warn',
      text: tr(
        'Custom environment "{0}" by {1} is used — please mention {1} in the BeatSaver map description (also added automatically to Contributors in Info.dat).',
        env.name,
        env.author,
      ),
    });
  }
  const ai = mergeAiSummary(
    detectAiProvenanceFromTexts(infoText, difficultyTexts),
    lookupLocalAiFingerprint(infoText, undefined, difficultyTexts),
  );
  const aiNotes = ai.notes !== 'none' ? ai.notes : (extra?.aiNotes ?? 'none');
  const aiScope = ai.detected ? ai.scope : (extra?.aiAny ?? 'none');
  if (aiNotes !== 'none') {
    notices.push({
      level: 'error',
      text: tr(
        'AI/MCP-edited notes were detected ({0}). BeatSaver strictly requires marking AI/automapper maps when uploading — omitting this can lead to map removal or account sanctions.',
        aiNotes === 'full' ? tr('fully AI-edited') : tr('partially AI-edited'),
      ),
    });
  } else if (aiScope !== 'none') {
    notices.push({
      level: 'info',
      text: tr(
        'AI/MCP assistance was detected for lighting/scene ({0}) and noted in Info.dat metadata.',
        aiScope === 'full' ? tr('fully') : tr('partially'),
      ),
    });
  }
  return notices;
}

/**
 * The zip: `files` — the folder's file names; `read` — a file's bytes. Already squeezed files (the
 * song, pictures) are stored as they are, the rest compressed.
 */
export async function packForBeatSaver(files: readonly string[], read: (name: string) => Promise<ArrayBuffer>, options: { lumatic?: boolean } = {}): Promise<BeatSaverPack> {
  const find = (name: string) => files.find((file) => file.toLowerCase() === name.toLowerCase().replace(/\\/gu, '/'));
  const infoName = find('Info.dat');
  if (infoName === undefined) throw new Error('The map folder has no Info.dat');
  const infoBytes = new Uint8Array(await read(infoName));
  const infoText = new TextDecoder().decode(infoBytes);
  const wanted = referencedFiles(infoText);
  const zip: Zippable = { 'Info.dat': [infoBytes, { level: 6 }] };
  const packed = ['Info.dat'];
  const missing: string[] = [];
  const warnings: string[] = [];
  const difficultyTexts: string[] = [];
  for (const name of wanted) {
    const found = find(name);
    if (found === undefined) {
      missing.push(name);
      continue;
    }
    // (BeatSaver wants everything at the top: a file in a subfolder can't be found by the game there)
    if (name.includes('/') || name.includes('\\')) warnings.push(tr('A file in a subfolder: {0}. BeatSaver expects every file next to Info.dat', name));
    const stored = /\.(ogg|egg|png|jpe?g|webp)$/iu.test(name);
    const bytes = new Uint8Array(await read(found));
    if (/\.dat$/iu.test(name)) difficultyTexts.push(new TextDecoder().decode(bytes));
    zip[name] = [bytes, { level: stored ? 0 : 6 }];
    packed.push(name);
  }
  // (Lumatic's projects of the difficulties, when asked: the light's effects, groups… kept for later)
  if (options.lumatic === true) {
    for (const name of files) {
      if (!/\.lumatic\.json$/iu.test(name) || name.includes('/') || name.includes('\\') || packed.includes(name)) continue;
      zip[name] = [new Uint8Array(await read(name)), { level: 6 }];
      packed.push(name);
    }
  }
  const info = JSON.parse(infoText) as Json;
  const song = String(info.version ?? '').startsWith('4') ? text(((info.audio ?? {}) as Json).songFilename) : text(info._songFilename);
  if (song !== null && !/\.(ogg|egg)$/iu.test(song)) warnings.push(tr('The song isn\'t ogg/egg: {0}', song));
  const cover = String(info.version ?? '').startsWith('4') ? text(info.coverImageFilename) : text(info._coverImageFilename);
  if (cover === null) warnings.push(tr('No cover'));
  for (const notice of collectBeatSaverNotices(infoText, difficultyTexts)) warnings.push(notice.text);
  const data = zipSync(zip);
  if (data.byteLength > BEATSAVER_LIMIT) warnings.push(tr('The archive is over 15 MB ({0} MB); BeatSaver won\'t accept it', (data.byteLength / 1024 / 1024).toFixed(1)));
  return { data, files: packed, missing, warnings };
}

/** A name for the zip: "Artist - Title (mapper).zip", without what file names can't hold. */
export function packName(infoText: string): string {
  const info = JSON.parse(infoText) as Json;
  const v4 = String(info.version ?? '').startsWith('4');
  const song = (info.song ?? {}) as Json;
  const title = text(v4 ? song.title : info._songName) ?? 'map';
  const artist = text(v4 ? song.author : info._songAuthorName);
  const mappers = v4 ? (((info.difficultyBeatmaps ?? []) as Json[])[0]?.beatmapAuthors as Json | undefined)?.mappers : undefined;
  const mapper = text(v4 ? (Array.isArray(mappers) ? mappers[0] : null) : info._levelAuthorName);
  const name = `${artist === null ? '' : `${artist} - `}${title}${mapper === null ? '' : ` (${mapper})`}`;
  return `${name.replace(/[\\/:*?"<>|]+/gu, '_').trim() || 'map'}.zip`;
}
