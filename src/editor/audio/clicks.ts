// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { settings, type Settings } from '../ui/settings';

/**
 * Clicks while the song plays (as the settings say): the metronome on every beat (higher on every
 * 4th), and a click at the start of every event on the picked row — to hear whether the lights are
 * on the music. Note hits can use either the 0.2.0 snappy noise "snap" with a falling tonal body
 * or the classic 0.1.0 sine blip (2900 Hz), and only play where the notes are actually shown.
 * Scheduled a little ahead on their own audio clock, so they keep time between frames.
 */

/** How far ahead clicks are put on the audio clock (seconds of the song). */
const AHEAD = 0.15;

/** Pitch of the classic 0.1.0 note hit sine blip (Hz). */
const CLASSIC_NOTE_PITCH = 2900;

/** Shared white-noise buffer per AudioContext behind the 0.2.0 note-hit snap. */
const noiseBuffers = new WeakMap<AudioContext, AudioBuffer>();

function getNoiseBuffer(context: AudioContext): AudioBuffer {
  let buffer = noiseBuffers.get(context);
  if (buffer === undefined) {
    buffer = context.createBuffer(1, Math.ceil(context.sampleRate * 0.04), context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(context, buffer);
  }
  return buffer;
}

/** Pure sine click used by the metronome, event clicks, and the classic 0.1.0 note hit sound. */
function playToneClick(context: AudioContext, at: number, pitch: number, volume: number) {
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.frequency.value = pitch;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.6 * volume), at + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
  osc.connect(gain).connect(context.destination);
  osc.start(at);
  osc.stop(at + 0.07);
}

/** 0.2.0 note hit: a snappy band-passed noise attack with a short falling tonal body. */
function playNoteSnap(context: AudioContext, at: number, volume: number) {
  const source = context.createBufferSource();
  source.buffer = getNoiseBuffer(context);
  const filter = context.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 3400;
  filter.Q.value = 0.8;
  const gain = context.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 1.7 * volume), at + 0.0015);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.035);
  source.connect(filter).connect(gain).connect(context.destination);
  source.start(at);
  source.stop(at + 0.04);

  const osc = context.createOscillator();
  const body = context.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(1900, at);
  osc.frequency.exponentialRampToValueAtTime(650, at + 0.03);
  body.gain.setValueAtTime(0.0001, at);
  body.gain.exponentialRampToValueAtTime(Math.max(0.0002, 1.2 * volume), at + 0.002);
  body.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
  osc.connect(body).connect(context.destination);
  osc.start(at);
  osc.stop(at + 0.05);
}

let previewContext: AudioContext | null = null;

/** Play a single note-hit sound immediately (used when auditioning sounds in Settings). */
export function previewNoteHitSound(style: Settings['noteHitSound'], volume = settings().noteHitVolume) {
  const gain = volume > 0 ? volume : 0.6;
  try {
    previewContext ??= new AudioContext();
    const context = previewContext;
    const trigger = () => {
      const at = context.currentTime + 0.01;
      if (style === 'classic') playToneClick(context, at, CLASSIC_NOTE_PITCH, gain);
      else playNoteSnap(context, at, gain);
    };
    if (context.state === 'suspended') void context.resume().then(trigger);
    else trigger();
  } catch {
    // (audio preview is best-effort)
  }
}

export class Clicks {
  private context: AudioContext | null = null;
  /** The song's time clicks are scheduled up to (seconds); null: not playing. */
  private until: number | null = null;

  constructor(private readonly editor: Editor) {
    window.setInterval(() => this.tick(), 25);
  }

  private tick() {
    const editor = this.editor;
    const { metronome, eventClicks, clickVolume, noteHitsMode, noteHitSound, noteHitVolume } = settings();
    // Note hits follow the notes' visibility: on the Notes tab they are always shown, elsewhere
    // only while the "notes, bombs and walls" 3D toggle is on.
    const notesShown = editor.tab === 'notes' || settings().notes;
    const noteHits = noteHitVolume > 0 && notesShown && (noteHitsMode === 'all' || (noteHitsMode === 'notes' && editor.tab === 'notes'));
    if (!editor.isPlaying() || (!metronome && !eventClicks && !noteHits) || (clickVolume <= 0 && !noteHits)) {
      this.until = null;
      return;
    }
    const now = editor.songSeconds();
    // (from where the song is when it starts or jumps; on from where it was scheduled to)
    const from = this.until === null || this.until < now - 0.2 || this.until > now + AHEAD * 2 ? now : this.until;
    const to = now + AHEAD;
    this.until = to;
    if (to <= from) return;
    const context = this.audio();
    const start = editor.secondsToBeat(from);
    const end = editor.secondsToBeat(to);
    const clicks: { beat: number; pitch: number; volume?: number; note?: boolean }[] = [];
    if (metronome) {
      for (let beat = Math.floor(start) + 1; beat <= end; beat++) if (beat > start) clicks.push({ beat, pitch: beat % 4 === 0 ? 1760 : 1320 });
    }
    if (noteHits) {
      const beats = new Set(editor.objects.notes.map((note) => Math.round(note.b * 1000) / 1000));
      for (const beat of beats) if (beat > start && beat <= end) clicks.push({ beat, pitch: CLASSIC_NOTE_PITCH, volume: noteHitVolume, note: true });
    }
    if (eventClicks && editor.tab === 'lights') {
      const row = editor.libraryRow();
      if (row !== null) {
        const starts = new Set(editor.rowClips(row).map((shown) => Math.round(shown.clip.start * 1000) / 1000));
        for (const beat of starts) if (beat > start && beat <= end) clicks.push({ beat, pitch: 2400 });
      }
    }
    for (const click of clicks) {
      const wait = (editor.beatToSeconds(click.beat) - now) / editor.rate;
      const at = context.currentTime + Math.max(0, wait);
      const vol = click.volume ?? clickVolume;
      if (click.note === true && noteHitSound !== 'classic') playNoteSnap(context, at, vol);
      else playToneClick(context, at, click.pitch, vol);
    }
  }

  private audio() {
    this.context ??= new AudioContext();
    if (this.context.state === 'suspended') void this.context.resume();
    return this.context;
  }
}
