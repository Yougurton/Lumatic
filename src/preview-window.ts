// SPDX-License-Identifier: GPL-2.0-only
import { FlyCamera } from './editor/preview/fly-camera';
import { Preview } from './editor/preview/preview';
import type { PreviewSnapshot, PreviewTick, RemoteEditorSnapshot } from './editor/preview/preview-state';
import { createRemoteEditor } from './editor/remote-editor';
import { actionFor, comboOf } from './editor/ui/hotkeys';
import { NoteTrack, TRACK_POSE } from './editor/notes/note-track';
import { EnvView } from './editor/scene/env-view';
import { onSettings, setSettings, settings } from './editor/ui/settings';
import { beatsLabel, GRIDS } from './editor/ui/grids';
import { SmoothScroll } from './editor/ui/smooth-scroll';
import { installTranslation } from './editor/i18n';
import { RendererLifecycle } from './engine/renderer/renderer-lifecycle';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = byId<HTMLCanvasElement>('preview');
const status = byId('status');
// (the detached window's own page: translate its labels and texts when the language isn't English)
installTranslation();
const orthoOverlay = byId('ortho-overlay');
const preview = new Preview(canvas, { orthoOverlayElement: () => (orthoOverlay.hidden ? null : orthoOverlay) });
const fly = new FlyCamera(preview, canvas, (text) => {
  status.textContent = text;
  window.setTimeout(() => {
    if (status.textContent === text) status.textContent = '';
  }, 1800);
});
byId('view-reset').addEventListener('click', () => fly.reset());

const api = window.chroeditorNative?.preview;
const remote = createRemoteEditor(preview, (patch) => api?.patch(patch));
const noteTrack = new NoteTrack(remote.editor, canvas);
const envView = new EnvView(remote.editor, canvas);
new SmoothScroll(remote.editor, canvas, () => current?.tab === 'notes' && current.noteView === 'game' && current.project !== null);
fly.onRightClick = (x, y) => noteTrack.rightClick(x, y);
let current: RemoteEditorSnapshot | null = null;
let homeSet = false;

function syncViewTools() {
  byId('track-title').textContent = current?.viewTitle ?? '';
  byId('view-lights').classList.toggle('active', settings().previewLights);
  byId('view-notes').classList.toggle('active', current?.tab === 'notes' || settings().notes);
  byId<HTMLButtonElement>('view-notes').disabled = current?.tab === 'notes';
  const mode = byId('view-mode');
  mode.hidden = current?.tab !== 'notes';
  mode.textContent = current?.noteView === 'track' ? '🎮 As in game' : '🛤 Track';
  const grid = current?.snap ?? 0.25;
  const view = current?.viewSnap ?? null;
  const name = (value: number) => GRIDS.find(([known]) => Math.abs(known - value) < 1e-9)?.[1] ?? (value > 0 ? beatsLabel(value) : 'none');
  byId('grid-badge').querySelector<HTMLElement>('.gb-value')!.textContent = view === null ? name(grid) : `${name(grid)} → ${name(view)}`;
}
onSettings(syncViewTools);
byId('view-lights').addEventListener('click', () => {
  const value = !settings().previewLights;
  setSettings({ previewLights: value });
  api?.patch({ options: { previewLights: value } });
});
byId('view-notes').addEventListener('click', () => {
  const value = !settings().notes;
  setSettings({ notes: value });
  api?.patch({ options: { notes: value } });
});
byId('view-mode').addEventListener('click', () => {
  if (current !== null) remote.editor.noteView = current.noteView === 'track' ? 'game' : 'track';
});

let applying: Promise<void> = Promise.resolve();
api?.onSnapshot((state: PreviewSnapshot) => {
  applying = applying
    .then(async () => {
      orthoOverlay.hidden = !(state.replay?.hasReplay === true && state.replay.cameraSettings.orthoCameraEnabled === true);
      await preview.applySnapshot(state);
      if (state.editor !== undefined) {
        current = state.editor.state;
        remote.applySnapshot(current);
        const track = current.tab === 'notes' && current.noteView === 'track';
        noteTrack.setActive(track);
        fly.setHome(track ? TRACK_POSE : null, homeSet);
        homeSet = true;
      }
      syncViewTools();
    })
    .catch((error: unknown) => {
      console.error('[lumatic] detached preview update failed', error);
      status.textContent = `3D update error: ${error instanceof Error ? error.message : String(error)}`;
    });
});
let lastTick: PreviewTick | null = null;
api?.onTick((state) => {
  lastTick = state;
  preview.applyTick(state);
  remote.applyTick(state);
});

const held = new Set<string>();
window.addEventListener('blur', () => {
  for (const code of held) api?.keyState(code, false);
  held.clear();
});
window.addEventListener('keyup', (event) => {
  held.delete(event.code);
  api?.keyState(event.code, false);
});
window.addEventListener(
  'keydown',
  (event) => {
    held.add(event.code);
    api?.keyState(event.code, true);
    const target = event.target as HTMLElement;
    if (target.tagName === 'TEXTAREA' || (target instanceof HTMLInputElement && ['text', 'number', 'search'].includes(target.type))) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const action = event.code === 'Escape' && !ctrl ? 'escape' : actionFor(comboOf(event) ?? '', current?.tab);
    if (action === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (action === 'play' && lastTick !== null) {
      const playing = !lastTick.playing;
      lastTick = { ...lastTick, playing, beatRate: playing ? (current?.songBpm ?? 120) / 60 : 0 };
      preview.applyTick(lastTick);
      remote.applyTick(lastTick);
    } else if (action === 'finer' || action === 'coarser') {
      remote.editor.stepSnap?.(action === 'finer');
      if (current !== null) current.snap = remote.editor.snap;
      syncViewTools();
      return;
    } else if (action === 'precision') {
      remote.editor.precision = !remote.editor.precision;
      if (current !== null) current.precision = remote.editor.precision;
      return;
    }
    api?.hotkey(action);
  },
  true,
);

const topButton = byId<HTMLButtonElement>('view-top');
let alwaysOnTop = false;
function showAlwaysOnTop(value: boolean) {
  alwaysOnTop = value;
  topButton.classList.toggle('active', value);
  topButton.title = value ? 'The window is always on top. Unpin' : 'Keep the 3D window on top';
}
api?.onAlwaysOnTop(showAlwaysOnTop);
topButton.addEventListener('click', () => {
  if (api !== undefined) void api.setAlwaysOnTop(!alwaysOnTop).then(showAlwaysOnTop);
});
byId('view-attach').addEventListener('click', () => api?.close());

let fpsRendered = RendererLifecycle.renderedFrames;
let fpsSince = performance.now();
function countFps(now: number) {
  if (now - fpsSince >= 500) {
    const label = byId('fps');
    label.hidden = !settings().fps;
    const currentRendered = RendererLifecycle.renderedFrames;
    if (settings().fps) label.textContent = `${String(Math.round(((currentRendered - fpsRendered) * 1000) / (now - fpsSince)))} FPS`;
    fpsRendered = currentRendered;
    fpsSince = now;
  }
  requestAnimationFrame(countFps);
}
requestAnimationFrame(countFps);
if (api === undefined) status.textContent = 'The detached 3D view is available in the Lumatic app';
else api.ready();

(window as unknown as { chroeditorDetached: unknown }).chroeditorDetached = { preview, fly, remote, noteTrack, envView };
