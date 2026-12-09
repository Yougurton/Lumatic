// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { tr } from '../i18n';
import { ask, showMenu } from '../ui/menu';
import { AXIS_NAMES, KIND_NAMES } from './box-group-lanes';
import type { BoxGroupBlock } from './box-groups';
import {
  ACTIVE_TAB_ID,
  addCustomTab,
  addLaneToGlsTab,
  allLanesForGroup,
  BASIC_TAB_ID,
  clearEnvGlsTabTemplate,
  deleteGlsTab,
  duplicateGlsTab,
  prettyGlsGroupName,
  removeLaneFromGlsTab,
  renameGlsTab,
  reorderGlsTab,
  sameGlsLane,
  saveEnvGlsTabTemplate,
  type GlsLaneTab,
  type GlsTabLaneRef,
} from './gls-tabs';

/**
 * Compact Beat Saber-style horizontal tab bar directly above the timeline for GLS environments.
 * Supports switching tabs, creating custom tabs, renaming/reordering/duplicating/deleting tabs,
 * mixing any `(group, kind, axis?)` lanes inside a tab via a searchable popover, saving a layout
 * as the default template for an environment, toggling ChromaGLS, and toggling 3D element numbers.
 */

export class GlsTabsBar {
  private pickerEl: HTMLElement | null = null;
  private dragTabId: string | null = null;
  private closePickerHandler = (event: MouseEvent) => {
    if (this.pickerEl !== null && !this.pickerEl.contains(event.target as Node)) this.closePicker();
  };

  /** Optional callback for 3D element number overlay toggle. */
  onNumbersToggle: ((enabled: boolean) => void) | null = null;
  numbersEnabled = true;

  constructor(
    private readonly editor: Editor,
    private readonly root: HTMLElement,
    private readonly blocksProvider: () => readonly BoxGroupBlock[],
  ) {
    this.root.addEventListener(
      'wheel',
      (event) => {
        const strip = this.root.querySelector<HTMLElement>('.gls-tabs-strip');
        if (strip !== null && Math.abs(event.deltaY) > 0) {
          strip.scrollLeft += event.deltaY;
          event.preventDefault();
        }
      },
      { passive: false },
    );
    editor.onChange((what) => {
      if (what === 'all' || what === 'rows' || what === 'clips' || what === 'selection') this.render();
    });
  }

  private mode(): 'light' | 'scene' {
    return this.editor.envMode ? 'scene' : 'light';
  }

  private closePicker(): void {
    if (this.pickerEl !== null) {
      this.pickerEl.remove();
      this.pickerEl = null;
      window.removeEventListener('mousedown', this.closePickerHandler, true);
    }
  }

  render(): void {
    const editor = this.editor;
    const show = editor.project !== null && editor.tab === 'lights' && editor.isGlsEnvironment();
    this.root.hidden = !show;
    if (!show) {
      this.closePicker();
      return;
    }

    const mode = this.mode();
    const tabs = editor.glsTabs(mode);
    const activeId = editor.activeGlsTabId(mode);
    const blocks = this.blocksProvider();
    const blockCountByLane = new Map<string, number>();
    for (const block of blocks) {
      const axes = block.axes.length > 0 ? block.axes : [undefined];
      for (const axis of axes) {
        const key = `${String(block.group)}:${block.kind}:${axis === undefined ? '' : String(axis)}`;
        blockCountByLane.set(key, (blockCountByLane.get(key) ?? 0) + 1);
      }
    }

    this.root.innerHTML = '';
    const strip = document.createElement('div');
    strip.className = 'gls-tabs-strip';

    for (const tab of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `gls-tab-btn${tab.id === activeId ? ' active' : ''}${tab.system === 'active' ? ' system-active' : tab.system === 'basic' ? ' system-basic' : ''}`;
      if (tab.color !== undefined && tab.id === activeId) btn.style.borderBottomColor = tab.color;

      const label = document.createElement('span');
      label.textContent = tab.system === 'active' ? `★ ${tr(tab.name)}` : tr(tab.name);
      btn.append(label);

      // Compact count badge
      const count = document.createElement('span');
      count.className = 'gls-tab-count';
      if (tab.system === 'active') {
        count.textContent = String(blockCountByLane.size);
      } else if (tab.system === 'basic') {
        count.textContent = '';
      } else {
        let used = 0;
        for (const lane of tab.lanes) {
          const key = `${String(lane.group)}:${lane.kind}:${lane.axis === undefined ? '' : String(lane.axis)}`;
          if ((blockCountByLane.get(key) ?? 0) > 0) used++;
        }
        count.textContent = used > 0 ? `${String(used)}/${String(tab.lanes.length)}` : String(tab.lanes.length);
      }
      if (count.textContent !== '') btn.append(count);

      btn.addEventListener('click', () => {
        editor.setActiveGlsTab(mode, tab.id);
      });

      if (tab.system === undefined) {
        btn.draggable = true;
        btn.title = tr('Click to switch · Double-click to rename · Drag to reorder · Right-click for options');
        btn.addEventListener('dblclick', (event) => {
          event.stopPropagation();
          void this.promptRename(mode, tab);
        });
        btn.addEventListener('dragstart', () => {
          this.dragTabId = tab.id;
        });
        btn.addEventListener('dragover', (event) => {
          if (this.dragTabId !== null && this.dragTabId !== tab.id) event.preventDefault();
        });
        btn.addEventListener('drop', (event) => {
          event.preventDefault();
          if (this.dragTabId !== null && this.dragTabId !== tab.id) {
            const from = this.dragTabId;
            editor.updateGlsTabs(mode, (cur) => reorderGlsTab(cur, from, tab.id));
          }
          this.dragTabId = null;
        });
        btn.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          const envId = editor.row?.environmentId ?? editor.project?.environment ?? '';
          showMenu(event.clientX, event.clientY, [
            { label: tr('Rename tab…'), action: () => void this.promptRename(mode, tab) },
            {
              label: tr('Duplicate tab'),
              action: () => {
                let createdId: string | undefined;
                editor.updateGlsTabs(mode, (cur) => {
                  const res = duplicateGlsTab(cur, tab.id);
                  createdId = res.created?.id;
                  return res.tabs;
                });
                if (createdId !== undefined) editor.setActiveGlsTab(mode, createdId);
              },
            },
            {
              label: tr('Delete tab'),
              action: () => {
                editor.updateGlsTabs(mode, (cur) => deleteGlsTab(cur, tab.id), ACTIVE_TAB_ID);
              },
            },
            null,
            {
              label: tr('Save tabs as default for this environment'),
              action: () => {
                saveEnvGlsTabTemplate(envId, mode, editor.glsTabs(mode));
                editor.setStatus(tr('Saved GLS tab layout as default for {0}', envId));
              },
            },
            {
              label: tr('Reset environment tabs to default'),
              action: () => {
                clearEnvGlsTabTemplate(envId, mode);
                editor.resetGlsTabs(mode);
              },
            },
          ]);
        });
      } else {
        btn.title =
          tab.system === 'active'
            ? tr('Shows only lanes that currently have GLS blocks in this map')
            : tr('Working basic tracks (Color Boost, environment switches, BPM)');
      }

      strip.append(btn);
    }

    const actions = document.createElement('div');
    actions.className = 'gls-tabs-actions';

    // + New tab
    const addTabBtn = document.createElement('button');
    addTabBtn.type = 'button';
    addTabBtn.className = 'gls-tab-tool';
    addTabBtn.textContent = '+';
    addTabBtn.title = tr('Create a new custom GLS tab');
    addTabBtn.addEventListener('click', () => {
      void (async () => {
        const name = await ask(tr('New GLS tab name'), tr('Custom tab'));
        if (name === null || name.trim() === '') return;
        let createdId: string | undefined;
        editor.updateGlsTabs(mode, (cur) => {
          const res = addCustomTab(cur, name);
          createdId = res.created.id;
          return res.tabs;
        });
        if (createdId !== undefined) editor.setActiveGlsTab(mode, createdId);
      })();
    });
    actions.append(addTabBtn);

    // + Lanes picker (available on editable tabs)
    const activeTab = tabs.find((t) => t.id === activeId);
    if (activeTab !== undefined && activeTab.system === undefined) {
      const lanesBtn = document.createElement('button');
      lanesBtn.type = 'button';
      lanesBtn.className = 'gls-tab-tool';
      lanesBtn.textContent = `+ ${tr('Lanes')}`;
      lanesBtn.title = tr('Add or remove GLS group lanes (color, rotation, translation, FX) in this tab');
      lanesBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openLanePicker(lanesBtn, mode, activeTab);
      });
      actions.append(lanesBtn);
    }

    // 3D element numbers toggle (#)
    const numBtn = document.createElement('button');
    numBtn.type = 'button';
    numBtn.className = `gls-tab-tool${this.numbersEnabled ? ' on' : ''}`;
    numBtn.textContent = '#';
    numBtn.title = tr('Show element numbers (1..N) in 3D when a GLS group is highlighted');
    numBtn.addEventListener('click', () => {
      this.numbersEnabled = !this.numbersEnabled;
      this.onNumbersToggle?.(this.numbersEnabled);
      this.render();
    });
    actions.append(numBtn);

    // ChromaGLS toggle (v3 only)
    const isV4 = editor.fileVersion === '4';
    const chromaBtn = document.createElement('button');
    chromaBtn.type = 'button';
    const chromaOn = editor.glsChromaEnabled() && !isV4;
    chromaBtn.className = `gls-tab-tool${chromaOn ? ' chroma-on' : ''}`;
    chromaBtn.textContent = chromaOn ? 'ChromaGLS' : 'GLS';
    chromaBtn.disabled = isV4;
    chromaBtn.title = isV4
      ? tr('ChromaGLS is only supported in v3 maps')
      : chromaOn
        ? tr('ChromaGLS enabled (custom RGB/HSV colors in v3 GLS blocks). Click for pure vanilla GLS')
        : tr('Pure vanilla Beat Saber GLS (no mods). Click to enable ChromaGLS custom colors (v3)');
    chromaBtn.addEventListener('click', () => {
      editor.setGlsChromaEnabled(!editor.glsChromaEnabled());
      this.render();
    });
    actions.append(chromaBtn);

    this.root.append(strip, actions);
  }

  private async promptRename(mode: 'light' | 'scene', tab: GlsLaneTab): Promise<void> {
    const next = await ask(tr('Rename tab'), tab.name);
    if (next === null || next.trim() === '') return;
    this.editor.updateGlsTabs(mode, (cur) => renameGlsTab(cur, tab.id, next));
  }

  private openLanePicker(anchor: HTMLElement, mode: 'light' | 'scene', tab: GlsLaneTab): void {
    this.closePicker();
    const groups = this.editor.glsGroups();
    const rect = anchor.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = 'gls-lane-picker';
    pop.style.left = `${String(Math.max(8, Math.min(window.innerWidth - 320, rect.left - 180)))}px`;
    pop.style.top = `${String(Math.max(8, rect.bottom + 4))}px`;

    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = tr('Filter groups by name or ID…');
    const list = document.createElement('div');
    list.className = 'gls-lane-picker-list';

    const renderList = () => {
      const q = search.value.trim().toLowerCase();
      const latestTab = this.editor.glsTabs(mode).find((t) => t.id === tab.id) ?? tab;
      list.innerHTML = '';
      for (const group of groups) {
        const pretty = prettyGlsGroupName(group.name, group.id);
        if (q !== '' && !pretty.toLowerCase().includes(q) && !String(group.id).includes(q)) continue;
        const all = allLanesForGroup(group);
        if (all.length === 0) continue;

        const card = document.createElement('div');
        card.className = 'gls-lp-group';
        const head = document.createElement('div');
        head.className = 'gls-lp-head';
        head.innerHTML = `<span>${pretty}</span><span class="gls-tab-count">#${String(group.id)} · ${String(group.count)}</span>`;
        card.append(head);

        const chips = document.createElement('div');
        chips.className = 'gls-lp-chips';
        for (const lane of all) {
          const isIn = latestTab.lanes.some((l) => sameGlsLane(l, lane));
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `gls-lp-chip${isIn ? ' in' : ''}`;
          const axis = lane.axis !== undefined ? ` ${AXIS_NAMES[lane.axis] ?? String(lane.axis)}` : '';
          chip.textContent = `${isIn ? '✓ ' : '+ '}${tr(KIND_NAMES[lane.kind])}${axis}`;
          chip.addEventListener('click', () => {
            this.toggleLane(mode, tab.id, lane, isIn);
            renderList();
          });
          chips.append(chip);
        }
        card.append(chips);
        list.append(card);
      }
    };

    search.addEventListener('input', renderList);
    pop.append(search, list);
    document.body.append(pop);
    this.pickerEl = pop;
    renderList();
    search.focus();
    window.addEventListener('mousedown', this.closePickerHandler, true);
  }

  private toggleLane(mode: 'light' | 'scene', tabId: string, lane: GlsTabLaneRef, currentlyIn: boolean): void {
    this.editor.updateGlsTabs(mode, (cur) => (currentlyIn ? removeLaneFromGlsTab(cur, tabId, lane) : addLaneToGlsTab(cur, tabId, lane)));
  }
}

export { ACTIVE_TAB_ID, BASIC_TAB_ID };
