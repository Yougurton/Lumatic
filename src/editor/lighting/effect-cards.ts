// SPDX-License-Identifier: GPL-2.0-only
import type { ClipColor } from '../model';
import { effectNeedsChroma, type EffectKind, type EffectParams } from './effects';

export interface EffectCard {
  name: string;
  hint: string;
  kind: EffectKind;
  /** Beats it lasts when put in with a double click. */
  length: number;
  params: (colors: { main: ClipColor; other: ClipColor }) => Partial<EffectParams>;
}

export const EFFECTS: EffectCard[] = [
  { name: 'GLS group', hint: 'A block like in the Beat Saber editor (Group Lighting System): boxes with filters, spread over time and brightness, its own events, strobe, ring rotation', kind: 'gls', length: 4, params: () => ({}) },
  { name: 'Wave', hint: 'A flash runs over the group\'s items in order', kind: 'wave', length: 4, params: () => ({ direction: 'forward', pulse: 1, startMode: 'flash', endMode: 'fade' }) },
  { name: 'Back and forth', hint: 'A wave goes there and back', kind: 'wave', length: 4, params: () => ({ direction: 'pingpong', repeats: 2, pulse: 0.75, startMode: 'flash', endMode: 'fade' }) },
  { name: 'From the center', hint: 'A wave spreads from the middle to the edges', kind: 'wave', length: 2, params: () => ({ direction: 'outward', pulse: 0.75, startMode: 'flash', endMode: 'fade' }) },
  { name: 'To the center', hint: 'A wave closes in from the edges to the middle', kind: 'wave', length: 2, params: () => ({ direction: 'inward', pulse: 0.75, startMode: 'flash', endMode: 'fade' }) },
  {
    name: 'Rainbow wave',
    hint: 'A wave where each item has its own hue',
    kind: 'wave',
    length: 4,
    params: () => ({ direction: 'forward', pulse: 1.5, startMode: 'on', endMode: 'fade', color: { ref: 'custom', rgb: [1, 0, 0], brightness: 1 }, color2: { ref: 'custom', rgb: [0.7, 0, 1], brightness: 1 }, hsv: true }),
  },
  { name: 'Color wave', hint: 'A wave with a color change from the first item to the last', kind: 'wave', length: 4, params: ({ other }) => ({ direction: 'forward', pulse: 1, startMode: 'flash', endMode: 'fade', color2: other }) },
  { name: 'Fill', hint: 'Items light up in turn and stay on to the end', kind: 'fill', length: 4, params: () => ({ direction: 'forward', pulse: 2, startMode: 'on', endMode: 'fade' }) },
  { name: 'Strobe', hint: 'All lights blink at once', kind: 'strobe', length: 2, params: () => ({ pattern: 'all', rate: 0.25, duty: 0.5, startMode: 'on', endMode: 'off' }) },
  { name: 'Two-color strobe', hint: 'Blinking alternating two colors', kind: 'strobe', length: 2, params: ({ other }) => ({ pattern: 'all', rate: 0.25, duty: 0.6, startMode: 'on', endMode: 'off', color2: other }) },
  { name: 'Alternating', hint: 'Even and odd items blink in turn', kind: 'strobe', length: 2, params: () => ({ pattern: 'alternate', rate: 0.25, duty: 0.9, startMode: 'on', endMode: 'off' }) },
  { name: 'Running light', hint: 'A light runs over the items in a circle', kind: 'strobe', length: 4, params: () => ({ pattern: 'sequence', rate: 0.125, duty: 1, startMode: 'on', endMode: 'off' }) },
  { name: 'Pulse', hint: 'A flash on every beat, fading towards the next', kind: 'strobe', length: 4, params: () => ({ pattern: 'all', rate: 1, duty: 0.95, startMode: 'flash', endMode: 'fade' }) },
  { name: 'Gradient', hint: 'All items on, the color changes smoothly from the first to the last', kind: 'gradient', length: 4, params: ({ other }) => ({ startMode: 'fadeIn', fadeIn: 0.5, endMode: 'fade', color2: other }) },
  { name: 'Flicker', hint: 'Random lights flash and go out', kind: 'twinkle', length: 4, params: () => ({ rate: 0.25, density: 0.3, duty: 1.5, startMode: 'flash', endMode: 'fade' }) },
  { name: 'Fire', hint: 'Burns and flickers like a flame: now a little dimmer, now a little brighter', kind: 'fire', length: 4, params: () => ({ shape: 'steady', tremor: 0.35, rate: 0.125, pattern: 'alternate', startMode: 'on', endMode: 'off' }) },
  { name: 'Vibrato', hint: 'The light sways evenly — dimmer and back, like a vibrato in music; the lights slightly apart', kind: 'fire', length: 4, params: () => ({ shape: 'steady', wobble: 'vibrato', tremor: 0.6, rate: 0.5, vibratoLag: 0.15, vibratoIn: 1, vibratoOut: 1, pattern: 'alternate', startMode: 'on', endMode: 'off' }) },
  { name: 'Flares up', hint: 'Slowly grows, flickering, like a fire catching', kind: 'fire', length: 8, params: () => ({ shape: 'rise', floor: 0.1, tremor: 0.3, rate: 0.125, pattern: 'alternate', startMode: 'on', endMode: 'stay' }) },
  { name: 'Burns out', hint: 'Slowly dies down, flickering, like a fire burning out', kind: 'fire', length: 8, params: () => ({ shape: 'fall', floor: 0, tremor: 0.3, rate: 0.125, pattern: 'alternate', startMode: 'on', endMode: 'off' }) },
  { name: 'Equaliser', hint: 'By the song\'s sound: the first lights are the low frequencies, the last the high ones; brightness is their loudness', kind: 'sound', length: 4, params: ({ other }) => ({ soundMode: 'eq', soundStep: 1 / 16, release: 0.4, gain: 1, lowHz: 40, highHz: 12000, color2: other, soundColorBy: 'level', startMode: 'on', endMode: 'off' }) },
  { name: 'Level meter', hint: 'By the song\'s sound: the louder, the more lights are lit; the top one falls back slowly', kind: 'sound', length: 4, params: ({ other }) => ({ soundMode: 'meter', soundStep: 1 / 16, release: 0.3, peakFall: 2, gain: 1, lowHz: 40, highHz: 12000, color2: other, soundColorBy: 'item', startMode: 'on', endMode: 'off' }) },
  { name: 'Light by loudness', hint: 'By the song\'s sound: all lights shine brighter when it\'s louder', kind: 'sound', length: 4, params: () => ({ soundMode: 'level', soundStep: 1 / 16, release: 0.5, gain: 1, lowHz: 40, highHz: 12000, soundDelay: 0, startMode: 'on', endMode: 'off' }) },
  { name: 'Wave to the sound', hint: 'By the song\'s sound: brightness by loudness, later on each next light', kind: 'sound', length: 4, params: () => ({ soundMode: 'level', soundStep: 1 / 16, release: 0.5, gain: 1, lowHz: 40, highHz: 12000, soundDelay: 0.125, startMode: 'on', endMode: 'off' }) },
];

/** The names the effect cards carry (the names newly placed effects get; stored-name
 *  normalization in map-io translates old localized names back to these). */
export const EFFECT_CARD_NAMES: readonly string[] = EFFECTS.map((card) => card.name);

/** Whether a library effect card inherently requires the Chroma mod (evaluated with vanilla scheme colors). */
export function cardNeedsChroma(card: EffectCard): boolean {
  const main: ClipColor = { ref: 'right', brightness: 1 };
  const other: ClipColor = { ref: 'left', brightness: 1 };
  const params: EffectParams = {
    color: main,
    color2: null,
    hsv: false,
    startMode: 'flash',
    endMode: 'fade',
    fadeIn: 0.25,
    pulse: 1,
    repeats: 1,
    direction: 'forward',
    rate: 0.25,
    duty: 0.5,
    pattern: 'all',
    density: 0.3,
    seed: 1,
    ...card.params({ main, other }),
  };
  return effectNeedsChroma({ kind: card.kind, ids: null, params });
}
