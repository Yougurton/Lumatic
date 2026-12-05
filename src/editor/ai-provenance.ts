// SPDX-License-Identifier: GPL-2.0-only

/**
 * Tracks whether a Beat Saber map's notes, lighting, or 3D scene were edited through Lumatic's
 * MCP automation tools (AI agents) vs manually by a human mapper, writes transparent metadata
 * to Info.dat, embeds a compact resilient marker in Info.dat & difficulty customData, and
 * surfaces BeatSaver compliance reminders (BeatSaver strictly requires declaring AI-placed notes).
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

/** Merge two summaries keeping the stronger AI detection (used when recovering from hidden markers). */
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

/** Ensures a project's provenance remembers previously recovered marker flags even if Info.dat was edited. */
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

// ----- Compact resilient marker (neutral field name, CRC-checked bitmask) ---------------------

const SCOPE_BITS: Record<AiScope, number> = { none: 0, partial: 1, full: 2 };
const BITS_SCOPE: Record<number, AiScope> = { 0: 'none', 1: 'partial', 2: 'full', 3: 'partial' };

function fnv16(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (((hash >>> 16) ^ (hash & 0xffff)) & 0xffff).toString(16).padStart(4, '0');
}

/**
 * Encodes AI provenance summary into a compact, neutral-looking verification token:
 * `lm1.<2-hex-mask>.<4-hex-crc>`. Safe for all Beat Saber / CustomJSONData parsers.
 */
export function encodeHiddenAiMarker(summary: AiSummary): string | null {
  if (!summary.detected) return null;
  const mask =
    (SCOPE_BITS[summary.notes] & 3) |
    ((SCOPE_BITS[summary.lights] & 3) << 2) |
    ((SCOPE_BITS[summary.scene] & 3) << 4) |
    ((SCOPE_BITS[summary.scope] & 3) << 6);
  const payload = `lm1.${mask.toString(16).padStart(2, '0')}`;
  return `${payload}.${fnv16(`${payload}:lumatic-prov`)}`;
}

export function decodeHiddenAiMarker(token: unknown): AiSummary | null {
  if (typeof token !== 'string') return null;
  const match = /^(lm1\.([0-9a-f]{2}))\.([0-9a-f]{4})$/iu.exec(token.trim());
  if (match === null) return null;
  const payload = match[1]!.toLowerCase();
  const hexMask = match[2]!.toLowerCase();
  const crc = match[3]!.toLowerCase();
  if (fnv16(`${payload}:lumatic-prov`) !== crc) return null;
  const mask = Number.parseInt(hexMask, 16);
  const notes = BITS_SCOPE[mask & 3] ?? 'none';
  const lights = BITS_SCOPE[(mask >> 2) & 3] ?? 'none';
  const scene = BITS_SCOPE[(mask >> 4) & 3] ?? 'none';
  const scope = BITS_SCOPE[(mask >> 6) & 3] ?? 'partial';
  const detected = notes !== 'none' || lights !== 'none' || scene !== 'none' || scope !== 'none';
  return { detected, scope: detected ? (scope === 'none' ? 'partial' : scope) : 'none', notes, lights, scene, via: detected ? ['lumatic-mcp'] : [] };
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
 * Inspects Info.dat and any difficulty JSON texts for either explicit AI provenance tags
 * or hidden verification markers (`_m` / `_lmMeta`).
 */
export function detectAiProvenanceFromTexts(infoText: string | null, difficultyTexts: readonly string[] = []): AiSummary {
  let acc: AiSummary = { detected: false, scope: 'none', notes: 'none', lights: 'none', scene: 'none', via: [] };
  if (infoText !== null && infoText.trim() !== '') {
    try {
      const info = JSON.parse(infoText) as Json;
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
      // Check difficulty-level markers in Info.dat
      for (const set of (info._difficultyBeatmapSets ?? []) as Json[]) {
        for (const entry of (set._difficultyBeatmaps ?? []) as Json[]) {
          const dCustom = entry._customData as Json | undefined;
          const dNotes = dCustom?._aiNotes;
          if (dNotes === 'full' || dNotes === 'partial') {
            acc = mergeAiSummary(acc, { detected: true, scope: dNotes, notes: dNotes, lights: 'none', scene: 'none', via: ['lumatic-mcp'] });
          }
          const dHidden = decodeHiddenAiMarker(dCustom?._lmMeta);
          if (dHidden !== null) acc = mergeAiSummary(acc, dHidden);
        }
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
      const hidden = decodeHiddenAiMarker(custom?._lmMeta ?? custom?.lmMeta);
      if (hidden !== null) acc = mergeAiSummary(acc, hidden);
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

/** Writes the hidden marker into a difficulty JSON object's customData without touching notes/timings. */
export function writeHiddenAiMarkerToDifficulty(root: Record<string, unknown>, prov: AiProvenance | undefined, v2: boolean) {
  const summary = summarizeAiProvenance(prov);
  const marker = encodeHiddenAiMarker(summary);
  if (marker === null) return;
  const customKey = v2 ? '_customData' : 'customData';
  const custom = (typeof root[customKey] === 'object' && root[customKey] !== null ? root[customKey] : {}) as Record<string, unknown>;
  custom._lmMeta = marker;
  root[customKey] = custom;
}

/**
 * Updates Info.dat with Lumatic editor metadata, explicit AI/MCP disclosure tags, and the
 * hidden verification marker (safe for v2.1 CustomJSONData and v4 Info.dat).
 */
export function writeAiProvenanceToInfo(
  infoText: string,
  difficultyFile: string,
  prov: AiProvenance | undefined,
  appVersion: string,
): string {
  const existing = detectAiProvenanceFromTexts(infoText);
  const current = summarizeAiProvenance(prov);
  const summary = mergeAiSummary(existing, current);
  const marker = encodeHiddenAiMarker(summary);
  const info = JSON.parse(infoText) as Json;
  const v4 = String(info.version ?? '').startsWith('4');
  const customKey = v4 ? 'customData' : '_customData';
  const editorsKey = v4 ? 'editors' : '_editors';
  const lastByKey = v4 ? 'lastEditedBy' : '_lastEditedBy';

  const custom = (typeof info[customKey] === 'object' && info[customKey] !== null ? info[customKey] : {}) as Json;
  const editors = (typeof custom[editorsKey] === 'object' && custom[editorsKey] !== null ? custom[editorsKey] : {}) as Json;
  const prevLumatic = (typeof editors.Lumatic === 'object' && editors.Lumatic !== null ? editors.Lumatic : {}) as Json;

  const lumaticEntry: Json = { ...prevLumatic, version: appVersion };
  if (summary.detected) {
    lumaticEntry.aiAssisted = {
      scope: summary.scope,
      notes: summary.notes,
      lights: summary.lights,
      scene: summary.scene,
      via: summary.via,
    };
    if (marker !== null) lumaticEntry._m = marker;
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

  // Difficulty-level AI notes flag + hidden marker (only when AI was detected)
  if (summary.detected) {
    if (v4) {
      for (const entry of (info.difficultyBeatmaps ?? []) as Json[]) {
        if (entry.beatmapDataFilename !== difficultyFile) continue;
        const dc = (typeof entry.customData === 'object' && entry.customData !== null ? entry.customData : {}) as Json;
        if (summary.notes !== 'none') dc.aiNotes = summary.notes;
        if (marker !== null) dc._lmMeta = marker;
        entry.customData = dc;
      }
    } else {
      for (const set of (info._difficultyBeatmapSets ?? []) as Json[]) {
        for (const entry of (set._difficultyBeatmaps ?? []) as Json[]) {
          if (entry._beatmapFilename !== difficultyFile) continue;
          const dc = (typeof entry._customData === 'object' && entry._customData !== null ? entry._customData : {}) as Json;
          if (summary.notes !== 'none') dc._aiNotes = summary.notes;
          if (marker !== null) dc._lmMeta = marker;
          entry._customData = dc;
        }
      }
    }
  }
  return JSON.stringify(info, null, 2);
}
