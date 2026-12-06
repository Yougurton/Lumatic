// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { MOTION_KINDS, type MotionKind, type SceneMotion } from './env-anim';
import { MOTION_NAMES } from './anim-lanes';
import { beatDrumStep, numberDrum } from '../ui/grids';
import { tr } from '../i18n';
import { newId } from '../model';
import { EASINGS } from '../lighting/rings';
import { drawSceneEffectSketch } from './scene-effect-cards';

export interface SceneDeltaKey {
  /** Normalized progress 0..1 inside the preset's duration. */
  t: number;
  delta: [number, number, number];
  easing?: string;
}

/** A reusable user-created Scene animation effect (combining procedural motions and/or relative keyframe deltas). */
export interface SceneEffectPreset {
  id: string;
  name: string;
  /** Default duration in beats (scaled automatically when painted on the timeline). */
  duration: number;
  /** One or more procedural motions with `start`/`end` relative to beat 0. */
  motions: Omit<SceneMotion, 'id' | 'target'>[];
  /** Optional relative delta keyframes for position / rotation / scale (works on any object anywhere in 3D). */
  deltaKeys?: Partial<Record<'position' | 'rotation' | 'scale', SceneDeltaKey[]>>;
}

const STORAGE_KEY = 'lumatic.scenePresets.v1';

/** Loads custom Scene effect presets from global app storage merged with the current map's project presets. */
export function loadScenePresets(editor: Editor): SceneEffectPreset[] {
  let globalList: SceneEffectPreset[] = [];
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (Array.isArray(raw)) globalList = raw as SceneEffectPreset[];
  } catch {
    globalList = [];
  }
  const mapList = editor.project?.scenePresets ?? [];
  const byId = new Map<string, SceneEffectPreset>();
  for (const item of globalList) byId.set(item.id, item);
  for (const item of mapList) if (!byId.has(item.id)) byId.set(item.id, item);
  return [...byId.values()];
}

/** Persists custom Scene effect presets globally (so they work across all maps) and mirrors into current project. */
export function saveScenePresets(editor: Editor, list: SceneEffectPreset[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* ignore storage errors */
  }
  if (editor.project !== null) {
    editor.project.scenePresets = structuredClone(list);
    editor.dirty = true;
  }
  window.dispatchEvent(new Event('lumatic-scene-presets'));
}

export function upsertScenePreset(editor: Editor, preset: SceneEffectPreset) {
  const list = loadScenePresets(editor);
  const idx = list.findIndex((p) => p.id === preset.id);
  if (idx >= 0) list[idx] = structuredClone(preset);
  else list.unshift(structuredClone(preset));
  saveScenePresets(editor, list);
}

export function deleteScenePreset(editor: Editor, id: string) {
  saveScenePresets(editor, loadScenePresets(editor).filter((p) => p.id !== id));
}

/** Captures the currently selected Scene group/subgroup/object's motions + relative keyframes into a reusable preset. */
export function captureScenePresetFromSelection(editor: Editor, name: string): SceneEffectPreset | null {
  const sourceKey = editor.selectedSceneGroupId !== null ? `grp:${editor.selectedSceneGroupId}` : editor.envSelection[0];
  if (sourceKey === undefined) return null;
  const target = editor.animTarget(sourceKey);
  if (target === null) return null;
  const srcMotions = editor.motionsOf(sourceKey);
  const srcAnim = editor.animOf(sourceKey);
  const baseVals = editor.sceneValues(sourceKey);

  const beats: number[] = [];
  for (const m of srcMotions) beats.push(m.start, m.end);
  for (const part of ['position', 'rotation', 'scale'] as const) {
    for (const k of srcAnim?.keys[part] ?? []) beats.push(k.beat);
  }
  if (beats.length === 0) return null;

  const first = Math.min(...beats);
  const last = Math.max(...beats);
  const duration = Math.max(0.5, Math.round((last - first) * 10000) / 10000);

  const motions: Omit<SceneMotion, 'id' | 'target'>[] = srcMotions.map((m) => {
    const { id: _id, target: _t, eqIndex: _ei, eqCount: _ec, ...rest } = structuredClone(m);
    return {
      ...rest,
      start: Math.max(0, Math.round((m.start - first) * 10000) / 10000),
      end: Math.max(0.0625, Math.round((m.end - first) * 10000) / 10000),
    };
  });

  const deltaKeys: SceneEffectPreset['deltaKeys'] = {};
  for (const part of ['position', 'rotation', 'scale'] as const) {
    const list = srcAnim?.keys[part];
    if (list === undefined || list.length === 0) continue;
    const baseVec = baseVals?.[part] ?? (part === 'scale' ? [1, 1, 1] : [0, 0, 0]);
    deltaKeys[part] = list
      .slice()
      .sort((a, b) => a.beat - b.beat)
      .map((k) => {
        const t = duration <= 0 ? 0 : Math.max(0, Math.min(1, (k.beat - first) / duration));
        const delta: [number, number, number] = [
          Math.round(((k.value[0] ?? 0) - baseVec[0]!) * 1000) / 1000,
          Math.round(((k.value[1] ?? 0) - baseVec[1]!) * 1000) / 1000,
          Math.round(((k.value[2] ?? 0) - baseVec[2]!) * 1000) / 1000,
        ];
        return { t, delta, ...(k.easing !== undefined ? { easing: k.easing } : {}) };
      });
  }

  return {
    id: newId('sp'),
    name: name.trim() || tr('Custom effect'),
    duration,
    motions,
    ...(Object.keys(deltaKeys).length > 0 ? { deltaKeys } : {}),
  };
}

/** Interactive modal builder for creating or editing a custom composite Scene animation effect with live preview. */
export function openScenePresetBuilder(
  editor: Editor,
  initial: SceneEffectPreset | null,
  onSave: (preset: SceneEffectPreset) => void,
) {
  const draft: SceneEffectPreset = initial !== null
    ? structuredClone(initial)
    : {
        id: newId('sp'),
        name: tr('My animation effect'),
        duration: 4,
        motions: [{ kind: 'bob', start: 0, end: 4, axis: 1, period: 2, size: 0.6 }],
      };

  const shade = document.createElement('div');
  shade.className = 'ce-shade';
  const dialog = document.createElement('div');
  dialog.className = 'ce-dialog scene-preset-builder';
  dialog.style.cssText = 'width:min(540px, 92vw);max-height:86vh;display:flex;flex-direction:column;gap:10px;padding:14px;overflow:auto';
  shade.append(dialog);

  const close = () => {
    cancelAnimationFrame(raf);
    shade.remove();
  };
  shade.addEventListener('mousedown', (e) => {
    if (e.target === shade) close();
  });

  // Live animated preview canvas
  const previewWrap = document.createElement('div');
  previewWrap.style.cssText = 'display:flex;align-items:center;gap:10px';
  const canvas = Object.assign(document.createElement('canvas'), { width: 260, height: 84 });
  canvas.style.cssText = 'width:260px;height:84px;border-radius:8px;border:1px solid var(--line);background:#10121a;flex-shrink:0';
  const ctx = canvas.getContext('2d')!;
  const metaBox = document.createElement('div');
  metaBox.style.cssText = 'flex:1;display:flex;flex-direction:column;gap:6px';
  const nameInput = Object.assign(document.createElement('input'), { type: 'text', value: draft.name, placeholder: tr('Effect name') });
  nameInput.addEventListener('input', () => (draft.name = nameInput.value));
  const durRow = document.createElement('div');
  durRow.style.cssText = 'display:flex;align-items:center;gap:8px';
  const beatStep = beatDrumStep(editor.snap);
  durRow.append(
    Object.assign(document.createElement('span'), { textContent: tr('Duration, beats'), style: 'font-size:12px;color:var(--dim)' }),
    numberDrum(`spb:dur:${draft.id}`, draft.duration, (next) => {
      const prev = Math.max(0.25, draft.duration);
      draft.duration = Math.max(0.25, next);
      const ratio = draft.duration / prev;
      for (const m of draft.motions) {
        m.start = Math.round(m.start * ratio * 1000) / 1000;
        m.end = Math.max(m.start + 0.125, Math.round(m.end * ratio * 1000) / 1000);
      }
    }, { step: beatStep, min: 0.25, max: 128, beats: true }),
  );
  metaBox.append(nameInput, durRow);
  previewWrap.append(canvas, metaBox);

  const motionsBox = document.createElement('div');
  motionsBox.style.cssText = 'display:flex;flex-direction:column;gap:6px';
  const keysBox = document.createElement('div');
  keysBox.style.cssText = 'display:flex;flex-direction:column;gap:6px';

  const renderBody = () => {
    motionsBox.replaceChildren();
    const mHead = document.createElement('div');
    mHead.style.cssText = 'display:flex;align-items:center;justify-content:space-between';
    mHead.append(Object.assign(document.createElement('strong'), { textContent: tr('Motion layers ({0})', draft.motions.length), style: 'font-size:12px;color:var(--dim)' }));
    const addLayerBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ Add motion layer') });
    addLayerBtn.addEventListener('click', () => {
      draft.motions.push({ kind: 'pulse', start: 0, end: draft.duration, axis: 3, period: 2, size: 0.35 });
      renderBody();
    });
    mHead.append(addLayerBtn);
    motionsBox.append(mHead);

    draft.motions.forEach((m, idx) => {
      const card = document.createElement('div');
      card.style.cssText = 'display:grid;grid-template-columns:1fr auto auto auto auto;gap:6px;align-items:center;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:rgba(255,255,255,0.03)';
      const kindSel = document.createElement('select');
      for (const k of MOTION_KINDS) kindSel.append(Object.assign(document.createElement('option'), { value: k, textContent: tr(MOTION_NAMES[k]) }));
      kindSel.value = m.kind;
      kindSel.addEventListener('change', () => {
        m.kind = kindSel.value as MotionKind;
        if (m.kind === 'audio') {
          m.eqMode = 'eq';
          m.eqAnchorBase = true;
          m.size = 2.4;
          m.axis = 1;
        }
        renderBody();
      });
      const axisSel = document.createElement('select');
      for (const [v, lbl] of [[0, 'X'], [1, 'Y'], [2, 'Z'], [3, tr('all')]] as const) axisSel.append(Object.assign(document.createElement('option'), { value: String(v), textContent: lbl }));
      axisSel.value = String(m.axis);
      axisSel.title = tr('Axis');
      axisSel.addEventListener('change', () => (m.axis = Number(axisSel.value)));
      const sizeInput = Object.assign(document.createElement('input'), { type: 'number', step: '0.1', value: String(m.size), title: tr('Strength / amplitude'), style: 'width:62px' });
      sizeInput.addEventListener('input', () => (m.size = Number(sizeInput.value) || 0));
      const periodInput = Object.assign(document.createElement('input'), { type: 'number', step: '0.25', min: '0.125', value: String(m.period), title: tr('Period, beats'), style: 'width:58px' });
      periodInput.addEventListener('input', () => (m.period = Math.max(0.125, Number(periodInput.value) || 1)));
      const rmBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: '✕', title: tr('Remove layer') });
      rmBtn.addEventListener('click', () => {
        draft.motions.splice(idx, 1);
        renderBody();
      });
      card.append(kindSel, axisSel, sizeInput, periodInput, rmBtn);
      motionsBox.append(card);
    });

    // Relative delta keyframe curve editor (optional)
    keysBox.replaceChildren();
    const kHead = document.createElement('div');
    kHead.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-top:4px';
    const posList = draft.deltaKeys?.position ?? [];
    kHead.append(Object.assign(document.createElement('strong'), { textContent: tr('Relative key points (Δ Position: {0})', posList.length), style: 'font-size:12px;color:var(--dim)' }));
    const addKeyBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ Add key point') });
    addKeyBtn.addEventListener('click', () => {
      draft.deltaKeys ??= {};
      const list = (draft.deltaKeys.position ??= []);
      const nextT = list.length === 0 ? 0 : list.length === 1 ? 0.5 : 1;
      list.push({ t: nextT, delta: [0, list.length === 1 ? 2 : 0, 0], easing: 'easeInOutQuad' });
      list.sort((a, b) => a.t - b.t);
      renderBody();
    });
    kHead.append(addKeyBtn);
    keysBox.append(kHead);

    posList.forEach((pt, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:56px 56px 56px 56px 1fr auto;gap:5px;align-items:center';
      const tIn = Object.assign(document.createElement('input'), { type: 'number', min: '0', max: '100', step: '5', value: String(Math.round(pt.t * 100)), title: tr('Position in effect, %') });
      tIn.addEventListener('input', () => (pt.t = Math.max(0, Math.min(1, (Number(tIn.value) || 0) / 100))));
      const mkAxis = (axis: number, label: string) => {
        const inp = Object.assign(document.createElement('input'), { type: 'number', step: '0.25', value: String(pt.delta[axis]), title: `Δ${label}` });
        inp.addEventListener('input', () => (pt.delta[axis] = Number(inp.value) || 0));
        return inp;
      };
      const easeSel = document.createElement('select');
      for (const [id, title] of EASINGS) easeSel.append(Object.assign(document.createElement('option'), { value: id, textContent: tr(title) }));
      easeSel.value = pt.easing ?? 'easeLinear';
      easeSel.addEventListener('change', () => (pt.easing = easeSel.value === 'easeLinear' ? undefined : easeSel.value));
      const rmBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: '✕' });
      rmBtn.addEventListener('click', () => {
        posList.splice(idx, 1);
        if (posList.length === 0 && draft.deltaKeys !== undefined) delete draft.deltaKeys.position;
        renderBody();
      });
      row.append(tIn, mkAxis(0, 'X'), mkAxis(1, 'Y'), mkAxis(2, 'Z'), easeSel, rmBtn);
      keysBox.append(row);
    });
  };
  renderBody();

  const footer = document.createElement('div');
  footer.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:6px';
  const cancelBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Cancel') });
  cancelBtn.addEventListener('click', close);
  const saveBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: tr('Save effect') });
  saveBtn.addEventListener('click', () => {
    draft.name = nameInput.value.trim() || tr('Custom effect');
    if (draft.motions.length === 0 && (draft.deltaKeys === undefined || Object.keys(draft.deltaKeys).length === 0)) {
      draft.motions.push({ kind: 'bob', start: 0, end: draft.duration, axis: 1, period: 2, size: 0.5 });
    }
    onSave(draft);
    close();
  });
  footer.append(cancelBtn, saveBtn);

  dialog.append(
    Object.assign(document.createElement('h3'), { textContent: initial !== null ? tr('Edit custom animation effect') : tr('Custom animation effect builder'), style: 'margin:0' }),
    previewWrap,
    motionsBox,
    keysBox,
    footer,
  );
  document.body.append(shade);

  const started = performance.now();
  let raf = 0;
  const tick = () => {
    drawSceneEffectSketch(ctx, draft, ((performance.now() - started) / 1000) * 1.8);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
