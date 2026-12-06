// SPDX-License-Identifier: GPL-2.0-only

const SHELL_PREFIX = 'lumatic-shell-';
const ENVIRONMENT_CACHE = 'lumatic-environments-v1';

export interface OfflineCacheSummary {
  bytes: number;
  files: number;
  environments: number;
}

async function responseSize(response: Response): Promise<number> {
  const reader = response.body?.getReader();
  if (reader === undefined) return 0;
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes;
      bytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Counts only Lumatic's service-worker caches; map files and other browser storage are excluded. */
export async function offlineCacheSummary(): Promise<OfflineCacheSummary | null> {
  if (typeof caches === 'undefined') return null;
  const names = (await caches.keys()).filter((name) => name.startsWith(SHELL_PREFIX) || name === ENVIRONMENT_CACHE);
  const environments = new Set<string>();
  let bytes = 0;
  let files = 0;

  for (const name of names) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const response = await cache.match(request, { ignoreVary: true });
      if (response === undefined) continue;
      try {
        bytes += await responseSize(response);
        files++;
      } catch {
        // A single unreadable cache entry should not hide the rest of the estimate.
      }
      if (name === ENVIRONMENT_CACHE) {
        const path = new URL(request.url).pathname;
        const environment = /\/(?:environments|custom-envs)\/([^/]+)\.json$/u.exec(path)?.[1];
        if (environment !== undefined) environments.add(environment);
      }
    }
  }
  return { bytes, files, environments: environments.size };
}

/** Remove only on-demand environment data; keep the editor shell available offline. */
export async function clearDownloadedEnvironments(): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  return caches.delete(ENVIRONMENT_CACHE);
}
