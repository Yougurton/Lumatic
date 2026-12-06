// SPDX-License-Identifier: GPL-2.0-only
import { translate } from '../i18n';
import { numberDrum } from '../ui/grids';
import type { Editor } from '../editor';
import { mirrorObjects } from './notes-timeline';
import { jumpOf, jumpWarnings } from './jump';
import { CHECK_RULES, type MapIssue } from './checks';
import { onSettings, setSettings, settings } from '../ui/settings';
import { showMenu } from '../ui/menu';
import { WALL_NAMES, type WallKind, WALL_SHAPES, wallKindOf, type MapArc, type MapChain, type MapNote, type MapWall } from './notes';

/**
 * The notes side's panel beside the timeline: what the difficulty has (notes, bombs, walls, arcs,
 * chains, notes a second), how fast the notes come (NJS, half jump, jump distance), and the selected
 * objects — one of them edited by hand, many mirrored, recoloured or deleted at once.
 */

const ROWS = ['Bottom', 'Middle', 'Top'];
const DIRS: [number, string][] = [
  [0, '↑'],
  [1, '↓'],
  [2, '←'],
  [3, '→'],
  [4, '↖'],
  [5, '↗'],
  [6, '↙'],
  [7, '↘'],
  [8, '• dot'],
];

export { jumpOf } from './jump';

export class NoteInspector {
  private shownKey = '';

  constructor(
    private readonly editor: Editor,
    private readonly root: HTMLElement,
  ) {
    editor.onChange(() => this.render());
    onSettings((now, before) => {
      if (
        now.disabledChecks === before.disabledChecks &&
        now.checkSources === before.checkSources &&
        now.checkProfile === before.checkProfile
      ) return;
      this.shownKey = '';
      this.render();
    });
    this.render();
  }

  /** The panel's tab: the selected objects, the checker's finds, the difficulty's numbers. */
  private view: 'picked' | 'issues' | 'stats' = 'picked';
  private shownSelection = '';
  private shownIssues: MapIssue[] | null = null;
  /** A click on a find selects what's at fault — and stays on the finds. */
  private keepView = false;
  private ignoredOpen = false;
  /** The finds grouped by rule: the user's open/closed choice per rule (`details` is rebuilt each render). */
  private groupOpen = new Map<string, boolean>();

  render() {
    const editor = this.editor;
    if (editor.tab !== 'notes') return;
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && this.root.contains(active)) return;
    const issues = editor.project === null ? [] : editor.mapIssues();
    const selection = [...editor.noteSelection].join(',');
    const key = `${String(editor.noteVersion)}|${selection}|${editor.row?.key ?? ''}|${this.view}|${(editor.project?.ignoredIssues ?? []).length}`;
    if (key === this.shownKey && issues === this.shownIssues) return;
    if (selection !== this.shownSelection) {
      if (selection !== '' && !this.keepView) this.view = 'picked';
      this.keepView = false;
      this.shownSelection = selection;
    }
    this.shownKey = `${String(editor.noteVersion)}|${selection}|${editor.row?.key ?? ''}|${this.view}|${(editor.project?.ignoredIssues ?? []).length}`;
    this.shownIssues = issues;
    const root = this.root;
    root.replaceChildren();
    if (editor.project === null) {
      root.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: 'Open a map' }));
      return;
    }
    const live = issues.filter((issue) => !editor.isIgnored(issue));
    const errors = live.filter((issue) => issue.level === 'error').length;
    const warnings = live.filter((issue) => issue.level === 'warn').length + this.jumpIssues().length;
    const tabs = document.createElement('div');
    tabs.className = 'ni-tabs';
    const tab = (id: typeof this.view, label: string, badge?: HTMLElement) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      button.classList.toggle('active', this.view === id);
      if (badge !== undefined) button.append(badge);
      button.addEventListener('click', () => {
        this.view = id;
        this.render();
      });
      tabs.append(button);
    };
    const count = document.createElement('span');
    count.className = 'ni-badge';
    if (editor.noteSelection.size > 0) count.append(Object.assign(document.createElement('b'), { className: 'n', textContent: String(editor.noteSelection.size) }));
    tab('picked', 'Selected', count);
    const badge = document.createElement('span');
    badge.className = 'ni-badge';
    if (errors > 0) badge.append(Object.assign(document.createElement('b'), { className: 'bad', textContent: String(errors) }));
    if (warnings > 0) badge.append(Object.assign(document.createElement('b'), { className: 'warn', textContent: String(warnings) }));
    if (errors + warnings === 0) badge.append(Object.assign(document.createElement('b'), { className: 'ok', textContent: '✓' }));
    tab('issues', 'Issues', badge);
    tab('stats', 'Stats');
    root.append(tabs);
    if (this.view === 'issues') root.append(this.checks());
    else if (this.view === 'stats') root.append(this.stats());
    else root.append(this.picked());
  }

  /** What BSMG's tables say about the difficulty's NJS, jump and notes a second. */
  private jumpIssues() {
    const editor = this.editor;
    const info = editor.row?.infoDifficulty;
    if (settings().checkProfile === 'mapcheck') return [];
    if (info === undefined || settings().disabledChecks.includes('jump')) return [];
    const njs = info.noteJumpSpeed > 0 ? info.noteJumpSpeed : 16;
    const jump = jumpOf(editor.songBpm, njs, info.noteStartBeatOffset);
    return jumpWarnings(info.difficulty, njs, jump.distance, jump.reaction, this.nps());
  }

  private nps() {
    const editor = this.editor;
    const beats = editor.objects.notes.map((note) => note.b);
    const span = beats.length > 1 ? editor.beatToSeconds(Math.max(...beats)) - editor.beatToSeconds(Math.min(...beats)) : 0;
    return span > 0 ? beats.length / span : 0;
  }

  /** The difficulty's numbers. */
  private stats() {
    const editor = this.editor;
    const objects = editor.objects;
    const red = objects.notes.filter((note) => note.c === 0).length;
    const blue = objects.notes.length - red;
    const stats = document.createElement('div');
    stats.className = 'ni-stats';
    const stat = (label: string, value: string, title = '') => {
      const item = document.createElement('div');
      item.title = title;
      item.append(Object.assign(document.createElement('span'), { textContent: label }), Object.assign(document.createElement('b'), { textContent: value }));
      stats.append(item);
    };
    stat('Notes', `${String(objects.notes.length)} (${String(red)} red / ${String(blue)} blue)`);
    stat('Bombs', String(objects.bombs.length));
    stat('Walls', String(objects.walls.length));
    stat('Arcs / chains', `${String(objects.arcs.length)} / ${String(objects.chains.length)}`);
    stat('Notes per second', this.nps().toFixed(2), 'From the first note to the last');
    const info = editor.row?.infoDifficulty;
    if (info !== undefined) {
      const njs = info.noteJumpSpeed > 0 ? info.noteJumpSpeed : 16;
      const jump = jumpOf(editor.songBpm, njs, info.noteStartBeatOffset);
      stat('Note jump speed (NJS)', `${String(njs)}, offset ${String(info.noteStartBeatOffset)}`, 'Changed in the map\'s properties');
      stat('Approach', `${jump.half.toFixed(2)} beats · ${jump.distance.toFixed(1)} m`, 'Half jump duration (beats) and jump distance (metres)');
      stat('Reaction time', `${String(Math.round(jump.reaction))} ms`, 'How long a note is seen before the hit');
      for (const warning of this.jumpIssues()) stats.append(Object.assign(document.createElement('div'), { className: `jump-${warning.level}`, textContent: `⚠ ${warning.text}` }));
    }
    return stats;
  }

  /** The selected objects: what can be done with them, and one of them edited by hand. */
  private picked() {
    const editor = this.editor;
    const picked = editor.selectedObjects();
    const section = document.createElement('div');
    section.className = 'ins-section';
    if (picked.length === 0) {
      section.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: 'Nothing selected. Click a note on the timeline or the grid to select it; Shift adds; drag over an empty place for a box.' }));
      return section;
    }
    section.append(Object.assign(document.createElement('h3'), { textContent: picked.length === 1 ? 'Selected object' : `Selected: ${String(picked.length)}` }));
    const buttons = document.createElement('div');
    buttons.className = 'ni-buttons';
    const button = (label: string, title: string, run: () => void) => {
      const item = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title });
      item.addEventListener('click', run);
      buttons.append(item);
    };
    button('⇋ Mirror', 'Mirror left to right: columns, arrows, colours (M)', () => mirrorObjects(editor));
    button('◐ Colour', 'Swap the notes\' colour (middle click on a note)', () =>
      editor.updateObjects(editor.noteSelection, (kind, item) => {
        if ('c' in item) item.c = 1 - item.c;
        void kind;
      }),
    );
    button('🗑 Delete', 'Delete the selection (Delete)', () => editor.deleteNoteSelection());
    if (picked.length === 2 && picked.every(({ kind }) => kind === 'notes')) {
      button('〜 Arc', 'Arc from the first note to the second: guides a smooth swing between them (V)', () => editor.makeArc());
      button('⛓ Chain', 'Chain: the first note is its head, its links reach to the second\'s place (C)', () => editor.makeChain());
    } else if (picked.length === 1 && picked[0]!.kind === 'notes') {
      button('⛓ Chain', 'A chain from this note: the tail two cells along its arrow; drag the head and tail with the mouse afterwards (C)', () => editor.makeChain());
    }
    section.append(buttons);
    if (picked.length === 1) {
      const { kind, item } = picked[0]!;
      const form = document.createElement('div');
      form.className = 'ni-form';
      const field = (label: string, input: HTMLElement) => {
        const line = document.createElement('label');
        line.append(Object.assign(document.createElement('span'), { textContent: label }), input);
        form.append(line);
      };
      // (a drum: turned notch by notch — one undo step while it turns)
      const number = (value: number, step: number, set: (value: number) => void, options: { min?: number; max?: number; beats?: boolean; key?: string } = {}) =>
        numberDrum(`note:${item.id}:${options.key ?? String(step)}`, value, (next) => editor.updateObjects([item.id], () => set(next), `drum:${item.id}:${options.key ?? ''}`), { step, min: options.min ?? 0, ...(options.max === undefined ? {} : { max: options.max }), ...(options.beats === true ? { beats: true } : {}) });
      const beats = editor.snap || 0.25;
      const select = (options: [number, string][], value: number, set: (value: number) => void) => {
        const input = document.createElement('select');
        for (const [optionValue, text] of options) input.append(Object.assign(document.createElement('option'), { value: String(optionValue), textContent: text }));
        input.value = String(value);
        input.addEventListener('change', () => editor.updateObjects([item.id], () => set(Number(input.value))));
        return input;
      };
      field('Beat', number(item.b, beats, (value) => (item.b = Math.max(0, value)), { beats: true, key: 'b', max: Math.max(item.b + 64, editor.endBeat) }));
      if (kind === 'arcs') {
        const arc = item as MapArc;
        field('End (beat)', number(arc.tb, beats, (value) => (arc.tb = Math.max(arc.b, value)), { beats: true, key: 'tb', max: Math.max(arc.tb + 64, editor.endBeat) }));
        field('Head strength', number(arc.mu, 0.1, (value) => (arc.mu = value), { min: -3, max: 3, key: 'mu' }));
        field('Tail strength', number(arc.tmu, 0.1, (value) => (arc.tmu = value), { min: -3, max: 3, key: 'tmu' }));
        field('Middle', select([[0, 'Straight'], [1, 'Clockwise'], [2, 'Counterclockwise']], arc.m, (value) => (arc.m = value)));
        field('Tail direction', select(DIRS, arc.tc, (value) => (arc.tc = value)));
      } else if (kind === 'chains') {
        const chain = item as MapChain;
        field('End (beat)', number(chain.tb, beats, (value) => (chain.tb = Math.max(chain.b, value)), { beats: true, key: 'tb', max: Math.max(chain.tb + 64, editor.endBeat) }));
        field('Links', number(chain.sc, 1, (value) => (chain.sc = Math.max(2, Math.min(32, Math.round(value)))), { min: 2, max: 32, key: 'sc' }));
        field('Squish', number(chain.s, 0.05, (value) => (chain.s = Math.max(0.05, Math.min(1, value))), { min: 0.05, max: 1, key: 's' }));
        field('Direction', select(DIRS.slice(0, 8), chain.d, (value) => (chain.d = value)));
      } else if (kind === 'walls') {
        const wall = item as MapWall;
        field('Length (beats)', number(wall.d, beats, (value) => (wall.d = Math.max(0, value)), { beats: true, key: 'd', max: Math.max(wall.d + 64, 64) }));
        field('Column', select([0, 1, 2, 3].map((x) => [x, String(x + 1)]), wall.x, (value) => (wall.x = Math.min(value, 4 - wall.w))));
        field('Width', select([1, 2, 3, 4].map((w) => [w, String(w)]), wall.w, (value) => (wall.w = Math.min(value, 4 - wall.x))));
        const kinds: WallKind[] = wallKindOf(wall) === 'deep' ? ['full', 'deep', 'crouch'] : ['full', 'crouch'];
        field('View', select(kinds.map((kind, index) => [index, WALL_NAMES[kind]]), kinds.indexOf(wallKindOf(wall)), (value) => Object.assign(wall, WALL_SHAPES[kinds[value]!])));
      } else {
        field('Column', select([0, 1, 2, 3].map((x) => [x, String(x + 1)]), item.x, (value) => (item.x = value)));
        field('Row', select([0, 1, 2].map((y) => [y, ROWS[y]!]), (item as MapNote).y, (value) => ((item as MapNote).y = value)));
        if (kind === 'notes') {
          const note = item as MapNote;
          field('Color', select([[0, 'Red (left)'], [1, 'Blue (right)']], note.c, (value) => (note.c = value)));
          field('Direction', select(DIRS, note.d, (value) => (note.d = value)));
          field('Arrow angle, °', number(note.a, 15, (value) => (note.a = value), { min: -360, max: 360, key: 'a' }));
        }
      }
      section.append(form);
    }
    const walls = picked.filter(({ kind }) => kind === 'walls').map(({ item }) => item as MapWall);
    const strobe = editor.selectedStrobe();
    if (strobe !== null) section.append(this.strobeEditor(strobe));
    else if (walls.length > 0) {
      if (walls.length === 1) {
        const run = editor.strobeAround(walls[0]!.id);
        if (run.length > 1) {
          const whole = Object.assign(document.createElement('button'), { type: 'button', className: 'ni-strobe-pick', textContent: `⚡ Select the whole strobe (${String(run.length)})`, title: 'This wall is part of a strobe: select all of it to change it' });
          whole.addEventListener('click', () => editor.selectNotes(run.map((wall) => wall.id)));
          section.append(whole);
        }
      }
      section.append(this.strobeForm(walls));
    }
    return section;
  }

  /** The selected walls made into strobes: up to which beat, how often, how long each flash. */
  private strobeForm(walls: MapWall[]) {
    const editor = this.editor;
    const box = document.createElement('div');
    box.className = 'ni-strobe';
    box.append(Object.assign(document.createElement('h3'), { textContent: walls.length === 1 ? 'Strobe from the wall' : `Strobe from ${String(walls.length)} walls` }));
    const form = document.createElement('div');
    form.className = 'ni-form';
    const line = (label: string, input: HTMLElement) => {
      const item = document.createElement('label');
      item.append(Object.assign(document.createElement('span'), { textContent: label }), input);
      form.append(item);
    };
    const start = Math.min(...walls.map((wall) => wall.b));
    const until = Object.assign(document.createElement('input'), { type: 'number', step: 'any', value: String(Math.round((start + 4) * 1000) / 1000) });
    const step = strobeStepSelect(editor.wallStrobe.step);
    const fill = Object.assign(document.createElement('input'), { type: 'number', min: '5', max: '100', step: '5', value: String(Math.round(editor.wallStrobe.fill * 100)) });
    line('Up to beat', until);
    line('Step', step);
    line('Wall length, % of the step', fill);
    const go = Object.assign(document.createElement('button'), { type: 'button', textContent: '⚡ Make a strobe', title: 'Each selected wall repeats with this step up to the given beat' });
    go.addEventListener('click', () => {
      const end = Number(until.value.replace(',', '.'));
      const every = Number(step.value);
      const part = Number(fill.value) / 100;
      if (!Number.isFinite(end) || !(every > 0) || !(part > 0)) return;
      editor.wallStrobe = { ...editor.wallStrobe, step: every, fill: part };
      editor.strobeSelectedWalls(end, every, part);
    });
    box.append(form, go);
    return box;
  }

  /** A strobe already made: where it starts and ends, its step, each wall's length, kind and place. */
  private strobeEditor(strobe: NonNullable<ReturnType<Editor['selectedStrobe']>>) {
    const editor = this.editor;
    const box = document.createElement('div');
    box.className = 'ni-strobe';
    box.append(Object.assign(document.createElement('h3'), { textContent: `Strobe: ${String(strobe.walls.length)} walls` }));
    const form = document.createElement('div');
    form.className = 'ni-form';
    const line = (label: string, input: HTMLElement) => {
      const item = document.createElement('label');
      item.append(Object.assign(document.createElement('span'), { textContent: label }), input);
      form.append(item);
    };
    const round = (value: number) => String(Math.round(value * 1000) / 1000);
    const from = Object.assign(document.createElement('input'), { type: 'number', step: 'any', value: round(strobe.from) });
    const to = Object.assign(document.createElement('input'), { type: 'number', step: 'any', value: round(strobe.to) });
    const step = strobeStepSelect(strobe.step);
    const fill = Object.assign(document.createElement('input'), { type: 'number', min: '5', max: '100', step: '5', value: String(Math.round(strobe.fill * 100)) });
    const kind = document.createElement('select');
    for (const [value, text] of [
      ['full', WALL_NAMES.full],
      ['crouch', WALL_NAMES.crouch],
    ] as const)
      kind.append(Object.assign(document.createElement('option'), { value, textContent: text }));
    kind.value = wallKindOf({ ...strobe.shape }) === 'crouch' ? 'crouch' : 'full';
    const column = document.createElement('select');
    for (let x = 0; x < 4; x++) column.append(Object.assign(document.createElement('option'), { value: String(x), textContent: String(x + 1) }));
    column.value = String(strobe.shape.x);
    const width = document.createElement('select');
    for (let w = 1; w <= 4; w++) width.append(Object.assign(document.createElement('option'), { value: String(w), textContent: String(w) }));
    width.value = String(strobe.shape.w);
    line('Start (beat)', from);
    line('End (beat)', to);
    line('Step', step);
    line('Wall length, % of the step', fill);
    line('View', kind);
    line('Column', column);
    line('Width', width);
    const apply = () => {
      const start = Number(from.value.replace(',', '.'));
      const end = Number(to.value.replace(',', '.'));
      const every = Number(step.value);
      const part = Number(fill.value) / 100;
      if (!Number.isFinite(start) || !Number.isFinite(end) || !(every > 0) || !(part > 0)) return;
      const w = Number(width.value);
      const x = Math.min(Number(column.value), 4 - w);
      const shape = WALL_SHAPES[kind.value as 'full' | 'crouch'];
      editor.restrobe({ from: Math.max(0, start), to: end, step: every, fill: Math.min(1, part), shape: { x, w, y: shape.y, h: shape.h } });
    };
    for (const input of [from, to, step, fill, kind, column, width]) input.addEventListener('change', apply);
    box.append(form, Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: 'Change any field — the strobe is rebuilt. Ctrl+Z undoes it.' }));
    return box;
  }

  /** The map checker's finds: how many, and each one (a click goes there and selects what's at fault). */
  private checks() {
    const editor = this.editor;
    const all = editor.mapIssues();
    const issues = all.filter((issue) => !editor.isIgnored(issue));
    const ignored = all.filter((issue) => editor.isIgnored(issue));
    const box = document.createElement('div');
    box.className = 'ins-section ni-checks';
    const jump = this.jumpIssues();
    const errors = issues.filter((issue) => issue.level === 'error').length;
    const warnings = issues.filter((issue) => issue.level === 'warn').length + jump.length;
    const head = document.createElement('h3');
    head.textContent = 'Map check';
    const summary = document.createElement('span');
    summary.className = 'ni-check-sum';
    summary.textContent = errors + warnings === 0 ? '✓ all fine' : `${String(errors)} errors · ${String(warnings)} warnings`;
    summary.classList.toggle('bad', errors > 0);
    summary.classList.toggle('ok', errors + warnings === 0);
    head.append(' ', summary);
    box.append(head);
    for (const warning of jump) box.append(Object.assign(document.createElement('div'), { className: `jump-${warning.level}`, textContent: `⚠ ${warning.text}` }));
    if (issues.length === 0) box.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: 'Rules from BSMG, BeatLeader and ScoreSaber. Switch single ones off in Settings, "Map check". Right-click a line to ignore it.' }));
    const names = new Map(CHECK_RULES.map((rule) => [rule.id, rule]));
    const item = (issue: MapIssue) => {
      const line = document.createElement('button');
      line.type = 'button';
      line.className = `ni-check ni-check-${issue.level}`;
      const rule = names.get(issue.rule);
      // (each part in the language picked: the rule's text has colons of its own)
      line.title = `${rule === undefined ? '' : `${rule.name} (${rule.source}): ${translate(rule.about)}\n`}${translate(editor.isIgnored(issue) ? 'Right click: stop ignoring' : 'Right click: ignore')}`;
      const where = Object.assign(document.createElement('b'), { textContent: (Math.round(issue.beat * 100) / 100).toString() });
      line.append(Object.assign(document.createElement('span'), { className: 'ni-check-icon', textContent: issue.level === 'error' ? '⛔' : issue.level === 'warn' ? '⚠' : 'ℹ' }), where, Object.assign(document.createElement('span'), { textContent: issue.text }));
      line.addEventListener('click', () => {
        editor.seek(Math.max(0, issue.beat));
        const ids = issue.ids.filter((id) => editor.objectById(id) !== null);
        if (ids.length > 0 && ids.join(',') !== [...editor.noteSelection].join(',')) {
          this.keepView = true;
          editor.selectNotes(ids);
        }
      });
      line.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const off = editor.isIgnored(issue);
        showMenu(event.clientX, event.clientY, [
          { label: off ? 'Stop ignoring' : 'Ignore', action: () => editor.ignoreIssue(issue, !off) },
          ...(rule === undefined ? [] : [{ label: `Turn off the rule "${rule.name}"`, action: () => setSettings({ disabledChecks: [...new Set([...settings().disabledChecks, rule.id])] }) }]),
        ]);
      });
      return line;
    };
    const list = document.createElement('div');
    list.className = 'ni-check-list';
    const shown = 60;
    const fillList = (target: HTMLElement, items: MapIssue[]) => {
      target.append(...items.slice(0, shown).map(item));
      if (items.length > shown) {
        const more = Object.assign(document.createElement('button'), { type: 'button', className: 'ni-check-more', textContent: `Show all (${String(items.length)})` });
        more.addEventListener('click', () => {
          more.remove();
          target.append(...items.slice(shown).map(item));
        });
        target.append(more);
      }
    };
    // grouped by rule, each group a fold: errors first, then warnings, then the rest.
    // MapCheck's parity results live under the doubleDirectional ID — shown as their own
    // Parity error / Parity warning groups so the list reads like MapCheck's sections.
    const groupOf = (issue: MapIssue): { key: string; label: string; rule: string } => {
      if (issue.rule === 'doubleDirectional') {
        if (issue.text === 'Parity error') return { key: 'doubleDirectional\u0000parity-error', label: 'Parity error', rule: issue.rule };
        if (issue.text === 'Parity warning') return { key: 'doubleDirectional\u0000parity-warning', label: 'Parity warning', rule: issue.rule };
      }
      return { key: issue.rule, label: names.get(issue.rule)?.name ?? issue.rule, rule: issue.rule };
    };
    const groups = new Map<string, { label: string; rule: string; items: MapIssue[] }>();
    for (const issue of issues) {
      const group = groupOf(issue);
      const own = groups.get(group.key);
      if (own === undefined) groups.set(group.key, { label: group.label, rule: group.rule, items: [issue] });
      else own.items.push(issue);
    }
    const ruleOrder = new Map(CHECK_RULES.map((rule, index) => [rule.id, index]));
    const severityOf = (items: MapIssue[]) => (items.some((issue) => issue.level === 'error') ? 0 : items.some((issue) => issue.level === 'warn') ? 1 : 2);
    const sorted = [...groups.entries()].sort((a, b) => severityOf(a[1].items) - severityOf(b[1].items) || (ruleOrder.get(a[1].rule) ?? CHECK_RULES.length) - (ruleOrder.get(b[1].rule) ?? CHECK_RULES.length));
    for (const [key, group] of sorted) {
      const { label, rule, items } = group;
      const info = names.get(rule);
      const severity = severityOf(items);
      const className = `ni-check-group${severity === 0 ? ' has-error' : severity === 1 ? ' has-warn' : ''}`;
      const head = (tag: 'summary' | 'div') => {
        const headEl = document.createElement(tag);
        headEl.className = 'ni-check-head';
        headEl.title = info === undefined ? rule : `${info.name} (${info.source}): ${translate(info.about)}`;
        headEl.append(
          Object.assign(document.createElement('span'), { className: 'ni-check-icon', textContent: severity === 0 ? '⛔' : severity === 1 ? '⚠' : 'ℹ' }),
          Object.assign(document.createElement('span'), { className: 'ni-check-group-name', textContent: label }),
          Object.assign(document.createElement('span'), { className: 'ni-check-group-count', textContent: String(items.length) }),
        );
        return headEl;
      };
      // small groups stay open for good: only five or more finds fold
      if (items.length < 5) {
        const plain = document.createElement('div');
        plain.className = className;
        plain.append(head('div'));
        const body = document.createElement('div');
        body.className = 'ni-check-list';
        fillList(body, items);
        plain.append(body);
        list.append(plain);
        continue;
      }
      const fold = document.createElement('details');
      fold.className = className;
      const open = this.groupOpen.get(key) ?? false;
      fold.append(head('summary'));
      const body = document.createElement('div');
      body.className = 'ni-check-list';
      let filled = false;
      const fill = () => {
        if (filled) return;
        filled = true;
        fillList(body, items);
      };
      if (open) {
        fold.open = true;
        fill();
      }
      fold.addEventListener('toggle', () => {
        this.groupOpen.set(key, fold.open);
        if (fold.open) fill();
      });
      fold.append(body);
      list.append(fold);
    }
    box.append(list);
    // the ignored ones: at the end, folded
    if (ignored.length > 0) {
      const fold = document.createElement('details');
      fold.className = 'ni-ignored';
      fold.open = this.ignoredOpen;
      fold.addEventListener('toggle', () => (this.ignoredOpen = fold.open));
    fold.append(Object.assign(document.createElement('summary'), { textContent: `Ignored (${String(ignored.length)})` }));
      const rest = document.createElement('div');
      rest.className = 'ni-check-list';
      rest.append(...ignored.map(item));
      fold.append(rest);
      box.append(fold);
    }
    return box;
  }
}

/** The strobe's steps (beats). */
export function strobeStepSelect(value: number) {
  const select = document.createElement('select');
  for (const [text, step] of [
    ['1', 1],
    ['1/2', 0.5],
    ['1/3', 1 / 3],
    ['1/4', 0.25],
    ['1/6', 1 / 6],
    ['1/8', 0.125],
    ['1/12', 1 / 12],
    ['1/16', 0.0625],
  ] as const)
    select.append(Object.assign(document.createElement('option'), { value: String(step), textContent: text }));
  select.value = String(value);
  if (select.selectedIndex < 0 && value > 0) {
    // (a strobe of another step: shown as it is)
    const inverse = 1 / value;
    const text = Math.abs(inverse - Math.round(inverse)) < 1e-3 ? `1/${String(Math.round(inverse))}` : String(Math.round(value * 1000) / 1000);
    select.append(Object.assign(document.createElement('option'), { value: String(value), textContent: text }));
    select.value = String(value);
  }
  return select;
}
