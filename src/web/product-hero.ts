// SPDX-License-Identifier: GPL-2.0-only
import { Preview } from '../editor/preview/preview';
import type { OutEvent } from '../editor/lighting/bake';
import { setEnvironmentTracks } from '../editor/map/names';
import { settings } from '../editor/ui/settings';
import { parseV3ChromaEnvironment } from '../engine/core/chroma-environment';
import type { BeatmapCustomData } from '../engine/core/beatmap/types';
import type { InfoColorScheme } from '../engine/core/beatmap/info';
import { DEFAULT_COLORS } from '../engine/core/colors';
import { webText } from './i18n';
import { PreparedTimeline, type PreparedEventTuple, type PreparedTimelineData } from './prepared-timeline';

const SHOW_URL = './shows/prepared-light-loop.json';
const mounted = new WeakSet<HTMLElement>();
const settingsLanguage = () => settings().language === 'en' ? 'en' : 'ru';

interface PreparedLoop extends PreparedTimelineData {
  format: 'lumatic-prepared-light-loop';
  version: 1;
  title: string;
  environment: string;
  chromaCustomData: Record<string, unknown>;
}

const COLORS: InfoColorScheme = {
  name: 'Lumatic prepared loop',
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

async function loadPreparedLoop(): Promise<PreparedLoop> {
  const response = await fetch(SHOW_URL);
  if (!response.ok) throw new Error(`Prepared loop request failed: ${response.status}`);
  const data = await response.json() as PreparedLoop;
  if (
    data.format !== 'lumatic-prepared-light-loop'
    || data.version !== 1
    || !Array.isArray(data.events)
    || !Array.isArray(data.clips)
    || !Array.isArray(data.groups)
    || !Array.isArray(data.rowOrder)
    || !Array.isArray(data.effects)
    || !Array.isArray(data.ringBlocks)
  ) {
    throw new Error('Unsupported prepared loop data');
  }
  return data;
}

export async function mountProductHero(hero: HTMLElement) {
  if (mounted.has(hero)) return;
  mounted.add(hero);

  const stage = hero.querySelector<HTMLElement>('[data-product-stage]');
  const canvas = hero.querySelector<HTMLCanvasElement>('[data-product-canvas]');
  const toggle = hero.querySelector<HTMLButtonElement>('[data-product-toggle]');
  const playhead = hero.querySelector<HTMLElement>('[data-product-playhead]');
  const readout = hero.querySelector<HTMLOutputElement>('[data-product-readout]');
  const tempo = hero.querySelector<HTMLElement>('[data-product-tempo]');
  const status = hero.querySelector<HTMLElement>('[data-product-status]');
  const track = hero.querySelector<HTMLElement>('[data-product-track]');
  if (stage === null || canvas === null || toggle === null || playhead === null || readout === null || status === null || track === null) return;

  let preview: Preview | null = null;
  try {
    const data = await loadPreparedLoop();
    const loopBeats = data.endBeat - data.startBeat;
    const secondsPerBeat = 60 / data.bpm;
    if (tempo !== null) tempo.textContent = `${data.environment.replace('Environment', '')} · ${data.bpm} BPM`;
    const chroma = parseV3ChromaEnvironment(data.chromaCustomData as BeatmapCustomData).chromaEnvironment;
    const baseEvents: OutEvent[] = data.events.map(([beat, type, value, floatValue, customData]: PreparedEventTuple) => ({
      beat,
      type,
      value,
      floatValue,
      ...(customData === undefined ? {} : { customData }),
    }));

    preview = new Preview(canvas, {
      mirrorQuality: 'none',
      screenDisplacement: false,
      renderScale: Math.min(1, 1 / Math.max(1, window.devicePixelRatio || 1)),
    });
    preview.setNotesMode('hide');
    preview.setTiming(data.bpm, [], COLORS);
    preview.setNoodle(null);
    preview.setObjects(null);
    preview.setBoxGroups(null);
    preview.setHighlight(null);
    preview.view.setFreeCamera({ position: [0, 1.7, 4], yaw: 0, pitch: -0.01 });
    preview.view.setHorizontalFov(72);
    preview.setActive(true);
    const loaded = await preview.setEnvironment(data.environment, chroma);
    if (!loaded) throw new Error(`${data.environment} failed to load`);

    setEnvironmentTracks(preview.environmentData()?.eventTracks);
    const timelineCanvas = track.querySelector<HTMLCanvasElement>('canvas');
    const labelsHost = hero.querySelector<HTMLElement>('[data-product-lane-labels]');
    if (timelineCanvas === null || labelsHost === null) throw new Error('Timeline canvas or labels are missing');
    new PreparedTimeline({
      track,
      canvas: timelineCanvas,
      labels: labelsHost,
      data,
      lights: preview.lights(),
      scheme: {
        left: [...preview.colors.environmentLeft],
        right: [...preview.colors.environmentRight],
        white: [...preview.colors.environmentWhite],
      },
    });
    track.tabIndex = 0;
    track.setAttribute('role', 'slider');
    track.setAttribute('aria-label', webText('prepared.timeline.label', settingsLanguage()));
    track.setAttribute('aria-orientation', 'horizontal');
    track.setAttribute('aria-valuemin', String(data.startBeat));
    track.setAttribute('aria-valuemax', String(data.endBeat));

    let publishedLoop = -1;
    const publish = (loop: number) => {
      if (loop === publishedLoop) return;
      const events = [loop - 1, loop, loop + 1].flatMap((index) =>
        baseEvents.map((event) => ({ ...event, beat: event.beat + index * loopBeats })),
      ).sort((a, b) => a.beat - b.beat || a.type - b.type);
      preview!.setEvents(events);
      publishedLoop = loop;
    };

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let elapsed = reducedMotion ? 6 * secondsPerBeat : 0;
    let startedAt = 0;
    let playing = false;
    let userPaused = reducedMotion;
    let offscreen = false;
    let frameHandle: number | null = null;

    const render = () => {
      const beat = elapsed / secondsPerBeat;
      const phase = ((beat % loopBeats) + loopBeats) % loopBeats;
      const sceneBeat = data.startBeat + phase;
      publish(Math.floor(beat / loopBeats));
      playhead.style.left = `${(phase / loopBeats) * 100}%`;
      readout.value = sceneBeat.toFixed(1);
      track.setAttribute('aria-valuenow', sceneBeat.toFixed(2));
      track.setAttribute('aria-valuetext', `${sceneBeat.toFixed(1)} / ${data.endBeat}`);
    };

    const tick = () => {
      frameHandle = null;
      if (!playing) return;
      elapsed = (performance.now() - startedAt) / 1000;
      render();
      frameHandle = requestAnimationFrame(tick);
    };

    const pause = () => {
      if (playing) elapsed = (performance.now() - startedAt) / 1000;
      playing = false;
      if (frameHandle !== null) cancelAnimationFrame(frameHandle);
      frameHandle = null;
      preview!.setSuspended(true);
      toggle.textContent = webText('aria.play', settingsLanguage());
      toggle.setAttribute('aria-pressed', 'false');
    };

    const play = () => {
      if (playing) return;
      playing = true;
      startedAt = performance.now() - elapsed * 1000;
      preview!.setSuspended(false);
      toggle.textContent = webText('aria.pause', settingsLanguage());
      toggle.setAttribute('aria-pressed', 'true');
      frameHandle = requestAnimationFrame(tick);
    };

    const sync = () => {
      if (userPaused || offscreen || document.hidden) pause();
      else play();
    };

    // A paused seek still updates the real 3D view, but presents only one frame.
    const presentPausedFrame = () => {
      if (playing) return;
      preview!.setSuspended(false);
      requestAnimationFrame(() => {
        if (playing) return;
        // The initial intersection callback may suspend once more before this frame.
        preview!.setSuspended(false);
        requestAnimationFrame(() => {
          if (!playing) preview!.setSuspended(true);
        });
      });
    };

    const seek = (beat: number) => {
      const clamped = Math.max(data.startBeat, Math.min(data.endBeat - 0.001, beat));
      elapsed = (clamped - data.startBeat) * secondsPerBeat;
      if (playing) startedAt = performance.now() - elapsed * 1000;
      render();
      presentPausedFrame();
    };

    const seekPointer = (event: PointerEvent) => {
      const bounds = track.getBoundingClientRect();
      if (bounds.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
      seek(data.startBeat + ratio * loopBeats);
    };

    let pointer: number | null = null;
    track.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      pointer = event.pointerId;
      track.setPointerCapture(event.pointerId);
      track.focus({ preventScroll: true });
      seekPointer(event);
      event.preventDefault();
    });
    track.addEventListener('pointermove', (event) => {
      if (pointer !== event.pointerId) return;
      seekPointer(event);
    });
    const endPointer = (event: PointerEvent) => {
      if (pointer !== event.pointerId) return;
      pointer = null;
      if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
    };
    track.addEventListener('pointerup', endPointer);
    track.addEventListener('pointercancel', endPointer);
    track.addEventListener('keydown', (event) => {
      const current = data.startBeat + ((elapsed / secondsPerBeat) % loopBeats);
      const step = event.shiftKey ? 1 : 0.25;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') seek(current - step);
      else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') seek(current + step);
      else if (event.key === 'PageDown') seek(current - 4);
      else if (event.key === 'PageUp') seek(current + 4);
      else if (event.key === 'Home') seek(data.startBeat);
      else if (event.key === 'End') seek(data.endBeat - 0.001);
      else if (event.key === ' ') toggle.click();
      else return;
      event.preventDefault();
    });

    toggle.addEventListener('click', () => {
      userPaused = !userPaused;
      sync();
    });
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.target !== hero) continue;
          offscreen = !entry.isIntersecting;
          sync();
        }
      }, { threshold: 0.03 });
      observer.observe(hero);
    }
    document.addEventListener('visibilitychange', sync);

    preview.setBeatSource(() => data.startBeat + elapsed / secondsPerBeat);
    render();
    stage.classList.add('is-live');
    status.hidden = true;
    toggle.hidden = false;
    sync();
    if (!playing) presentPausedFrame();
  } catch (error) {
    console.error('[product-hero] failed to mount', error);
    preview?.setActive(false);
    stage.classList.remove('is-live');
    toggle.hidden = true;
    status.hidden = false;
    status.textContent = webText('prepared.preview.error', settingsLanguage());
  }
}
