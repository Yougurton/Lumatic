// SPDX-License-Identifier: GPL-2.0-only
/**
 * The keys: what each does, its keys by default (where ChroMapper has the same thing, its keys —
 * from its Master.inputactions), and the user's own (kept in this computer's storage). A key is its
 * place on the keyboard (`event.code`): Ctrl+Z is Ctrl+Z with a Russian layout too.
 */

export interface HotkeyAction {
  id: string;
  group: string;
  label: string;
  keys: string[];
  /** Also ChroMapper's keys. */
  chromapper?: boolean;
  /** Only on this side of the editor (none: on both). */
  tab?: 'lights' | 'notes';
}

export const ACTIONS: HotkeyAction[] = [
  { id: 'play', group: 'Playback', label: 'Play / pause', keys: ['Space'], chromapper: true },
  { id: 'start', group: 'Playback', label: 'To the song start', keys: ['Semicolon', 'Home'], chromapper: true },
  { id: 'back', group: 'Playback', label: 'Back one grid step', keys: ['Comma', 'ArrowLeft'], chromapper: true },
  { id: 'forward', group: 'Playback', label: 'Forward one grid step', keys: ['Period', 'ArrowRight'], chromapper: true },
  { id: 'goto', group: 'Playback', label: 'Go to beat…', keys: ['KeyG'], chromapper: true },
  { id: 'faster', group: 'Playback', label: 'Faster', keys: ['Equal'], chromapper: true },
  { id: 'slower', group: 'Playback', label: 'Slower', keys: ['Minus'], chromapper: true },
  { id: 'loop', group: 'Playback', label: 'Loop the selected stretch', keys: ['KeyL'] },
  { id: 'finer', group: 'Grid and view', label: 'Finer grid', keys: ['Ctrl+ArrowUp'] },
  { id: 'coarser', group: 'Grid and view', label: 'Coarser grid', keys: ['Ctrl+ArrowDown'] },
  { id: 'zoomIn', group: 'Grid and view', label: 'Zoom the timeline in', keys: ['Alt+Equal'], chromapper: true },
  { id: 'zoomOut', group: 'Grid and view', label: 'Zoom the timeline out', keys: ['Alt+Minus'], chromapper: true },
  { id: 'fit', group: 'Grid and view', label: 'Whole song', keys: ['KeyF'] },
  { id: 'rowsUp', group: 'Grid and view', label: 'Rows up', keys: ['ArrowUp'] },
  { id: 'rowsDown', group: 'Grid and view', label: 'Rows down', keys: ['ArrowDown'] },
  { id: 'bookmark', group: 'Bookmarks', label: 'Bookmark at the cursor', keys: ['KeyB'], chromapper: true },
  { id: 'prevBookmark', group: 'Bookmarks', label: 'To the previous bookmark', keys: ['BracketLeft', 'Ctrl+ArrowLeft'], chromapper: true },
  { id: 'nextBookmark', group: 'Bookmarks', label: 'To the next bookmark', keys: ['BracketRight', 'Ctrl+ArrowRight'], chromapper: true },
  { id: 'on', group: 'Brush', label: 'Start: on', keys: ['KeyW'], chromapper: true, tab: 'lights' },
  { id: 'flash', group: 'Brush', label: 'Start: flash', keys: ['KeyA'], chromapper: true, tab: 'lights' },
  { id: 'fade', group: 'Brush', label: 'Start: fade', keys: ['KeyD'], chromapper: true, tab: 'lights' },
  { id: 'fadeIn', group: 'Brush', label: 'Start: fade in (in ChroMapper — transition)', keys: ['KeyC'], chromapper: true, tab: 'lights' },
  { id: 'left', group: 'Brush', label: 'Color: left (red)', keys: ['Digit1'], chromapper: true, tab: 'lights' },
  { id: 'right', group: 'Brush', label: 'Color: right (blue)', keys: ['Digit2'], chromapper: true, tab: 'lights' },
  { id: 'white', group: 'Brush', label: 'Color: white', keys: ['Digit3'], tab: 'lights' },
  { id: 'undo', group: 'Edit', label: 'Undo', keys: ['Ctrl+KeyZ'], chromapper: true },
  { id: 'redo', group: 'Edit', label: 'Redo', keys: ['Ctrl+KeyY', 'Ctrl+Shift+KeyZ'], chromapper: true },
  { id: 'copy', group: 'Edit', label: 'Copy', keys: ['Ctrl+KeyC'], chromapper: true },
  { id: 'cut', group: 'Edit', label: 'Cut', keys: ['Ctrl+KeyX'], chromapper: true },
  { id: 'paste', group: 'Edit', label: 'Paste at the cursor', keys: ['Ctrl+KeyV'], chromapper: true },
  { id: 'duplicate', group: 'Edit', label: 'Duplicate', keys: ['Ctrl+KeyD'] },
  { id: 'delete', group: 'Edit', label: 'Delete selected', keys: ['Delete', 'Backspace'], chromapper: true },
  { id: 'deselect', group: 'Edit', label: 'Deselect', keys: ['Ctrl+KeyA'], chromapper: true },
  { id: 'selectAll', group: 'Edit', label: 'Select all', keys: [] },
  { id: 'mirror', group: 'Edit', label: 'Mirror across rows', keys: ['KeyM'], chromapper: true },
  { id: 'mirrorTime', group: 'Edit', label: 'Mirror in time', keys: ['Alt+KeyM'], chromapper: true, tab: 'lights' },
  { id: 'adjust', group: 'Edit', label: 'Adjust selected lights…', keys: ['KeyH'], tab: 'lights' },
  { id: 'group', group: 'Edit', label: 'Group from the picked lights', keys: ['Ctrl+KeyG'], tab: 'lights' },
  { id: 'preset', group: 'Edit', label: 'Save the selection as a preset', keys: ['Ctrl+Shift+KeyP'], tab: 'lights' },
  { id: 'noteRed', group: 'Notes', label: 'Red note', keys: ['Digit1'], chromapper: true, tab: 'notes' },
  { id: 'noteBlue', group: 'Notes', label: 'Blue note', keys: ['Digit2'], chromapper: true, tab: 'notes' },
  { id: 'noteBomb', group: 'Notes', label: 'Bomb', keys: ['Digit3'], chromapper: true, tab: 'notes' },
  { id: 'noteWall', group: 'Notes', label: 'Wall', keys: ['Digit4'], chromapper: true, tab: 'notes' },
  { id: 'dirUp', group: 'Notes', label: 'Arrow up (with A/D — diagonal)', keys: ['KeyW', 'Numpad8'], chromapper: true, tab: 'notes' },
  { id: 'dirDown', group: 'Notes', label: 'Arrow down (with A/D — diagonal)', keys: ['KeyS', 'Numpad2'], chromapper: true, tab: 'notes' },
  { id: 'dirLeft', group: 'Notes', label: 'Arrow left', keys: ['KeyA', 'Numpad4'], chromapper: true, tab: 'notes' },
  { id: 'dirRight', group: 'Notes', label: 'Arrow right', keys: ['KeyD', 'Numpad6'], chromapper: true, tab: 'notes' },
  { id: 'dirUpLeft', group: 'Notes', label: 'Arrow up-left', keys: ['Numpad7'], tab: 'notes' },
  { id: 'dirUpRight', group: 'Notes', label: 'Arrow up-right', keys: ['Numpad9'], tab: 'notes' },
  { id: 'dirDownLeft', group: 'Notes', label: 'Arrow down-left', keys: ['Numpad1'], tab: 'notes' },
  { id: 'dirDownRight', group: 'Notes', label: 'Arrow down-right', keys: ['Numpad3'], tab: 'notes' },
  { id: 'dirDot', group: 'Notes', label: 'Dot (any direction)', keys: ['KeyF', 'Numpad5'], chromapper: true, tab: 'notes' },
  { id: 'noteArc', group: 'Notes', label: 'Arc between the two selected notes', keys: ['KeyV'], tab: 'notes' },
  { id: 'noteChain', group: 'Notes', label: 'Chain from the first selected note to the second', keys: ['KeyC'], tab: 'notes' },
  { id: 'precision', group: 'Notes', label: 'Free grid: a cell in quarters, notes and walls anywhere', keys: ['KeyQ'], tab: 'notes' },
  { id: 'swapColor', group: 'Notes', label: 'Swap the selected notes\' colour', keys: ['KeyX'], tab: 'notes' },
  { id: 'notesTab', group: 'Map', label: 'Notes / Lights tab', keys: ['Tab'] },
  { id: 'save', group: 'Map', label: 'Save', keys: ['Ctrl+KeyS'], chromapper: true },
  { id: 'open', group: 'Map', label: 'Open map', keys: ['Ctrl+KeyO'] },
  { id: 'new', group: 'Map', label: 'New map', keys: ['Ctrl+KeyN'] },
];

const STORAGE = 'chroeditor.hotkeys';
let own: Record<string, string[]> = {};
try {
  own = JSON.parse(localStorage.getItem(STORAGE) ?? '{}') as Record<string, string[]>;
} catch {
  own = {};
}

/** Each action's keys now (the user's where set). */
export function bindings(): Record<string, string[]> {
  return Object.fromEntries(ACTIONS.map((action) => [action.id, own[action.id] ?? action.keys]));
}

/** The user's keys (only the ones that differ from the defaults are kept). */
export function setBindings(next: Record<string, string[]>) {
  own = Object.fromEntries(Object.entries(next).filter(([id, keys]) => JSON.stringify(keys) !== JSON.stringify(ACTIONS.find((action) => action.id === id)?.keys)));
  try {
    localStorage.setItem(STORAGE, JSON.stringify(own));
  } catch {
    // (kept for this time only)
  }
}

const MODIFIERS = new Set(['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

/** A key press as a key string ('Ctrl+Shift+KeyZ'); null for a modifier alone. */
export function comboOf(event: KeyboardEvent): string | null {
  if (MODIFIERS.has(event.code) || event.code === '') return null;
  // (the number pad without NumLock: its arrows, Home, Delete… are those keys)
  const code = event.code.startsWith('Numpad') && /^(Arrow\w+|Home|End|PageUp|PageDown|Insert|Delete)$/u.test(event.key) ? event.key : event.code;
  return [event.ctrlKey || event.metaKey ? 'Ctrl' : '', event.shiftKey ? 'Shift' : '', event.altKey ? 'Alt' : '', code].filter(Boolean).join('+');
}

/** The action a key string does on a side of the editor (null: none). */
export function actionFor(combo: string, tab?: 'lights' | 'notes'): string | null {
  const own = bindings();
  // (this side's own actions first: F on the notes side is a dot, not "the whole song")
  const ordered = [...ACTIONS.filter((action) => tab !== undefined && action.tab === tab), ...ACTIONS.filter((action) => action.tab === undefined)];
  for (const action of ordered) {
    if (own[action.id]?.includes(combo) === true) return action.id;
  }
  // (the number pad's keys do what the same keys above the letters do, unless given their own)
  const main = combo.replace(/Numpad(\d)$/u, 'Digit$1').replace(/NumpadSubtract$/u, 'Minus').replace(/NumpadAdd$/u, 'Equal');
  return main !== combo ? actionFor(main, tab) : null;
}

const NAMES: Record<string, string> = {
  Space: 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Semicolon: ';',
  Comma: ',',
  Period: '.',
  Equal: '=',
  Minus: '−',
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Quote: "'",
  Slash: '/',
  Backslash: '\\',
  Delete: 'Delete',
  Backspace: 'Backspace',
  Enter: 'Enter',
  Tab: 'Tab',
};

/** A key string as people read it ('Ctrl+Shift+Z'). */
export function keyLabel(combo: string) {
  return combo
    .split('+')
    .map((part) => NAMES[part] ?? part.replace(/^Key/u, '').replace(/^Digit/u, '').replace(/^Numpad/u, 'Num '))
    .join('+');
}
