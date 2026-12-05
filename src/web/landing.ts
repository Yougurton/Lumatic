// SPDX-License-Identifier: GPL-2.0-only
import type { SchemeColors } from '../editor/bake';
import type { Rgb as ModelRgb } from '../editor/model';
import { setSettings, settings, type Language } from '../editor/settings';
import { DEFAULT_COLORS, type Rgb as EngineRgb } from '../engine/core/colors';
import { PreparedTimeline, type PreparedTimelineData } from './prepared-timeline';
import { installMobileEditorGate } from './mobile-gate';
import { applyWebTranslations, webText } from './i18n';

/* ==========================================================================
   Language
   ========================================================================== */

const SETTINGS_KEY = 'lumatic.settings';

function storedLanguage(): boolean {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return false;
    const value = (parsed as { language?: unknown }).language;
    return value === 'ru' || value === 'en';
  } catch {
    return false;
  }
}

if (!storedLanguage()) setSettings({ language: /^ru/iu.test(navigator.language) ? 'ru' : 'en' });
const lang: Language = settings().language === 'en' ? 'en' : 'ru';
document.documentElement.lang = lang;
const t = (key: string): string => webText(key, lang);
applyWebTranslations(lang);

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = window.matchMedia('(max-width: 860px)');

/* ==========================================================================
   Header: transparent over the stage, solid below it, out of the way while
   scrolling down
   ========================================================================== */

function initHeader() {
  const header = document.querySelector<HTMLElement>('[data-header]');
  const menu = document.querySelector<HTMLButtonElement>('[data-menu-toggle]');
  const drawer = document.querySelector<HTMLElement>('[data-drawer]');
  const toggle = document.querySelector<HTMLButtonElement>('[data-language-toggle]');
  if (header === null || menu === null || drawer === null) return;

  if (toggle !== null) {
    const next: Language = lang === 'ru' ? 'en' : 'ru';
    toggle.textContent = next.toUpperCase();
    toggle.setAttribute('aria-label', t('toggle.label'));
    toggle.addEventListener('click', () => {
      setSettings({ language: next });
      location.reload();
    });
  }

  const setDrawer = (open: boolean) => {
    drawer.hidden = !open;
    menu.setAttribute('aria-expanded', String(open));
    if (open) header.classList.remove('is-hidden');
  };
  menu.addEventListener('click', () => setDrawer(drawer.hidden));
  for (const link of drawer.querySelectorAll('a')) link.addEventListener('click', () => setDrawer(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !drawer.hidden) {
      setDrawer(false);
      menu.focus();
    }
  });

  let lastY = window.scrollY;
  const update = () => {
    const y = window.scrollY;
    const stageEnd = window.innerHeight - header.offsetHeight;
    header.classList.toggle('is-solid', y > stageEnd);
    if (drawer.hidden) {
      if (y > window.innerHeight * 0.6 && y - lastY > 6) header.classList.add('is-hidden');
      else if (lastY - y > 6 || y < window.innerHeight * 0.6) header.classList.remove('is-hidden');
    }
    lastY = y;
  };
  update();
  window.addEventListener('scroll', update, { passive: true });
  header.addEventListener('focusin', () => header.classList.remove('is-hidden'));
}

initHeader();
installMobileEditorGate(lang, true);

/* ==========================================================================
   Stage: the recorded light show + the project timeline that produced it.
   The strip is a live crop of the real timeline; clips light up as the
   playhead crosses them, in step with the lasers.
   ========================================================================== */

interface StageMedia {
  mp4: string;
  webm: string | null;
  poster: string;
  data: string;
}

const SHOWS = './shows/';
const SHOTS = './screenshots/';
// (the recording and its exported project must cover the same beat range:
// both loops are frame-exact renders of beats 1.5–14 with the map's notes)
const DESKTOP_MEDIA: StageMedia = {
  mp4: `${SHOWS}hero-loop-hq.mp4`,
  webm: `${SHOWS}hero-loop-hq.webm`,
  poster: `${SHOWS}hero-poster.webp`,
  data: `${SHOWS}prepared-light-loop.json`,
};
// (phones: a portrait 720×1280 render of the same beats, camera tilted so the
// notes sit above the headline; ~1.3 MB instead of ~11 MB)
const MOBILE_MEDIA: StageMedia = {
  mp4: `${SHOWS}hero-loop-mobile.mp4`,
  webm: null,
  poster: `${SHOWS}hero-poster-mobile.webp`,
  data: `${SHOWS}prepared-light-loop.json`,
};

const RULER_H = 22;
const ROW_H = 28;
const STRIP_ROWS = 2;

const toModelRgb = (color: EngineRgb): ModelRgb => [color[0], color[1], color[2]];
const SCHEME: SchemeColors = {
  left: toModelRgb(DEFAULT_COLORS.environmentLeft),
  right: toModelRgb(DEFAULT_COLORS.environmentRight),
  white: toModelRgb(DEFAULT_COLORS.environmentWhite),
};

function lightsFrom(data: PreparedTimelineData) {
  const seen = new Set<string>();
  const out: Array<{ type: number; lightId: number }> = [];
  for (const event of data.events) {
    const raw = event[4]?.lightID;
    const ids = typeof raw === 'number' ? [raw] : Array.isArray(raw) ? raw : [];
    for (const id of ids) {
      if (typeof id !== 'number') continue;
      const key = `${event[1]}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ type: event[1], lightId: id });
    }
  }
  return out;
}

function initStage() {
  const hero = document.querySelector<HTMLElement>('[data-hero]');
  const video = document.querySelector<HTMLVideoElement>('[data-hero-video]');
  const score = document.querySelector<HTMLElement>('[data-score]');
  const panel = document.querySelector<HTMLElement>('[data-score-panel]');
  const labels = document.querySelector<HTMLElement>('[data-score-labels]');
  const scoreTrack = document.querySelector<HTMLElement>('[data-score-track]');
  const scoreCanvas = document.querySelector<HTMLCanvasElement>('[data-score-canvas]');
  const scorePlayhead = document.querySelector<HTMLElement>('[data-score-playhead]');
  const strip = document.querySelector<HTMLElement>('[data-strip]');
  const stripCanvas = document.querySelector<HTMLCanvasElement>('[data-strip-canvas]');
  const stripPlayhead = document.querySelector<HTMLElement>('[data-strip-playhead]');
  const stripLoading = document.querySelector<HTMLElement>('[data-strip-loading]');
  const beatOut = document.querySelector<HTMLOutputElement>('[data-hero-beat]');
  const playBtn = document.querySelector<HTMLButtonElement>('[data-hero-play]');
  const openBtn = document.querySelector<HTMLButtonElement>('[data-score-toggle]');
  const closeBtn = document.querySelector<HTMLButtonElement>('[data-score-close]');
  if (
    hero === null || video === null || score === null || panel === null || labels === null
    || scoreTrack === null || scoreCanvas === null || scorePlayhead === null || strip === null
    || stripCanvas === null || stripPlayhead === null || stripLoading === null || beatOut === null
    || playBtn === null || openBtn === null || closeBtn === null
  ) return;

  // (one recording everywhere — beats 1.5–14 with the map's notes and arcs —
  // in a lighter encode on phones)
  const media = phone.matches ? MOBILE_MEDIA : DESKTOP_MEDIA;
  video.poster = media.poster;
  const sources: Array<[string, string]> = [];
  if (media.webm !== null) sources.push([media.webm, 'video/webm']);
  sources.push([media.mp4, 'video/mp4']);
  for (const [src, type] of sources) {
    const source = document.createElement('source');
    source.src = src;
    source.type = type;
    video.append(source);
  }
  video.preload = 'auto';
  video.load();

  let data: PreparedTimelineData | null = null;
  let userPaused = reducedMotion;
  let offscreen = false;
  let initialSeekDone = false;
  let initialSeekSettled = false;

  const ratio = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.currentTime / video.duration : 0);

  const syncButton = () => {
    const playing = !video.paused;
    playBtn.dataset.state = playing ? 'playing' : 'paused';
    playBtn.setAttribute('aria-label', t(playing ? 'aria.pause' : 'aria.play'));
    playBtn.setAttribute('aria-pressed', String(!playing));
  };

  const syncPlayback = () => {
    // (hold the poster until the first frame is the beat the poster shows)
    if (!initialSeekSettled) return;
    if (userPaused || offscreen || document.hidden) video.pause();
    else void video.play().catch(() => {
      userPaused = true;
      syncButton();
    });
  };

  video.addEventListener('play', syncButton);
  video.addEventListener('pause', syncButton);
  playBtn.addEventListener('click', () => {
    userPaused = !userPaused;
    syncPlayback();
  });

  const seekTo = (value: number) => {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    video.currentTime = Math.max(0, Math.min(video.duration - 0.001, value * video.duration));
    drawStrip();
  };

  const initialSeek = () => {
    if (initialSeekDone || data === null || !Number.isFinite(video.duration) || video.duration <= 0) return;
    initialSeekDone = true;
    // (start where the poster frame was taken: beat 6, when notes are in view)
    const span = data.endBeat - data.startBeat;
    if (6 > data.startBeat && 6 < data.endBeat) {
      video.addEventListener('seeked', () => {
        initialSeekSettled = true;
        syncPlayback();
      }, { once: true });
      video.currentTime = video.duration * ((6 - data.startBeat) / span);
    } else {
      initialSeekSettled = true;
      syncPlayback();
    }
  };
  video.addEventListener('loadedmetadata', () => {
    initialSeek();
    syncPlayback();
  });
  video.addEventListener('canplay', initialSeek, { once: true });

  // --- the strip: a lit crop of the real timeline ---
  let stripReady = false;
  const drawStrip = () => {
    if (!stripReady) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, strip.clientWidth);
    const h = Math.max(1, strip.clientHeight);
    if (stripCanvas.width !== Math.round(w * dpr) || stripCanvas.height !== Math.round(h * dpr)) {
      stripCanvas.width = Math.round(w * dpr);
      stripCanvas.height = Math.round(h * dpr);
    }
    const ctx = stripCanvas.getContext('2d');
    if (ctx === null || scoreCanvas.width <= 1) return;
    const sourceScale = scoreCanvas.width / Math.max(1, scoreTrack.clientWidth);
    const rows = Math.max(1, Math.min(STRIP_ROWS, Math.round((scoreTrack.clientHeight - RULER_H) / ROW_H)));
    const sy = RULER_H * sourceScale;
    const sh = rows * ROW_H * sourceScale;
    const W = stripCanvas.width;
    const H = stripCanvas.height;
    const px = ratio() * W;
    const glow = data === null ? 0 : (0.6 / (data.endBeat - data.startBeat)) * W;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    // not yet played: the score at rest
    ctx.globalAlpha = 0.42;
    ctx.drawImage(scoreCanvas, 0, sy, scoreCanvas.width, sh, 0, 0, W, H);
    // already played this loop
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, px, H);
    ctx.clip();
    ctx.globalAlpha = 0.72;
    ctx.drawImage(scoreCanvas, 0, sy, scoreCanvas.width, sh, 0, 0, W, H);
    ctx.restore();
    // what the lasers are doing right now
    ctx.save();
    ctx.beginPath();
    ctx.rect(px - glow, 0, glow, H);
    ctx.clip();
    ctx.globalAlpha = 1;
    ctx.drawImage(scoreCanvas, 0, sy, scoreCanvas.width, sh, 0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.45;
    ctx.drawImage(scoreCanvas, 0, sy, scoreCanvas.width, sh, 0, 0, W, H);
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  };

  // --- playhead loop (runs only while the stage is on screen, throttled to ~30 FPS) ---
  let frame: number | null = null;
  let lastHeroDraw = 0;
  const tick = (now: number) => {
    frame = null;
    if (now - lastHeroDraw >= 32) {
      lastHeroDraw = now;
      const r = ratio();
      stripPlayhead.style.left = `${r * 100}%`;
      scorePlayhead.style.left = `${r * 100}%`;
      if (data !== null) {
        const beat = data.startBeat + r * (data.endBeat - data.startBeat);
        beatOut.textContent = beat.toFixed(1);
        strip.setAttribute('aria-valuenow', beat.toFixed(2));
      }
      drawStrip();
    }
    if (!offscreen && !document.hidden) frame = requestAnimationFrame(tick);
  };
  const startLoop = () => {
    if (frame === null && !offscreen && !document.hidden) frame = requestAnimationFrame(tick);
  };

  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver((entries) => {
      for (const entry of entries) {
        offscreen = !entry.isIntersecting;
        syncPlayback();
        startLoop();
      }
    }, { threshold: 0.02 }).observe(hero);
  }
  document.addEventListener('visibilitychange', () => {
    syncPlayback();
    startLoop();
  });

  // --- scrubbing on both timelines ---
  const bindScrub = (el: HTMLElement) => {
    let pointer: number | null = null;
    const at = (event: PointerEvent) => {
      const bounds = el.getBoundingClientRect();
      if (bounds.width > 0) seekTo((event.clientX - bounds.left) / bounds.width);
    };
    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      pointer = event.pointerId;
      el.setPointerCapture(event.pointerId);
      at(event);
      event.preventDefault();
    });
    el.addEventListener('pointermove', (event) => {
      if (pointer === event.pointerId) at(event);
    });
    const end = (event: PointerEvent) => {
      if (pointer !== event.pointerId) return;
      pointer = null;
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };
  bindScrub(strip);
  bindScrub(scoreTrack);

  strip.addEventListener('keydown', (event) => {
    if (data === null) return;
    const beats = data.endBeat - data.startBeat;
    const step = (event.shiftKey ? 1 : 0.25) / beats;
    const r = ratio();
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') seekTo(r - step);
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') seekTo(r + step);
    else if (event.key === 'Home') seekTo(0);
    else if (event.key === 'End') seekTo(1);
    else if (event.key === ' ') playBtn.click();
    else return;
    event.preventDefault();
  });

  // --- full timeline panel ---
  const setOpen = (open: boolean) => {
    score.classList.toggle('is-open', open);
    openBtn.setAttribute('aria-expanded', String(open));
    panel.setAttribute('aria-hidden', String(!open));
    if (open) closeBtn.focus({ preventScroll: true });
  };
  openBtn.addEventListener('click', () => setOpen(!score.classList.contains('is-open')));
  closeBtn.addEventListener('click', () => {
    setOpen(false);
    openBtn.focus({ preventScroll: true });
  });
  score.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && score.classList.contains('is-open')) {
      setOpen(false);
      openBtn.focus({ preventScroll: true });
    }
  });

  // --- the project data ---
  void fetch(media.data)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<PreparedTimelineData>;
    })
    .then((loaded) => {
      data = loaded;
      strip.setAttribute('aria-valuemin', String(loaded.startBeat));
      strip.setAttribute('aria-valuemax', String(loaded.endBeat));
      new PreparedTimeline({
        track: scoreTrack,
        canvas: scoreCanvas,
        labels,
        data: loaded,
        lights: lightsFrom(loaded),
        scheme: SCHEME,
      });
      stripReady = true;
      stripLoading.hidden = true;
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => requestAnimationFrame(drawStrip)).observe(strip);
      initialSeek();
      syncPlayback();
      startLoop();
    })
    .catch((error: unknown) => {
      console.error('[landing] prepared loop failed to load', error);
      openBtn.hidden = true;
      initialSeekSettled = true;
      syncPlayback();
    });

  // (never leave the stage frozen if a seek event gets lost)
  window.setTimeout(() => {
    if (initialSeekSettled) return;
    initialSeekSettled = true;
    syncPlayback();
  }, 4000);

  syncButton();
  startLoop();
}

initStage();

/* ==========================================================================
   Sandbox: real lights-demo; the controls live in a sheet with four tabs.
   Hidden panels stay in the DOM, so every control the demo created keeps
   its listeners.
   ========================================================================== */

function initSandbox() {
  const container = document.querySelector<HTMLElement>('[data-lights-demo]');
  const sheet = document.querySelector<HTMLElement>('[data-sheet]');
  const handle = document.querySelector<HTMLButtonElement>('[data-sheet-handle]');
  const handleLabel = document.querySelector<HTMLElement>('[data-sheet-label]');
  if (container === null || sheet === null || handle === null || handleLabel === null) return;

  const tabs = Array.from(sheet.querySelectorAll<HTMLButtonElement>('[data-tab]'));
  const panels = Array.from(sheet.querySelectorAll<HTMLElement>('[data-panel]'));

  const setOpen = (open: boolean) => {
    sheet.dataset.open = String(open);
    handle.setAttribute('aria-expanded', String(open));
    handleLabel.textContent = t(open ? 'sheet.collapse' : 'sheet.expand');
  };
  setOpen(true);

  const select = (tab: HTMLButtonElement, focus = false) => {
    for (const other of tabs) {
      const active = other === tab;
      other.classList.toggle('is-active', active);
      other.setAttribute('aria-selected', String(active));
      other.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) panel.classList.toggle('is-active', panel.dataset.panel === tab.dataset.tab);
    if (focus) tab.focus();
  };

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => {
      const wasActive = tab.classList.contains('is-active');
      select(tab);
      if (phone.matches) setOpen(wasActive ? sheet.dataset.open !== 'true' : true);
    });
    tab.addEventListener('keydown', (event) => {
      let next = -1;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      select(tabs[next]!, true);
      if (phone.matches) setOpen(true);
    });
  }
  handle.addEventListener('click', () => setOpen(sheet.dataset.open !== 'true'));

  let started = false;
  const start = async () => {
    if (started) return;
    started = true;
    try {
      const { mountLightsDemo } = await import('./lights-demo');
      await mountLightsDemo(container);
    } catch (error) {
      console.error('[landing] sandbox failed to mount', error);
      container.setAttribute('aria-busy', 'false');
      const status = container.querySelector<HTMLElement>('[data-demo-status]');
      if (status !== null) {
        status.hidden = false;
        status.textContent = lang === 'en'
          ? 'The live preview needs WebGL and the Timbaland environment. Please try a browser with 3D acceleration.'
          : 'Для живого предпросмотра нужны WebGL и окружение Timbaland. Попробуйте браузер с 3D-ускорением.';
      }
    }
  };

  if (typeof IntersectionObserver !== 'function') {
    void start();
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    void start();
  }, { rootMargin: '80px 0px' });
  observer.observe(container);
}

initSandbox();

/* ==========================================================================
   Film: one player, three recordings; the progress line of the active
   chapter fills as it plays and the next one starts when it ends.
   A virtual camera pushes in on the part of the editor that matters and a
   caption says what is happening — the recordings themselves stay untouched.
   ========================================================================== */

type Rect = [x: number, y: number, w: number, h: number];

interface Shot {
  t: number;
  rect: Rect;
  key?: string;
  /** Caption at the top when the action is in the bottom-left corner. */
  top?: boolean;
}

const FULL: Rect = [0, 0, 1, 1];
const CAMERA_MAX_ZOOM = 2.2;

// (times in seconds of each recording; rects are fractions of its frame —
// read off frame grids of the actual files)
const CAMERA: Record<string, Shot[]> = {
  groups: [
    { t: 0, rect: FULL },
    { t: 1.4, rect: [0.12, 0.04, 0.6, 0.52], key: 'film.groups.1' },
    { t: 4.6, rect: [0, 0.52, 0.42, 0.46], key: 'film.groups.2' },
    { t: 8.6, rect: [0.26, 0.28, 0.5, 0.4], key: 'film.groups.3' },
    { t: 10.4, rect: [0, 0.52, 0.42, 0.46], key: 'film.groups.4' },
    { t: 13.0, rect: [0.12, 0.04, 0.6, 0.52], key: 'film.groups.5' },
    { t: 16.0, rect: [0, 0.52, 0.42, 0.46], key: 'film.groups.6' },
    { t: 20.4, rect: [0, 0.62, 0.36, 0.38], key: 'film.groups.7', top: true },
    { t: 24.6, rect: FULL },
    { t: 26.6, rect: [0.62, 0.03, 0.38, 0.6], key: 'film.groups.8' },
    { t: 28.2, rect: [0.1, 0.5, 0.55, 0.48], key: 'film.groups.9' },
    { t: 30.0, rect: [0.12, 0.04, 0.6, 0.52], key: 'film.groups.10' },
  ],
  // (trimmed copies in design/home-a/assets: the cursor's idle start is cut —
  // environment by 4.2 s, notes by 1.9 s — and every shot keeps the cursor in view)
  environment: [
    { t: 0, rect: FULL },
    { t: 1.4, rect: [0, 0.53, 0.52, 0.47], key: 'film.environment.1' },
    { t: 3.2, rect: [0, 0.53, 0.52, 0.47], key: 'film.environment.2' },
    { t: 4.4, rect: [0, 0.12, 0.66, 0.88], key: 'film.environment.3' },
    { t: 7.6, rect: [0, 0.64, 0.54, 0.34], key: 'film.environment.4' },
    { t: 12.6, rect: [0, 0.12, 0.66, 0.88], key: 'film.environment.5' },
    { t: 17.4, rect: FULL, key: 'film.environment.6' },
    { t: 20.6, rect: [0.04, 0.02, 0.7, 0.66] },
    { t: 24.4, rect: FULL },
  ],
  notes: [
    { t: 0, rect: [0.44, 0, 0.56, 0.5], key: 'film.notes.1' },
    { t: 1.6, rect: [0.24, 0.02, 0.64, 0.68], key: 'film.notes.2' },
    { t: 3.2, rect: [0.16, 0.52, 0.52, 0.48], key: 'film.notes.3', top: true },
    { t: 6.6, rect: [0.06, 0.2, 0.8, 0.8], key: 'film.notes.4' },
    { t: 8.2, rect: [0.06, 0.46, 0.76, 0.54], key: 'film.notes.5' },
    { t: 10.0, rect: FULL, key: 'film.notes.6' },
    { t: 12.6, rect: [0, 0.2, 0.8, 0.8], key: 'film.notes.7' },
    { t: 15.3, rect: [0.16, 0, 0.84, 0.86], key: 'film.notes.8', top: true },
  ],
};

function cameraTransform(rect: Rect): string {
  const [x, y, w, h] = rect;
  const scale = Math.max(1, Math.min(CAMERA_MAX_ZOOM, 1 / w, 1 / h));
  const clamp = (value: number) => Math.min(0, Math.max(1 - scale, value));
  const tx = clamp(0.5 - (x + w / 2) * scale);
  const ty = clamp(0.5 - (y + h / 2) * scale);
  return `translate3d(${(tx * 100).toFixed(3)}%, ${(ty * 100).toFixed(3)}%, 0) scale3d(${scale.toFixed(4)}, ${scale.toFixed(4)}, 1)`;
}

function initFilm() {
  const film = document.querySelector<HTMLElement>('[data-film]');
  const mediaBox = document.querySelector<HTMLElement>('[data-film-media]');
  const cam = document.querySelector<HTMLElement>('[data-film-cam]');
  const caption = document.querySelector<HTMLElement>('[data-film-caption]');
  const video = document.querySelector<HTMLVideoElement>('[data-film-video]');
  const playBtn = document.querySelector<HTMLButtonElement>('[data-film-play]');
  const fsBtn = document.querySelector<HTMLButtonElement>('[data-film-fs]');
  if (
    film === null || mediaBox === null || cam === null || caption === null
    || video === null || playBtn === null || fsBtn === null
  ) return;

  const chapters = Array.from(film.querySelectorAll<HTMLButtonElement>('[data-chapter]'));
  const sources: Record<string, { mp4: string; poster: string }> = {
    groups: { mp4: `${SHOWS}groups-workflow.mp4`, poster: `${SHOWS}groups-workflow.webp` },
    environment: { mp4: `${SHOWS}environment-workflow.mp4`, poster: `${SHOWS}environment-workflow.webp` },
    notes: { mp4: `${SHOWS}notes-workflow.mp4`, poster: `${SHOWS}notes-workflow.webp` },
  };

  let current = 0;
  let userPaused = reducedMotion;
  let inView = false;
  let shotIndex = -1;

  const bar = (index: number) => chapters[index]?.querySelector<HTMLElement>('[data-chapter-bar]') ?? null;
  const shots = () => CAMERA[chapters[current]?.dataset.chapter ?? ''] ?? [];

  const showShot = (index: number, instant: boolean) => {
    const list = shots();
    const shot = list[index];
    if (shot === undefined) return;
    shotIndex = index;
    cam.classList.toggle('is-instant', instant || reducedMotion);
    cam.style.transform = reducedMotion ? '' : cameraTransform(shot.rect);
    const text = shot.key === undefined ? undefined : t(shot.key);
    if (text === undefined || text === '') {
      caption.classList.remove('is-visible');
    } else if (caption.textContent !== text || !caption.classList.contains('is-visible')) {
      caption.classList.remove('is-visible');
      caption.textContent = text;
      caption.classList.toggle('is-top', shot.top === true);
      // (restart the caption's entrance on the next frame)
      requestAnimationFrame(() => caption.classList.add('is-visible'));
    }
    if (instant) requestAnimationFrame(() => cam.classList.remove('is-instant'));
  };

  const shotAt = (time: number) => {
    const list = shots();
    let index = 0;
    for (const [i, shot] of list.entries()) if (shot.t <= time) index = i;
    return index;
  };

  const syncCamera = () => {
    const index = shotAt(video.currentTime);
    if (index !== shotIndex) showShot(index, false);
  };

  const syncState = () => {
    film.dataset.state = video.paused ? 'paused' : 'playing';
    if (!video.paused) syncCamera();
  };

  const syncPlayback = () => {
    if (userPaused || !inView || document.hidden) video.pause();
    else void video.play().catch(() => {
      userPaused = true;
      syncState();
    });
  };

  const load = (index: number, autoplay: boolean) => {
    const chapter = chapters[index];
    if (chapter === undefined) return;
    const spec = sources[chapter.dataset.chapter ?? ''];
    if (spec === undefined) return;
    current = index;
    for (const [i, other] of chapters.entries()) {
      const active = i === index;
      other.classList.toggle('is-active', active);
      other.setAttribute('aria-selected', String(active));
      other.tabIndex = active ? 0 : -1;
      const b = bar(i);
      if (b !== null) b.style.width = i < index ? '100%' : '0%';
    }
    video.pause();
    video.poster = spec.poster;
    const source = video.querySelector('source');
    if (source !== null) source.src = spec.mp4;
    video.load();
    shotIndex = -1;
    showShot(0, true);
    if (autoplay) syncPlayback();
  };

  for (const [index, chapter] of chapters.entries()) {
    chapter.addEventListener('click', () => {
      userPaused = false;
      load(index, true);
    });
    chapter.addEventListener('keydown', (event) => {
      let next = -1;
      if (event.key === 'ArrowRight') next = (index + 1) % chapters.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + chapters.length) % chapters.length;
      if (next < 0) return;
      event.preventDefault();
      chapters[next]?.focus();
    });
  }

  const toggle = () => {
    userPaused = !video.paused;
    if (userPaused) video.pause();
    else syncPlayback();
  };
  playBtn.addEventListener('click', toggle);
  video.addEventListener('click', toggle);
  video.addEventListener('play', syncState);
  video.addEventListener('pause', syncState);
  video.addEventListener('seeked', () => showShot(shotAt(video.currentTime), true));
  video.addEventListener('timeupdate', () => {
    syncCamera();
    const b = bar(current);
    if (b !== null && Number.isFinite(video.duration) && video.duration > 0) {
      b.style.width = `${(video.currentTime / video.duration) * 100}%`;
    }
  });
  video.addEventListener('ended', () => load((current + 1) % chapters.length, true));
  fsBtn.addEventListener('click', () => {
    if (typeof mediaBox.requestFullscreen === 'function') void mediaBox.requestFullscreen().catch(() => {});
  });

  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver((entries) => {
      for (const entry of entries) {
        inView = entry.isIntersecting;
        syncPlayback();
      }
    }, { threshold: 0.45 }).observe(mediaBox);
  }
  document.addEventListener('visibilitychange', syncPlayback);
  showShot(0, true);
  syncState();

  // (dev hook for checking the framing of a given moment)
  (window as unknown as { __filmAt?: (chapter: number, time: number) => Promise<void> }).__filmAt = async (chapter, time) => {
    userPaused = true;
    if (chapter !== current) load(chapter, false);
    await new Promise<void>((resolve) => {
      if (video.readyState >= 1) resolve();
      else video.addEventListener('loadedmetadata', () => resolve(), { once: true });
    });
    video.currentTime = time;
    await new Promise<void>((resolve) => video.addEventListener('seeked', () => resolve(), { once: true }));
  };
}

initFilm();

/* ==========================================================================
   Workspace: real screenshots; the spotlight moves to the chosen area.
   Region boxes are percentages of each screenshot.
   ========================================================================== */

interface Callout {
  ru: [string, string];
  en: [string, string];
  box: [x: number, y: number, w: number, h: number];
}

interface View {
  src: string;
  width: number;
  height: number;
  alt: [ru: string, en: string];
  callouts: Callout[];
}

const VIEWS: Record<string, View> = {
  lighting: {
    src: `${SHOTS}lighting.webp`,
    width: 1600,
    height: 1424,
    alt: ['Режим света Lumatic: 3D-превью, библиотека эффектов, таймлайн и инспектор', 'Lumatic lighting mode: 3D preview, effect library, timeline and inspector'],
    callouts: [
      {
        ru: ['Таймлайн и слои', 'Эффекты лежат на дорожках групп. Перекрывающиеся слои складываются, клипы можно обрезать и копировать.'],
        en: ['Timeline & layers', 'Effects sit on group lanes. Overlapping layers combine; clips can be trimmed and copied.'],
        box: [0, 53, 74, 33],
      },
      {
        ru: ['Библиотека эффектов', 'Готовые паттерны: волна, «от центра», радужная волна, заливка, строб и другие.'],
        en: ['Effect library', 'Ready-made patterns: wave, from the centre, rainbow wave, fill, strobe and more.'],
        box: [73.5, 9.7, 26, 42.5],
      },
      {
        ru: ['Инспектор эффекта', 'Сдвиг оттенка, шаг между лампами, форма вспышки в начале и в конце — меняются и после размещения.'],
        en: ['Effect inspector', 'Hue shift, step between lamps, flash start and end shapes — all editable after placement.'],
        box: [74, 53, 26, 47],
      },
      {
        ru: ['Кольца и зум', 'Позы колец с углом и шагом и события зума — отдельными блоками на своих дорожках.'],
        en: ['Rings & zoom', 'Ring poses with angle and step, and zoom events, as blocks on their own lanes.'],
        box: [0, 77.5, 74, 6.5],
      },
      {
        ru: ['Живое 3D-превью', 'Сцена обновляется сразу, как только меняется клип или эффект.'],
        en: ['Live 3D preview', 'The stage updates as soon as a clip or an effect changes.'],
        box: [0, 9.5, 73, 43],
      },
    ],
  },
  scene: {
    src: `${SHOTS}scene.webp`,
    width: 1920,
    height: 1221,
    alt: ['Режим сцены Lumatic: 3D-сцена с гизмо, группы Chroma и Noodle Extensions, таймлайн анимаций и инспектор движения', 'Lumatic scene mode: 3D stage with gizmo, Chroma and Noodle Extensions groups, animation timeline and motion inspector'],
    callouts: [
      {
        ru: ['3D-сцена и гизмо', 'Редактирование объектов окружения и своих фигур с 3D-гизмо, верстаком и живыми световыми событиями.'],
        en: ['3D stage & gizmo', 'Edit environment objects and custom shapes directly with 3D gizmos, workbench view and live light events.'],
        box: [0, 9.2, 74.8, 52.8],
      },
      {
        ru: ['Таймлайн анимаций', 'Анимации групп и объектов (вращение, покачивание, качание, пульсация, эквалайзер) с закладками и привязкой к сетке.'],
        en: ['Animation timeline', 'Group and object animations (Spin, Bob, Swing, Pulse, audio equalizer) with bookmarks and beat grid snap.'],
        box: [0, 62.2, 74.8, 24.4],
      },
      {
        ru: ['Дерево сцены и эффекты', 'Вкладки «Сцена», «Эффекты» и «Свои эффекты»: вложенные группы, риги Noodle Extensions (NE) и объекты.'],
        en: ['Scene tree & effects', 'Scene, Effects and My effects tabs: nested groups, Noodle Extensions (NE) pivot rigs and custom objects.'],
        box: [74.8, 9.2, 25.2, 39.2],
      },
      {
        ru: ['Инспектор группы и движения', 'Дублирование и отзеркаливание групп, опора вращения и барабаны параметров эффекта с каскадом.'],
        en: ['Group & motion inspector', 'Duplicate or mirror groups, configure pivot rigs and tune motion parameters and group stagger with drum dials.'],
        box: [74.8, 48.5, 25.2, 51.5],
      },
      {
        ru: ['Слои и спектрограмма', 'Барабан слоёв (All / 0 / 1), шаг сетки, скорость воспроизведения и спектрограмма прямо под дорожками.'],
        en: ['Layers & spectrogram', 'Layer drum (All / 0 / 1), grid snap, playback speed and spectrogram aligned directly below the tracks.'],
        box: [0, 86.2, 74.8, 13.8],
      },
    ],
  },
  notes: {
    src: `${SHOTS}notes.webp`,
    width: 1560,
    height: 990,
    alt: ['Режим нот Lumatic: 3D-трек, сетка, спектрограмма и проверка карты', 'Lumatic notes mode: 3D track, grid, spectrogram and map check'],
    callouts: [
      {
        ru: ['3D-трек', 'Ноты, бомбы и стены на дорожке с номерами битов — так, как их встретит игрок.'],
        en: ['3D track', 'Notes, bombs and walls on a track numbered by beat — the way the player meets them.'],
        box: [0, 9.6, 81, 60.6],
      },
      {
        ru: ['Размещение', 'Тип объекта, направление удара и генератор, который подсказывает паттерны.'],
        en: ['Placement', 'Object type, cut direction and a generator that suggests patterns.'],
        box: [81, 9.6, 19, 49],
      },
      {
        ru: ['Нотный таймлайн', 'Четыре колонки сетки, синхронизированные с песней и курсором.'],
        en: ['Note timeline', 'Four grid columns in sync with the song and the cursor.'],
        box: [15.7, 70.7, 65.7, 15.7],
      },
      {
        ru: ['Спектрограмма', 'Частоты песни прямо под нотами помогают попадать в ритм.'],
        en: ['Spectrogram', 'The song’s frequencies right under the notes help you stay on the rhythm.'],
        box: [15.7, 86.4, 65.7, 11],
      },
    ],
  },
  checks: {
    src: `${SHOTS}checks.webp`,
    width: 2048,
    height: 1302,
    alt: ['Проверка карты в Lumatic: ошибки Handclap и предупреждения отмечены на таймлайне, в 3D и в списке проблем', 'Lumatic map check: Handclap errors and warnings marked on the timeline, in 3D and in the issue list'],
    callouts: [
      {
        ru: ['Список проблем', 'Ошибки и предупреждения по критериям BSMG, BeatLeader и ScoreSaber (с учётом алгоритмов MapCheck). Здесь — ошибка «Handclap»: красная и синяя ноты бьют навстречу друг другу.'],
        en: ['Issue list', 'Errors and warnings based on BSMG, BeatLeader and ScoreSaber criteria (aligned with MapCheck). Here: a Handclap error — the red and blue notes swing into each other.'],
        box: [81.4, 66.2, 18.4, 33.6],
      },
      {
        ru: ['Отметки на таймлайне', 'Проблемные ноты обведены прямо на сетке: красным — ошибка (Handclap), жёлтым — предупреждение (Double directional). При наведении открывается подсказка с причиной.'],
        en: ['Marks on the timeline', 'Problem notes are circled right on the grid: red for an error (Handclap), yellow for a warning (Double directional). Hovering opens a tooltip explaining why.'],
        box: [16.0, 72.2, 22.0, 13.0],
      },
      {
        ru: ['Ноты на 3D-треке', 'Нажатие на проблему выделяет её ноты — и на треке, и на таймлайне.'],
        en: ['Notes on the 3D track', 'Clicking an issue selects its notes — on the track and on the timeline.'],
        box: [13.8, 30.8, 15.6, 25.0],
      },
      {
        ru: ['Сетка 4×3', 'Те же выбранные ноты в сетке: видно направление удара каждой.'],
        en: ['4×3 grid', 'The same selected notes in the grid, each with its cut direction.'],
        box: [81.4, 31.8, 18.2, 23.0],
      },
    ],
  },
  audio: {
    src: `${SHOTS}audio.webp`,
    width: 1600,
    height: 1375,
    alt: ['Свойства карты Lumatic: данные песни, темп, громкость и сложности', 'Lumatic map properties: song data, tempo, volume and difficulties'],
    callouts: [
      {
        ru: ['Темп и сетка', 'BPM с определением, тишина в начале, подгонка сетки и проверка на слух с метрономом.'],
        en: ['Tempo & grid', 'BPM with detection, leading silence, grid fitting and checking by ear with a metronome.'],
        box: [2, 25, 51, 43],
      },
      {
        ru: ['Данные песни и форматы', 'Название, исполнитель и обложка читаются из тегов. Поддерживаются MP3, WAV, FLAC, OGG и M4A с конвертацией в OGG.'],
        en: ['Song data & formats', 'Title, artist and cover come from file tags. Supports MP3, WAV, FLAC, OGG and M4A with OGG conversion.'],
        box: [2, 4.4, 94, 18.5],
      },
      {
        ru: ['Громкость', 'Выравнивание по пику и предупреждение о клиппинге до сохранения.'],
        en: ['Volume', 'Peak levelling and a clipping warning before you save.'],
        box: [2, 71, 51, 14.5],
      },
      {
        ru: ['Сложности', 'Стандарт и одна сабля, NJS, офсет и время реакции с подсказкой по BSMG.'],
        en: ['Difficulties', 'Standard and One Saber, NJS, offset and reaction time with a BSMG hint.'],
        box: [54, 25, 42, 51],
      },
    ],
  },
};

function initInspector() {
  const root = document.querySelector<HTMLElement>('[data-inspect]');
  const list = document.querySelector<HTMLUListElement>('[data-callouts]');
  const img = document.querySelector<HTMLImageElement>('[data-shot-img]');
  const spot = document.querySelector<HTMLElement>('[data-spot]');
  const open = document.querySelector<HTMLButtonElement>('[data-shot-open]');
  const dialog = document.querySelector<HTMLDialogElement>('[data-lightbox]');
  const lbImg = document.querySelector<HTMLImageElement>('[data-lightbox-img]');
  const lbTitle = document.querySelector<HTMLElement>('[data-lightbox-title]');
  const lbClose = document.querySelector<HTMLButtonElement>('[data-lightbox-close]');
  if (
    root === null || list === null || img === null || spot === null || open === null
    || dialog === null || lbImg === null || lbTitle === null || lbClose === null
  ) return;

  const viewTabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-view]'));
  const pick = <T,>(pair: [T, T]) => (lang === 'en' ? pair[1] : pair[0]);
  let view: View = VIEWS.lighting!;
  let viewName = 'lighting';

  const focusCallout = (index: number) => {
    const callout = view.callouts[index];
    if (callout === undefined) return;
    const [x, y, w, h] = callout.box;
    spot.style.setProperty('--x', `${x}%`);
    spot.style.setProperty('--y', `${y}%`);
    spot.style.setProperty('--w', `${w}%`);
    spot.style.setProperty('--h', `${h}%`);
    for (const [i, button] of Array.from(list.querySelectorAll('button')).entries()) {
      button.classList.toggle('is-active', i === index);
      button.setAttribute('aria-pressed', String(i === index));
    }
  };

  const renderView = (name: string) => {
    const next = VIEWS[name];
    if (next === undefined) return;
    view = next;
    viewName = name;
    root.classList.remove('is-ready');
    img.src = next.src;
    img.width = next.width;
    img.height = next.height;
    img.alt = pick(next.alt);
    list.replaceChildren(...next.callouts.map((callout, index) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const [title, text] = pick([callout.ru, callout.en]);
      const strong = document.createElement('strong');
      strong.textContent = title;
      const span = document.createElement('span');
      span.textContent = text;
      button.append(strong, span);
      button.addEventListener('click', () => focusCallout(index));
      button.addEventListener('focus', () => focusCallout(index));
      button.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'mouse') focusCallout(index);
      });
      item.append(button);
      return item;
    }));
    focusCallout(0);
    for (const tab of viewTabs) {
      const active = tab.dataset.view === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
  };

  img.addEventListener('load', () => root.classList.add('is-ready'));
  for (const [index, tab] of viewTabs.entries()) {
    tab.addEventListener('click', () => renderView(tab.dataset.view ?? 'lighting'));
    tab.addEventListener('keydown', (event) => {
      let next = -1;
      if (event.key === 'ArrowRight') next = (index + 1) % viewTabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + viewTabs.length) % viewTabs.length;
      if (next < 0) return;
      event.preventDefault();
      const target = viewTabs[next]!;
      renderView(target.dataset.view ?? 'lighting');
      target.focus();
    });
  }

  open.addEventListener('click', () => {
    lbImg.src = view.src;
    lbImg.alt = pick(view.alt);
    lbTitle.textContent = viewTabs.find((tab) => tab.dataset.view === viewName)?.textContent ?? '';
    dialog.showModal();
  });
  lbClose.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  renderView('lighting');
  if (img.complete && img.naturalWidth > 0) root.classList.add('is-ready');
}

initInspector();

/* ==========================================================================
   Releases (GitHub API, cached for an hour)
   ========================================================================== */

interface Release {
  tag: string;
  body: string;
  date: string | null;
  url: string;
}

const NEWS_URL = 'https://api.github.com/repos/Yougurton/Lumatic/releases?per_page=4';
const NEWS_KEY = 'lumatic.landing.news';
const NEWS_TTL = 60 * 60 * 1000;

function normalizeReleases(value: unknown): Release[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap((entry): Release[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const r = entry as Record<string, unknown>;
    if (typeof r.tag_name !== 'string') return [];
    return [{
      tag: r.tag_name,
      body: typeof r.body === 'string' ? r.body : '',
      date: typeof r.published_at === 'string' ? r.published_at : null,
      url: typeof r.html_url === 'string' ? r.html_url : 'https://github.com/Yougurton/Lumatic/releases',
    }];
  });
}

function renderReleases(releases: Release[]) {
  const list = document.getElementById('st-releases');
  const fallback = document.getElementById('st-releases-fallback');
  if (list === null || fallback === null) return;
  list.setAttribute('aria-busy', 'false');
  if (releases.length === 0) {
    list.hidden = true;
    fallback.hidden = false;
    return;
  }
  const format = new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  list.replaceChildren(...releases.map((release) => {
    const item = document.createElement('article');
    item.className = 'st-release';
    const meta = document.createElement('div');
    meta.className = 'st-release-meta';
    const link = document.createElement('a');
    link.href = release.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = release.tag;
    meta.append(link);
    if (release.date !== null) {
      const parsed = new Date(release.date);
      if (!Number.isNaN(parsed.getTime())) {
        const time = document.createElement('time');
        time.dateTime = release.date;
        time.textContent = format.format(parsed);
        meta.append(time);
      }
    }
    const body = document.createElement('div');
    body.className = 'st-release-body';
    const lines = release.body
      .split(/\r?\n/u)
      .map((line) => line.replace(/^#+\s*/u, '').replace(/^[-*]\s+/u, '').replace(/\*\*/gu, '').trim())
      .filter((line) => line.length > 0)
      .slice(0, 3);
    for (const line of lines.length > 0 ? lines : [t('news.empty')]) {
      const p = document.createElement('p');
      p.textContent = line;
      body.append(p);
    }
    item.append(meta, body);
    return item;
  }));
}

async function loadReleases() {
  try {
    const cached = JSON.parse(localStorage.getItem(NEWS_KEY) ?? 'null') as { at?: unknown; items?: unknown } | null;
    if (cached !== null && typeof cached.at === 'number' && Date.now() - cached.at < NEWS_TTL) {
      const items = normalizeReleases(cached.items);
      if (items.length > 0) {
        renderReleases(items);
        return;
      }
    }
  } catch {
    // (storage unavailable: just fetch)
  }
  try {
    const response = await fetch(NEWS_URL, { headers: { Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const raw: unknown = await response.json();
    try {
      localStorage.setItem(NEWS_KEY, JSON.stringify({ at: Date.now(), items: raw }));
    } catch {
      // (storage unavailable)
    }
    renderReleases(normalizeReleases(raw));
  } catch {
    renderReleases([]);
  }
}

const newsSection = document.getElementById('news');
if (newsSection !== null && typeof IntersectionObserver === 'function') {
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    void loadReleases();
  }, { rootMargin: '400px 0px' });
  observer.observe(newsSection);
} else {
  void loadReleases();
}

/* ==========================================================================
   Full-page section scroll for Hero <-> Features (desktop + mobile)
   ========================================================================== */
function initHeroPageScroll() {
  const hero = document.querySelector<HTMLElement>('.st-hero');
  const features = document.getElementById('features');
  if (hero === null || features === null) return;

  let lockUntil = 0;
  const scrollBehavior = (): ScrollBehavior => (reducedMotion ? 'auto' : 'smooth');
  const interactiveSelector = 'dialog[open], input, select, textarea';

  const tryStep = (down: boolean): boolean => {
    const now = performance.now();
    const y = window.scrollY;
    const heroBottom = hero.offsetTop + hero.offsetHeight;
    const featuresTop = features.offsetTop;

    const inHero = y < heroBottom - 80;
    const atFeaturesTop = !inHero && y >= featuresTop - 120 && y <= featuresTop + 140;

    if (!inHero && !atFeaturesTop) return false;
    if (now < lockUntil) return true;

    if (inHero && down) {
      lockUntil = now + 700;
      window.scrollTo({ top: featuresTop, behavior: scrollBehavior() });
      return true;
    }
    if (atFeaturesTop && !down) {
      lockUntil = now + 700;
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      return true;
    }
    return false;
  };

  window.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(interactiveSelector) !== null) return;
      if (Math.abs(event.deltaY) < 12 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      if (tryStep(event.deltaY > 0)) event.preventDefault();
    },
    { passive: false },
  );

  let touchStartY = 0;
  let touchStartX = 0;
  let touchEligible = false;
  window.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 1) {
        touchEligible = false;
        return;
      }
      const target = event.target as HTMLElement | null;
      touchEligible = target?.closest(interactiveSelector) === null;
      touchStartY = event.touches[0]!.clientY;
      touchStartX = event.touches[0]!.clientX;
    },
    { passive: true },
  );
  window.addEventListener(
    'touchend',
    (event) => {
      if (!touchEligible || event.changedTouches.length !== 1) return;
      const dy = touchStartY - event.changedTouches[0]!.clientY;
      const dx = Math.abs(touchStartX - event.changedTouches[0]!.clientX);
      if (Math.abs(dy) >= 52 && Math.abs(dy) > dx * 1.4) {
        tryStep(dy > 0);
      }
    },
    { passive: true },
  );
}

initHeroPageScroll();
