// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { tr } from '../i18n';
import type { AnyEvent, BoxGroupBlock } from './box-groups';
import { AXIS_NAMES, KIND_NAMES } from './box-group-lanes';
import { serializeV3Block, type GlsMotionPreset } from './gls-document';

/**
 * Compact inspector panel for a picked GLS block, simple clip, or motion/FX card on the timeline:
 * - Simple clips & motion cards get immediate beginner controls + a 1-click "Edit Boxes" promote button.
 * - Native GLS blocks get compact beat/group controls, a 1-click "Edit Boxes" button (opens NativeGlsEditor),
 *   compact box summary, and a collapsible "How it's written into the map" raw JSON view with Copy.
 */

const FILTER_NAMES: Record<number, string> = { 1: 'sections', 2: 'step & offset', 3: 'chunks' };
const SPREAD_NAMES: Record<number, string> = { 1: 'wave', 2: 'step' };
const EASING_NAMES: Record<number, string> = {
  [-1]: 'none',
  0: 'linear',
  1: 'inQuad',
  2: 'outQuad',
  3: 'inOutQuad',
  4: 'inSine',
  5: 'outSine',
  6: 'inOutSine',
};
const MAX_EVENTS_SHOWN = 6;

const easingName = (easing: number) => EASING_NAMES[easing] ?? `ease ${String(easing)}`;

function filterText(box: { indexFilter: { type: number; param0: number; param1: number; reverse: number; chunks: number; random: number; seed: number; limit: number } }): string {
  const f = box.indexFilter;
  const parts: string[] = [];
  const name = FILTER_NAMES[f.type] ?? `type ${String(f.type)}`;
  if (f.type === 2) parts.push(`${name} (${String(f.param0)}, +${String(f.param1)})`);
  else parts.push(`${name} (${String(f.param0)}/${String(f.param1)})`);
  if (f.reverse === 1) parts.push('rev');
  if (f.chunks > 0) parts.push(`${String(f.chunks)}ch`);
  if (f.random !== 0) parts.push(`rnd:${String(f.seed)}`);
  if (f.limit > 0) parts.push(`lim ${String(Math.round(f.limit * 100))}%`);
  return parts.join(', ');
}

function spreadsText(box: { beatDistribution: number; beatDistributionType: number; distribution: number; distributionType: number }): string {
  const time = box.beatDistribution === 0 ? '0b' : `${SPREAD_NAMES[box.beatDistributionType] ?? String(box.beatDistributionType)} ${String(box.beatDistribution)}b`;
  const val = box.distribution === 0 ? '0' : `${SPREAD_NAMES[box.distributionType] ?? String(box.distributionType)} ${String(box.distribution)}`;
  return `t: ${time} · v: ${val}`;
}

function eventText(block: BoxGroupBlock, event: AnyEvent): string {
  const at = `+${String(Math.round(event.relativeJsonTime * 100) / 100)}`;
  if (block.kind === 'color') {
    const color = event as { color: number; brightness: number; easing: number; frequency: number; usePrevious?: number };
    if (color.usePrevious === 1) return `${at} · extend`;
    const lamp = color.color === 0 ? 'L' : color.color === 1 ? 'R' : 'W';
    const trLabel = color.easing === -1 ? 'inst' : 'fade';
    const strobe = color.frequency > 0 ? ` · ${String(color.frequency)}Hz` : '';
    return `${at} · ${lamp} ${String(Math.round(color.brightness * 100))}% ${trLabel}${strobe}`;
  }
  if (block.kind === 'rotation') {
    const turn = event as { rotation: number; direction: number; loop: number; easing: number; usePrevious?: number };
    if (turn.usePrevious === 1) return `${at} · extend`;
    const way = turn.direction === 1 ? 'CW' : turn.direction === 2 ? 'CCW' : 'auto';
    const loops = turn.loop > 0 ? ` +${String(turn.loop)}t` : '';
    return `${at} · ${String(turn.rotation)}° ${way}${loops} (${easingName(turn.easing)})`;
  }
  if (block.kind === 'translation') {
    const move = event as { translation: number; easing: number; usePrevious?: number };
    if (move.usePrevious === 1) return `${at} · extend`;
    return `${at} · ${String(move.translation)} (${easingName(move.easing)})`;
  }
  const effect = event as { value: number; easing: number; usePrevious?: number };
  if (effect.usePrevious === 1) return `${at} · extend`;
  return `${at} · ${String(effect.value)} (${easingName(effect.easing)})`;
}

function renderRawJsonFold(root: HTMLElement, block: BoxGroupBlock, editor?: Editor): void {
  const editable = editor?.findGlsBlock(block.id);
  const rawObj =
    editable !== null && editable !== undefined
      ? serializeV3Block(editable)
      : serializeV3Block({
          id: block.id,
          kind: block.kind,
          group: block.group,
          beat: block.beat,
          boxes: block.boxes,
          ...(block.customData !== undefined ? { customData: block.customData } : {}),
        });
  const jsonText = JSON.stringify(rawObj, null, 2);

  const details = document.createElement('details');
  details.style.marginTop = '8px';
  const summary = document.createElement('summary');
  summary.style.cursor = 'pointer';
  summary.style.fontSize = '11px';
  summary.style.color = '#98a2b8';
  summary.textContent = tr("How it's written into the map");
  details.append(summary);

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'ngls-btn';
  copyBtn.style.margin = '4px 0';
  copyBtn.textContent = tr('Copy JSON');
  copyBtn.addEventListener('click', () => {
    void navigator.clipboard?.writeText(jsonText);
    copyBtn.textContent = tr('Copied');
    setTimeout(() => {
      copyBtn.textContent = tr('Copy JSON');
    }, 1000);
  });
  const pre = document.createElement('pre');
  pre.className = 'env-code';
  pre.style.maxHeight = '180px';
  pre.style.overflow = 'auto';
  pre.style.fontSize = '10px';
  pre.textContent = jsonText;
  details.append(copyBtn, pre);
  root.append(details);
}

/** Compact inspector for the picked GLS block / simple clip / motion card. */
export function renderBoxBlockPanel(
  root: HTMLElement,
  block: BoxGroupBlock,
  groupLabel: string,
  count: number,
  editor?: Editor,
): void {
  const axis = block.axes.length > 0 ? ` ${block.axes.map((a) => AXIS_NAMES[a] ?? String(a)).join('/')}` : '';
  const title = document.createElement('h3');
  title.style.fontSize = '13px';
  title.style.marginBottom = '4px';
  title.textContent = `${groupLabel} — ${tr(KIND_NAMES[block.kind])}${axis}`;
  root.append(title);

  const facts = document.createElement('div');
  facts.className = 'ins-note';
  facts.style.fontSize = '11px';
  facts.textContent = [
    `${tr('Beat')} ${String(Math.round(block.beat * 1000) / 1000)}`,
    `${tr('len')} ${String(Math.round(block.length * 100) / 100)}b`,
    `${String(block.boxes.length)}b/${String(block.events)}e`,
    count > 0 ? `${String(count)} el` : null,
  ]
    .filter((p) => p !== null)
    .join(' · ');
  root.append(facts);

  // Action bar
  if (editor !== undefined) {
    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.flexWrap = 'wrap';
    actions.style.gap = '4px';
    actions.style.margin = '6px 0';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'ngls-btn primary';
    editBtn.textContent = block.id.startsWith('sclip:') || block.id.startsWith('mcard:') ? tr('Open as GLS Block') : tr('Edit Boxes');
    editBtn.addEventListener('click', () => {
      if (block.id.startsWith('sclip:')) {
        const promoted = editor.promoteGlsSimpleClip(block.id.slice('sclip:'.length));
        if (promoted !== null) editor.nativeGlsEditorHook?.(promoted.id);
      } else if (block.id.startsWith('mcard:')) {
        const promoted = editor.promoteGlsMotionCard(block.id.slice('mcard:'.length));
        if (promoted !== null) editor.nativeGlsEditorHook?.(promoted.id);
      } else {
        editor.nativeGlsEditorHook?.(block.id);
      }
    });
    actions.append(editBtn);

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'ngls-btn';
    dupBtn.textContent = tr('Duplicate');
    dupBtn.addEventListener('click', () => {
      editor.duplicateGlsBlocks([block.id], Math.max(editor.snap, Math.ceil(block.length * 4) / 4 || 1));
    });
    actions.append(dupBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ngls-btn danger';
    delBtn.textContent = tr('Delete');
    delBtn.addEventListener('click', () => {
      editor.deleteGlsBlocks([block.id]);
    });
    actions.append(delBtn);

    root.append(actions);

    // Beginner-friendly inline controls for Simple Clip
    if (block.id.startsWith('sclip:')) {
      const clipId = block.id.slice('sclip:'.length);
      const clip = editor.glsDelta().simpleClips.find((c) => c.id === clipId);
      if (clip !== undefined) {
        const grid = document.createElement('div');
        grid.className = 'ngls-ins-grid';

        const addRow = (label: string, el: HTMLElement) => {
          const l = document.createElement('span');
          l.style.color = '#8e97aa';
          l.textContent = label;
          grid.append(l, el);
        };

        const colorSel = document.createElement('select');
        for (const [val, text] of [
          ['left', tr('Left')],
          ['right', tr('Right')],
          ['white', tr('White')],
          ...(editor.glsChromaEnabled() ? ([['custom', tr('Custom RGB (ChromaGLS)')]] as const) : []),
        ]) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = text;
          colorSel.append(opt);
        }
        colorSel.value = clip.color.ref;
        colorSel.addEventListener('change', () => {
          const ref = colorSel.value as 'left' | 'right' | 'white' | 'custom';
          editor.updateGlsSimpleClip(clipId, {
            color: { ...clip.color, ref, ...(ref === 'custom' && clip.color.rgb === undefined ? { rgb: [0.3, 0.7, 1] } : {}) },
          });
        });
        addRow(tr('Color'), colorSel);

        if (editor.glsChromaEnabled() && clip.color.ref === 'custom') {
          const hexIn = document.createElement('input');
          hexIn.type = 'color';
          const rgb = clip.color.rgb ?? [0.3, 0.7, 1];
          hexIn.value = `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
          hexIn.addEventListener('input', () => {
            const hex = hexIn.value;
            const parsed: [number, number, number] = [
              parseInt(hex.slice(1, 3), 16) / 255,
              parseInt(hex.slice(3, 5), 16) / 255,
              parseInt(hex.slice(5, 7), 16) / 255,
            ];
            editor.updateGlsSimpleClip(clipId, { color: { ...clip.color, ref: 'custom', rgb: parsed } }, false);
          });
          addRow(tr('RGB'), hexIn);
        }

        const brIn = document.createElement('input');
        brIn.type = 'number';
        brIn.step = '0.1';
        brIn.min = '0';
        brIn.max = '4';
        brIn.value = String(clip.color.brightness);
        brIn.addEventListener('change', () => {
          editor.updateGlsSimpleClip(clipId, { color: { ...clip.color, brightness: Math.max(0, Number(brIn.value) || 0) } });
        });
        addRow(tr('Brightness'), brIn);

        const startSel = document.createElement('select');
        for (const [val, text] of [['on', tr('On')], ['flash', tr('Flash')], ['fadeIn', tr('Fade in')]]) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = text;
          startSel.append(o);
        }
        startSel.value = clip.startMode;
        startSel.addEventListener('change', () => {
          editor.updateGlsSimpleClip(clipId, { startMode: startSel.value as 'on' | 'flash' | 'fadeIn' });
        });
        addRow(tr('Start'), startSel);

        const endSel = document.createElement('select');
        for (const [val, text] of [['fade', tr('Fade out')], ['off', tr('Off')], ['stay', tr('Stay')]]) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = text;
          endSel.append(o);
        }
        endSel.value = clip.endMode;
        endSel.addEventListener('change', () => {
          editor.updateGlsSimpleClip(clipId, { endMode: endSel.value as 'off' | 'fade' | 'stay' });
        });
        addRow(tr('End'), endSel);

        const strobeIn = document.createElement('input');
        strobeIn.type = 'number';
        strobeIn.step = '1';
        strobeIn.min = '0';
        strobeIn.max = '32';
        strobeIn.value = String(clip.strobe);
        strobeIn.addEventListener('change', () => {
          editor.updateGlsSimpleClip(clipId, { strobe: Math.max(0, Math.round(Number(strobeIn.value) || 0)) });
        });
        addRow(tr('Strobe'), strobeIn);

        root.append(grid);
        renderRawJsonFold(root, block, editor);
        return;
      }
    }

    // Beginner-friendly inline controls for Motion / FX Card
    if (block.id.startsWith('mcard:')) {
      const cardId = block.id.slice('mcard:'.length);
      const card = editor.glsDelta().motionCards.find((c) => c.id === cardId);
      if (card !== undefined) {
        const grid = document.createElement('div');
        grid.className = 'ngls-ins-grid';
        const addRow = (label: string, el: HTMLElement) => {
          const l = document.createElement('span');
          l.style.color = '#8e97aa';
          l.textContent = label;
          grid.append(l, el);
        };

        const presetSel = document.createElement('select');
        for (const [val, text] of [
          ['set', tr('Set')],
          ['fan', tr('Fan')],
          ['wave', tr('Wave')],
          ['alternate', tr('Alternate')],
          ...(card.kind === 'rotation' ? [['spin', tr('Spin')]] : []),
          ['pulse', tr('Pulse')],
          ['reset', tr('Reset to 0')],
        ]) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = text;
          presetSel.append(o);
        }
        presetSel.value = card.preset;
        presetSel.addEventListener('change', () => editor.updateGlsMotionCard(cardId, { preset: presetSel.value as GlsMotionPreset }));
        addRow(tr('Preset'), presetSel);

        const valIn = document.createElement('input');
        valIn.type = 'number';
        valIn.step = card.kind === 'rotation' ? '15' : '0.1';
        valIn.value = String(card.value);
        valIn.addEventListener('change', () => editor.updateGlsMotionCard(cardId, { value: Number(valIn.value) || 0 }));
        addRow(card.kind === 'rotation' ? tr('Angle °') : tr('Value'), valIn);

        const spreadIn = document.createElement('input');
        spreadIn.type = 'number';
        spreadIn.step = card.kind === 'rotation' ? '15' : '0.1';
        spreadIn.value = String(card.spread);
        spreadIn.addEventListener('change', () => editor.updateGlsMotionCard(cardId, { spread: Number(spreadIn.value) || 0 }));
        addRow(tr('Spread'), spreadIn);

        const durIn = document.createElement('input');
        durIn.type = 'number';
        durIn.step = '0.25';
        durIn.min = '0';
        durIn.value = String(card.duration);
        durIn.addEventListener('change', () => editor.updateGlsMotionCard(cardId, { duration: Math.max(0, Number(durIn.value) || 0) }));
        addRow(tr('Duration'), durIn);

        const easeSel = document.createElement('select');
        for (const [id, name] of Object.entries(EASING_NAMES)) {
          const o = document.createElement('option');
          o.value = id;
          o.textContent = name;
          easeSel.append(o);
        }
        easeSel.value = String(card.easing);
        easeSel.addEventListener('change', () => editor.updateGlsMotionCard(cardId, { easing: Number(easeSel.value) || 0 }));
        addRow(tr('Easing'), easeSel);

        root.append(grid);
        renderRawJsonFold(root, block, editor);
        return;
      }
    }

    // Native block quick Beat editor
    const native = editor.findGlsBlock(block.id);
    if (native !== null) {
      const grid = document.createElement('div');
      grid.className = 'ngls-ins-grid';
      const beatLbl = document.createElement('span');
      beatLbl.style.color = '#8e97aa';
      beatLbl.textContent = tr('Beat');
      const beatIn = document.createElement('input');
      beatIn.type = 'number';
      beatIn.step = String(editor.snap);
      beatIn.min = '0';
      beatIn.value = String(Math.round(native.beat * 10000) / 10000);
      beatIn.addEventListener('change', () => {
        const nextBeat = Math.max(0, Number(beatIn.value) || 0);
        editor.upsertGlsBlock({ ...structuredClone(native), beat: nextBeat });
      });
      grid.append(beatLbl, beatIn);
      root.append(grid);
    }
  }

  // Compact box summary
  block.boxes.forEach((box, index) => {
    const head = document.createElement('div');
    head.className = 'gls-heading';
    head.style.fontSize = '11px';
    head.style.marginTop = '6px';
    head.textContent = block.boxes.length > 1 ? `${tr('Box')} ${String(index + 1)}` : tr('Box');
    root.append(head);

    const lines = document.createElement('div');
    lines.className = 'ins-note';
    lines.style.fontSize = '10px';
    for (const line of [`${tr('Filter')}: ${filterText(box)}`, spreadsText(box)]) {
      const row = document.createElement('div');
      row.textContent = line;
      lines.append(row);
    }
    root.append(lines);

    if (box.events.length > 0) {
      const list = document.createElement('div');
      list.className = 'ins-note';
      list.style.fontSize = '10px';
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
    custom.style.fontSize = '10px';
    custom.textContent = tr('Has customData (preserved on save).');
    root.append(custom);
  }

  renderRawJsonFold(root, block, editor);
}
