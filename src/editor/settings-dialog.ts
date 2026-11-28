import type { Editor } from './editor';
import { checkUpdates } from './updates';
import { tr } from './i18n';
import { gameEnvironmentsSection } from './game-environments';
import { hotkeysDialog } from './hotkeys-dialog';
import { DEFAULT_SETTINGS, setSettings, settings, type Settings } from './settings';
import { oggQualitySlider } from './grids';
import { CHECK_RULES, CHECK_SOURCES, rulesOf, type CheckRule, type CheckSource } from './checks';

/**
 * "Settings": the language, pasting, the 3D view, the timeline, the sound, saving — and the hotkeys'
 * own window. A change applies at once (and is kept); the language and the floor's reflections after
 * the editor starts again — `restart` is asked to, when it can be done now.
 */

type Section = 'general' | 'view' | 'timeline' | 'sound' | 'checks' | 'saving' | 'game' | 'about';

const SECTIONS: [Section, string][] = [
  ['general', 'Language and pasting'],
  ['view', 'View and 3D'],
  ['timeline', 'Timeline'],
  ['sound', 'Sound'],
  ['checks', 'Map check'],
  ['saving', 'Saving'],
  ['game', 'Game environments'],
  ['about', 'About'],
];

const GRIDS: [string, number][] = [
  ['1', 1],
  ['1/2', 0.5],
  ['1/4', 0.25],
  ['1/8', 0.125],
  ['1/16', 0.0625],
];

let lastSection: Section = 'general';

export function settingsDialog(restart: () => void, editorRef: Editor) {
  const shade = document.createElement('div');
  shade.className = 'ce-shade';
  const box = document.createElement('div');
  box.className = 'ce-dialog settings-dialog';
  const title = Object.assign(document.createElement('div'), { className: 'ce-dialog-title', textContent: 'Settings' });
  const tabs = document.createElement('div');
  tabs.className = 'set-tabs';
  const body = document.createElement('div');
  body.className = 'set-body';
  const main = document.createElement('div');
  main.className = 'set-main';
  body.append(tabs, main);
  const note = Object.assign(document.createElement('div'), { className: 'nm-dim set-restart' });
  const buttons = document.createElement('div');
  buttons.className = 'ce-dialog-buttons';
  const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: 'All to defaults' });
  const gap = Object.assign(document.createElement('span'), { className: 'adjust-gap' });
  const close = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: 'Done' });
  buttons.append(reset, gap, close);
  box.append(title, body, note, buttons);
  shade.append(box);
  document.body.append(shade);

  // what was in place when the window opened: the language and the reflections need a restart
  const started = { language: settings().language, mirror: settings().mirror };
  const needsRestart = () => settings().language !== started.language || settings().mirror !== started.mirror;
  const showRestart = () => {
    note.replaceChildren();
    if (!needsRestart()) return;
    note.append('The language and reflections change after the editor restarts. ');
    const now = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Restart now' });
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

  // ----- the pieces a section is made of
  const row = (label: string, control: HTMLElement, hint?: string) => {
    const line = document.createElement('div');
    line.className = 'set-row';
    const name = Object.assign(document.createElement('div'), { className: 'set-name', textContent: label });
    line.append(name, control);
    if (hint !== undefined) line.append(Object.assign(document.createElement('div'), { className: 'nm-dim set-hint', textContent: hint }));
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
  const check = (label: string, get: () => boolean, set: (on: boolean) => void) => {
    const wrap = document.createElement('label');
    wrap.className = 'adjust-check';
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: get() });
    input.addEventListener('change', () => set(input.checked));
    wrap.append(input, ` ${label}`);
    return wrap;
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

  const sections: Record<Section, () => HTMLElement[]> = {
    general: () => [
      row('Language', choice<Settings['language']>([['Russian', 'ru'], ['English', 'en']], () => settings().language, (value) => change({ language: value }))),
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
      row('Hotkeys', Object.assign(document.createElement('button'), { type: 'button', textContent: '⌨ Set…', onclick: () => void hotkeysDialog() })),
      row(
        'Updates',
        (() => {
          const box = document.createElement('div');
          box.className = 'steps-buttons';
          const ask = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Check now' });
          ask.addEventListener('click', () => void checkUpdates(editorRef, true));
          box.append(check(' Check at startup', () => settings().checkUpdates, (on) => change({ checkUpdates: on })), ask);
          return box;
        })(),
        tr('Version {0}. A new version downloads and installs itself, with a list of changes.', __APP_VERSION__),
      ),
    ],
    view: () => [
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
      check('Player platform', () => settings().platform, (on) => change({ platform: on })),
      check('Screen distortion (heat haze etc., as in the game)', () => settings().distortion, (on) => change({ distortion: on })),
      check('Frame counter (FPS) in the 3D view\'s corner', () => settings().fps, (on) => change({ fps: on })),
      check('The map\'s notes, bombs and walls', () => settings().notes, (on) => change({ notes: on })),
      check('Red sight line on the notes track (half jump duration)', () => settings().visionLine, (on) => change({ visionLine: on })),
      row(
        'Ring ticks a second',
        choice<number>(
          [
            ['30.6 — as in the game', 30.6, 'Measured in the game: a wave with prop 0.05 passes a ring every 0.653 s'],
            ['50 — Unity\'s step', 50, 'Unity\'s usual physics step (0.02 s)'],
          ],
          () => settings().ringTicks,
          (value) => change({ ringTicks: value }),
        ),
        'How often the game moves the rings: each tick a ring event\'s wave passes prop rings and a ring closes in on its angle. Both the rings in the preview and the ring events the editor makes (poses, spring, steps) are worked out for it.',
      ),
      row('Window scale', slider(0.7, 1.5, 0.05, () => settings().uiScale, (value) => change({ uiScale: value }), percent), 'The whole interface bigger or smaller (in the desktop app).'),
    ],
    timeline: () => [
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
        'Shift+wheel — rows, Ctrl+wheel — zoom, Alt+wheel — grid: whatever is chosen.',
      ),
      row('Wheel speed', slider(0.25, 3, 0.25, () => settings().wheelSpeed, (value) => change({ wheelSpeed: value }), (value) => `${String(value)}×`)),
      check('The timeline follows the cursor while playing', () => settings().follow, (on) => change({ follow: on })),
      row('Grid when a map opens', choice<number>(GRIDS, () => settings().grid, (value) => change({ grid: value }))),
    ],
    sound: () => [
      row('Song volume', slider(0, 1, 0.05, () => settings().volume, (value) => change({ volume: value }), percent)),
      row(
        'Audio latency, ms',
        number(-500, 500, 5, () => settings().latency, (value) => change({ latency: value })),
        'If the lights in the view window run ahead of the music (Bluetooth headphones, sound card), increase it: the cursor and lights will wait for the sound.',
      ),
      check('Metronome while playing', () => settings().metronome, (on) => change({ metronome: on })),
      check('Click on the picked row\'s events', () => settings().eventClicks, (on) => change({ eventClicks: on })),
      check('A hit sound on every note (Notes tab)', () => settings().noteHits, (on) => change({ noteHits: on })),
      row('Note hit volume', slider(0, 1, 0.05, () => settings().noteHitVolume, (value) => change({ noteHitVolume: value }), percent)),
      row('Click volume', slider(0, 1, 0.05, () => settings().clickVolume, (value) => change({ clickVolume: value }), percent)),
    ],
    checks: () => {
      const groups: [CheckRule['group'], string][] = [
        ['notes', 'Notes'],
        ['bombs', 'Bombs'],
        ['walls', 'Walls'],
        ['arcs', 'Arcs and chains'],
        ['timing', 'Start, end, speed'],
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
        change({ disabledChecks: on ? [] : CHECK_RULES.map((rule) => rule.id) });
        for (const box of boxes) box.checked = on;
      };
      const out: HTMLElement[] = [
        Object.assign(document.createElement('div'), {
          className: 'nm-dim',
          textContent: 'What to check in the notes on the "Notes" tab: errors and warnings show in the panel on the right and as marks over the timeline\'s lanes. The rules come from BSMG\'s guide and the ranking criteria of BeatLeader (BL) and ScoreSaber (SS).',
        }),
      ];
      // presets: whose criteria — their rules ticked, their thresholds used
      const presets: [CheckSource, string, string][] = [
        ['BSMG', 'BSMG', 'BSMG\'s guide (bsmg.wiki)'],
        ['BL', 'BeatLeader', 'BeatLeader\'s ranking criteria'],
        ['SS', 'ScoreSaber', 'ScoreSaber\'s ranking criteria'],
      ];
      const presetRow = document.createElement('span');
      presetRow.className = 'steps-buttons';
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
              change({ checkSources: sources, disabledChecks: CHECK_RULES.filter((rule) => !wanted.has(rule.id)).map((rule) => rule.id) });
              for (const box of boxes) box.checked = wanted.has(box.dataset.rule ?? '');
              drawPresets();
            });
            return button;
          }),
        );
      drawPresets();
      out.push(row('Criteria', presetRow, 'Tick one or more sites: their rules are turned on, and where thresholds differ (hot start, bombs, wall length) the strictest of the picked is used. Single rules can be unticked below.'));
      const buttons = document.createElement('div');
      buttons.className = 'steps-buttons';
      const on = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Turn all on' });
      const off = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Turn all off' });
      on.addEventListener('click', () => {
        all(true);
        drawPresets();
      });
      off.addEventListener('click', () => {
        all(false);
        drawPresets();
      });
      buttons.append(on, off);
      out.push(buttons);
      for (const [group, title] of groups) {
        out.push(Object.assign(document.createElement('div'), { className: 'set-checks-group', textContent: title }));
        for (const rule of CHECK_RULES.filter((item) => item.group === group)) {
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
          out.push(line);
        }
      }
      return out;
    },
    about: () => [aboutPage()],
    game: () => gameEnvironmentsSection(editorRef),
    saving: () => [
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
    ],
  };

  let section = lastSection;
  const draw = () => {
    lastSection = section;
    tabs.replaceChildren(
      ...SECTIONS.map(([id, label]) => {
        const tab = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
        tab.classList.toggle('active', id === section);
        tab.addEventListener('click', () => {
          section = id;
          draw();
        });
        return tab;
      }),
    );
    main.replaceChildren(...sections[section]());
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
  shade.addEventListener('mousedown', (event) => {
    if (event.target === shade) done();
  });
}

/** "About": the editor's name and version, who makes it, and whose work it stands on. */
function aboutPage(): HTMLElement {
  const page = document.createElement('div');
  page.className = 'about';
  const logo = document.createElement('img');
  logo.className = 'about-logo';
  logo.src = 'lumatic-wordmark.svg';
  logo.alt = 'Lumatic';
  const version = Object.assign(document.createElement('div'), { className: 'about-version', textContent: tr('Version {0} beta', __APP_VERSION__) });
  const author = document.createElement('div');
  author.className = 'about-line';
  author.append(Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: 'Lumatic is made by: ' }), Object.assign(document.createElement('b'), { textContent: 'Yougurton' }));
  const heading = (text: string) => Object.assign(document.createElement('div'), { className: 'about-heading', textContent: text });
  const link = (text: string, url: string) => Object.assign(document.createElement('a'), { textContent: text, href: url, target: '_blank', rel: 'noreferrer' });
  const item = (...parts: (string | HTMLElement)[]) => {
    const line = document.createElement('li');
    line.append(...parts);
    return line;
  };
  const thanks = document.createElement('ul');
  thanks.className = 'about-list';
  thanks.append(
    item('To the developers of ', link('ChroViewer', 'https://github.com/Umbranoxio/chroviewer'), ' for the map viewer Lumatic\'s 3D view is built on, and the game\'s environment data.'),
  );
  const environments = document.createElement('ul');
  environments.className = 'about-list';
  environments.append(
    item(Object.assign(document.createElement('b'), { textContent: 'MadChase' }), ' — ', link('ChaseEnvs', 'https://github.com/MadChase/ChaseEnvs'), ' (MIT)'),
    item(Object.assign(document.createElement('b'), { textContent: 'Phøenix' }), ' — ', link('BSCEL', 'https://github.com/Phoenix-BS/BSCEL'), ' (MIT)'),
    item(Object.assign(document.createElement('b'), { textContent: 'Lonely' }), ' — ', link("Lonely's Chroma Environments", 'https://github.com/LonelyCen/Chroma-Environments'), '; ', 'BTS Witch Edit — Fatalution'),
  );
  // the licence: GPL-2.0, as ChroViewer's it's built on; the source code where it's kept
  const licence = document.createElement('p');
  licence.className = 'about-note';
  licence.append(
    tr('Lumatic is free software under the GNU GPL version 2 (as ChroViewer, which it\'s built on): it can be run, studied, changed and shared on the same terms. Source code:'),
    ' ',
    link('github.com/Yougurton/Lumatic', 'https://github.com/Yougurton/Lumatic'),
    tr('. The licence text is LICENSE.txt next to the program; third-party components and their licences are in THIRD_PARTY_NOTICES.md.'),
  );
  page.append(logo, version, author, heading('Thanks'), thanks, heading('Ready-made environments'), environments, heading('Licence'), licence);
  return page;
}
