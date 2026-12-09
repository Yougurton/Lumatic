// SPDX-License-Identifier: GPL-2.0-only
import { MAPCHECK_DEFAULT_DISABLED_CHECKS, type CheckProfile } from '../notes/check-presets';
/**
 * The editor's settings (kept in this computer's storage, like the hotkeys): the language, what Ctrl+V
 * does, the 3D view, the timeline, the sound, saving. Read with `settings()`; changed with
 * `setSettings`, and whoever cares hears of it through `onSettings`.
 */

export type Language = 'ru' | 'en';

export interface Settings {
  language: Language;
  /** Ctrl+V: into the rows the events came from ('own'), or into the row under the mouse — the
   *  picked row when the mouse isn't over the timeline ('row'). */
  paste: 'own' | 'row';
  /** …at the song cursor or where the mouse is on the timeline. */
  pasteAt: 'cursor' | 'mouse';

  /** The floor's reflections (read when the 3D view is made: after a restart). */
  mirror: 'none' | 'low' | 'medium' | 'high';
  /** The folder of the user's Beat Saber, for the environments made from it ('' : not given). */
  gameFolder: string;
  /** The game or map-library folder picked in Open map ('': use gameFolder). */
  mapFolder: string;
  platform: boolean;
  /** The game's heat haze and other screen distortion. */
  distortion: boolean;
  /** Full translucent wall bodies and edge glow in floor reflections (off: outlines only). */
  wallReflections: boolean;
  /** 3D view frame rate limit in FPS (0: unlimited / monitor refresh rate). */
  fpsLimit: number;
  /** Notes, bombs and walls in the 3D view too (on the lights side: the notes side always has them). */
  notes: boolean;
  /** The notes side's track: metres a beat along it (longer: the notes farther apart). */
  trackScale: number;
  /** The 3D track: how far behind the wall the passed notes still show (beats). */
  trackBehind: number;
  /** Ask for a newer version at the start. */
  checkUpdates: boolean;
  /** A version the user chose not to be asked about. */
  skippedVersion: string;
  /** The BeatSaver zip: Lumatic's projects of the difficulties in it too. */
  packLumatic: boolean;
  /** The notes side's track: the red line where the player's sight ends (the half jump). */
  visionLine: boolean;
  /** The show's lights in the 3D view (off: every lamp a dim white, nothing moving). */
  previewLights: boolean;
  /** Frames a second shown in the 3D view's corner. */
  fps: boolean;
  /** How many times a second the game's ring motion ticks (measured: ~30.6; Unity's usual step: 50):
   *  the 3D view's rings and the ring events the editor makes are worked out for it. */
  ringTicks: number;
  /** The whole window's scale (the desktop app). */
  uiScale: number;

  /** The wheel over the timeline: scrolls through the song, or moves the song cursor a grid step (as
   *  in ChroMapper). */
  wheel: 'time' | 'cursor';
  /** Which modifier + wheel changes the grid step ('ctrl': Ctrl=grid & Alt=zoom as in ChroMapper/Premiere; 'alt': Alt=grid & Ctrl=zoom). */
  wheelGrid: 'ctrl' | 'alt';
  wheelSpeed: number;
  /** The timeline follows the song cursor while playing. */
  follow: boolean;
  /** The grid a map opens with (beats). */
  grid: number;

  /** The song's loudness (0–1). */
  volume: number;
  /** The sound comes this much later than the picture (ms): the cursor and the lights wait for it. */
  latency: number;
  metronome: boolean;
  /** A click at the start of every event on the picked row while playing. */
  eventClicks: boolean;
  /** Legacy boolean kept synced with `noteHitsMode !== 'off'`. */
  noteHits: boolean;
  /** Where note hit sounds play while previewing: off, Notes tab only, or all modes (Notes, Lights, Scene). */
  noteHitsMode: 'off' | 'notes' | 'all';
  /** Note hit sound style: 'snap' (0.2.0 percussive snap) or 'classic' (0.1.0 sine blip). */
  noteHitSound: 'snap' | 'classic';
  /** …how loud (0–1). */
  noteHitVolume: number;
  /** The map checker's rules switched off (their ids). */
  disabledChecks: string[];
  /** MapCheck Default's matching algorithms, or Lumatic's original rule behavior. */
  checkProfile: CheckProfile;
  /** The one-time switch of the measured-beat-grid check back on for installs that got it disabled with the old defaults. */
  beatSyncRestored?: boolean;
  /** Sending to a Quest: adb's path, the headset last picked, its Wi-Fi address, SongCore's folder,
   *  and how the game is made to see the new version. */
  /** adb picked by hand (empty: found — SideQuest's first). */
  adbPicked: string;
  questSerial: string;
  questAddress: string;
  questTarget: 'wip' | 'custom';
  questMode: 'restart' | 'fresh';
  /** Whose criteria the checker follows (one or more: their rules, the strictest of their thresholds). */
  checkSources: ('BSMG' | 'BL' | 'SS')[];
  clickVolume: number;

  /** Saved by itself every so many minutes while there are changes (0: never). */
  autosave: number;
  /** Copies of the difficulty before it's overwritten, in the map's "Lumatic backups" folder: how many
   *  to keep (0: none). */
  backups: number;
  /** The song's Ogg Vorbis quality when a map's song is made (Vorbis's -1…10; 6 ≈ 192 kbit/s). */
  oggQuality: number;
  /** The format of a new map's difficulty. */
  newFormat: '2' | '3';
}

const browserLanguage = (): Language => (/^(ru|uk|be|kk)\b/iu.test(navigator.language) ? 'ru' : 'en');

export const DEFAULT_SETTINGS: Settings = {
  language: browserLanguage(),
  paste: 'own',
  pasteAt: 'cursor',
  mirror: 'medium',
  gameFolder: '',
  mapFolder: '',
  platform: true,
  distortion: true,
  wallReflections: true,
  fpsLimit: 0,
  notes: false,
  previewLights: true,
  fps: true,
  visionLine: true,
  trackScale: 1.6,
  trackBehind: 1.5,
  checkUpdates: true,
  skippedVersion: '',
  packLumatic: false,
  ringTicks: 30.6,
  uiScale: 1,
  wheel: 'time',
  wheelGrid: 'ctrl',
  wheelSpeed: 1,
  follow: true,
  grid: 0.25,
  volume: 1,
  latency: 0,
  metronome: false,
  eventClicks: false,
  noteHits: true,
  noteHitsMode: 'all',
  noteHitSound: 'snap',
  noteHitVolume: 0.6,
  disabledChecks: [...MAPCHECK_DEFAULT_DISABLED_CHECKS],
  checkProfile: 'mapcheck',
  checkSources: ['BSMG', 'BL', 'SS'],
  adbPicked: '',
  questSerial: '',
  questAddress: '',
  questTarget: 'wip',
  questMode: 'restart',
  clickVolume: 0.6,
  autosave: 0,
  backups: 5,
  newFormat: '3',
  oggQuality: 6,
};

const STORAGE = 'lumatic.settings';
let current: Settings = { ...DEFAULT_SETTINGS };
try {
  const stored = JSON.parse(localStorage.getItem(STORAGE) ?? '{}') as Partial<Settings>;
  current = { ...DEFAULT_SETTINGS, ...stored };
  if (stored.checkProfile === undefined) {
    // Apply the new default to older installs without re-enabling rules they had already disabled.
    current.checkProfile = 'mapcheck';
    current.disabledChecks = [...new Set([...MAPCHECK_DEFAULT_DISABLED_CHECKS, ...(stored.disabledChecks ?? [])])];
  }
  if (stored.beatSyncRestored !== true) {
    // The measured-beat-grid check is Lumatic's own extra, not a MapCheck module: the first
    // defaults wrongly put it on the disabled list. Turn it back on once; afterwards the
    // user's own choice wins.
    current.disabledChecks = current.disabledChecks.filter((rule) => rule !== 'beatSync');
    current.beatSyncRestored = true;
  }
  if (stored.noteHitsMode === undefined && stored.noteHits === false) current.noteHitsMode = 'off';
  current.noteHits = current.noteHitsMode !== 'off';
  if (current.noteHitSound !== 'snap' && current.noteHitSound !== 'classic') current.noteHitSound = DEFAULT_SETTINGS.noteHitSound;
} catch {
  current = { ...DEFAULT_SETTINGS };
}

const listeners: ((now: Settings, before: Settings) => void)[] = [];

export const settings = (): Readonly<Settings> => current;

export function setSettings(patch: Partial<Settings>) {
  const before = current;
  current = { ...current, ...patch };
  try {
    localStorage.setItem(STORAGE, JSON.stringify(current));
  } catch {
    // (kept for this time only)
  }
  for (const listener of listeners) listener(current, before);
}

export function onSettings(listener: (now: Settings, before: Settings) => void) {
  listeners.push(listener);
}

/** True when the wheel event's modifier requests changing the grid step. */
export function isGridWheel(event: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && event.altKey) return false;
  return current.wheelGrid === 'ctrl' ? ctrl : event.altKey;
}

/** True when the wheel event's modifier requests zooming the timeline / strip. */
export function isZoomWheel(event: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && event.altKey) return false;
  return current.wheelGrid === 'ctrl' ? event.altKey : ctrl;
}

/** Human-readable modifier labels for grid step and timeline zoom. */
export function wheelModifierLabels(): { grid: 'Ctrl' | 'Alt'; zoom: 'Ctrl' | 'Alt' } {
  return current.wheelGrid === 'ctrl' ? { grid: 'Ctrl', zoom: 'Alt' } : { grid: 'Alt', zoom: 'Ctrl' };
}
