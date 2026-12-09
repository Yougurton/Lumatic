// SPDX-License-Identifier: GPL-2.0-only
import { Editor } from './editor/editor';
import { refreshGameEnvironments } from './editor/scene/game-environments';
import { Inspector } from './editor/lighting/inspector';
import { encodeOgg, findBpm } from './editor/audio/audio-tools';
import { GlsEditor } from './editor/lighting/gls-editor';
import { NativeGlsEditor } from './editor/lighting/native-gls-editor';
import { GlsViewportPicker } from './editor/preview/gls-picker';
import { RingEditor } from './editor/lighting/ring-editor';
import { Library } from './editor/lighting/library';
import { mapSettingsDialog } from './editor/map/map-settings';
import { colorsDialog } from './editor/map/colors-dialog';
import { environmentDialog } from './editor/scene/environment-dialog';
import { newMapDialog } from './editor/map/new-map';
import { mapLibraryDialog } from './editor/map/map-library';
import { canSendToQuest, questDialog } from './editor/map/quest-dialog';
import { replayDialog } from './editor/map/replay-dialog';
import { copyMapToWip, isDesktop, openMapFolder, openRecentFolder, recentFolders, rememberMapFolder, saveFileAs, type MapFolder } from './editor/platform';
import { Preview } from './editor/preview/preview';
import { MAX_RATE, MIN_RATE, Timeline } from './editor/lighting/timeline';
import { adjustDialog } from './editor/lighting/adjust-dialog';
import { actionFor, comboOf } from './editor/ui/hotkeys';
import { ask, choose } from './editor/ui/menu';
import type { StartMode } from './editor/model';
import { installTranslation, language, tr } from './editor/i18n';
import { Clicks } from './editor/audio/clicks';
import { onSettings, setSettings, settings, wheelModifierLabels } from './editor/ui/settings';
import { beatsLabel, GRIDS } from './editor/ui/grids';
import { settingsDialog } from './editor/ui/settings-dialog';
import { setRingTickRate } from './engine/core/lighting/ring-motion';
import { RendererLifecycle } from './engine/renderer/renderer-lifecycle';
import { NotePanel } from './editor/notes/note-panel';
import { NoteInspector } from './editor/notes/note-inspector';
import { FlyCamera } from './editor/preview/fly-camera';
import { DetachedPreview } from './editor/preview/detached-preview';
import { collectBeatSaverNotices, packForBeatSaver, packName, type BeatSaverNotice } from './editor/map/beatsaver';
import { summarizeAiProvenance } from './editor/map/ai-provenance';
import { usesNoodlePlaces } from './editor/notes/notes';
import { startUpdates } from './editor/updates';
import { EnvPanel, SHAPE_NAMES } from './editor/scene/env-panel';
import { EnvView, type GizmoMode } from './editor/scene/env-view';
import { findPreset, fragmentRequirements, hasMods, SHAPES } from './editor/scene/environment-mods';
import { showMenu } from './editor/ui/menu';
import { SmoothScroll } from './editor/ui/smooth-scroll';
import { NoteTrack, TRACK_POSE } from './editor/notes/note-track';
import { mirrorObjects } from './editor/notes/notes-timeline';
import { createAutomationRpc } from './editor/automation-api';

// (the rings ticking as often as the settings say the game's do)
setRingTickRate(settings().ringTicks);

// (in English: everything shown from here on goes through the dictionary)
installTranslation();
window.chroeditorNative?.setLanguage?.(language());

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const orthoOverlay = byId('ortho-overlay');
const preview = new Preview(byId<HTMLCanvasElement>('preview'), {
  orthoOverlayElement: () => (orthoOverlay.hidden ? null : orthoOverlay),
});
const editor = new Editor(preview);
// (the environments made from the user's game: known before a map is opened)
void refreshGameEnvironments();
const timeline = new Timeline(editor, byId('timeline'));
new Inspector(editor, byId('inspector'));
const library = new Library(editor, byId('library'));
const presets = library.presets;
new GlsEditor(editor);
new NativeGlsEditor(editor);
const glsPicker = new GlsViewportPicker(
  editor,
  preview,
  byId<HTMLCanvasElement>('preview'),
  byId('gls-element-overlay'),
  byId('gls-pick-pill'),
);
if (timeline.glsTabsBar !== null) {
  timeline.glsTabsBar.onNumbersToggle = (enabled) => glsPicker.setNumbersEnabled(enabled);
}
new RingEditor(editor);
new NotePanel(editor, byId('note-panel'));
const noteInspector = new NoteInspector(editor, byId('note-inspector'));

// ----- the two sides: the lights and the notes ---------------------------------------------------------

/** `environment`: the lights' side with the scene's tree and an object's settings in place of the
 *  effects and the events' ones. */
function syncInspectorPlacement(environment: boolean, detached: boolean) {
  const inspectors = [byId('inspector'), byId('note-inspector'), byId('env-inspector')];
  if (environment || detached) byId('side').append(...inspectors);
  else byId('timeline-body').append(...inspectors);
}
function setTab(tab: 'lights' | 'notes', environment = false) {
  document.body.classList.toggle('notes-tab', tab === 'notes');
  document.body.classList.toggle('env-tab', environment);
  byId('tab-lights').classList.toggle('active', tab === 'lights' && !environment);
  byId('tab-notes').classList.toggle('active', tab === 'notes');
  byId('tab-env').classList.toggle('active', environment);
  syncInspectorPlacement(environment, detachedPreview.active);
  editor.setEnvMode(environment);
  editor.setTab(tab);
  applySplit();
  applyNoteView();
  timeline.renderHeaders(true);
  timeline.redraw();
}
byId('tab-lights').addEventListener('click', () => setTab('lights'));
byId('tab-notes').addEventListener('click', () => setTab('notes'));
byId('tab-env').addEventListener('click', () => setTab('lights', true));
// ----- over the 3D view: the lights and the notes at a click, the camera flown back ------------------

const fly = new FlyCamera(preview, byId<HTMLCanvasElement>('preview'), (text) => editor.setStatus(text));
const remotePreviewState = () => ({
  revision: [preview.revision, editor.noteVersion, editor.version, editor.tab, editor.noteView, editor.envMode, editor.snap, editor.viewSnap ?? '', [...editor.noteSelection].join(','), editor.envSelection.join(','), [...editor.animSelection].join(','), editor.precision, editor.animAuto].join('|'),
  state: {
    viewTitle: editor.map === null || editor.row === null ? '' : `${editor.map.parsed.mapMeta.title} — ${editor.row.label} (${editor.row.environmentId ?? editor.project?.environment ?? 'DefaultEnvironment'})`,
    project: editor.project === null ? null : { environmentMods: editor.project.environmentMods },
    objects: editor.objects,
    fakeWalls: editor.fakeWalls,
    infoDifficulty: editor.row?.infoDifficulty ?? null,
    songBpm: editor.songBpm,
    bpmEvents: editor.bpmEvents,
    tab: editor.tab,
    noteView: editor.noteView,
    noteVersion: editor.noteVersion,
    noteSelection: [...editor.noteSelection],
    noteTool: editor.noteTool,
    noteRow: editor.noteRow,
    wallKind: editor.wallKind,
    wallStrobe: editor.wallStrobe,
    precision: editor.precision,
    snap: editor.snap,
    viewSnap: editor.viewSnap,
    envMode: editor.envMode,
    envSelection: editor.envSelection,
    envSceneData: editor.envSceneData,
    version: editor.version,
    animAuto: editor.animAuto,
    animSelection: [...editor.animSelection],
    linkPicking: editor.linkPicking,
  },
});
const detachedPreview = new DetachedPreview(preview, () => editor.playhead(), () => editor.isPlaying(), () => (editor.bpmAt(editor.playhead()) * editor.rate) / 60, remotePreviewState, (detached) => {
  document.body.classList.toggle('detached-preview', detached);
  byId('preview-attach').hidden = !detached;
  syncInspectorPlacement(editor.envMode, detached);
  timeline.setFillSpace(detached);
  applySplit();
});
window.chroeditorNative?.preview?.onPatch((patch) => {
  if (patch.options !== undefined) setSettings(patch.options);
  if (patch.values !== undefined) {
    const { noteView, ...values } = patch.values;
    Object.assign(editor, values);
    if (noteView !== undefined) {
      editor.noteView = noteView;
      applyNoteView(true);
    }
    editor.emit('selection');
  }
  if (patch.objects !== undefined) {
    editor.noteCheckpoint('detached');
    editor.objects = patch.objects;
    if (patch.noteSelection !== undefined) editor.noteSelection = new Set(patch.noteSelection);
    editor.notesChanged(true);
  } else if (patch.noteSelection !== undefined) editor.selectNotes(patch.noteSelection);
  if (patch.envSelection !== undefined) editor.selectEnv(patch.envSelection);
  if (patch.animSelection !== undefined) editor.selectAnimKeys(patch.animSelection);
  if (patch.environmentMods !== undefined && editor.project !== null) {
    editor.checkpoint();
    editor.project.environmentMods = patch.environmentMods;
    editor.dirty = true;
    editor.version++;
    void editor.previewEnvironmentMods(patch.environmentMods).then(() => editor.emit('selection'));
  }
  if (patch.seek !== undefined) editor.seek(patch.seek);
  if (patch.snapStep !== undefined) editor.stepSnap?.(patch.snapStep);
  if (patch.status !== undefined) editor.setStatus(patch.status);
});
byId('view-detach').hidden = !detachedPreview.available;
byId('view-detach').addEventListener('click', () => {
  void detachedPreview.detach().catch((error: unknown) => editor.setStatus(`Could not detach the 3D view: ${error instanceof Error ? error.message : String(error)}`));
});
byId('preview-attach').addEventListener('click', () => detachedPreview.close());
function syncViewTools() {
  const rendered = !editor.workbenchMode;
  byId('view-lights').classList.toggle('active', rendered);
  byId('view-lights').title = tr(rendered
    ? 'Render preview: showing map lights as in-game. Click to switch to uniform Workbench lighting'
    : 'Workbench lighting: uniform scene fill, moving lasers lit, animations active. Click for Render preview');
  const envRender = document.getElementById('env-render');
  if (envRender !== null) {
    envRender.classList.toggle('active', rendered);
    envRender.textContent = tr(rendered ? '✨ Render preview' : '🧊 Workbench');
  }
  const envLights = document.getElementById('env-light-events');
  if (envLights !== null) {
    envLights.hidden = rendered;
    envLights.classList.toggle('active', editor.workbenchLightEvents);
    envLights.textContent = tr('💡 Light events');
  }
  const notesShown = editor.tab === 'notes' || settings().notes;
  byId('view-notes').classList.toggle('active', notesShown);
  (byId('view-notes') as HTMLButtonElement).disabled = editor.tab === 'notes';
  byId('view-notes').title = editor.tab === 'notes' ? 'On the Notes tab the notes are always shown' : settings().notes ? 'Notes, bombs and walls are shown in 3D. Hide' : 'Show notes, bombs and walls in 3D';
  byId('view-reset').hidden = !fly.isFree;
  const mode = byId('view-mode');
  mode.hidden = editor.tab !== 'notes';
  mode.textContent = editor.noteView === 'track' ? '🎮 As in game' : '🛤 Track';
  mode.title = editor.noteView === 'track' ? 'Show the notes as in the game: flying at the player' : 'Back to the editor\'s track: notes stand along it and are placed on the wall at the cursor';
  const rep = editor.replay;
  const track = editor.tab === 'notes' && editor.noteView === 'track';
  const showReplayTools = rep !== null && !track;
  const camBtn = byId('view-replay-cam');
  const orthoBtn = byId('view-replay-ortho');
  const cutBtn = byId('view-replay-cut');
  camBtn.hidden = !showReplayTools;
  orthoBtn.hidden = !showReplayTools;
  cutBtn.hidden = !showReplayTools;
  orthoOverlay.hidden = !(showReplayTools && rep !== null && rep.showOrtho);
  if (rep !== null) {
    camBtn.textContent = rep.cameraMode === 'first-person' ? tr('🎥 1st') : rep.cameraMode === 'follow' ? tr('🎥 3rd') : tr('🎥 Free');
    camBtn.classList.toggle('active', rep.cameraMode !== 'free');
    orthoBtn.textContent = rep.showOrtho ? tr('◫ {0}', rep.orthoView) : tr('◫ Side');
    orthoBtn.classList.toggle('active', rep.showOrtho);
    cutBtn.classList.toggle('active', rep.showCutGuides);
  }
}
byId('view-replay-cam').addEventListener('click', () => {
  const rep = editor.replay;
  if (rep === null) return;
  const next = rep.cameraMode === 'free' ? 'follow' : rep.cameraMode === 'follow' ? 'first-person' : 'free';
  editor.setReplayCameraMode(next);
});
byId('view-replay-ortho').addEventListener('click', () => {
  const rep = editor.replay;
  if (rep === null) return;
  if (!rep.showOrtho) editor.setReplayOrtho(true, 'right');
  else if (rep.orthoView === 'right') editor.setReplayOrtho(true, 'left');
  else if (rep.orthoView === 'left') editor.setReplayOrtho(true, 'back');
  else editor.setReplayOrtho(false);
});
byId('view-replay-cut').addEventListener('click', () => {
  const rep = editor.replay;
  if (rep === null) return;
  editor.setReplayCutGuides(!rep.showCutGuides);
});
byId('view-lights').addEventListener('click', () => {
  if (editor.envMode || editor.envDialogOpen) editor.setScenePreviewRender(editor.workbenchMode);
  else setSettings({ previewLights: !settings().previewLights });
});
byId('env-render').addEventListener('click', () => editor.setScenePreviewRender(editor.workbenchMode));
byId('env-light-events').addEventListener('click', () => editor.setWorkbenchLightEvents(!editor.workbenchLightEvents));
byId('view-notes').addEventListener('click', () => setSettings({ notes: !settings().notes }));
byId('view-reset').addEventListener('click', () => fly.reset());
fly.onChange(syncViewTools);
editor.onChange(syncViewTools);
const noteTrack = new NoteTrack(editor, byId<HTMLCanvasElement>('preview'));
// the Environment side: the scene's tree and settings, picking and handles in the 3D view
const envPanel = new EnvPanel(editor, byId('env-scene'), byId('env-inspector'));
const envView = new EnvView(editor, byId<HTMLCanvasElement>('preview'));
envView.onPick = (key) => envPanel.reveal(key);
editor.showMaterial = (name) => envPanel.openMaterial(name);
editor.showInScene = (keys) => {
  setTab('lights', true);
  editor.selectEnv(keys);
  if (keys[0] !== undefined) envPanel.reveal(keys[0]);
};
envPanel.placeAhead = () => envView.placeAhead();
const focusEnvSelection = () => {
  const bounds = envView.selectionBounds();
  if (bounds === null) {
    editor.setStatus(tr('Select an object first to focus the camera on it'));
    return;
  }
  fly.focusOn(bounds.center, bounds.radius);
};
envView.onMode = () => {
  for (const button of byId('env-tools-main').querySelectorAll<HTMLButtonElement>('button[data-mode]')) button.classList.toggle('active', button.dataset.mode === envView.mode);
  const spaceBtn = byId('env-space');
  spaceBtn.textContent = envView.space === 'world' ? tr('🌐 World') : tr('📐 Local');
  spaceBtn.classList.toggle('active', envView.space === 'world');
  byId('env-snap').classList.toggle('active', envView.snap);
  byId('env-corridor').classList.toggle('active', envView.showCorridor);
  byId('env-links').classList.toggle('active', envView.showLinks);
};
for (const button of byId('env-tools-main').querySelectorAll<HTMLButtonElement>('button[data-mode]')) button.addEventListener('click', () => envView.setMode(button.dataset.mode as GizmoMode));
byId('env-space').addEventListener('click', () => envView.setSpace(envView.space === 'local' ? 'world' : 'local'));
byId('env-snap').addEventListener('click', () => envView.setSnap(!envView.snap));
byId('env-corridor').addEventListener('click', () => {
  envView.setShowCorridor(!envView.showCorridor);
  editor.setStatus(tr(envView.showCorridor ? 'Note corridor shown in 3D' : 'Note corridor hidden'));
});
byId('env-links').addEventListener('click', () => {
  envView.setShowLinks(!envView.showLinks);
  editor.setStatus(tr(envView.showLinks ? 'Parent-link lines shown in 3D' : 'Parent-link lines hidden'));
});
byId('env-focus').addEventListener('click', focusEnvSelection);
byId('env-camera').addEventListener('click', (event) => {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  showMenu(rect.left, rect.bottom + 2, [
    { label: '🧍 Player view', hint: 'default', action: () => fly.reset() },
    { label: '⬇ Top view', hint: 'overhead', action: () => fly.setPose({ position: [0, 26, -10], yaw: 0, pitch: -1.48 }) },
    { label: '➡ Side view', hint: 'profile', action: () => fly.setPose({ position: [20, 4.5, -9], yaw: Math.PI / 2, pitch: -0.14 }) },
    null,
    { label: '◎ Focus selected', hint: 'F', disabled: editor.envSelection.length === 0, action: focusEnvSelection },
  ]);
});
envView.onMode();
byId('env-auto').addEventListener('click', () => {
  editor.animAuto = !editor.animAuto;
  byId('env-auto').classList.toggle('active', editor.animAuto);
  editor.setStatus(tr(editor.animAuto ? 'Auto-key on: any change of position, rotation or scale sets a key at the current beat' : 'Auto-key off: the object\'s base placement changes (for an already animated property — a key at the current beat)'));
});
byId('env-add').addEventListener('click', (event) => {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  showMenu(rect.left, rect.bottom + 2, SHAPES.map((shape) => ({ label: SHAPE_NAMES[shape], action: () => envPanel.addShape(shape, false) })));
});
byId('env-add-light').addEventListener('click', () => envPanel.addShape('Cube', true));
// Resizable horizontal splitter between Scene tree (#env-scene) and parameters (#env-inspector)
(() => {
  const splitEl = byId('env-side-split');
  const sideEl = byId('side');
  const STORAGE_KEY = 'lumatic.envTreeSplit';
  const saved = Number(localStorage.getItem(STORAGE_KEY));
  if (Number.isFinite(saved) && saved >= 15 && saved <= 85) {
    sideEl.style.setProperty('--env-tree-split', `${saved.toFixed(1)}%`);
  }
  let dragging = false;
  splitEl.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    splitEl.classList.add('dragging');
    document.body.style.cursor = 'row-resize';
  });
  window.addEventListener('mousemove', (event) => {
    if (!dragging) return;
    const rect = sideEl.getBoundingClientRect();
    if (rect.height < 260) return;
    const minPx = 110;
    const clampedY = Math.max(minPx, Math.min(rect.height - minPx, event.clientY - rect.top));
    const pct = Math.max(15, Math.min(85, (clampedY / rect.height) * 100));
    sideEl.style.setProperty('--env-tree-split', `${pct.toFixed(1)}%`);
    localStorage.setItem(STORAGE_KEY, pct.toFixed(1));
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    splitEl.classList.remove('dragging');
    document.body.style.cursor = '';
  });
  splitEl.addEventListener('dblclick', () => {
    sideEl.style.removeProperty('--env-tree-split');
    localStorage.removeItem(STORAGE_KEY);
  });
})();
// (on the Environment side: Ctrl+C/V copies keys or motions, Ctrl+D copies group/objects, Delete removes)
window.addEventListener(
  'keydown',
  (event) => {
    if (!editor.envMode || editor.project === null || document.querySelector('.ce-shade') !== null) return;
    const target = event.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.code === 'KeyC' && editor.motionSelection !== null) editor.copyMotion();
    else if (ctrl && event.code === 'KeyC' && editor.animSelection.size > 0) editor.copyAnimKeys();
    else if (ctrl && event.code === 'KeyV') {
      const pasted = editor.lastSceneClipboard === 'motion'
        ? (editor.pasteMotion() || editor.pasteAnimKeys())
        : (editor.pasteAnimKeys() || editor.pasteMotion());
      if (!pasted) return;
    }
    else if (ctrl && event.code === 'KeyD') {
      if (editor.selectedSceneGroupId !== null) editor.duplicateSceneGroup(editor.selectedSceneGroupId, false);
      else envPanel.copy();
    }
    else if (ctrl && event.code === 'KeyG') {
      const g = editor.groupSelectedScene();
      if (g !== null) editor.setStatus(tr('Group created: {0}', g.name));
    }
    else if (!ctrl && (event.code === 'Delete' || event.code === 'Backspace')) {
      // (keys or a motion picked on the timeline: they go first, not the object)
      if (editor.animSelection.size > 0) editor.removeAnimKeys(new Set(editor.animSelection));
      else if (editor.motionSelection !== null) editor.removeMotion(editor.motionSelection);
      else envPanel.remove();
    } else if (!ctrl && !event.altKey && event.code === 'KeyF') focusEnvSelection();
    else if (!ctrl && event.code === 'KeyK' && editor.envSelection.length > 0) editor.addAnimKeys(editor.envSelection, [envView.mode === 'rotate' ? 'rotation' : envView.mode === 'scale' ? 'scale' : 'position']);
    else if (!ctrl && event.code === 'Escape' && editor.sceneTool !== null) {
      editor.setSceneTool(null);
      editor.setStatus(tr('Effect brush cleared'));
    } else if (!ctrl && event.code === 'Escape' && editor.linkPicking !== null) {
      editor.linkPicking = null;
      editor.setStatus(tr('Attaching cancelled'));
      editor.emit('selection');
    } else if (!ctrl && event.code === 'Escape' && editor.animSelection.size > 0) editor.selectAnimKeys([]);
    else if (!ctrl && event.code === 'Escape' && editor.envSelection.length > 0) editor.selectEnv([]);
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },
  true,
);
// (the game's view of the notes side: the wheel takes the song on or back smoothly)
new SmoothScroll(editor, byId<HTMLCanvasElement>('preview'), () => editor.tab === 'notes' && editor.noteView === 'game' && editor.project !== null);
/** The notes side's 3D view: the editor's track (the camera behind its wall) or the game's view.
 *  `keep`: the camera stays where it is (switching between the track and the game's view). */
function applyNoteView(keep = false) {
  const track = editor.tab === 'notes' && editor.noteView === 'track';
  noteTrack.setActive(track);
  const replayControlsCamera = editor.replay !== null && !track && editor.replay.cameraMode !== 'free';
  // (the notes side: its track's field of view in the game's view too; when replay drives 1st/3rd camera, let ReplayCameraController own FOV)
  preview.view.setHorizontalFov(editor.tab === 'notes' && !replayControlsCamera ? 80 : null);
  fly.setHome(track ? TRACK_POSE : null, replayControlsCamera ? false : keep);
  editor.rebuildPreview(true);
  syncViewTools();
}
editor.onReplayViewChange = () => {
  applyNoteView(editor.replay === null || editor.replay.cameraMode === 'free');
  refreshToolbar();
};
byId('view-mode').addEventListener('click', () => {
  editor.noteView = editor.noteView === 'track' ? 'game' : 'track';
  applyNoteView(true);
});
fly.onRightClick = (x, y) => noteTrack.rightClick(x, y);
editor.stepSnap = (finer) => stepGrid(finer);
syncViewTools();

// for tests and the console
(window as unknown as { chroeditor: unknown }).chroeditor = { editor, timeline, preview, presets, library, noteTrack, audio: { findBpm, encodeOgg } };

const status = byId('status');
const timeLabel = byId('time');
const playButton = byId<HTMLButtonElement>('play');
const difficultySelect = byId<HTMLSelectElement>('difficulty');
const saveButton = byId<HTMLButtonElement>('save');
const recentSelect = byId<HTMLSelectElement>('recent');
const offlineUpdateButton = byId<HTMLButtonElement>('offline-update');

if (!isDesktop()) {
  const warnOffline = () => editor.setStatus(tr('Offline support could not be prepared. Stay online while editing.'));
  if (window.__lumaticOfflineReady === false) warnOffline();
  else if (window.__lumaticOfflineSetup !== undefined) {
    void window.__lumaticOfflineSetup.then((ready) => {
      if (!ready) warnOffline();
    });
  }
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${String(minutes)}:${rest.toFixed(3).padStart(6, '0')}`;
}

function refreshToolbar() {
  status.textContent = `${editor.dirty ? '● ' : ''}${editor.status}`;
  saveButton.disabled = editor.project === null || editor.map?.folder.readOnly === true;
  saveButton.title = editor.map?.folder.readOnly === true ? 'CustomLevels is read-only: editing will prompt you to create a copy in CustomWIPLevels' : '';
  byId<HTMLButtonElement>('settings').disabled = editor.project === null;
  byId<HTMLButtonElement>('beatsaver').disabled = editor.project === null;
  byId<HTMLButtonElement>('quest').disabled = editor.project === null;
  const replayBtn = byId<HTMLButtonElement>('replay');
  replayBtn.disabled = editor.project === null;
  replayBtn.classList.toggle('active', editor.replay !== null);
  replayBtn.textContent =
    editor.replay === null
      ? tr('▶ Replay')
      : tr('▶ Replay {0}%', (editor.replay.analysis.summary.accuracy * 100).toFixed(1));
  byId<HTMLButtonElement>('environment').disabled = editor.project === null;
  byId<HTMLButtonElement>('map-colors').disabled = editor.project === null;
  const rows = editor.difficulties();
  difficultySelect.disabled = rows.length === 0;
  const key = rows.map((row) => row.key).join('|');
  if (difficultySelect.dataset.key !== key) {
    difficultySelect.dataset.key = key;
    difficultySelect.replaceChildren(
      ...rows.map((row) => {
        const option = document.createElement('option');
        option.value = row.key;
        option.textContent = `${row.label} (${row.key.split('/')[0] ?? ''})`;
        return option;
      }),
    );
  }
  if (editor.row !== null) difficultySelect.value = editor.row.key;
}

/** What's selected and what's copied, in sight on the toolbar (looked at every frame — drawn only when
 *  it changes). */
const selectionInfo = byId('selection-info');
const clipboardInfo = byId('clipboard-info');
let shownInfo = '';
function showSelection() {
  const notes = editor.tab === 'notes';
  const selected = notes ? editor.noteSelection.size : editor.selection.size;
  const board = notes ? (editor.notesClipboardSize() > 0 ? { count: editor.notesClipboardSize(), rows: 1 } : null) : editor.clipboardInfo();
  const key = `${String(notes)}|${String(selected)}|${board === null ? '' : `${String(board.count)}/${String(board.rows)}`}`;
  if (key === shownInfo) return;
  shownInfo = key;
  selectionInfo.hidden = selected === 0;
  selectionInfo.textContent = tr('▣ Selected: {0}', selected);
  selectionInfo.title = notes ? tr('Objects selected: {0}. Esc — deselect', selected) : tr('Events selected: {0}. Esc — clear the selection', selected);
  clipboardInfo.hidden = board === null || board.count === 0;
  if (board !== null) {
    clipboardInfo.textContent = board.rows > 1 ? tr('📋 Copied: {0} ({1} rows)', board.count, board.rows) : tr('📋 Copied: {0}', board.count);
    clipboardInfo.title = tr('Copied: {0}. Ctrl+V — paste, a right click on an empty spot of the timeline — where to paste', board.count);
  }
}

// frames a second actually rendered by the 3D view, counted over the last half second
const fpsLabel = byId('fps');
let fpsRendered = RendererLifecycle.renderedFrames;
let fpsSince = performance.now();
function countFrame(now: number) {
  if (now - fpsSince < 500) return;
  const on = settings().fps;
  fpsLabel.hidden = !on;
  const currentRendered = RendererLifecycle.renderedFrames;
  if (on) fpsLabel.textContent = `${String(Math.round(((currentRendered - fpsRendered) * 1000) / (now - fpsSince)))} FPS`;
  fpsRendered = currentRendered;
  fpsSince = now;
}

// the grid in big figures in the 3D view's lower left: bright for a moment when it changes, dimmed after
const gridBadge = byId('grid-badge');
const gridValue = gridBadge.querySelector<HTMLElement>('.gb-value')!;
let shownGrid = Number.NaN;
let gridFade = 0;
let shownView: number | null = null;
function showGrid() {
  const grid = editor.snap;
  const view = editor.viewSnap;
  if (grid === shownGrid && view === shownView) return;
  const first = Number.isNaN(shownGrid);
  const changed = grid !== shownGrid;
  shownGrid = grid;
  shownView = view;
  const name = (value: number) => GRIDS.find(([known]) => Math.abs(known - value) < 1e-9)?.[1] ?? (value > 0 ? beatsLabel(value) : tr('none'));
  // (the timeline seen from far: events go on the grid that shows there)
  gridValue.textContent = view === null ? name(grid) : `${name(grid)} → ${name(view)}`;
  gridBadge.title = view === null ? '' : tr('The timeline is zoomed out: events go on the visible grid ({0})', name(view));
  if (first || !changed) return;
  // (the drums of beats everywhere step by the grid: drawn again)
  editor.emit('grid');
  gridBadge.classList.add('changed');
  window.clearTimeout(gridFade);
  gridFade = window.setTimeout(() => gridBadge.classList.remove('changed'), 900);
}

// the song's speed over the grid, when it isn't the usual
const speedBadge = byId('speed-badge');
let shownRate = Number.NaN;
function showRate() {
  if (editor.rate === shownRate) return;
  shownRate = editor.rate;
  speedBadge.hidden = Math.abs(shownRate - 1) < 1e-6;
  speedBadge.textContent = `${String(Math.round(shownRate * 100))}%`;
}

function tick(now: number) {
  countFrame(now);
  detachedPreview.tick(now);
  showGrid();
  showRate();
  editor.tickTrial();
  const seconds = editor.clock?.currentTime() ?? 0;
  timeLabel.textContent = tr('{0} · beat {1}', formatTime(seconds), editor.playhead().toFixed(3));
  playButton.textContent = editor.isPlaying() ? '❚❚' : '▶';
  showSelection();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

editor.onChange(() => refreshToolbar());

async function openFolder(folder: MapFolder | null) {
  if (folder === null) return;
  if (editor.dirty && !window.confirm('Unsaved changes will be lost. Open another map?')) return;
  try {
    timeline.saveView();
    await editor.open(folder);
    await rememberMapFolder(folder);
    timeline.restoreView();
    void refreshRecent();
  } catch (error) {
    console.error(error);
    editor.setStatus(`Couldn't open: ${error instanceof Error ? error.message : String(error)}`);
  }
}

let copyingMap = false;
editor.onDirty = () => {
  const map = editor.map;
  if (map?.folder.readOnly !== true || copyingMap) return;
  copyingMap = true;
  const original = map.folder;
  void (async () => {
    const answer = await choose(
      'A CustomLevels map owned by someone else',
      'It is read-only. Create a copy in CustomWIPLevels and edit that instead? The original will not be changed.',
      ['Create a copy in CustomWIPLevels', 'Cancel'],
    );
    try {
      if (answer === 0) {
        const copy = await copyMapToWip(original.name, settings().mapFolder || settings().gameFolder);
        if (copy === null) throw new Error('could not create a copy');
        map.folder = copy;
        editor.setStatus(`Copy created in CustomWIPLevels: ${copy.name}`);
      } else {
        timeline.saveView();
        await editor.open(original);
        timeline.restoreView();
      }
    } catch (error) {
      console.error(error);
      editor.setStatus(`Could not create a copy: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      copyingMap = false;
    }
  })();
};

async function refreshRecent() {
  const list = await recentFolders();
  recentSelect.hidden = list.length === 0;
  recentSelect.replaceChildren(
    Object.assign(document.createElement('option'), { value: '', textContent: 'Recent…' }),
    ...list.map((path) => {
      const name = isDesktop() ? path.split(/[\\/]/).at(-1) ?? path : path;
      return Object.assign(document.createElement('option'), { value: path, textContent: name, title: isDesktop() ? path : name });
    }),
  );
}
void refreshRecent();

byId('open').addEventListener('click', () => {
  if (isDesktop()) void mapLibraryDialog(openFolder);
  else void openMapFolder().then(openFolder);
});
byId('new-map').addEventListener('click', () => void newMap());

async function newMap() {
  if (editor.dirty && !window.confirm('Unsaved changes will be lost. Create a new map?')) return;
  let mapper = '';
  try {
    mapper = localStorage.getItem('chroeditor.mapper') ?? '';
  } catch {
    // (only a convenience)
  }
  const made = await newMapDialog(mapper);
  if (made === null) return;
  editor.dirty = false;
  await openFolder(made.folder);
  // (a ready-made environment: put on the new difficulty as the Environment window does)
  if (made.preset !== undefined) await editor.setEnvironmentMods({ preset: made.preset });
  editor.setStatus(`Map created: ${made.folder.name}`);
}
recentSelect.addEventListener('change', () => {
  const path = recentSelect.value;
  recentSelect.value = '';
  if (path !== '') {
    void openRecentFolder(path, settings().mapFolder || settings().gameFolder)
      .then(openFolder)
      .catch((error: unknown) => {
        console.error(error);
        editor.setStatus(error instanceof Error ? error.message : String(error));
      });
  }
});

if (!isDesktop() && 'serviceWorker' in navigator) {
  const scope = new URL('./', document.baseURI).pathname;
  void (window.__lumaticSwRegistration ?? navigator.serviceWorker.getRegistration(scope)).then((registration) => {
    if (registration === undefined) return;

    const showIfWaiting = () => {
      if (registration.waiting === null) return;
      offlineUpdateButton.hidden = false;
      offlineUpdateButton.textContent = tr('Update ready');
      offlineUpdateButton.title = tr('Save your map before applying the editor update');
    };
    const watchInstalling = () => registration.installing?.addEventListener('statechange', showIfWaiting);
    showIfWaiting();
    watchInstalling();
    registration.addEventListener('updatefound', watchInstalling);

    offlineUpdateButton.addEventListener('click', async () => {
      const waiting = registration.waiting;
      if (waiting === null) return;
      if (editor.dirty) {
        if (!window.confirm('Save unsaved changes and apply the update?')) return;
        try {
          await editor.save();
        } catch (error) {
          console.error(error);
          editor.setStatus(tr('Could not save before the update: {0}', error instanceof Error ? error.message : String(error)));
          return;
        }
        if (editor.dirty) {
          editor.setStatus(tr('The update was not applied because the map is still unsaved.'));
          return;
        }
      } else if (!window.confirm('Applying the update reloads the editor. You may need to reopen your map folder. Continue?')) {
        return;
      }

      offlineUpdateButton.disabled = true;
      const controlled = new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
      waiting.postMessage({ type: 'SKIP_WAITING' });
      await controlled;
      window.location.reload();
    });
  }).catch((error: unknown) => console.warn('[lumatic] could not check for an offline update', error));
}
difficultySelect.addEventListener('change', () => {
  const row = editor.difficulties().find((item) => item.key === difficultySelect.value);
  if (row === undefined) return;
  if (editor.dirty && !window.confirm('Unsaved changes will be lost. Switch the difficulty?')) {
    refreshToolbar();
    return;
  }
  timeline.saveView();
  void editor.openDifficulty(row).then(() => timeline.restoreView());
});
// (where the timeline is: kept now and then, and when the window closes)
window.setInterval(() => timeline.saveView(), 2000);
window.addEventListener('beforeunload', () => timeline.saveView());
saveButton.addEventListener('click', () => void save());
byId('settings').addEventListener('click', () => void mapSettingsDialog(editor));
byId('environment').addEventListener('click', () => void environmentDialog(editor));
byId('map-colors').addEventListener('click', () => void colorsDialog(editor));
byId('undo').addEventListener('click', () => editor.undo());
byId('redo').addEventListener('click', () => editor.redo());
playButton.addEventListener('click', () => editor.togglePlay());
const syncZoomTooltips = () => {
  const zoomKey = wheelModifierLabels().zoom;
  byId('zoom-out').title = tr('Zoom out ({0}+wheel)', zoomKey);
  byId('zoom-in').title = tr('Zoom in ({0}+wheel)', zoomKey);
};
byId('zoom-in').addEventListener('click', () => timeline.zoom(1.5));
byId('bookmark').addEventListener('click', () => void timeline.addBookmarkHere());
byId('zoom-out').addEventListener('click', () => timeline.zoom(1 / 1.5));
syncZoomTooltips();
byId('zoom-fit').addEventListener('click', () => timeline.fit());
byId('quest').hidden = !canSendToQuest();
byId('quest').addEventListener('click', () => questDialog(editor, save));

async function save() {
  try {
    await editor.save();
  } catch (error) {
    console.error(error);
    editor.setStatus(`Not saved: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What goes into the BeatSaver zip besides the map (null: cancelled): Lumatic's projects, plus
 *  upfront mod requirement/suggestion and AI/MCP notices so the mapper sees them before packing. */
function packOptions(notices: readonly BeatSaverNotice[]): Promise<{ lumatic: boolean } | null> {
  return new Promise((resolve) => {
    const shade = document.createElement('div');
    shade.className = 'ce-shade';
    const box = document.createElement('div');
    box.className = 'ce-dialog adjust-dialog ce-dialog-choose';
    box.innerHTML = `
      <div class="ce-dialog-title">Archive for BeatSaver</div>
      <div class="nm-dim">The map is saved; the archive gets Info.dat and the files it points to: the song, the cover, the difficulties.</div>
      <div class="bs-notices" data-id="notices"></div>
      <label class="adjust-check"><input type="checkbox" data-id="lumatic"> Add Lumatic's files (the difficulties' projects: effects, groups, rings, to keep working in Lumatic)</label>
      <div class="ce-dialog-buttons"><button type="button" data-id="cancel">Cancel</button><button type="button" class="primary" data-id="pack">Pack</button></div>`;
    const noticesBox = box.querySelector<HTMLElement>('[data-id="notices"]')!;
    if (notices.length === 0) noticesBox.remove();
    else {
      for (const notice of notices) {
        const div = document.createElement('div');
        div.className = `bs-notice ${notice.level === 'error' ? 'bs-notice-err' : notice.level === 'info' ? 'bs-notice-info' : ''}`.trim();
        div.textContent = `${notice.level === 'error' ? '⛔ ' : notice.level === 'warn' ? '⚠ ' : 'ℹ '}${notice.text}`;
        noticesBox.append(div);
      }
    }
    shade.append(box);
    document.body.append(shade);
    const check = box.querySelector<HTMLInputElement>('[data-id="lumatic"]')!;
    check.checked = settings().packLumatic;
    const close = (result: { lumatic: boolean } | null) => {
      shade.remove();
      window.removeEventListener('keydown', keys, true);
      resolve(result);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(null);
      } else if (event.key === 'Enter') {
        event.stopPropagation();
        box.querySelector<HTMLButtonElement>('[data-id="pack"]')!.click();
      }
    };
    window.addEventListener('keydown', keys, true);
    box.querySelector('[data-id="cancel"]')!.addEventListener('click', () => close(null));
    box.querySelector('[data-id="pack"]')!.addEventListener('click', () => {
      setSettings({ packLumatic: check.checked });
      close({ lumatic: check.checked });
    });
  });
}

/** The map packed for BeatSaver: saved first, then Info.dat and what it points to in a zip where the
 *  user picks. */
async function exportBeatSaver() {
  const map = editor.map;
  if (map === null) return;
  // Collect live mod & AI notices before showing the export dialog so the mapper sees them upfront
  let previewNotices: BeatSaverNotice[] = [];
  try {
    const infoName = map.folder.files.find((name) => name.toLowerCase() === 'info.dat');
    const infoText = infoName === undefined ? '{}' : await map.folder.readText(infoName);
    const project = editor.project;
    const mods = project?.environmentMods;
    const requiredMods = [...new Set([...fragmentRequirements(mods), ...(usesNoodlePlaces(editor.objects) ? ['Noodle Extensions'] : [])])];
    const suggestedMods: string[] = [];
    if (
      project !== null &&
      (project.clips.some((clip) => editor.isChromaClip(clip)) ||
        (project.ringBlocks?.length ?? 0) > 0 ||
        hasMods(mods))
    ) {
      suggestedMods.push('Chroma');
    }
    const ai = summarizeAiProvenance(project?.aiProvenance);
    const usedPreset = findPreset(mods?.preset);
    previewNotices = collectBeatSaverNotices(infoText, [], {
      requiredMods,
      suggestedMods,
      aiNotes: ai.notes,
      aiAny: ai.detected ? ai.scope : 'none',
      customEnvironment: usedPreset !== undefined ? { name: usedPreset.name, author: usedPreset.author } : null,
    });
  } catch {
    previewNotices = [];
  }
  const options = await packOptions(previewNotices);
  if (options === null) return;
  try {
    if (editor.dirty) await editor.save();
    editor.setStatus(tr('Packing the archive for BeatSaver…'));
    const pack = await packForBeatSaver(map.folder.files, (name) => map.folder.readBinary(name), options);
    if (pack.missing.length > 0 && !window.confirm(tr('Info.dat points to files that aren\'t in the folder: {0}. Pack the archive anyway?', pack.missing.join(', ')))) {
      editor.setStatus(tr('The archive wasn\'t made'));
      return;
    }
    const infoName = map.folder.files.find((name) => name.toLowerCase() === 'info.dat')!;
    const where = await saveFileAs(packName(await map.folder.readText(infoName)), pack.data, 'Zip', ['zip']);
    if (where === null) {
      editor.setStatus(tr('The archive wasn\'t made'));
      return;
    }
    const size = (pack.data.byteLength / 1024 / 1024).toFixed(1);
    editor.setStatus(tr('BeatSaver archive: {0} ({1} MB, {2} files)', where, size, pack.files.length));
    if (pack.warnings.length > 0) {
      await choose(
        tr('Archive for BeatSaver'),
        `${tr('The archive is saved, but BeatSaver may object:')}\n\n${pack.warnings.map((line) => `• ${line}`).join('\n')}`,
        ['OK'],
        0,
      );
    }
  } catch (error) {
    console.error(error);
    editor.setStatus(tr('The archive wasn\'t made: {0}', error instanceof Error ? error.message : String(error)));
  }
}
byId('beatsaver').addEventListener('click', () => void exportBeatSaver());
byId('replay').addEventListener('click', () => {
  if (editor.project === null) return;
  replayDialog(editor, () => {
    setTab('notes');
    noteInspector.openReplayTab();
  });
});
// Drag & drop a .bsor / .dat replay anywhere onto the editor window
window.addEventListener('dragover', (event) => {
  if (editor.project === null) return;
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (editor.project === null) return;
  const file = event.dataTransfer?.files?.[0];
  if (file === undefined || !/\.(bsor|dat)$/iu.test(file.name)) return;
  event.preventDefault();
  void file.arrayBuffer().then(async (buf) => {
    try {
      await editor.loadReplay(new Uint8Array(buf), file.name, 'file');
      setTab('notes');
      noteInspector.openReplayTab();
    } catch (error) {
      editor.setStatus(tr('Could not load replay: {0}', error instanceof Error ? error.message : String(error)));
    }
  });
});
// (what's new after an update; a newer version asked about)
startUpdates(editor);

// ----- the settings (settings.ts): what applies at once, the window, a restart for the rest ----------

new Clicks(editor);
const applyScale = () => window.chroeditorNative?.setZoom?.(settings().uiScale);
applyScale();
onSettings((now, before) => {
  if (now.volume !== before.volume) editor.clock?.setVolume(now.volume);
  if (now.uiScale !== before.uiScale) applyScale();
  if (now.notes !== before.notes || now.previewLights !== before.previewLights) editor.rebuildPreview(true);
  syncViewTools();
  if (now.ringTicks !== before.ringTicks) {
    setRingTickRate(now.ringTicks);
    editor.ringTimingChanged();
  }
  if (now.paste !== before.paste || now.follow !== before.follow) timeline.redraw();
  if (now.wheelGrid !== before.wheelGrid) syncZoomTooltips();
});

/** The editor started again (the language, the reflections): with the same map and difficulty open
 *  when it can be (the desktop app), the changes saved first if the user wants. */
async function restart() {
  if (editor.dirty) {
    if (!window.confirm('Save the changes and restart the editor?')) return;
    await save();
    if (editor.dirty) return;
  }
  try {
    if (editor.map !== null && isDesktop()) sessionStorage.setItem(REOPEN, JSON.stringify({ folder: editor.map.folder.name, difficulty: editor.row?.key ?? '' }));
  } catch {
    // (opened again by hand then)
  }
  window.location.reload();
}
const REOPEN = 'lumatic.reopen';
{
  let again: { folder: string; difficulty: string } | null = null;
  try {
    again = JSON.parse(sessionStorage.getItem(REOPEN) ?? 'null') as typeof again;
    sessionStorage.removeItem(REOPEN);
  } catch {
    again = null;
  }
  if (again !== null) {
    const { folder, difficulty } = again;
    void openRecentFolder(folder, settings().mapFolder || settings().gameFolder)
      .then(openFolder)
      .then(async () => {
        const row = editor.difficulties().find((item) => item.key === difficulty);
        if (row !== undefined && row !== editor.row) await editor.openDifficulty(row);
        timeline.restoreView();
      });
  }
}
byId('app-settings').addEventListener('click', () => settingsDialog(() => void restart(), editor));

// the last moment the hands were on the mouse or the keys: saving waits for a pause in the work
// (a fifth of a second of a big map's saving, in the middle of a drag, is a freeze)
let lastInput = 0;
let buttonsDown = 0;
for (const name of ['keydown', 'pointerdown', 'pointermove', 'pointerup', 'wheel'] as const)
  window.addEventListener(
    name,
    (event) => {
      lastInput = performance.now();
      if (event instanceof PointerEvent) buttonsDown = event.buttons;
    },
    { capture: true, passive: true },
  );
window.addEventListener('blur', () => (buttonsDown = 0));
/** Nothing touched for a moment, no button held, the song not playing. */
const quietNow = () => buttonsDown === 0 && performance.now() - lastInput > 1500 && !editor.isPlaying();

// saved by itself every so many minutes while there are changes (not while a window is open or
// something is being tried; in a pause of the work)
{
  let dirtySince: number | null = null;
  let saving = false;
  window.setInterval(() => {
    const minutes = settings().autosave;
    if (!editor.dirty || editor.project === null || minutes <= 0) {
      dirtySince = null;
      return;
    }
    dirtySince ??= Date.now();
    const busy = saving || !quietNow() || document.querySelector('.ce-shade') !== null || editor.previewExtra !== null || editor.isTrying();
    if (busy || Date.now() - dirtySince < minutes * 60_000) return;
    saving = true;
    void save().finally(() => {
      saving = false;
      dirtySince = null;
    });
  }, 1000);
}

// the keys (hotkeys.ts: by their place on the keyboard — with a Russian layout Ctrl+Z is Ctrl+Я; the
// user's own from "⌨")
const brushStart = (mode: StartMode, name: string) => {
  editor.brush.startMode = mode;
  editor.emit('selection');
  editor.setStatus(`Brush: ${name}`);
};
const brushColor = (ref: 'left' | 'right' | 'white', name: string) => {
  editor.brush.color = { ...editor.brush.color, ref };
  delete editor.brush.color.rgb;
  editor.emit('selection');
  editor.setStatus(`Brush: ${name}`);
};
const stepGrid = (finer: boolean) => timeline.stepGrid(finer);
const stepRate = (up: boolean) => editor.stepRate(up);
const ACTIONS_RUN: Record<string, () => void> = {
  play: () => editor.togglePlay(),
  start: () => editor.seek(0),
  back: () => editor.seek(Math.max(0, editor.snapBeat(editor.playhead()) - (editor.snap || 0.25))),
  forward: () => editor.seek(editor.snapBeat(editor.playhead()) + (editor.snap || 0.25)),
  goto: () =>
    void ask('Go to beat', String(Math.round(editor.playhead() * 1000) / 1000)).then((text) => {
      const beat = Number(text?.replace(',', '.'));
      if (text !== null && Number.isFinite(beat)) editor.seek(Math.max(0, beat));
    }),
  faster: () => stepRate(true),
  slower: () => stepRate(false),
  finer: () => stepGrid(true),
  coarser: () => stepGrid(false),
  zoomIn: () => timeline.zoom(1.5),
  zoomOut: () => timeline.zoom(1 / 1.5),
  fit: () => timeline.fit(),
  loop: () => editor.toggleLoop(),
  precision: () => editor.togglePrecision(),
  rowsUp: () => timeline.scrollRows(-60),
  rowsDown: () => timeline.scrollRows(60),
  bookmark: () => void timeline.addBookmarkHere(),
  prevBookmark: () => {
    const bookmark = editor.nextBookmark(-1);
    if (bookmark !== undefined) editor.seek(bookmark.beat);
  },
  nextBookmark: () => {
    const bookmark = editor.nextBookmark(1);
    if (bookmark !== undefined) editor.seek(bookmark.beat);
  },
  on: () => brushStart('on', 'on'),
  flash: () => brushStart('flash', 'flash'),
  fade: () => brushStart('fade', 'fade'),
  fadeIn: () => brushStart('fadeIn', 'fade in'),
  left: () => brushColor('left', 'left color'),
  right: () => brushColor('right', 'right color'),
  white: () => brushColor('white', 'white color'),
  undo: () => editor.undo(),
  redo: () => editor.redo(),
  copy: () => {
    if (editor.glsSelected.size > 0) {
      const n = editor.copyGlsBlocks([...editor.glsSelected]);
      if (n > 0) editor.setStatus(tr('Copied {0} GLS blocks', String(n)));
      return;
    }
    editor.copy();
  },
  cut: () => {
    if (editor.glsSelected.size > 0) {
      const ids = [...editor.glsSelected];
      editor.copyGlsBlocks(ids);
      editor.deleteGlsBlocks(ids);
      return;
    }
    editor.copy();
    editor.deleteSelection();
  },
  paste: () => {
    const { paste, pasteAt } = settings();
    const over = timeline.pointer();
    const at = editor.snapBeat(pasteAt === 'mouse' && over !== null ? over.beat : editor.playhead());
    if (editor.isGlsEnvironment() && editor.glsClipboard !== null && editor.selection.size === 0) {
      editor.pasteGlsBlocks(at);
      return;
    }
    editor.paste(at, paste === 'row' ? (over?.row ?? editor.libraryRow()?.key ?? null) : null);
  },
  duplicate: () => {
    if (editor.glsSelected.size > 0) {
      editor.duplicateGlsBlocks([...editor.glsSelected], Math.max(editor.snap || 0.25, 1));
      return;
    }
    editor.duplicateSelection();
  },
  delete: () => {
    if (editor.glsSelected.size > 0) {
      editor.deleteGlsBlocks([...editor.glsSelected]);
      return;
    }
    editor.deleteSelection();
  },
  selectAll: () => editor.selectAll(),
  deselect: () => {
    editor.select([]);
    editor.selectLights([]);
    if (editor.glsSelected.size > 0) {
      editor.glsSelected.clear();
      editor.glsInspect = null;
      editor.emit('selection');
    }
  },
  mirror: () => {
    const moved = editor.mirrorAcrossRows();
    editor.setStatus(moved > 0 ? `Mirrored across rows: ${String(moved)} events` : 'To mirror across rows, select events on two rows or more');
  },
  mirrorTime: () => editor.mirrorInTime(),
  adjust: () => adjustDialog(editor),
  group: () => void timeline.groupSelected(),
  preset: () => void presets.saveSelection(),
  noteRed: () => noteKind('red'),
  noteBlue: () => noteKind('blue'),
  noteBomb: () => noteKind('bomb'),
  noteWall: () => noteKind('wall'),
  dirUp: () => editor.setNoteDirection(held.has('KeyA') ? 4 : held.has('KeyD') ? 5 : 0),
  dirDown: () => editor.setNoteDirection(held.has('KeyA') ? 6 : held.has('KeyD') ? 7 : 1),
  dirLeft: () => editor.setNoteDirection(held.has('KeyW') ? 4 : held.has('KeyS') ? 6 : 2),
  dirRight: () => editor.setNoteDirection(held.has('KeyW') ? 5 : held.has('KeyS') ? 7 : 3),
  dirUpLeft: () => editor.setNoteDirection(4),
  dirUpRight: () => editor.setNoteDirection(5),
  dirDownLeft: () => editor.setNoteDirection(6),
  dirDownRight: () => editor.setNoteDirection(7),
  dirDot: () => editor.setNoteDirection(8),
  swapColor: () =>
    editor.updateObjects(editor.noteSelection, (_kind, item) => {
      if ('c' in item) item.c = 1 - item.c;
    }),
  noteArc: () => void editor.makeArc(),
  noteChain: () => void editor.makeChain(),
  notesTab: () => setTab(editor.tab === 'notes' ? 'lights' : 'notes'),
  save: () => void save(),
  open: () => void openMapFolder().then(openFolder),
  new: () => void newMap(),
};
/** On the notes side the editing keys work on its objects. */
const NOTES_RUN: Record<string, () => void> = {
  copy: () => editor.copyNotes(),
  cut: () => editor.cutNotes(),
  paste: () => {
    const over = timeline.pointer();
    editor.pasteNotes(editor.snapBeat(settings().pasteAt === 'mouse' && over !== null ? over.beat : editor.playhead()));
  },
  duplicate: () => {
    editor.copyNotes();
    const picked = editor.selectedObjects();
    if (picked.length === 0) return;
    const last = Math.max(...picked.map(({ item }) => item.b));
    editor.pasteNotes(last + (editor.snap || 0.25));
  },
  delete: () => editor.deleteNoteSelection(),
  selectAll: () => editor.selectAllNotes(),
  deselect: () => editor.selectNotes([]),
  mirror: () => mirrorObjects(editor),
};

function noteKind(kind: 'red' | 'blue' | 'bomb' | 'wall') {
  editor.noteTool = { ...editor.noteTool, kind };
  // (notes picked: they take the colour)
  if ((kind === 'red' || kind === 'blue') && editor.noteSelection.size > 0) {
    editor.updateObjects(editor.noteSelection, (objectKind, item) => {
      if (objectKind === 'notes' && 'c' in item) item.c = kind === 'red' ? 0 : 1;
    });
  } else editor.emit('selection');
}

/** The direction keys held (two at once: a diagonal). */
const held = new Set<string>();
window.addEventListener('keydown', (event) => held.add(event.code));
window.addEventListener('keyup', (event) => held.delete(event.code));
window.addEventListener('blur', () => held.clear());

// the number pad types its digits in a field whether NumLock is on or not (off, its keys are arrows,
// Home, End… — and in a number field the arrows would change the number), its point a point in a
// number field (a Russian layout gives a comma there, which a number field won't take)
window.addEventListener(
  'keydown',
  (event) => {
    const target = event.target;
    const number = target instanceof HTMLInputElement && target.type === 'number';
    const text = target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && ['text', 'search'].includes(target.type));
    if ((!number && !text) || event.ctrlKey || event.metaKey || event.altKey) return;
    const char = /^Numpad(\d)$/u.exec(event.code)?.[1] ?? (number && event.code === 'NumpadDecimal' ? '.' : undefined);
    if (char === undefined || event.key === char) return;
    event.preventDefault();
    document.execCommand('insertText', false, char);
  },
  true,
);
function runEditorAction(action: string) {
  if (action === 'escape') {
    if (editor.tab === 'notes') {
      if (editor.previewExtra !== null) editor.stopTrial();
      else if (editor.songRange !== null) editor.setSongRange(null);
      else editor.selectNotes([]);
      return;
    }
    if (editor.previewExtra !== null) editor.stopTrial();
    else if (editor.songRange !== null) editor.setSongRange(null);
    else if (editor.tool.kind !== 'clip') {
      editor.tool = { kind: 'clip' };
      library.render();
      editor.setStatus('Drawing plain light');
    } else if (editor.selection.size > 0 && editor.openEffect === null) editor.select([]);
    else if (editor.openEffect !== null) editor.enterEffect(null);
    else if (editor.lightSelection.size > 0) editor.selectLights([]);
    else if (editor.focus !== null) editor.enterGroup(editor.focusPath().at(-2)?.id ?? null);
    return;
  }
  if (editor.tab === 'notes' && NOTES_RUN[action] !== undefined) NOTES_RUN[action]();
  else ACTIONS_RUN[action]?.();
}
window.chroeditorNative?.preview?.onHotkey(runEditorAction);
window.chroeditorNative?.preview?.onKeyState((code, down) => {
  if (down) held.add(code);
  else held.delete(code);
});
window.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement;
  if (document.querySelector('.ce-shade') !== null) return;
  const typing = target.tagName === 'TEXTAREA' || (target instanceof HTMLInputElement && ['text', 'number', 'search'].includes(target.type));
  if (typing) return;
  const ctrl = event.ctrlKey || event.metaKey;
  if (target.tagName === 'SELECT' && !ctrl) return;
  if (event.code === 'Escape' && !ctrl) {
    runEditorAction('escape');
    event.preventDefault();
    return;
  }
  const combo = comboOf(event);
  const action = combo === null ? null : actionFor(combo, editor.tab);
  if (action === null) return;
  runEditorAction(action);
  event.preventDefault();
});

// (a click anywhere else leaves the field being typed in — also on the timeline, which keeps the focus
// where it is: the panels are drawn again only once their fields are left)
window.addEventListener(
  'mousedown',
  (event) => {
    const active = document.activeElement;
    const typing = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && ['text', 'number', 'search'].includes(active.type));
    if (typing && event.target instanceof Node && !active.contains(event.target)) active.blur();
  },
  true,
);

// (a clicked button gives the focus back: Space is play, not "press that button again")
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  if (target instanceof HTMLButtonElement || (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'range' || target.type === 'color'))) target.blur();
});
document.addEventListener('change', (event) => {
  const target = event.target as HTMLElement;
  if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === 'range')) target.blur();
});

// leaving with unsaved changes: the desktop window asks (electron/main.ts — it calls these two); a
// browser has only its own question
Object.assign(window, {
  chroeditorUnsaved: () => (editor.dirty && editor.project !== null ? `${editor.map?.parsed.mapMeta.title ?? ''} — ${editor.row?.label ?? ''}: there are unsaved changes.` : null),
  chroeditorSave: async () => {
    try {
      await editor.save();
      return !editor.dirty;
    } catch (error) {
      console.error(error);
      return false;
    }
  },
});
window.addEventListener('beforeunload', (event) => {
  if (!isDesktop() && editor.dirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});

// a press on the timeline, the 3D view or any other drawing (not on a field): the field typed into
// before lets go of the keyboard — else Ctrl+Z and the other keys went on to it (several canvases stop
// the browser moving the focus themselves)
window.addEventListener(
  'mousedown',
  (event) => {
    const target = event.target as HTMLElement | null;
    const active = document.activeElement;
    if (target === null || !(active instanceof HTMLElement) || active === document.body) return;
    if (target.closest('input, textarea, select, [contenteditable="true"]') !== null || active.contains(target)) return;
    const editable = active instanceof HTMLInputElement ? !['button', 'checkbox', 'radio', 'range', 'color'].includes(active.type) : active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement;
    if (editable) active.blur();
  },
  true,
);

// unsaved changes copied aside every 2 minutes (Lumatic backups/autosave): a hang or a crash loses
// little — the map offers them back when it's opened next. In a pause of the work (else at most
// 3 minutes late: then at once)
{
  let lastCopy = performance.now();
  let copying = false;
  window.setInterval(() => {
    const since = performance.now() - lastCopy;
    if (copying || since < 120_000 || (!quietNow() && since < 300_000)) return;
    copying = true;
    lastCopy = performance.now();
    void editor
      .autosaveCopy()
      .catch((error: unknown) => console.warn('[lumatic] autosave failed', error))
      .finally(() => (copying = false));
  }, 1000);
}

// the desktop window: the keyboard back after the page's own confirm / alert boxes (Windows leaves
// the window looking focused while no field takes keys — a grey selection), and on a click into a
// page that has lost it
{
  const native = window.chroeditorNative;
  if (native?.refocus !== undefined) {
    const refocus = native.refocus;
    const confirmBox = window.confirm.bind(window);
    const alertBox = window.alert.bind(window);
    window.confirm = (message?: string) => {
      const answer = confirmBox(message);
      refocus();
      return answer;
    };
    window.alert = (message?: string) => {
      alertBox(message);
      refocus();
    };
    window.addEventListener('mousedown', () => {
      if (!document.hasFocus()) refocus();
    }, true);
  }
  // what goes wrong on the page: into the app's log too — and what was done just before (keys, buttons,
  // the status line), so a hang or an error can be traced back
  if (native?.log !== undefined) {
    const write = native.log;
    window.addEventListener(
      'keydown',
      (event) => {
        const target = event.target as HTMLElement;
        const typing = target instanceof HTMLInputElement && ['text', 'number', 'search'].includes(target.type);
        // (what's typed into fields isn't written: only the keys that do something)
        if (typing && !['Enter', 'Escape', 'Tab'].includes(event.key) && !event.ctrlKey) return;
        write('key', `${event.ctrlKey ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.altKey ? 'Alt+' : ''}${event.code}${typing ? ` in ${target.className || 'a field'}` : ''}`);
      },
      true,
    );
    window.addEventListener(
      'click',
      (event) => {
        const button = (event.target as HTMLElement | null)?.closest('button');
        if (button !== null && button !== undefined) write('click', (button.textContent ?? '').trim().slice(0, 60) || button.title.slice(0, 60) || button.className);
      },
      true,
    );
    editor.onStatus((text) => write('status', text));
    window.addEventListener('error', (event) => write('error', `${event.message} (${event.filename}:${String(event.lineno)})${event.error instanceof Error && event.error.stack !== undefined ? `\n${event.error.stack}` : ''}`));
    window.addEventListener('unhandledrejection', (event) => write('rejection', event.reason instanceof Error ? (event.reason.stack ?? event.reason.message) : String(event.reason)));
  }
  // started again after a hang or a crash: the map that was open, opened again
  const reopen = new URLSearchParams(window.location.search).get('reopen');
  if (reopen !== null && reopen !== '') void openRecentFolder(reopen, settings().mapFolder || settings().gameFolder).then(openFolder);
}

// the splitter between the 3D view and the timeline (where it is: kept for each side — the notes side
// gives the 3D view more room at first)
const SPLIT_KEY = 'lumatic.split';
function applySplit() {
  const app = byId('app');
  if (detachedPreview.active) {
    app.style.gridTemplateRows = 'auto 0 0 minmax(0, 1fr)';
    return;
  }
  let saved: Record<string, number> = {};
  try {
    saved = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? '{}') as Record<string, number>;
  } catch {
    saved = {};
  }
  const mode = editor.envMode ? 'scene' : editor.tab;
  const top = saved[mode];
  if (top !== undefined) app.style.gridTemplateRows = `auto ${String(Math.min(window.innerHeight - 220, Math.max(140, top)))}px 6px 1fr`;
  else if (editor.envMode) app.style.gridTemplateRows = 'auto minmax(180px, 54%) 6px 1fr';
  else app.style.gridTemplateRows = editor.tab === 'notes' ? 'auto minmax(160px, 62%) 6px 1fr' : '';
}
{
  const app = byId('app');
  const splitter = byId('splitter');
  let dragging = false;
  splitter.addEventListener('mousedown', () => (dragging = true));
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    try {
      const saved = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? '{}') as Record<string, number>;
      saved[editor.envMode ? 'scene' : editor.tab] = byId('preview-wrap').getBoundingClientRect().height;
      localStorage.setItem(SPLIT_KEY, JSON.stringify(saved));
    } catch {
      // (only a convenience)
    }
  });
  splitter.addEventListener('dblclick', () => {
    try {
      const saved = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? '{}') as Record<string, number>;
      delete saved[editor.envMode ? 'scene' : editor.tab];
      localStorage.setItem(SPLIT_KEY, JSON.stringify(saved));
    } catch {
      // (only a convenience)
    }
    applySplit();
  });
  splitter.title = 'Drag to change the timeline height (the lights and the notes each have their own); double click — back to default';
  window.addEventListener('mousemove', (event) => {
    if (!dragging) return;
    const bar = byId('toolbar').getBoundingClientRect().bottom;
    const top = Math.min(window.innerHeight - 220, Math.max(140, event.clientY - bar));
    app.style.gridTemplateRows = `auto ${String(top)}px 6px 1fr`;
  });
}
applySplit();

refreshToolbar();

// Automation bridge for agents (electron/automation.ts drives it over the local HTTP server that
// the app starts with --automation). Kept tiny: the editor instance and the detached-preview
// wrapper this page already own.
{
  // Console capture for the automation bridge: agents read the page's logs over the local server
  // (renderer console lines never reach the main process stdout). The original console still works.
  const automationLogs: { seq: number; beat: number; level: string; text: string }[] = [];
  let automationLogSeq = 0;
  const stringifyArgument = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return `${value.name}: ${value.message}${value.stack === undefined ? '' : `\n${value.stack.split('\n').slice(1, 4).join('\n')}`}`;
    try {
      const seen = new WeakSet<object>();
      return JSON.stringify(value, (_key, item: unknown) => {
        if (typeof item === 'object' && item !== null) {
          if (seen.has(item)) return '[circular]';
          seen.add(item);
          if (item instanceof Error) return `${item.name}: ${item.message}`;
        }
        return item;
      }) ?? String(value);
    } catch {
      return String(value);
    }
  };
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      try {
        automationLogSeq += 1;
        automationLogs.push({
          seq: automationLogSeq,
          beat: Math.round(editor.playhead() * 1000) / 1000,
          level,
          text: args.map(stringifyArgument).join(' ').slice(0, 2000),
        });
        if (automationLogs.length > 600) automationLogs.splice(0, automationLogs.length - 600);
      } catch {
        // (logging must never break the app)
      }
      original(...args);
    };
  }
  // Event queries over the parsed difficulty: what fires in a beat window (animations, basic
  // light events, parent assignments) — the map questions agents used to answer with ad-hoc
  // scripts over the raw .dat files.
  const queryDifficulty = (from: number, to: number, track: string | null, kind: string | null) => {
    const difficulty = editor.row?.difficulty;
    if (difficulty === undefined) return { error: 'no open difficulty' };
    const matches = (name: string) => track === null || track === '' || name.toLowerCase().includes(track.toLowerCase());
    const kindWanted = (wanted: string) => kind === null || kind === '' || kind === 'all' || kind === wanted;
    const result: Record<string, unknown> = { from, to, kind: kind ?? 'all', track: track ?? '' };
    if (kindWanted('animation')) {
      const rows: Record<string, unknown>[] = [];
      let total = 0;
      for (const animation of difficulty.chromaEnvironment.animations) {
        const beat = animation.songBpmTime;
        if (beat < from || beat > to) continue;
        const names = animation.track.filter(matches);
        if (names.length === 0) continue;
        total += 1;
        if (rows.length >= 2000) continue;
        const props: Record<string, unknown> = {};
        for (const [prop, points] of [['position', animation.position], ['scale', animation.scale], ['color', animation.color]] as const) {
          const last = points?.[points.length - 1];
          if (last !== undefined && 'value' in last) props[prop] = last.value;
        }
        rows.push({ b: Math.round(beat * 1000) / 1000, track: names.join('+'), dur: animation.durationSongBpmTime, props });
      }
      result.animations = rows;
      result.animationsTotal = total;
      result.animationsTruncated = total > rows.length;
    }
    if (kindWanted('event')) {
      const rows: Record<string, unknown>[] = [];
      let total = 0;
      for (const event of difficulty.events) {
        const beat = event.songBpmTime;
        if (beat < from || beat > to) continue;
        total += 1;
        if (rows.length >= 4000) continue;
        const lightIds = event.customData?.lightIds;
        rows.push({
          b: Math.round(beat * 1000) / 1000,
          type: event.type,
          value: event.value,
          float: Math.round((event.floatValue ?? 0) * 1000) / 1000,
          ...(Array.isArray(lightIds) ? { lightIds } : {}),
        });
      }
      result.events = rows;
      result.eventsTotal = total;
      result.eventsTruncated = total > rows.length;
    }
    if (kindWanted('parent')) {
      const rows: Record<string, unknown>[] = [];
      for (const parent of difficulty.noodle.parentEvents) {
        const beat = parent.songBpmTime;
        if (beat < from || beat > to) continue;
        const children = parent.childrenTracks ?? [];
        if (track !== null && track !== '' && !children.some(matches) && !matches(parent.parentTrack ?? '')) continue;
        rows.push({
          b: Math.round(beat * 1000) / 1000,
          parent: parent.parentTrack,
          wps: parent.worldPositionStays === true,
          children: children.length,
          sample: children.slice(0, 4),
        });
      }
      result.parents = rows;
    }
    return result;
  };
  const automationRpc = createAutomationRpc({ editor, preview, fly, detachedPreview, setTab, refreshToolbar });
  Object.assign((window as unknown as { chroeditor: Record<string, unknown> }).chroeditor, {
    automation: {
      state: () => automationRpc.state(),
      rpc: (method: string, params?: Record<string, unknown>) => automationRpc.rpc(method, params),
      seek: (beat: number) => editor.seek(Math.max(0, Number.isFinite(beat) ? beat : 0)),
      play: () => {
        if (!editor.isPlaying()) editor.togglePlay();
      },
      pause: () => {
        if (editor.isPlaying()) editor.togglePlay();
      },
      open: async (folder: string, options?: { onDirty?: 'error' | 'save' | 'discard'; force?: boolean }) => {
        const policy = options?.force === true ? 'discard' : (options?.onDirty ?? 'error');
        if (editor.dirty) {
          if (policy === 'error') {
            return {
              ok: false,
              code: 'DIRTY_UNSAVED',
              error: 'Unsaved changes on current difficulty. Call lumatic_save first, or pass onDirty: "save" or force: true.',
            };
          }
          if (policy === 'save') await editor.save();
        }
        const found = await openRecentFolder(folder, settings().mapFolder || settings().gameFolder);
        if (found === null) {
          return { ok: false, code: 'FOLDER_NOT_FOUND', error: `Could not open map folder "${folder}".` };
        }
        const prevSuppress = editor.suppressAutosavePrompt;
        editor.suppressAutosavePrompt = true;
        try {
          timeline.saveView();
          await editor.open(found);
          timeline.restoreView();
          void refreshRecent();
          refreshToolbar();
        } finally {
          editor.suppressAutosavePrompt = prevSuppress;
        }
        return { ok: true, state: automationRpc.state() };
      },
      difficulties: () => editor.difficulties().map((row) => ({ key: row.key, label: row.label, environment: row.environmentId })),
      difficulty: async (key: string, options?: { onDirty?: 'error' | 'save' | 'discard'; force?: boolean }) => {
        const row = editor.difficulties().find((item) => item.key === key);
        if (row === undefined) {
          return {
            ok: false,
            code: 'DIFFICULTY_NOT_FOUND',
            error: `Difficulty "${key}" not found. Call lumatic_difficulties to list valid keys.`,
          };
        }
        const policy = options?.force === true ? 'discard' : (options?.onDirty ?? 'error');
        if (editor.dirty) {
          if (policy === 'error') {
            return {
              ok: false,
              code: 'DIRTY_UNSAVED',
              error: 'Unsaved changes on current difficulty. Call lumatic_save first, or pass onDirty: "save" or force: true.',
            };
          }
          if (policy === 'save') await editor.save();
        }
        const prevSuppress = editor.suppressAutosavePrompt;
        editor.suppressAutosavePrompt = true;
        try {
          timeline.saveView();
          await editor.openDifficulty(row);
          timeline.restoreView();
          refreshToolbar();
        } finally {
          editor.suppressAutosavePrompt = prevSuppress;
        }
        return { ok: true, state: automationRpc.state() };
      },
      previewDetach: () => {
        void detachedPreview.detach().catch(() => undefined);
      },
      previewAttach: () => detachedPreview.close(),
      logs: (after: number, clear: boolean) => {
        const entries = automationLogs.filter((entry) => entry.seq > after);
        if (clear === true) automationLogs.length = 0;
        return { lastSeq: automationLogSeq, kept: automationLogs.length, entries };
      },
      query: queryDifficulty,
      scene: () => preview.view.chromaSceneStats(),
      rows: async () => {
        const infoProbe = editor.map === null
          ? null
          : await editor.map.folder.readText('Info.dat').then((text) => {
              const root = JSON.parse(text) as { _difficultyBeatmapSets?: unknown[] };
              return { length: text.length, head: text.slice(0, 100), sets: Array.isArray(root._difficultyBeatmapSets) ? root._difficultyBeatmapSets.length : -1 };
            }).catch((error: unknown) => ({ readError: String(error) }));
        return {
          files: editor.map?.folder.files ?? null,
          rows: editor.map?.parsed.rows.map((row) => ({
            key: row.key,
            hasDifficulty: row.difficulty !== undefined,
            environmentId: row.environmentId,
            environmentSupported: row.environmentSupported,
          })) ?? null,
          infoProbe,
        };
      },
    },
  });
}

// (the notes side's track and camera too, for tests and the console)
Object.assign((window as unknown as { chroeditor: Record<string, unknown> }).chroeditor, { noteTrack, fly, detachedPreview });
