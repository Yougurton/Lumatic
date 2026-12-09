// SPDX-License-Identifier: GPL-2.0-only
import { BrowserWindow, dialog } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gameInstallations } from './map-library';

export interface LocalReplayEntry {
  path: string;
  name: string;
  source: 'BeatLeader' | 'ScoreSaber';
  gameVersion: string;
  modified: number;
  size: number;
}

const MAX_LOCAL_REPLAYS = 80;

function normalizePath(value: string) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithin(root: string, target: string) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function replayRoots(gameFolder: string): Promise<{ dir: string; source: LocalReplayEntry['source']; version: string }[]> {
  const installs = await gameInstallations(gameFolder);
  const roots: { dir: string; source: LocalReplayEntry['source']; version: string }[] = [];
  for (const install of installs) {
    roots.push(
      { dir: path.join(install.folder, 'UserData', 'BeatLeader', 'Replays'), source: 'BeatLeader', version: install.version },
      { dir: path.join(install.folder, 'UserData', 'BeatLeader', 'LocalReplays'), source: 'BeatLeader', version: install.version },
      { dir: path.join(install.folder, 'UserData', 'ScoreSaber', 'Replays'), source: 'ScoreSaber', version: install.version },
    );
  }
  return roots;
}

async function collectReplays(
  dir: string,
  source: LocalReplayEntry['source'],
  gameVersion: string,
  depth: number,
  out: LocalReplayEntry[],
  seen: Set<string>,
) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) await collectReplays(full, source, gameVersion, depth - 1, out, seen);
      continue;
    }
    if (!entry.isFile() || !/\.(bsor|dat)$/iu.test(entry.name)) continue;
    const key = normalizePath(full);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const stat = await fs.stat(full);
      out.push({
        path: full,
        name: entry.name,
        source,
        gameVersion,
        modified: stat.mtimeMs,
        size: stat.size,
      });
    } catch {
      // ignore unreadable entries
    }
  }
}

export async function listLocalReplays(gameFolder: string): Promise<LocalReplayEntry[]> {
  if (gameFolder.trim() === '') return [];
  const roots = await replayRoots(gameFolder);
  const out: LocalReplayEntry[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    await collectReplays(root.dir, root.source, root.version, 1, out, seen);
  }
  out.sort((a, b) => b.modified - a.modified);
  return out.slice(0, MAX_LOCAL_REPLAYS);
}

export async function readLocalReplay(filePath: string, gameFolder: string): Promise<ArrayBuffer> {
  if (!/\.(bsor|dat)$/iu.test(filePath)) {
    throw new Error('unsupported replay file extension');
  }
  const roots = await replayRoots(gameFolder);
  const allowed = roots.some((root) => isWithin(root.dir, filePath));
  if (!allowed) {
    throw new Error('replay file is outside Beat Saber UserData Replays folders');
  }
  const data = await fs.readFile(filePath);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
}

export async function pickReplayFile(
  owner: BrowserWindow | null,
  title: string,
): Promise<{ name: string; data: ArrayBuffer } | null> {
  const options = {
    title,
    properties: ['openFile' as const],
    filters: [
      { name: 'Beat Saber Replays', extensions: ['bsor', 'dat'] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
  const result = owner === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(owner, options);
  if (result.canceled || result.filePaths[0] === undefined) return null;
  const filePath = result.filePaths[0];
  const data = await fs.readFile(filePath);
  return {
    name: path.basename(filePath),
    data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  };
}
