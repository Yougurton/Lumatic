// SPDX-License-Identifier: GPL-2.0-only

/**
 * Tracks whether a Beat Saber map's notes, lighting, or 3D scene were edited through Lumatic's
 * MCP automation tools (AI agents) vs manually by a human mapper, writes transparent metadata
 * to Info.dat, embeds revision tokens in difficulty customData, and surfaces BeatSaver
 * compliance reminders (BeatSaver strictly requires declaring AI-placed notes).
 */

export type AiScope = 'none' | 'partial' | 'full';
export type AiDomain = 'notes' | 'lights' | 'scene';

export interface AiDomainCounters {
  mcpEdits: number;
  manualEdits: number;
  mcpItems: number;
  manualItems: number;
}

export interface AiProvenance {
  notes: AiDomainCounters;
  lights: AiDomainCounters;
  scene: AiDomainCounters;
  tools: string[];
  firstMcpAt?: number;
  lastMcpAt?: number;
}

export interface AiSummary {
  detected: boolean;
  scope: AiScope;
  notes: AiScope;
  lights: AiScope;
  scene: AiScope;
  via: string[];
}

type Json = Record<string, unknown>;

const emptyCounter = (): AiDomainCounters => ({ mcpEdits: 0, manualEdits: 0, mcpItems: 0, manualItems: 0 });

export function emptyAiProvenance(): AiProvenance {
  return { notes: emptyCounter(), lights: emptyCounter(), scene: emptyCounter(), tools: [] };
}

export function cloneAiProvenance(prov?: AiProvenance): AiProvenance {
  if (prov === undefined) return emptyAiProvenance();
  return {
    notes: { ...emptyCounter(), ...prov.notes },
    lights: { ...emptyCounter(), ...prov.lights },
    scene: { ...emptyCounter(), ...prov.scene },
    tools: [...(prov.tools ?? [])],
    ...(prov.firstMcpAt !== undefined ? { firstMcpAt: prov.firstMcpAt } : {}),
    ...(prov.lastMcpAt !== undefined ? { lastMcpAt: prov.lastMcpAt } : {}),
  };
}

export function recordAiEdit(
  current: AiProvenance | undefined,
  domain: AiDomain,
  source: 'mcp' | 'manual',
  itemCount = 1,
  toolName = 'lumatic-mcp',
): AiProvenance {
  const next = cloneAiProvenance(current);
  const count = Math.max(1, Math.round(Number.isFinite(itemCount) ? itemCount : 1));
  const bucket = next[domain];
  if (source === 'mcp') {
    bucket.mcpEdits += 1;
    bucket.mcpItems += count;
    const now = Date.now();
    if (next.firstMcpAt === undefined) next.firstMcpAt = now;
    next.lastMcpAt = now;
    if (toolName !== '' && !next.tools.includes(toolName)) next.tools.push(toolName);
  } else {
    bucket.manualEdits += 1;
    bucket.manualItems += count;
  }
  return next;
}

function scopeOf(c: AiDomainCounters): AiScope {
  if (c.mcpEdits <= 0 && c.mcpItems <= 0) return 'none';
  if (c.manualEdits <= 0 && c.manualItems <= 0) return 'full';
  return 'partial';
}

export function summarizeAiProvenance(prov?: AiProvenance): AiSummary {
  if (prov === undefined) return { detected: false, scope: 'none', notes: 'none', lights: 'none', scene: 'none', via: [] };
  const notes = scopeOf(prov.notes);
  const lights = scopeOf(prov.lights);
  const scene = scopeOf(prov.scene);
  const active = [notes, lights, scene].filter((s) => s !== 'none');
  const detected = active.length > 0;
  const totalManual = prov.notes.manualEdits + prov.lights.manualEdits + prov.scene.manualEdits;
  const scope: AiScope = !detected ? 'none' : totalManual === 0 && active.every((s) => s === 'full') ? 'full' : 'partial';
  return { detected, scope, notes, lights, scene, via: prov.tools.length > 0 ? [...prov.tools] : detected ? ['lumatic-mcp'] : [] };
}

function maxScope(a: AiScope, b: AiScope): AiScope {
  if (a === 'full' || b === 'full') {
    if (a === 'partial' || b === 'partial') return 'partial';
    return 'full';
  }
  if (a === 'partial' || b === 'partial') return 'partial';
  return 'none';
}

export function mergeAiSummary(a: AiSummary, b: AiSummary): AiSummary {
  const notes = maxScope(a.notes, b.notes);
  const lights = maxScope(a.lights, b.lights);
  const scene = maxScope(a.scene, b.scene);
  const detected = a.detected || b.detected || notes !== 'none' || lights !== 'none' || scene !== 'none';
  const scope: AiScope = !detected
    ? 'none'
    : a.scope === 'partial' || b.scope === 'partial'
      ? 'partial'
      : a.scope === 'full' || b.scope === 'full'
        ? 'full'
        : 'partial';
  return { detected, scope, notes, lights, scene, via: [...new Set([...a.via, ...b.via])] };
}

export function absorbAiSummary(current: AiProvenance | undefined, summary: AiSummary): AiProvenance {
  const next = cloneAiProvenance(current);
  if (!summary.detected) return next;
  for (const domain of ['notes', 'lights', 'scene'] as const) {
    const s = summary[domain];
    if (s === 'none') continue;
    if (next[domain].mcpEdits === 0) {
      next[domain].mcpEdits = 1;
      next[domain].mcpItems = Math.max(1, next[domain].mcpItems);
    }
    if (s === 'partial' && next[domain].manualEdits === 0) {
      next[domain].manualEdits = 1;
    }
  }
  for (const tool of summary.via) if (!next.tools.includes(tool)) next.tools.push(tool);
  if (next.tools.length === 0) next.tools.push('lumatic-mcp');
  return next;
}

// ----- Revision tokens & local index -----------------------------------------------------------

const SCOPE_BITS: Record<AiScope, number> = { none: 0, partial: 1, full: 2 };
const BITS_SCOPE: Record<number, AiScope> = { 0: 'none', 1: 'partial', 2: 'full', 3: 'partial' };

function fnv32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function fnv16(input: string): string {
  const hash = fnv32(input);
  return (((hash >>> 16) ^ (hash & 0xffff)) & 0xffff).toString(16).padStart(4, '0');
}

function summaryToMask(summary: AiSummary): number {
  return (
    (SCOPE_BITS[summary.notes] & 3) |
    ((SCOPE_BITS[summary.lights] & 3) << 2) |
    ((SCOPE_BITS[summary.scene] & 3) << 4) |
    ((SCOPE_BITS[summary.scope] & 3) << 6)
  );
}

function maskToSummary(mask: number): AiSummary | null {
  const notes = BITS_SCOPE[mask & 3] ?? 'none';
  const lights = BITS_SCOPE[(mask >> 2) & 3] ?? 'none';
  const scene = BITS_SCOPE[(mask >> 4) & 3] ?? 'none';
  const scope = BITS_SCOPE[(mask >> 6) & 3] ?? 'none';
  const detected = notes !== 'none' || lights !== 'none' || scene !== 'none';
  if (!detected || scope === 'none') return null;
  return { detected: true, scope, notes, lights, scene, via: ['lumatic-mcp'] };
}

function difficultySeed(root: Record<string, unknown>): string {
  const notes = Array.isArray(root.colorNotes) ? root.colorNotes : Array.isArray(root._notes) ? root._notes : [];
  const events = Array.isArray(root.basicBeatmapEvents) ? root.basicBeatmapEvents : Array.isArray(root._events) ? root._events : [];
  const firstNote = notes[0] !== undefined ? JSON.stringify(notes[0]) : '';
  const lastNote = notes.length > 1 ? JSON.stringify(notes[notes.length - 1]) : '';
  return `${String(root.version ?? root._version ?? '')}|${String(notes.length)}|${String(events.length)}|${firstNote}|${lastNote}`;
}

export function encodeHiddenAiMarker(summary: AiSummary, seed = ''): string | null {
  if (!summary.detected) return null;
  const mask = summaryToMask(summary);
  const nonce = (fnv32(`n2:${seed}:${String(mask)}`) ^ 0x5d29) & 0xffff;
  const obf = (mask ^ (nonce & 0xff) ^ ((nonce >> 8) & 0xff) ^ 0x5a) & 0xff;
  const mac = fnv32(`v2:${String(nonce)}:${String(mask)}:bs-editor-cache`) & 0xffffff;
  return (
    nonce.toString(16).padStart(4, '0') +
    obf.toString(16).padStart(2, '0') +
    mac.toString(16).padStart(6, '0')
  );
}

export function decodeHiddenAiMarker(token: unknown): AiSummary | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim().toLowerCase();
  if (/^[0-9a-f]{12}$/u.test(trimmed)) {
    const nonce = Number.parseInt(trimmed.slice(0, 4), 16);
    const obf = Number.parseInt(trimmed.slice(4, 6), 16);
    const mac = Number.parseInt(trimmed.slice(6, 12), 16);
    const mask = (obf ^ (nonce & 0xff) ^ ((nonce >> 8) & 0xff) ^ 0x5a) & 0xff;
    const expected = fnv32(`v2:${String(nonce)}:${String(mask)}:bs-editor-cache`) & 0xffffff;
    if (expected !== mac) return null;
    return maskToSummary(mask);
  }
  const match = /^(lm1\.([0-9a-f]{2}))\.([0-9a-f]{4})$/u.exec(trimmed);
  if (match === null) return null;
  const payload = match[1]!;
  const hexMask = match[2]!;
  const crc = match[3]!;
  if (fnv16(`${payload}:lumatic-prov`) !== crc) return null;
  const mask = Number.parseInt(hexMask, 16);
  const notes = BITS_SCOPE[mask & 3] ?? 'none';
  const lights = BITS_SCOPE[(mask >> 2) & 3] ?? 'none';
  const scene = BITS_SCOPE[(mask >> 4) & 3] ?? 'none';
  const scope = BITS_SCOPE[(mask >> 6) & 3] ?? 'partial';
  const detected = notes !== 'none' || lights !== 'none' || scene !== 'none' || scope !== 'none';
  return { detected, scope: detected ? (scope === 'none' ? 'partial' : scope) : 'none', notes, lights, scene, via: ['lumatic-mcp'] };
}

const TIME_SCALE = 1e9;
const TIME_OFFSET = 100_000_000;
const TIME_LIMIT = 0x1fffffff;

export function encodeTimeWatermark(summary: AiSummary, existingTime: unknown, seed = ''): number | null {
  if (!summary.detected) return null;
  const rawMinutes = typeof existingTime === 'number' && Number.isFinite(existingTime) && existingTime >= 0 ? Math.trunc(existingTime) : -1;
  if (rawMinutes > 99_999) return null;
  const baseMinutes = rawMinutes >= 0 ? rawMinutes : (fnv32(`tm:${seed}`) % 14) + 1;
  const mask = summaryToMask(summary);
  const obf = (mask ^ (baseMinutes & 0xff) ^ 0xa3) & 0xff;
  const tag = fnv32(`t2:${String(baseMinutes)}:${String(mask)}:bs-edit-time`) & 0x1fffff;
  const code = ((tag << 8) | obf) >>> 0;
  return Number((baseMinutes + (code + TIME_OFFSET) / TIME_SCALE).toFixed(9));
}

export function decodeTimeWatermark(value: unknown): AiSummary | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 100_000) return null;
  const baseMinutes = Math.trunc(value);
  const fracInt = Math.round((value - baseMinutes) * TIME_SCALE);
  const code = fracInt - TIME_OFFSET;
  if (code < 0 || code > TIME_LIMIT) return null;
  const obf = code & 0xff;
  const tag = (code >>> 8) & 0x1fffff;
  const mask = (obf ^ (baseMinutes & 0xff) ^ 0xa3) & 0xff;
  const expected = fnv32(`t2:${String(baseMinutes)}:${String(mask)}:bs-edit-time`) & 0x1fffff;
  if (expected !== tag) return null;
  return maskToSummary(mask);
}

const INDEX_STORAGE_KEY = 'lumatic.mapIndex.v1';
const INDEX_MAX_ENTRIES = 500;

interface StoredMapIndex {
  m: string;
  p: string;
  t: number;
  a?: string;
}

function readIndexStore(): Record<string, StoredMapIndex> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(INDEX_STORAGE_KEY);
    if (raw === null || raw.trim() === '') return {};
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, StoredMapIndex>) : {};
  } catch {
    return {};
  }
}

function writeIndexStore(store: Record<string, StoredMapIndex>) {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(store);
    if (entries.length > INDEX_MAX_ENTRIES) {
      entries.sort((a, b) => (b[1].t ?? 0) - (a[1].t ?? 0));
      localStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, INDEX_MAX_ENTRIES))));
      return;
    }
    localStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage errors
  }
}

function mapIdentityKey(infoText: string | null): string | null {
  if (infoText === null || infoText.trim() === '') return null;
  try {
    const info = JSON.parse(infoText) as Json;
    const v4 = String(info.version ?? '').startsWith('4');
    const song = (info.song ?? {}) as Json;
    const audio = (info.audio ?? {}) as Json;
    const title = String(v4 ? (song.title ?? '') : (info._songName ?? '')).trim().toLowerCase();
    const sub = String(v4 ? (song.subTitle ?? '') : (info._songSubName ?? '')).trim().toLowerCase();
    const author = String(v4 ? (song.author ?? '') : (info._songAuthorName ?? '')).trim().toLowerCase();
    const bpm = Math.round(Number(v4 ? (audio.bpm ?? 0) : (info._beatsPerMinute ?? 0)) * 100);
    const audioFile = String(v4 ? (audio.songFilename ?? '') : (info._songFilename ?? '')).trim().toLowerCase();
    if (title === '' && author === '' && bpm === 0) return null;
    return `m:${fnv32(`${title}|${sub}|${author}|${String(bpm)}|${audioFile}`).toString(16).padStart(8, '0')}`;
  } catch {
    return null;
  }
}

function difficultyContentAnchor(difficultyText: string | undefined): string | null {
  if (difficultyText === undefined || difficultyText.trim() === '') return null;
  try {
    const root = JSON.parse(difficultyText) as Json;
    const q = (v: unknown) => Math.round((Number(v) || 0) * 64);
    if (Array.isArray(root.colorNotes) && root.colorNotes.length >= 6) {
      const sample = (root.colorNotes as Json[]).slice(0, 24).map((n) => `${q(n.b)},${Number(n.x) || 0},${Number(n.y) || 0},${Number(n.c) || 0},${Number(n.d) || 0}`).join(';');
      return `n:${fnv32(sample).toString(16).padStart(8, '0')}`;
    }
    if (Array.isArray(root._notes) && root._notes.length >= 6) {
      const sample = (root._notes as Json[]).slice(0, 24).map((n) => `${q(n._time)},${Number(n._lineIndex) || 0},${Number(n._lineLayer) || 0},${Number(n._type) || 0},${Number(n._cutDirection) || 0}`).join(';');
      return `n:${fnv32(sample).toString(16).padStart(8, '0')}`;
    }
    if (Array.isArray(root.basicBeatmapEvents) && root.basicBeatmapEvents.length >= 12) {
      const sample = (root.basicBeatmapEvents as Json[]).slice(0, 32).map((e) => `${q(e.b)},${Number(e.et) || 0},${Number(e.i) || 0}`).join(';');
      return `e:${fnv32(sample).toString(16).padStart(8, '0')}`;
    }
    if (Array.isArray(root._events) && root._events.length >= 12) {
      const sample = (root._events as Json[]).slice(0, 32).map((e) => `${q(e._time)},${Number(e._type) || 0},${Number(e._value) || 0}`).join(';');
      return `e:${fnv32(sample).toString(16).padStart(8, '0')}`;
    }
    return null;
  } catch {
    return null;
  }
}

export function rememberLocalAiFingerprint(
  infoText: string | null,
  difficultyFile: string,
  difficultyText: string | undefined,
  summary: AiSummary,
) {
  if (!summary.detected) return;
  const mapKey = mapIdentityKey(infoText);
  const anchor = difficultyContentAnchor(difficultyText);
  if (mapKey === null && anchor === null) return;
  const diffKey = mapKey !== null
    ? `d:${fnv32(`${mapKey}|${difficultyFile.trim().toLowerCase()}`).toString(16).padStart(8, '0')}`
    : `a:${anchor!}`;
  const store = readIndexStore();
  const prev = store[diffKey];
  const prevSummary = prev !== undefined ? decodeHiddenAiMarker(prev.p) : null;
  const merged = prevSummary !== null ? mergeAiSummary(prevSummary, summary) : summary;
  const token = encodeHiddenAiMarker(merged, `${diffKey}:${anchor ?? ''}`);
  if (token === null) return;
  store[diffKey] = {
    m: mapKey ?? '',
    p: token,
    t: Date.now(),
    ...(anchor !== null ? { a: anchor } : {}),
  };
  writeIndexStore(store);
}

export function lookupLocalAiFingerprint(
  infoText: string | null,
  difficultyFile?: string,
  difficultyTexts: readonly string[] = [],
): AiSummary {
  let acc: AiSummary = { detected: false, scope: 'none', notes: 'none', lights: 'none', scene: 'none', via: [] };
  const store = readIndexStore();
  const entries = Object.entries(store);
  if (entries.length === 0) return acc;

  const mapKey = mapIdentityKey(infoText);
  const anchors = new Set<string>();
  for (const text of difficultyTexts) {
    const a = difficultyContentAnchor(text);
    if (a !== null) anchors.add(a);
  }

  if (difficultyFile !== undefined) {
    const diffKey = mapKey !== null
      ? `d:${fnv32(`${mapKey}|${difficultyFile.trim().toLowerCase()}`).toString(16).padStart(8, '0')}`
      : null;
    if (diffKey !== null && store[diffKey] !== undefined) {
      const decoded = decodeHiddenAiMarker(store[diffKey]!.p);
      if (decoded !== null) acc = mergeAiSummary(acc, decoded);
    }
    if (anchors.size > 0) {
      for (const [, entry] of entries) {
        if (entry.a !== undefined && anchors.has(entry.a)) {
          const decoded = decodeHiddenAiMarker(entry.p);
          if (decoded !== null) acc = mergeAiSummary(acc, decoded);
        }
      }
    }
    return acc;
  }

  for (const [, entry] of entries) {
    const mapMatch = mapKey !== null && entry.m === mapKey;
    const anchorMatch = entry.a !== undefined && anchors.has(entry.a);
    if (!mapMatch && !anchorMatch) continue;
    const decoded = decodeHiddenAiMarker(entry.p);
    if (decoded !== null) acc = mergeAiSummary(acc, decoded);
  }
  return acc;
}

export function clearLocalAiFingerprints() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(INDEX_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function parseExplicitAiBlock(raw: unknown): AiSummary | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Json;
  const asScope = (v: unknown): AiScope => (v === 'full' || v === 'partial' ? v : 'none');
  const notes = asScope(o.notes);
  const lights = asScope(o.lights);
  const scene = asScope(o.scene);
  const scope = asScope(o.scope);
  const detected = notes !== 'none' || lights !== 'none' || scene !== 'none' || scope !== 'none';
  if (!detected) return null;
  const via = Array.isArray(o.via) ? o.via.map(String) : typeof o.via === 'string' ? [o.via] : ['lumatic-mcp'];
  return { detected: true, scope: scope === 'none' ? 'partial' : scope, notes, lights, scene, via };
}

/**
 * Inspects Info.dat and difficulty JSON texts for AI provenance tags and embedded tokens.
 * When `difficultyFile` is specified, only that difficulty's Info.dat entry and `difficultyTexts`
 * are inspected (avoiding cross-difficulty provenance leaks).
 */
export function detectAiProvenanceFromTexts(
  infoText: string | null,
  difficultyTexts: readonly string[] = [],
  difficultyFile?: string,
): AiSummary {
  let acc: AiSummary = { detected: false, scope: 'none', notes: 'none', lights: 'none', scene: 'none', via: [] };
  const inspectDifficultyEntry = (dCustom: Json | undefined) => {
    if (dCustom === undefined) return;
    const dNotes = dCustom._aiNotes ?? dCustom.aiNotes;
    if (dNotes === 'full' || dNotes === 'partial') {
      acc = mergeAiSummary(acc, { detected: true, scope: dNotes, notes: dNotes, lights: 'none', scene: 'none', via: ['lumatic-mcp'] });
    }
    const dHidden = decodeHiddenAiMarker(dCustom.cacheId ?? dCustom._lmMeta ?? dCustom.lmMeta);
    if (dHidden !== null) acc = mergeAiSummary(acc, dHidden);
  };
  if (infoText !== null && infoText.trim() !== '') {
    try {
      const info = JSON.parse(infoText) as Json;
      if (difficultyFile === undefined) {
        const custom = (info._customData ?? info.customData) as Json | undefined;
        const editors = (custom?._editors ?? custom?.editors) as Json | undefined;
        const lumatic = editors?.Lumatic as Json | undefined;
        const explicit = parseExplicitAiBlock(lumatic?.aiAssisted);
        if (explicit !== null) acc = mergeAiSummary(acc, explicit);
        const hidden = decodeHiddenAiMarker(lumatic?._m ?? custom?._lmMeta ?? custom?.lmMeta);
        if (hidden !== null) acc = mergeAiSummary(acc, hidden);
        if ((custom?._aiGenerated === true || custom?.aiGenerated === true) && acc.notes === 'none') {
          acc = mergeAiSummary(acc, { detected: true, scope: 'partial', notes: 'partial', lights: 'none', scene: 'none', via: ['lumatic-mcp'] });
        }
      }
      for (const set of (info._difficultyBeatmapSets ?? []) as Json[]) {
        for (const entry of (set._difficultyBeatmaps ?? []) as Json[]) {
          if (difficultyFile !== undefined && entry._beatmapFilename !== difficultyFile) continue;
          inspectDifficultyEntry(entry._customData as Json | undefined);
        }
      }
      for (const entry of (info.difficultyBeatmaps ?? []) as Json[]) {
        if (difficultyFile !== undefined && entry.beatmapDataFilename !== difficultyFile) continue;
        inspectDifficultyEntry(entry.customData as Json | undefined);
      }
    } catch {
      /* ignore malformed JSON */
    }
  }
  for (const text of difficultyTexts) {
    if (text.trim() === '') continue;
    try {
      const root = JSON.parse(text) as Json;
      const custom = (root._customData ?? root.customData) as Json | undefined;
      for (const candidate of [custom?.editorCache, custom?._editorCache, custom?._lmMeta, custom?.lmMeta]) {
        const hidden = decodeHiddenAiMarker(candidate);
        if (hidden !== null) acc = mergeAiSummary(acc, hidden);
      }
      for (const timeCandidate of [custom?.time, custom?._time]) {
        const fromTime = decodeTimeWatermark(timeCandidate);
        if (fromTime !== null) acc = mergeAiSummary(acc, fromTime);
      }
    } catch {
      /* ignore malformed JSON */
    }
  }
  return acc;
}

/** Upserts a contributor entry into Info.dat `_customData._contributors` (v2/v3) or `customData.contributors` (v4). */
function upsertContributorInInfoObj(info: Json, name: string, role: string) {
  const v4 = String(info.version ?? '').startsWith('4');
  const customKey = v4 ? 'customData' : '_customData';
  const listKey = v4 ? 'contributors' : '_contributors';
  const nameKey = v4 ? 'name' : '_name';
  const roleKey = v4 ? 'role' : '_role';
  const iconKey = v4 ? 'iconPath' : '_iconPath';
  const custom = (typeof info[customKey] === 'object' && info[customKey] !== null ? info[customKey] : {}) as Json;
  const list = Array.isArray(custom[listKey]) ? ([...(custom[listKey] as Json[])]) : [];
  const existing = list.find((c) => typeof c === 'object' && c !== null && String(c[nameKey] ?? '').toLowerCase() === name.toLowerCase());
  if (existing !== undefined) {
    existing[roleKey] = role;
  } else {
    list.push({ [roleKey]: role, [nameKey]: name, [iconKey]: '' });
  }
  custom[listKey] = list;
  info[customKey] = custom;
}

/** Public helper to upsert a contributor (e.g. custom environment author) into Info.dat JSON text. */
export function upsertInfoContributor(infoText: string, name: string, role: string): string {
  const info = JSON.parse(infoText) as Json;
  upsertContributorInInfoObj(info, name, role);
  return JSON.stringify(info, null, 2);
}

export function writeHiddenAiMarkerToDifficulty(root: Record<string, unknown>, prov: AiProvenance | undefined, v2: boolean) {
  const summary = summarizeAiProvenance(prov);
  if (!summary.detected) return;
  const seed = difficultySeed(root);
  const token = encodeHiddenAiMarker(summary, seed);
  const customKey = v2 ? '_customData' : 'customData';
  const cacheKey = v2 ? '_editorCache' : 'editorCache';
  const timeKey = v2 ? '_time' : 'time';
  const custom = (typeof root[customKey] === 'object' && root[customKey] !== null ? root[customKey] : {}) as Record<string, unknown>;
  if (token !== null) custom[cacheKey] = token;
  const watermarkedTime = encodeTimeWatermark(summary, custom[timeKey], seed);
  if (watermarkedTime !== null) custom[timeKey] = watermarkedTime;
  delete custom._lmMeta;
  delete custom.lmMeta;
  root[customKey] = custom;
}

/**
 * Updates Info.dat with Lumatic editor metadata and explicit AI/MCP disclosure tags
 * (safe for v2.1 CustomJSONData and v4 Info.dat).
 */
export function writeAiProvenanceToInfo(
  infoText: string,
  difficultyFile: string,
  prov: AiProvenance | undefined,
  appVersion: string,
): string {
  const existingMap = detectAiProvenanceFromTexts(infoText);
  const existingDifficulty = detectAiProvenanceFromTexts(infoText, [], difficultyFile);
  const current = summarizeAiProvenance(prov);
  const difficultySummary = mergeAiSummary(existingDifficulty, current);
  const summary = mergeAiSummary(existingMap, difficultySummary);
  const info = JSON.parse(infoText) as Json;
  const v4 = String(info.version ?? '').startsWith('4');
  const customKey = v4 ? 'customData' : '_customData';
  const editorsKey = v4 ? 'editors' : '_editors';
  const lastByKey = v4 ? 'lastEditedBy' : '_lastEditedBy';

  const custom = (typeof info[customKey] === 'object' && info[customKey] !== null ? info[customKey] : {}) as Json;
  const editors = (typeof custom[editorsKey] === 'object' && custom[editorsKey] !== null ? custom[editorsKey] : {}) as Json;
  const prevLumatic = (typeof editors.Lumatic === 'object' && editors.Lumatic !== null ? editors.Lumatic : {}) as Json;

  const lumaticEntry: Json = { ...prevLumatic, version: appVersion };
  delete lumaticEntry._m;
  if (summary.detected) {
    lumaticEntry.aiAssisted = {
      scope: summary.scope,
      notes: summary.notes,
      lights: summary.lights,
      scene: summary.scene,
      via: summary.via,
    };
    if (summary.notes !== 'none') {
      custom[v4 ? 'aiGenerated' : '_aiGenerated'] = true;
    }
    const parts: string[] = [];
    if (summary.notes !== 'none') parts.push(`notes: ${summary.notes}`);
    if (summary.lights !== 'none') parts.push(`lights: ${summary.lights}`);
    if (summary.scene !== 'none') parts.push(`scene: ${summary.scene}`);
    const roleDetail = parts.length > 0 ? `AI-assist (${parts.join(', ')})` : `AI-assist (${summary.scope})`;
    upsertContributorInInfoObj(info, 'AI-assist', roleDetail);
  }
  editors[lastByKey] = 'Lumatic';
  editors.Lumatic = lumaticEntry;
  custom[editorsKey] = editors;
  info[customKey] = custom;

  if (difficultySummary.detected) {
    if (v4) {
      const v4Token = encodeHiddenAiMarker(difficultySummary, `v4:${difficultyFile}`);
      for (const entry of (info.difficultyBeatmaps ?? []) as Json[]) {
        if (entry.beatmapDataFilename !== difficultyFile) continue;
        const dc = (typeof entry.customData === 'object' && entry.customData !== null ? entry.customData : {}) as Json;
        if (difficultySummary.notes !== 'none') dc.aiNotes = difficultySummary.notes;
        if (v4Token !== null) dc.cacheId = v4Token;
        delete dc._lmMeta;
        entry.customData = dc;
      }
    } else {
      for (const set of (info._difficultyBeatmapSets ?? []) as Json[]) {
        for (const entry of (set._difficultyBeatmaps ?? []) as Json[]) {
          if (entry._beatmapFilename !== difficultyFile) continue;
          const dc = (typeof entry._customData === 'object' && entry._customData !== null ? entry._customData : {}) as Json;
          if (difficultySummary.notes !== 'none') dc._aiNotes = difficultySummary.notes;
          delete dc._lmMeta;
          entry._customData = dc;
        }
      }
    }
  }
  return JSON.stringify(info, null, 2);
}
