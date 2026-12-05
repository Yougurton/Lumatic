import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// The app:// protocol, GitHub Pages subpaths and file:// all load the pages off a
// directory that is not a server root, so every asset must resolve with a relative
// path — hence base: './'.
// (@swc/helpers is Apache-2.0, which can't go into a GPL-2.0-only program: the few of its helpers
// wasm-media-encoders asks for are our own — src/shims/swc)
const swcHelpers = { find: /^@swc\/helpers\/_\/(_[a-z_]+)$/, replacement: fileURLToPath(new URL('./src/shims/swc/$1.ts', import.meta.url)) };
const servePageSources: Plugin = {
  name: 'serve-page-sources',
  resolveId(source) {
    // Vite pre-transforms module scripts referenced by the HTML before the
    // dev-server middleware sees the browser request.
    if (source.startsWith('/src/')) return path.resolve(projectRoot, source.slice(1));
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, _response, next) => {
      const url = request.url;
      if (url === undefined) {
        next();
        return;
      }
      const queryAt = url.indexOf('?');
      const pathname = queryAt < 0 ? url : url.slice(0, queryAt);
      if (!pathname.startsWith('/src/')) {
        next();
        return;
      }
      const query = queryAt < 0 ? '' : url.slice(queryAt);
      const source = path.resolve(projectRoot, pathname.slice(1)).replaceAll('\\', '/');
      request.url = `/@fs/${encodeURI(source)}${query}`;
      next();
    });
  },
};

export default defineConfig({
  root: fileURLToPath(new URL('./pages', import.meta.url)),
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  base: './',
  // HTML lives in /pages while its TypeScript/CSS sources stay in /src.
  // Resolve their root-relative URLs from the project root in dev; Vite's
  // build pipeline already resolves the same paths from each HTML file.
  plugins: [servePageSources],
  resolve: { alias: [swcHelpers] },
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    target: 'esnext',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 20000,
    rollupOptions: {
      input: {
        editor: fileURLToPath(new URL('./pages/editor.html', import.meta.url)),
        home: fileURLToPath(new URL('./pages/index.html', import.meta.url)),
        preview: fileURLToPath(new URL('./pages/preview.html', import.meta.url)),
        manual: fileURLToPath(new URL('./pages/manual.html', import.meta.url)),
        privacy: fileURLToPath(new URL('./pages/privacy.html', import.meta.url)),
        terms: fileURLToPath(new URL('./pages/terms.html', import.meta.url)),
        licensing: fileURLToPath(new URL('./pages/licensing.html', import.meta.url)),
        supporters: fileURLToPath(new URL('./pages/supporters.html', import.meta.url)),
      },
    },
  },
  worker: {
    format: 'es',
    plugins: () => [],
  },
});
