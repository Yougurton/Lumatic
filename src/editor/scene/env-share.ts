// SPDX-License-Identifier: GPL-2.0-only
import type { Editor, SceneSnapshot } from '../editor';
import { tr } from '../i18n';
import { difficultyFile } from '../map/map-io';
import { saveFileAs } from '../platform';

/**
 * The scene taken out of the map and brought in: as a shared Chroma environment (a .dat file for
 * UserData/Chroma/Environments), into and out of Lumatic's own gallery of scenes — and the settings
 * the map recommends to the player (Heck's Settings Setter, in Info.dat).
 */

const dialog = (title: string, className = '') => {
  const shade = document.createElement('div');
  shade.className = 'ce-shade';
  const box = document.createElement('div');
  box.className = `ce-dialog share-dialog ${className}`;
  box.append(Object.assign(document.createElement('div'), { className: 'ce-dialog-title', textContent: tr(title) }));
  shade.append(box);
  document.body.append(shade);
  const close = () => shade.remove();
  shade.addEventListener('mousedown', (event) => {
    if (event.target === shade) close();
  });
  return { box, close };
};

const field = (box: HTMLElement, label: string, control: HTMLElement, hint = '') => {
  const line = document.createElement('label');
  line.className = 'share-field';
  if (hint !== '') line.title = tr(hint);
  line.append(Object.assign(document.createElement('span'), { textContent: tr(label) }), control);
  box.append(line);
  return control;
};

const buttons = (box: HTMLElement, ...items: [string, () => void, boolean?][]) => {
  const row = document.createElement('div');
  row.className = 'ce-dialog-buttons';
  for (const [text, run, primary] of items) {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: tr(text) });
    if (primary === true) button.classList.add('primary');
    button.addEventListener('click', run);
    row.append(button);
  }
  box.append(row);
};

/** The scene saved as a shared Chroma environment: a form, then a .dat file. */
export async function exportEnvironmentDialog(editor: Editor) {
  const project = editor.project;
  const map = editor.map;
  const row = editor.row;
  if (project === null || map === null || row === null) return;
  const fragment = await editor.environmentFragment();
  const environmentName = row.environmentId ?? 'DefaultEnvironment';
  const { box, close } = dialog('Save as a Chroma environment');
  const text = (value: string) => Object.assign(document.createElement('input'), { type: 'text', value });
  const name = field(box, 'Title', text(map.parsed.mapMeta.title || 'My environment')) as HTMLInputElement;
  const author = field(box, 'Author', text(map.parsed.mapMeta.mapper)) as HTMLInputElement;
  const version = field(box, 'Environment version', text('1.0.0')) as HTMLInputElement;
  const description = field(box, 'Description', text('')) as HTMLInputElement;
  box.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Base environment: {0}', environmentName) }));
  const chroma = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true });
  field(box, 'Chroma colours and light IDs', chroma, 'useChromaEvents: enables custom colours and light IDs (needed if the scene has its own lights)');
  const filter = document.createElement('select');
  for (const [value, label] of [['', 'not set'], ['AllEffects', 'all effects'], ['StrobeFilter', 'no strobes'], ['NoEffects', 'no effects']]) filter.append(Object.assign(document.createElement('option'), { value, textContent: tr(label!) }));
  field(box, 'Effects filter', filter, 'forceEffectsFilter: which light effects the environment enables for the player');
  const lights = Object.assign(document.createElement('input'), { type: 'checkbox', checked: false });
  field(box, 'Embed this difficulty\'s light events', lights, 'basicBeatmapEvents: this difficulty\'s lights will play in any map with this environment (v3 difficulties only)');
  const skipped = fragment.customEvents.length;
  if (skipped > 0) box.append(Object.assign(document.createElement('div'), { className: 'ins-note env-warning', textContent: tr('Animation, attachments, motions and the player won\'t go into the environment file — the format doesn\'t support them ({0} events).', skipped) }));
  box.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Put the file into the game\'s UserData/Chroma/Environments folder and pick it in Chroma\'s settings as the environment for any map.') }));
  buttons(
    box,
    ['Cancel', close],
    [
      'Save…',
      () =>
        void (async () => {
          const features: Record<string, unknown> = {};
          if (chroma.checked) features.useChromaEvents = true;
          if (filter.value !== '') features.forceEffectsFilter = filter.value;
          if (lights.checked) {
            const difficulty = JSON.parse(await map.folder.readText(difficultyFile(row))) as { basicBeatmapEvents?: unknown };
            if (Array.isArray(difficulty.basicBeatmapEvents)) features.basicBeatmapEvents = difficulty.basicBeatmapEvents;
            else editor.setStatus(tr('Light events are embedded only from v3 difficulties — the file was saved without them'));
          }
          const out = {
            version: '1.0.0',
            name: name.value.trim() || 'Environment',
            author: author.value.trim(),
            environmentVersion: version.value.trim() || '1.0.0',
            environmentName,
            description: description.value.trim(),
            features,
            environment: fragment.environment,
            ...(Object.keys(fragment.materials).length > 0 ? { materials: fragment.materials } : {}),
          };
          const file = `${(name.value.trim() || 'Environment').replace(/[\\/:*?\u0022<>|]+/g, '_')}.dat`;
          const saved = await saveFileAs(file, new TextEncoder().encode(JSON.stringify(out, null, 2)), tr('Chroma environment'), ['dat']);
          if (saved !== null) {
            close();
            editor.setStatus(tr('Environment saved: {0}', saved));
          }
        })(),
      true,
    ],
  );
}

/** A shared Chroma environment (a .dat file) brought into the scene. */
export function importEnvironmentFile(editor: Editor) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.dat,.json' });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file === undefined) return;
    void file.text().then((text) => {
      try {
        editor.importEnvironmentFile(JSON.parse(text) as Record<string, unknown>);
      } catch {
        editor.setStatus(tr('Could not read the environment file'));
      }
    });
  });
  input.click();
}

// ----- the gallery ---------------------------------------------------------------------------------------

interface GalleryEntry {
  id: string;
  name: string;
  date: string;
  snapshot: SceneSnapshot;
}

const GALLERY_KEY = 'lumatic.sceneGallery';

function readGallery(): GalleryEntry[] {
  try {
    const list = JSON.parse(localStorage.getItem(GALLERY_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? (list as GalleryEntry[]) : [];
  } catch {
    return [];
  }
}

function writeGallery(list: GalleryEntry[]): boolean {
  try {
    localStorage.setItem(GALLERY_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** Lumatic's own gallery of scenes: the scene saved into it, a saved one put into the map. */
export function galleryDialog(editor: Editor) {
  const { box, close } = dialog('Scene gallery', 'gallery-dialog');
  const list = document.createElement('div');
  list.className = 'gallery-list';
  const render = () => {
    const entries = readGallery();
    list.replaceChildren();
    if (entries.length === 0) list.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('The gallery is empty. Save a scene here to apply it to other maps.') }));
    for (const entry of entries) {
      const line = document.createElement('div');
      line.className = 'gallery-item';
      const snapshot = entry.snapshot;
      const about = tr('{0} · own objects: {1} · changes: {2} · animations: {3}', snapshot.environment, (snapshot.objects ?? []).length, (snapshot.scene ?? []).length, (snapshot.anims ?? []).length);
      const text = document.createElement('div');
      text.append(Object.assign(document.createElement('b'), { textContent: entry.name }), Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: `${about} · ${entry.date}` }));
      const act = (label: string, title: string, run: () => void) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', textContent: tr(label), title: tr(title) });
        button.addEventListener('click', run);
        return button;
      };
      line.append(
        text,
        act('Add', 'Add to this map\'s scene', () => {
          editor.applySceneSnapshot(snapshot, false);
          close();
        }),
        act('Replace', 'Replace this map\'s scene with this one', () => {
          if (!window.confirm(tr('Replace this map\'s scene with “{0}”? (Ctrl+Z undoes it)', entry.name))) return;
          editor.applySceneSnapshot(snapshot, true);
          close();
        }),
        act('🗑', 'Delete from the gallery', () => {
          if (!window.confirm(tr('Delete “{0}” from the gallery?', entry.name))) return;
          writeGallery(readGallery().filter((item) => item.id !== entry.id));
          render();
        }),
      );
      list.append(line);
    }
  };
  box.append(list);
  const save = document.createElement('div');
  save.className = 'gallery-save';
  const name = Object.assign(document.createElement('input'), { type: 'text', placeholder: tr('Scene name'), value: editor.map?.parsed.mapMeta.title ?? '' });
  const add = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Save the current scene') });
  add.addEventListener('click', () => {
    const title = name.value.trim() || tr('Scene');
    const entry: GalleryEntry = { id: `g${Date.now().toString(36)}`, name: title, date: new Date().toLocaleDateString(), snapshot: editor.sceneSnapshot() };
    if (!writeGallery([entry, ...readGallery()])) {
      editor.setStatus(tr('Could not save to the gallery (no space)'));
      return;
    }
    editor.setStatus(tr('Scene “{0}” saved to the gallery', title));
    render();
  });
  save.append(name, add);
  box.append(save);
  box.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('The whole scene applies to maps with the same environment. For another environment only own objects, materials and fog are taken.') }));
  buttons(box, ['Close', close, true]);
  render();
}

// ----- recommended settings ---------------------------------------------------------------------------------

type SettingKind = 'bool' | [string, string][];
/** The settings worth recommending (Heck's Settings Setter): category, name, what it is, its values. */
const SETTINGS: { group: string; category: string; name: string; label: string; kind: SettingKind }[] = [
  { group: 'Player', category: '_playerOptions', name: '_leftHanded', label: 'Left-handed mode', kind: 'bool' },
  { group: 'Player', category: '_playerOptions', name: '_noTextsAndHuds', label: 'No texts and HUD', kind: 'bool' },
  { group: 'Player', category: '_playerOptions', name: '_hideNoteSpawnEffect', label: 'Hide note spawn effect', kind: 'bool' },
  { group: 'Player', category: '_playerOptions', name: '_reduceDebris', label: 'Reduce debris', kind: 'bool' },
  { group: 'Player', category: '_playerOptions', name: '_environmentEffectsFilterDefaultPreset', label: 'Effects filter (up to Expert)', kind: [['AllEffects', 'all effects'], ['StrobeFilter', 'no strobes'], ['NoEffects', 'no effects']] },
  { group: 'Player', category: '_playerOptions', name: '_environmentEffectsFilterExpertPlusPreset', label: 'Effects filter (Expert+)', kind: [['AllEffects', 'all effects'], ['StrobeFilter', 'no strobes'], ['NoEffects', 'no effects']] },
  { group: 'Environment and colours', category: '_environments', name: '_overrideEnvironments', label: 'Override the environment', kind: 'bool' },
  { group: 'Environment and colours', category: '_colors', name: '_overrideDefaultColors', label: 'Override the colours', kind: 'bool' },
  { group: 'Graphics', category: '_graphics', name: '_mirrorGraphicsSettings', label: 'Mirrors', kind: [['0', 'off'], ['1', 'low'], ['2', 'medium'], ['3', 'high']] },
  { group: 'Graphics', category: '_graphics', name: '_mainEffectGraphicsSettings', label: 'Glow (bloom)', kind: [['0', 'off'], ['1', 'on']] },
  { group: 'Graphics', category: '_graphics', name: '_smokeGraphicsSettings', label: 'Smoke', kind: [['0', 'off'], ['1', 'on']] },
  { group: 'Graphics', category: '_graphics', name: '_screenDisplacementEffectsEnabled', label: 'Screen distortion', kind: 'bool' },
  { group: 'Graphics', category: '_graphics', name: '_maxShockwaveParticles', label: 'Shockwaves', kind: [['0', 'none'], ['1', 'one'], ['2', 'many']] },
  { group: 'Chroma', category: '_chroma', name: '_disableChromaEvents', label: 'Disable Chroma events', kind: 'bool' },
  { group: 'Chroma', category: '_chroma', name: '_disableEnvironmentEnhancements', label: 'Disable environment enhancements', kind: 'bool' },
  { group: 'Chroma', category: '_chroma', name: '_disableNoteColoring', label: 'Disable Chroma note colouring', kind: 'bool' },
  { group: 'Chroma', category: '_chroma', name: '_forceZenModeWalls', label: 'Zen mode walls', kind: 'bool' },
];

/** The difficulty entries of Info.dat v2 (the settings are kept in theirs). */
function infoEntries(info: Record<string, unknown>): { characteristic: string; entry: Record<string, unknown> }[] {
  const sets = Array.isArray(info._difficultyBeatmapSets) ? (info._difficultyBeatmapSets as Record<string, unknown>[]) : [];
  return sets.flatMap((set) => (Array.isArray(set._difficultyBeatmaps) ? (set._difficultyBeatmaps as Record<string, unknown>[]) : []).map((entry) => ({ characteristic: String(set._beatmapCharacteristicName ?? 'Standard'), entry })));
}

/** The settings the map recommends to the player: a choice a setting ("not set" — left to them). */
export async function settingsDialog(editor: Editor) {
  const map = editor.map;
  const row = editor.row;
  const infoName = map?.folder.files.find((name) => name.toLowerCase() === 'info.dat');
  if (map === null || row === null || infoName === undefined) return;
  const info = JSON.parse(await map.folder.readText(infoName)) as Record<string, unknown>;
  const { box, close } = dialog('Recommended settings', 'settings-setter');
  if (typeof info.version === 'string' && info.version.startsWith('4')) {
    box.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('Recommended settings are written into Info.dat version 2. This map has Info.dat version 4 — Heck describes the settings only for v2.') }));
    buttons(box, ['Close', close, true]);
    return;
  }
  const file = difficultyFile(row);
  const mine = infoEntries(info).find((item) => item.entry._beatmapFilename === file)?.entry;
  const current = ((mine?._customData as Record<string, unknown> | undefined)?._settings ?? {}) as Record<string, Record<string, unknown>>;
  box.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('The player will be offered these settings before the map. List only what the map really looks wrong without — for example, turning off left-handed mode if the environment has text.') }));
  const controls = new Map<string, HTMLSelectElement>();
  const grid = document.createElement('div');
  grid.className = 'settings-grid';
  let group = '';
  for (const setting of SETTINGS) {
    if (setting.group !== group) {
      group = setting.group;
      grid.append(Object.assign(document.createElement('div'), { className: 'env-section', textContent: tr(group) }));
    }
    const select = document.createElement('select');
    select.append(Object.assign(document.createElement('option'), { value: '', textContent: tr('not set') }));
    const options: [string, string][] = setting.kind === 'bool' ? [['true', 'on'], ['false', 'turn off']] : setting.kind;
    for (const [value, label] of options) select.append(Object.assign(document.createElement('option'), { value, textContent: tr(label) }));
    const now = current[setting.category]?.[setting.name];
    select.value = now === undefined ? '' : String(now);
    controls.set(`${setting.category}.${setting.name}`, select);
    field(grid, setting.label, select);
  }
  // the useful ones, at once
  const quick = document.createElement('div');
  quick.className = 'ins-buttons';
  const preset = (label: string, values: Record<string, string>) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: tr(label) });
    button.addEventListener('click', () => {
      for (const [key, value] of Object.entries(values)) {
        const select = controls.get(key);
        if (select !== undefined) select.value = value;
      }
    });
    quick.append(button);
  };
  preset('Turn off left-handed', { '_playerOptions._leftHanded': 'false' });
  preset('Turn on mirrors', { '_graphics._mirrorGraphicsSettings': '3' });
  preset('Don\'t override environment and colours', { '_environments._overrideEnvironments': 'false', '_colors._overrideDefaultColors': 'false' });
  preset('Turn on Chroma', { '_chroma._disableChromaEvents': 'false', '_chroma._disableEnvironmentEnhancements': 'false' });
  box.append(quick, grid);
  const every = Object.assign(document.createElement('input'), { type: 'checkbox', checked: false });
  field(box, 'For all difficulties of the map', every);
  buttons(
    box,
    ['Cancel', close],
    [
      'Save',
      () =>
        void (async () => {
          const settings: Record<string, Record<string, unknown>> = {};
          for (const setting of SETTINGS) {
            const value = controls.get(`${setting.category}.${setting.name}`)!.value;
            if (value === '') continue;
            (settings[setting.category] ??= {})[setting.name] = value === 'true' ? true : value === 'false' ? false : /^\d+$/.test(value) ? Number(value) : value;
          }
          const fresh = JSON.parse(await map.folder.readText(infoName)) as Record<string, unknown>;
          for (const { entry } of infoEntries(fresh)) {
            if (!every.checked && entry._beatmapFilename !== file) continue;
            const custom = (entry._customData ?? {}) as Record<string, unknown>;
            if (Object.keys(settings).length > 0) custom._settings = settings;
            else delete custom._settings;
            if (Object.keys(custom).length > 0) entry._customData = custom;
            else delete entry._customData;
          }
          await map.folder.writeText(infoName, JSON.stringify(fresh, null, 2));
          close();
          editor.setStatus(Object.keys(settings).length > 0 ? tr('Recommended settings written into Info.dat') : tr('Recommended settings removed'));
        })(),
      true,
    ],
  );
}
