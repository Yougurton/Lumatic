// SPDX-License-Identifier: GPL-2.0-only
import type {
  EventBox,
  EventBoxGroup,
  FloatFxEvent,
  LightColorEvent,
  LightRotationEvent,
  LightTranslationEvent,
} from '../../engine/core/beatmap/types';
import { convertIndexFilter } from '../../engine/core/lighting/gls-distribution';
import { expandGlsEvents } from '../../engine/core/lighting/gls-events';
import { glsColorTween } from '../../engine/core/lighting/gls-sampling';
import type { Editor } from '../editor';
import { tr } from '../i18n';
import { AXIS_NAMES, KIND_NAMES } from './box-group-lanes';
import type { AnyEvent } from './box-groups';
import { defaultBoxForKind, toEngineEventGroup, type AnyGlsBox, type EditableGlsBlock } from './gls-document';
import { prettyGlsGroupName } from './gls-tabs';

/**
 * Compact Beat Saber-style docked editor for native Beat Saber GLS blocks (color, rotation,
 * translation, FX). Docks cleanly over `#timeline` so the 3D preview above stays visible at all times.
 *
 * Layout:
 *  - Left (150px): Boxes list (upper-box-wins priority, reorder ↑/↓, add/duplicate/delete).
 *  - Middle (215px): Compact IndexFilter + Beat/Value distributions + Axis/Flip (with live 3D filter highlight).
 *  - Right (1fr): Single-row event toolbar + crisp Beat Saber-style event timeline strip (54px) +
 *                 live per-element output preview canvas powered by `expandGlsEvents`.
 */

const EASING_OPTIONS: [number, string][] = [
  [-1, 'None'],
  [0, 'Linear'],
  [1, 'InQuad'],
  [2, 'OutQuad'],
  [3, 'InOutQuad'],
  [4, 'InSine'],
  [5, 'OutSine'],
  [6, 'InOutSine'],
  [7, 'InCubic'],
  [8, 'OutCubic'],
  [9, 'InOutCubic'],
];

const toHex = (rgb: readonly [number, number, number]) =>
  `#${rgb.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('')}`;

export class NativeGlsEditor {
  private dock: HTMLElement | null = null;
  private blockId = '';
  private boxIndex = 0;
  private eventIndex = 0;
  private viewSpan = 4;
  private viewOffset = 0;
  private stripCanvas: HTMLCanvasElement | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private dragEvent: { index: number; startX: number; origBeat: number; moved: boolean } | null = null;
  private resizeHandler = () => this.place();
  private keyHandler = (event: KeyboardEvent) => this.onKey(event);

  constructor(private readonly editor: Editor) {
    editor.nativeGlsEditorHook = (id) => this.open(id);
    editor.onChange((what) => {
      if (this.dock === null) return;
      if (this.currentBlock() === null) {
        this.close();
        return;
      }
      if (what === 'clips' || what === 'all' || what === 'grid') this.render();
    });
  }

  private currentBlock(): EditableGlsBlock | null {
    return this.editor.findGlsBlock(this.blockId);
  }

  private groupDesc(groupId: number) {
    return this.editor.glsGroups().find((g) => g.id === groupId);
  }

  open(id: string): void {
    const block = this.editor.findGlsBlock(id);
    if (block === null) return;
    this.close();
    this.blockId = id;
    this.boxIndex = 0;
    this.eventIndex = 0;
    const maxRel = Math.max(
      2,
      ...block.boxes.flatMap((b) => [b.beatDistribution, ...b.events.map((e) => e.relativeJsonTime)]),
    );
    this.viewSpan = Math.max(2, Math.ceil(maxRel + 1));
    this.viewOffset = 0;

    const dock = document.createElement('div');
    dock.className = 'ngls-dock';
    document.body.append(dock);
    this.dock = dock;
    this.place();
    window.addEventListener('resize', this.resizeHandler);
    window.addEventListener('keydown', this.keyHandler, true);
    this.render();
    this.flashFilteredElements();
  }

  close(): void {
    if (this.dock === null) return;
    this.dock.remove();
    this.dock = null;
    this.stripCanvas = null;
    this.previewCanvas = null;
    this.dragEvent = null;
    window.removeEventListener('resize', this.resizeHandler);
    window.removeEventListener('keydown', this.keyHandler, true);
  }

  private place(): void {
    if (this.dock === null) return;
    const timeline = document.getElementById('timeline');
    if (timeline === null) return;
    const r = timeline.getBoundingClientRect();
    this.dock.style.left = `${String(Math.round(r.left + 4))}px`;
    this.dock.style.top = `${String(Math.round(r.top + 2))}px`;
    this.dock.style.width = `${String(Math.max(420, Math.round(r.width - 8)))}px`;
    this.dock.style.height = `${String(Math.max(200, Math.round(r.height - 6)))}px`;
  }

  private onKey(event: KeyboardEvent): void {
    if (this.dock === null) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target !== null && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const block = this.currentBlock();
      const box = block?.boxes[this.boxIndex];
      if (block !== null && box !== undefined && box.events.length > 1 && this.eventIndex >= 0 && this.eventIndex < box.events.length) {
        event.preventDefault();
        event.stopPropagation();
        this.mutate((b) => {
          b.boxes[this.boxIndex]!.events.splice(this.eventIndex, 1);
          this.eventIndex = Math.max(0, this.eventIndex - 1);
        });
      }
    }
  }

  private mutate(fn: (block: EditableGlsBlock) => void, recordUndo = true): void {
    const cur = this.currentBlock();
    if (cur === null) return;
    const copy = structuredClone(cur);
    fn(copy);
    this.editor.upsertGlsBlock(copy, recordUndo);
    this.render();
  }

  private flashFilteredElements(): void {
    const block = this.currentBlock();
    if (block === null) return;
    const box = block.boxes[this.boxIndex];
    const desc = this.groupDesc(block.group);
    if (box === undefined || desc === undefined || desc.count <= 0) return;
    const filtered = convertIndexFilter(box.indexFilter, desc.count);
    const ids = filtered === null ? [] : [...new Set(filtered.entries.map((item) => item.element))];
    if (ids.length > 0) {
      this.editor.flashLights(ids.map((id) => ({ kind: 'light', type: block.group, id })));
    }
  }

  private render(): void {
    const dock = this.dock;
    const block = this.currentBlock();
    if (dock === null || block === null) return;
    if (block.boxes.length === 0) {
      block.boxes.push(defaultBoxForKind(block.kind, 0));
    }
    this.boxIndex = Math.max(0, Math.min(this.boxIndex, block.boxes.length - 1));
    const box = block.boxes[this.boxIndex]!;
    this.eventIndex = Math.max(0, Math.min(this.eventIndex, Math.max(0, box.events.length - 1)));
    const desc = this.groupDesc(block.group);
    const groupLabel = prettyGlsGroupName(desc?.name ?? '', block.group);

    dock.innerHTML = '';

    // 1. Compact Header (28px)
    const head = document.createElement('div');
    head.className = 'ngls-head';

    const badge = document.createElement('span');
    badge.className = 'ngls-kind-badge';
    badge.textContent = tr(KIND_NAMES[block.kind]);

    const title = document.createElement('span');
    title.className = 'ngls-head-title';
    title.textContent = `${groupLabel}${desc !== undefined ? ` (${String(desc.count)})` : ''}`;

    const beatLbl = document.createElement('span');
    beatLbl.style.color = '#8e97aa';
    beatLbl.style.marginLeft = '8px';
    beatLbl.textContent = tr('Beat');

    const beatIn = document.createElement('input');
    beatIn.type = 'number';
    beatIn.step = String(this.editor.snap || 0.25);
    beatIn.min = '0';
    beatIn.style.width = '64px';
    beatIn.style.height = '20px';
    beatIn.style.background = '#0d0f15';
    beatIn.style.border = '1px solid #2a3142';
    beatIn.style.borderRadius = '3px';
    beatIn.style.color = '#eef2fc';
    beatIn.style.padding = '0 4px';
    beatIn.value = String(Math.round(block.beat * 10000) / 10000);
    beatIn.addEventListener('change', () => {
      this.mutate((b) => {
        b.beat = Math.max(0, Number(beatIn.value) || 0);
      });
    });

    const spanLbl = document.createElement('span');
    spanLbl.style.color = '#8e97aa';
    spanLbl.style.marginLeft = '6px';
    spanLbl.textContent = tr('Span');

    const spanIn = document.createElement('input');
    spanIn.type = 'number';
    spanIn.step = '1';
    spanIn.min = '1';
    spanIn.max = '64';
    spanIn.style.width = '46px';
    spanIn.style.height = '20px';
    spanIn.style.background = '#0d0f15';
    spanIn.style.border = '1px solid #2a3142';
    spanIn.style.borderRadius = '3px';
    spanIn.style.color = '#eef2fc';
    spanIn.style.padding = '0 4px';
    spanIn.value = String(this.viewSpan);
    spanIn.addEventListener('change', () => {
      this.viewSpan = Math.max(1, Math.min(64, Number(spanIn.value) || 4));
      this.drawCanvases();
    });

    const spacer = document.createElement('span');
    spacer.style.flex = '1';

    const highlightBtn = document.createElement('button');
    highlightBtn.type = 'button';
    highlightBtn.className = 'ngls-btn';
    highlightBtn.textContent = `◎ ${tr('Flash filter')}`;
    highlightBtn.addEventListener('click', () => this.flashFilteredElements());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ngls-btn primary';
    closeBtn.textContent = `${tr('Done')} (Esc)`;
    closeBtn.addEventListener('click', () => this.close());

    head.append(badge, title, beatLbl, beatIn, spanLbl, spanIn, spacer, highlightBtn, closeBtn);
    dock.append(head);

    // 2. Body: Boxes | Filter & Spreads | Beat Saber-style Timeline & Preview
    const body = document.createElement('div');
    body.className = 'ngls-body';

    body.append(this.renderBoxesCol(block, desc?.count ?? 0));
    body.append(this.renderParamsCol(block, box, desc));
    body.append(this.renderTimelineCol(block, box));

    dock.append(body);
    requestAnimationFrame(() => this.drawCanvases());
  }

  private renderBoxesCol(block: EditableGlsBlock, count: number): HTMLElement {
    const col = document.createElement('div');
    col.className = 'ngls-boxes';

    const sec = document.createElement('div');
    sec.className = 'ngls-sec-head';
    sec.innerHTML = `<span>${tr('Boxes')} (${String(block.boxes.length)})</span>`;
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'ngls-btn';
    addBtn.textContent = '+';
    addBtn.title = tr('Add event box');
    addBtn.addEventListener('click', () => {
      this.mutate((b) => {
        b.boxes.push(defaultBoxForKind(b.kind, b.boxes[this.boxIndex]?.axis ?? 0));
        this.boxIndex = b.boxes.length - 1;
        this.eventIndex = 0;
      });
    });
    sec.append(addBtn);
    col.append(sec);

    const list = document.createElement('div');
    list.className = 'ngls-box-list';
    block.boxes.forEach((b, idx) => {
      const item = document.createElement('div');
      item.className = `ngls-box-item${idx === this.boxIndex ? ' active' : ''}`;
      const f = b.indexFilter;
      const hitCount = count > 0 ? (convertIndexFilter(f, count)?.entries.length ?? 0) : 0;
      const summary = f.type === 2 ? `Stp ${String(f.param0)}+${String(f.param1)}` : `Div ${String(f.param0)}/${String(f.param1)}`;
      const axisTag = (block.kind === 'rotation' || block.kind === 'translation') ? ` ${AXIS_NAMES[b.axis ?? 0] ?? ''}` : '';

      const left = document.createElement('div');
      left.style.minWidth = '0';
      left.innerHTML = `<div style="font-weight:600">#${String(idx + 1)}${axisTag}</div><div style="font-size:10px;color:#8e97aa">${summary}${count > 0 ? ` · ${String(hitCount)}/${String(count)}` : ''}</div>`;

      const tools = document.createElement('div');
      tools.style.display = 'flex';
      tools.style.gap = '2px';
      if (idx > 0) {
        const up = document.createElement('button');
        up.type = 'button';
        up.className = 'ngls-btn';
        up.textContent = '↑';
        up.title = tr('Move up (higher priority)');
        up.addEventListener('click', (e) => {
          e.stopPropagation();
          this.mutate((bl) => {
            const [moved] = bl.boxes.splice(idx, 1);
            bl.boxes.splice(idx - 1, 0, moved!);
            this.boxIndex = idx - 1;
          });
        });
        tools.append(up);
      }
      if (block.boxes.length > 1) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'ngls-btn danger';
        del.textContent = '×';
        del.title = tr('Delete box');
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.mutate((bl) => {
            bl.boxes.splice(idx, 1);
            this.boxIndex = Math.max(0, Math.min(this.boxIndex, bl.boxes.length - 1));
          });
        });
        tools.append(del);
      }

      item.append(left, tools);
      item.addEventListener('click', () => {
        this.boxIndex = idx;
        this.eventIndex = 0;
        this.render();
        this.flashFilteredElements();
      });
      list.append(item);
    });
    col.append(list);
    return col;
  }

  private renderParamsCol(block: EditableGlsBlock, box: AnyGlsBox, desc: ReturnType<NativeGlsEditor['groupDesc']>): HTMLElement {
    const col = document.createElement('div');
    col.className = 'ngls-params';

    const row = (labelText: string, ...els: HTMLElement[]) => {
      const r = document.createElement('div');
      r.className = 'ngls-row';
      const l = document.createElement('label');
      l.textContent = labelText;
      r.append(l, ...els);
      col.append(r);
    };

    const num = (value: number, step: string, min: number | null, max: number | null, onChange: (v: number) => void) => {
      const i = document.createElement('input');
      i.type = 'number';
      i.step = step;
      if (min !== null) i.min = String(min);
      if (max !== null) i.max = String(max);
      i.value = String(Math.round(value * 1000) / 1000);
      i.addEventListener('change', () => onChange(Number(i.value) || 0));
      return i;
    };

    const sel = (options: [number, string][], value: number, onChange: (v: number) => void) => {
      const s = document.createElement('select');
      for (const [val, txt] of options) {
        const o = document.createElement('option');
        o.value = String(val);
        o.textContent = txt;
        s.append(o);
      }
      s.value = String(value);
      s.addEventListener('change', () => onChange(Number(s.value)));
      return s;
    };

    const chk = (labelText: string, checked: boolean, onChange: (v: boolean) => void) => {
      const w = document.createElement('label');
      w.style.display = 'inline-flex';
      w.style.alignItems = 'center';
      w.style.gap = '4px';
      w.style.fontSize = '10px';
      w.style.color = '#b8c1d4';
      const c = document.createElement('input');
      c.type = 'checkbox';
      c.checked = checked;
      c.addEventListener('change', () => onChange(c.checked));
      w.append(c, document.createTextNode(labelText));
      return w;
    };

    // Axis & Flip for rotation / translation
    if (block.kind === 'rotation' || block.kind === 'translation') {
      const supported = block.kind === 'rotation' ? (desc?.rotationAxes ?? [0, 1, 2]) : (desc?.translationAxes ?? [0, 1, 2]);
      const axisOpts: [number, string][] = (supported.length > 0 ? supported : [0, 1, 2]).map((a) => [a, AXIS_NAMES[a] ?? String(a)]);
      row(
        tr('Axis'),
        sel(axisOpts, box.axis ?? axisOpts[0]![0], (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.axis = v))),
        chk(tr('Flip'), (box.flip ?? 0) !== 0, (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.flip = v ? 1 : 0))),
      );
    }

    // IndexFilter
    const f = box.indexFilter;
    const fHead = document.createElement('div');
    fHead.style.fontSize = '10px';
    fHead.style.fontWeight = '600';
    fHead.style.color = '#7ea8e8';
    fHead.textContent = tr('INDEX FILTER');
    col.append(fHead);

    row(
      tr('Type'),
      sel(
        [
          [1, tr('Division')],
          [2, tr('Step & Offset')],
        ],
        f.type === 2 ? 2 : 1,
        (v) => {
          this.mutate((b) => {
            b.boxes[this.boxIndex]!.indexFilter.type = v;
            if (v === 1 && b.boxes[this.boxIndex]!.indexFilter.param0 < 1) b.boxes[this.boxIndex]!.indexFilter.param0 = 1;
          });
          this.flashFilteredElements();
        },
      ),
    );
    row(
      f.type === 2 ? tr('Offset / Stp') : tr('Sec / Idx'),
      num(f.param0, '1', 0, 256, (v) => {
        this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.param0 = Math.max(0, Math.round(v))));
        this.flashFilteredElements();
      }),
      num(f.param1, '1', 0, 256, (v) => {
        this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.param1 = Math.max(0, Math.round(v))));
        this.flashFilteredElements();
      }),
    );
    row(
      tr('Chunks'),
      num(f.chunks, '1', 0, 64, (v) => {
        this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.chunks = Math.max(0, Math.round(v))));
        this.flashFilteredElements();
      }),
      chk(tr('Rev'), f.reverse === 1, (v) => {
        this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.reverse = v ? 1 : 0));
        this.flashFilteredElements();
      }),
    );
    row(
      tr('Random'),
      sel(
        [
          [0, tr('Off')],
          [1, tr('Keep order')],
          [2, tr('Shuffle')],
        ],
        f.random,
        (v) => {
          this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.random = v));
          this.flashFilteredElements();
        },
      ),
      num(f.seed, '1', 0, 999999, (v) => {
        this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.seed = Math.round(v)));
        this.flashFilteredElements();
      }),
    );
    row(
      tr('Limit %'),
      num(Math.round(f.limit * 100), '5', 0, 100, (v) => {
        this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.limit = Math.max(0, Math.min(1, v / 100))));
        this.flashFilteredElements();
      }),
      sel(
        [
          [0, 'None'],
          [1, 'Dur'],
          [2, 'Dist'],
          [3, 'Both'],
        ],
        f.limitAffectsType,
        (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.indexFilter.limitAffectsType = v)),
      ),
    );

    // Distributions
    const dHead = document.createElement('div');
    dHead.style.fontSize = '10px';
    dHead.style.fontWeight = '600';
    dHead.style.color = '#7ea8e8';
    dHead.style.marginTop = '3px';
    dHead.textContent = tr('DISTRIBUTIONS');
    col.append(dHead);

    row(
      tr('Beat dist'),
      sel(
        [
          [1, tr('Wave')],
          [2, tr('Step')],
        ],
        box.beatDistributionType === 2 ? 2 : 1,
        (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.beatDistributionType = v)),
      ),
      num(box.beatDistribution, '0.25', -64, 64, (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.beatDistribution = v))),
    );
    row(
      block.kind === 'color' ? tr('Bright dist') : block.kind === 'rotation' ? tr('Angle dist') : tr('Val dist'),
      sel(
        [
          [1, tr('Wave')],
          [2, tr('Step')],
        ],
        box.distributionType === 2 ? 2 : 1,
        (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.distributionType = v)),
      ),
      num(box.distribution, block.kind === 'rotation' ? '15' : '0.1', -720, 720, (v) =>
        this.mutate((b) => (b.boxes[this.boxIndex]!.distribution = v)),
      ),
    );
    row(
      tr('Easing'),
      sel(EASING_OPTIONS, box.easing, (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.easing = v))),
      chk(tr('1st'), box.affectFirst === 1, (v) => this.mutate((b) => (b.boxes[this.boxIndex]!.affectFirst = v ? 1 : 0))),
    );

    return col;
  }

  private renderTimelineCol(block: EditableGlsBlock, box: AnyGlsBox): HTMLElement {
    const col = document.createElement('div');
    col.className = 'ngls-timeline-col';

    // Compact single-row event toolbar
    const bar = document.createElement('div');
    bar.className = 'ngls-ev-toolbar';
    const ev = box.events[this.eventIndex];

    const addEvBtn = document.createElement('button');
    addEvBtn.type = 'button';
    addEvBtn.className = 'ngls-btn primary';
    addEvBtn.textContent = `+ ${tr('Event')}`;
    addEvBtn.addEventListener('click', () => {
      this.mutate((b) => {
        const list = b.boxes[this.boxIndex]!.events;
        const last = list[list.length - 1];
        const nextBeat = last !== undefined ? last.relativeJsonTime + Math.max(0.25, this.editor.snap || 0.25) : 0;
        const fresh = structuredClone(last ?? defaultBoxForKind(b.kind).events[0]!);
        fresh.relativeJsonTime = nextBeat;
        list.push(fresh);
        list.sort((a, c) => a.relativeJsonTime - c.relativeJsonTime);
        this.eventIndex = list.indexOf(fresh);
      });
    });
    bar.append(addEvBtn);

    if (ev !== undefined) {
      const relIn = document.createElement('input');
      relIn.type = 'number';
      relIn.step = String(this.editor.snap || 0.25);
      relIn.min = '0';
      relIn.style.width = '54px';
      relIn.title = tr('Relative beat from block start');
      relIn.value = String(Math.round(ev.relativeJsonTime * 1000) / 1000);
      relIn.addEventListener('change', () => {
        this.mutate((b) => {
          const item = b.boxes[this.boxIndex]!.events[this.eventIndex]!;
          item.relativeJsonTime = Math.max(0, Number(relIn.value) || 0);
          b.boxes[this.boxIndex]!.events.sort((a, c) => a.relativeJsonTime - c.relativeJsonTime);
          this.eventIndex = b.boxes[this.boxIndex]!.events.indexOf(item);
        });
      });
      bar.append(document.createTextNode('+b'), relIn);

      if (block.kind === 'color') {
        const ce = ev as LightColorEvent;
        const scheme = this.editor.scheme();
        const transSel = document.createElement('select');
        for (const [val, txt] of [
          ['0', tr('Instant')],
          ['1', tr('Transition')],
          ['2', tr('Extend')],
        ]) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = txt;
          transSel.append(o);
        }
        transSel.value = ce.usePrevious === 1 ? '2' : ce.easing === -1 ? '0' : '1';
        transSel.addEventListener('change', () => {
          this.mutate((b) => {
            const item = b.boxes[this.boxIndex]!.events[this.eventIndex] as LightColorEvent;
            const v = Number(transSel.value);
            item.usePrevious = v === 2 ? 1 : 0;
            item.easing = v === 0 ? -1 : 0;
          });
        });
        bar.append(transSel);

        // Beat Saber color buttons (L / R / W)
        const colors: [number, string, readonly [number, number, number]][] = [
          [0, 'L', scheme.left],
          [1, 'R', scheme.right],
          [2, 'W', scheme.white],
        ];
        for (const [cid, lbl, rgb] of colors) {
          const dot = document.createElement('button');
          dot.type = 'button';
          dot.className = `ngls-color-dot${ce.color === cid ? ' active' : ''}`;
          dot.style.background = toHex(rgb);
          dot.title = lbl;
          dot.addEventListener('click', () => {
            this.mutate((b) => {
              const item = b.boxes[this.boxIndex]!.events[this.eventIndex] as LightColorEvent;
              item.color = cid;
            });
          });
          bar.append(dot);
        }

        const brIn = document.createElement('input');
        brIn.type = 'number';
        brIn.step = '0.1';
        brIn.min = '0';
        brIn.max = '4';
        brIn.style.width = '48px';
        brIn.title = tr('Brightness');
        brIn.value = String(Math.round(ce.brightness * 100) / 100);
        brIn.addEventListener('change', () => {
          this.mutate((b) => {
            (b.boxes[this.boxIndex]!.events[this.eventIndex] as LightColorEvent).brightness = Math.max(0, Number(brIn.value) || 0);
          });
        });
        bar.append(document.createTextNode('☀'), brIn);

        const stIn = document.createElement('input');
        stIn.type = 'number';
        stIn.step = '1';
        stIn.min = '0';
        stIn.max = '32';
        stIn.style.width = '42px';
        stIn.title = tr('Strobe frequency (flashes/beat)');
        stIn.value = String(ce.frequency);
        stIn.addEventListener('change', () => {
          this.mutate((b) => {
            (b.boxes[this.boxIndex]!.events[this.eventIndex] as LightColorEvent).frequency = Math.max(0, Math.round(Number(stIn.value) || 0));
          });
        });
        bar.append(document.createTextNode('⚡'), stIn);

        // ChromaGLS custom color picker when enabled
        if (this.editor.glsChromaEnabled()) {
          const curRgb = Array.isArray(ce.customData?.color) ? (ce.customData.color as number[]) : null;
          const cIn = document.createElement('input');
          cIn.type = 'color';
          cIn.style.width = '22px';
          cIn.style.height = '20px';
          cIn.style.padding = '0';
          cIn.title = tr('ChromaGLS custom RGB color');
          cIn.value = curRgb !== null ? toHex([curRgb[0] ?? 1, curRgb[1] ?? 1, curRgb[2] ?? 1]) : toHex(colors[ce.color]?.[2] ?? [1, 1, 1]);
          cIn.addEventListener('input', () => {
            const hex = cIn.value;
            const rgb = [
              Math.round((parseInt(hex.slice(1, 3), 16) / 255) * 1000) / 1000,
              Math.round((parseInt(hex.slice(3, 5), 16) / 255) * 1000) / 1000,
              Math.round((parseInt(hex.slice(5, 7), 16) / 255) * 1000) / 1000,
            ];
            this.mutate((b) => {
              const item = b.boxes[this.boxIndex]!.events[this.eventIndex] as LightColorEvent;
              item.customData = { ...(item.customData ?? {}), color: [...rgb, Math.max(0, item.brightness)] };
            }, false);
          });
          bar.append(cIn);
        }
      } else if (block.kind === 'rotation') {
        const re = ev as LightRotationEvent;
        const rotIn = document.createElement('input');
        rotIn.type = 'number';
        rotIn.step = '15';
        rotIn.style.width = '56px';
        rotIn.value = String(re.rotation);
        rotIn.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightRotationEvent).rotation = Number(rotIn.value) || 0)));

        const loopIn = document.createElement('input');
        loopIn.type = 'number';
        loopIn.step = '1';
        loopIn.min = '0';
        loopIn.style.width = '40px';
        loopIn.title = tr('Extra loops');
        loopIn.value = String(re.loop);
        loopIn.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightRotationEvent).loop = Math.max(0, Math.round(Number(loopIn.value) || 0)))));

        const dirSel = document.createElement('select');
        for (const [val, txt] of [['0', 'Auto'], ['1', 'CW'], ['2', 'CCW']]) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = txt;
          dirSel.append(o);
        }
        dirSel.value = String(re.direction);
        dirSel.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightRotationEvent).direction = Number(dirSel.value))));

        const easeSel = document.createElement('select');
        for (const [val, txt] of EASING_OPTIONS) {
          const o = document.createElement('option');
          o.value = String(val);
          o.textContent = txt;
          easeSel.append(o);
        }
        easeSel.value = String(re.easing);
        easeSel.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightRotationEvent).easing = Number(easeSel.value))));

        const extLbl = document.createElement('label');
        extLbl.style.display = 'inline-flex';
        extLbl.style.alignItems = 'center';
        extLbl.style.gap = '3px';
        const extChk = document.createElement('input');
        extChk.type = 'checkbox';
        extChk.checked = re.usePrevious === 1;
        extChk.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightRotationEvent).usePrevious = extChk.checked ? 1 : 0)));
        extLbl.append(extChk, document.createTextNode(tr('Ext')));

        bar.append(document.createTextNode('°'), rotIn, document.createTextNode('↻'), loopIn, dirSel, easeSel, extLbl);
      } else if (block.kind === 'translation') {
        const te = ev as LightTranslationEvent;
        const trIn = document.createElement('input');
        trIn.type = 'number';
        trIn.step = '0.1';
        trIn.style.width = '58px';
        trIn.value = String(te.translation);
        trIn.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightTranslationEvent).translation = Number(trIn.value) || 0)));

        const easeSel = document.createElement('select');
        for (const [val, txt] of EASING_OPTIONS) {
          const o = document.createElement('option');
          o.value = String(val);
          o.textContent = txt;
          easeSel.append(o);
        }
        easeSel.value = String(te.easing);
        easeSel.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightTranslationEvent).easing = Number(easeSel.value))));

        const extLbl = document.createElement('label');
        extLbl.style.display = 'inline-flex';
        extLbl.style.alignItems = 'center';
        extLbl.style.gap = '3px';
        const extChk = document.createElement('input');
        extChk.type = 'checkbox';
        extChk.checked = te.usePrevious === 1;
        extChk.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as LightTranslationEvent).usePrevious = extChk.checked ? 1 : 0)));
        extLbl.append(extChk, document.createTextNode(tr('Ext')));

        bar.append(document.createTextNode('Δ'), trIn, easeSel, extLbl);
      } else {
        const fe = ev as FloatFxEvent;
        const valIn = document.createElement('input');
        valIn.type = 'number';
        valIn.step = '0.1';
        valIn.style.width = '58px';
        valIn.value = String(fe.value);
        valIn.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as FloatFxEvent).value = Number(valIn.value) || 0)));

        const easeSel = document.createElement('select');
        for (const [val, txt] of EASING_OPTIONS) {
          const o = document.createElement('option');
          o.value = String(val);
          o.textContent = txt;
          easeSel.append(o);
        }
        easeSel.value = String(fe.easing);
        easeSel.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as FloatFxEvent).easing = Number(easeSel.value))));

        const extLbl = document.createElement('label');
        extLbl.style.display = 'inline-flex';
        extLbl.style.alignItems = 'center';
        extLbl.style.gap = '3px';
        const extChk = document.createElement('input');
        extChk.type = 'checkbox';
        extChk.checked = fe.usePrevious === 1;
        extChk.addEventListener('change', () => this.mutate((b) => ((b.boxes[this.boxIndex]!.events[this.eventIndex] as FloatFxEvent).usePrevious = extChk.checked ? 1 : 0)));
        extLbl.append(extChk, document.createTextNode(tr('Ext')));

        bar.append(document.createTextNode('FX'), valIn, easeSel, extLbl);
      }

      if (box.events.length > 1) {
        const delEv = document.createElement('button');
        delEv.type = 'button';
        delEv.className = 'ngls-btn danger';
        delEv.textContent = '×';
        delEv.title = tr('Delete event');
        delEv.addEventListener('click', () => {
          this.mutate((b) => {
            b.boxes[this.boxIndex]!.events.splice(this.eventIndex, 1);
            this.eventIndex = Math.max(0, this.eventIndex - 1);
          });
        });
        bar.append(delEv);
      }
    }
    col.append(bar);

    // Beat Saber-style compact event timeline strip
    const stripWrap = document.createElement('div');
    stripWrap.className = 'ngls-strip-wrap';
    const strip = document.createElement('canvas');
    stripWrap.append(strip);
    this.stripCanvas = strip;
    this.wireStripEvents(strip);
    col.append(stripWrap);

    // Per-element live output preview canvas
    const prevWrap = document.createElement('div');
    prevWrap.className = 'ngls-preview-wrap';
    const prev = document.createElement('canvas');
    prevWrap.append(prev);
    this.previewCanvas = prev;
    col.append(prevWrap);

    return col;
  }

  private wireStripEvents(canvas: HTMLCanvasElement): void {
    const padL = 12;
    const padR = 12;
    const xToBeat = (x: number, w: number) => this.viewOffset + ((x - padL) / Math.max(1, w - padL - padR)) * this.viewSpan;
    const beatToX = (b: number, w: number) => padL + ((b - this.viewOffset) / this.viewSpan) * Math.max(1, w - padL - padR);
    const snap = (b: number) => {
      const g = Math.max(1 / 64, this.editor.snap || 0.25);
      return Math.max(0, Math.round(b / g) * g);
    };

    canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const block = this.currentBlock();
      const box = block?.boxes[this.boxIndex];
      if (block === null || box === undefined) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      let hit = -1;
      let best = 10;
      box.events.forEach((ev, idx) => {
        const d = Math.abs(beatToX(ev.relativeJsonTime, rect.width) - x);
        if (d < best) {
          best = d;
          hit = idx;
        }
      });
      if (hit >= 0) {
        this.eventIndex = hit;
        this.dragEvent = { index: hit, startX: x, origBeat: box.events[hit]!.relativeJsonTime, moved: false };
        this.editor.seek(block.beat + box.events[hit]!.relativeJsonTime);
        this.render();
      } else {
        // Click empty space -> add new event at snapped beat
        const bAt = snap(xToBeat(x, rect.width));
        this.mutate((bl) => {
          const list = bl.boxes[this.boxIndex]!.events;
          const template = list[this.eventIndex] ?? list[list.length - 1] ?? defaultBoxForKind(bl.kind).events[0]!;
          const fresh = structuredClone(template);
          fresh.relativeJsonTime = bAt;
          list.push(fresh);
          list.sort((a, c) => a.relativeJsonTime - c.relativeJsonTime);
          this.eventIndex = list.indexOf(fresh);
        });
        this.editor.seek(block.beat + bAt);
      }
    });

    canvas.addEventListener('mousemove', (e) => {
      if (this.dragEvent === null) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (Math.abs(x - this.dragEvent.startX) > 3) this.dragEvent.moved = true;
      if (!this.dragEvent.moved) return;
      const nextBeat = e.altKey ? Math.max(0, xToBeat(x, rect.width)) : snap(xToBeat(x, rect.width));
      const idx = this.dragEvent.index;
      this.mutate((bl) => {
        const ev = bl.boxes[this.boxIndex]!.events[idx];
        if (ev !== undefined) ev.relativeJsonTime = nextBeat;
      }, false);
    });

    const endDrag = () => {
      if (this.dragEvent === null) return;
      const wasMoved = this.dragEvent.moved;
      this.dragEvent = null;
      if (wasMoved) {
        this.mutate((bl) => {
          const item = bl.boxes[this.boxIndex]!.events[this.eventIndex];
          bl.boxes[this.boxIndex]!.events.sort((a, c) => a.relativeJsonTime - c.relativeJsonTime);
          if (item !== undefined) this.eventIndex = bl.boxes[this.boxIndex]!.events.indexOf(item);
        }, true);
      }
    };
    window.addEventListener('mouseup', endDrag);

    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const block = this.currentBlock();
      const box = block?.boxes[this.boxIndex];
      if (block === null || box === undefined || box.events.length <= 1) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      let hit = -1;
      let best = 10;
      box.events.forEach((ev, idx) => {
        const d = Math.abs(beatToX(ev.relativeJsonTime, rect.width) - x);
        if (d < best) {
          best = d;
          hit = idx;
        }
      });
      if (hit >= 0) {
        this.mutate((bl) => {
          bl.boxes[this.boxIndex]!.events.splice(hit, 1);
          this.eventIndex = Math.max(0, Math.min(this.eventIndex, bl.boxes[this.boxIndex]!.events.length - 1));
        });
      }
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.25 : 0.8;
        this.viewSpan = Math.max(1, Math.min(64, Math.round(this.viewSpan * factor * 4) / 4));
        this.drawCanvases();
      },
      { passive: false },
    );
  }

  private drawCanvases(): void {
    const block = this.currentBlock();
    const box = block?.boxes[this.boxIndex];
    if (block === null || box === undefined) return;
    this.drawStrip(block, box);
    this.drawElementPreview(block);
  }

  private drawStrip(block: EditableGlsBlock, box: AnyGlsBox): void {
    const canvas = this.stripCanvas;
    if (canvas === null) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padL = 12;
    const padR = 12;
    const usableW = Math.max(1, w - padL - padR);
    const beatToX = (b: number) => padL + ((b - this.viewOffset) / this.viewSpan) * usableW;

    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, w, h);

    // Beat grid lines
    const step = Math.max(1 / 16, this.editor.snap || 0.25);
    const first = Math.floor(this.viewOffset / step) * step;
    const last = this.viewOffset + this.viewSpan;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    for (let b = first; b <= last + 1e-6; b += step) {
      const x = Math.round(beatToX(b)) + 0.5;
      const whole = Math.abs(b - Math.round(b)) < 1e-4;
      ctx.strokeStyle = whole ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.045)';
      ctx.beginPath();
      ctx.moveTo(x, whole ? 0 : 14);
      ctx.lineTo(x, h);
      ctx.stroke();
      if (whole) {
        ctx.fillStyle = '#6f788c';
        ctx.fillText(`+${String(Math.round(b))}`, x + 3, 10);
      }
    }

    // Center track line
    const midY = Math.round(h * 0.62) + 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.moveTo(padL, midY);
    ctx.lineTo(w - padR, midY);
    ctx.stroke();

    // Events (Beat Saber diamond / bar markers + connecting ramp lines)
    const scheme = this.editor.scheme();
    const eventColor = (ev: AnyEvent): string => {
      if (block.kind === 'color') {
        const ce = ev as LightColorEvent;
        if (Array.isArray(ce.customData?.color)) {
          const c = ce.customData.color as number[];
          return toHex([c[0] ?? 1, c[1] ?? 1, c[2] ?? 1]);
        }
        return toHex(ce.color === 0 ? scheme.left : ce.color === 1 ? scheme.right : scheme.white);
      }
      return block.kind === 'rotation' ? '#ffb45a' : block.kind === 'translation' ? '#6aa6ff' : '#7fdc9a';
    };

    const sorted = box.events;
    for (let i = 0; i < sorted.length; i++) {
      const ev = sorted[i]!;
      const x = beatToX(ev.relativeJsonTime);
      const col = eventColor(ev);
      if (i > 0) {
        const prevX = beatToX(sorted[i - 1]!.relativeJsonTime);
        const isFade = block.kind === 'color' ? (ev as LightColorEvent).easing !== -1 : true;
        ctx.strokeStyle = col;
        ctx.globalAlpha = isFade ? 0.55 : 0.2;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(prevX, midY);
        ctx.lineTo(x, midY);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      const sel = i === this.eventIndex;
      const isExt = ev.usePrevious === 1;
      const r = sel ? 6.5 : 5;
      ctx.save();
      ctx.translate(x, midY);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = isExt ? '#0b0d12' : col;
      ctx.strokeStyle = sel ? '#ffffff' : col;
      ctx.lineWidth = sel ? 2 : 1.5;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.strokeRect(-r, -r, r * 2, r * 2);
      ctx.restore();
    }

    // Playhead indicator
    const relHead = this.editor.playhead() - block.beat;
    if (relHead >= this.viewOffset && relHead <= this.viewOffset + this.viewSpan) {
      const px = beatToX(relHead);
      ctx.strokeStyle = '#ff4d6d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }

  private drawElementPreview(block: EditableGlsBlock): void {
    const canvas = this.previewCanvas;
    if (canvas === null) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0a0c10';
    ctx.fillRect(0, 0, w, h);

    const desc = this.groupDesc(block.group);
    const count = Math.max(1, desc?.count ?? 8);
    const padL = 12;
    const padR = 12;
    const usableW = Math.max(1, w - padL - padR);
    const beatToX = (b: number) => padL + ((b - this.viewOffset) / this.viewSpan) * usableW;
    const rowH = h / count;
    const scheme = this.editor.scheme();

    const engineGroup = toEngineEventGroup(block) as EventBoxGroup<EventBox<AnyEvent>>;
    const expanded = expandGlsEvents<AnyEvent, EventBox<AnyEvent>>(
      [engineGroup],
      count,
      block.kind === 'rotation' || block.kind === 'translation' ? (b) => (b as AnyGlsBox).axis ?? 0 : undefined,
    );

    const byEl = new Map<number, typeof expanded>();
    for (const item of expanded) {
      const list = byEl.get(item.element) ?? [];
      list.push(item);
      byEl.set(item.element, list);
    }

    for (let el = 0; el < count; el++) {
      const y = el * rowH;
      ctx.fillStyle = el % 2 === 0 ? 'rgba(255,255,255,0.018)' : 'transparent';
      ctx.fillRect(padL, y, usableW, Math.max(1, rowH - 0.5));
      const events = byEl.get(el);
      if (events === undefined || events.length === 0) continue;

      if (block.kind === 'color') {
        const states = glsColorTween(
          events as unknown as Parameters<typeof glsColorTween>[0],
          (b) => b,
        );
        for (let i = 0; i < states.length; i++) {
          const st = states[i]!;
          if (st.brightness <= 0.01) continue;
          const next = states[i + 1];
          const x0 = beatToX(st.time - block.beat);
          const x1 = beatToX((next?.time ?? st.time + 0.5) - block.beat);
          const rgb = st.color === 0 ? scheme.left : st.color === 1 ? scheme.right : scheme.white;
          const alpha = Math.max(0.15, Math.min(1, st.brightness));
          ctx.fillStyle = `rgba(${String(Math.round(rgb[0] * 255))},${String(Math.round(rgb[1] * 255))},${String(Math.round(rgb[2] * 255))},${String(alpha)})`;
          ctx.fillRect(x0, y + 1, Math.max(2, x1 - x0), Math.max(1.5, rowH - 2));
        }
      } else {
        const accent = block.kind === 'rotation' ? '#ffb45a' : block.kind === 'translation' ? '#6aa6ff' : '#7fdc9a';
        ctx.fillStyle = accent;
        for (const item of events) {
          const x = beatToX(item.jsonTime - block.beat);
          ctx.fillRect(x - 1.5, y + 1, 3, Math.max(2, rowH - 2));
        }
      }
    }
  }
}
