// SPDX-License-Identifier: GPL-2.0-only
import type { AnyEvent } from './box-groups';
import { KIND_NAMES } from './box-group-lanes';
import type { BoxGroupBlock } from './box-groups';
import { tr } from '../i18n';

/**
 * What the inspector shows of the map's own GLS block while it is picked (in place of the brush):
 * a read-over panel — the block's kind and place, and inside it, what every box picks and spreads.
 * The reading stage can't change a map's block, so there is nothing to edit here yet.
 */

/** The game's index filter kinds. */
const FILTER_NAMES: Record<number, string> = { 1: 'sections', 2: 'step and offset', 3: 'chunks' };
/** The distribution's shapes: what a box's spread means (1: a wave over the elements, 2: each from the start). */
const SPREAD_NAMES: Record<number, string> = { 1: 'as a wave', 2: 'from the start of each' };
/** The common easings of the game's events (the rest stay numbers). */
const EASING_NAMES: Record<number, string> = { 0: 'instantly', 1: 'easing in', 2: 'easing out', 3: 'easing in and out' };
const AXIS_LETTERS = ['X', 'Y', 'Z'];
const MAX_EVENTS_SHOWN = 8;

const easingName = (easing: number) => EASING_NAMES[easing] ?? `${tr('easing')} ${String(easing)}`;

/** A box's filter in words ("sections: каждая 2-я с 1-й, in reverse order…"). */
function filterText(box: { indexFilter: { type: number; param0: number; param1: number; reverse: number; chunks: number; random: number; seed: number; limit: number } }): string {
  const filter = box.indexFilter;
  const parts: string[] = [];
  const name = FILTER_NAMES[filter.type] ?? `type ${String(filter.type)}`;
  if (filter.type === 2) parts.push(`${name}: step ${String(filter.param0)}, offset by ${String(filter.param1)}`);
  else parts.push(`${name}: ${String(filter.param0)} / ${String(filter.param1)}`);
  if (filter.reverse === 1) parts.push('in reverse order');
  if (filter.chunks > 0) parts.push(`${String(filter.chunks)} chunks`);
  if (filter.random !== 0) parts.push(`random order (seed ${String(filter.seed)})`);
  if (filter.limit > 0) parts.push(`at most ${String(Math.round(filter.limit * 100))}% of items`);
  return parts.join(', ');
}

/** A box's two spreads ("in time: as a wave 4 beats, in value: from the start of each"). */
function spreadsText(box: { beatDistribution: number; beatDistributionType: number; distribution: number; distributionType: number }): string {
  const time = box.beatDistributionType === 0 ? 'all at once' : `${SPREAD_NAMES[box.beatDistributionType] ?? String(box.beatDistributionType)} over ${String(box.beatDistribution)} beats`;
  const value = box.distributionType === 0 ? `value ${String(box.distribution)}` : `${SPREAD_NAMES[box.distributionType] ?? String(box.distributionType)} from ${String(box.distribution)}`;
  return `${tr('in time')}: ${time}, ${tr('in value')}: ${value}`;
}

/** One event of a box in words, by the block's kind. */
function eventText(block: BoxGroupBlock, event: AnyEvent): string {
  const at = `+${String(Math.round(event.relativeJsonTime * 100) / 100)}`;
  const previous = 'usePrevious' in event && event.usePrevious === 1 ? tr('as the last one') : null;
  if (block.kind === 'color') {
    const color = event as { color: number; brightness: number; easing: number; frequency: number };
    const lamp = color.color === 0 ? tr('left') : color.color === 1 ? tr('right') : String(color.color);
    const strobe = color.frequency > 0 ? `, ${tr('strobe')} ${String(color.frequency)}` : '';
    return `${at} · ${lamp}, ${String(color.brightness)} ${easingName(color.easing)}${strobe}`;
  }
  if (block.kind === 'rotation') {
    const turn = event as { rotation: number; direction: number; loop: number; easing: number };
    const way = turn.direction === 1 ? tr('clockwise') : turn.direction === 2 ? tr('counterclockwise') : tr('as it comes');
    const turns = turn.loop > 0 ? `, ${String(turn.loop)} ${tr('turns')}` : '';
    return `${at} · ${String(turn.rotation)}° ${way}${turns}, ${easingName(turn.easing)}`;
  }
  if (block.kind === 'translation') {
    const move = event as { translation: number; easing: number };
    return `${at} · shifted by ${String(move.translation)}, ${easingName(move.easing)}`;
  }
  const effect = event as { value: number; easing: number };
  return `${at} · value ${String(effect.value)}, ${easingName(effect.easing)}`;
}

/** The panel itself: its heading, the block's numbers, and a part per box. `count`: the group's
 *  number of elements (0: not known). */
export function renderBoxBlockPanel(root: HTMLElement, block: BoxGroupBlock, groupLabel: string, count: number): void {
  const axis = block.axes.length > 0 ? ` ${block.axes.map((axis) => AXIS_LETTERS[axis] ?? String(axis)).join('/')}` : '';
  const title = document.createElement('h3');
  title.textContent = `${groupLabel} — ${tr(KIND_NAMES[block.kind])}${axis}`;
  root.append(title);

  const facts = document.createElement('div');
  facts.className = 'ins-note';
  facts.textContent = [
    `${tr('Beat')} ${String(Math.round(block.beat * 100) / 100)}`,
    `${tr('length')} ${String(Math.round(block.length * 100) / 100)}`,
    tr('{0} boxes', String(block.boxes.length)),
    tr('{0} events', String(block.events)),
    count > 0 ? tr('{0} elements', String(count)) : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
  root.append(facts);

  const note = document.createElement('div');
  note.className = 'ins-note';
  note.textContent = tr('The map\'s own block — read over only: editing the map\'s blocks is the next stage.');
  root.append(note);

  block.boxes.forEach((box, index) => {
    const head = document.createElement('div');
    head.className = 'gls-heading';
    head.textContent = block.boxes.length > 1 ? tr('Box {0}', String(index + 1)) : tr('Box');
    root.append(head);

    const lines = document.createElement('div');
    lines.className = 'ins-note';
    const rows = [`${tr('Filter')}: ${filterText(box)}`, `${tr('Spreads')}: ${spreadsText(box)}`];
    for (const line of rows) {
      const row = document.createElement('div');
      row.textContent = line;
      lines.append(row);
    }
    root.append(lines);

    if (box.events.length > 0) {
      const list = document.createElement('div');
      list.className = 'ins-note';
      for (const event of box.events.slice(0, MAX_EVENTS_SHOWN)) {
        const row = document.createElement('div');
        row.textContent = eventText(block, event);
        list.append(row);
      }
      if (box.events.length > MAX_EVENTS_SHOWN) {
        const more = document.createElement('div');
        more.textContent = tr('+ {0} more events', String(box.events.length - MAX_EVENTS_SHOWN));
        list.append(more);
      }
      root.append(list);
    }
  });

  if (block.customData !== undefined) {
    const custom = document.createElement('div');
    custom.className = 'ins-note';
    custom.textContent = tr('The block has custom data — it goes back as it was when saved.');
    root.append(custom);
  }
}
