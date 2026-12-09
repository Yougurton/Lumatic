// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { checkUpdates } from '../updates';
import { tr } from '../i18n';
import { gameEnvironmentsSection } from '../scene/game-environments';
import { hotkeysDialog } from './hotkeys-dialog';
import { DEFAULT_SETTINGS, setSettings, settings, type Settings } from './settings';
import { previewNoteHitSound } from '../audio/clicks';
import { oggQualitySlider } from './grids';
import { CHECK_RULES, CHECK_SOURCES, rulesOf, type CheckRule, type CheckSource } from '../notes/checks';
import { MAPCHECK_DEFAULT_DISABLED_CHECKS, type CheckProfile } from '../notes/check-presets';
import { BOOSTY_URL, DISCORD_URL, SUPPORTER_TIERS } from '../../shared/supporters';
import { clearDownloadedEnvironments, offlineCacheSummary } from '../offline-cache';

/**
 * "Settings": organized into clear sections with grouped cards. Changes apply immediately
 * (language and floor reflections take effect after a restart).
 */

type Section = 'general' | 'timeline' | 'view' | 'sound' | 'checks' | 'saving' | 'game' | 'supporters' | 'about';

const SECTIONS: { id: Section; icon: string; label: string; subtitle: string }[] = [
  { id: 'general', icon: '⚙', label: 'General', subtitle: 'Language, window scale, hotkeys and updates' },
  { id: 'timeline', icon: '▤', label: 'Timeline & pasting', subtitle: 'Scrolling, grid defaults and Ctrl+V behaviour' },
  { id: 'view', icon: '◈', label: '3D view', subtitle: 'Reflections, visual effects and viewport overlays' },
  { id: 'sound', icon: '♪', label: 'Sound', subtitle: 'Volume, latency, note hit sounds and rhythm clicks' },
  { id: 'checks', icon: '✓', label: 'Map check', subtitle: 'Ranking criteria and individual pattern rules' },
  { id: 'saving', icon: '⛁', label: 'Files & saving', subtitle: 'Autosaves, backups, logs and new map format' },
  { id: 'game', icon: '🏛', label: 'Game environments', subtitle: 'Convert official environments from your Beat Saber installation' },
  { id: 'supporters', icon: '★', label: 'Boosty supporters', subtitle: 'People who support Lumatic development on Boosty' },
  { id: 'about', icon: 'ⓘ', label: 'About', subtitle: 'Version, links, credits and licence' },
];

const GRIDS: [string, number][] = [
  ['1', 1],
  ['1/2', 0.5],
  ['1/4', 0.25],
  ['1/8', 0.125],
  ['1/16', 0.0625],
];

const GITHUB_URL = 'https://github.com/Yougurton/Lumatic';
const MAPCHECK_URL = 'https://github.com/KivalEvan/BeatSaber-MapCheck';

let lastSection: Section = 'general';

export function settingsDialog(restart: () => void, editorRef: Editor) {
  const shade = document.createElement('div');
  shade.className = 'ce-shade';
  const box = document.createElement('div');
  box.className = 'ce-dialog settings-dialog';
  const header = document.createElement('div');
  header.className = 'set-header';
  const title = Object.assign(document.createElement('div'), { className: 'ce-dialog-title', textContent: 'Settings' });
  const closeX = Object.assign(document.createElement('button'), { type: 'button', className: 'set-close', textContent: '✕', title: 'Close (Esc)' });
  header.append(title, closeX);
  const tabs = document.createElement('div');
  tabs.className = 'set-tabs';
  const body = document.createElement('div');
  body.className = 'set-body';
  const main = document.createElement('div');
  main.className = 'set-main';
  body.append(tabs, main);
  const note = Object.assign(document.createElement('div'), { className: 'nm-dim set-restart' });
  const buttons = document.createElement('div');
  buttons.className = 'ce-dialog-buttons set-footer';
  const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: 'All to defaults' });
  const gap = Object.assign(document.createElement('span'), { className: 'adjust-gap' });
  const close = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: 'Done' });
  buttons.append(reset, gap, close);
  box.append(header, body, note, buttons);
  shade.append(box);
  document.body.append(shade);

  const started = { language: settings().language, mirror: settings().mirror };
  const needsRestart = () => settings().language !== started.language || settings().mirror !== started.mirror;
  const showRestart = () => {
    note.replaceChildren();
    note.hidden = !needsRestart();
    if (note.hidden) return;
    note.append(Object.assign(document.createElement('span'), { textContent: 'The language and reflections change after the editor restarts.' }));
    const now = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: 'Restart now' });
    now.addEventListener('click', () => {
      done();
      restart();
    });
    note.append(now);
  };

  const change = (patch: Partial<Settings>) => {
    setSettings(patch);
    showRestart();
  };

  // ----- reusable building blocks
  const card = (heading: string, ...items: HTMLElement[]) => {
    const wrap = document.createElement('section');
    wrap.className = 'set-card';
    const h = Object.assign(document.createElement('div'), { className: 'set-card-title', textContent: heading });
    const inner = document.createElement('div');
    inner.className = 'set-card-body';
    inner.append(...items);
    wrap.append(h, inner);
    return wrap;
  };
  const row = (label: string, control: HTMLElement, hint?: string) => {
    const line = document.createElement('div');
    line.className = 'set-row';
    const meta = document.createElement('div');
    meta.className = 'set-meta';
    meta.append(Object.assign(document.createElement('div'), { className: 'set-name', textContent: label }));
    if (hint !== undefined) meta.append(Object.assign(document.createElement('div'), { className: 'nm-dim set-hint', textContent: hint }));
    const ctrl = document.createElement('div');
    ctrl.className = 'set-ctrl';
    ctrl.append(control);
    line.append(meta, ctrl);
    return line;
  };
  const choice = <T,>(options: [string, T, string?][], get: () => T, set: (value: T) => void) => {
    const holder = document.createElement('span');
    holder.className = 'steps-buttons';
    const draw = () =>
      holder.replaceChildren(
        ...options.map(([label, value, hint]) => {
          const item = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
          if (hint !== undefined) item.title = hint;
          item.classList.toggle('active', get() === value);
          item.addEventListener('click', () => {
            set(value);
            draw();
          });
          return item;
        }),
      );
    draw();
    return holder;
  };
  const toggleRow = (label: string, get: () => boolean, set: (on: boolean) => void, hint?: string) => {
    const line = document.createElement('label');
    line.className = 'set-row set-toggle-row';
    const meta = document.createElement('div');
    meta.className = 'set-meta';
    meta.append(Object.assign(document.createElement('div'), { className: 'set-name', textContent: label }));
    if (hint !== undefined) meta.append(Object.assign(document.createElement('div'), { className: 'nm-dim set-hint', textContent: hint }));
    const ctrl = document.createElement('div');
    ctrl.className = 'set-ctrl';
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'set-switch', checked: get() });
    input.addEventListener('change', () => set(input.checked));
    ctrl.append(input);
    line.append(meta, ctrl);
    return line;
  };
  const slider = (min: number, max: number, step: number, get: () => number, set: (value: number) => void, shown: (value: number) => string) => {
    const wrap = document.createElement('span');
    wrap.className = 'set-slider';
    const input = Object.assign(document.createElement('input'), { type: 'range', min: String(min), max: String(max), step: String(step), value: String(get()) });
    const value = Object.assign(document.createElement('span'), { className: 'ins-value', textContent: shown(get()) });
    input.addEventListener('input', () => {
      value.textContent = shown(Number(input.value));
      set(Number(input.value));
    });
    wrap.append(input, value);
    return wrap;
  };
  const number = (min: number, max: number, step: number, get: () => number, set: (value: number) => void) => {
    const input = Object.assign(document.createElement('input'), { type: 'number', min: String(min), max: String(max), step: String(step), value: String(get()) });
    input.className = 'set-number';
    input.addEventListener('change', () => {
      const value = Number(input.value);
      if (Number.isFinite(value)) set(Math.min(max, Math.max(min, value)));
      input.value = String(get());
    });
    return input;
  };
  const percent = (value: number) => `${String(Math.round(value * 100))}%`;
  const offlineCacheCard = () => {
    const summary = Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: tr('Not measured') });
    const measure = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Measure size') });
    const clear = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Clear environment cache'), disabled: true });
    const formatSize = (bytes: number) => {
      if (bytes < 1024) return `${String(bytes)} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };
    let measuredEnvironments = 0;
    const measureCache = async () => {
      measure.disabled = true;
      summary.textContent = tr('Measuring the offline cache…');
      try {
        const info = await offlineCacheSummary();
        if (info === null) {
          summary.textContent = tr('Offline cache is unavailable in this browser.');
          clear.disabled = true;
          measuredEnvironments = 0;
          return;
        }
        measuredEnvironments = info.environments;
        summary.textContent = info.files === 0
          ? tr('The offline cache is empty.')
          : tr('{0} · {1} files · {2} environments', formatSize(info.bytes), info.files, info.environments);
        clear.disabled = measuredEnvironments === 0;
      } catch (error) {
        summary.textContent = tr('Could not read the offline cache: {0}', error instanceof Error ? error.message : String(error));
        clear.disabled = true;
        measuredEnvironments = 0;
      } finally {
        measure.disabled = false;
      }
    };
    measure.addEventListener('click', () => void measureCache());
    clear.addEventListener('click', async () => {
      if (measuredEnvironments === 0) return;
      if (!window.confirm('Remove the downloaded environment files? The editor tools and map files will stay. Environments will need to be opened online again.')) return;
      clear.disabled = true;
      try {
        await clearDownloadedEnvironments();
        await measureCache();
      } catch (error) {
        summary.textContent = tr('Could not clear the offline cache: {0}', error instanceof Error ? error.message : String(error));
      } finally {
        clear.disabled = measuredEnvironments === 0;
      }
    });
    const storedLabel = Object.assign(document.createElement('div'), { className: 'set-name', textContent: tr('Stored offline data') });
    const description = Object.assign(document.createElement('div'), {
      className: 'nm-dim set-hint',
      textContent: tr('This counts Lumatic’s cached editor files and environment assets. It does not include map files in your selected folder.'),
    });
    summary.className = 'nm-dim set-offline-size';
    const info = document.createElement('div');
    info.className = 'set-offline-summary';
    info.append(storedLabel, description, summary);
    const controls = document.createElement('div');
    controls.className = 'set-offline-controls';
    controls.append(measure, clear);
    return card(
      tr('Offline cache'),
      info,
      controls,
    );
  };

  const sections: Record<Section, () => HTMLElement[]> = {
    general: () => [
      card(
        'Interface',
        row(
          'Language',
          choice<Settings['language']>(
            [
              ['Russian', 'ru'],
              ['English', 'en'],
            ],
            () => settings().language,
            (value) => change({ language: value }),
          ),
          'Changes after a restart.',
        ),
        row(
          'Window scale',
          slider(0.7, 1.5, 0.05, () => settings().uiScale, (value) => change({ uiScale: value }), percent),
          'The whole interface bigger or smaller (in the desktop app).',
        ),
      ),
      card(
        'Controls',
        row(
          'Hotkeys',
          Object.assign(document.createElement('button'), { type: 'button', textContent: '⌨ Set…', onclick: () => void hotkeysDialog() }),
          'View and rebind keyboard shortcuts for playback, lights, notes and scene tools.',
        ),
      ),
      card(
        'Updates',
        toggleRow(
          'Check at startup',
          () => settings().checkUpdates,
          (on) => change({ checkUpdates: on }),
          tr('Version {0}. A new version downloads and installs itself, with a list of changes.', __APP_VERSION__),
        ),
        row(
          'Manual check',
          Object.assign(document.createElement('button'), {
            type: 'button',
            textContent: 'Check now',
            onclick: () => void checkUpdates(editorRef, true),
          }),
        ),
      ),
    ],
    timeline: () => [
      card(
        'Navigation & grid',
        row(
          'Mouse wheel',
          choice<Settings['wheel']>(
            [
              ['Scrolls the song', 'time'],
              ['Moves the cursor on the grid', 'cursor', 'As in ChroMapper: one grid step per wheel notch, up — further into the song'],
            ],
            () => settings().wheel,
            (value) => change({ wheel: value }),
          ),
          'Shift+wheel scrolls the rows regardless of this choice.',
        ),
        row(
          'Grid & zoom with wheel',
          choice<Settings['wheelGrid']>(
            [
              ['Ctrl — grid, Alt — zoom', 'ctrl', 'As in ChroMapper and Premiere Pro'],
              ['Alt — grid, Ctrl — zoom', 'alt', 'Classic Lumatic layout'],
            ],
            () => settings().wheelGrid,
            (value) => change({ wheelGrid: value }),
          ),
          'Choose whether Ctrl+wheel or Alt+wheel changes the grid step vs zooms the timeline.',
        ),
        row('Wheel speed', slider(0.25, 3, 0.25, () => settings().wheelSpeed, (value) => change({ wheelSpeed: value }), (value) => `${String(value)}×`)),
        toggleRow('The timeline follows the cursor while playing', () => settings().follow, (on) => change({ follow: on })),
        row('Grid when a map opens', choice<number>(GRIDS, () => settings().grid, (value) => change({ grid: value }))),
      ),
      card(
        'Pasting (Ctrl+V)',
        row(
          'Ctrl+V pastes',
          choice<Settings['paste']>(
            [
              ['Into their own rows', 'own', 'Each event into the row it was copied from'],
              ['Into the row under the mouse', 'row', 'Into the row under the mouse (several copied rows — downward from it); if the mouse isn\'t over the timeline — into the picked row'],
            ],
            () => settings().paste,
            (value) => change({ paste: value }),
          ),
        ),
        row(
          'At which beat',
          choice<Settings['pasteAt']>(
            [
              ['At the song cursor', 'cursor'],
              ['Under the mouse', 'mouse', 'Where the mouse is on the timeline (if it isn\'t over it — at the song cursor)'],
            ],
            () => settings().pasteAt,
            (value) => change({ pasteAt: value }),
          ),
          'A right click on an empty spot of the timeline still lets you choose: into the row under the mouse or as it was.',
        ),
      ),
    ],
    view: () => [
      card(
        'Quality & effects',
        row(
          'Floor reflections',
          choice<Settings['mirror']>(
            [
              ['No', 'none'],
              ['Low', 'low'],
              ['Medium', 'medium'],
              ['High', 'high'],
            ],
            () => settings().mirror,
            (value) => change({ mirror: value }),
          ),
          'Higher looks better but is heavier on the graphics card. Changes after a restart.',
        ),
        toggleRow(
          'Screen displacement effects',
          () => settings().distortion,
          (on) => change({ distortion: on }),
          'Wall refraction and screen distortion effects, as in Beat Saber.',
        ),
        toggleRow(
          'Detailed walls in reflections',
          () => settings().wallReflections,
          (on) => change({ wallReflections: on }),
          'Show translucent wall bodies and edge glow in floor reflections instead of outlines only.',
        ),
        row(
          'Frame rate limit',
          slider(
            30,
            245,
            5,
            () => {
              const limit = settings().fpsLimit;
              return limit <= 0 || limit > 240 ? 245 : Math.max(30, limit);
            },
            (value) => change({ fpsLimit: value >= 245 ? 0 : value }),
            (value) => (value >= 245 ? tr('Unlimited') : `${String(value)} FPS`),
          ),
          'Limit the 3D view frame rate to reduce GPU and CPU load.',
        ),
      ),
      card(
        'Viewport elements',
        toggleRow('Player platform', () => settings().platform, (on) => change({ platform: on })),
        toggleRow('The map\'s notes, bombs and walls', () => settings().notes, (on) => change({ notes: on }), 'Show gameplay objects in the 3D view while working in Lights mode.'),
        toggleRow('Red sight line on the notes track (half jump duration)', () => settings().visionLine, (on) => change({ visionLine: on })),
        toggleRow('Frame counter (FPS) in the 3D view\'s corner', () => settings().fps, (on) => change({ fps: on })),
      ),
    ],
    sound: () => [
      card(
        'Playback',
        row('Song volume', slider(0, 1, 0.05, () => settings().volume, (value) => change({ volume: value }), percent)),
        row(
          'Audio latency, ms',
          number(-500, 500, 5, () => settings().latency, (value) => change({ latency: value })),
          'If the lights in the view window run ahead of the music (Bluetooth headphones, sound card), increase it: the cursor and lights will wait for the sound.',
        ),
      ),
      card(
        'Note hit sounds',
        row(
          'Play hit sound on notes',
          choice<Settings['noteHitsMode']>(
            [
              ['Off', 'off'],
              ['Notes tab only', 'notes'],
              ['All modes', 'all', 'Hear note hits in Notes, Lights and Scene tabs — wherever the notes are shown'],
            ],
            () => settings().noteHitsMode,
            (value) => change({ noteHitsMode: value, noteHits: value !== 'off' }),
          ),
          'Choose whether note hit sounds play only on the Notes tab or across Lights and Scene modes as well.',
        ),
        row(
          'Note hit sound',
          choice<Settings['noteHitSound']>(
            [
              ['New (0.2.0)', 'snap', 'Snappy percussive click with falling tonal body (default since 0.2.0)'],
              ['Classic (0.1.0)', 'classic', 'Original clean high-pitched sine click from 0.1.0'],
            ],
            () => settings().noteHitSound,
            (value) => {
              change({ noteHitSound: value });
              previewNoteHitSound(value);
            },
          ),
          'Switch between the new percussive hit sound and the classic 0.1.0 sine click. Clicking an option previews the sound.',
        ),
        row('Note hit volume', slider(0, 1, 0.05, () => settings().noteHitVolume, (value) => change({ noteHitVolume: value }), percent)),
      ),
      card(
        'Rhythm & event clicks',
        toggleRow('Metronome while playing', () => settings().metronome, (on) => change({ metronome: on })),
        toggleRow('Click on the picked row\'s events', () => settings().eventClicks, (on) => change({ eventClicks: on })),
        row('Click volume', slider(0, 1, 0.05, () => settings().clickVolume, (value) => change({ clickVolume: value }), percent)),
      ),
    ],
    checks: () => {
      const groups: [CheckRule['group'], string][] = [
        ['notes', 'Notes'],
        ['bombs', 'Bombs'],
        ['walls', 'Walls'],
        ['arcs', 'Arcs and chains'],
        ['timing', 'Start, end, speed'],
        ['lights', 'Lighting'],
        ['situational', 'BSMG\'s situational patterns (allowed, with care)'],
      ];
      const boxes: HTMLInputElement[] = [];
      const set = (id: string, on: boolean) => {
        const off = new Set(settings().disabledChecks);
        if (on) off.delete(id);
        else off.add(id);
        change({ disabledChecks: [...off] });
      };
      const all = (on: boolean) => {
        change({
          disabledChecks: on ? [] : CHECK_RULES.map((rule) => rule.id),
          ...(on ? { checkProfile: 'lumatic' as const } : {}),
        });
        for (const box of boxes) box.checked = on;
        drawProfiles();
      };
      const presets: [CheckSource, string, string][] = [
        ['BSMG', 'BSMG', 'BSMG\'s guide (bsmg.wiki)'],
        ['BL', 'BeatLeader', 'BeatLeader\'s ranking criteria'],
        ['SS', 'ScoreSaber', 'ScoreSaber\'s ranking criteria'],
      ];
      const profiles: [CheckProfile, string, string][] = [
        ['mapcheck', tr('MapCheck Default'), tr('Use MapCheck Default activation and matching algorithms; source selectors remain independent.')],
        ['lumatic', tr('Lumatic + extras'), tr('Enable Lumatic-only rules alongside checks shared with MapCheck.')],
      ];
      const presetRow = document.createElement('span');
      presetRow.className = 'steps-buttons';
      const profileRow = document.createElement('span');
      profileRow.className = 'steps-buttons';
      const drawProfiles = () =>
        profileRow.replaceChildren(
          ...profiles.map(([id, label, hint]) => {
            const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title: hint });
            button.classList.toggle('active', settings().checkProfile === id);
            button.addEventListener('click', () => {
              const wanted = new Set(rulesOf(settings().checkSources));
              const profileDisabled = id === 'mapcheck' ? MAPCHECK_DEFAULT_DISABLED_CHECKS : [];
              const disabledChecks = CHECK_RULES
                .filter((rule) => !wanted.has(rule.id) || profileDisabled.includes(rule.id))
                .map((rule) => rule.id);
              change({ checkProfile: id, disabledChecks });
              for (const box of boxes) box.checked = !disabledChecks.includes(box.dataset.rule ?? '');
              drawProfiles();
              drawPresets();
            });
            return button;
          }),
        );
      const drawPresets = () =>
        presetRow.replaceChildren(
          ...presets.map(([id, label, hint]) => {
            const button = Object.assign(document.createElement('button'), { type: 'button', textContent: `${settings().checkSources.includes(id) ? '☑' : '☐'} ${label}`, title: `${hint}. Several can be picked.` });
            button.classList.toggle('active', settings().checkSources.includes(id));
            button.addEventListener('click', () => {
              const now = new Set(settings().checkSources);
              if (now.has(id)) now.delete(id);
              else now.add(id);
              if (now.size === 0) return;
              const sources = CHECK_SOURCES.filter((source) => now.has(source));
              const wanted = new Set(rulesOf(sources));
              const profileDisabled = settings().checkProfile === 'mapcheck' ? MAPCHECK_DEFAULT_DISABLED_CHECKS : [];
              const disabledChecks = CHECK_RULES
                .filter((rule) => !wanted.has(rule.id) || profileDisabled.includes(rule.id))
                .map((rule) => rule.id);
              change({ checkSources: sources, disabledChecks });
              const disabled = new Set(disabledChecks);
              for (const box of boxes) box.checked = !disabled.has(box.dataset.rule ?? '');
              drawPresets();
              drawProfiles();
            });
            return button;
          }),
        );
      drawPresets();
      drawProfiles();
      const quickBtns = document.createElement('div');
      quickBtns.className = 'steps-buttons';
      const onBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Turn all on' });
      const offBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Turn all off' });
      onBtn.addEventListener('click', () => {
        all(true);
        drawPresets();
      });
      offBtn.addEventListener('click', () => {
        all(false);
        drawPresets();
      });
      quickBtns.append(onBtn, offBtn);
      const out: HTMLElement[] = [
        card(
          'Criteria',
          row(tr('Checker preset'), profileRow, tr('Choose which checker behavior is the default. BSMG/BL/SS source selectors remain available.')),
          row('Criteria', presetRow, 'Tick one or more sites: their rules are turned on, and where thresholds differ (hot start, bombs, wall length) the strictest of the picked is used. Single rules can be unticked below.'),
          row('Quick toggle', quickBtns),
        ),
      ];
      for (const [group, heading] of groups) {
        const rules = CHECK_RULES.filter((item) => item.group === group).map((rule) => {
          const line = document.createElement('label');
          line.className = 'set-check-rule';
          const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !settings().disabledChecks.includes(rule.id) });
          box.dataset.rule = rule.id;
          box.addEventListener('change', () => {
            set(rule.id, box.checked);
            drawPresets();
          });
          boxes.push(box);
          line.append(box, Object.assign(document.createElement('span'), { textContent: rule.name }), Object.assign(document.createElement('em'), { textContent: rule.source }), Object.assign(document.createElement('small'), { textContent: rule.about }));
          return line;
        });
        out.push(card(heading, ...rules));
      }
      return out;
    },
    saving: () => [
      ...(window.chroeditorNative === undefined ? [offlineCacheCard()] : []),
      card(
        'Autosave & backups',
        row(
          'Autosave',
          choice<number>(
            [
              ['No', 0],
              ['1 min', 1],
              ['3 min', 3],
              ['5 min', 5],
              ['10 min', 10],
            ],
            () => settings().autosave,
            (value) => change({ autosave: value }),
          ),
          'The map saves itself when it has unsaved changes and no window is open.',
        ),
        row(
          'Autosaves in case of a failure',
          Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: 'every 2 minutes' }),
          'Unsaved changes are copied into “Lumatic backups/autosave” every 2 minutes (the map itself stays as it is; the last 10 are kept). If Lumatic closed or hung without saving, the map offers them back when it is opened next.',
        ),
        row(
          'Backups',
          choice<number>(
            [
              ['No', 0],
              ['3', 3],
              ['5', 5],
              ['10', 10],
              ['20', 20],
            ],
            () => settings().backups,
            (value) => change({ backups: value }),
          ),
          'Before each save the previous difficulty file is copied into the “Lumatic backups” folder next to the map; this many latest copies are kept.',
        ),
        ...(window.chroeditorNative?.openLogs === undefined
          ? []
          : [
              row(
                'Log',
                Object.assign(document.createElement('button'), {
                  type: 'button',
                  textContent: 'Open the log folder',
                  onclick: () => void window.chroeditorNative?.openLogs?.(),
                }),
                'Errors, hangs and window crashes are written into the log (a file a day, the last 14) — it can be attached when telling about a failure.',
              ),
            ]),
      ),
      card(
        'New maps & audio',
        row('Song quality (ogg)', oggQualitySlider(settings().oggQuality, (quality) => change({ oggQuality: quality })), 'For a new map and when the song is made again (silence at the start): Ogg Vorbis, higher — better sound and a bigger file.'),
        row(
          'New map format',
          choice<Settings['newFormat']>(
            [
              ['v3', '3', 'The current format (recommended)'],
              ['v2', '2', 'The old format — for old mods and editors'],
            ],
            () => settings().newFormat,
            (value) => change({ newFormat: value }),
          ),
        ),
      ),
    ],
    game: () => gameEnvironmentsSection(editorRef),
    supporters: () => [supportersPage()],
    about: () => [aboutPage()],
  };

  let section = lastSection;
  const draw = () => {
    lastSection = section;
    tabs.replaceChildren(
      ...SECTIONS.map((item) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.classList.toggle('active', item.id === section);
        tab.append(
          Object.assign(document.createElement('span'), { className: 'set-tab-icon', textContent: item.icon }),
          Object.assign(document.createElement('span'), { className: 'set-tab-label', textContent: item.label }),
        );
        tab.addEventListener('click', () => {
          section = item.id;
          draw();
        });
        return tab;
      }),
    );
    const meta = SECTIONS.find((item) => item.id === section)!;
    const head = document.createElement('div');
    head.className = 'set-section-head';
    head.append(
      Object.assign(document.createElement('h3'), { textContent: meta.label }),
      Object.assign(document.createElement('p'), { className: 'nm-dim', textContent: meta.subtitle }),
    );
    main.replaceChildren(head, ...sections[section]());
    main.scrollTop = 0;
  };
  draw();
  showRestart();

  reset.addEventListener('click', () => {
    if (!window.confirm('Reset all settings to defaults? Hotkeys stay as they are.')) return;
    setSettings({ ...DEFAULT_SETTINGS, language: settings().language });
    draw();
    showRestart();
  });
  const done = () => {
    shade.remove();
    window.removeEventListener('keydown', keys, true);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && document.querySelector('.keys-dialog') === null) {
      event.stopPropagation();
      done();
    }
  };
  window.addEventListener('keydown', keys, true);
  close.addEventListener('click', done);
  closeX.addEventListener('click', done);
  shade.addEventListener('mousedown', (event) => {
    if (event.target === shade) done();
  });
}

/** "About": the editor's name and version, community/support links, credits and licence. */
function aboutPage(): HTMLElement {
  const page = document.createElement('div');
  page.className = 'about';

  const hero = document.createElement('div');
  hero.className = 'about-hero set-card';
  const logo = document.createElement('img');
  logo.className = 'about-logo';
  logo.src = 'lumatic-wordmark.svg';
  logo.alt = 'Lumatic';
  const versionText = tr('Version {0}', __APP_VERSION__);
  const version = Object.assign(document.createElement('div'), { className: 'about-version', textContent: versionText });
  const author = document.createElement('div');
  author.className = 'about-line';
  author.append(Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: 'Lumatic is made by: ' }), Object.assign(document.createElement('b'), { textContent: 'Yougurton' }));
  const links = document.createElement('div');
  links.className = 'about-links';
  const pill = (text: string, url: string, cls: string) =>
    Object.assign(document.createElement('a'), { className: `about-pill ${cls}`, textContent: text, href: url, target: '_blank', rel: 'noreferrer' });
  links.append(
    pill('Discord', DISCORD_URL, 'about-pill-discord'),
    pill('Support on Boosty', BOOSTY_URL, 'about-pill-boosty'),
    pill('GitHub', GITHUB_URL, 'about-pill-github'),
  );
  hero.append(logo, version, author, links);

  const link = (text: string, url: string) => Object.assign(document.createElement('a'), { textContent: text, href: url, target: '_blank', rel: 'noreferrer' });
  const item = (...parts: (string | HTMLElement)[]) => {
    const line = document.createElement('li');
    line.append(...parts);
    return line;
  };
  const makeCard = (heading: string, content: HTMLElement) => {
    const wrap = document.createElement('section');
    wrap.className = 'set-card';
    wrap.append(Object.assign(document.createElement('div'), { className: 'set-card-title', textContent: heading }));
    const inner = document.createElement('div');
    inner.className = 'set-card-body about-card-body';
    inner.append(content);
    wrap.append(inner);
    return wrap;
  };

  const thanks = document.createElement('ul');
  thanks.className = 'about-list';
  thanks.append(
    item('To ', Object.assign(document.createElement('b'), { textContent: 'Umbranox' }), ' for ', link('ChroViewer', 'https://github.com/Umbranoxio/chroviewer'), ' (GPL-2.0) — for the 3D map viewer Lumatic\'s preview is built on, and the environment data recreated by ChroMapper and ported by ChroViewer.'),
    item('To ', Object.assign(document.createElement('b'), { textContent: 'KivalEvan' }), ' for ', link('BeatSaber-MapCheck', MAPCHECK_URL), ' (MIT) — for the Beat Saber map checking rules and pattern-analysis algorithms that Lumatic\'s checker builds upon.'),
  );

  const environments = document.createElement('ul');
  environments.className = 'about-list';
  environments.append(
    item(Object.assign(document.createElement('b'), { textContent: 'MadChase' }), ' — ', link('ChaseEnvs', 'https://github.com/MadChase/ChaseEnvs'), ' (MIT)'),
    item(Object.assign(document.createElement('b'), { textContent: 'Phøenix' }), ' — ', link('BSCEL', 'https://github.com/Phoenix-BS/BSCEL'), ' (MIT)'),
    item(Object.assign(document.createElement('b'), { textContent: 'Lonely' }), ' — ', link("Lonely's Chroma Environments", 'https://github.com/LonelyCen/Chroma-Environments'), '; ', 'BTS Witch Edit — Fatalution'),
  );

  const licence = document.createElement('p');
  licence.className = 'about-note';
  licence.append(
    tr('Lumatic is free software under the GNU GPL version 2 (as ChroViewer, which it\'s built on): it can be run, studied, changed and shared on the same terms. Source code:'),
    ' ',
    link('github.com/Yougurton/Lumatic', GITHUB_URL),
    tr('. The licence text is LICENSE.txt next to the program; third-party components and their licences are in THIRD_PARTY_NOTICES.md.'),
  );

  page.append(hero, makeCard('Thanks', thanks), makeCard('Ready-made environments', environments), makeCard('Licence', licence));
  return page;
}

/** "Boosty supporters": shared tiers from src/shared/supporters.ts. */
function supportersPage(): HTMLElement {
  const ru = settings().language === 'ru';
  const page = document.createElement('div');
  page.className = 'about';
  const intro = document.createElement('section');
  intro.className = 'set-card';
  const introBody = document.createElement('div');
  introBody.className = 'set-card-body about-card-body';
  const p = Object.assign(document.createElement('p'), {
    className: 'about-note',
    textContent: ru
      ? 'Спасибо всем, кто поддерживает развитие Lumatic на Boosty (включая уровень Tipper). Участники уровней Supporter и Sponsor указываются здесь и на сайте.'
      : 'Thank you to everyone supporting Lumatic on Boosty (including the Tipper tier). Supporter and Sponsor tiers are listed here and on the website.',
  });
  const ctaRow = document.createElement('div');
  ctaRow.className = 'about-links';
  ctaRow.append(
    Object.assign(document.createElement('a'), {
      className: 'about-pill about-pill-boosty',
      textContent: tr('Support on Boosty'),
      href: BOOSTY_URL,
      target: '_blank',
      rel: 'noreferrer',
    }),
  );
  introBody.append(p, ctaRow);
  intro.append(introBody);
  page.append(intro);

  for (const tier of SUPPORTER_TIERS) {
    const card = document.createElement('section');
    card.className = `set-card${tier.highlighted ? ' sup-tier-sponsor' : ''}`;
    const head = document.createElement('div');
    head.className = 'set-card-title sup-tier-head';
    head.append(
      Object.assign(document.createElement('span'), { textContent: ru ? tier.nameRu : tier.name }),
      Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: tier.price }),
    );
    const body = document.createElement('div');
    body.className = 'set-card-body about-card-body';
    if (tier.names.length > 0) {
      const list = document.createElement('div');
      list.className = 'sup-names';
      for (const name of tier.names) {
        list.append(Object.assign(document.createElement('span'), { className: `sup-name${tier.highlighted ? ' is-sponsor' : ''}`, textContent: name }));
      }
      body.append(list);
    } else {
      body.append(
        Object.assign(document.createElement('div'), {
          className: 'sup-empty nm-dim',
          textContent: ru ? 'Пока никого нет — вы можете стать первым на Boosty.' : 'No one here yet — you can be the first on Boosty.',
        }),
      );
    }
    card.append(head, body);
    page.append(card);
  }
  return page;
}
