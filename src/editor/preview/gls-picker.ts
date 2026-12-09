// SPDX-License-Identifier: GPL-2.0-only
import { Raycaster, Vector2, Vector3 } from 'three';
import type { Editor } from '../editor';
import { tr } from '../i18n';
import { addLaneToGlsTab, defaultLanesForGroup, findTabForGlsGroup, prettyGlsGroupName } from '../lighting/gls-tabs';
import type { Preview } from './preview';

/**
 * 3D viewport click-to-pick and numbered element badges (`1..N`) for native Beat Saber GLS groups.
 *
 * - Clicking a lamp/laser in 3D (when on a GLS environment in Lights mode) finds the closest GLS
 *   element target along the camera ray, flashes the element & group in 3D, renders crisp numbered
 *   element badges (`1..N`) over the viewport, and shows a compact action pill to jump to or add
 *   the group's lanes into the active GLS timeline tab.
 */

export class GlsViewportPicker {
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly tmpWorld = new Vector3();
  private readonly tmpProj = new Vector3();
  private downPos: { x: number; y: number } | null = null;
  private activeGroupId: number | null = null;
  private activeElementId: number | null = null;
  private raf = 0;
  numbersEnabled = true;

  constructor(
    private readonly editor: Editor,
    private readonly preview: Preview,
    private readonly canvas: HTMLCanvasElement,
    private readonly overlay: HTMLElement,
    private readonly pill: HTMLElement,
  ) {
    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !this.canPick()) return;
      this.downPos = { x: e.clientX, y: e.clientY };
    });
    this.canvas.addEventListener('mouseup', (e) => {
      if (e.button !== 0 || this.downPos === null || !this.canPick()) {
        this.downPos = null;
        return;
      }
      const dist = Math.hypot(e.clientX - this.downPos.x, e.clientY - this.downPos.y);
      this.downPos = null;
      if (dist > 5) return;
      this.pickAt(e.clientX, e.clientY);
    });
    this.editor.onChange((what) => {
      if (what === 'all' && !this.editor.isGlsEnvironment()) this.clear();
    });
  }

  private canPick(): boolean {
    return this.editor.project !== null && this.editor.tab === 'lights' && !this.editor.envMode && this.editor.isGlsEnvironment();
  }

  setNumbersEnabled(enabled: boolean): void {
    this.numbersEnabled = enabled;
    if (!enabled) this.overlay.innerHTML = '';
    else if (this.activeGroupId !== null) this.renderOverlay();
  }

  showGroup(groupId: number, elementId: number | null = null): void {
    this.activeGroupId = groupId;
    this.activeElementId = elementId;
    this.renderPill();
    this.startLoop();
  }

  clear(): void {
    this.activeGroupId = null;
    this.activeElementId = null;
    this.pill.hidden = true;
    this.pill.innerHTML = '';
    this.overlay.innerHTML = '';
    if (this.raf !== 0) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private pickAt(clientX: number, clientY: number): void {
    const targets = this.preview.glsGroupTargets();
    if (targets.length === 0) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const cam = this.preview.view.viewCamera;
    cam.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc, cam);

    // Closest GLS target within a generous screen-space hit radius (works for thin lasers & parametric boxes!)
    const clickX = clientX - rect.left;
    const clickY = clientY - rect.top;
    let best: { groupId: number; elementId: number; score: number } | null = null;
    const maxPx = 28;

    for (const target of targets) {
      target.node.getWorldPosition(this.tmpWorld);
      this.tmpProj.copy(this.tmpWorld).project(cam);
      if (this.tmpProj.z < -1 || this.tmpProj.z > 1) continue;
      const sx = (this.tmpProj.x * 0.5 + 0.5) * rect.width;
      const sy = (-this.tmpProj.y * 0.5 + 0.5) * rect.height;
      const dPx = Math.hypot(sx - clickX, sy - clickY);
      if (dPx > maxPx) continue;
      const score = dPx + this.tmpProj.z * 4;
      if (best === null || score < best.score) {
        best = { groupId: target.groupId, elementId: target.elementId, score };
      }
    }

    if (best === null) {
      this.clear();
      return;
    }

    this.activeGroupId = best.groupId;
    this.activeElementId = best.elementId;
    const desc = this.editor.glsGroups().find((g) => g.id === best!.groupId);
    const count = desc?.count ?? 1;
    // Flash picked element prominently, then whole group
    this.editor.flashLights(Array.from({ length: count }, (_, id) => ({ kind: 'light', type: best!.groupId, id })));
    this.renderPill();
    this.startLoop();
  }

  private renderPill(): void {
    if (this.activeGroupId === null) {
      this.pill.hidden = true;
      return;
    }
    const groupId = this.activeGroupId;
    const desc = this.editor.glsGroups().find((g) => g.id === groupId);
    const label = prettyGlsGroupName(desc?.name ?? '', groupId);
    const elPart = this.activeElementId !== null ? ` · #${String(this.activeElementId + 1)}` : '';

    this.pill.innerHTML = '';
    const text = document.createElement('span');
    text.textContent = `${label}${elPart}`;

    const mode: 'light' | 'scene' = this.editor.envMode ? 'scene' : 'light';
    const tabs = this.editor.glsTabs(mode);
    const activeTabId = this.editor.activeGlsTabId(mode);
    const activeTab = tabs.find((t) => t.id === activeTabId);
    const targetTab = findTabForGlsGroup(tabs, groupId);

    this.pill.append(text);

    if (targetTab !== null && targetTab.id !== activeTabId) {
      const goBtn = document.createElement('button');
      goBtn.type = 'button';
      goBtn.className = 'ngls-btn primary';
      goBtn.textContent = `${tr('Tab')}: ${targetTab.name}`;
      goBtn.addEventListener('click', () => {
        this.editor.setActiveGlsTab(mode, targetTab.id);
      });
      this.pill.append(goBtn);
    }

    if (activeTab !== undefined && activeTab.system === undefined && desc !== undefined) {
      const lanes = defaultLanesForGroup(desc, mode);
      if (lanes.length > 0) {
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'ngls-btn';
        addBtn.textContent = `+ ${tr('Add to tab')}`;
        addBtn.addEventListener('click', () => {
          this.editor.updateGlsTabs(mode, (cur) => {
            let next = cur;
            for (const lane of lanes) next = addLaneToGlsTab(next, activeTab.id, lane);
            return next;
          });
        });
        this.pill.append(addBtn);
      }
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ngls-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.clear());
    this.pill.append(closeBtn);
    this.pill.hidden = false;
  }

  private startLoop(): void {
    if (this.raf !== 0) return;
    const tick = () => {
      if (this.activeGroupId === null || !this.canPick()) {
        this.overlay.innerHTML = '';
        this.raf = 0;
        return;
      }
      this.renderOverlay();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private renderOverlay(): void {
    if (!this.numbersEnabled || this.activeGroupId === null) {
      this.overlay.innerHTML = '';
      return;
    }
    const groupId = this.activeGroupId;
    const targets = this.preview.glsGroupTargets().filter((t) => t.groupId === groupId);
    const rect = this.canvas.getBoundingClientRect();
    const cam = this.preview.view.viewCamera;
    if (rect.width <= 0 || rect.height <= 0 || targets.length === 0) {
      this.overlay.innerHTML = '';
      return;
    }

    this.overlay.innerHTML = '';
    const maxLabels = Math.min(targets.length, 48);
    for (let i = 0; i < maxLabels; i++) {
      const t = targets[i]!;
      t.node.getWorldPosition(this.tmpWorld);
      this.tmpProj.copy(this.tmpWorld).project(cam);
      if (this.tmpProj.z < -1 || this.tmpProj.z > 1) continue;
      const sx = (this.tmpProj.x * 0.5 + 0.5) * rect.width;
      const sy = (-this.tmpProj.y * 0.5 + 0.5) * rect.height;
      if (sx < 8 || sx > rect.width - 8 || sy < 8 || sy > rect.height - 8) continue;
      const badge = document.createElement('span');
      badge.className = 'gls-el-badge';
      if (t.elementId === this.activeElementId) {
        badge.style.borderColor = '#ffd166';
        badge.style.color = '#ffe599';
      }
      badge.style.left = `${String(Math.round(sx))}px`;
      badge.style.top = `${String(Math.round(sy))}px`;
      badge.textContent = String(t.elementId + 1);
      this.overlay.append(badge);
    }
  }
}
