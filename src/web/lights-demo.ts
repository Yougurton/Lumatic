// SPDX-License-Identifier: GPL-2.0-only
import { Preview, type LightInfo } from '../editor/preview';
import {
  bakeLights,
  resolveRgb,
  shiftHue,
  type OutEvent,
  type SchemeColors,
} from '../editor/bake';
import {
  EFFECTS,
  type EffectCard,
} from '../editor/effect-cards';
import {
  defaultParams,
  generateEffect,
  type Direction,
  type Effect,
  type EffectItem,
  type EffectParams,
} from '../editor/effects';
import { tr } from '../editor/i18n';
import { lightGroupName, setEnvironmentTracks } from '../editor/names';
import { drawEffectSketch } from '../editor/library';
import { drum, GRIDS, gridSelect, numberDrum } from '../editor/grids';
import {
  drawTimelineEffectChild,
  timelineClipColor,
} from '../editor/timeline-effect-clips';
import {
  groupLights,
  lightKey,
  type ClipColor,
  type GroupItem,
  type LightClip,
  type LightGroup,
  type LightRef,
  type Rgb as ModelRgb,
} from '../editor/model';
import {
  newPose,
  newZoomBlock,
  poseRingEvents,
  poseZoomEvents,
  type RingBlock,
  type RingSystemInfo,
  type ZoomSystemInfo,
} from '../editor/rings';
import type { InfoColorScheme } from '../engine/core/beatmap/info';
import { ringTickSeconds } from '../engine/core/lighting/ring-motion';
import { setMaxRenderFrameRate } from '../engine/renderer/render-frame-pacing';
import {
  DEFAULT_COLORS,
  type Rgb as EngineRgb,
} from '../engine/core/colors';

const BPM = 120;
const SECONDS_PER_BEAT = 60 / BPM;
const LOOP_BEATS = 8;
const RING_EVENT_TYPE = 8;
const ZOOM_EVENT_TYPE = 9;
const ROOT_GROUP_ID = 'landing-ring-lights';
const EFFECT_ID = 'landing-effect';

type DemoEffect = 'wave' | 'vibrato' | 'fill' | 'flicker';
type TemplateMode = 'rings' | 'lines';
type SideMode = 'both' | 'left' | 'right';

interface HueControls {
  hue: number;
  eachNext: number;
}

interface WaveControls extends HueControls {
  direction: Direction;
  pulse: number;
  repeats: number;
}

interface VibratoControls extends HueControls {
  rate: number;
  depth: number;
  lag: number;
  waveIn: boolean;
  waveOut: boolean;
}

interface FillControls extends HueControls {
  direction: Direction;
  pulse: number;
  repeats: number;
  fadeOut: number;
}

interface FlickerControls extends HueControls {
  rate: number;
  density: number;
  duty: number;
}

interface DemoState {
  effect: DemoEffect;
  template: TemplateMode;
  side: SideMode;
  wave: WaveControls;
  vibrato: VibratoControls;
  fill: FillControls;
  flicker: FlickerControls;
  zoom: number;
  angle: number;
  step: number;
}

interface CardSpec {
  id: DemoEffect;
  name: string;
}

const CARDS: readonly CardSpec[] = [
  { id: 'wave', name: 'Wave' },
  { id: 'vibrato', name: 'Vibrato' },
  { id: 'fill', name: 'Fill' },
  { id: 'flicker', name: 'Flicker' },
];

const EFFECT_NAMES: Record<DemoEffect, string> = {
  wave: 'Wave',
  vibrato: 'Vibrato',
  fill: 'Fill',
  flicker: 'Flicker',
};

function findEffectCard(name: string): EffectCard {
  const card = EFFECTS.find((candidate) => candidate.name === name);
  if (card === undefined) {
    throw new Error(`Effect card not found: ${name}`);
  }
  return card;
}

const SKETCH_CARDS: Record<DemoEffect, EffectCard> = {
  wave: findEffectCard('Wave'),
  vibrato: findEffectCard('Vibrato'),
  fill: findEffectCard('Fill'),
  flicker: findEffectCard('Flicker'),
};

const toModelRgb = (color: EngineRgb): ModelRgb => [
  color[0],
  color[1],
  color[2],
];

const SCHEME: SchemeColors = {
  left: toModelRgb(DEFAULT_COLORS.environmentLeft),
  right: toModelRgb(DEFAULT_COLORS.environmentRight),
  white: toModelRgb(DEFAULT_COLORS.environmentWhite),
};

const PREVIEW_COLOR_SCHEME: InfoColorScheme = {
  name: 'Beat Saber default',
  overrideNotes: false,
  leftNote: DEFAULT_COLORS.leftNote,
  rightNote: DEFAULT_COLORS.rightNote,
  obstacle: DEFAULT_COLORS.obstacle,
  overrideLights: true,
  supportsEnvironmentColorBoost: true,
  environmentLeft: DEFAULT_COLORS.environmentLeft,
  environmentRight: DEFAULT_COLORS.environmentRight,
  environmentWhite: DEFAULT_COLORS.environmentWhite,
  environmentLeftBoost: DEFAULT_COLORS.environmentLeftBoost,
  environmentRightBoost: DEFAULT_COLORS.environmentRightBoost,
  environmentWhiteBoost: DEFAULT_COLORS.environmentWhiteBoost,
};

const mounted = new WeakSet<HTMLElement>();
let controlSerial = 0;

function initialState(): DemoState {
  return {
    effect: 'wave',
    template: 'lines',
    side: 'both',
    wave: {
      direction: 'forward',
      pulse: 1,
      repeats: 2,
      hue: 0,
      eachNext: -5,
    },
    vibrato: {
      rate: 0.5,
      depth: 0.65,
      lag: 0.15,
      waveIn: true,
      waveOut: true,
      hue: 0,
      eachNext: 0,
    },
    fill: {
      direction: 'forward',
      pulse: 2,
      repeats: 1,
      fadeOut: 1,
      hue: 0,
      eachNext: 0,
    },
    flicker: {
      // (gentle on purpose: sparse blinks; duty 100% — a blink stays lit for
      // its full slot instead of strobing within it)
      rate: 0.25,
      density: 0.15,
      duty: 1,
      hue: 0,
      eachNext: 0,
    },
    zoom: -3,
    angle: 0,
    step: 15,
  };
}

function required<T extends Element>(
  root: ParentNode,
  selector: string,
): T {
  const found = root.querySelector<T>(selector);
  if (found === null) {
    throw new Error(`Lights demo element not found: ${selector}`);
  }
  return found;
}

function setControlsDisabled(container: HTMLElement, disabled: boolean) {
  const controls = container.querySelectorAll<
    HTMLButtonElement | HTMLInputElement | HTMLSelectElement
  >('button, input, select');
  for (const control of controls) control.disabled = disabled;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function paintRange(input: HTMLInputElement) {
  const min = Number(input.min);
  const max = Number(input.max);
  const range = Math.max(1e-9, max - min);
  const fill = Math.min(
    100,
    Math.max(0, ((input.valueAsNumber - min) / range) * 100),
  );
  input.style.setProperty('--lights-demo-fill', `${fill}%`);
}

function addSlider(
  parent: HTMLElement,
  labelText: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: (value: number) => string,
  onInput: (value: number) => void,
): HTMLInputElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'lights-demo-field';

  const header = document.createElement('div');
  header.className = 'lights-demo-field-header';

  const input = document.createElement('input');
  input.type = 'range';
  input.id = `lights-demo-control-${controlSerial++}`;
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);

  const label = document.createElement('label');
  label.htmlFor = input.id;
  label.textContent = tr(labelText);

  const output = document.createElement('output');
  output.setAttribute('for', input.id);
  output.value = format(value);

  header.append(label, output);
  wrapper.append(header, input);
  parent.append(wrapper);
  paintRange(input);

  input.addEventListener('input', () => {
    const next = input.valueAsNumber;
    if (!Number.isFinite(next)) return;
    output.value = format(next);
    paintRange(input);
    onInput(next);
  });

  return input;
}

function addSelect<T extends string>(
  parent: HTMLElement,
  labelText: string,
  options: readonly { value: T; label: string }[],
  value: T,
  onChange: (value: T) => void,
): HTMLSelectElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'lights-demo-field lights-demo-field-select';

  const label = document.createElement('label');
  const select = document.createElement('select');
  select.id = `lights-demo-control-${controlSerial++}`;
  label.htmlFor = select.id;
  label.textContent = tr(labelText);

  for (const option of options) {
    const element = document.createElement('option');
    element.value = option.value;
    element.textContent = tr(option.label);
    select.append(element);
  }
  select.value = value;

  select.addEventListener('change', () => {
    const selected = options.find(
      (option) => option.value === select.value,
    );
    if (selected !== undefined) onChange(selected.value);
  });

  wrapper.append(label, select);
  parent.append(wrapper);
  return select;
}

/** A named editor drum (the drum itself displays its current value). */
function addDrumField(
  parent: HTMLElement,
  labelText: string,
  control: HTMLElement,
): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'lights-demo-field lights-demo-field-drum';
  const header = document.createElement('div');
  header.className = 'lights-demo-field-header';
  const label = document.createElement('span');
  label.className = 'lights-demo-field-label';
  label.textContent = tr(labelText);
  header.append(label);
  wrapper.append(header, control);
  control.setAttribute('aria-label', tr(labelText));
  parent.append(wrapper);
  return control;
}

function addCheckbox(
  parent: HTMLElement,
  labelText: string,
  value: boolean,
  onChange: (value: boolean) => void,
): HTMLInputElement {
  const label = document.createElement('label');
  label.className = 'lights-demo-toggle';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = value;
  const text = document.createElement('span');
  text.textContent = tr(labelText);
  label.append(input, text);
  parent.append(label);
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}

/** The editor's direction arrows; Fill omits ping-pong just as its inspector does. */
function directionButtons(
  current: Direction,
  onChange: (value: Direction) => void,
  allowPingPong: boolean,
): HTMLElement {
  const directions: [Direction, string, string][] = [
    ['forward', '→', 'In order'],
    ['backward', '←', 'In reverse order'],
    ['pingpong', '⇄', 'There and back'],
    ['outward', '↔', 'From the center'],
    ['inward', '→←', 'To the center'],
  ];
  const row = document.createElement('div');
  row.className = 'lights-demo-directions';
  for (const [value, mark, hint] of directions) {
    if (value === 'pingpong' && !allowPingPong) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = mark;
    button.title = tr(hint);
    button.dataset.direction = value;
    button.setAttribute('aria-label', tr(hint));
    button.classList.toggle('is-selected', current === value);
    button.setAttribute('aria-pressed', String(current === value));
    button.addEventListener('click', () => onChange(value));
    row.append(button);
  }
  return row;
}

/** A flash interval from four beats down to 1/32, without the 1/64 grid step. */
function flickerRateDrum(
  value: number,
  onChange: (value: number) => void,
): HTMLElement {
  const options: [number, string][] = [
    [4, '4'] as [number, string],
    [2, '2'] as [number, string],
    ...GRIDS.filter(([beats]) => beats >= 1 / 32 && beats > 0),
  ].sort((a, b) => b[0] - a[0]);
  if (!options.some(([beats]) => Math.abs(beats - value) < 1e-9)) {
    options.push([value, formatNumber(value)]);
    options.sort((a, b) => b[0] - a[0]);
  }
  return drum({
    key: 'lights-demo-flicker-rate',
    count: options.length,
    label: (index) => options[index]![1],
    initial: options.findIndex(([beats]) => Math.abs(beats - value) < 1e-9),
    change: (index) => onChange(options[index]![0]),
  });
}

/** Clockwise from the top, matching the editor's ring-template ordering. */
function angleOf(dx: number, dy: number): number {
  const angle = Math.atan2(Math.abs(dx) < 1e-4 ? 0 : dx, dy);
  return angle < -1e-6 ? angle + Math.PI * 2 : Math.max(0, angle);
}

/**
 * A standalone port of Editor.ringPreset: rings nearest-first, or one subgroup
 * per lamp in line order. The caller can restrict those lamps by their side.
 */
function makeRingTemplate(
  allLights: readonly LightInfo[],
  type: number,
  mode: TemplateMode,
): { group: LightGroup; lineSides: Map<string, 'left' | 'right'> } {
  const onRings = allLights.filter(
    (light) => light.type === type && light.ring !== null,
  );
  const meanZ =
    allLights.reduce((sum, light) => sum + light.position[2], 0) /
    Math.max(1, allLights.length);
  const forward = meanZ < 0 ? -1 : 1;

  const rings = new Map<string, LightInfo[]>();
  for (const light of onRings) {
    const ring = light.ring;
    if (ring === null) continue;
    const key = `${ring.group}:${ring.index}`;
    rings.set(key, [...(rings.get(key) ?? []), light]);
  }

  const ordered = [...rings.values()]
    .map((lights) => {
      const first = lights[0]!;
      const cx =
        lights.reduce((sum, light) => sum + light.position[0], 0) /
        lights.length;
      const cy =
        lights.reduce((sum, light) => sum + light.position[1], 0) /
        lights.length;
      const z =
        lights.reduce(
          (sum, light) => sum + light.position[2] * forward,
          0,
        ) / lights.length;
      const index = first.ring!.group * 1000 + first.ring!.index;
      const round = lights
        .map((light) => ({
          light,
          angle: angleOf(
            light.position[0] - cx,
            light.position[1] - cy,
          ),
        }))
        .sort(
          (a, b) =>
            a.angle - b.angle || a.light.lightId - b.light.lightId,
        )
        .map((entry) => entry.light);
      return { z, index, round, cx };
    })
    .sort((a, b) => a.index - b.index || a.z - b.z);

        const lineSides = new Map<string, 'left' | 'right'>();
  const ref = (light: LightInfo): LightRef => ({
    kind: 'light',
    type: light.type,
    id: light.lightId,
  });

  let items: GroupItem[];
  if (mode === 'rings') {
    items = ordered.map((ring, index) => ({
      kind: 'group',
      id: `landing-ring-${index}`,
      name: `Ring ${index + 1}`,
      items: ring.round.map(ref),
    }));
  } else {
    // (one line per lamp: every light ID becomes its own subgroup, so the
    // baked events actually address individual lights, not a whole side)
    items = [];
    const count = Math.max(0, ...ordered.map((ring) => ring.round.length));
    for (let position = 0; position < count; position++) {
      for (const [ringIndex, ring] of ordered.entries()) {
        const light = ring.round[position];
        if (light === undefined) continue;
        const id = `landing-line-${position}-${ringIndex}`;
        lineSides.set(id, light.position[0] < 0 ? 'left' : 'right');
        items.push({
          kind: 'group',
          id,
          name: `Line ${position + 1}.${ringIndex + 1}`,
          items: [ref(light)],
        });
      }
    }
  }

  return {
    group: {
      kind: 'group',
      id: ROOT_GROUP_ID,
      name: 'Ring lights',
      items,
    },
    lineSides,
  };
}

function effectFor(
  state: DemoState,
  type: number,
  root: LightGroup,
): Effect {
  const color: ClipColor = { ref: 'left', brightness: 1 };
  let params: EffectParams = defaultParams(color);

  switch (state.effect) {
    case 'wave':
      params = {
        ...params,
        direction: state.wave.direction,
        pulse: state.wave.pulse,
        repeats: state.wave.repeats,
        // (the game's own 1.5 s fade keeps a short flash from becoming a
        // hard on/off blink: pulse spaces the wave, the fade carries its tail)
        startMode: 'fade',
        endMode: 'fade',
        // (no built-in second-colour gradient: at HUE 0 every item keeps the
        // base colour, so Shift and Each next one start from a neutral state)
        color2: null,
        hsv: false,
      };
      break;
    case 'vibrato':
      params = {
        ...params,
        shape: 'steady',
        wobble: 'vibrato',
        tremor: state.vibrato.depth,
        rate: state.vibrato.rate,
        vibratoLag: state.vibrato.lag,
        vibratoIn: state.vibrato.waveIn ? 1 : 0,
        vibratoOut: state.vibrato.waveOut ? 1 : 0,
        pattern: 'alternate',
        startMode: 'on',
        endMode: 'off',
      };
      break;
    case 'fill':
      params = {
        ...params,
        direction: state.fill.direction,
        pulse: state.fill.pulse,
        repeats: state.fill.repeats,
        startMode: 'on',
        endMode: 'fade',
        fadeOut: state.fill.fadeOut,
      };
      break;
    case 'flicker':
      params = {
        ...params,
        rate: state.flicker.rate,
        density: state.flicker.density,
        duty: state.flicker.duty,
        startMode: 'on',
        endMode: 'off',
      };
      break;
  }

  return {
    id: EFFECT_ID,
    name: EFFECT_NAMES[state.effect],
    kind:
      state.effect === 'vibrato'
        ? 'fire'
        : state.effect === 'flicker'
          ? 'twinkle'
          : state.effect,
    target: root.id,
    type,
    ids: null,
    start: 0,
    end: LOOP_BEATS,
    layer: 1,
    params,
  };
}

function shiftedColor(
  color: ClipColor,
  degrees: number,
): ClipColor {
  if (degrees === 0) return { ...color };
  const rgb = shiftHue(resolveRgb(color, SCHEME), degrees);
  return {
    ref: 'custom',
    rgb: [rgb[0], rgb[1], rgb[2]],
    brightness: color.brightness,
  };
}

function itemLightKeys(item: GroupItem): ReadonlySet<string> {
  const lights = item.kind === 'group' ? groupLights(item) : [item];
  return new Set(
    lights.map((light) => lightKey(light.type, light.id)),
  );
}

/**
 * Resolve a generated clip to its root item. Subgroup clips have ids:null and
 * identify their item through target; direct-light clips use their IDs.
 * Whole-target or otherwise multi-item clips use the first matching item.
 */
function clipItemIndex(
  clip: LightClip,
  root: LightGroup,
  itemLights: readonly ReadonlySet<string>[],
): number {
  if (clip.target !== undefined) {
    const targetIndex = root.items.findIndex(
      (item) => item.kind === 'group' && item.id === clip.target,
    );
    if (targetIndex >= 0) return targetIndex;
  }

  const ids = clip.ids;
  if (ids === null) return 0;

  const matched = itemLights.findIndex((lights) =>
    ids.some((id) => lights.has(lightKey(clip.type, id))),
  );
  if (matched >= 0) return matched;

  if (
    clip.slot !== undefined &&
    clip.slot >= 0 &&
    clip.slot < root.items.length
  ) {
    return clip.slot;
  }
  return 0;
}

function applyEffectHue(
  generated: readonly LightClip[],
  root: LightGroup,
  hue: number,
  eachNext: number,
): { clips: LightClip[]; clipItems: number[] } {
  const itemLights = root.items.map(itemLightKeys);
  const clipItems = generated.map((clip) =>
    clipItemIndex(clip, root, itemLights),
  );

  const clips = generated.map((clip, index) => {
    const degrees = hue + clipItems[index]! * eachNext;
    return {
      ...clip,
      color: shiftedColor(clip.color, degrees),
      endColor:
        clip.endColor === null
          ? null
          : shiftedColor(clip.endColor, degrees),
    };
  });

  return { clips, clipItems };
}

function cssRgb(color: ModelRgb): string {
  const channels = color.map((channel) =>
    Math.round(Math.min(1, Math.max(0, channel)) * 255),
  );
  return `rgb(${channels.join(',')})`;
}

function withoutGroup(
  events: readonly (OutEvent & { group: string })[],
): OutEvent[] {
  return events.map(({ group: _group, ...event }) => event);
}

export async function mountLightsDemo(
  container: HTMLElement,
): Promise<void> {
  if (mounted.has(container)) return;
  mounted.add(container);

  const canvas = container.querySelector<HTMLCanvasElement>(
    '[data-demo-canvas]',
  );
  const status = container.querySelector<HTMLElement>(
    '[data-demo-status]',
  );
  if (canvas === null || status === null) {
    container.textContent = tr(
      'The live preview needs WebGL and the Timbaland environment. Please try a browser with 3D acceleration.',
    );
    return;
  }

  const showError = (message: string) => {
    canvas.hidden = true;
    status.hidden = false;
    status.textContent = message;
    container.classList.add('is-unavailable');
    container.setAttribute('aria-busy', 'false');
    setControlsDisabled(container, true);
  };

  let preview: Preview | null = null;

  try {
    const state = initialState();
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;

    // Cap website sandbox to 45 FPS and 0.85x CSS resolution so 120Hz 3K laptops stay cool and quiet
    setMaxRenderFrameRate(45);
    preview = new Preview(canvas, {
      mirrorQuality: 'none',
      screenDisplacement: false,
      renderScale: Math.min(0.85, 0.85 / Math.max(1, window.devicePixelRatio || 1)),
    });
    preview.setActive(true);
    preview.view.setFreeCamera({
      position: [0, 1.7, 4],
      yaw: 0,
      pitch: -0.01,
    });
    preview.view.setHorizontalFov(72);

    const loaded = await preview.setEnvironment('TimbalandEnvironment');
    if (!loaded) throw new Error('Timbaland environment failed to load');
    // (the track names: without them lightGroupName can't tell the groups apart)
    setEnvironmentTracks(preview.environmentData()?.eventTracks);

    preview.setTiming(BPM, [], PREVIEW_COLOR_SCHEME);
    preview.setNoodle(null);
    preview.setObjects(null);
    preview.setHighlight(null);

    const lightInfo = preview.lights();
    // (Timbaland: the ring lights are the "Internal Ring Lights" track — the lights
    // inside the rotating rings; the perpendicular external ring lasers are a
    // different group the earlier heuristic kept picking by mistake)
    const uniqueTypes = [...new Set(lightInfo.map((light) => light.type))];
    const ringType =
      uniqueTypes.find((type) => lightGroupName(type) === 'Internal Ring Lights') ??
      uniqueTypes.find((type) => lightGroupName(type).toLowerCase().includes('ring light')) ??
      uniqueTypes.find((type) => lightInfo.filter((light) => light.type === type && light.ring !== null).length > 0);
    container.dataset.demoGroup = ringType === undefined ? '?' : lightGroupName(ringType);

    if (ringType === undefined) {
      preview.setActive(false);
      showError(
        tr('This environment has no ring lights to preview.'),
      );
      return;
    }

    const lightsByType = new Map<number, number[]>();
    for (const light of lightInfo) {
      const ids = lightsByType.get(light.type) ?? [];
      ids.push(light.lightId);
      lightsByType.set(light.type, ids);
    }
    for (const ids of lightsByType.values()) {
      ids.sort((a, b) => a - b);
    }

    const systems = preview.ringSystems();
    const ringSystems = systems.flatMap(
      (system): RingSystemInfo[] =>
        system.rotation === undefined
          ? []
          : [
              {
                name: system.name,
                rings: system.rings,
                rotation: system.rotation,
                seed: system.seed,
                ringIds: system.ringIds,
              },
            ],
    );
    const zoomSystems = systems.flatMap(
      (system): ZoomSystemInfo[] => {
        const position = system.position;
        if (position === undefined) return [];
        const initial = position.initialPositions;
        return [
          {
            name: system.name,
            rings: system.rings,
            position,
            initialStep:
              initial.length > 1
                ? Math.abs(initial[1]! - initial[0]!)
                : (position.minPositionStep +
                    position.maxPositionStep) /
                  2,
          },
        ];
      },
    );

    const template = makeRingTemplate(
      lightInfo,
      ringType,
      state.template,
    );
    let root: LightGroup = template.group;
    let lineSides: Map<string, 'left' | 'right'> = template.lineSides;
    // (which of the root's items the effect covers, by the chosen side; empty:
    // everything)
    const sideFilter = (): ReadonlySet<string> => {
      if (state.template !== 'lines' || state.side === 'both') return new Set();
      const ids = new Set<string>();
      for (const item of root.items) {
        const key = String(item.id);
        if (lineSides.get(key) !== state.side) continue;
        ids.add(key);
      }
      return ids;
    };
    let effectEvents: OutEvent[] = [];
    let ringEvents: OutEvent[] = [];
    let publishedLoop = -1;
    let lastClips: LightClip[] = [];
    let lastClipItems: number[] = [];
    let effectsDirty = true;
    let ringsDirty = true;
    let huePreview: HTMLDivElement | null = null;

    const paramsHost = required<HTMLElement>(
      container,
      '[data-demo-params]',
    );
    const hueHost = required<HTMLElement>(
      container,
      '[data-demo-hue]',
    );
    const effectsHost = required<HTMLElement>(
      container,
      '[data-demo-effects]',
    );
    const effectName = required<HTMLElement>(
      container,
      '[data-demo-effect-name]',
    );
    const timelineName = required<HTMLElement>(
      container,
      '[data-demo-timeline-name]',
    );
    const timelineBlock = required<HTMLElement>(
      container,
      '[data-demo-block]',
    );
    const timelineBlockName = required<HTMLElement>(
      container,
      '[data-demo-block-name]',
    );
    const timelineSketch = required<HTMLCanvasElement>(
      container,
      '[data-demo-timeline-sketch]',
    );
    const playhead = required<HTMLElement>(
      container,
      '[data-demo-playhead]',
    );
    const playButton = required<HTMLButtonElement>(
      container,
      '[data-demo-play]',
    );
    const makeRingEvents = (): OutEvent[] => {
      const out: OutEvent[] = [];
      // (the environment's startup turn reaches ring i on tick i+1 and wins
      // a same-tick tie. End our eased pose after that whole startup wave:
      // 0.625 beats alone ended on the last ring's startup tick and was lost)
      const startupBeats =
        (Math.max(0, ...ringSystems.map((system) => system.rings)) *
          ringTickSeconds()) /
        SECONDS_PER_BEAT;
      const poseDuration = startupBeats + 0.625;

      // (one event per system: a pose is an absolute angle, while ring events
      // store a delta from each system's own base. One unfiltered event would
      // apply the first system's delta to every ring and skew the others)
      for (const [index, system] of ringSystems.entries()) {
        const turn: RingBlock = {
          id: `landing-ring-turn-${index}`,
          name: 'Ring poses',
          system: ringSystems.length > 1 ? system.name : '',
          mode: 'event',
          start: 0,
          end: LOOP_BEATS,
          poses: [
            newPose(0, {
              shape: state.step === 0 ? 'same' : 'spiral',
              angle: state.angle,
              step: state.step,
              duration: poseDuration,
              easing: 'easeInOutQuad',
              eventEasing: 'easeInOutQuad',
            }),
          ],
        };
        out.push(
          ...withoutGroup(
            poseRingEvents(
              [turn],
              [],
              ringSystems,
              RING_EVENT_TYPE,
              (beat) => beat,
              SECONDS_PER_BEAT,
            ),
          ),
        );
      }

      if (zoomSystems.length > 0) {
        // (likewise, one spacing event at the start holds for the whole loop)
        const zoom = newZoomBlock(
          zoomSystems[0],
          0,
          LOOP_BEATS,
          // (the spacing applies to every zoom system too)
          '',
        );
        const pose = zoom.poses[0];
        if (pose !== undefined) {
          pose.duration = poseDuration;
          pose.easing = 'easeInOutQuad';
          pose.eventEasing = 'easeInOutQuad';
          pose.step = state.zoom;
        }
        out.push(
          ...withoutGroup(
            poseZoomEvents(
              [zoom],
              zoomSystems,
              ZOOM_EVENT_TYPE,
              SECONDS_PER_BEAT,
            ),
          ),
        );
      }

      return out;
    };

    const publishEvents = () => {
      const loop = Math.max(0, Math.floor(currentBeat() / LOOP_BEATS));
      if (loop === publishedLoop) return;
      // (the playback beat is monotonic, so the ring event at zero never plays
      // again. Repeat only the light effects; one previous loop keeps their
      // fade tails across the boundary without growing the event list forever)
      const repeated: OutEvent[] = [];
      for (let index = Math.max(0, loop - 1); index <= loop; index++) {
        for (const event of effectEvents) {
          repeated.push({ ...event, beat: event.beat + index * LOOP_BEATS });
        }
      }
      preview!.setEvents(
        [...repeated, ...ringEvents].sort(
          (a, b) => a.beat - b.beat || a.type - b.type,
        ),
      );
      publishedLoop = loop;
    };

    const flushUpdates = () => {
      if (!effectsDirty && !ringsDirty) {
        publishEvents();
        return;
      }

      if (effectsDirty) {
        // (the side selector: when "by lines" picks a side, only that side's
        // lines take part; "both"/"by rings" uses everything)
        const wanted = sideFilter();
        const rootForEffect: LightGroup =
          wanted.size === 0
            ? root
            : {
                ...root,
                items: root.items.filter((item) =>
                  wanted.has(String(item.id)),
                ),
              };
        const items: EffectItem[] = rootForEffect.items.map(
          (item): EffectItem =>
            item.kind === 'group'
              ? { kind: 'group', id: item.id }
              : { kind: 'light', type: item.type, id: item.id },
        );
        const effect = effectFor(state, ringType, rootForEffect);
        // (the editor's Fill has one sweep per effect. The demo's pass count
        // repeats that sweep inside the fixed eight-beat block; each pass gets
        // its own time range, so the shared generator stays unchanged)
        const generated =
          state.effect === 'fill'
            ? Array.from({ length: state.fill.repeats }, (_, pass) => {
                const length = LOOP_BEATS / state.fill.repeats;
                return generateEffect(
                  {
                    ...effect,
                    start: pass * length,
                    end: (pass + 1) * length,
                  },
                  items,
                  SCHEME,
                );
              }).flat()
            : generateEffect(effect, items, SCHEME);
        const controls = state[state.effect];
        const { clips, clipItems } = applyEffectHue(
          generated,
          rootForEffect,
          controls.hue,
          controls.eachNext,
        );
        renderHuePreview(effect, clips, clipItems);
        lastClips = clips;
        lastClipItems = clipItems;
        drawTimelineLanes();
        effectEvents = bakeLights(
          clips,
          lightsByType,
          SCHEME,
          SECONDS_PER_BEAT,
          [root],
        );
      }

      if (ringsDirty) ringEvents = makeRingEvents();

      effectsDirty = false;
      ringsDirty = false;
      // (rebuild the current repetition even when its loop number is unchanged)
      publishedLoop = -1;
      publishEvents();
    };

    const renderHuePreview = (
      effect: Effect,
      clips: readonly LightClip[],
      clipItems: readonly number[],
    ) => {
      const host = huePreview;
      if (host === null) return;

      const controls = state[state.effect];
      const count = root.items.length;
      const sampleCount = Math.min(16, count);
      const swatches: HTMLSpanElement[] = [];

      for (let sample = 0; sample < sampleCount; sample++) {
        const itemIndex =
          sampleCount === 1
            ? 0
            : Math.round(
                (sample * (count - 1)) / (sampleCount - 1),
              );
        const clipIndex = clipItems.findIndex(
          (candidate) => candidate === itemIndex,
        );
        const degrees = controls.hue + itemIndex * controls.eachNext;
        const color =
          clipIndex < 0
            ? shiftedColor(effect.params.color, degrees)
            : clips[clipIndex]!.color;

        const swatch = document.createElement('span');
        swatch.className = 'lights-demo-hue-swatch';
        swatch.style.background = cssRgb(resolveRgb(color, SCHEME));
        swatches.push(swatch);
      }

      host.replaceChildren(...swatches);
    };

    const renderHue = () => {
      const controls = state[state.effect];
      hueHost.replaceChildren();

      const heading = document.createElement('div');
      heading.className =
        'lights-demo-section-label lights-demo-hue-label';
      heading.textContent = tr('Hue');
      hueHost.append(heading);

      const shift = addSlider(
        hueHost,
        'Hue shift, °',
        controls.hue,
        -180,
        180,
        5,
        (value) => `${formatNumber(value)}°`,
        (value) => {
          controls.hue = value;
          effectsDirty = true;
        },
      );
      shift.classList.add('lights-demo-hue-range');

      const eachNext = addSlider(
        hueHost,
        'Each next one, °',
        controls.eachNext,
        -60,
        60,
        1,
        (value) => `${formatNumber(value)}°`,
        (value) => {
          controls.eachNext = value;
          effectsDirty = true;
        },
      );
      eachNext.classList.add('lights-demo-hue-range');

      huePreview = document.createElement('div');
      huePreview.className = 'lights-demo-hue-swatches';
      huePreview.setAttribute('aria-hidden', 'true');
      hueHost.append(huePreview);
    };

    const renderParams = () => {
      paramsHost.replaceChildren();

      switch (state.effect) {
        case 'wave': {
          paramsHost.append(
            directionButtons(
              state.wave.direction,
              (value) => {
                state.wave.direction = value;
                if (value === 'pingpong') {
                  state.wave.repeats = Math.max(2, state.wave.repeats);
                }
                renderParams();
                effectsDirty = true;
              },
              true,
            ),
          );
          addDrumField(
            paramsHost,
            'Each flash lasts, beats',
            gridSelect(state.wave.pulse, (value) => {
              state.wave.pulse = value;
              effectsDirty = true;
            }, [], null, 'lights-demo-wave-pulse'),
          );
          addDrumField(
            paramsHost,
            'How many passes',
            numberDrum(
              'lights-demo-passes',
              state.wave.repeats,
              (value) => {
                state.wave.repeats = Math.max(1, Math.round(value));
                effectsDirty = true;
              },
              { step: 1, min: 1, max: 16 },
            ),
          );
          break;
        }

        case 'vibrato':
          addSlider(
            paramsHost,
            'One sway, beats',
            state.vibrato.rate,
            0.125,
            2,
            0.125,
            formatNumber,
            (value) => {
              state.vibrato.rate = value;
              effectsDirty = true;
            },
          );
          addSlider(
            paramsHost,
            'Vibrato depth',
            state.vibrato.depth,
            0,
            1,
            0.05,
            (value) => `${Math.round(value * 100)}%`,
            (value) => {
              state.vibrato.depth = value;
              effectsDirty = true;
            },
          );
          addSlider(
            paramsHost,
            'Sway offset between neighbouring lamps',
            state.vibrato.lag,
            0,
            1,
            0.05,
            formatNumber,
            (value) => {
              state.vibrato.lag = value;
              effectsDirty = true;
            },
          );
          addCheckbox(paramsHost, 'Wave in', state.vibrato.waveIn, (value) => {
            state.vibrato.waveIn = value;
            effectsDirty = true;
          });
          addCheckbox(paramsHost, 'Wave out', state.vibrato.waveOut, (value) => {
            state.vibrato.waveOut = value;
            effectsDirty = true;
          });
          break;

        case 'fill':
          paramsHost.append(
            directionButtons(
              state.fill.direction,
              (value) => {
                state.fill.direction = value;
                renderParams();
                effectsDirty = true;
              },
              false,
            ),
          );
          addDrumField(
            paramsHost,
            'Fill time, beats',
            numberDrum(
              'lights-demo-fill-time',
              state.fill.pulse,
              (value) => {
                state.fill.pulse = value;
                effectsDirty = true;
              },
              { step: 0.25, min: 0, max: LOOP_BEATS, beats: true },
            ),
          );
          addDrumField(
            paramsHost,
            'Fade out, beats (0 — the whole event)',
            numberDrum(
              'lights-demo-fill-fade',
              state.fill.fadeOut,
              (value) => {
                state.fill.fadeOut = value;
                effectsDirty = true;
              },
              { step: 0.25, min: 0, max: LOOP_BEATS, beats: true },
            ),
          );
          addDrumField(
            paramsHost,
            'How many passes',
            numberDrum(
              'lights-demo-fill-passes',
              state.fill.repeats,
              (value) => {
                state.fill.repeats = Math.max(1, Math.round(value));
                effectsDirty = true;
              },
              { step: 1, min: 1, max: 16 },
            ),
          );
          break;

        case 'flicker': {
          addDrumField(
            paramsHost,
            'A flash every, beats',
            flickerRateDrum(state.flicker.rate, (value) => {
              state.flicker.rate = value;
              effectsDirty = true;
            }),
          );
          addSlider(
            paramsHost,
            'Density',
            state.flicker.density,
            0.05,
            0.5,
            0.05,
            (value) => `${Math.round(value * 100)}%`,
            (value) => {
              state.flicker.density = value;
              effectsDirty = true;
            },
          );
          addSlider(
            paramsHost,
            'Duty',
            state.flicker.duty,
            0.1,
            1,
            0.05,
            (value) => `${Math.round(value * 100)}%`,
            (value) => {
              state.flicker.duty = value;
              effectsDirty = true;
            },
          );
          break;
        }
      }
    };

    const drawTimelineLanes = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(
        1,
        Math.round(timelineBlock.clientWidth * ratio),
      );
      const height = Math.max(
        1,
        Math.round(timelineBlock.clientHeight * ratio),
      );
      if (timelineSketch.width !== width) {
        timelineSketch.width = width;
      }
      if (timelineSketch.height !== height) {
        timelineSketch.height = height;
      }
      const ctx = timelineSketch.getContext('2d');
      if (ctx === null) return;
      ctx.clearRect(0, 0, width, height);

      // (the actual editor effect-child renderer, including its brightness
      // mapping, narrow-column coalescing, and fade gradients)
      const lanes = Math.max(1, root.items.length);
      const laneH = Math.max(1, (height - 4) / lanes);
      const crowded = width < lastClips.length * 1.5;
      const lastColumn = new Map<number, number>();
      const colorCss = (color: ClipColor, alpha = 1) =>
        timelineClipColor(color, SCHEME, alpha);
      for (let index = 0; index < lastClips.length; index += 1) {
        const clip = lastClips[index]!;
        const lane = Math.min(
          lanes - 1,
          lastClipItems[index] ?? 0,
        );
        const x = (clip.start / LOOP_BEATS) * width;
        const w = Math.max(
          1.5,
          ((clip.end - clip.start) / LOOP_BEATS) * width,
        );
        const y = Math.floor(2 + lane * laneH);
        const h = Math.max(
          1.5,
          Math.round(laneH - (laneH > 3 ? 1 : 0)),
        );
        drawTimelineEffectChild(
          ctx,
          clip,
          colorCss,
          x,
          y,
          w,
          h,
          crowded,
          lastColumn,
        );
      }
    };

    const cardButtons = new Map<
      DemoEffect,
      HTMLButtonElement
    >();

    const renderPanel = () => {
      const name = tr(EFFECT_NAMES[state.effect]);
      effectName.textContent = name;
      timelineName.textContent = name;
      timelineBlockName.textContent = name;
      // One complete eight-beat block: no dark tail in the loop.
      timelineBlock.style.width = '100%';
      drawTimelineLanes();
      for (const [id, button] of cardButtons) {
        const selected = id === state.effect;
        button.classList.toggle('is-selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
      renderParams();
      renderHue();
    };

    const cardSketches: {
      canvas: HTMLCanvasElement;
      card: EffectCard;
      hovered: boolean;
      since: number;
    }[] = [];

    for (const card of CARDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lights-demo-card';
      button.dataset.effect = card.id;
      button.setAttribute('aria-pressed', 'false');

      const sketch = document.createElement('canvas');
      sketch.className = 'lights-demo-card-sketch';
      sketch.width = 200;
      sketch.height = 64;
      sketch.setAttribute('aria-hidden', 'true');

      const sketchCard = SKETCH_CARDS[card.id];
      drawEffectSketch(sketch, sketchCard, SCHEME, null);
      // (like the editor's library: the sketch animates only while hovered;
      // focus counts too — keyboard users get the animation as well)
      const sketchEntry = { canvas: sketch, card: sketchCard, hovered: false, since: 0 };
      const animateWhileActive = (active: boolean) => {
        sketchEntry.hovered = active;
        sketchEntry.since = performance.now();
      };
      button.addEventListener('pointerenter', () => animateWhileActive(true));
      button.addEventListener('pointerleave', () => animateWhileActive(false));
      button.addEventListener('focus', () => animateWhileActive(true));
      button.addEventListener('blur', () => animateWhileActive(false));
      cardSketches.push(sketchEntry);

      const name = document.createElement('strong');
      name.textContent = tr(card.name);
      button.append(sketch, name);

      button.addEventListener('click', () => {
        state.effect = card.id;
        renderPanel();
        effectsDirty = true;
      });
      cardButtons.set(card.id, button);
      effectsHost.append(button);
    }

    const templateButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[data-template]',
      ),
    );
    const renderTemplateButtons = () => {
      for (const button of templateButtons) {
        const selected = button.dataset.template === state.template;
        button.classList.toggle('is-selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
      // (the side picker only makes sense for the lines template)
      const sideRow = container.querySelector<HTMLElement>('[data-demo-side]');
      if (sideRow !== null) sideRow.hidden = state.template !== 'lines';
    };

    for (const button of templateButtons) {
      button.addEventListener('click', () => {
        const mode = button.dataset.template;
        if (mode !== 'rings' && mode !== 'lines') return;
        state.template = mode;
        const made = makeRingTemplate(lightInfo, ringType, mode);
        root = made.group;
        lineSides = made.lineSides;
        renderTemplateButtons();
        effectsDirty = true;
      });
    }

    for (const sideButton of container.querySelectorAll<HTMLButtonElement>('[data-side]')) {
      sideButton.addEventListener('click', () => {
        const side = sideButton.dataset.side;
        if (side !== 'both' && side !== 'left' && side !== 'right') return;
        state.side = side;
        for (const other of container.querySelectorAll<HTMLButtonElement>('[data-side]')) {
          const selected = other.dataset.side === side;
          other.classList.toggle('is-selected', selected);
          other.setAttribute('aria-pressed', String(selected));
        }
        effectsDirty = true;
      });
    }

    const ringControls: readonly {
      key: 'zoom' | 'angle' | 'step';
      degrees: boolean;
      step: number;
    }[] = [
      { key: 'zoom', degrees: false, step: 0.25 },
      { key: 'angle', degrees: true, step: 5 },
      { key: 'step', degrees: true, step: 5 },
    ];

    for (const control of ringControls) {
      const output = required<HTMLOutputElement>(
        container,
        `[data-ring-value="${control.key}"]`,
      );
      const host = required<HTMLElement>(
        container,
        `[data-ring-drum="${control.key}"]`,
      );
      const update = (value: number) => {
        if (!Number.isFinite(value)) return;
        state[control.key] = value;
        output.value = control.degrees
          ? `${formatNumber(value)}°`
          : formatNumber(value);
        ringsDirty = true;
      };
      const drum = numberDrum(
        `lights-demo-${control.key}`,
        state[control.key],
        update,
        {
          step: control.step,
          min: control.key === 'zoom' ? -5 : control.key === 'angle' ? -180 : -45,
          max: control.key === 'zoom' ? 0 : control.key === 'angle' ? 180 : 45,
        },
      );
      host.replaceChildren(drum);
      update(state[control.key]);
      ringsDirty = true;
    }
    let playing = !reducedMotion;
    let offscreen = false;
    let frameHandle: number | null = null;
    let frozenBeat = 0;
    let startedAt = performance.now();

    const currentBeat = () => {
      if (!playing || offscreen || document.hidden) return frozenBeat;
      const elapsedBeats =
        ((performance.now() - startedAt) / 1000) /
        SECONDS_PER_BEAT;
      // (monotonic: wrapping here would replay the ring turn at every loop)
      return frozenBeat + elapsedBeats;
    };

    const updatePlayButton = () => {
      const label = playing ? '⏸ Pause' : '▶ Play';
      playButton.textContent = tr(label);
      playButton.setAttribute('aria-pressed', String(playing));
    };

    const anyCardHovered = () => cardSketches.some((s) => s.hovered);
    const shouldRender3D = () => playing && !offscreen && !document.hidden;

    const kickPausedFrame = () => {
      if (shouldRender3D() || offscreen || document.hidden) return;
      flushUpdates();
      preview!.setSuspended(false);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!shouldRender3D()) preview!.setSuspended(true);
        });
      });
    };

    const syncLoop = () => {
      const active3D = shouldRender3D();
      preview!.setSuspended(!active3D);
      const needsTick = active3D || (!offscreen && !document.hidden && (anyCardHovered() || effectsDirty || ringsDirty));
      if (needsTick && frameHandle === null) {
        frameHandle = requestAnimationFrame(tick);
      } else if (!needsTick && frameHandle !== null) {
        cancelAnimationFrame(frameHandle);
        frameHandle = null;
      }
    };

    playButton.addEventListener('click', () => {
      if (playing) {
        frozenBeat = currentBeat();
        playing = false;
      } else {
        startedAt = performance.now();
        playing = true;
      }
      updatePlayButton();
      syncLoop();
    });

    preview.setBeatSource(currentBeat);
    renderPanel();
    renderTemplateButtons();
    updatePlayButton();
    flushUpdates();

    const canResizeObserve = 'ResizeObserver' in window;
    if (canResizeObserve) {
      const observer = new ResizeObserver(() => {
        drawTimelineLanes();
      });
      observer.observe(timelineBlock);
    } else {
      window.addEventListener('resize', drawTimelineLanes);
    }

    const tick = () => {
      frameHandle = null;
      const hadDirty = effectsDirty || ringsDirty;
      flushUpdates();
      if (hadDirty && !shouldRender3D()) kickPausedFrame();

      if (!reducedMotion && !offscreen && !document.hidden) {
        const now = performance.now();
        for (const sketch of cardSketches) {
          if (!sketch.hovered) continue;
          const sketchBeat =
            (now - sketch.since) / 1000 / SECONDS_PER_BEAT;
          drawEffectSketch(
            sketch.canvas,
            sketch.card,
            SCHEME,
            sketchBeat % sketch.card.length,
          );
        }
      }

      const progress = (currentBeat() % LOOP_BEATS) / LOOP_BEATS;
      playhead.style.left = `${progress * 100}%`;
      if (shouldRender3D() || (!offscreen && !document.hidden && anyCardHovered())) {
        frameHandle = requestAnimationFrame(tick);
      }
    };

    // Wake loop when user interacts with controls or hovers cards while paused
    container.addEventListener('click', () => {
      if (effectsDirty || ringsDirty) kickPausedFrame();
    });
    container.addEventListener('input', () => {
      if (effectsDirty || ringsDirty) kickPausedFrame();
    });
    container.addEventListener('pointerenter', () => syncLoop(), true);

    if ('IntersectionObserver' in window) {
      const visObserver = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((entry) => entry.isIntersecting);
          if (visible === !offscreen) return;
          if (!visible && playing) frozenBeat = currentBeat();
          offscreen = !visible;
          if (visible && playing) startedAt = performance.now();
          syncLoop();
        },
        { threshold: 0.01 },
      );
      visObserver.observe(container);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && playing) frozenBeat = currentBeat();
      else if (!document.hidden && playing && !offscreen) startedAt = performance.now();
      syncLoop();
    });
    syncLoop();

    canvas.hidden = false;
    status.hidden = true;
    container.classList.remove('is-unavailable');
    container.setAttribute('aria-busy', 'false');
    setControlsDisabled(container, false);
  } catch {
    preview?.setActive(false);
    showError(
      tr(
        'The live preview needs WebGL and the Timbaland environment. Please try a browser with 3D acceleration.',
      ),
    );
  }
}
