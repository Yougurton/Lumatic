// SPDX-License-Identifier: GPL-2.0-only
import { BPM_EVENT_TYPE, type Editor } from '../editor';
import { tr } from '../i18n';
import { onSettings, wheelModifierLabels } from '../ui/settings';
import { openColorPick, pickFromScreen } from '../ui/color-pick';
import { setGroupSync } from './presets';
import { otherEventName } from '../map/names';
import { ringSystemName } from './library';
import { laserDialog } from './laser-dialog';
import { holdWhileTyping, labeled, select, toggle } from './gls-editor';
import { isLasers, isZoom, type RingBlock, type RingSpin } from './rings';
import { RingEditor } from './ring-editor';
import { beatDrumStep, gridSelect, numberDrum, seedControl, wheelSlider } from '../ui/grids';
import { resolveRgb, shiftHue } from './bake';
import type { SoundMode } from '../audio/sound-effect';
import { KIND_NAMES, mixColor, waveLength, waveSteps, type Direction, type Effect, type EffectParams, type FireShape, type StrobePattern } from './effects';
import { findGroup, groupLights, type ClipColor, type EndMode, type LightClip, type RawEvent, type Rgb, type StartMode } from '../model';

/**
 * The panel on the right: what the selected clips do (their start, their end, colour, gradient,
 * layer, times) — or, with nothing selected, the "brush" new clips are drawn with. A change applies
 * to every selected clip (one undo step).
 */

const START_MODES: [StartMode, string, string][] = [
  ['on', 'On', 'The light comes on at once'],
  ['flash', 'Flash', 'A flash settling into the color'],
  ['fade', 'Fade', 'A flash that fades by itself (the game\'s fade, 1.5 s)'],
  ['fadeIn', 'Fade in', 'Glows up smoothly from the dark'],
];

const END_MODES: [EndMode, string, string][] = [
  ['off', 'Off', 'Goes out at the end (or back to the layer below)'],
  ['fade', 'Fade out', 'Fades out smoothly towards the end (or into the layer below)'],
  ['stay', 'Stays', 'Stays on until the next event'],
];

/** How each start and end looks: the light's brightness over time (up: brighter). */
const MODE_ICONS: Record<string, string> = {
  'start:on': 'M2 14H9V5H28',
  'start:flash': 'M2 14H9V1.5Q11 5 15 5H28',
  'start:fade': 'M2 14H9V1.5Q14 13 28 13.5',
  'start:fadeIn': 'M2 14L21 5H28',
  'end:off': 'M2 5H20V14H28',
  'end:fade': 'M2 5H9L28 14',
  'end:stay': 'M2 5H24M21 2L26 5L21 8',
};

function modeIcon(path: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 30 16');
  svg.setAttribute('class', 'mode-icon');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', path);
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '1.8');
  line.setAttribute('stroke-linejoin', 'round');
  line.setAttribute('stroke-linecap', 'round');
  const floor = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  floor.setAttribute('d', 'M2 15.2H28');
  floor.setAttribute('stroke', 'currentColor');
  floor.setAttribute('stroke-opacity', '0.25');
  svg.append(floor, line);
  return svg;
}

/** A colour's hue (degrees). */
function rgbHue([r, g, b]: Rgb) {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  const hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (hue * 60 + 360) % 360;
}

function toHex(rgb: Rgb) {
  return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
}


export class Inspector {
  /** The settings of a pose picked on the timeline (the ring editor's, in this panel). */
  private readonly poses: RingEditor;

  constructor(private readonly editor: Editor, private readonly root: HTMLElement) {
    this.poses = new RingEditor(editor, false);
    editor.onChange((what) => {
      if (what !== 'time') this.render();
    });
    onSettings(() => this.render());
    this.render();
  }

  /** The values shown: the first selected clip's (or the brush). */
  private current(): { clips: LightClip[]; source: Omit<LightClip, 'id' | 'type' | 'ids' | 'start' | 'end'> & { start?: number; end?: number } } {
    // (a GLS block's block picked: it)
    const gls = this.editor.glsInspect?.block;
    if (gls !== undefined) return { clips: [], source: { ...gls.source, layer: 0 } };
    const clips = this.editor.selectedClips();
    const first = clips[0];
    if (first !== undefined) return { clips, source: first };
    const brush = this.editor.brush;
    return { clips, source: { ...brush, color: brush.color, endColor: brush.endColor, hsv: brush.hsv } };
  }

  private apply(change: (target: { startMode: StartMode; fadeIn: number; endMode: EndMode; fadeOut?: number; color: ClipColor; endColor: ClipColor | null; layer: number; hsv?: boolean }) => void) {
    const gls = this.editor.glsInspect?.block;
    if (gls !== undefined) {
      gls.apply((target) => change(target as Parameters<typeof change>[0]));
      return;
    }
    if (this.editor.selection.size > 0 && this.editor.selectedClips().length > 0) this.editor.updateSelected((clip) => change(clip));
    else {
      change(this.editor.brush);
      this.render();
    }
  }

  /** Which tab the rings' events show: Lumatic's own settings, or Chroma's numbers as they are. */
  private ringTab: 'game' | 'lumatic' | 'chroma' | null = null;
  private ringTabFor = '';

  /**
   * A ring event picked (one of Lumatic's — a pose, a spin, the lasers' move — or the Chroma / game's
   * own on a ring row): its settings in two tabs — Lumatic's, and Chroma's numbers written straight
   * (rotation, step, prop, speed…), Lumatic changing nothing. False: nothing of the kind picked.
   */
  private renderRingEvent(root: HTMLElement): boolean {
    const editor = this.editor;
    const pick = editor.posePick;
    const pickedBlock = pick === null ? undefined : editor.ringBlockById(pick.blockId);
    const pose = pick === null ? undefined : pickedBlock?.poses.find((item) => item.id === pick.poseId);
    const one = editor.selection.size === 1 ? editor.selectedRingBlocks()[0] : undefined;
    const block = pose !== undefined ? pickedBlock : one;
    const raw = (editor.project?.raw ?? []).filter((event) => editor.selection.has(event.id));
    const rawRing = block === undefined && raw.length > 0 && raw.length === editor.selection.size && raw.every((event) => event.type === raw[0]!.type && (event.type === 8 || event.type === 9));
    if (block === undefined && !rawRing) {
      // (picked again later: its own tab first again)
      this.ringTabFor = '';
      return false;
    }
    // (the game's own event: no Chroma numbers in it)
    const plain = block === undefined && raw.every((event) => event.customData === undefined || Object.keys(event.customData).length === 0);
    // (lasers have no plain event of the rings' kind: Lumatic and Chroma only)
    const gameTab = block === undefined || !isLasers(block);
    // (a new thing picked: its own tab first — the game's for the game's, Lumatic's for Lumatic's,
    // Chroma's for Chroma's)
    const key = block?.id ?? raw.map((event) => event.id).join(',');
    if (key !== this.ringTabFor) {
      this.ringTabFor = key;
      this.ringTab = block !== undefined ? 'lumatic' : plain ? 'game' : 'chroma';
    }
    if (this.ringTab === 'game' && !gameTab) this.ringTab = 'lumatic';
    const tabs = document.createElement('div');
    tabs.className = 'lib-tabs ring-tabs';
    for (const [value, label, hint] of [
      ...(gameTab ? ([['game', 'Game', 'A plain Beat Saber event, no mods']] as const) : []),
      ['lumatic', 'Lumatic', 'Lumatic\'s settings: the pose, the move, the motion'],
      ['chroma', 'Chroma', 'The Chroma event\'s numbers as they are: rotation, step, prop, speed'],
    ] as const) {
      const tab = document.createElement('button');
      tab.textContent = label;
      tab.title = hint;
      tab.classList.toggle('active', this.ringTab === value);
      tab.addEventListener('click', () => {
        this.ringTab = value;
        this.render();
      });
      tabs.append(tab);
    }
    root.append(tabs);
    if (this.ringTab === 'game') {
      if (plain) {
        root.append(Object.assign(document.createElement('h3'), { textContent: tr('A plain Beat Saber event') }));
        return true;
      }
      root.append(this.note(block !== undefined ? tr('The Lumatic event becomes one plain Beat Saber event on beat {0}: the pose and the move are lost.', round3(block.start)) : tr('The event\'s Chroma numbers are removed, leaving a plain Beat Saber event.')));
      const make = document.createElement('button');
      make.textContent = tr('Make it a plain game event');
      make.addEventListener('click', () => editor.toGameEvents(block !== undefined ? [block.id] : raw.map((event) => event.id)));
      root.append(make);
      return true;
    }
    if (this.ringTab === 'lumatic') {
      if (block === undefined) {
        // a Chroma (or the game's) event: made one of Lumatic's — a pose and its move
        root.append(this.note(tr('This is a Chroma (or the game\'s own) event: its numbers are on the Chroma tab. It can be made a Lumatic event: a pose with a move that Lumatic sets up.')));
        const make = document.createElement('button');
        make.textContent = tr('Make it a Lumatic event');
        make.addEventListener('click', () => editor.rawToRingEvent(raw.map((event) => event.id)));
        root.append(make);
        return true;
      }
      if (pose !== undefined) this.poses.renderInto(root, block.id, pose.id, () => this.render());
      else if (block.spin !== undefined) this.spinPanel(root, block);
      else if (isLasers(block)) {
        root.append(Object.assign(document.createElement('h3'), { textContent: block.name }));
        root.append(this.note(tr('Rotating lasers: beats {0}–{1}. The length is how long they spin (or how many steps): drag the bar\'s end on the timeline.', round3(block.start), round3(block.end))));
        const open = document.createElement('button');
        open.textContent = tr('✳ Set up the lasers…');
        open.addEventListener('click', () => laserDialog(editor, block.id));
        root.append(open);
      } else {
        root.append(Object.assign(document.createElement('h3'), { textContent: block.name }));
        root.append(this.note(tr('A group of rings ({0} poses): click a pose in it on the timeline to see its settings here. Double click the group for its window.', block.poses.length)));
      }
      return true;
    }
    // Chroma's numbers
    if (block === undefined) {
      this.renderRaw(raw);
      return true;
    }
    const made = editor.poseEvents().filter((event) => event.group === block.id);
    root.append(this.note(tr('Lumatic writes {0} Chroma events from this one. To edit their numbers directly, make them plain Chroma events: Lumatic\'s settings for them are dropped.', made.length)));
    const first = made[0];
    if (first !== undefined) {
      const list = document.createElement('div');
      list.className = 'ins-note ring-numbers';
      list.textContent = made
        .slice(0, 6)
        .map((event) => `${String(round3(event.beat))}: ${Object.entries(event.customData ?? {}).map(([name, value]) => `${name} ${String(value)}`).join(', ')}`)
        .join('\n') + (made.length > 6 ? '\n…' : '');
      root.append(list);
    }
    const convert = document.createElement('button');
    convert.textContent = tr('Make them Chroma events');
    convert.addEventListener('click', () => editor.ringBlockToRaw(block.id));
    root.append(convert);
    return true;
  }

  /** A spin block's settings: how fast the rings turn and twist (or how the zoom goes), how they
   *  speed up and slow down. */
  private spinPanel(root: HTMLElement, block: RingBlock) {
    const editor = this.editor;
    const spin = block.spin!;
    const zoom = isZoom(block);
    const change = (patch: (value: RingSpin) => void) => editor.updateRingBlock(block.id, (item) => item.spin !== undefined && patch(item.spin), false);
    const beats = beatDrumStep(editor.snap);
    const panel = document.createElement('div');
    panel.className = 'gls-side-panel pose-side';
    const title = document.createElement('div');
    title.className = 'gls-side-title';
    title.textContent = `${zoom ? 'Continuous zoom' : 'Continuous turning'} — ${tr('beats {0}–{1}', round3(block.start), round3(block.end))}`;
    panel.append(title);
    const col = document.createElement('div');
    col.className = 'gls-col';
    if (zoom) {
      col.append(toggle<RingSpin['zoom']>([['breathe', 'Back and forth'], ['drift', 'One way']], spin.zoom, (value) => change((item) => (item.zoom = value))));
      if (spin.zoom === 'drift') col.append(labeled('Spacing changes by, per beat', numberDrum(`spin-rate:${block.id}`, spin.rate, (value) => change((item) => (item.rate = value)), { step: 0.05, min: -5, max: 5, digits: 3 })));
      else {
        col.append(labeled('To the spacing (and back)', numberDrum(`spin-to:${block.id}`, spin.to, (value) => change((item) => (item.to = value)), { step: 0.1, min: -20, max: 40, digits: 2 })));
        col.append(labeled('There and back in, beats', numberDrum(`spin-period:${block.id}:${String(beats)}`, spin.period, (value) => change((item) => (item.period = Math.max(beats, value))), { step: beats, min: beats, max: 64, beats: true })));
      }
      col.append(note(spin.zoom === 'drift' ? 'The spacing between the rings keeps growing (or shrinking, with a minus) from the block\'s start to its end.' : 'The spacing goes from what it was before the block to the one set and back, until the block ends.'));
    } else {
      col.append(labeled('Turning, ° per beat (− for the other way)', numberDrum(`spin-speed:${block.id}`, spin.speed, (value) => change((item) => (item.speed = value)), { step: 5, min: -1440, max: 1440, digits: 2 })));
      col.append(labeled('Twisting: the spiral\'s step grows by, ° per beat', numberDrum(`spin-twist:${block.id}`, spin.twist, (value) => change((item) => (item.twist = value)), { step: 0.5, min: -90, max: 90, digits: 2 })));
      const systems = editor.ringInfo;
      if (systems.length > 1) col.append(labeled('Rings', select<string>(systems.map((system) => [system.name, `${ringSystemName(system.name)} (${String(system.rings)})`]), block.system, (value) => editor.updateRingBlock(block.id, (item) => (item.system = value), false))));
    }
    col.append(labeled('Speeding up, beats (0 for at once)', numberDrum(`spin-in:${block.id}:${String(beats)}`, spin.rampIn, (value) => change((item) => (item.rampIn = Math.max(0, value))), { step: beats, min: 0, max: 32, beats: true })));
    col.append(labeled('Slowing down, beats (0 for at once)', numberDrum(`spin-out:${block.id}:${String(beats)}`, spin.rampOut, (value) => change((item) => (item.rampOut = Math.max(0, value))), { step: beats, min: 0, max: 32, beats: true })));
    col.append(note('The block\'s length is how long the rings move: drag its edge on the timeline. In the game it is a chain of short ring events, ~20 a second.'));
    panel.append(col);
    root.append(panel);
  }

  /** Drawn again, staying scrolled where it was — not while one of its fields is typed in (see
   *  holdWhileTyping). */
  render() {
    if (holdWhileTyping(this.root, () => this.render())) return;
    const scroll = this.root.scrollTop;
    this.draw();
    this.root.scrollTop = scroll;
  }

  private draw() {
    const root = this.root;
    root.replaceChildren();
    const open = this.editor.openEffect === null ? undefined : this.editor.effectById(this.editor.openEffect);
    if (open !== undefined) {
      const bar = document.createElement('div');
      bar.className = 'ins-inside';
      const text = document.createElement('span');
      text.textContent = `Inside the effect "${open.name}"`;
      const out = document.createElement('button');
      out.textContent = 'Exit';
      out.title = 'Exit the effect (Esc)';
      out.addEventListener('click', () => this.editor.enterEffect(null));
      bar.append(text, out);
      root.append(bar);
    }
    // the GLS editor's own (a ring turn)
    const gls = this.editor.glsInspect;
    if (gls?.render !== undefined) {
      gls.render(root);
      return;
    }
    // the rings' events (a Lumatic event, a spin, the lasers' move, a Chroma one): two tabs
    if (this.renderRingEvent(root)) return;
    const effects = this.editor.selectedEffects();
    // (while a GLS block is edited with nothing of it picked: the brush its new blocks are drawn with)
    if (gls === null && effects.length > 0 && this.editor.selectedClips().length === 0) {
      this.renderEffects(effects);
      return;
    }
    const { clips, source } = this.current();
    const rawSelected = (this.editor.project?.raw ?? []).filter((event) => this.editor.selection.has(event.id));
    const title = document.createElement('h3');
    const block = gls?.block;
    title.textContent = block !== undefined ? 'GLS block' : clips.length > 0 ? (clips.length === 1 ? 'Light event' : `Selected: ${String(clips.length)}`) : rawSelected.length > 0 ? 'Other events' : 'Brush (new events)';
    root.append(title);
    if (block === undefined && clips.length === 0 && rawSelected.length > 0) {
      this.renderRaw(rawSelected as RawEvent[]);
      return;
    }

    root.append(this.section('Start', this.buttons(START_MODES, source.startMode, (mode) => this.apply((target) => (target.startMode = mode)))));
    if (source.startMode === 'fadeIn') {
      root.append(this.numberField('Fade in, beats', source.fadeIn, 0.0625, (value) => this.apply((target) => (target.fadeIn = Math.max(0.01, value)))));
    }
    root.append(this.section('End', this.buttons(END_MODES, source.endMode, (mode) => this.apply((target) => (target.endMode = mode)))));
    if (source.endMode === 'fade') root.append(this.numberField('Fade out, beats (0 — the whole event)', source.fadeOut ?? 0, 0.0625, (value) => this.apply((target) => {
      if (value > 0) target.fadeOut = value;
      else delete target.fadeOut;
    })));
    root.append(this.section('Color', this.colorPicker(source.color, (color) => this.apply((target) => (target.color = color)), source.start ?? this.editor.playhead())));
    const gradient = document.createElement('label');
    gradient.className = 'ins-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = source.endColor !== null;
    box.addEventListener('change', () => this.apply((target) => (target.endColor = box.checked ? { ...target.color, ref: target.color.ref === 'left' ? 'right' : 'left' } : null)));
    gradient.append(box, ' Gradient to the end');
    root.append(gradient);
    if (source.endColor !== null) {
      root.append(this.section('End color', this.colorPicker(source.endColor, (color) => this.apply((target) => (target.endColor = color)), source.end ?? this.editor.playhead())));
      const hsv = document.createElement('label');
      hsv.className = 'ins-check';
      const hsvBox = document.createElement('input');
      hsvBox.type = 'checkbox';
      hsvBox.checked = source.hsv === true;
      hsvBox.addEventListener('change', () => this.apply((target) => (target.hsv = hsvBox.checked)));
      hsv.append(hsvBox, ' Through hues (HSV)');
      root.append(hsv);
    }
    if (block !== undefined) {
      // a GLS block's block: its strobe, where it is, and away with it
      const strobes: [string, string, string][] = [0, 1, 2, 4, 8, 16, 32].map((value) => [String(value), value === 0 ? 'No' : String(value), value === 0 ? 'No strobe' : `${String(value)} flashes per beat`]);
      root.append(this.section('Strobe', this.buttons(strobes, String(block.source.strobe), (value) => block.apply((target) => (target.strobe = Number(value))))));
      if (block.source.strobe > 0) {
        const source = block.source;
        root.append(this.drumField('Duty, % (lit)', Math.round((source.strobeDuty ?? 0.5) * 100), 5, { min: 5 }, (value) => block.apply((target) => (target.strobeDuty = Math.min(95, Math.max(5, value)) / 100))));
        const withs: ['dark' | 'color' | 'dim', string, string][] = [
          ['dark', 'Dark', 'The light goes out between the flashes'],
          ['color', 'Second color', 'A second colour between the flashes'],
          ['dim', 'Dimmer', 'The same light between the flashes, but dimmer'],
        ];
        root.append(this.section('Alternates with', this.buttons(withs, source.strobeWith ?? 'dark', (value) => block.apply((target) => {
          target.strobeWith = value;
          if (value === 'color' && target.strobeColor === undefined) target.strobeColor = { ...target.color, ref: target.color.ref === 'left' ? 'right' : 'left' };
        }))));
        if ((source.strobeWith ?? 'dark') === 'color') root.append(this.section('Second color', this.colorPicker(source.strobeColor ?? source.color, (color) => block.apply((target) => (target.strobeColor = color)), source.start)));
        if (source.strobeWith === 'dim') root.append(this.drumField('Between the flashes, % brightness', Math.round((source.strobeDim ?? 0.3) * 100), 5, { min: 0 }, (value) => block.apply((target) => (target.strobeDim = Math.min(100, Math.max(0, value)) / 100))));
        const tip = document.createElement('div');
        tip.className = 'ins-note';
        tip.textContent = 'With a gradient to the end the flashes follow it: colour and brightness change toward the block\'s end.';
        root.append(tip);
      }
      root.append(
        this.numberField('Start, beat of the block', block.source.start, this.editor.snap || 0.25, (value) => block.apply((target) => (target.start = Math.max(0, Math.min(value, target.end - 1 / 64))))),
        this.numberField('End, beat of the block', block.source.end, this.editor.snap || 0.25, (value) => block.apply((target) => (target.end = Math.max(value, target.start + 1 / 64)))),
      );
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '🗑 Delete the block';
      remove.title = 'Delete';
      remove.addEventListener('click', () => block.remove());
      root.append(remove);
      return;
    }
    root.append(this.drumField('Layer', source.layer, 1, (value) => this.apply((target) => (target.layer = Math.max(0, Math.round(value))))));
    if (clips.length === 1) {
      const clip = clips[0]!;
      root.append(
        this.numberField('Start, beat', clip.start, this.editor.snap || 0.25, (value) => this.editor.updateSelected((target) => (target.start = Math.min(value, target.end - 0.01)))),
        this.numberField('End, beat', clip.end, this.editor.snap || 0.25, (value) => this.editor.updateSelected((target) => (target.end = Math.max(value, target.start + 0.01)))),
      );
      const lights = document.createElement('div');
      lights.className = 'ins-note';
      const target = clip.target === undefined ? undefined : findGroup(this.editor.groups, clip.target)?.group;
      lights.textContent = target !== undefined ? `Group «${target.name}» (${String(groupLights(target).length)} lights)` : clip.ids === null ? 'All lights of the group' : `Lights: ${clip.ids.join(', ')}`;
      root.append(lights);
    }
    if (clips.length === 0) {
      const note = document.createElement('div');
      note.className = 'ins-note';
      note.textContent =
        wheelModifierLabels().grid === 'Ctrl'
          ? tr('Drag along a timeline row to draw an event. Shift — box select, Alt — copy while dragging, right click on an event — a menu (colour, mirror, group, copy, delete). Shift+drag on the ruler — a stretch of the song, B — a bookmark. Wheel — along time, Shift+wheel or the wheel over the names — along the rows, Ctrl+wheel — grid, Alt+wheel — zoom.')
          : tr('Drag along a timeline row to draw an event. Shift — box select, Alt — copy while dragging, right click on an event — a menu (colour, mirror, group, copy, delete). Shift+drag on the ruler — a stretch of the song, B — a bookmark. Wheel — along time, Shift+wheel or the wheel over the names — along the rows, Alt+wheel — grid, Ctrl+wheel — zoom.');
      root.append(note);
    }
  }

  private renderEffects(effects: Effect[]) {
    const root = this.root;
    const editor = this.editor;
    const effect = effects[0]!;
    const p = effect.params;
    const change = (patch: (params: EffectParams, effect: Effect) => void) => editor.updateEffects((item) => patch(item.params, item));
    const title = document.createElement('h3');
    title.textContent = effects.length === 1 ? `Effect: ${KIND_NAMES[effect.kind]}` : `Effects: ${String(effects.length)}`;
    root.append(title);
    if (effects.length === 1) {
      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'ins-text';
      name.value = effect.name;
      name.addEventListener('change', () => change((_params, item) => (item.name = name.value.trim() || item.name)));
      name.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') name.blur();
      });
      root.append(name);
    }
    if (effects.some((item) => item.custom === true && item.kind !== 'group')) {
      const note = document.createElement('div');
      note.className = 'ins-warn';
      note.textContent = 'The effect\'s events were edited by hand — the settings below don\'t apply to them.';
      const reset = document.createElement('button');
      reset.textContent = 'Reset to the settings';
      reset.addEventListener('click', () => {
        for (const item of effects) editor.resetEffect(item.id);
      });
      note.append(reset);
      root.append(note);
    }
    const actions = document.createElement('div');
    actions.className = 'ins-buttons ins-actions';
    const action = (label: string, hint: string, act: () => void) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.title = hint;
      button.addEventListener('click', act);
      actions.append(button);
    };
    if (effects.length === 1 && effect.kind === 'gls' && effect.custom !== true) action('GLS editor', 'Open the block\'s editor (double click on it)', () => editor.glsEditorHook?.(effect.id));
    if (effects.length === 1) action('Enter', 'Open the effect\'s events to edit by hand', () => editor.enterEffect(effect.id));
    action('▶ Play', 'Play the effect in a loop in the view window', () => editor.startTrial({ clips: [], raw: [], start: Math.min(...effects.map((item) => item.start)), end: Math.max(...effects.map((item) => item.end)) }));
    if (effects.length === 1) action('Break apart', 'Turn the effect into ordinary events', () => editor.explodeEffect(effect.id));
    root.append(actions);

    // a group of events: nothing to set — its events are what they are
    if (effects.every((item) => item.kind === 'group')) {
      const note = document.createElement('div');
      note.className = 'ins-note';
      const clips = effects.reduce((sum, item) => sum + editor.effectChildren(item.id).length, 0);
      const raw = effects.reduce((sum, item) => sum + editor.effectRaw(item.id).length, 0);
      note.textContent = tr('Event group: {0} light events{1}. “Enter” — edit them one by one, “Take apart” — loose events again; it stretches and moves as a whole, like an effect.', clips, raw > 0 ? ' ' + tr('and {0} others', raw) : '');
      root.append(note);
      // a copy of a map's preset: changed with its other copies — or let go of them
      if (effects.length === 1 && effect.preset !== undefined) {
        const preset = (editor.mapPresets() as { id: string; name: string }[]).find((item) => item.id === effect.preset);
        if (preset !== undefined) {
          const copies = editor.effects.filter((item) => item.preset === effect.preset && item.presetSync === true).length;
          const synced = effect.presetSync === true;
          const line = document.createElement('div');
          line.className = 'ins-note';
          line.textContent = synced ? tr('A copy of the preset “{0}”: changes together with its other copies ({1} in all).', preset.name, copies) : tr('Made from the preset “{0}”, but changes on its own.', preset.name);
          const toggleSync = document.createElement('button');
          toggleSync.textContent = synced ? tr('Untie from the preset') : tr('Like the preset again');
          toggleSync.title = synced ? tr('This copy will change on its own; its events stay as they are') : tr('The events become the preset\'s, and the copy changes together with the others again');
          toggleSync.addEventListener('click', () => setGroupSync(editor, effect, !synced));
          root.append(line, toggleSync);
        }
      }
      return;
    }

    if (effects.every((item) => item.kind === 'gls')) {
      root.append(this.drumField('Layer', effect.layer, 1, (value) => editor.updateEffects((item) => (item.layer = Math.max(0, Math.round(value))))));
      const boxes = effect.gls?.boxes ?? [];
      const note = document.createElement('div');
      note.className = 'ins-note';
      note.textContent = `${String(boxes.length)} boxes (${String(boxes.filter((box) => box.kind === 'color').length)} lights, ${String(boxes.filter((box) => box.kind === 'rotation').length)} rotations). ${String(editor.effectChildren(effect.id).length)} light events, ${String(editor.effectRaw(effect.id).length)} ring events.`;
      root.append(note);
      return;
    }
    // the colour(s)
    root.append(this.section('Color', this.colorPicker(p.color, (color) => change((params) => (params.color = color)), effect.start)));
    const secondLabel = effect.kind === 'strobe' ? ' Alternate with the second color' : effect.kind === 'twinkle' ? ' Random colors up to the second' : effect.kind === 'fire' ? ' The flame wavers towards the second color' : effect.kind === 'sound' ? ' Second colour (loud, or along the items)' : ' Gradient across items';
    const second = this.check(secondLabel, p.color2 !== null, (on) => change((params) => (params.color2 = on ? { ...params.color, ref: params.color.ref === 'left' ? 'right' : 'left', rgb: undefined } : null)));
    root.append(second);
    if (p.color2 !== null) {
      root.append(this.section('Second color', this.colorPicker(p.color2, (color) => change((params) => (params.color2 = color)), effect.start)));
      if (effect.kind !== 'strobe') root.append(this.check(' Through hues (HSV, rainbow)', p.hsv, (on) => change((params) => (params.hsv = on))));
    }

    const directions: [Direction, string, string][] = [
      ['forward', '→', 'In order'],
      ['backward', '←', 'In reverse order'],
      ['pingpong', '⇄', 'There and back'],
      ['outward', '↔', 'From the center'],
      ['inward', '→←', 'To the center'],
    ];
    if (effect.kind === 'wave' || effect.kind === 'fill' || effect.kind === 'gradient' || (effect.kind === 'strobe' && p.pattern === 'sequence')) {
      root.append(this.section('Direction', this.buttons(effect.kind === 'wave' ? directions : directions.filter(([key]) => key !== 'pingpong'), p.direction, (value) => change((params) => (params.direction = value)))));
    }
    if (effect.kind === 'wave') {
      // (the next item after a set time: the effect as long as its passes take)
      const fit = (params: EffectParams, item: Effect) => {
        if ((params.spacing ?? 0) > 0) item.end = item.start + waveLength(params, waveSteps(editor.effectItemsOf(item).length, params.direction));
      };
      const wave = (patch: (params: EffectParams) => void) =>
        change((params, item) => {
          patch(params);
          fit(params, item);
        });
      root.append(this.section('Each flash lasts, beats', gridSelect(p.pulse, (value) => wave((params) => (params.pulse = value)), [2, 4, 8])));
      root.append(this.section('The next light after, beats', gridSelect(p.spacing ?? 0, (value) => wave((params) => (params.spacing = value)), [2, 4], 'whole effect')));
      root.append(this.drumField('How many passes', p.repeats, 1, { min: 1 }, (value) => wave((params) => (params.repeats = Math.max(1, Math.round(value))))));
      if ((p.spacing ?? 0) > 0) root.append(this.note('The effect\'s length is worked out: (lights − 1) × step + flash, for each pass. Stretch the effect on the timeline to add passes.'));
    }
    if (effect.kind === 'fill') root.append(this.drumField('Fill time, beats', p.pulse, 0.25, (value) => change((params) => (params.pulse = Math.max(0, value)))));
    if (effect.kind === 'strobe' || effect.kind === 'twinkle') {
      root.append(this.section('A flash every, beats', gridSelect(p.rate, (value) => change((params) => (params.rate = value)), [2, 4])));
      root.append(this.slider(effect.kind === 'strobe' ? 'On, share of the step' : 'Flash length', p.duty, 0.05, effect.kind === 'strobe' ? 1 : 4, 0.05, (value) => change((params) => (params.duty = value))));
    }
    if (effect.kind === 'strobe') {
      const patterns: [StrobePattern, string, string][] = [
        ['all', 'All together', 'All lights blink at once'],
        ['alternate', 'Alternating', 'Even and odd in turn'],
        ['sequence', 'In turn', 'Running light'],
      ];
      root.append(this.section('Pattern', this.buttons(patterns, p.pattern, (value) => change((params) => (params.pattern = value)))));
    }
    if (effect.kind === 'fire') {
      const shapes: [FireShape, string, string][] = [
        ['rise', 'Flares up', 'Slowly grows'],
        ['steady', 'Burns', 'Steady, only flickering'],
        ['fall', 'Burns out', 'Slowly dies down'],
      ];
      root.append(this.section('Fire', this.buttons(shapes, p.shape ?? 'steady', (value) => change((params) => (params.shape = value)))));
      if ((p.shape ?? 'steady') !== 'steady') root.append(this.slider(p.shape === 'rise' ? 'From brightness' : 'To brightness', p.floor ?? 0.15, 0, 1, 0.05, (value) => change((params) => (params.floor = value))));
      const wobbles: [string, string, string][] = [
        ['flame', 'Flame', 'Flickers unevenly, like a fire'],
        ['vibrato', 'Vibrato', 'Sways evenly, like a vibrato in music: dimmer and back, again and again'],
      ];
      const vibrato = p.wobble === 'vibrato';
      root.append(
        this.section(
          'How it trembles',
          this.buttons(wobbles, vibrato ? 'vibrato' : 'flame', (value) =>
            change((params) => {
              params.wobble = value === 'vibrato' ? 'vibrato' : 'flame';
              // (a vibrato comes on and goes off as waves, unless that's been turned off)
              if (params.wobble === 'vibrato' && params.vibratoIn === undefined && params.vibratoOut === undefined) {
                params.vibratoIn = 1;
                params.vibratoOut = 1;
              }
            }),
          ),
        ),
      );
      root.append(this.slider(vibrato ? 'Vibrato depth' : 'Flicker', p.tremor ?? 0.3, 0, 1, 0.05, (value) => change((params) => (params.tremor = value))));
      root.append(this.section(vibrato ? 'One sway, beats' : 'Flickers every, beats', gridSelect(p.rate, (value) => change((params) => (params.rate = value)), vibrato ? [2, 4] : [], null, vibrato ? 'vibrato' : 'flame')));
      if (vibrato) {
        // (each next lamp's dip later by this share of a sway: the dips run over the lamps as a ripple)
        const lag = this.slider('Sway offset between neighbouring lamps', p.vibratoLag ?? 0, 0, 1, 0.05, (value) => change((params) => (params.vibratoLag = value)));
        lag.title = 'How much later (as a share of one sway) each next lamp sways: 0 — all together, 0.5 — neighbours in opposite phase';
        root.append(lag);
        root.append(this.drumField('Hue sways by, °', p.vibratoHue ?? 0, 5, (value) => change((params) => (params.vibratoHue = value))));
        // coming on and going off as waves, each a sway long (the effect made longer if they don't fit)
        const waveIn = (p.vibratoIn ?? 0) > 0;
        const waveOut = (p.vibratoOut ?? 0) > 0;
        root.append(this.check(' Wave in', waveIn, (on) => change((params) => (params.vibratoIn = on ? 1 : 0))));
        root.append(this.check(' Wave out', waveOut, (on) => change((params) => (params.vibratoOut = on ? 1 : 0))));
        if (waveIn || waveOut) {
          root.append(this.section('Wave direction', this.buttons(directions.filter(([key]) => key !== 'pingpong'), p.direction === 'pingpong' ? 'forward' : p.direction, (value) => change((params) => (params.direction = value)))));
          const coloured = p.vibratoWaveColor != null;
          root.append(this.check(' Waves in their own colour', coloured, (on) => change((params) => (params.vibratoWaveColor = on ? { ref: params.color.ref === 'left' ? 'right' : 'left', brightness: params.color.brightness } : null))));
          if (coloured) root.append(this.section('Wave colour', this.colorPicker(p.vibratoWaveColor!, (color) => change((params) => (params.vibratoWaveColor = color)), effect.start)));
          // (whole phrases, each translated as it is)
          const parts = [tr('The wave in and out last one sway each.')];
          if (coloured) parts.push(tr('The lamps light up in the wave colour and turn to the effect\'s colour over a sway; at the end they turn back over a sway.'));
          if (waveOut) parts.push(p.endMode === 'fade' ? tr('After the wave out — a fade over one sway.') : tr('For a fade after the wave out, pick “Flash end: Fade out”.'));
          root.append(this.note(parts.join(' ')));
        }
      }
      const together: [string, string, string][] = [
        ['each', 'Each on its own', 'Each light (item) flickers on its own'],
        ['all', 'All together', 'All flicker the same'],
      ];
      root.append(this.section('Lights', this.buttons(together, p.pattern === 'all' ? 'all' : 'each', (value) => change((params) => (params.pattern = value === 'all' ? 'all' : 'alternate')))));
      if (!vibrato) {
        root.append(this.section('Random seed', seedControl(p.seed, (next) => change((params) => (params.seed = next)), { min: 1, rerollTitle: 'Another flicker' })));
      }
    }
    if (effect.kind === 'sound') {
      // following the song: what it shows, how loud counts, which frequencies, how it settles
      const modes: [SoundMode, string, string][] = [
        ['eq', 'Equaliser', 'The first lights are the low frequencies, the last the high ones; brightness is their loudness'],
        ['meter', 'Meter', 'The louder, the more lights are lit'],
        ['level', 'By loudness', 'All lights by loudness (with a delay: a wave)'],
      ];
      const mode = p.soundMode ?? 'eq';
      root.append(this.section('By sound', this.buttons(modes, mode, (value) => change((params) => (params.soundMode = value)))));
      // (as a wave's: where the low frequencies, the meter's bottom, the first lamp are)
      const along = mode === 'eq' ? 'Frequency direction (low to high)' : mode === 'meter' ? 'Where it fills from' : 'Delay direction';
      root.append(this.section(along, this.buttons(directions.filter(([key]) => key !== 'pingpong'), p.direction === 'pingpong' ? 'forward' : p.direction, (value) => change((params) => (params.direction = value)))));
      if (p.color2 !== null) {
        const by: ['level' | 'item', string, string][] = [
          ['level', 'By loudness', 'Quiet: the first colour, loud: the second'],
          ['item', 'By items', 'The first lights the first colour, the last the second'],
        ];
        root.append(this.section('Second color', this.buttons(by, p.soundColorBy ?? 'level', (value) => change((params) => (params.soundColorBy = value)))));
      }
      root.append(this.slider('Sensitivity', p.gain ?? 1, 0.25, 4, 0.05, (value) => change((params) => (params.gain = value))));
      root.append(this.drumField('Frequencies from, Hz', p.lowHz ?? 40, 10, { min: 20 }, (value) => change((params) => (params.lowHz = Math.max(20, Math.min((params.highHz ?? 12000) - 10, value))))));
      root.append(this.drumField('Frequencies to, Hz', p.highHz ?? 12000, 100, { min: 100 }, (value) => change((params) => (params.highHz = Math.max((params.lowHz ?? 40) + 10, Math.min(16000, value))))));
      root.append(this.section('A point every, beats', gridSelect(p.soundStep ?? 1 / 8, (value) => change((params) => (params.soundStep = value)), [8, 16])));
      root.append(this.drumField('Dies down in, beats', p.release ?? 0.5, 0.125, { min: 0 }, (value) => change((params) => (params.release = Math.max(0, value)))));
      if (mode === 'level') root.append(this.drumField('Each next light later by, beats (a wave)', p.soundDelay ?? 0, 1 / 16, { min: 0 }, (value) => change((params) => (params.soundDelay = Math.max(0, value)))));
      if (mode === 'meter') {
        const falling = (p.peakFall ?? 0) > 0;
        root.append(this.check(' Falling top light', falling, (on) => change((params) => (params.peakFall = on ? 2 : 0))));
        if (falling) {
          root.append(this.drumField('Falls to the bottom in, beats', p.peakFall ?? 2, 0.25, { min: 0.25 }, (value) => change((params) => (params.peakFall = Math.max(0.25, value)))));
          const own = p.peakColor != null;
          root.append(this.check(' In its own colour', own, (on) => change((params) => (params.peakColor = on ? { ref: 'white', brightness: params.color.brightness } : null))));
          if (own) root.append(this.section('Top light colour', this.colorPicker(p.peakColor!, (color) => change((params) => (params.peakColor = color)), effect.start)));
        }
      }
      root.append(this.note(this.editor.spectrogram === null ? tr('The song is still being analysed: the effect appears as soon as its spectrogram is ready.') : tr('Loudness comes from the song itself: the effect\'s loud parts are full brightness, its quiet ones dark; more sensitivity is brighter.')));
    }
    if (effect.kind === 'twinkle') {
      root.append(this.slider('Share of lights at a time', p.density, 0.05, 1, 0.05, (value) => change((params) => (params.density = value))));
      root.append(this.section('Random seed', seedControl(p.seed, (next) => change((params) => (params.seed = next)), { min: 1, rerollTitle: 'Another pattern' })));
    }
    root.append(this.section('Flash start', this.buttons(START_MODES, p.startMode, (mode) => change((params) => (params.startMode = mode)))));
    if (p.startMode === 'fadeIn') root.append(this.drumField('Fade in, beats', p.fadeIn, 0.0625, (value) => change((params) => (params.fadeIn = Math.max(0.01, value)))));
    root.append(this.section('Flash end', this.buttons(END_MODES, p.endMode, (mode) => change((params) => (params.endMode = mode)))));
    if (p.endMode === 'fade') root.append(this.drumField('Fade out, beats (0 — the whole flash)', p.fadeOut ?? 0, 0.0625, (value) => change((params) => (params.fadeOut = Math.max(0, value)))));
    root.append(this.hueControls(effect, (patch) => change((params) => patch(params))));
    if ((p.hueStep ?? 0) !== 0) {
      const by: [string, string, string][] = [
        ['item', 'By items', 'Each next item of the group goes further round the hue circle'],
        ['time', 'By time', 'Each next flash in time goes further round the hue circle'],
      ];
      root.append(this.section('"Next" means', this.buttons(by, p.hueBy ?? 'item', (value) => change((params) => (params.hueBy = value === 'time' ? 'time' : 'item')))));
    }
    root.append(this.drumField('Layer', effect.layer, 1, (value) => editor.updateEffects((item) => {
      item.layer = Math.max(0, Math.round(value));
      for (const clip of editor.effectChildren(item.id)) clip.layer = item.layer;
    })));
    if (effects.length === 1) {
      root.append(
        this.drumField('Start, beat', effect.start, editor.snap || 0.25, (value) => editor.updateEffects((item) => {
          const shift = value - item.start;
          item.start += shift;
          item.end += shift;
          for (const clip of editor.effectChildren(item.id)) {
            clip.start += shift;
            clip.end += shift;
          }
        })),
        this.drumField('Length, beats', effect.end - effect.start, editor.snap || 0.25, (value) => editor.updateEffects((item) => (item.end = item.start + Math.max(0.0625, value)))),
      );
      const target = effect.target === undefined ? undefined : findGroup(editor.groups, effect.target)?.group;
      const note = document.createElement('div');
      note.className = 'ins-note';
      note.textContent = `${target !== undefined ? `Runs over the group "${target.name}"` : 'Runs over the row\'s lights'}: ${String(editor.effectItemsOf(effect).length)} items, ${String(editor.effectChildren(effect.id).length)} events. Drag the effect onto another row to make it run over that one.`;
      root.append(note);
    }
  }

  private check(label: string, checked: boolean, change: (on: boolean) => void) {
    const wrap = document.createElement('label');
    wrap.className = 'ins-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.addEventListener('change', () => change(box.checked));
    wrap.append(box, label);
    return wrap;
  }

  private slider(label: string, value: number, min: number, max: number, step: number, change: (value: number) => void) {
    const wrap = document.createElement('div');
    wrap.className = 'ins-section';
    const name = document.createElement('div');
    name.className = 'ins-label';
    name.textContent = label;
    const line = document.createElement('div');
    line.className = 'ins-bright';
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const shown = document.createElement('span');
    shown.className = 'ins-value';
    shown.textContent = value.toFixed(2);
    input.addEventListener('input', () => (shown.textContent = Number(input.value).toFixed(2)));
    input.addEventListener('change', () => change(Number(input.value)));
    line.append(input, shown);
    wrap.append(name, line);
    return wrap;
  }

  /** The other events picked (ring turns, zoom, laser speed, …): their value and what Chroma adds to
   *  them, changed for all of them at once. */
  private renderRaw(events: RawEvent[]) {
    const editor = this.editor;
    const first = events[0]!;
    const ids = events.map((event) => event.id);
    const type = events.every((event) => event.type === first.type) ? first.type : null;
    const get = (key: string): unknown => first.customData?.[key] ?? first.customData?.[`_${key}`];
    const set = (key: string, value: unknown) =>
      editor.updateRaw(ids, (event) => {
        const data = { ...(event.customData ?? {}) };
        delete data[key];
        delete data[`_${key}`];
        if (value !== undefined) data[key] = value;
        if (Object.keys(data).length > 0) event.customData = data;
        else delete event.customData;
      });
    const setValue = (value: number) => editor.updateRaw(ids, (event) => (event.value = Math.max(0, Math.round(value))));
    const info = document.createElement('div');
    info.className = 'ins-note';
    info.textContent = `${type === null ? 'Different events' : otherEventName(type)} · ${events.length === 1 ? `beat ${String(Math.round(first.beat * 1000) / 1000)}` : `events: ${String(events.length)}`}`;
    this.root.append(info);
    const direction = (): 'random' | '0' | '1' => {
      const value = get('direction');
      return value === 0 ? '0' : value === 1 ? '1' : 'random';
    };
    const directions: ['random' | '0' | '1', string, string][] = [
      ['random', 'Random', 'As in the game: a random way'],
      ['0', 'Side 0', 'Chroma direction 0'],
      ['1', 'Side 1', 'Chroma direction 1 — the other way'],
    ];
    const pickDirection = (value: 'random' | '0' | '1') => set('direction', value === 'random' ? undefined : Number(value));
    const note = (text: string) => this.root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: text }));

    if (type === BPM_EVENT_TYPE) {
      // a tempo change: the BPM from here on
      this.root.append(this.numberField('BPM from here', first.floatValue, 1, (value) => editor.updateRaw(ids, (event) => (event.floatValue = Math.min(2000, Math.max(1, Math.round(value * 1000) / 1000))))));
      note(tr('The song starts at {0} BPM. The grid, time and spectrogram follow the new tempo from this beat; written to the file as bpmEvents (v3) or event 100 (v2).', Math.round(editor.songBpm * 1000) / 1000));
      note(tr('Tip: only change BPM when the song itself changes tempo — for faster/denser notes, change the Grid step instead. If the song’s initial BPM or alignment is off from the start, fix it in Map Properties («Properties»).'));
      return;
    }
    if (type === 12 || type === 13) {
      // laser speed: how fast, which way, from where (Chroma: lockRotation, speed, direction)
      const speed = typeof get('speed') === 'number' ? (get('speed') as number) : typeof get('preciseSpeed') === 'number' ? (get('preciseSpeed') as number) : first.value;
      this.root.append(
        this.numberField('Speed (0 — stop)', speed, 0.25, (value) => {
          const next = Math.max(0, value);
          editor.updateRaw(ids, (event) => {
            event.value = next === 0 ? 0 : Math.max(1, Math.round(next));
            const data = { ...(event.customData ?? {}) };
            for (const key of ['speed', '_speed', 'preciseSpeed', '_preciseSpeed']) delete data[key];
            // (a speed between whole ones: Chroma's precise speed)
            if (next > 0 && Math.abs(next - Math.round(next)) > 1e-6) data.speed = Math.round(next * 1000) / 1000;
            if (Object.keys(data).length > 0) event.customData = data;
            else delete event.customData;
          });
        }),
      );
      const locked = get('lockRotation') === true || get('lockPosition') === true;
      if (first.value > 0) {
        this.root.append(this.section('Direction', this.buttons(directions, direction(), pickDirection)));
        this.root.append(
          this.section(
            'From',
            this.buttons(
              [
                ['random', 'Random', 'As in the game: each laser from its starting position plus a random angle'],
                ['lock', 'From the same place', 'lockRotation: lasers go on from where they are — after “back to start” they move in an even row'],
              ],
              locked ? 'lock' : 'random',
              (value) => set('lockRotation', value === 'lock' ? true : undefined),
            ),
          ),
        );
      } else {
        this.root.append(
          this.section(
            'Stop',
            this.buttons(
              [
                ['reset', 'Back to start', 'Lasers go back to their starting position (the row the environment has)'],
                ['lock', 'Freeze', 'lockRotation: lasers stop where they are'],
              ],
              locked ? 'lock' : 'reset',
              (value) => set('lockRotation', value === 'lock' ? true : undefined),
            ),
          ),
        );
      }
      note('Needs Chroma. An even row spinning one way: a “stop → back to start” event, then a speed “from the same place” with the chosen side. Ready-made turns by an angle and spinning in a row — “✳ Lasers…”.');
      const tool = document.createElement('button');
      tool.textContent = '✳ Lasers…';
      tool.addEventListener('click', () => laserDialog(editor));
      this.root.append(tool);
    } else if (type === 8) {
      // ring turns
      const number = (key: string) => (typeof get(key) === 'number' ? (get(key) as number) : null);
      const field = (label: string, key: string, fallback: number, step: number) => this.numberField(label, number(key) ?? fallback, step, (value) => set(key, value));
      this.root.append(field('Rotation, °', 'rotation', 90, 5), field('Step between rings, °', 'step', 5, 1), field('Propagation (prop)', 'prop', 1, 0.5), field('Speed', 'speed', 1, 0.25));
      this.root.append(this.section('Direction', this.buttons(directions, direction(), pickDirection)));
      const systems = editor.ringInfo;
      if (systems.length > 1) {
        const current = typeof get('nameFilter') === 'string' ? (get('nameFilter') as string) : '';
        this.root.append(
          this.section(
            'Which rings',
            this.buttons<string>([['', 'All', 'All ring systems'], ...systems.map((system): [string, string, string] => [system.name, ringSystemName(system.name), system.name])], current, (value) => set('nameFilter', value === '' ? undefined : value)),
          ),
        );
      }
      // (the game turns a ring towards its angle at its speed, and starts only `prop` rings on it each
      // 1/50 s: both at 50 — every ring there in one tick, a jump)
      const instant = document.createElement('button');
      instant.textContent = '⚡ Instant';
      instant.title = 'Speed and propagation 50: every ring gets there within one game frame';
      instant.addEventListener('click', () => {
        set('speed', 50);
        set('prop', 50);
      });
      this.root.append(instant);
      note('Empty fields — the game\'s defaults. Chroma is needed for your own values. The rings jump into place only when both speed and propagation are 50 or more: with propagation 1 they start turning one by one.');
    } else if (type === 9) {
      const number = (key: string) => (typeof get(key) === 'number' ? (get(key) as number) : null);
      this.root.append(this.numberField('Distance between rings (step)', number('step') ?? 0, 0.5, (value) => set('step', value)), this.numberField('Speed', number('speed') ?? 1, 0.25, (value) => set('speed', value)));
      note('Ring zoom: Chroma step — the distance the rings close in or spread out to.');
    } else {
      this.root.append(this.numberField('Value', first.value, 1, setValue), this.numberField('Float', first.floatValue, 0.1, (value) => editor.updateRaw(ids, (event) => (event.floatValue = value))));
    }
    if (Object.keys(first.customData ?? {}).length > 0) {
      const clear = document.createElement('button');
      clear.textContent = 'Remove Chroma data';
      clear.title = 'The event becomes an ordinary one, as in the game without mods';
      clear.addEventListener('click', () => editor.updateRaw(ids, (event) => delete event.customData));
      this.root.append(clear);
    }
  }

  private note(text: string) {
    const note = document.createElement('div');
    note.className = 'ins-note';
    note.textContent = text;
    return note;
  }

  /** The effect's hue: turned round the circle, each next one further — sliders over the hues
   *  themselves, and the colours the first items (or flashes) come out with, as they're dragged. */
  private hueControls(effect: Effect, change: (patch: (params: EffectParams) => void) => void) {
    const p = effect.params;
    const box = document.createElement('div');
    box.className = 'ins-section ins-hue';
    const name = Object.assign(document.createElement('div'), { className: 'ins-label', textContent: 'Hue' });
    const preview = document.createElement('div');
    preview.className = 'ins-hue-preview';
    const scheme = this.editor.scheme();
    const count = Math.max(2, Math.min(12, effect.kind === 'strobe' || effect.kind === 'twinkle' || p.hueBy === 'time' ? 8 : this.editor.effectItemsOf(effect).length));
    let shift = p.hueShift ?? 0;
    let step = p.hueStep ?? 0;
    const drawPreview = () => {
      preview.replaceChildren(
        ...Array.from({ length: count }, (_, k) => {
          const base = mixColor(p.color, p.color2, count <= 1 ? 0 : k / (count - 1), p.hsv, scheme);
          const rgb = shiftHue(resolveRgb(base, scheme), shift + step * (p.hueInvert === true ? count - 1 - k : k));
          const swatch = document.createElement('span');
          swatch.style.background = toHex(rgb);
          return swatch;
        }),
      );
    };
    const slider = (label: string, value: number, min: number, max: number, track: string, input: (value: number) => void, commit: (value: number) => void) => {
      const row = document.createElement('label');
      row.className = 'ins-hue-row';
      const range = Object.assign(document.createElement('input'), { type: 'range', min: String(min), max: String(max), step: '1', value: String(value) });
      range.style.background = track;
      const number = Object.assign(document.createElement('input'), { type: 'number', min: String(min * 2), max: String(max * 2), step: '5', value: String(value) });
      range.addEventListener('input', () => {
        number.value = range.value;
        input(Number(range.value));
        drawPreview();
      });
      range.addEventListener('change', () => commit(Number(range.value)));
      // (picked a moment ago: the wheel turns it too)
      wheelSlider(
        range,
        `hue:${label}`,
        (next) => {
          number.value = String(next);
          input(next);
          drawPreview();
        },
        commit,
        5,
      );
      number.addEventListener('change', () => {
        const next = Number(number.value);
        if (!Number.isFinite(next)) return;
        input(next);
        commit(next);
      });
      row.append(Object.assign(document.createElement('span'), { textContent: label }), range, number);
      return row;
    };
    // (the track: the hues the base colour goes through as the slider moves)
    const baseHue = rgbHue(resolveRgb(p.color, scheme));
    const hues = (from: number, to: number) => `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, k) => `hsl(${String(baseHue + from + ((to - from) * k) / 12)} 85% 55%)`).join(', ')})`;
    box.append(
      name,
      slider('Shift, °', shift, -180, 180, hues(-180, 180), (value) => (shift = value), (value) => change((params) => (params.hueShift = value))),
      slider('Each next one, °', step, -60, 60, hues(-60, 60), (value) => (step = value), (value) => change((params) => (params.hueStep = value))),
      preview,
    );
    // (the base colour on the first item, or on the last)
    const invert = document.createElement('button');
    invert.type = 'button';
    invert.className = `ins-hue-invert${p.hueInvert === true ? ' active' : ''}`;
    invert.textContent = p.hueInvert === true ? '⇄ Base colour at the end' : '⇄ Base colour at the start';
    invert.title = 'Flip the shift: the base colour on the last item (flash) instead of the first';
    invert.addEventListener('click', () =>
      change((params) => {
        if (params.hueInvert === true) delete params.hueInvert;
        else params.hueInvert = true;
      }),
    );
    box.append(invert);
    drawPreview();
    return box;
  }

  private section(label: string, content: HTMLElement) {
    const wrap = document.createElement('div');
    wrap.className = 'ins-section';
    const name = document.createElement('div');
    name.className = 'ins-label';
    name.textContent = label;
    wrap.append(name, content);
    return wrap;
  }

  private buttons<T extends string>(options: [T, string, string][], current: T, pick: (value: T) => void) {
    const row = document.createElement('div');
    row.className = 'ins-buttons';
    // (the starts and ends: drawn as the light goes, their names in the tooltip)
    const icons = options === (START_MODES as unknown) ? 'start' : options === (END_MODES as unknown) ? 'end' : null;
    for (const [value, label, title] of options) {
      const button = document.createElement('button');
      const icon = icons === null ? undefined : MODE_ICONS[`${icons}:${value}`];
      if (icon === undefined) {
        button.textContent = label;
        button.title = title;
      } else {
        button.classList.add('icon-button');
        button.append(modeIcon(icon));
        button.title = `${label} — ${title}`;
      }
      if (value === current) button.classList.add('active');
      button.addEventListener('click', () => pick(value));
      row.append(button);
    }
    return row;
  }

  /** The scheme's colours (the boost's when the boost is on at `at` — what the game shows then), a
   *  colour of its own, the brightness. */
  private colorPicker(color: ClipColor, change: (color: ClipColor) => void, at: number) {
    const wrap = document.createElement('div');
    wrap.className = 'ins-color';
    const colors = this.editor.preview.colors;
    const boosted = this.editor.boostAt(at);
    const refs: [ClipColor['ref'], string, Rgb][] = boosted
      ? [
          ['left', 'Left (boost)', [...colors.environmentLeftBoost]],
          ['right', 'Right (boost)', [...colors.environmentRightBoost]],
          ['white', 'White (boost)', [...colors.environmentWhiteBoost]],
        ]
      : [
          ['left', 'Left', [...colors.environmentLeft]],
          ['right', 'Right', [...colors.environmentRight]],
          ['white', 'White', [...colors.environmentWhite]],
        ];
    for (const [ref, label, rgb] of refs) {
      const swatch = document.createElement('button');
      swatch.className = `ins-swatch${color.ref === ref ? ' active' : ''}`;
      swatch.title = `${label} scheme colour`;
      swatch.style.background = toHex(rgb);
      swatch.addEventListener('click', () => change({ ...color, ref, rgb: undefined }));
      wrap.append(swatch);
    }
    if (boosted) {
      const mark = document.createElement('span');
      mark.className = 'ins-boost';
      mark.textContent = '⚡ boost';
      mark.title = 'The color boost is on here: in the game the scheme\'s colors are the boost\'s (a custom Chroma color isn\'t changed by the boost)';
      wrap.append(mark);
    }
    // a colour of one's own: the editor's own pick (square, hues, pipette, the map's palette)
    const shown: Rgb = color.ref === 'custom' ? (color.rgb ?? [1, 1, 1]) : (refs.find(([ref]) => ref === color.ref)?.[2] ?? [1, 1, 1]);
    const custom = document.createElement('button');
    custom.type = 'button';
    custom.title = 'Own colour (Chroma): square, hues, eyedropper, the map\'s palette';
    custom.className = `ins-custom${color.ref === 'custom' ? ' active' : ''}`;
    custom.style.background = color.ref === 'custom' ? toHex(shown) : 'conic-gradient(#f44, #fd4, #4f6, #4df, #46f, #f4d, #f44)';
    const pickOptions = {
      palette: () => this.editor.palette(),
      setPalette: (colors: Rgb[]) => this.editor.setPalette(colors),
    };
    custom.addEventListener('click', () => openColorPick(custom, shown, { ...pickOptions, apply: (rgb) => change({ ...color, ref: 'custom', rgb }) }));
    wrap.append(custom);
    const dropper = document.createElement('button');
    dropper.type = 'button';
    dropper.className = 'ins-dropper';
    dropper.textContent = '💧';
    dropper.title = 'Eyedropper: a colour from anywhere on the screen (Esc — cancel)';
    dropper.addEventListener('click', () => {
      void pickFromScreen().then((rgb) => {
        if (rgb !== null) change({ ...color, ref: 'custom', rgb });
      });
    });
    wrap.append(dropper);
    // the map's palette: a click puts the colour on; ＋ keeps this one in it
    const palette = document.createElement('div');
    palette.className = 'ins-palette';
    for (const rgb of this.editor.palette()) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `ins-chip${color.ref === 'custom' && toHex(color.rgb ?? [1, 1, 1]) === toHex(rgb) ? ' active' : ''}`;
      chip.style.background = toHex(rgb);
      chip.title = `${toHex(rgb).toUpperCase()} — from the map's palette. Right-click — remove`;
      chip.addEventListener('click', () => change({ ...color, ref: 'custom', rgb: [...rgb] }));
      chip.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this.editor.setPalette(this.editor.palette().filter((item) => item !== rgb));
      });
      palette.append(chip);
    }
    const keep = document.createElement('button');
    keep.type = 'button';
    keep.className = 'ins-chip ins-keep';
    keep.textContent = '＋';
    keep.title = 'Keep this colour in the map\'s palette';
    keep.addEventListener('click', () => {
      const list = this.editor.palette();
      if (!list.some((item) => toHex(item) === toHex(shown))) this.editor.setPalette([...list, [...shown]]);
    });
    palette.append(keep);
    const brightness = document.createElement('input');
    brightness.type = 'range';
    brightness.min = '0';
    brightness.max = '2';
    brightness.step = '0.05';
    brightness.value = String(color.brightness);
    brightness.title = 'Brightness';
    const value = document.createElement('span');
    value.className = 'ins-value';
    value.textContent = color.brightness.toFixed(2);
    brightness.addEventListener('input', () => (value.textContent = Number(brightness.value).toFixed(2)));
    brightness.addEventListener('change', () => change({ ...color, brightness: Number(brightness.value) }));
    const line = document.createElement('div');
    line.className = 'ins-bright';
    line.append(brightness, value);
    const box = document.createElement('div');
    box.append(wrap, palette, line);
    return box;
  }

  /** A number on a drum (a number can be typed in too): `step` apart, from `min` (0). */
  private drumField(label: string, value: number, step: number, options: { min?: number } | ((value: number) => void), change?: (value: number) => void) {
    const then = typeof options === 'function' ? options : change!;
    const min = typeof options === 'function' ? 0 : (options.min ?? 0);
    const wrap = document.createElement('div');
    wrap.className = 'ins-drum';
    const isBeats = step < 1;
    wrap.append(Object.assign(document.createElement('span'), { textContent: label }), numberDrum(label, value, then, { step: step > 0 ? step : 0.25, min, ...(isBeats ? { beats: true } : { digits: 4 }) }));
    return wrap;
  }

  private numberField(label: string, value: number, step: number, change: (value: number) => void) {
    const wrap = document.createElement('label');
    wrap.className = 'ins-number';
    const input = document.createElement('input');
    input.type = 'number';
    input.step = String(step);
    input.value = String(Math.round(value * 10000) / 10000);
    input.addEventListener('change', () => {
      const number = Number(input.value);
      if (Number.isFinite(number)) change(number);
    });
    // (Enter: done — the keys go back to the editor)
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') input.blur();
    });
    wrap.append(label, input);
    return wrap;
  }
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

function note(text: string) {
  return Object.assign(document.createElement('div'), { className: 'gls-note', textContent: text });
}
