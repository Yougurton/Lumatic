// SPDX-License-Identifier: GPL-2.0-only
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';

import { log } from './log';

export interface AutomationWindows {
  editor: () => BrowserWindow | null;
  preview: () => BrowserWindow | null;
}

/** Where capture series are written (PNG for viewing + raw BGRA for pixel diffs). */
const CAPTURE_DIR = path.join(os.tmpdir(), 'lumatic-captures');

interface CaptureJob {
  jobId: string;
  status: 'running' | 'done' | 'error';
  progress: number;
  total: number;
  result?: unknown;
  error?: string;
}

const captureJobs = new Map<string, CaptureJob>();

async function runCaptureSeries(
  windows: AutomationWindows,
  opts: {
    count: number;
    intervalMs: number;
    target: 'preview' | 'editor';
    fromBeat?: number;
    play?: boolean;
    autoPause?: boolean;
  },
  onProgress?: (done: number) => void,
) {
  const window_ = opts.target === 'preview' ? windows.preview() : windows.editor();
  if (window_ === null || window_.isDestroyed()) throw new Error('the window is not available');
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const stamp = `${opts.target}-${Date.now().toString(36)}`;
  const files: string[] = [];
  const frames: { file: string; beat: number | null; elapsedMs: number }[] = [];
  const diffs: unknown[] = [];
  let previous: Buffer | null = null;
  let width = 0;
  let height = 0;
  const startedAt = Date.now();
  const autoPause = opts.autoPause !== false;
  let startedPlaying = false;
  try {
    if (opts.fromBeat !== undefined && Number.isFinite(opts.fromBeat)) {
      await runInPage(windows.editor(), `window.chroeditor.automation.seek(${JSON.stringify(opts.fromBeat)})`);
      await runInPage(windows.editor(), 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    }
    if (opts.play === true) {
      await runInPage(windows.editor(), 'window.chroeditor.automation.play()');
      startedPlaying = true;
    }
    for (let index = 0; index < opts.count; index += 1) {
      const frameStart = Date.now();
      const beatVal = (await runInPage(windows.editor(), 'window.chroeditor.automation.state()?.beat ?? null').catch(() => null)) as number | null;
      const image = await window_.webContents.capturePage();
      const size = image.getSize();
      if (width === 0) {
        width = size.width;
        height = size.height;
      }
      const name = `${stamp}-${String(index).padStart(2, '0')}`;
      const file = `${name}.png`;
      fs.writeFileSync(path.join(CAPTURE_DIR, file), image.toPNG());
      const raw = image.toBitmap();
      fs.writeFileSync(path.join(CAPTURE_DIR, `${name}.raw`), raw);
      files.push(file);
      frames.push({ file, beat: typeof beatVal === 'number' ? Math.round(beatVal * 1000) / 1000 : null, elapsedMs: Date.now() - startedAt });
      if (previous !== null && previous.length === raw.length && width > 0) {
        const comparison = compareRaw(previous, raw, width, height);
        diffs.push({ index, ...comparison });
      }
      previous = raw;
      onProgress?.(index + 1);
      if (index + 1 < opts.count) {
        const waitMs = Math.max(0, opts.intervalMs - (Date.now() - frameStart));
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  } finally {
    if (startedPlaying && autoPause) {
      await runInPage(windows.editor(), 'window.chroeditor.automation.pause()').catch(() => undefined);
    }
  }
  const meta = { ok: true, dir: CAPTURE_DIR, target: opts.target, width, height, files, frames, diffs };
  fs.writeFileSync(path.join(CAPTURE_DIR, `${stamp}.json`), JSON.stringify(meta));
  return meta;
}

const json = (response: http.ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
};

async function runInPage(window: BrowserWindow | null, expression: string) {
  if (window === null || window.isDestroyed()) throw new Error('the editor window is not available');
  return window.webContents.executeJavaScript(expression, true);
}

async function capture(window: BrowserWindow | null): Promise<string> {
  if (window === null || window.isDestroyed()) throw new Error('the window is not available');
  const image = await window.webContents.capturePage();
  return image.toPNG().toString('base64');
}

/** Compare two raw BGRA bitmaps of the same size: how much and where they differ. This is how an
 *  agent sees flicker — a series of captures at one beat must produce (near) identical frames. */
function compareRaw(a: Buffer, b: Buffer, width: number, height: number, threshold = 6) {
  let total = 0;
  let changedPixels = 0;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = -1;
  let y1 = -1;
  for (let offset = 0; offset + 3 < a.length; offset += 4) {
    const delta =
      Math.abs(a[offset]! - b[offset]!) +
      Math.abs(a[offset + 1]! - b[offset + 1]!) +
      Math.abs(a[offset + 2]! - b[offset + 2]!) +
      Math.abs(a[offset + 3]! - b[offset + 3]!);
    total += delta;
    if (delta > threshold) {
      changedPixels += 1;
      const pixel = offset / 4;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const pixels = width * height;
  const bbox =
    x1 < 0 ? null : { x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1) };
  return {
    meanDiff: Math.round((total / Math.max(pixels, 1)) * 1000) / 1000,
    changedPixels,
    changedRatio: Math.round((changedPixels / Math.max(pixels, 1)) * 100000) / 100000,
    bbox,
  };
}

/** PNG header: width/height live at fixed offsets (signature + IHDR length/type). */
function pngSize(file: string): { width: number; height: number } {
  const header = fs.readFileSync(file);
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
}

async function route(request: http.IncomingMessage, response: http.ServerResponse, windows: AutomationWindows) {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  switch (`${request.method} ${url.pathname}`) {
    case 'GET /state': {
      const state = await runInPage(windows.editor(), 'window.chroeditor.automation.state()');
      json(response, 200, state);
      return;
    }
    case 'POST /seek': {
      const body = JSON.parse(await readBody(request)) as { beat?: unknown };
      const beat = Number(body.beat);
      if (!Number.isFinite(beat)) throw new Error('beat must be a number');
      await runInPage(windows.editor(), `window.chroeditor.automation.seek(${JSON.stringify(beat)})`);
      const state = await runInPage(windows.editor(), 'window.chroeditor.automation.state()');
      json(response, 200, state);
      return;
    }
    case 'POST /play': {
      await runInPage(windows.editor(), 'window.chroeditor.automation.play()');
      json(response, 200, { ok: true });
      return;
    }
    case 'POST /pause': {
      await runInPage(windows.editor(), 'window.chroeditor.automation.pause()');
      json(response, 200, { ok: true });
      return;
    }
    case 'POST /open': {
      const body = JSON.parse(await readBody(request)) as { folder?: unknown; onDirty?: unknown; force?: unknown };
      if (typeof body.folder !== 'string') throw new Error('folder must be a string');
      const opts = {
        ...(typeof body.onDirty === 'string' ? { onDirty: body.onDirty } : {}),
        ...(body.force === true ? { force: true } : {}),
      };
      const res = (await runInPage(
        windows.editor(),
        `window.chroeditor.automation.open(${JSON.stringify(body.folder)}, ${JSON.stringify(opts)})`,
      )) as { ok?: boolean; code?: string; error?: string; state?: unknown };
      if (res?.ok === false) {
        const status = res.code === 'DIRTY_UNSAVED' ? 409 : res.code === 'FOLDER_NOT_FOUND' ? 404 : 400;
        json(response, status, res);
        return;
      }
      json(response, 200, res ?? { ok: true });
      return;
    }
    case 'GET /difficulties': {
      const list = await runInPage(windows.editor(), 'window.chroeditor.automation.difficulties()');
      json(response, 200, list);
      return;
    }
    case 'POST /difficulty': {
      const body = JSON.parse(await readBody(request)) as { key?: unknown; onDirty?: unknown; force?: unknown };
      if (typeof body.key !== 'string') throw new Error('key must be a string');
      const opts = {
        ...(typeof body.onDirty === 'string' ? { onDirty: body.onDirty } : {}),
        ...(body.force === true ? { force: true } : {}),
      };
      const res = (await runInPage(
        windows.editor(),
        `window.chroeditor.automation.difficulty(${JSON.stringify(body.key)}, ${JSON.stringify(opts)})`,
      )) as { ok?: boolean; code?: string; error?: string; state?: unknown };
      if (res?.ok === false) {
        const status = res.code === 'DIRTY_UNSAVED' ? 409 : res.code === 'DIFFICULTY_NOT_FOUND' ? 404 : 400;
        json(response, status, res);
        return;
      }
      json(response, 200, res ?? { ok: true });
      return;
    }
    case 'POST /preview': {
      const body = JSON.parse(await readBody(request)) as { detach?: unknown };
      const call = body.detach === true ? 'previewDetach' : 'previewAttach';
      await runInPage(windows.editor(), `window.chroeditor.automation.${call}()`);
      json(response, 200, { ok: true });
      return;
    }
    case 'GET /screenshot': {
      const target = url.searchParams.get('target') === 'preview' ? 'preview' : 'editor';
      const base64 = await capture(target === 'preview' ? windows.preview() : windows.editor());
      json(response, 200, { target, format: 'png', base64 });
      return;
    }
    case 'GET /logs': {
      const after = Math.max(0, Math.round(Number(url.searchParams.get('after') ?? 0)) || 0);
      const clear = url.searchParams.get('clear') === '1';
      const logs = await runInPage(
        windows.editor(),
        `window.chroeditor.automation.logs(${JSON.stringify(after)}, ${clear === true})`,
      );
      json(response, 200, logs);
      return;
    }
    case 'GET /query': {
      const number = (name: string, fallback: number) => {
        const value = Number(url.searchParams.get(name));
        return Number.isFinite(value) ? value : fallback;
      };
      const from = number('from', 0);
      const to = number('to', Number.POSITIVE_INFINITY);
      const track = url.searchParams.get('track');
      const kind = url.searchParams.get('kind');
      const result = await runInPage(
        windows.editor(),
        `window.chroeditor.automation.query(${JSON.stringify(from)}, ${Number.isFinite(to) ? JSON.stringify(to) : 'Number.POSITIVE_INFINITY'}, ${JSON.stringify(track)}, ${JSON.stringify(kind)})`,
      );
      json(response, 200, result);
      return;
    }
    case 'GET /scene': {
      const scene = await runInPage(windows.editor(), 'window.chroeditor.automation.scene()');
      json(response, 200, scene);
      return;
    }
    case 'GET /rows': {
      const rows = await runInPage(
        windows.editor(),
        'window.chroeditor.automation.rows()',
      );
      json(response, 200, rows);
      return;
    }
    case 'GET /capture-status': {
      const jobId = url.searchParams.get('jobId') ?? '';
      const job = captureJobs.get(jobId);
      if (job === undefined) {
        json(response, 404, { ok: false, code: 'JOB_NOT_FOUND', error: `Capture job "${jobId}" not found.` });
        return;
      }
      json(response, 200, { ok: job.status !== 'error', ...job });
      return;
    }
    case 'POST /capture': {
      const body = JSON.parse(await readBody(request)) as {
        count?: unknown;
        intervalMs?: unknown;
        target?: unknown;
        fromBeat?: unknown;
        play?: unknown;
        autoPause?: unknown;
        async?: unknown;
      };
      const count = Math.max(1, Math.min(60, Math.round(Number(body.count ?? 8)) || 8));
      const intervalMs = Math.max(30, Math.min(5000, Math.round(Number(body.intervalMs ?? 250)) || 250));
      const target = body.target === 'preview' ? 'preview' : 'editor';
      const fromBeat = body.fromBeat !== undefined && Number.isFinite(Number(body.fromBeat)) ? Number(body.fromBeat) : undefined;
      const play = body.play === true;
      const autoPause = body.autoPause !== false;
      if (body.async === true) {
        const jobId = `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const job: CaptureJob = { jobId, status: 'running', progress: 0, total: count };
        captureJobs.set(jobId, job);
        void runCaptureSeries(windows, { count, intervalMs, target, fromBeat, play, autoPause }, (done) => {
          job.progress = done;
        })
          .then((result) => {
            job.status = 'done';
            job.result = result;
          })
          .catch((error: unknown) => {
            job.status = 'error';
            job.error = error instanceof Error ? error.message : String(error);
          });
        json(response, 202, { ok: true, jobId, status: 'running', total: count });
        return;
      }
      const result = await runCaptureSeries(windows, { count, intervalMs, target, fromBeat, play, autoPause });
      json(response, 200, result);
      return;
    }
    case 'POST /contact-sheet': {
      const body = JSON.parse(await readBody(request)) as {
        beats?: unknown;
        target?: unknown;
        cols?: unknown;
        thumbWidth?: unknown;
        beatOffset?: unknown;
      };
      if (!Array.isArray(body.beats) || body.beats.length === 0) {
        json(response, 400, { ok: false, code: 'INVALID_PARAMS', error: 'beats must be a non-empty array of numbers' });
        return;
      }
      const beats = body.beats.slice(0, 24).map((b) => Number(b)).filter((b) => Number.isFinite(b));
      if (beats.length === 0) {
        json(response, 400, { ok: false, code: 'INVALID_PARAMS', error: 'beats must contain finite numbers' });
        return;
      }
      const target = body.target === 'editor' ? 'editor' : 'preview';
      const window_ = target === 'preview' ? windows.preview() : windows.editor();
      if (window_ === null || window_.isDestroyed()) throw new Error('the window is not available');
      const cols = Math.max(1, Math.min(6, Math.round(Number(body.cols ?? 3)) || 3));
      const thumbWidth = Math.max(200, Math.min(960, Math.round(Number(body.thumbWidth ?? 480)) || 480));
      const beatOffset = body.beatOffset !== undefined && Number.isFinite(Number(body.beatOffset)) ? Number(body.beatOffset) : 0.01;
      await runInPage(windows.editor(), 'window.chroeditor.automation.pause()');
      const tiles: { beat: number; dataUrl: string }[] = [];
      for (const beat of beats) {
        await runInPage(windows.editor(), `window.chroeditor.automation.seek(${JSON.stringify(beat + beatOffset)})`);
        await runInPage(windows.editor(), 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
        const image = await window_.webContents.capturePage();
        tiles.push({ beat, dataUrl: `data:image/png;base64,${image.toPNG().toString('base64')}` });
      }
      const sheet = (await runInPage(
        windows.editor(),
        `(async () => {
          const tiles = ${JSON.stringify(tiles)};
          const cols = ${cols};
          const tw = ${thumbWidth};
          const imgs = await Promise.all(tiles.map(t => new Promise((res, rej) => { const im = new Image(); im.onload = () => res({ beat: t.beat, im }); im.onerror = rej; im.src = t.dataUrl; })));
          const aspect = imgs[0].im.height / Math.max(1, imgs[0].im.width);
          const th = Math.round(tw * aspect);
          const pad = 8;
          const rows = Math.ceil(imgs.length / cols);
          const canvas = document.createElement('canvas');
          canvas.width = cols * tw + (cols + 1) * pad;
          canvas.height = rows * th + (rows + 1) * pad;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0b0c10';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.font = 'bold 14px ui-monospace, Consolas, monospace';
          imgs.forEach((item, i) => {
            const c = i % cols;
            const r = Math.floor(i / cols);
            const x = pad + c * (tw + pad);
            const y = pad + r * (th + pad);
            ctx.drawImage(item.im, x, y, tw, th);
            const label = 'beat ' + item.beat;
            const w = ctx.measureText(label).width + 14;
            ctx.fillStyle = 'rgba(10,12,18,0.82)';
            ctx.fillRect(x + 6, y + 6, w, 22);
            ctx.fillStyle = '#f3f6ff';
            ctx.fillText(label, x + 13, y + 21);
          });
          return { width: canvas.width, height: canvas.height, base64: canvas.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '') };
        })()`,
      )) as { width: number; height: number; base64: string };
      fs.mkdirSync(CAPTURE_DIR, { recursive: true });
      const file = `sheet-${target}-${Date.now().toString(36)}.png`;
      fs.writeFileSync(path.join(CAPTURE_DIR, file), Buffer.from(sheet.base64, 'base64'));
      json(response, 200, { ok: true, dir: CAPTURE_DIR, file, target, beats, beatOffset, cols, width: sheet.width, height: sheet.height, base64: sheet.base64 });
      return;
    }
    case 'POST /diff': {
      const body = JSON.parse(await readBody(request)) as { a?: unknown; b?: unknown };
      const name = (value: unknown) => path.basename(String(value));
      const nameA = name(body.a);
      const nameB = name(body.b);
      const rawA = path.join(CAPTURE_DIR, nameA.replace(/\.png$/i, '.raw'));
      const rawB = path.join(CAPTURE_DIR, nameB.replace(/\.png$/i, '.raw'));
      const a = fs.readFileSync(rawA);
      const b = fs.readFileSync(rawB);
      if (a.length !== b.length) throw new Error('captures have different sizes');
      const size = pngSize(path.join(CAPTURE_DIR, nameA));
      const comparison = compareRaw(a, b, size.width, size.height);
      json(response, 200, { a: nameA, b: nameB, width: size.width, height: size.height, ...comparison });
      return;
    }
    case 'POST /rpc': {
      const body = JSON.parse(await readBody(request)) as { method?: unknown; params?: unknown };
      if (typeof body.method !== 'string' || body.method.trim() === '') throw new Error('method must be a non-empty string');
      const params = body.params !== undefined && typeof body.params === 'object' && body.params !== null ? body.params : {};
      const envelope = (await runInPage(
        windows.editor(),
        `(async () => { try { const result = await window.chroeditor.automation.rpc(${JSON.stringify(body.method)}, ${JSON.stringify(params)}); return { ok: true, result }; } catch (e) { const code = e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : 'RPC_ERROR'; return { ok: false, code, error: e instanceof Error ? e.message : String(e) }; } })()`,
      )) as { ok?: boolean; result?: unknown; code?: string; error?: string };
      if (envelope?.ok !== true) {
        const status = envelope?.code === 'DIRTY_UNSAVED' ? 409 : envelope?.code === 'DIFFICULTY_NOT_FOUND' ? 404 : 400;
        json(response, status, { ok: false, code: envelope?.code ?? 'RPC_ERROR', error: envelope?.error ?? 'automation RPC failed' });
        return;
      }
      json(response, 200, envelope.result ?? { ok: true });
      return;
    }
    default:
      json(response, 404, { error: `unknown route ${request.method} ${url.pathname}` });
  }
}

/** Local JSON API over the running editor for agents and tests. Bound to 127.0.0.1 and only
 *  started when the app runs with --automation (see main.ts), so it is off for normal use. */
export function startAutomationServer(port: number, windows: AutomationWindows): http.Server {
  const server = http.createServer((request, response) => {
    void route(request, response, windows).catch((error: unknown) => {
      json(response, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });
  server.on('error', (error) => log('automation', `server on port ${port}: ${String(error)}`));
  server.listen(port, '127.0.0.1', () => log('automation', `listening on 127.0.0.1:${port}`));
  return server;
}
