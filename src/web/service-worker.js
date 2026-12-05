// SPDX-License-Identifier: GPL-2.0-only

const SHELL_CACHE = 'lumatic-shell-__LUMATIC_SHELL_VERSION__';
const ENVIRONMENT_CACHE = 'lumatic-environments-v1';
const SHELL_FILES = __LUMATIC_SHELL_FILES__;

const scopeUrl = new URL(self.registration.scope);
const editorUrl = new URL('editor.html', scopeUrl);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const requests = SHELL_FILES.map((file) => new Request(new URL(file, scopeUrl), { cache: 'reload' }));
      await cache.addAll(requests);
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('lumatic-shell-') && name !== SHELL_CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  // New versions wait until the editor explicitly confirms that it is safe to reload.
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

function isInScope(url) {
  return url.origin === scopeUrl.origin && url.pathname.startsWith(scopeUrl.pathname);
}

function isEnvironmentResource(url) {
  const path = url.pathname.slice(scopeUrl.pathname.length);
  if (path === 'environments/textures/bloomfog-alpha-mask.png') return false;
  return path.startsWith('environments/') || /^custom-envs\/[^/]+\.json$/u.test(path);
}

function isShellResource(request, url) {
  const path = url.pathname.slice(scopeUrl.pathname.length);
  if (path === 'environments/textures/bloomfog-alpha-mask.png') return true;
  if (/^assets\/.*\.(?:m?js|css|wasm|woff2?|ttf)$/iu.test(path)) return true;
  if (/^(?:textures|fonts|models)\//u.test(path)) return true;
  return /^(?:icon\.png|favicon\.png|lumatic-wordmark\.svg)$/u.test(path);
}

async function editorNavigation(request) {
  let cache;
  try {
    cache = await caches.open(SHELL_CACHE);
  } catch {
    cache = null;
  }
  try {
    const response = await fetch(request);
    if (response.ok && cache !== null) {
      try {
        await cache.put(editorUrl, response.clone());
      } catch {
        // Keep the online page usable if browser storage is full or unavailable.
      }
    }
    return response;
  } catch {
    const cached = cache === null ? undefined : await cache.match(editorUrl, { ignoreVary: true });
    if (cached !== undefined) return cached;
    return new Response('Lumatic is unavailable offline. Open the editor once while connected to prepare it for offline use.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function environmentResource(request) {
  let cache;
  try {
    cache = await caches.open(ENVIRONMENT_CACHE);
  } catch {
    cache = null;
  }
  try {
    const response = await fetch(request);
    if (response.ok && cache !== null) {
      try {
        await cache.put(request, response.clone());
      } catch {
        // A quota limit must not prevent the environment from loading online.
      }
    }
    return response;
  } catch {
    const cached = cache === null ? undefined : await cache.match(request, { ignoreVary: true });
    if (cached !== undefined) return cached;
    return new Response(
      'This environment has not been cached yet. Connect to the internet and open it once, then it will be available offline.',
      { status: 504, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  }
}

async function shellResource(request) {
  let cache;
  try {
    cache = await caches.open(SHELL_CACHE);
  } catch {
    cache = null;
  }
  const cached = cache === null ? undefined : await cache.match(request, { ignoreVary: true });
  if (cached !== undefined) return cached;

  try {
    const response = await fetch(request);
    if (response.ok && cache !== null) {
      try {
        await cache.put(request, response.clone());
      } catch {
        // A storage failure must not stop tools while the browser is online.
      }
    }
    return response;
  } catch {
    return new Response('This Lumatic resource is not available offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (!isInScope(url)) return;

  if (request.mode === 'navigate' && url.pathname === editorUrl.pathname) {
    event.respondWith(editorNavigation(request));
    return;
  }

  if (isEnvironmentResource(url)) {
    event.respondWith(environmentResource(request));
    return;
  }

  if (isShellResource(request, url)) event.respondWith(shellResource(request));
});
