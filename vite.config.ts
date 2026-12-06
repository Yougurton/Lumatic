import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import type { OutputBundle } from 'rollup';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const publicRoot = fileURLToPath(new URL('./public', import.meta.url));
const buildRoot = fileURLToPath(new URL('./dist', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

function offlineServiceWorker(): Plugin {
  const sourcePath = fileURLToPath(new URL('./src/web/service-worker.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');

  function publicFiles(directory: string, prefix = ''): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      const absolute = path.join(directory, entry.name);
      return entry.isDirectory() ? publicFiles(absolute, relative) : [relative.replaceAll('\\', '/')];
    });
  }

  function shellManifest(bundle: OutputBundle) {
    const files = new Set<string>(['editor.html']);
    const assetKeys = Object.keys(bundle).filter(
      (file) => /^assets\/.*\.(?:m?js|css|wasm|woff2?|ttf)$/iu.test(file) && existsSync(path.join(buildRoot, file)),
    );
    const assetByBase = assetKeys.map((file) => ({ file, base: file.slice('assets/'.length) }));

    // Walk only chunks and workers reachable from editor.html (excluding website, preview, and dead chunks).
    const visited = new Set<string>();
    const queue: string[] = [];
    const enqueue = (file: string | undefined) => {
      if (file === undefined || visited.has(file)) return;
      if (!existsSync(path.join(buildRoot, file))) return;
      visited.add(file);
      queue.push(file);
    };

    const editorHtmlPath = path.join(buildRoot, 'editor.html');
    if (existsSync(editorHtmlPath)) {
      const editorHtml = readFileSync(editorHtmlPath, 'utf8');
      for (const match of editorHtml.matchAll(/(?:src|href)=["'](?:\.\/)?(assets\/[^"'?#]+)["']/gu)) {
        enqueue(match[1]);
      }
    }
    for (const [file, item] of Object.entries(bundle)) {
      if (item.type === 'chunk' && item.isEntry && item.name === 'editor') enqueue(file);
    }

    while (queue.length > 0) {
      const file = queue.shift()!;
      files.add(file);
      const item = bundle[file];
      if (item === undefined) continue;
      if (item.type === 'chunk') {
        for (const dep of item.imports) enqueue(dep);
        for (const dep of item.dynamicImports) enqueue(dep);
        for (const dep of item.referencedFiles) enqueue(dep);
        const meta = (item as { viteMetadata?: { importedCss?: Set<string>; importedAssets?: Set<string> } }).viteMetadata;
        if (meta?.importedCss !== undefined) for (const dep of meta.importedCss) enqueue(dep);
        if (meta?.importedAssets !== undefined) for (const dep of meta.importedAssets) enqueue(dep);
        for (const candidate of assetByBase) {
          if (!visited.has(candidate.file) && item.code.includes(candidate.base)) enqueue(candidate.file);
        }
      } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
        const text = typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
        for (const candidate of assetByBase) {
          if (!visited.has(candidate.file) && text.includes(candidate.base)) enqueue(candidate.file);
        }
      }
    }

    // Small shared assets used by editor tools without belonging to any one Beat Saber
    // environment. Website fonts remain excluded; environment definitions stay request-cached.
    for (const file of publicFiles(publicRoot)) {
      if (/^textures\//u.test(file) || /^(?:icon\.png|favicon\.png|lumatic-wordmark\.svg)$/u.test(file)) {
        files.add(file);
      }
    }
    if (existsSync(path.join(publicRoot, 'environments/textures/bloomfog-alpha-mask.png'))) {
      files.add('environments/textures/bloomfog-alpha-mask.png');
    }

    return [...files].sort();
  }

  return {
    name: 'lumatic-offline-service-worker',
    writeBundle(_options, bundle) {
      const files = shellManifest(bundle);
      const hash = createHash('sha256');
      hash.update(source);
      hash.update(files.join('\n'));
      for (const file of files) {
        const builtFile = path.join(buildRoot, file);
        const sourceFile = path.join(publicRoot, file);
        if (existsSync(builtFile)) hash.update(readFileSync(builtFile));
        else if (existsSync(sourceFile)) hash.update(readFileSync(sourceFile));
      }
      const cacheVersion = hash.digest('hex').slice(0, 16);
      const worker = source
        .replace('__LUMATIC_SHELL_VERSION__', cacheVersion)
        .replace('__LUMATIC_SHELL_FILES__', JSON.stringify(files));
      writeFileSync(path.join(buildRoot, 'service-worker.js'), worker);
    },
  };
}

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
  plugins: [servePageSources, offlineServiceWorker()],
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
