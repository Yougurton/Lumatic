// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { tr } from '../i18n';
import type { LocalReplayEntry, QuestReplayEntry } from '../platform';
import { setSettings, settings } from '../ui/settings';
import type { QuestApi } from './quest-dialog';

const cleanError = (error: unknown) =>
  error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/u, '') : String(error);

const questApi = () => (window.chroeditorNative as { quest?: QuestApi } | undefined)?.quest;
const replayApi = () => window.chroeditorNative?.replays;

function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9а-яё]+/giu, ' ').trim();
}

export interface ParsedReplayName {
  song: string;
  difficulty: string;
  tag: 'practice' | 'fail' | 'exit' | null;
  matchesCurrentMap: boolean;
}

/** Extracts readable song, difficulty and run tag from BeatLeader / Replay filenames. */
export function describeReplayFilename(fileName: string, currentMapTitle: string): ParsedReplayName {
  const base = fileName.replace(/\.(bsor|dat)$/iu, '');
  let tag: ParsedReplayName['tag'] = null;
  let rest = base.replace(/^\d*-/u, '');
  const tagMatch = /^(practice|fail|exit)-(.+)$/iu.exec(rest);
  if (tagMatch !== null) {
    tag = tagMatch[1]!.toLowerCase() as ParsedReplayName['tag'];
    rest = tagMatch[2]!;
  }
  const diffMatch = /^(.*?)-(Easy|Normal|Hard|ExpertPlus|Expert)-(?:Standard|OneSaber|NoArrows|90Degree|360Degree|Lawless|Lightshow)-/iu.exec(rest);
  const song = diffMatch !== null ? diffMatch[1]!.trim() : rest.trim();
  const difficulty = diffMatch !== null ? diffMatch[2]! : '';
  const normMap = normalizeTitle(currentMapTitle);
  const normFile = normalizeTitle(base);
  const matchesCurrentMap = normMap.length >= 3 && normFile.includes(normMap);
  return { song: song || fileName, difficulty, tag, matchesCurrentMap };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${String(bytes)} B`;
}

function formatModified(ms: number): string {
  if (!(ms > 0)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return tr('just now');
  if (diffSec < 3600) return tr('{0} min ago', Math.floor(diffSec / 60));
  if (diffSec < 86400) return tr('{0} h ago', Math.floor(diffSec / 3600));
  const date = new Date(ms);
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

async function resolveReadyQuestSerial(): Promise<string | null> {
  const q = questApi();
  if (q === undefined) return null;
  const adb = await q.findAdb(settings().adbPicked || undefined);
  if (adb === null) return null;
  const list = await q.devices();
  const ready = list.filter((d) => d.state === 'device');
  if (ready.length === 0) return null;
  // Prefer remembered serial if ready; otherwise prefer USB (fastest pull) over Wi-Fi.
  const remembered = ready.find((d) => d.serial === settings().questSerial);
  if (remembered !== undefined) return remembered.serial;
  return ready.find((d) => !d.wifi)?.serial ?? ready[0]!.serial;
}

/**
 * One-click helper: pulls the newest replay for the currently open map from the connected Meta Quest.
 * Never silently loads a replay from a different song; returns `false` when no matching replay exists
 * so the caller can open the Replay dialog for manual selection.
 */
export async function pullLatestQuestReplay(editor: Editor): Promise<boolean> {
  const rApi = replayApi();
  if (rApi === undefined) return false;
  editor.setStatus(tr('Looking for Quest headset…'));
  const serial = await resolveReadyQuestSerial();
  if (serial === null) {
    editor.setStatus(tr('No Quest headset connected. Open Replay dialog to connect.'));
    return false;
  }
  editor.setStatus(tr('Reading replays from Quest…'));
  const entries = await rApi.questList(serial);
  if (entries.length === 0) {
    editor.setStatus(tr('No replays found on Quest (Mods/bl/replays or Mods/Replay/replays).'));
    return false;
  }
  const currentTitle = editor.map?.parsed.mapMeta.title ?? '';
  const target =
    currentTitle.trim() === ''
      ? entries[0]
      : entries.find((entry) => describeReplayFilename(entry.name, currentTitle).matchesCurrentMap);
  if (target === undefined) {
    editor.setStatus(
      tr('No replay for "{0}" found on Quest. For WIP maps, enable "Keep practice replays" in BeatLeader settings.', currentTitle),
    );
    return false;
  }
  editor.setStatus(tr('Pulling {0}…', target.name));
  const buffer = await rApi.questPull(serial, target.path);
  await editor.loadReplay(new Uint8Array(buffer), target.name, 'quest', target.path);
  return true;
}

/** Opens the Replay import dialog (Meta Quest ADB, PCVR UserData, and local .bsor / .dat file). */
export function replayDialog(editor: Editor, onLoaded?: () => void) {
  const shade = document.createElement('div');
  shade.className = 'ce-shade';
  const box = document.createElement('div');
  box.className = 'ce-dialog replay-dialog';

  const nativeReplays = replayApi();
  const qApi = questApi();
  const desktop = nativeReplays !== undefined && qApi !== undefined;
  const currentTitle = editor.map?.parsed.mapMeta.title ?? '';

  box.innerHTML = `
    <div class="ce-dialog-title">${tr('Playtest Replay')}</div>
    ${
      desktop
        ? `
      <div class="rd-tabs">
        <button type="button" class="active" data-tab="quest">🥽 Meta Quest</button>
        <button type="button" data-tab="pcvr">🖥 PCVR</button>
        <button type="button" data-tab="file">📂 ${tr('File')}</button>
      </div>
      <div class="rd-pane" data-pane="quest">
        <div class="rd-bar">
          <span class="nm-dim" data-id="quest-state">${tr('Looking for Quest headset…')}</span>
          <span class="adjust-gap"></span>
          <button type="button" data-id="quest-wifi" title="${tr('Find Quest over Wi-Fi')}">📶 Wi-Fi</button>
          <button type="button" data-id="quest-refresh" title="${tr('Refresh list')}">⟳</button>
        </div>
        <div class="rd-quick" data-id="quest-quick" hidden>
          <button type="button" class="primary" data-id="quest-latest-map" hidden>🎯 ${tr('Pull latest for this map')}</button>
          <button type="button" data-id="quest-latest">⬇ ${tr('Pull latest replay')}</button>
        </div>
        <div class="rd-hint nm-dim" data-id="quest-wip-hint" hidden></div>
        <div class="rd-list" data-id="quest-list"></div>
      </div>
      <div class="rd-pane" data-pane="pcvr" hidden>
        <div class="rd-bar">
          <span class="nm-dim" data-id="pcvr-state">${tr('Scanning Beat Saber UserData…')}</span>
          <span class="adjust-gap"></span>
          <button type="button" data-id="pcvr-refresh" title="${tr('Refresh list')}">⟳</button>
        </div>
        <div class="rd-list" data-id="pcvr-list"></div>
      </div>`
        : ''
    }
    <div class="rd-pane" data-pane="file" ${desktop ? 'hidden' : ''}>
      <div class="rd-drop" data-id="drop">
        <div class="rd-drop-title">${tr('Drop a .bsor or .dat replay file here')}</div>
        <div class="nm-dim">${tr('Supports BeatLeader / Quest Replay (.bsor) and ScoreSaber (.dat)')}</div>
        <button type="button" class="primary" data-id="pick-file">📂 ${tr('Choose replay file…')}</button>
      </div>
    </div>
    <div class="rd-error" data-id="error" hidden></div>
    <div class="ce-dialog-buttons">
      ${editor.replay !== null ? `<button type="button" data-id="clear-replay">✕ ${tr('Clear replay')}</button>` : ''}
      <span class="adjust-gap"></span>
      <button type="button" data-id="close">${tr('Close')}</button>
    </div>
  `;

  shade.append(box);
  document.body.append(shade);

  const el = <T extends HTMLElement>(id: string) => box.querySelector<T>(`[data-id="${id}"]`);
  let closed = false;
  let busy = false;
  let activeSerial: string | null = null;
  let questEntries: QuestReplayEntry[] = [];
  let pcvrLoaded = false;

  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKey, true);
    shade.remove();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.code === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }
  };
  window.addEventListener('keydown', onKey, true);
  shade.addEventListener('mousedown', (event) => {
    if (event.target === shade && !busy) close();
  });
  el('close')?.addEventListener('click', close);
  el('clear-replay')?.addEventListener('click', () => {
    editor.clearReplay();
    close();
  });

  const setError = (text: string | null) => {
    const node = el('error');
    if (node === null) return;
    node.hidden = text === null || text === '';
    node.textContent = text ?? '';
  };

  async function loadBytes(bytes: Uint8Array, name: string, source: 'quest' | 'pcvr' | 'file', remotePath?: string) {
    if (busy) return;
    busy = true;
    setError(null);
    try {
      await editor.loadReplay(bytes, name, source, remotePath);
      onLoaded?.();
      close();
    } catch (error) {
      setError(cleanError(error));
    } finally {
      busy = false;
    }
  }

  function renderEntries<T extends { name: string; modified: number; size: number; source: string }>(
    container: HTMLElement,
    entries: T[],
    emptyHint: string,
    onPick: (entry: T) => void,
    extraBadge?: (entry: T) => string,
  ) {
    container.replaceChildren();
    if (entries.length === 0) {
      container.append(Object.assign(document.createElement('div'), { className: 'rd-empty nm-dim', textContent: emptyHint }));
      return;
    }
    for (const entry of entries) {
      const parsed = describeReplayFilename(entry.name, currentTitle);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'rd-item';
      if (parsed.matchesCurrentMap) row.classList.add('match');
      row.title = entry.name;

      const main = document.createElement('div');
      main.className = 'rd-item-main';
      const titleSpan = Object.assign(document.createElement('span'), { className: 'rd-item-song', textContent: parsed.song });
      main.append(titleSpan);
      if (parsed.matchesCurrentMap) {
        main.append(Object.assign(document.createElement('span'), { className: 'rd-pill match', textContent: tr('This map') }));
      }
      if (parsed.difficulty !== '') {
        main.append(Object.assign(document.createElement('span'), { className: 'rd-pill diff', textContent: parsed.difficulty }));
      }
      if (parsed.tag !== null) {
        main.append(Object.assign(document.createElement('span'), { className: `rd-pill tag-${parsed.tag}`, textContent: parsed.tag }));
      }

      const meta = document.createElement('div');
      meta.className = 'rd-item-meta';
      const parts = [entry.source, extraBadge?.(entry), formatModified(entry.modified), formatSize(entry.size)].filter(
        (v): v is string => v !== undefined && v !== '',
      );
      meta.textContent = parts.join(' · ');

      row.append(main, meta);
      row.addEventListener('click', () => onPick(entry));
      container.append(row);
    }
  }

  async function pullQuestEntry(entry: QuestReplayEntry) {
    if (nativeReplays === undefined || activeSerial === null || busy) return;
    const stateEl = el('quest-state');
    if (stateEl !== null) stateEl.textContent = tr('Pulling {0}…', entry.name);
    busy = true;
    setError(null);
    try {
      const buffer = await nativeReplays.questPull(activeSerial, entry.path);
      await editor.loadReplay(new Uint8Array(buffer), entry.name, 'quest', entry.path);
      onLoaded?.();
      close();
    } catch (error) {
      setError(cleanError(error));
      if (stateEl !== null) stateEl.textContent = tr('Quest ready ({0})', activeSerial);
    } finally {
      busy = false;
    }
  }

  async function refreshQuest(discoverWifi = false) {
    if (qApi === undefined || nativeReplays === undefined) return;
    const stateEl = el('quest-state')!;
    const listEl = el('quest-list')!;
    const quickEl = el('quest-quick')!;
    const latestMapBtn = el<HTMLButtonElement>('quest-latest-map')!;
    setError(null);
    stateEl.textContent = discoverWifi ? tr('Searching for Quest over Wi-Fi…') : tr('Looking for Quest headset…');
    quickEl.hidden = true;
    try {
      const adb = await qApi.findAdb(settings().adbPicked || undefined);
      if (adb === null) {
        stateEl.textContent = tr('adb not found. Set up Quest connection via "Quest" button first.');
        listEl.replaceChildren();
        return;
      }
      if (discoverWifi) {
        const remembered = settings().questAddress ? [settings().questAddress] : [];
        await qApi.discover(remembered).catch(() => undefined);
      }
      const list = await qApi.devices();
      const ready = list.filter((d) => d.state === 'device');
      if (ready.length === 0) {
        const unauth = list.find((d) => d.state === 'unauthorized');
        stateEl.textContent = unauth !== undefined
          ? tr('Allow USB debugging inside the headset and click Refresh.')
          : tr('No Quest connected (plug in USB or click Wi-Fi).');
        listEl.replaceChildren();
        return;
      }
      const picked = ready.find((d) => d.serial === settings().questSerial) ?? ready.find((d) => !d.wifi) ?? ready[0]!;
      activeSerial = picked.serial;
      if (settings().questSerial !== picked.serial) setSettings({ questSerial: picked.serial });
      const label = picked.model || picked.serial;
      stateEl.textContent = tr('Reading replays from {0}…', label);
      questEntries = await nativeReplays.questList(picked.serial);
      if (closed) return;
      stateEl.textContent = tr('{0} · {1} replays', `${label}${picked.wifi ? ' (Wi-Fi)' : ' (USB)'}`, questEntries.length);
      quickEl.hidden = questEntries.length === 0;
      const latestBtn = el<HTMLButtonElement>('quest-latest')!;
      const wipHintEl = el('quest-wip-hint');
      const matched = questEntries.find((entry) => describeReplayFilename(entry.name, currentTitle).matchesCurrentMap);
      latestMapBtn.hidden = matched === undefined;
      latestBtn.classList.toggle('primary', matched === undefined);
      if (matched !== undefined) {
        latestMapBtn.onclick = () => void pullQuestEntry(matched);
      }
      if (wipHintEl !== null) {
        const showHint = currentTitle.trim() !== '' && matched === undefined && questEntries.length > 0;
        wipHintEl.hidden = !showHint;
        if (showHint) {
          wipHintEl.textContent = tr(
            'No replay for "{0}" found on Quest. For WIP maps, enable "Keep practice replays" in BeatLeader settings in-game.',
            currentTitle,
          );
        }
      }
      renderEntries(
        listEl,
        questEntries,
        tr('No .bsor or .dat replays found on Quest. Install BeatLeader or Replay mod on Quest and play a song.'),
        (entry) => void pullQuestEntry(entry),
      );
    } catch (error) {
      if (closed) return;
      setError(cleanError(error));
      stateEl.textContent = tr('Could not read Quest replays');
    }
  }

  async function refreshPcvr() {
    if (nativeReplays === undefined) return;
    const stateEl = el('pcvr-state')!;
    const listEl = el('pcvr-list')!;
    setError(null);
    const gameFolder = settings().gameFolder;
    if (gameFolder.trim() === '') {
      stateEl.textContent = tr('Set the Beat Saber folder in Settings to scan PCVR replays.');
      listEl.replaceChildren();
      return;
    }
    stateEl.textContent = tr('Scanning Beat Saber UserData…');
    try {
      const entries: LocalReplayEntry[] = await nativeReplays.localList(gameFolder);
      if (closed) return;
      pcvrLoaded = true;
      stateEl.textContent = tr('{0} PCVR replays found', entries.length);
      renderEntries(
        listEl,
        entries,
        tr('No replays found in UserData/BeatLeader/Replays or UserData/ScoreSaber/Replays.'),
        (entry) => {
          void (async () => {
            if (busy) return;
            busy = true;
            setError(null);
            try {
              const buffer = await nativeReplays.localRead(entry.path, gameFolder);
              await editor.loadReplay(new Uint8Array(buffer), entry.name, 'pcvr');
              onLoaded?.();
              close();
            } catch (error) {
              setError(cleanError(error));
            } finally {
              busy = false;
            }
          })();
        },
        (entry) => entry.gameVersion,
      );
    } catch (error) {
      if (closed) return;
      setError(cleanError(error));
    }
  }

  if (desktop) {
    const tabButtons = [...box.querySelectorAll<HTMLButtonElement>('.rd-tabs button')];
    const panes = [...box.querySelectorAll<HTMLElement>('.rd-pane')];
    for (const btn of tabButtons) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab!;
        for (const b of tabButtons) b.classList.toggle('active', b === btn);
        for (const p of panes) p.hidden = p.dataset.pane !== tab;
        if (tab === 'pcvr' && !pcvrLoaded) void refreshPcvr();
      });
    }
    el('quest-refresh')?.addEventListener('click', () => void refreshQuest(false));
    el('quest-wifi')?.addEventListener('click', () => void refreshQuest(true));
    el('quest-latest')?.addEventListener('click', () => {
      const latest = questEntries[0];
      if (latest !== undefined) void pullQuestEntry(latest);
    });
    el('pcvr-refresh')?.addEventListener('click', () => void refreshPcvr());
    void refreshQuest(false);
  }

  // File picker + drag & drop (Desktop + Web)
  const dropEl = el('drop');
  const pickFile = async () => {
    if (nativeReplays !== undefined) {
      const picked = await nativeReplays.pickFile();
      if (picked !== null) await loadBytes(new Uint8Array(picked.data), picked.name, 'file');
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.bsor,.dat';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file === undefined) return;
      void file.arrayBuffer().then((buf) => loadBytes(new Uint8Array(buf), file.name, 'file'));
    });
    input.click();
  };
  el('pick-file')?.addEventListener('click', () => void pickFile());

  if (dropEl !== null) {
    dropEl.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropEl.classList.add('over');
    });
    dropEl.addEventListener('dragleave', () => dropEl.classList.remove('over'));
    dropEl.addEventListener('drop', (event) => {
      event.preventDefault();
      dropEl.classList.remove('over');
      const file = event.dataTransfer?.files?.[0];
      if (file === undefined) return;
      void file.arrayBuffer().then((buf) => loadBytes(new Uint8Array(buf), file.name, 'file'));
    });
  }
}
