// SPDX-License-Identifier: GPL-2.0-only
import type { EnvironmentData } from '../../engine/renderer/environment/types';
import type { Editor } from '../editor';
import type { SceneNode } from './env-scene';
import { MOTION_NAMES } from './anim-lanes';
import { checkScene } from './env-checks';
import { exportEnvironmentDialog, galleryDialog, importEnvironmentFile, settingsDialog } from './env-share';
import { ANIM_PARTS, ALL_PARTS, animRuns, hasKeys, isPeriodic, MOTION_KINDS, type AnimPart, type SceneMotion } from './env-anim';
import { EASINGS } from '../lighting/rings';
import { ARRAY_KINDS, arrayCount, defaultArray, mirrored, type ArrayKind, type SceneArray } from './env-array';
import { collectSceneTracks, copyName, expandObjects, isLightShader, LOOKUP_METHODS, modsFragment, materialCommand, objectCommand, SCENE_GROUP_COLORS, sceneCommand, sceneGroupMembers, SHADERS, SHAPES, type LookupMethod, type SceneGroup, type SceneMaterial, type SceneObject, type ScenePivot, type Shader, type Shape } from './environment-mods';
import { GROUP_ORDER_NAMES, GROUP_ORDERS, type AudioBand, type GroupOrder, type VisibilityMode, type VisibilityStyle } from './scene-clips';
import { drawSceneEffectSketch, SCENE_EFFECT_CARDS, type SceneEffectCard } from './scene-effect-cards';
import { captureScenePresetFromSelection, deleteScenePreset, loadScenePresets, openScenePresetBuilder, upsertScenePreset, type SceneEffectPreset } from './scene-presets';
import { beatDrumStep, numberDrum, seedControl } from '../ui/grids';
import { tr } from '../i18n';
import { ask, showMenu } from '../ui/menu';
import { newId } from '../model';
import { classicGroupName } from '../map/names';

export const SHAPE_NAMES: Record<Shape, string> = { Cube: 'Cube', Sphere: 'Sphere', Cylinder: 'Cylinder', Capsule: 'Capsule', Plane: 'Plane', Quad: 'Quad', Triangle: 'Triangle' };
const SHADER_NAMES: Record<Shader, string> = {
  Standard: 'Standard',
  Glowing: 'Glowing',
  OpaqueLight: 'Light (opaque)',
  TransparentLight: 'Light (transparent)',
  BaseWater: 'Water',
  BTSPillar: 'BTS pillar',
  BillieWater: 'Billie water',
  WaterfallMirror: 'Waterfall mirror',
  InterscopeConcrete: 'Concrete',
  InterscopeCar: 'Car',
};

const ARRAY_NAMES: Record<ArrayKind, string> = { row: 'Row', circle: 'Around a circle', grid: 'Grid', line: 'Along a line', scatter: 'Scatter' };
/** How a material's kind looks on its tile (a rough picture of it). */
const SHADER_LOOK: Record<Shader, string> = {
  Standard: 'linear-gradient(135deg, #8a8d96, #3c3f47)',
  Glowing: 'radial-gradient(circle at 50% 45%, #ffffff, #9fd0ff 55%, #2b4a6b)',
  OpaqueLight: 'linear-gradient(90deg, #15171c 30%, #ffe9a8 42%, #fff 50%, #ffe9a8 58%, #15171c 70%)',
  TransparentLight: 'linear-gradient(90deg, transparent 30%, rgba(160,220,255,0.75) 50%, transparent 70%), repeating-conic-gradient(#22252c 0 25%, #2d3038 0 50%) 0 0 / 10px 10px',
  BaseWater: 'linear-gradient(180deg, #0c2a44, #1f6f9c 60%, #7fd0e8)',
  BTSPillar: 'linear-gradient(90deg, #2a1838, #b06ad0 50%, #2a1838)',
  BillieWater: 'linear-gradient(180deg, #10201c, #2f6f5c 60%, #9fe0c0)',
  WaterfallMirror: 'linear-gradient(160deg, #dfe8f0, #6f8090 45%, #e8f0f8 55%, #50606c)',
  InterscopeConcrete: 'repeating-linear-gradient(45deg, #6c6a66 0 4px, #605e5a 4px 8px)',
  InterscopeCar: 'linear-gradient(160deg, #c02030, #50080f 60%, #ff8090)',
};

/** The player's colours a material can take. */
const PLAYER_COLORS: [string, string][] = [
  ['', 'none — its own colour'],
  ['baseNote0Color', 'left notes'],
  ['baseNote1Color', 'right notes'],
  ['baseSaberAColor', 'left saber'],
  ['baseSaberBColor', 'right saber'],
  ['baseObstaclesColor', 'walls'],
  ['baseEnvironmentColor0', 'left lights'],
  ['baseEnvironmentColor1', 'right lights'],
  ['baseEnvironmentColorW', 'white lights'],
];

const hex = (color: readonly number[]) => `#${color.slice(0, 3).map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('')}`;
const fromHex = (value: string): [number, number, number] => [1, 3, 5].map((at) => Math.round((Number.parseInt(value.slice(at, at + 2), 16) / 255) * 1000) / 1000) as [number, number, number];
/** A name without its number among its like: "Light (4)" → "Light". */
const baseName = (name: string) => name.replace(/ \(\d+\)$/u, '');

/**
 * The Environment side's panels. Left: the scene — the objects added (copies, shapes), the materials,
 * and the game's environment as a tree (search, the changed ones only; a click picks, Ctrl adds or
 * takes off, Shift picks all from the last one to this; the eye hides an object in the game). Right:
 * what's picked — where it stands, how it's turned and sized (drums: every picked one changed by as
 * much), its shape, material and lamp, a material's look — and how it's written into the map.
 */
export class EnvPanel {
  private data: EnvironmentData | null = null;
  private dataFor = '';
  private readonly open = new Set<number>();
  private readonly openArrays = new Set<string>();
  private readonly collapsedSceneGroups = new Set<string>();
  private readonly collapsed = new Set<string>(['tracks']);
  private dragKeys: string[] = [];
  private dragGroupId: string | null = null;
  private search = '';
  private changedOnly = false;
  private readonly list = document.createElement('div');
  private readonly count = document.createElement('div');
  /** The scene's check: what's wrong with it. */
  private readonly checks = document.createElement('details');
  private shownKey = '';
  /** What the right panel was drawn for (the same again: it stays scrolled where it was). */
  private inspectorShows = '';
  /** The keys of the tree's lines as shown, top to bottom (Shift picks a stretch of them). */
  private order: string[] = [];
  /** The line a Shift + click's stretch starts from (the last one clicked plainly). */
  private anchor: string | null = null;
  /** The material being looked at on the right (null: the picked objects are). */
  private material: string | null = null;
  private inspectorTab: 'object' | 'animation' | 'more' = 'object';
  /** Top panel tabs (replacing tree space): Scene Tree | Built-in Effects | Custom Effects. */
  private sceneTab: 'scene' | 'effects' | 'presets' = 'scene';
  private readonly tabButtons = new Map<'scene' | 'effects' | 'presets', HTMLButtonElement>();
  private readonly treeHead = document.createElement('div');
  private readonly libBody = document.createElement('div');
  private animatingCard: { draw: (t: number) => void; started: number } | null = null;
  /** "By a rule" among the like ones: every which, from which, to which (0: the last). */
  private rule = { every: 2, from: 1, to: 0 };
  /** Makes a shape in front of the camera (set by main: it knows the view). */
  placeAhead: () => [number, number, number] = () => [0, 1.5, 6];

  constructor(
    private readonly editor: Editor,
    sceneRoot: HTMLElement,
    private readonly inspectorRoot: HTMLElement,
  ) {
    sceneRoot.classList.add('env-scene');
    // 3-tab strip matching Lights' #library: Scene Tree | Built-in Effects | Custom Effects
    const tabs = document.createElement('div');
    tabs.className = 'lib-tabs';
    for (const [id, label] of [['scene', 'Scene'], ['effects', 'Effects'], ['presets', 'My effects']] as const) {
      const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr(label) });
      btn.addEventListener('click', () => {
        this.sceneTab = id;
        this.animatingCard = null;
        this.syncSceneTab();
        this.render();
      });
      this.tabButtons.set(id, btn);
      tabs.append(btn);
    }

    const head = this.treeHead;
    head.className = 'env-head';
    const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: tr('Search by object name') });
    search.addEventListener('input', () => {
      this.search = search.value.trim().toLowerCase();
      this.render();
    });
    const changed = document.createElement('label');
    changed.className = 'adjust-check';
    changed.title = tr('Show only the objects you changed or hid');
    const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
    box.addEventListener('change', () => {
      this.changedOnly = box.checked;
      this.render();
    });
    changed.append(box, ` ${tr('Changed only')}`);
    const take = Object.assign(document.createElement('button'), { type: 'button', textContent: `☰ ${tr('Scene')} ▾`, title: tr('Map entries, Chroma environment files, scene gallery, recommended settings') });
    take.addEventListener('click', () => {
      const rect = take.getBoundingClientRect();
      setTimeout(() =>
        showMenu(rect.left, rect.bottom + 2, [
          { label: '⤓ Take the map\'s entries', hint: 'made outside Lumatic', action: () => void editor.importMapEnvironment() },
          null,
          { label: '⤒ Save as a Chroma environment…', hint: '.dat for UserData/Chroma/Environments', action: () => void exportEnvironmentDialog(editor) },
          { label: '⤓ Load a Chroma environment…', hint: 'from a .dat file', action: () => importEnvironmentFile(editor) },
          { label: '🖼 Scene gallery…', hint: 'save and apply to other maps', action: () => galleryDialog(editor) },
          null,
          { label: '⚙ Recommended settings…', hint: 'Settings Setter, Info.dat', action: () => void settingsDialog(editor) },
        ]),
      );
    });
    const headRow = document.createElement('div');
    headRow.className = 'env-head-row';
    headRow.append(changed, take);
    head.append(search, headRow);
    this.list.className = 'env-tree';
    this.count.className = 'nm-dim env-count';
    this.checks.className = 'env-checks';
    this.libBody.className = 'env-lib-body';
    sceneRoot.append(tabs, head, this.list, this.checks, this.libBody);
    this.syncSceneTab();
    editor.onChange(() => void this.refresh());
    window.addEventListener('lumatic-scene-presets', () => {
      if (this.sceneTab === 'presets') this.render();
    });
    // Single shared rAF loop animating ONLY the currently hovered effect card (0 idle CPU!)
    const tick = () => {
      if (this.animatingCard !== null && this.editor.envMode) {
        this.animatingCard.draw(((performance.now() - this.animatingCard.started) / 1000) * 2);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private syncSceneTab() {
    for (const [id, btn] of this.tabButtons) btn.classList.toggle('active', this.sceneTab === id);
    const onTree = this.sceneTab === 'scene';
    this.treeHead.hidden = !onTree;
    this.list.hidden = !onTree;
    this.checks.hidden = !onTree;
    this.libBody.hidden = onTree;
  }

  /** Renders Tab 2 ("Effects") or Tab 3 ("My effects") with animated preview cards, brush-draw, double-click & drag-drop. */
  private renderSceneLibrary() {
    const editor = this.editor;
    this.animatingCard = null;
    this.libBody.replaceChildren();
    const targetForInsert = (): string | null => {
      if (editor.selectedSceneGroupId !== null) return `grp:${editor.selectedSceneGroupId}`;
      const first = editor.envSelection[0];
      if (first !== undefined && editor.animTarget(first) !== null && !first.startsWith('m:') && first !== 'f:fog' && first !== 'p:player') return first;
      const firstGrp = editor.sceneGroups()[0];
      if (firstGrp !== undefined) return `grp:${firstGrp.id}`;
      const firstObj = editor.sceneObjects()[0];
      if (firstObj !== undefined) return `o:${firstObj.uid}`;
      return null;
    };

    const makeCard = (source: SceneEffectCard | SceneEffectPreset, tool: NonNullable<Editor['sceneTool']>, armed: boolean, onContext?: (e: MouseEvent) => void) => {
      const card = document.createElement('div');
      card.className = `lib-card${armed ? ' armed' : ''}`;
      card.draggable = true;
      card.title = 'hint' in source ? tr(source.hint) : `${source.name} (${String(source.duration)} ${tr('beats')})`;
      const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 64 });
      const ctx = canvas.getContext('2d')!;
      const draw = (t: number | null) => drawSceneEffectSketch(ctx, source, t);
      draw(null);
      const name = Object.assign(document.createElement('div'), { className: 'lib-name', textContent: 'hint' in source ? tr(source.name) : source.name });
      card.append(canvas, name);
      card.addEventListener('mouseenter', () => {
        this.animatingCard = { draw: (t) => draw(t), started: performance.now() };
      });
      card.addEventListener('mouseleave', () => {
        this.animatingCard = null;
        draw(null);
      });
      card.addEventListener('click', () => {
        if (armed) {
          editor.setSceneTool(null);
          editor.setStatus(tr('Effect brush cleared'));
        } else {
          editor.setSceneTool(tool);
          editor.setStatus(tr('Brush “{0}”: drag on any group or object row on the timeline, or double-click the card', 'hint' in source ? tr(source.name) : source.name));
        }
      });
      card.addEventListener('dblclick', (event) => {
        event.preventDefault();
        const target = targetForInsert();
        if (target === null) {
          editor.setStatus(tr('Select a group or object first'));
          return;
        }
        editor.applySceneTool(target, editor.snapBeat(editor.playhead()), undefined, tool);
      });
      card.addEventListener('dragstart', (event) => {
        event.dataTransfer?.setData('text/scene-tool', JSON.stringify(tool));
        if (event.dataTransfer !== null) event.dataTransfer.effectAllowed = 'copy';
      });
      if (onContext !== undefined) card.addEventListener('contextmenu', onContext);
      return card;
    };

    if (this.sceneTab === 'effects') {
      const groups: [SceneEffectCard['category'], string][] = [
        ['sound', 'Sound & Equalizer'],
        ['motion', 'Motion'],
        ['events', 'Events & transitions'],
      ];
      for (const [cat, title] of groups) {
        this.libBody.append(Object.assign(document.createElement('div'), { className: 'lib-head', textContent: tr(title) }));
        const grid = document.createElement('div');
        grid.className = 'lib-grid';
        for (const spec of SCENE_EFFECT_CARDS.filter((c) => c.category === cat)) {
          const tool: NonNullable<Editor['sceneTool']> = { kind: 'motion', cardId: spec.id, name: spec.name, motionKind: spec.kind, length: spec.length, patch: spec.patch };
          const armed = editor.sceneTool?.kind === 'motion' && editor.sceneTool.cardId === spec.id;
          grid.append(makeCard(spec, tool, armed));
        }
        this.libBody.append(grid);
      }
      this.libBody.append(Object.assign(document.createElement('div'), { className: 'env-lib-tip', textContent: tr('Click — arm brush and drag along a timeline row · Double-click — insert at playhead · Drag card onto a row or group · Esc — clear brush') }));
      return;
    }

    // Tab 3: Custom Scene Animation Effects ("My effects")
    const actions = document.createElement('div');
    actions.className = 'env-lib-actions';
    const buildBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ Builder'), title: tr('Create a new custom animation effect from scratch') });
    buildBtn.addEventListener('click', () => {
      openScenePresetBuilder(editor, null, (created) => {
        upsertScenePreset(editor, created);
        editor.setStatus(tr('Custom effect saved: {0}', created.name));
      });
    });
    const fromSelBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ From selected'), title: tr('Save the selected group or object\'s motions & keys as a reusable effect') });
    fromSelBtn.addEventListener('click', () => {
      const defName = editor.selectedSceneGroupId !== null ? (editor.sceneGroupById(editor.selectedSceneGroupId)?.name ?? '') : (editor.envSelection[0] ? editor.thingName(editor.envSelection[0]!) : '');
      void ask(tr('Custom effect name'), defName || tr('My effect')).then((name) => {
        if (name === null) return;
        const preset = captureScenePresetFromSelection(editor, name);
        if (preset === null) {
          editor.setStatus(tr('Nothing to save: add at least one motion or keyframe to the selected group or object'));
          return;
        }
        upsertScenePreset(editor, preset);
        editor.setStatus(tr('Custom effect saved: {0}', preset.name));
      });
    });
    actions.append(buildBtn, fromSelBtn);
    this.libBody.append(actions);

    const presets = loadScenePresets(editor);
    if (presets.length === 0) {
      this.libBody.append(Object.assign(document.createElement('div'), { className: 'env-lib-tip', textContent: tr('No custom effects yet. Use “＋ Builder” to combine motions & relative key points, or “＋ From selected” to save an existing group/object animation.') }));
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'lib-grid';
    for (const preset of presets) {
      const tool: NonNullable<Editor['sceneTool']> = { kind: 'preset', preset };
      const armed = editor.sceneTool?.kind === 'preset' && editor.sceneTool.preset.id === preset.id;
      grid.append(
        makeCard(preset, tool, armed, (event) => {
          event.preventDefault();
          showMenu(event.clientX, event.clientY, [
            { label: preset.name, heading: true },
            { label: tr('Insert at playhead'), action: () => { const t = targetForInsert(); if (t !== null) editor.applySceneTool(t, editor.snapBeat(editor.playhead()), undefined, tool); } },
            { label: tr('Edit in builder…'), action: () => openScenePresetBuilder(editor, preset, (updated) => upsertScenePreset(editor, updated)) },
            { label: tr('Rename…'), action: () => void ask(tr('Custom effect name'), preset.name).then((next) => next !== null && upsertScenePreset(editor, { ...preset, name: next.trim() || preset.name })) },
            { label: tr('Duplicate'), action: () => upsertScenePreset(editor, { ...structuredClone(preset), id: newId('sp'), name: `${preset.name} (2)` }) },
            null,
            { label: tr('🗑 Delete effect'), action: () => { if (armed) editor.setSceneTool(null); deleteScenePreset(editor, preset.id); } },
          ]);
        }),
      );
    }
    this.libBody.append(grid);
  }

  private render() {
    this.shownKey = '';
    void this.refresh();
  }

  /** The environment as the game has it (before the map's changes), loaded when the side is opened or
   *  the map's environment is another. */
  private async refresh() {
    const editor = this.editor;
    if (!editor.envMode || editor.project === null) return;
    const id = editor.row?.environmentId ?? 'DefaultEnvironment';
    if (id !== this.dataFor) {
      this.dataFor = id;
      this.data = null;
      this.list.replaceChildren(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Loading the environment…') }));
      try {
        const data = await editor.environmentSource(id);
        if (this.dataFor !== id) return;
        this.data = data;
        editor.envSceneData = data;
        this.open.clear();
        // (the top holders opened: what's inside the environment shows at once)
        for (const root of editor.envTree()?.roots ?? []) this.open.add(root);
      } catch (error) {
        console.error(error);
        this.list.replaceChildren(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Couldn\'t load the environment') }));
        return;
      }
      this.shownKey = '';
    }
    if (this.material !== null && editor.sceneMaterials()[this.material] === undefined) this.material = null;
    document.body.classList.toggle('env-has-selection', editor.envSelection.length > 0 || editor.selectedSceneGroupId !== null || this.material !== null || editor.animSelection.size > 0 || editor.motionSelection !== null);
    editor.envMaterialOpen = this.material;
    // (an animated thing picked: its numbers follow the song — when it stands still)
    const moving = !editor.isPlaying() && [...editor.envSelection, ...(editor.selectedSceneGroupId === null ? [] : [`grp:${editor.selectedSceneGroupId}`]), ...(this.material === null ? [] : [`m:${this.material}`])].some((item) => editor.animOf(item) !== undefined || editor.linkParentOf(item) !== null || editor.motionsOf(item).length > 0) ? editor.playhead().toFixed(3) : '';
    const toolKey = editor.sceneTool === null ? '' : editor.sceneTool.kind === 'motion' ? `m:${editor.sceneTool.cardId}` : `p:${editor.sceneTool.preset.id}`;
    const key = `${this.sceneTab}|tool:${toolKey}|${moving}|snap:${String(editor.snap)}|mclip:${String(editor.hasMotionClipboard())}|${String(editor.selectedSceneGroupId)}|${String(editor.motionSelection)}|${[...editor.curveRows.keys()].join(',')}|${String(editor.linkPicking)}|${[...editor.animSelection].join(',')}|${JSON.stringify(editor.envSelection)}|${JSON.stringify(editor.project.environmentMods ?? {})}|${this.search}|${String(this.changedOnly)}|${[...this.open].join(',')}|arr:${[...this.openArrays].join(',')}|${String(this.material)}|${JSON.stringify([...editor.lightsByType.keys()])}`;
    if (key === this.shownKey) return;
    this.shownKey = key;
    // (drawn anew: left scrolled where they were)
    const scrolled = [this.list, this.inspectorRoot, this.libBody].map((item) => item.scrollTop);
    const shows = `${JSON.stringify(this.editor.envSelection)}|${String(this.material)}`;
    this.syncSceneTab();
    if (this.sceneTab === 'scene') this.renderTree();
    else this.renderSceneLibrary();
    this.renderInspector();
    this.list.scrollTop = scrolled[0]!;
    if (shows === this.inspectorShows) this.inspectorRoot.scrollTop = scrolled[1]!;
    this.libBody.scrollTop = scrolled[2]!;
    this.inspectorShows = shows;
  }

  /** Opens a material on the right. */
  openMaterial(name: string) {
    this.material = name;
    this.render();
  }

  /** The tree opened down to a picked thing (picked in the 3D view) and scrolled to it. */
  reveal(key: string) {
    this.material = null;
    this.anchor = key;
    const nodes = this.editor.envTree()?.nodes;
    if (key.startsWith('g:') && nodes !== undefined) for (let at = nodes.get(Number(key.slice(2)))?.parent ?? -1; at >= 0; at = nodes.get(at)?.parent ?? -1) this.open.add(at);
    if (key.startsWith('o:') && key.includes('#')) this.openArrays.add(key.slice(2, key.indexOf('#')));
    this.shownKey = '';
    void this.refresh().then(() => this.list.querySelector('.env-node.picked')?.scrollIntoView({ block: 'nearest' }));
  }

  /** A click on a line: picked alone; Ctrl: added or taken off; Shift: all from the last one to it. */
  private click(key: string, event: MouseEvent) {
    const editor = this.editor;
    // (the parent being picked: this one)
    if (editor.linkPicking !== null) {
      editor.setLinkParent(editor.linkPicking, key);
      return;
    }
    this.material = null;
    if (event.shiftKey && this.anchor !== null && this.order.includes(this.anchor) && this.order.includes(key)) {
      const [a, b] = [this.order.indexOf(this.anchor), this.order.indexOf(key)];
      const stretch = this.order.slice(Math.min(a, b), Math.max(a, b) + 1);
      // (the one clicked first stays the first: the handles are on it)
      const ordered = a <= b ? stretch : [...stretch].reverse();
      editor.selectEnv(ordered, event.ctrlKey || event.metaKey ? 'add' : 'replace');
      return;
    }
    this.anchor = key;
    editor.selectEnv([key], event.ctrlKey || event.metaKey ? 'toggle' : 'replace');
  }

  private editOf(node: SceneNode) {
    return node.id === null ? undefined : this.editor.sceneEdits().find((edit) => edit.id === node.id);
  }

  private renderTree() {
    const editor = this.editor;
    const tree = editor.envTree();
    const rows: HTMLElement[] = [];
    const order: string[] = [];
    const picked = new Set(editor.envSelection);
    const wireDrag = (line: HTMLElement, key: string) => {
      line.draggable = true;
      line.addEventListener('dragstart', (event) => {
        const selected = editor.envSelection.filter((item) => item.startsWith('o:') || item.startsWith('g:'));
        this.dragKeys = selected.includes(key) ? selected : [key];
        if (event.dataTransfer !== null) {
          event.dataTransfer.effectAllowed = 'linkMove';
          event.dataTransfer.setData('text/plain', key);
        }
      });
      line.addEventListener('dragover', (event) => {
        if (this.dragKeys.length === 0 || this.dragKeys.includes(key)) return;
        event.preventDefault();
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'link';
        line.classList.add('drop-target');
      });
      line.addEventListener('dragleave', () => line.classList.remove('drop-target'));
      line.addEventListener('drop', (event) => {
        line.classList.remove('drop-target');
        if (this.dragKeys.length === 0 || this.dragKeys.includes(key)) return;
        event.preventDefault();
        const dragged = [...this.dragKeys];
        this.dragKeys = [];
        editor.setLinkParent(dragged, key);
      });
      line.addEventListener('dragend', () => {
        this.dragKeys = [];
        for (const el of this.list.querySelectorAll('.drop-target')) el.classList.remove('drop-target');
      });
    };
    const heading = (id: string, text: string, count?: number, detachOnDrop = false): boolean => {
      const isOpen = this.search !== '' || !this.collapsed.has(id);
      const line = document.createElement('div');
      line.className = 'env-section';
      line.append(
        Object.assign(document.createElement('span'), { textContent: isOpen ? '▾' : '▸' }),
        Object.assign(document.createElement('span'), { textContent: text }),
      );
      if (count !== undefined) line.append(Object.assign(document.createElement('span'), { className: 'env-section-count', textContent: String(count) }));
      line.addEventListener('click', () => {
        if (this.collapsed.has(id)) this.collapsed.delete(id);
        else this.collapsed.add(id);
        this.render();
      });
      if (detachOnDrop) {
        line.title = tr('Drop an object here to detach it from its parent');
        line.addEventListener('dragover', (event) => {
          if (this.dragKeys.length === 0) return;
          event.preventDefault();
          line.classList.add('drop-target');
        });
        line.addEventListener('dragleave', () => line.classList.remove('drop-target'));
        line.addEventListener('drop', (event) => {
          line.classList.remove('drop-target');
          if (this.dragKeys.length === 0) return;
          event.preventDefault();
          const dragged = [...this.dragKeys];
          this.dragKeys = [];
          editor.setLinkParent(dragged, null);
        });
      }
      rows.push(line);
      return isOpen;
    };
    const eyeButton = (hidden: boolean, enabled: boolean, toggle: () => void) => {
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'env-eye';
      eye.textContent = hidden ? '◌' : '👁';
      eye.title = hidden ? 'Hidden in the game. Show' : 'Hide the object in the game';
      eye.disabled = !enabled;
      eye.addEventListener('click', (event) => {
        event.stopPropagation();
        toggle();
      });
      return eye;
    };
    const lockButton = (locked: boolean, toggle: () => void) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'env-eye';
      button.textContent = locked ? '🔒' : '🔓';
      button.title = locked ? 'Selection in 3D is locked. Unlock' : 'Lock selection in 3D (selection remains available in the tree)';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        toggle();
      });
      return button;
    };
    const fits = (name: string) => this.search === '' || name.toLowerCase().includes(this.search);

    // scene groups (collapsible, nested, drag objects onto a group to add, drag groups to nest/reorder)
    const groups = editor.sceneGroups();
    const matchesGroupTree = (group: SceneGroup): boolean => fits(group.name) || (group.children ?? []).some(matchesGroupTree);
    if (!this.changedOnly && (groups.length > 0 || this.search === '') && heading('groups', tr('Groups'), groups.length)) {
      const groupHeading = rows[rows.length - 1];
      if (groupHeading !== undefined) {
        groupHeading.addEventListener('dragover', (event) => {
          if (this.dragGroupId === null) return;
          event.preventDefault();
          groupHeading.classList.add('drop-target');
        });
        groupHeading.addEventListener('dragleave', () => groupHeading.classList.remove('drop-target'));
        groupHeading.addEventListener('drop', (event) => {
          groupHeading.classList.remove('drop-target');
          if (this.dragGroupId === null) return;
          event.preventDefault();
          const draggedId = this.dragGroupId;
          this.dragGroupId = null;
          editor.moveSceneGroup(draggedId, null);
        });
      }
      const renderGroupRow = (group: SceneGroup, depth: number) => {
        if (!matchesGroupTree(group)) return;
        const hasChildren = (group.children?.length ?? 0) > 0;
        const isClosed = this.search === '' && this.collapsedSceneGroups.has(group.id);
        const totalEl = editor.sceneGroupElementCount(group.id);
        const line = document.createElement('div');
        line.className = 'env-node';
        line.classList.toggle('picked', editor.selectedSceneGroupId === group.id && this.material === null);
        line.style.paddingLeft = `${String(6 + depth * 12)}px`;
        line.draggable = true;
        const twist = Object.assign(document.createElement('span'), { className: 'env-twist', textContent: hasChildren ? (isClosed ? '▸' : '▾') : depth > 0 ? '↳' : '' });
        if (hasChildren) {
          twist.addEventListener('click', (event) => {
            event.stopPropagation();
            if (this.collapsedSceneGroups.has(group.id)) this.collapsedSceneGroups.delete(group.id);
            else this.collapsedSceneGroups.add(group.id);
            this.render();
          });
        }
        const swatch = Object.assign(document.createElement('span'), { className: 'env-swatch' });
        swatch.style.background = group.color ?? '#6aa6ff';
        const name = Object.assign(document.createElement('span'), { className: 'env-name', textContent: group.name });
        const marks = Object.assign(document.createElement('span'), { className: 'env-marks', textContent: `${group.rig === true ? 'NE · ' : ''}${String(totalEl)}` });
        line.append(twist, swatch, name, marks);
        line.addEventListener('click', () => {
          this.material = null;
          editor.selectSceneGroup(group.id);
        });
        line.addEventListener('dblclick', () => {
          editor.enterSceneGroup(group.id);
        });
        line.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          const pickedKeys = editor.envSelection.filter((k) => k.startsWith('o:') || k.startsWith('g:') || k.startsWith('m:'));
          const parentId = editor.sceneGroupParentId(group.id);
          const canSplit = totalEl >= 2 && group.members.length > 0;
          showMenu(event.clientX, event.clientY, [
            { label: group.name, heading: true },
            { label: tr('Select members'), action: () => editor.selectSceneGroup(group.id) },
            { label: tr('⤵ Enter group'), action: () => editor.enterSceneGroup(group.id) },
            { label: tr('Rename…'), action: () => void ask(tr('Group name'), group.name).then((next) => next !== null && editor.updateSceneGroup(group.id, { name: next })) },
            null,
            { label: tr('⧉ Duplicate group (with objects)'), hint: 'Ctrl+D', action: () => editor.duplicateSceneGroup(group.id, false) },
            { label: tr('⇋ Mirror copy of group (X)'), hint: tr('left to right'), action: () => editor.duplicateSceneGroup(group.id, true) },
            null,
            { label: pickedKeys.length > 0 ? tr('＋ Subgroup from selected ({0})', pickedKeys.length) : tr('＋ New subgroup'), action: () => editor.addSceneGroup('', pickedKeys, { parentId: group.id }) },
            { label: tr('＋ Add selected to group'), disabled: pickedKeys.length === 0, action: () => editor.setSceneGroupMembers(group.id, pickedKeys, 'add') },
            ...(canSplit
              ? [
                  null,
                  { label: tr('Split into subgroups'), heading: true },
                  { label: tr('Left / Right'), hint: 'X < 0 / X ≥ 0', action: () => editor.splitSceneGroup(group.id, 'sides') },
                  { label: tr('Odd / Even'), hint: '1,3… / 2,4…', action: () => editor.splitSceneGroup(group.id, 'alternate') },
                  { label: tr('First / Second half'), action: () => editor.splitSceneGroup(group.id, 'halves') },
                  { label: tr('Equal parts'), action: () => editor.splitSceneGroup(group.id, 'chunks') },
                ]
              : []),
            ...(parentId !== null ? [null, { label: tr('↖ Move to top level'), action: () => editor.moveSceneGroup(group.id, null) }] : []),
            null,
            { label: group.rig === true ? tr('● Pivot rig (Noodle)') : tr('Enable pivot rig (Noodle)'), action: () => editor.updateSceneGroup(group.id, { rig: group.rig !== true }) },
            null,
            ...(editor.hasMotionClipboard() ? [{ label: tr('Paste effect'), hint: 'Ctrl+V', action: () => editor.pasteMotion(`grp:${group.id}`) }] : []),
            { label: tr('＋ Motion from playhead'), heading: true },
            ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(`grp:${group.id}`, kind) })),
            null,
            { label: tr('Ungroup (keep members)'), action: () => editor.ungroupSceneGroup(group.id) },
            { label: tr('🗑 Delete group'), action: () => editor.removeSceneGroup(group.id) },
          ]);
        });
        line.addEventListener('dragstart', (event) => {
          this.dragGroupId = group.id;
          this.dragKeys = [];
          event.dataTransfer?.setData('text/scene-group', group.id);
        });
        line.addEventListener('dragend', () => {
          this.dragGroupId = null;
          for (const el of this.list.querySelectorAll('.drop-target')) el.classList.remove('drop-target');
        });
        line.addEventListener('dragover', (event) => {
          if (this.dragKeys.length === 0 && (this.dragGroupId === null || this.dragGroupId === group.id)) return;
          event.preventDefault();
          line.classList.add('drop-target');
        });
        line.addEventListener('dragleave', () => line.classList.remove('drop-target'));
        line.addEventListener('drop', (event) => {
          line.classList.remove('drop-target');
          if (this.dragGroupId !== null && this.dragGroupId !== group.id) {
            event.preventDefault();
            const draggedId = this.dragGroupId;
            this.dragGroupId = null;
            const rect = line.getBoundingClientRect();
            const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
            if (ratio < 0.25) editor.reorderSceneGroup(draggedId, group.id, true);
            else if (ratio > 0.75) editor.reorderSceneGroup(draggedId, group.id, false);
            else editor.moveSceneGroup(draggedId, group.id);
            return;
          }
          if (this.dragKeys.length === 0) return;
          event.preventDefault();
          const dragged = [...this.dragKeys];
          this.dragKeys = [];
          editor.setSceneGroupMembers(group.id, dragged, 'add');
          editor.setStatus(tr('Added to group “{0}”', group.name));
        });
        rows.push(line);
        if (!isClosed) for (const child of group.children ?? []) renderGroupRow(child, depth + 1);
      };
      if (groups.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'env-node';
        empty.style.color = 'var(--dim)';
        empty.textContent = tr('＋ Create group from selection (Ctrl+G)');
        empty.addEventListener('click', () => {
          editor.groupSelectedScene();
        });
        rows.push(empty);
      } else {
        for (const group of groups) renderGroupRow(group, 0);
      }
    }
    // the added objects
    const objects = editor.sceneObjects().filter((object) => fits(object.name));
    if (objects.length > 0 && heading('objects', tr('My objects'), objects.length, true)) {
      for (const object of objects) {
        const key = `o:${object.uid}`;
        const line = document.createElement('div');
        line.className = 'env-node';
        line.classList.toggle('picked', picked.has(key) && this.material === null);
        line.classList.toggle('hidden-object', object.hidden === true);
        const material = object.material === undefined ? undefined : editor.sceneMaterials()[object.material];
        const hasArray = object.array !== undefined;
        const arrayOpen = hasArray && this.openArrays.has(object.uid);
        const mark = Object.assign(document.createElement('span'), { className: 'env-twist', textContent: hasArray ? (arrayOpen ? '▾' : '▸') : object.kind === 'copy' ? '⧉' : material !== undefined && isLightShader(material.shader) ? '💡' : '◼' });
        if (hasArray) {
          mark.title = tr('Expand array elements to select and animate them individually');
          mark.addEventListener('click', (event) => {
            event.stopPropagation();
            if (this.openArrays.has(object.uid)) this.openArrays.delete(object.uid);
            else this.openArrays.add(object.uid);
            this.render();
          });
        }
        const name = Object.assign(document.createElement('span'), { className: 'env-name', textContent: object.name });
        const many = Object.assign(document.createElement('span'), { className: 'env-marks', textContent: `${this.motionMarks(key)}${object.array === undefined ? '' : ` ${tr(ARRAY_NAMES[object.array.kind])} ×${String(arrayCount(object.array))}`}` });
        line.append(mark, name, many, eyeButton(object.hidden === true, true, () => editor.applyScene([key], (_key, now) => ({ hidden: !now.hidden }))), lockButton(object.locked === true, () => editor.applyScene([key], (_key, now) => ({ locked: now.locked !== true }))));
        line.addEventListener('click', (event) => this.click(key, event));
        line.addEventListener('contextmenu', (event) => this.menu(event, key));
        wireDrag(line, key);
        rows.push(line);
        order.push(key);
        if (arrayOpen) {
          const copies = expandObjects([object]).filter((item) => item.of !== undefined);
          for (const copy of copies) {
            const cKey = `o:${copy.uid}`;
            const cLine = document.createElement('div');
            cLine.className = 'env-node';
            cLine.classList.toggle('picked', picked.has(cKey) && this.material === null);
            cLine.style.paddingLeft = '20px';
            const cMark = Object.assign(document.createElement('span'), { className: 'env-twist', textContent: '·' });
            const cName = Object.assign(document.createElement('span'), { className: 'env-name', textContent: editor.thingName(cKey) });
            const cMarks = Object.assign(document.createElement('span'), { className: 'env-marks', textContent: this.motionMarks(cKey) });
            cLine.append(cMark, cName, cMarks);
            cLine.addEventListener('click', (event) => this.click(cKey, event));
            cLine.addEventListener('contextmenu', (event) => this.menu(event, cKey));
            wireDrag(cLine, cKey);
            rows.push(cLine);
            order.push(cKey);
          }
        }
      }
    }
    // the materials
    const materials = Object.entries(editor.sceneMaterials());
    if (materials.length > 0 && this.search === '' && !this.changedOnly && heading('materials', tr('Materials'), materials.length)) {
      for (const [name, material] of materials) {
        const line = document.createElement('div');
        line.className = 'env-node';
        line.classList.toggle('picked', this.material === name);
        const swatch = Object.assign(document.createElement('span'), { className: 'env-swatch' });
        swatch.style.background = hex(material.color);
        const used = editor.sceneObjects().filter((object) => object.material === name).length;
        line.append(swatch, Object.assign(document.createElement('span'), { className: 'env-name', textContent: name }), Object.assign(document.createElement('span'), { className: 'env-marks', textContent: `${tr(SHADER_NAMES[material.shader])} · ${String(used)}` }));
        line.addEventListener('click', () => {
          this.material = name;
          this.render();
        });
        rows.push(line);
      }
    }
    // active Chroma/Noodle tracks (collapsed by default)
    const tracks = collectSceneTracks(editor.project?.environmentMods).filter((item) => this.search === '' || item.track.toLowerCase().includes(this.search));
    if (!this.changedOnly && (tracks.length > 0 || this.search === '') && heading('tracks', tr('Tracks'), tracks.length)) {
      if (tracks.length === 0) {
        rows.push(Object.assign(document.createElement('div'), { className: 'nm-dim env-empty', textContent: tr('No tracks yet (created automatically for animations, links and materials)') }));
      } else {
        const trackIcons = { object: '🎞', link: '⛓', material: '🎨', player: '🧍', fog: '🌫' } as const;
        for (const item of tracks) {
          const line = document.createElement('div');
          line.className = 'env-node';
          const keys = item.targets.map((target) => editor.animKeyOf({ target, keys: {} })).filter((k): k is string => k !== null);
          const labels = keys.map((k) => (k.startsWith('m:') ? k.slice(2) : editor.thingName(k)));
          line.append(
            Object.assign(document.createElement('span'), { className: 'env-twist', textContent: trackIcons[item.kind] }),
            Object.assign(document.createElement('span'), { className: 'env-name env-track-name', textContent: item.track, title: `${item.track} → ${labels.join(', ')}` }),
            Object.assign(document.createElement('span'), { className: 'env-marks', textContent: labels.length === 1 ? labels[0]! : String(labels.length) }),
          );
          line.addEventListener('click', () => {
            const mat = keys.find((k) => k.startsWith('m:'));
            if (mat !== undefined) this.openMaterial(mat.slice(2));
            else if (keys.length > 0) {
              this.material = null;
              editor.selectEnv(keys);
              this.reveal(keys[0]!);
            }
          });
          rows.push(line);
        }
      }
    }
    // the fog, the player
    if (this.search === '' && !this.changedOnly && heading('special', tr('Special'))) {
      for (const [key, icon, text] of [['f:fog', '🌫', 'Fog'], ['p:player', '🧍', 'Player']] as const) {
        const line = document.createElement('div');
        line.className = 'env-node';
        line.classList.toggle('picked', picked.has(key) && this.material === null);
        line.append(Object.assign(document.createElement('span'), { className: 'env-twist', textContent: icon }), Object.assign(document.createElement('span'), { className: 'env-name', textContent: tr(text) }), Object.assign(document.createElement('span'), { className: 'env-marks', textContent: this.motionMarks(key) }));
        line.addEventListener('click', (event) => {
          if (editor.linkPicking !== null) return editor.setLinkParent(editor.linkPicking, key);
          this.material = null;
          this.anchor = null;
          editor.selectEnv([key], event.ctrlKey || event.metaKey ? 'toggle' : 'replace');
        });
        rows.push(line);
      }
    }
    // the game's environment
    if (heading('game', tr('Game environment'), tree?.nodes.size, true) && tree !== null) {
      const edited = new Set(editor.sceneEdits().map((edit) => edit.id));
      const row = (node: SceneNode, depth: number, flat: boolean) => {
        const key = `g:${String(node.index)}`;
        const edit = this.editOf(node);
        const line = document.createElement('div');
        line.className = 'env-node';
        line.classList.toggle('picked', picked.has(key) && this.material === null);
        line.classList.toggle('hidden-object', edit?.hidden === true);
        line.classList.toggle('no-id', node.id === null);
        line.style.paddingLeft = `${String(4 + depth * 12)}px`;
        const twist = document.createElement('span');
        twist.className = 'env-twist';
        twist.textContent = flat || node.children.length === 0 ? '' : this.open.has(node.index) ? '▾' : '▸';
        twist.addEventListener('click', (event) => {
          event.stopPropagation();
          // (one of several picked: all of them opened or closed together)
          const opening = !this.open.has(node.index);
          const together = picked.has(key) ? editor.envSelection.filter((item) => item.startsWith('g:')).map((item) => Number(item.slice(2))) : [node.index];
          for (const index of together) {
            if (opening) this.open.add(index);
            else this.open.delete(index);
          }
          this.render();
        });
        const name = Object.assign(document.createElement('span'), { className: 'env-name', textContent: node.name });
        name.title = node.id ?? tr('The object has no id for Chroma: it can\'t be changed');
        const changedMark = edit !== undefined && (edit.position !== undefined || edit.rotation !== undefined || edit.scale !== undefined);
        const marks = Object.assign(document.createElement('span'), { className: 'env-marks', textContent: `${this.motionMarks(key)}${changedMark ? '✎' : ''}${node.below > 0 && !flat ? ` ${String(node.below)}` : ''}` });
        line.append(twist, name, marks, eyeButton(edit?.hidden === true, node.id !== null, () => editor.applyScene([key], (_key, now) => ({ hidden: !now.hidden }))), lockButton(edit?.locked === true, () => editor.applyScene([key], (_key, now) => ({ locked: now.locked !== true }))));
        line.addEventListener('click', (event) => this.click(key, event));
        line.addEventListener('contextmenu', (event) => this.menu(event, key));
        if (node.id !== null) wireDrag(line, key);
        rows.push(line);
        order.push(key);
      };
      const before = rows.length;
      if (this.search !== '' || this.changedOnly) {
        // (a flat list of what fits: at most 300 lines)
        for (const node of tree.nodes.values()) {
          if (!fits(node.name) || (this.changedOnly && (node.id === null || !edited.has(node.id)))) continue;
          row(node, 0, true);
          if (rows.length - before >= 300) break;
        }
      } else {
        const walk = (index: number, depth: number) => {
          const node = tree.nodes.get(index);
          if (node === undefined) return;
          row(node, depth, false);
          if (this.open.has(index)) for (const child of node.children) walk(child, depth + 1);
        };
        for (const root of tree.roots) walk(root, 0);
      }
      if (rows.length === before) rows.push(Object.assign(document.createElement('div'), { className: 'nm-dim env-empty', textContent: tr('Nothing found') }));
    }
    this.order = order;
    this.list.replaceChildren(...rows);
    this.renderChecks();
  }

  /** The load (coloured: fine, a lot, heavy for Quest) and the check's findings (a click: the thing). */
  private renderChecks() {
    const editor = this.editor;
    const mods = editor.project?.environmentMods ?? {};
    const tree = editor.envTree();
    const knownIds = new Set([...(tree?.nodes.values() ?? [])].flatMap((node) => (node.id === null ? [] : [node.id])));
    let events = 0;
    try {
      events = modsFragment(mods, editor.envSceneData).customEvents.length;
    } catch {
      events = 0;
    }
    const difficulty = editor.row?.difficulty;
    const environmentEntries = difficulty === undefined ? undefined : (difficulty.chromaEnvironment?.enhancements as unknown as readonly Record<string, unknown>[] | undefined);
    const { issues, load } = checkScene({ mods, knownIds, gameLights: editor.lightsByType, events, environmentEntries });
    this.count.replaceChildren();
    this.count.title = tr('Scene load: green — fine, yellow — a lot, red — heavy for Quest');
    const shortNames = [tr('Obj'), tr('Mat'), tr('Lamps'), tr('Ev')];
    load.forEach((item, at) => {
      if (at > 0) this.count.append(' · ');
      this.count.append(Object.assign(document.createElement('span'), { className: `env-load ${item.level}`, textContent: `${shortNames[at] ?? '?'} ${String(item.value)}` }));
    });
    const open = this.checks.open;
    this.checks.replaceChildren();
    this.checks.hidden = false;
    const worst = issues.some((issue) => issue.level === 'error') ? 'error' : issues.some((issue) => issue.level === 'warn') ? 'warn' : 'info';
    const summary = document.createElement('summary');
    summary.className = worst;
    if (issues.length > 0) summary.append(Object.assign(document.createElement('span'), { textContent: tr('{0} {1} · ', worst === 'error' ? '⛔' : worst === 'warn' ? '⚠' : 'ℹ', issues.length) }));
    summary.append(this.count);
    this.checks.append(summary);
    this.checks.open = open;
    for (const issue of issues) {
      const line = Object.assign(document.createElement('div'), { className: `env-issue ${issue.level}`, textContent: tr(issue.text, ...issue.args) });
      const keys = issue.targets.map((target) => editor.animKeyOf({ target, keys: {} })).filter((key): key is string => key !== null);
      if (keys.length > 0) {
        line.classList.add('link');
        line.addEventListener('click', () => {
          const material = keys.find((key) => key.startsWith('m:'));
          if (material !== undefined) this.openMaterial(material.slice(2));
          else {
            editor.selectEnv(keys);
            this.reveal(keys[0]!);
          }
        });
      }
      this.checks.append(line);
    }
  }

  /** ◆: animated; ⛓: hung on another. */
  private motionMarks(key: string): string {
    const editor = this.editor;
    return `${editor.animOf(key) !== undefined && hasKeys(editor.animOf(key)) ? '◆' : ''}${editor.linkParentOf(key) !== null ? '⛓' : ''}`;
  }

  /** A part's key button: hollow — no keys; blue — animated; yellow — a key on this beat (a click
   *  takes it away). */
  private keyButton(keys: readonly string[], part: AnimPart): HTMLElement {
    const editor = this.editor;
    const here = editor.snapBeat(editor.playhead());
    const all = editor.animOf(keys[0]!)?.keys[part] ?? [];
    const at = all.find((key) => Math.abs(key.beat - here) < 1e-3);
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon env-key', textContent: all.length === 0 ? '◇' : '◆' });
    button.classList.toggle('keyed', all.length > 0);
    button.classList.toggle('here', at !== undefined);
    button.title = at !== undefined ? tr('There is a key at this beat. Click to remove it') : all.length > 0 ? tr('Keys: {0}. Click to set a key at the current beat', all.length) : tr('Set an animation key at the current beat (K — a key of what the handles change)');
    button.addEventListener('click', () => (at !== undefined ? editor.removeAnimKeys(new Set([at.id])) : editor.addAnimKeys(keys, [part])));
    button.addEventListener('dblclick', (event) => {
      event.preventDefault();
      editor.toggleCurve(keys[0]!, part, true);
    });
    return button;
  }

  /** A line of one number with its key: the fog's, a lamp's settings. */
  private valueLine(root: HTMLElement, label: string, hint: string, keys: readonly string[], part: AnimPart, options: { step: number; min: number; max: number; digits: number }) {
    const editor = this.editor;
    const value = editor.shownValue(keys[0]!, part)?.[0] ?? 0;
    const row = document.createElement('div');
    row.className = 'env-line env-line-one';
    const name = Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr(label) });
    name.title = tr(hint);
    const drum = numberDrum(`env:${keys[0]!}:${part}`, value, (next) => editor.setPart(keys, part, (_key, now) => [Math.round((now[0]! + next - value) * 100000) / 100000], `env:${part}`), options);
    row.append(name, drum, this.keyButton(keys, part));
    root.append(row);
  }

  /** Inspector for a SceneGroup: name, color, pivot rig (NE) vs per-object (Chroma), members and rig transform. */
  private renderGroup(root: HTMLElement, groupId: string) {
    const editor = this.editor;
    const group = editor.sceneGroupById(groupId);
    if (group === undefined) return;
    const gKey = `grp:${group.id}`;
    const memberKeys = editor.sceneGroupKeys(group.id);

    const head = document.createElement('div');
    head.className = 'env-headline';
    const nameInput = Object.assign(document.createElement('input'), { type: 'text', value: group.name, className: 'env-name-input' });
    nameInput.addEventListener('change', () => editor.updateSceneGroup(group.id, { name: nameInput.value }));
    const dupBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '⧉', title: tr('Duplicate group (with new objects) (Ctrl+D)') });
    dupBtn.addEventListener('click', () => editor.duplicateSceneGroup(group.id, false));
    const mirBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '⇋', title: tr('Mirror copy of group (X) with new objects') });
    mirBtn.addEventListener('click', () => editor.duplicateSceneGroup(group.id, true));
    const addSub = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '＋', title: tr('Create nested subgroup') });
    addSub.addEventListener('click', () => editor.addSceneGroup('', [], { parentId: group.id }));
    const ungroup = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '⤴', title: tr('Ungroup (keep members)') });
    ungroup.addEventListener('click', () => editor.ungroupSceneGroup(group.id));
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '🗑', title: tr('Delete group (objects stay in the scene)') });
    del.addEventListener('click', () => editor.removeSceneGroup(group.id));
    head.append(nameInput, dupBtn, mirBtn, addSub, ungroup, del);
    root.append(head);

    const parentId = editor.sceneGroupParentId(group.id);
    if (parentId !== null) {
      const parentGroup = editor.sceneGroupById(parentId);
      if (parentGroup !== undefined) {
        const upBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'env-space', textContent: `↖ ${tr('Parent group')}: ${parentGroup.name}` });
        upBtn.addEventListener('click', () => editor.selectSceneGroup(parentGroup.id));
        root.append(upBtn);
      }
    }

    // Color swatches
    const swatches = document.createElement('div');
    swatches.className = 'env-group-swatches';
    for (const col of SCENE_GROUP_COLORS) {
      const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'env-group-swatch' });
      btn.style.background = col;
      btn.classList.toggle('active', (group.color ?? SCENE_GROUP_COLORS[0]) === col);
      btn.addEventListener('click', () => editor.updateSceneGroup(group.id, { color: col }));
      swatches.append(btn);
    }
    root.append(swatches);

    // Rig mode (AssignTrackParent · NE) vs Chroma per-object
    const rigLabel = document.createElement('label');
    rigLabel.className = 'adjust-check';
    const rigBox = Object.assign(document.createElement('input'), { type: 'checkbox', checked: group.rig === true });
    rigBox.addEventListener('change', () => editor.updateSceneGroup(group.id, { rig: rigBox.checked }));
    rigLabel.append(rigBox, ` ${tr('Pivot rig (AssignTrackParent · NE)')}`);
    root.append(rigLabel);
    root.append(Object.assign(document.createElement('div'), {
      className: 'nm-dim',
      textContent: tr(group.rig === true
        ? 'Noodle Extensions: moves, rotates and scales the whole group around one pivot using 1 rig track.'
        : 'Chroma-only: organizes and selects objects together; motions apply per object without Noodle.'),
    }));

    // Pivot mode
    const pivotKind = Array.isArray(group.pivot) ? 'custom' : (group.pivot ?? 'center');
    const pivotRow = document.createElement('label');
    pivotRow.className = 'env-field';
    const pivotSelect = document.createElement('select');
    for (const [val, txt] of [['center', tr('Auto center')], ['origin', tr('World origin (0, 0, 0)')], ['custom', tr('Custom point')]] as const) {
      pivotSelect.append(Object.assign(document.createElement('option'), { value: val, textContent: txt }));
    }
    pivotSelect.value = pivotKind;
    pivotSelect.addEventListener('change', () => {
      const next: ScenePivot = pivotSelect.value === 'origin' ? 'origin' : pivotSelect.value === 'custom' ? editor.sceneGroupPivot(group.id) : 'center';
      editor.updateSceneGroup(group.id, { pivot: next });
    });
    pivotRow.append(Object.assign(document.createElement('span'), { textContent: tr('Pivot') }), pivotSelect);
    root.append(pivotRow);

    if (Array.isArray(group.pivot)) {
      const pRow = document.createElement('div');
      pRow.className = 'env-line env-line-wide';
      pRow.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr('Pivot X Y Z') }));
      const drums = document.createElement('div');
      drums.className = 'env-drums';
      group.pivot.forEach((val, axis) => {
        const cell = document.createElement('label');
        cell.append(
          Object.assign(document.createElement('span'), { className: ['axis-x', 'axis-y', 'axis-z'][axis]!, textContent: ['X', 'Y', 'Z'][axis]! }),
          numberDrum(`env:grp:${group.id}:piv:${String(axis)}`, val, (next) => {
            const p = [...(Array.isArray(group.pivot) ? group.pivot : [0, 0, 0])] as [number, number, number];
            p[axis] = Math.round(next * 1000) / 1000;
            editor.updateSceneGroup(group.id, { pivot: p });
          }, { step: 0.25, min: -500, max: 500, digits: 2 }),
        );
        drums.append(cell);
      });
      pRow.append(drums);
      root.append(pRow);
    }

    // Rig transform controls when rig === true
    if (group.rig === true) {
      root.append(Object.assign(document.createElement('div'), { className: 'env-subhead', textContent: tr('Rig transform (keyed at playhead)') }));
      const shown = editor.sceneShown(gKey);
      if (shown !== null) {
        const rigLine = (label: string, part: 'position' | 'rotation' | 'scale', step: number, min: number, max: number) => {
          const row = document.createElement('div');
          row.className = 'env-line';
          row.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr(label) }));
          const drums = document.createElement('div');
          drums.className = 'env-drums';
          shown[part].forEach((value, axis) => {
            const cell = document.createElement('label');
            cell.append(
              Object.assign(document.createElement('span'), { className: ['axis-x', 'axis-y', 'axis-z'][axis]!, textContent: ['X', 'Y', 'Z'][axis]! }),
              numberDrum(`env:${gKey}:${part}:${String(axis)}`, value, (next) => editor.applyScene([gKey], (_k, vals) => {
                const list = [...vals[part]] as [number, number, number];
                list[axis] = Math.round(next * 1000) / 1000;
                return { [part]: list };
              }, `env:${gKey}:${part}`), { step, min, max, digits: 3 }),
            );
            drums.append(cell);
          });
          row.append(drums, this.keyButton([gKey], part), document.createElement('span'));
          root.append(row);
        };
        rigLine('Position', 'position', 0.1, -500, 500);
        rigLine('Turn', 'rotation', 1, -360, 360);
        rigLine('Scale', 'scale', 0.05, 0, 200);
      }
    }

    // Group actions
    const actions = document.createElement('div');
    actions.className = 'env-anim-actions';
    const addMotion = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ Motion ▾') });
    addMotion.addEventListener('click', () => {
      const rect = addMotion.getBoundingClientRect();
      setTimeout(() => showMenu(rect.left, rect.bottom + 2, MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(gKey, kind) }))));
    });
    const totalElements = editor.sceneGroupElementCount(group.id);
    const pickMembers = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Select members ({0})', totalElements) });
    pickMembers.disabled = memberKeys.length === 0;
    pickMembers.addEventListener('click', () => editor.selectEnv(memberKeys));
    const splitBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Split ▾'), title: tr('Split group into nested subgroups') });
    splitBtn.disabled = totalElements < 2 || group.members.length === 0;
    splitBtn.addEventListener('click', () => {
      const rect = splitBtn.getBoundingClientRect();
      setTimeout(() =>
        showMenu(rect.left, rect.bottom + 2, [
          { label: tr('Split into subgroups'), heading: true },
          { label: tr('Left / Right'), hint: 'X < 0 / X ≥ 0', action: () => editor.splitSceneGroup(group.id, 'sides') },
          { label: tr('Odd / Even'), hint: '1,3… / 2,4…', action: () => editor.splitSceneGroup(group.id, 'alternate') },
          { label: tr('First / Second half'), action: () => editor.splitSceneGroup(group.id, 'halves') },
          { label: tr('Equal parts'), action: () => editor.splitSceneGroup(group.id, 'chunks') },
        ]),
      );
    });
    actions.append(addMotion, pickMembers, splitBtn);
    if (editor.hasMotionClipboard()) {
      const pasteBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Paste effect'), title: tr('Paste copied effect into this group (Ctrl+V)') });
      pasteBtn.addEventListener('click', () => editor.pasteMotion(gKey));
      actions.append(pasteBtn);
    }
    root.append(actions);

    this.renderKeys(root);
    const activeMotion = editor.motionSelection === null ? undefined : editor.sceneMotions().find((item) => item.id === editor.motionSelection);
    if (activeMotion !== undefined) this.renderMotion(root, activeMotion);

    // Subgroups list
    const children = group.children ?? [];
    if (children.length > 0) {
      root.append(Object.assign(document.createElement('div'), { className: 'env-subhead', textContent: tr('Subgroups ({0})', children.length) }));
      const subList = document.createElement('div');
      subList.className = 'env-anim-list';
      for (const child of children) {
        const item = document.createElement('div');
        item.className = 'env-anim-item';
        const sw = Object.assign(document.createElement('span'), { className: 'env-swatch' });
        sw.style.background = child.color ?? '#6aa6ff';
        const title = Object.assign(document.createElement('span'), { textContent: `${child.name} (${String(editor.sceneGroupElementCount(child.id))})` });
        title.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer';
        title.addEventListener('click', () => editor.selectSceneGroup(child.id));
        const un = Object.assign(document.createElement('button'), { type: 'button', className: 'env-eye', textContent: '⤴', title: tr('Ungroup (keep members)') });
        un.addEventListener('click', () => editor.ungroupSceneGroup(child.id));
        const rm = Object.assign(document.createElement('button'), { type: 'button', className: 'env-eye', textContent: '✕', title: tr('Delete group') });
        rm.addEventListener('click', () => editor.removeSceneGroup(child.id));
        item.append(sw, title, un, rm);
        subList.append(item);
      }
      root.append(subList);
    }

    // Members list
    root.append(Object.assign(document.createElement('div'), { className: 'env-subhead', textContent: tr('Members ({0})', totalElements) }));
    if (group.members.length === 0) {
      root.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Drag objects onto this group in the tree, or right-click to add selected objects.') }));
    } else {
      const list = document.createElement('div');
      list.className = 'env-anim-list';
      for (const target of group.members.slice(0, 40)) {
        const mk = editor.animKeyOf({ target, keys: {} });
        const item = document.createElement('div');
        item.className = 'env-anim-item';
        const arrObj = target.startsWith('o:') && !target.includes('#') ? editor.sceneObjects().find((o) => `o:${o.uid}` === target && o.array !== undefined) : undefined;
        const baseTitle = mk === null ? target : editor.thingName(mk);
        const title = Object.assign(document.createElement('span'), { textContent: arrObj?.array !== undefined ? `${baseTitle} (×${String(arrayCount(arrObj.array))})` : baseTitle });
        title.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        title.addEventListener('click', () => mk !== null && editor.selectEnv([mk]));
        const rm = Object.assign(document.createElement('button'), { type: 'button', className: 'env-eye', textContent: '✕', title: tr('Remove from group') });
        rm.addEventListener('click', () => editor.setSceneGroupMembers(group.id, [target], 'remove'));
        item.append(title, rm);
        list.append(item);
      }
      if (group.members.length > 40) list.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('…and {0} more', group.members.length - 40) }));
      root.append(list);
    }
  }

  /** The fog: its four numbers, a few ready ones, back as the environment has it. */
  private renderFog(root: HTMLElement) {
    const editor = this.editor;
    const head = document.createElement('div');
    head.className = 'env-headline';
    head.append(Object.assign(document.createElement('h3'), { textContent: tr('Fog') }));
    const back = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '↺', title: tr('Fog as in the environment (keys stay)') });
    back.disabled = editor.project?.environmentMods?.fog === undefined;
    back.addEventListener('click', () => editor.resetFog());
    head.append(back);
    root.append(head);
    this.valueLine(root, 'Density', 'How thick the fog is (attenuation). The scale is logarithmic: small changes are very noticeable', ['f:fog'], 'attenuation', { step: 0.0005, min: 0, max: 1, digits: 4 });
    this.valueLine(root, 'Offset', 'Shift of the fog\'s start (offset)', ['f:fog'], 'offset', { step: 1, min: -1000, max: 1000, digits: 2 });
    this.valueLine(root, 'Lower edge', 'The height where the fog\'s fade starts, m (startY)', ['f:fog'], 'startY', { step: 1, min: -1000, max: 1000, digits: 2 });
    this.valueLine(root, 'Fade height', 'At what height above the lower edge the fog fades out, m (height)', ['f:fog'], 'height', { step: 0.5, min: 0, max: 1000, digits: 2 });
    const presets = document.createElement('div');
    presets.className = 'ins-buttons';
    const preset = (text: string, values: Partial<Record<'attenuation' | 'offset' | 'startY' | 'height', number>>) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: tr(text) });
      button.addEventListener('click', () => {
        for (const [part, value] of Object.entries(values)) editor.setPart(['f:fog'], part as AnimPart, () => [value], 'fog:preset');
      });
      presets.append(button);
    };
    preset('Clear', { attenuation: 0.0001, offset: 0, startY: -300, height: 10 });
    preset('Light haze', { attenuation: 0.004, offset: 0, startY: -300, height: 10 });
    preset('Thick', { attenuation: 0.03, offset: 0, startY: -300, height: 10 });
    preset('Low fog', { attenuation: 0.02, offset: 0, startY: -1, height: 3 });
    root.append(presets);
    root.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('There is one fog per environment. The preview shows it approximately — check in the game.') }));
  }

  /** The player: where it stands (keys only), its turn when the risk is taken. */
  private renderPlayer(root: HTMLElement) {
    const editor = this.editor;
    root.append(Object.assign(document.createElement('h3'), { textContent: tr('Player') }));
    root.append(Object.assign(document.createElement('div'), { className: 'ins-note env-warning', textContent: tr('Moving the player easily causes motion sickness in VR. Move rarely, slowly and evenly. The platform and the notes travel with the player.') }));
    const risky = editor.playerRisky();
    const now = editor.sceneShown('p:player');
    if (now === null) return;
    const line = (label: string, part: 'position' | 'rotation', step: number) => {
      const row = document.createElement('div');
      row.className = 'env-line';
      row.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr(label) }));
      const drums = document.createElement('div');
      drums.className = 'env-drums';
      now[part].forEach((value, axis) => {
        const cell = document.createElement('label');
        cell.append(Object.assign(document.createElement('span'), { className: ['axis-x', 'axis-y', 'axis-z'][axis]!, textContent: ['X', 'Y', 'Z'][axis]! }), numberDrum(`env:player:${part}:${String(axis)}`, value, (next) => editor.applyScene(['p:player'], (_key, values) => {
          const list = [...values[part]] as [number, number, number];
          list[axis] = Math.round((list[axis]! + next - value) * 10000) / 10000;
          return { [part]: list };
        }, `env:player:${part}`), { step, min: -1000, max: 1000, digits: 3 }));
        drums.append(cell);
      });
      row.append(drums, this.keyButton(['p:player'], part), document.createElement('span'));
      root.append(row);
    };
    line('Position', 'position', 0.1);
    if (risky) line('Turn', 'rotation', 1);
    this.renderKeys(root);
    const check = document.createElement('label');
    check.className = 'adjust-check';
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: risky });
    box.addEventListener('change', () => {
      if (box.checked && !window.confirm(tr('Rotating the player and uneven movement almost always cause motion sickness. Enable them?'))) {
        box.checked = false;
        return;
      }
      editor.setPlayerRisky(box.checked);
    });
    check.title = tr('Unchecked: only even movement, no rotation or easing');
    check.append(box, ` ${tr('I understand the risk: rotation and easing')}`);
    root.append(check);
    if (editor.animOf('p:player') !== undefined) {
      const clear = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('✕ Remove animation') });
      clear.addEventListener('click', () => editor.clearAnims(['p:player']));
      root.append(clear);
    }
  }

  /** The game's objects like this one: its neighbours of the same name (without their numbers). */
  private alike(key: string): string[] {
    const tree = this.editor.envTree();
    const node = tree?.nodes.get(Number(key.slice(2)));
    if (tree === null || tree === undefined || node === undefined) return [key];
    const siblings = tree.nodes.get(node.parent)?.children ?? tree.roots;
    return siblings.filter((index) => baseName(tree.nodes.get(index)!.name) === baseName(node.name)).map((index) => `g:${String(index)}`);
  }

  /** A copy of each picked thing, a little aside (the copies picked). */
  copy(keys: readonly string[] = this.editor.envSelection) {
    const editor = this.editor;
    const made: SceneObject[] = [];
    for (const key of keys) {
      const now = editor.sceneValues(key);
      if (now === null || now.object?.ghost === true) continue;
      const aside: [number, number, number] = [Math.round((now.position[0] + 1) * 1000) / 1000, now.position[1], now.position[2]];
      if (now.object !== undefined) made.push({ ...structuredClone({ ...now.object, arrayLights: undefined }), uid: newId('o'), name: copyName(now.object.name, [...editor.sceneObjects(), ...made].map((item) => item.name)), position: aside, ...(now.object.light === undefined ? {} : { light: { type: now.object.light.type, id: editor.freeLightId(now.object.light.type, made.flatMap((item) => (item.light?.type === now.object!.light!.type ? [item.light.id] : []))) } }) });
      else if (now.id !== null && now.id !== undefined) made.push({ uid: newId('o'), name: copyName(editor.envTree()?.nodes.get(Number(key.slice(2)))?.name ?? '', [...editor.sceneObjects(), ...made].map((item) => item.name)), kind: 'copy', source: now.id, position: aside, rotation: [...now.rotation], scale: [...now.scale] });
    }
    if (made.length === 0) editor.setStatus(tr('Only objects with a Chroma id and your own objects can be copied'));
    else editor.addSceneObjects(made);
  }

  /** A copy of each picked thing on the other side (left to right). */
  mirror(keys: readonly string[] = this.editor.envSelection) {
    const editor = this.editor;
    const made: SceneObject[] = [];
    for (const key of keys) {
      const now = editor.sceneValues(key);
      if (now === null || now.object?.ghost === true) continue;
      const placing = mirrored(now);
      if (now.object !== undefined) {
        const { array: _array, arrayLights: _lights, ...rest } = structuredClone(now.object);
        made.push({ ...rest, ...placing, uid: newId('o'), name: copyName(now.object.name, [...editor.sceneObjects(), ...made].map((item) => item.name)), ...(rest.light === undefined ? {} : { light: { type: rest.light.type, id: editor.freeLightId(rest.light.type, made.flatMap((item) => (item.light?.type === rest.light!.type ? [item.light.id] : []))) } }) });
      } else if (now.id !== null && now.id !== undefined) made.push({ uid: newId('o'), name: copyName(editor.envTree()?.nodes.get(Number(key.slice(2)))?.name ?? '', [...editor.sceneObjects(), ...made].map((item) => item.name)), kind: 'copy', source: now.id, ...placing });
    }
    if (made.length === 0) editor.setStatus(tr('Only objects with a Chroma id and your own objects can be copied'));
    else editor.addSceneObjects(made);
  }

  /** Deletes the picked added objects; the game's ones are hidden. */
  remove(keys: readonly string[] = this.editor.envSelection) {
    const editor = this.editor;
    const own = keys.filter((key) => key.startsWith('o:')).map((key) => key.slice(2));
    const game = keys.filter((key) => key.startsWith('g:'));
    if (game.length > 0) editor.applyScene(game, () => ({ hidden: true }));
    if (own.length > 0) editor.removeSceneObjects(own);
  }

  private menu(event: MouseEvent, key: string) {
    event.preventDefault();
    const editor = this.editor;
    if (!editor.envSelection.includes(key)) editor.selectEnv([key]);
    const keys = editor.envSelection;
    if (key.startsWith('o:') && key.includes('#')) {
      const parentKey = key.slice(0, key.indexOf('#'));
      const allGroups = editor.allSceneGroupsFlat();
      const canMotion = editor.animTarget(key) !== null;
      setTimeout(() =>
        showMenu(event.clientX, event.clientY, [
          { label: keys.length > 1 ? tr('Selected: {0}', keys.length) : editor.thingName(key), heading: true },
          { label: tr('◆ Key all at playhead'), action: () => editor.addAnimKeys(keys, ['position', 'rotation', 'scale']) },
          { label: tr('Select parent array'), action: () => editor.selectEnv([parentKey]) },
          ...(canMotion
            ? [
                null,
                ...(editor.hasMotionClipboard() ? [{ label: tr('Paste effect'), hint: 'Ctrl+V', action: () => editor.pasteMotion(key) }] : []),
                { label: tr('＋ Motion from playhead'), heading: true },
                ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(key, kind) })),
              ]
            : []),
          null,
          { label: tr('＋ New group with this'), action: () => editor.addSceneGroup(editor.thingName(key), keys) },
          ...(allGroups.length > 0 ? [null, { label: tr('Add to group'), heading: true }, ...allGroups.map(({ group: g, depth }) => ({ label: `${'  '.repeat(depth)}${depth > 0 ? '↳ ' : ''}${g.name}`, action: () => editor.setSceneGroupMembers(g.id, keys, 'add') }))] : []),
          null,
          { label: tr('✕ Remove animation'), disabled: keys.every((k) => editor.animOf(k) === undefined), action: () => editor.clearAnims(keys) },
        ]),
      );
      return;
    }
    const game = key.startsWith('g:');
    const canMotion = editor.animTarget(key) !== null;
    setTimeout(() =>
      showMenu(event.clientX, event.clientY, [
        { label: tr('Selected: {0}', keys.length), heading: true },
        { label: '⧉ Copy', hint: 'Ctrl+D', action: () => this.copy() },
        { label: '⇋ Mirrored copy', hint: 'left to right', action: () => this.mirror() },
        ...(canMotion
          ? [
              null,
              ...(editor.hasMotionClipboard() ? [{ label: tr('Paste effect'), hint: 'Ctrl+V', action: () => editor.pasteMotion(key) }] : []),
              { label: tr('＋ Motion from playhead'), heading: true },
              ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(key, kind) })),
            ]
          : []),
        null,
        { label: 'Multiply', heading: true },
        ...ARRAY_KINDS.map((kind) => ({ label: ARRAY_NAMES[kind], action: () => editor.setArray(keys, (base) => defaultArray(kind, base)) })),
        ...(() => {
          const singleArr = keys.length === 1 && key.startsWith('o:') && !key.includes('#') ? editor.sceneObjects().find((o) => `o:${o.uid}` === key && o.array !== undefined) : undefined;
          if (singleArr?.array === undefined) return [];
          const n = arrayCount(singleArr.array);
          return [
            { label: tr('Select all copies (×{0})', n), action: () => editor.selectArrayAll(singleArr.uid) },
            { label: tr('＋ Group from array (×{0})', n), action: () => editor.addSceneGroup(singleArr.name, [`o:${singleArr.uid}`]) },
          ];
        })(),
        ...(game
          ? [
              { label: 'Select all alike', hint: 'neighbours with the same name', action: () => editor.selectEnv(this.alike(key)) },
              { label: 'Select every second of the alike', action: () => editor.selectEnv(this.alike(key).filter((_item, at) => at % 2 === 0)) },
              { label: 'Select every third of the alike', action: () => editor.selectEnv(this.alike(key).filter((_item, at) => at % 3 === 0)) },
            ]
          : []),
        null,
        { label: '◌ Hide / show', action: () => editor.applyScene(keys, (_key, now) => ({ hidden: !now.hidden })) },
        game ? { label: '↺ Back as it was', action: () => editor.applyScene(keys, () => 'reset') } : { label: '🗑 Delete', hint: 'Delete', action: () => this.remove() },
      ]),
    );
  }

  // ----- adding ------------------------------------------------------------------------------------------

  /** A new shape in front of the camera; `lamp`: made of a light material, with a light ID of its own. */
  addShape(shape: Shape, lamp: boolean) {
    const editor = this.editor;
    const materials = editor.sceneMaterials();
    const wanted = (material: SceneMaterial) => isLightShader(material.shader) === lamp;
    // (the material picked last of the right kind — or a first one made)
    const lastUsed = [...editor.sceneObjects()].reverse().find((object) => object.material !== undefined && materials[object.material] !== undefined && wanted(materials[object.material]!))?.material;
    let name = lastUsed ?? Object.keys(materials).find((item) => wanted(materials[item]!));
    let added: Record<string, SceneMaterial> | undefined;
    if (name === undefined) {
      name = tr(lamp ? 'Light' : 'Material');
      for (let n = 2; materials[name] !== undefined; n++) name = `${tr(lamp ? 'Light' : 'Material')} ${String(n)}`;
      added = { [name]: lamp ? { shader: 'OpaqueLight', color: [1, 1, 1, 1] } : { shader: 'Standard', color: [0.6, 0.6, 0.65, 1] } };
    }
    const count = editor.sceneObjects().filter((object) => object.shape === shape).length + 1;
    const type = 0;
    // (not into another new thing standing there: a metre aside for each)
    const place = this.placeAhead();
    while (editor.sceneObjects().some((object) => object.kind === 'shape' && Math.hypot(object.position[0] - place[0], object.position[1] - place[1], object.position[2] - place[2]) < 0.3)) place[0] = Math.round((place[0] + 1) * 10) / 10;
    editor.addSceneObjects(
      [{ uid: newId('o'), name: `${tr(SHAPE_NAMES[shape])} ${String(count)}`, kind: 'shape', shape, material: name, position: place, rotation: [0, 0, 0], scale: lamp ? [0.2, 3, 0.2] : [1, 1, 1], ...(lamp ? { light: { type, id: editor.freeLightId(type) } } : {}) }],
      added,
    );
    this.material = null;
  }

  // ----- the right panel ---------------------------------------------------------------------------------

  private section(title: string) {
    return Object.assign(document.createElement('div'), { className: 'env-row-title', textContent: title });
  }

  private renderInspector() {
    const root = this.inspectorRoot;
    root.replaceChildren();
    const first = this.editor.envSelection[0];
    if (this.material !== null) this.renderMaterial(root, this.material);
    else if (this.editor.selectedSceneGroupId !== null && this.editor.sceneGroupById(this.editor.selectedSceneGroupId) !== undefined) this.renderGroup(root, this.editor.selectedSceneGroupId);
    else if (first === 'f:fog') {
      this.renderFog(root);
      this.renderKeys(root);
    } else if (first === 'p:player') this.renderPlayer(root);
    else if (first !== undefined && this.editor.sceneValues(first) !== null) this.renderObjects(root);
    else if (this.editor.animSelection.size > 0 || this.editor.motionSelection !== null) {
      this.renderKeys(root);
      const activeMotion = this.editor.motionSelection === null ? undefined : this.editor.sceneMotions().find((item) => item.id === this.editor.motionSelection);
      if (activeMotion !== undefined) this.renderMotion(root, activeMotion);
    } else this.renderObjects(root);
  }

  /** The sections open on the right (they stay as they were left). */
  private readonly folds = new Set<string>();
  private readonly arrayShown = new Set<string>();

  /** A section that opens and closes: its title, a word of what's in it; its inside is returned. */
  private fold(root: HTMLElement, id: string, title: string, about = ''): HTMLElement {
    const box = document.createElement('details');
    box.className = 'env-fold';
    box.open = this.folds.has(id);
    const summary = document.createElement('summary');
    summary.append(Object.assign(document.createElement('span'), { textContent: title }), Object.assign(document.createElement('em'), { textContent: about }));
    box.addEventListener('toggle', () => {
      if (box.open) this.folds.add(id);
      else this.folds.delete(id);
    });
    const body = document.createElement('div');
    body.className = 'env-fold-body';
    box.append(summary, body);
    root.append(box);
    return body;
  }

  private renderObjects(root: HTMLElement) {
    const editor = this.editor;
    const keys = editor.envSelection.filter((key) => editor.sceneValues(key) !== null);
    const first = keys[0];
    const now = first === undefined ? null : editor.sceneShown(first);
    if (first === undefined || now === null) {
      root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('Select an object: click it in the 3D view or in the list on the left. Ctrl adds to the selection, Shift selects everything from the previous one to this one. New objects — the “＋ Object” and “＋ Light” buttons above the 3D view.') }));
      return;
    }
    const object = now.object;
    const node = object === undefined ? editor.envTree()?.nodes.get(Number(first.slice(2))) : undefined;
    const able = keys.filter((key) => editor.animTarget(key) !== null);
    const anim = editor.animOf(first);

    // the name, and what can be done with the picked — small buttons beside it
    const head = document.createElement('div');
    head.className = 'env-headline';
    if (object !== undefined && object.of === undefined && keys.length === 1) {
      const name = Object.assign(document.createElement('input'), { type: 'text', value: object.name, className: 'env-name-input' });
      name.addEventListener('change', () => editor.changeObjects([object.uid], (item) => (item.name = name.value.trim() || item.name)));
      head.append(name);
    } else if (object?.of !== undefined && keys.length === 1) {
      const title = Object.assign(document.createElement('h3'), { textContent: editor.thingName(first) });
      head.append(title);
    } else {
      const title = Object.assign(document.createElement('h3'), { textContent: keys.length === 1 ? (node?.name ?? '') : tr('Objects picked: {0}', keys.length) });
      title.title = keys.length === 1 ? (now.id ?? '') : tr('Several selected: the drums and the 3D handles change all of them by the same amount (the numbers shown are the first one\'s).');
      head.append(title);
    }
    const icon = (text: string, title: string, run: (event: MouseEvent) => void) => {
      const item = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: text, title });
      item.addEventListener('click', run);
      head.append(item);
    };
    const game = keys.filter((key) => key.startsWith('g:'));
    const own = keys.filter((key) => key.startsWith('o:') && !key.includes('#'));
    const isArrayItem = object?.of !== undefined && keys.length === 1;
    if (!isArrayItem) {
      icon(now.hidden ? '◌' : '👁', 'Hide the picked objects in the game (with everything inside them)', () => editor.applyScene(keys, () => ({ hidden: !now.hidden })));
      icon('⧉', 'One more such object next to it (Ctrl+D)', () => this.copy(keys));
      icon('⇋', 'A copy on the other side: left to right', () => this.mirror(keys));
    }
    if (game.length > 0) icon('↺', 'Remove all changes of the selected game objects', () => editor.applyScene(keys, () => 'reset'));
    if (own.length > 0) icon('🗑', 'Delete the selected own objects (Delete)', () => this.remove(own));
    icon('⋯', 'More', (event) => {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      setTimeout(() =>
        showMenu(rect.left, rect.bottom + 2, [
          ...(game.length === 1 && keys.length === 1 ? [{ label: 'Select all alike', hint: 'neighbours with the same name', action: () => editor.selectEnv(this.alike(first)) }] : []),
          { label: '◆ Key everything at once', hint: 'position, rotation, scale', disabled: able.length === 0, action: () => editor.addAnimKeys(able, ANIM_PARTS) },
          { label: '✕ Remove animation', hint: 'all keys of the selected', disabled: !able.some((key) => editor.animOf(key) !== undefined), action: () => editor.clearAnims(able) },
          ...(able.length > 0 && !first.startsWith('p:') ? [null, { label: tr('＋ Motion from the current beat'), heading: true }, ...MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(able[0]!, kind) }))] : []),
        ]),
      );
    });
    root.append(head);
    if (object === undefined && (now.id === null || now.id === undefined)) {
      root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('This object has no id for Chroma; only an object above or below it in the tree can be changed.') }));
      return;
    }

    const tabs = document.createElement('div');
    tabs.className = 'env-inspector-tabs';
    for (const [id, label] of [['object', 'Object'], ['animation', 'Animation'], ['more', 'Arrays & Code']] as const) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: tr(label), className: this.inspectorTab === id ? 'active' : '' });
      button.addEventListener('click', () => {
        this.inspectorTab = id;
        this.render();
      });
      tabs.append(button);
    }
    root.append(tabs);
    // Always show selected keyframe parameters or active motion immediately, even when on the Object tab
    if (this.inspectorTab !== 'animation') {
      this.renderKeys(root);
      const activeMotion = editor.motionSelection === null ? undefined : editor.sceneMotions().find((item) => item.id === editor.motionSelection);
      if (activeMotion !== undefined) this.renderMotion(root, activeMotion);
    }
    if (this.inspectorTab === 'animation') {
      this.renderAnimationOverview(root, first, able, anim);
      this.renderKeys(root);
      const activeMotion = editor.motionSelection === null ? undefined : editor.sceneMotions().find((item) => item.id === editor.motionSelection);
      if (activeMotion !== undefined) this.renderMotion(root, activeMotion);
      return;
    }
    if (this.inspectorTab === 'more') {
      if (isArrayItem && object?.of !== undefined) {
        const goParent = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Select parent array') });
        goParent.addEventListener('click', () => editor.selectEnv([`o:${object.of!}`]));
        root.append(goParent);
      } else {
        const array = object?.array;
        if (array !== undefined && !this.arrayShown.has(object!.uid)) {
          this.arrayShown.add(object!.uid);
          this.folds.add('array');
        }
        this.renderArray(this.fold(root, 'array', tr('Multiplying'), array === undefined ? '' : `${tr(ARRAY_NAMES[array.kind])} ×${String(arrayCount(array))}`), keys, object);
      }
      if (first.startsWith('g:') && keys.length === 1) this.renderRule(root, first);
      const written = this.fold(root, 'written', tr('How it\'s written into the map'));
      if (keys.length === 1 && (first.startsWith('g:') || object?.kind === 'copy')) {
        this.renderLookupOverride(written, first, now.id ?? object?.source ?? '', object);
      }
      const commands = keys.flatMap((key) => {
        const values = editor.sceneValues(key);
        if (values === null) return [];
        if (values.object !== undefined) return expandObjects([values.object]).slice(0, 4).map((item) => objectCommand(item, editor.sceneMaterials()));
        const edit = editor.sceneEdits().find((item) => item.id === values.id);
        return [edit === undefined ? null : sceneCommand(edit)];
      }).filter((command) => command !== null);
      const jsonText = commands.length === 0 ? '' : commands.map((command) => JSON.stringify(command, null, 2)).join(',\n');
      const bar = document.createElement('div');
      bar.className = 'env-code-bar';
      bar.append(Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: commands.length === 0 ? tr('No JSON output yet') : tr('Chroma JSON') }));
      const copyBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('📋 Copy') });
      copyBtn.disabled = jsonText === '';
      copyBtn.addEventListener('click', () => this.copyJson(jsonText, copyBtn));
      bar.append(copyBtn);
      written.append(bar);
      const code = document.createElement('pre');
      code.className = 'env-code';
      code.textContent = commands.length === 0 ? tr('The object is unchanged — nothing is written into the map.\nid: {0}', now.id ?? '') : jsonText;
      written.append(code);
      return;
    }

    // where it stands: a line a part — its three numbers, its key, back as the game has it
    const ownShapes = new Set(editor.sceneObjects().filter((item) => item.kind === 'shape').map((item) => `o:${item.uid}`));
    if (keys.every((key) => !ownShapes.has(key.includes('#') ? key.slice(0, key.indexOf('#')) : key))) {
      const space = now.space ?? 'local';
      const toggle = Object.assign(document.createElement('button'), { type: 'button', className: 'env-space', textContent: space === 'world' ? tr('Save: World') : tr('Save: Local') });
      toggle.title = space === 'world' ? tr('World position and rotation (position / rotation). Click to switch to the parent\'s axes') : tr('Position and rotation relative to the game parent (localPosition / localRotation). Click to switch to world space');
      toggle.addEventListener('click', () => editor.setSceneSpace(keys, space === 'world' ? 'local' : 'world'));
      root.append(toggle);
    }
    const axes = ['X', 'Y', 'Z'];
    const here = editor.snapBeat(editor.playhead());
    const line = (label: string, part: 'position' | 'rotation' | 'scale', step: number, min: number, max: number, hint: string) => {
      const row = document.createElement('div');
      row.className = 'env-line';
      const name = Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: label });
      name.title = hint;
      const drums = document.createElement('div');
      drums.className = 'env-drums';
      now[part].forEach((value, axis) => {
        const cell = document.createElement('label');
        cell.append(
          Object.assign(document.createElement('span'), { className: ['axis-x', 'axis-y', 'axis-z'][axis]!, textContent: axes[axis]! }),
          numberDrum(`env:${first}:${part}:${String(axis)}`, value, (next) =>
            // (every picked one changed by as much as the first)
            editor.applyScene(keys, (_key, values) => {
              const list = [...values[part]] as [number, number, number];
              list[axis] = Math.round((list[axis]! + next - value) * 10000) / 10000;
              return { [part]: list };
            }, `env:${part}:${String(axis)}`), { step, min, max, digits: 4 }),
        );
        drums.append(cell);
      });
      row.append(name, drums);
      if (able.length > 0) row.append(this.keyButton(able, part));
      if (now.own !== undefined) {
        const back = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '↺', title: 'Back as in the game' });
        back.disabled = now[part].every((value, k) => Math.abs(value - now.own![part][k]!) < 1e-6);
        back.addEventListener('click', () => editor.applyScene(keys, (_key, values) => (values.own === undefined ? {} : { [part]: values.own[part] })));
        row.append(back);
      }
      root.append(row);
    };
    const world = object?.kind === 'shape';
    if (object?.of !== undefined) root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('Array element: moving, rotating or scaling it sets an individual animation key at the current beat without breaking the array.') }));
    if (object?.ghost === true) root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('A multiplied game object: the first one is the game object itself ({0}). To move everything, move it; here are the number and step of the copies.', object.source ?? '') }));
    else {
      line('Position', 'position', 0.1, -500, 500, world ? 'Position in the world, in metres: X — right, Y — up, Z — forward' : 'The object\'s own position relative to its parent, in metres: X right, Y up, Z forward');
      line('Turn', 'rotation', 1, -360, 360, 'Rotation of the object about the X, Y, Z axes, in degrees');
      line('Scale', 'scale', 0.05, 0, 200, 'Size of the object along the axes (1 — as in the game; for a shape — metres)');
    }
    // a lamp: how bright its colour is, how much it glows in the fog
    const lamps = able.filter((key) => editor.isTube(key));
    if (lamps.length > 0 && lamps.length === able.length) {
      this.valueLine(root, 'Brightness', 'Multiplier of the light\'s colour brightness (colorAlphaMultiplier, 1 — as is)', lamps, 'alpha', { step: 0.05, min: 0, max: 20, digits: 2 });
      this.valueLine(root, 'Glow', 'Multiplier of the light\'s glow in the fog (bloomFogIntensityMultiplier, 1 — as is)', lamps, 'bloom', { step: 0.05, min: 0, max: 20, digits: 2 });
    }
    this.renderLink(root, able);
    if (object?.kind === 'shape') this.renderShape(root, object, keys);
  }

  /** Useful Animation tab overview so it is never blank when no key is currently selected. */
  private renderAnimationOverview(root: HTMLElement, first: string, able: readonly string[], anim: ReturnType<Editor['animOf']>) {
    const editor = this.editor;
    const actions = document.createElement('div');
    actions.className = 'env-anim-actions';
    const keyAll = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('◆ Key at beat'), title: tr('Set position, rotation and scale keys at the current beat') });
    keyAll.disabled = able.length === 0;
    keyAll.addEventListener('click', () => editor.addAnimKeys(able, ANIM_PARTS));
    actions.append(keyAll);
    if (able.length > 0 && !first.startsWith('p:')) {
      const addMotion = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ Motion ▾'), title: tr('Add a ready-made motion block from the current beat') });
      addMotion.addEventListener('click', () => {
        const rect = addMotion.getBoundingClientRect();
        setTimeout(() => showMenu(rect.left, rect.bottom + 2, MOTION_KINDS.map((kind) => ({ label: tr(MOTION_NAMES[kind]), action: () => editor.addMotion(able[0]!, kind) }))));
      });
      actions.append(addMotion);
    }
    const motions = editor.motionsOf(first);
    if (hasKeys(anim) || motions.length > 0) {
      const clear = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('✕ Clear'), title: tr('Remove all animation keys on the selected objects') });
      clear.disabled = !able.some((key) => editor.animOf(key) !== undefined);
      clear.addEventListener('click', () => editor.clearAnims(able));
      actions.append(clear);
    }
    root.append(actions);

    const partNames: Partial<Record<AnimPart, string>> = { position: 'Position', rotation: 'Turn', scale: 'Scale', alpha: 'Brightness', bloom: 'Glow', color: 'Color' };
    const keyedParts = ALL_PARTS.filter((part) => (anim?.keys[part]?.length ?? 0) > 0);
    if (keyedParts.length === 0 && motions.length === 0) {
      root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('No keys yet — click “◆ Key at beat”, press K, or turn on Auto-key to animate this object.') }));
      return;
    }
    if (keyedParts.length > 0) {
      const list = document.createElement('div');
      list.className = 'env-anim-list';
      for (const part of keyedParts) {
        const count = anim!.keys[part]!.length;
        const firstKey = [...anim!.keys[part]!].sort((a, b) => a.beat - b.beat)[0]!;
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'env-anim-item';
        item.classList.toggle('active', anim!.keys[part]!.some((k) => editor.animSelection.has(k.id)));
        item.append(
          Object.assign(document.createElement('span'), { textContent: `◆ ${tr(partNames[part] ?? part)}` }),
          Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: tr('Keys: {0}', count) }),
        );
        item.addEventListener('click', () => {
          editor.seek(firstKey.beat);
          editor.selectAnimKeys([firstKey.id]);
        });
        list.append(item);
      }
      root.append(list);
    }
    if (motions.length > 0) {
      const list = document.createElement('div');
      list.className = 'env-anim-list';
      for (const motion of motions) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'env-anim-item';
        item.classList.toggle('active', editor.motionSelection === motion.id);
        item.append(
          Object.assign(document.createElement('span'), { textContent: `▶ ${tr(MOTION_NAMES[motion.kind])}` }),
          Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: `${motion.start}–${motion.end}` }),
        );
        item.addEventListener('click', () => {
          editor.motionSelection = motion.id;
          editor.emit('selection');
        });
        list.append(item);
      }
      root.append(list);
    }
  }

  /** Manual override for Chroma id & lookupMethod on a game object or copy. */
  private renderLookupOverride(root: HTMLElement, key: string, defaultId: string, object: SceneObject | undefined) {
    const editor = this.editor;
    const edit = object === undefined ? editor.sceneEdits().find((item) => item.id === defaultId) : undefined;
    const curId = object !== undefined ? (object.lookupId ?? defaultId) : (edit?.lookupId ?? defaultId);
    const curMethod: LookupMethod = object !== undefined ? (object.lookupMethod ?? 'Exact') : (edit?.lookupMethod ?? 'Exact');
    const isCustom = (object !== undefined ? object.lookupId !== undefined || object.lookupMethod !== undefined : edit?.lookupId !== undefined || edit?.lookupMethod !== undefined);
    const box = document.createElement('div');
    box.className = 'env-lookup-box';
    const header = document.createElement('div');
    header.className = 'env-code-bar';
    header.append(Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: tr('Lookup rule (advanced)') }));
    const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('↺ Auto') });
    reset.disabled = !isCustom;
    reset.title = tr('Reset id and lookupMethod back to automatic Exact match');
    reset.addEventListener('click', () => editor.setSceneLookup(key, undefined, undefined));
    header.append(reset);
    box.append(header);

    const methodRow = document.createElement('label');
    methodRow.className = 'env-lookup-row';
    const methodSelect = document.createElement('select');
    for (const m of LOOKUP_METHODS) methodSelect.append(Object.assign(document.createElement('option'), { value: m, textContent: m }));
    methodSelect.value = curMethod;
    methodSelect.addEventListener('change', () => editor.setSceneLookup(key, idInput.value, methodSelect.value as LookupMethod));
    methodRow.append(Object.assign(document.createElement('span'), { textContent: tr('Method') }), methodSelect);

    const idRow = document.createElement('label');
    idRow.className = 'env-lookup-row';
    const idInput = Object.assign(document.createElement('input'), { type: 'text', value: curId, placeholder: defaultId });
    idInput.title = tr('Custom Chroma id pattern (Regex, Contains, Exact…)');
    idInput.addEventListener('change', () => editor.setSceneLookup(key, idInput.value, methodSelect.value as LookupMethod));
    idRow.append(Object.assign(document.createElement('span'), { textContent: tr('Lookup ID') }), idInput);

    box.append(methodRow, idRow);
    root.append(box);
  }

  private copyJson(text: string, button: HTMLButtonElement) {
    if (text === '') return;
    void navigator.clipboard?.writeText(text).then(
      () => {
        const before = button.textContent;
        button.textContent = tr('✓ Copied');
        this.editor.setStatus(tr('JSON copied to clipboard'));
        window.setTimeout(() => (button.textContent = before), 1400);
      },
      () => this.editor.setStatus(tr('Could not copy to clipboard')),
    );
  }

  /** A ready motion's settings: when, and what it does. */
  private renderMotion(root: HTMLElement, motion: SceneMotion) {
    const editor = this.editor;
    const box = document.createElement('div');
    box.className = 'env-motion';
    const head = document.createElement('div');
    head.className = 'env-headline';
    head.append(Object.assign(document.createElement('h3'), { textContent: `▶ ${tr(MOTION_NAMES[motion.kind])}` }));
    const copyBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '⧉', title: tr('Copy effect (Ctrl+C)') });
    copyBtn.addEventListener('click', () => editor.copyMotion(motion.id));
    head.append(copyBtn);
    if (isPeriodic(motion)) {
      const bake = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '◆', title: tr('Turn into keys: the motion becomes ordinary keys (every quarter beat)') });
      bake.addEventListener('click', () => editor.bakeMotion(motion.id));
      head.append(bake);
    }
    const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '🗑', title: tr('Delete the motion (Delete)') });
    remove.addEventListener('click', () => editor.removeMotion(motion.id));
    head.append(remove);
    box.append(head);
    const set = (patch: (item: SceneMotion) => void, merge: string) => editor.changeMotion(motion.id, patch, `motion:${motion.id}:${merge}`);
    const row = (label: string, hint: string, ...controls: HTMLElement[]) => {
      const line = document.createElement('div');
      line.className = 'env-line env-line-wide';
      const name = Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr(label) });
      name.title = tr(hint);
      const pair = document.createElement('div');
      pair.className = 'env-pair';
      pair.append(...controls);
      line.append(name, pair);
      box.append(line);
    };
    const drum = (name: string, value: number, put: (item: SceneMotion, next: number) => void, options: { step: number; min?: number; max?: number; digits?: number; beats?: boolean }) => numberDrum(`motion:${motion.id}:${name}`, value, (next) => set((item) => put(item, next), name), options);
    const beatStep = beatDrumStep(editor.snap);
    const choice = (options: [string, string][], value: string, put: (item: SceneMotion, next: string) => void) => {
      const select = document.createElement('select');
      for (const [id, text] of options) select.append(Object.assign(document.createElement('option'), { value: id, textContent: tr(text) }));
      select.value = value;
      select.addEventListener('change', () => set((item) => put(item, select.value), 'choice'));
      return select;
    };
    const check = (text: string, value: boolean, put: (item: SceneMotion, next: boolean) => void) => {
      const label = document.createElement('label');
      label.className = 'adjust-check';
      const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: value });
      input.addEventListener('change', () => set((item) => put(item, input.checked), 'check'));
      label.append(input, ` ${tr(text)}`);
      return label;
    };
    row(
      'Beats',
      'From which beat and for how many beats the motion lasts',
      drum(`start:${String(beatStep)}`, motion.start, (item, next) => ((item.start = Math.max(0, next)), (item.end = item.start + (motion.end - motion.start))), { step: beatStep, min: 0, max: 100000, beats: true }),
      drum(`length:${String(beatStep)}`, motion.end - motion.start, (item, next) => (item.end = item.start + Math.max(1 / 64, next)), { step: beatStep, min: beatStep, max: 10000, beats: true }),
    );
    row(
      'Layer',
      'Timeline layer for organizing overlapping effects (all layers combine in 3D)',
      drum('layer', motion.layer ?? 0, (item, next) => {
        const lv = Math.max(0, Math.round(next));
        item.layer = lv === 0 ? undefined : lv;
      }, { step: 1, min: 0, max: 32, digits: 0 }),
    );
    const axis = (label: string, all = false) => {
      const group = document.createElement('div');
      group.className = 'env-axis-group';
      const choices: [number, string, string][] = [
        [0, 'X', 'axis-x'],
        [1, 'Y', 'axis-y'],
        [2, 'Z', 'axis-z'],
        ...(all ? [[3, tr('all'), 'axis-all'] as [number, string, string]] : []),
      ];
      for (const [val, text, cls] of choices) {
        const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: `${cls}${motion.axis === val ? ' active' : ''}` });
        btn.addEventListener('click', () => set((item) => (item.axis = val), 'axis'));
        group.append(btn);
      }
      row(label, 'Axis of the motion', group);
    };
    const period = (hint: string) => row('Period, beats', hint, drum(`period:${String(beatStep)}`, motion.period, (item, next) => (item.period = Math.max(1 / 64, next)), { step: beatStep, min: beatStep, max: 1000, beats: true }));
    const reverse = () => box.append(check('The other way', motion.reverse === true, (item, next) => (item.reverse = next || undefined)));
    const easingOptions: [string, string][] = EASINGS.map(([id, title]) => [id, title]);
    if (motion.kind === 'transform') {
      row('Δ Position', 'Offset in metres (X Y Z)', ...[0, 1, 2].map((k) => drum(`dpos${String(k)}`, motion.deltaPos?.[k] ?? 0, (item, next) => {
        const d: [number, number, number] = [...(item.deltaPos ?? [0, 0, 0])];
        d[k] = next;
        item.deltaPos = d;
      }, { step: 0.25, min: -500, max: 500, digits: 2 })));
      row('Δ Turn, °', 'Extra rotation in degrees (X Y Z)', ...[0, 1, 2].map((k) => drum(`drot${String(k)}`, motion.deltaRot?.[k] ?? 0, (item, next) => {
        const d: [number, number, number] = [...(item.deltaRot ?? [0, 0, 0])];
        d[k] = next;
        item.deltaRot = d;
      }, { step: 5, min: -1080, max: 1080, digits: 1 })));
      row('Δ Scale, ×', 'Size multiplier (1 = unchanged)', ...[0, 1, 2].map((k) => drum(`dscl${String(k)}`, motion.deltaScale?.[k] ?? 1, (item, next) => {
        const d: [number, number, number] = [...(item.deltaScale ?? [1, 1, 1])];
        d[k] = next;
        item.deltaScale = d;
      }, { step: 0.1, min: 0, max: 50, digits: 2 })));
      row('Easing', 'Transition curve', choice(easingOptions, motion.easing ?? 'easeInOutQuad', (item, next) => (item.easing = next)));
      row('Repeats', 'How many times the move plays inside the block', drum('repeat', motion.repeat ?? 1, (item, next) => (item.repeat = Math.max(1, Math.round(next))), { step: 1, min: 1, max: 64, digits: 0 }));
      box.append(check('Back and forth (ping-pong)', motion.pingPong === true, (item, next) => (item.pingPong = next || undefined)));
    } else if (motion.kind === 'visibility') {
      row('Mode', 'Appear, disappear, or visible only during this block (scene act)', choice([['appear', 'Appear'], ['disappear', 'Disappear'], ['showOnly', 'Show only here']], motion.visMode ?? 'appear', (item, next) => (item.visMode = next as VisibilityMode)));
      row('Style', 'How objects enter or leave the scene', choice([['pop', 'Pop (scale)'], ['rise', 'Rise from below'], ['drop', 'Drop from above'], ['instant', 'Instant switch']], motion.visStyle ?? 'pop', (item, next) => (item.visStyle = next as VisibilityStyle)));
      if ((motion.visStyle ?? 'pop') === 'rise' || motion.visStyle === 'drop') {
        row('Travel, m', 'How far objects rise or drop in metres', drum('size', motion.size || 6, (item, next) => (item.size = next), { step: 0.5, min: 0, max: 200, digits: 1 }));
      }
      if ((motion.visStyle ?? 'pop') !== 'instant') {
        row('Easing', 'Entrance/exit curve', choice(easingOptions, motion.easing ?? 'easeOutBack', (item, next) => (item.easing = next)));
      }
    } else if (motion.kind === 'shake') {
      row('What shakes', 'Shake position or rotation', choice([['position', 'position'], ['rotation', 'rotation']], motion.part ?? 'position', (item, next) => (item.part = next as 'position' | 'rotation')));
      axis('Axes', true);
      row('Strength', 'Shake amplitude (metres or degrees)', drum('size', motion.size, (item, next) => (item.size = Math.max(0, next)), { step: 0.05, min: 0, max: 100, digits: 2 }));
      row('Step, beats', 'Beat interval between shake impulses', drum(`period:${String(beatStep)}`, motion.period, (item, next) => (item.period = Math.max(1 / 64, next)), { step: beatStep, min: beatStep, max: 4, beats: true }));
      row('Decay', 'How much the shake fades by the end (0 — steady, 1 — fades to zero)', drum('decay', motion.decay ?? 0.6, (item, next) => (item.decay = Math.max(0, Math.min(1, next))), { step: 0.1, min: 0, max: 1, digits: 2 }));
      row('Seed', 'Deterministic shake pattern number', seedControl(motion.seed ?? 1, (next) => set((item) => (item.seed = next), 'seed'), { min: 1, rerollTitle: 'New random shake pattern' }));
    } else if (motion.kind === 'audio') {
      const eqMode = motion.eqMode ?? (motion.band !== undefined && motion.eqLowHz === undefined ? 'band' : 'eq');
      row('Mode', 'Equalizer splits frequencies from low (first/lower objects) to high (last/far objects)', choice([['eq', 'Equalizer (low → high)'], ['meter', 'Level meter (VU)'], ['level', 'Loudness wave'], ['band', 'Single band']], eqMode, (item, next) => (item.eqMode = next as SceneMotion['eqMode'])));
      if (eqMode === 'band') {
        row('Band', 'Frequency range of the song spectrum', choice([['bass', 'Bass (kick / sub)'], ['mid', 'Mids (vocals / synth)'], ['high', 'Highs (hats / air)']], motion.band ?? 'bass', (item, next) => (item.band = next as AudioBand)));
      }
      row('What changes', 'Which property reacts to the audio', choice([['scale', 'scale'], ['position', 'position'], ['rotation', 'rotation']], motion.part ?? 'scale', (item, next) => (item.part = next as SceneMotion['part'])));
      axis('Axes', (motion.part ?? 'scale') === 'scale');
      if ((motion.part ?? 'scale') === 'scale') {
        box.append(check('Grow from base', motion.eqAnchorBase === true, (item, next) => (item.eqAnchorBase = next || undefined)));
      }
      row('Strength', 'How strongly the frequency level drives this property', drum('size', motion.size, (item, next) => (item.size = next), { step: 0.1, min: -100, max: 100, digits: 2 }));
      if (eqMode !== 'band') {
        row('Sensitivity', 'Auto-range gain multiplier (1 — normal)', drum('eqGain', motion.eqGain ?? 1, (item, next) => (item.eqGain = Math.max(0.05, next)), { step: 0.1, min: 0.05, max: 4, digits: 2 }));
        row('Frequency, Hz', 'Low and high frequency limits across objects',
          drum('eqLowHz', motion.eqLowHz ?? 40, (item, next) => (item.eqLowHz = Math.max(20, Math.min((item.eqHighHz ?? 12000) - 20, Math.round(next)))), { step: 20, min: 20, max: 8000, digits: 0 }),
          drum('eqHighHz', motion.eqHighHz ?? 12000, (item, next) => (item.eqHighHz = Math.min(16000, Math.max((item.eqLowHz ?? 40) + 20, Math.round(next)))), { step: 200, min: 100, max: 16000, digits: 0 }),
        );
        row('Dies down in, beats', 'Release smoothing time in beats', drum(`eqRelease:${String(beatStep)}`, motion.eqRelease ?? 0.5, (item, next) => (item.eqRelease = Math.max(0, next)), { step: beatStep, min: 0, max: 8, beats: true }));
        row('Step, beats', 'Audio sampling resolution in beats', drum(`eqStep:${String(beatStep)}`, motion.eqStep ?? 1 / 8, (item, next) => (item.eqStep = Math.max(1 / 64, next)), { step: Math.min(beatStep, 1 / 8), min: 1 / 64, max: 1, beats: true }));
        if (eqMode === 'level') {
          row('Wave delay, beats', 'Time lag between neighboring objects', drum(`eqDelay:${String(beatStep)}`, motion.eqDelay ?? 0.125, (item, next) => (item.eqDelay = Math.max(0, next)), { step: Math.min(beatStep, 1 / 16), min: 0, max: 4, beats: true }));
        }
      }
    } else if (motion.kind === 'parent') {
      const parentOpts: [string, string][] = [['player', tr('Player')]];
      for (const g of editor.sceneGroups()) if (g.rig === true && `grp:${g.id}` !== motion.target) parentOpts.push([`grp:${g.id}`, `${g.name} (NE)`]);
      for (const o of editor.sceneObjects()) if (`o:${o.uid}` !== motion.target) parentOpts.push([`o:${o.uid}`, o.name]);
      row('Attach to', 'Temporary parent during this block (AssignTrackParent · Noodle Extensions)', choice(parentOpts, motion.parentTarget ?? 'player', (item, next) => (item.parentTarget = next)));
    } else if (motion.kind === 'orbit') {
      axis('Around axis');
      const orbitingGroupPivot = motion.target.startsWith('grp:') && motion.aroundPivot !== false;
      if (orbitingGroupPivot) {
        box.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Orbit radius is the distance from each object to the group pivot.') }));
      } else {
        row('Radius, m', 'How far the circle\'s centre is from the object (the object starts where it stands)', drum('size', motion.size, (item, next) => (item.size = next), { step: 0.25, min: 0, max: 500, digits: 2 }));
      }
      period('Beats for a full circle');
      reverse();
    } else if (motion.kind === 'swing') {
      axis('Around axis');
      row('Angle, °', 'How far it swings each way', drum('size', motion.size, (item, next) => (item.size = next), { step: 5, min: 0, max: 360, digits: 1 }));
      period('Beats there and back');
      reverse();
    } else if (motion.kind === 'spin') {
      axis('Around axis');
      period('Beats for a full turn');
      reverse();
    } else if (motion.kind === 'bob') {
      axis('Along axis');
      row('Range, m', 'How far it goes up and down', drum('size', motion.size, (item, next) => (item.size = next), { step: 0.1, min: 0, max: 100, digits: 2 }));
      period('Beats up and down');
      reverse();
    } else if (motion.kind === 'pulse') {
      axis('On axis', true);
      row('Growth, ×', 'How much bigger it gets at its largest (0.3 — by 30 %)', drum('size', motion.size, (item, next) => (item.size = next), { step: 0.05, min: 0, max: 20, digits: 2 }));
      period('Beats to grow and come back');
    } else if (motion.kind === 'follow') {
      row('Follows', 'Whose position the object repeats', choice([['head', 'head'], ['left', 'left hand'], ['right', 'right hand']], motion.source ?? 'head', (item, next) => (item.source = next)));
      row('Smoothing', 'How smoothly it catches up (lower — smoother, 0 — no smoothing)', drum('smooth', motion.smooth ?? 0, (item, next) => (item.smooth = Math.max(0, next)), { step: 1, min: 0, max: 100, digits: 1 }));
      row('Offset, m', 'Where the object is relative to the head or hand (world axes: X — right, Y — up, Z — forward)', ...[0, 1, 2].map((k) => drum(`offset${String(k)}`, motion.offset?.[k] ?? 0, (item, next) => {
        const offset = [...(item.offset ?? [0, 0, 0])];
        offset[k] = next;
        item.offset = offset;
      }, { step: 0.1, min: -100, max: 100, digits: 2 })));
      box.append(check('Turn the same way too', motion.turn === true, (item, next) => (item.turn = next || undefined)));
    } else {
      row('Source', 'Which game value drives the object', choice([['energy', 'energy (0–1)'], ['score', 'score percentage (0–1)'], ['combo', 'combo (÷100)'], ['progress', 'song progress (0–1)']], motion.source ?? 'energy', (item, next) => (item.source = next)));
      row('What changes', 'Which property of the object depends on the value', choice([['scale', 'scale'], ['position', 'position'], ['rotation', 'rotation']], motion.part ?? 'scale', (item, next) => {
        item.part = next as SceneMotion['part'];
        if (next !== 'scale' && item.axis >= 3) item.axis = 1;
      }));
      axis('On axis', (motion.part ?? 'scale') === 'scale');
      row('How much', (motion.part ?? 'scale') === 'scale' ? 'How many times bigger at value 1' : (motion.part ?? 'scale') === 'position' ? 'How many metres it moves at value 1' : 'How many degrees it turns at value 1', drum('size', motion.size, (item, next) => (item.size = next), { step: 0.1, min: -1000, max: 1000, digits: 2 }));
    }
    // Group pivot toggle (works on both Pivot-Rig and non-rig Chroma groups)
    const targetGroup = motion.target.startsWith('grp:') ? editor.sceneGroupById(motion.target.slice(4)) : undefined;
    const targetObj = motion.target.startsWith('o:') ? editor.sceneObjects().find((o) => `o:${o.uid}` === motion.target) : undefined;
    if (targetGroup !== undefined && (motion.kind === 'orbit' || motion.kind === 'spin' || motion.kind === 'swing' || motion.kind === 'pulse' || motion.kind === 'transform' || motion.kind === 'shake' || motion.kind === 'audio')) {
      box.append(check('Around group pivot', motion.aroundPivot !== false, (item, next) => (item.aroundPivot = next ? undefined : false)));
    }
    // MoGraph group / array cascade controls (Order, Spread, Falloff)
    const canCascade = motion.kind !== 'parent' && ((targetGroup !== undefined && targetGroup.rig !== true) || targetObj?.array !== undefined);
    if (canCascade) {
      box.append(Object.assign(document.createElement('div'), { className: 'env-subhead', textContent: tr('Group cascade (stagger)') }));
      row('Order', 'Spatial order of elements across the cascade', choice(GROUP_ORDERS.map((o) => [o, GROUP_ORDER_NAMES[o]]), motion.order ?? 'tree', (item, next) => (item.order = next === 'tree' ? undefined : (next as GroupOrder))));
      row('Spread, beats', 'Time delay from first to last element (0 — all move together)', drum(`spread:${String(beatStep)}`, motion.spread ?? 0, (item, next) => (item.spread = next <= 0 ? undefined : next), { step: beatStep, min: 0, max: Math.max(beatStep, (motion.end - motion.start) * 0.9), beats: true }));
      row('Falloff', 'Amplitude gradient from first to last (-1..+1, 0 — uniform)', drum('falloff', motion.falloff ?? 0, (item, next) => (item.falloff = Math.abs(next) < 1e-4 ? undefined : next), { step: 0.1, min: -1, max: 1, digits: 2 }));
      if (motion.order === 'random') {
        row('Order seed', 'Deterministic random order number', seedControl(motion.seed ?? 1, (next) => set((item) => (item.seed = next), 'seed'), { min: 1, rerollTitle: 'Shuffle order' }));
      }
    }
    box.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr(motion.kind === 'parent' ? 'Attaches at block start and detaches at block end (requires Noodle Extensions).' : isPeriodic(motion) ? 'The clip adds to the object\'s keys and optimizes automatically with pointDefinitions.' : 'While the block lasts it replaces this property\'s keys. The preview shows the head, hands and game values only roughly — check in the game.') }));
    root.append(box);
  }

  /** What the picked hang on: its name (a click picks it), 📌 pick another, ✕ unhook. */
  private renderLink(root: HTMLElement, keys: readonly string[]) {
    const editor = this.editor;
    const able = keys.filter((key) => key.startsWith('o:') || key.startsWith('g:'));
    if (able.length === 0) return;
    const parent = editor.linkParentOf(able[0]!);
    const children = editor.linkChildrenOf(able[0]!);
    const row = document.createElement('div');
    row.className = 'env-line env-line-wide';
    const name = Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr('Parent') });
    name.title = tr('What the object is attached to: it moves with it (Noodle Extensions required)');
    const pair = document.createElement('div');
    pair.className = 'env-pair';
    const shown = Object.assign(document.createElement('button'), { type: 'button', className: 'env-link-name', textContent: parent === null ? tr('No parent') : editor.thingName(parent) });
    shown.disabled = parent === null;
    shown.title = tr('Select the parent');
    shown.addEventListener('click', () => parent !== null && editor.selectEnv([parent]));
    const pick = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '📌' });
    pick.classList.toggle('active', editor.linkPicking !== null);
    pick.title = tr('Attach to another object: click, then click the parent in the 3D view or in the list');
    pick.addEventListener('click', () => (editor.linkPicking !== null ? ((editor.linkPicking = null), editor.emit('selection')) : editor.startLinkPick(able)));
    pair.append(shown, pick);
    if (parent !== null) {
      const off = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '✕', title: tr('Detach') });
      off.addEventListener('click', () => editor.setLinkParent(able, null));
      pair.append(off);
    }
    row.append(name, pair);
    root.append(row);
    if (children.length > 0) {
      const list = Object.assign(document.createElement('div'), { className: 'nm-dim env-link-children', textContent: tr('Attached to it: {0}', children.map((key) => editor.thingName(key)).join(', ')) });
      root.append(list);
    }
  }

  /** "By a rule": of the like ones — every N-th, from one to another. */
  private renderRule(root: HTMLElement, key: string) {
    const editor = this.editor;
    const like = this.alike(key);
    if (like.length < 3) return;
    const rule = this.rule;
    const body = this.fold(root, 'rule', tr('Select by a rule'), tr('alike: {0}', like.length));
    const row = document.createElement('div');
    row.className = 'env-line env-line-free';
    const drums = document.createElement('div');
    drums.className = 'env-drums';
    const cell = (label: string, name: 'every' | 'from' | 'to', min: number, hint: string) => {
      const item = document.createElement('label');
      item.title = hint;
      item.append(Object.assign(document.createElement('span'), { textContent: label }), numberDrum(`env:rule:${name}`, rule[name], (next) => (rule[name] = Math.max(min, Math.round(next))), { step: 1, min, max: like.length, digits: 0 }));
      drums.append(item);
    };
    cell('every', 'every', 1, 'Every which one: 1 — all in a row, 2 — every other');
    cell('from', 'from', 1, 'Which one to start from');
    cell('to', 'to', 0, 'Which one to end at (0 — up to the last)');
    const pick = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Select' });
    pick.addEventListener('click', () => {
      const to = rule.to === 0 ? like.length : rule.to;
      editor.selectEnv(like.filter((_item, at) => at + 1 >= rule.from && at + 1 <= to && (at + 1 - rule.from) % rule.every === 0));
    });
    row.append(drums, pick);
    body.append(row);
  }

  /** Full keyframe parameters card: beat, easing, editable X/Y/Z (or color/scalar) values per channel, runs, curves & spline. */
  private renderKeys(root: HTMLElement) {
    const editor = this.editor;
    const picked = editor.sceneAnims().flatMap((anim) => ALL_PARTS.flatMap((part) => (anim.keys[part] ?? []).filter((key) => editor.animSelection.has(key.id)).map((key) => ({ key, part, anim }))));
    const one = picked[0];
    if (one === undefined) return;
    const box = document.createElement('div');
    box.className = 'env-motion';

    const ownerKeys = [...new Set(picked.map((p) => editor.animKeyOf(p.anim)).filter((k): k is string => k !== null))];
    const ownerLabel = ownerKeys.length === 1 ? editor.thingName(ownerKeys[0]!) : ownerKeys.length > 1 ? tr('{0} objects', ownerKeys.length) : '';
    const head = document.createElement('div');
    head.className = 'env-headline';
    head.append(
      Object.assign(document.createElement('h3'), {
        textContent: `${picked.length === 1 ? tr('◆ Key') : tr('◆ Keys: {0}', picked.length)}${ownerLabel ? ` · ${ownerLabel}` : ''}`,
      }),
    );
    const copyBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '⧉', title: tr('Copy selected keys (Ctrl+C)') });
    copyBtn.addEventListener('click', () => editor.copyAnimKeys());
    const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '🗑', title: tr('Delete the selected keys (Delete)') });
    remove.addEventListener('click', () => editor.removeAnimKeys(new Set(picked.map((item) => item.key.id))));
    head.append(copyBtn, remove);
    box.append(head);

    // Beat row (when all selected keys share the same beat)
    const sameBeat = picked.every((item) => Math.abs(item.key.beat - one.key.beat) < 1e-3);
    if (sameBeat) {
      const beatRow = document.createElement('div');
      beatRow.className = 'env-line env-line-wide';
      beatRow.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr('Beat') }));
      const beatPair = document.createElement('div');
      beatPair.className = 'env-pair';
      const keyStep = beatDrumStep(editor.snap);
      const ids = new Set(picked.map((item) => item.key.id));
      beatPair.append(
        numberDrum(`env:keybeat:${one.key.id}:${String(picked.length)}:${String(keyStep)}`, one.key.beat, (next) => editor.changeAnimKeys(ids, (key) => (key.beat = Math.max(0, next)), 'anim:beat'), { step: keyStep, min: 0, max: 100000, beats: true }),
      );
      beatRow.append(beatPair);
      box.append(beatRow);
    }

    // Easing row (full width so easing names never truncate)
    const metaRow = document.createElement('div');
    metaRow.className = 'env-line env-line-wide';
    metaRow.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr('Easing') }));
    const metaPair = document.createElement('div');
    metaPair.className = 'env-pair';
    const easing = document.createElement('select');
    for (const [id, title] of EASINGS) easing.append(Object.assign(document.createElement('option'), { value: id, textContent: tr(title) }));
    easing.value = one.key.easing ?? 'easeLinear';
    easing.title = tr('How the object arrives at this key from the previous one');
    easing.disabled = picked.some((item) => item.anim.target === 'player') && !editor.playerRisky();
    easing.addEventListener('change', () => editor.changeAnimKeys(new Set(picked.map((item) => item.key.id)), (key) => (easing.value === 'easeLinear' ? delete key.easing : (key.easing = easing.value))));
    metaPair.append(easing);
    metaRow.append(metaPair);
    box.append(metaRow);

    // Editable value rows per selected channel (Position, Turn, Scale, Color, Fog)
    const PART_LABELS: Record<AnimPart, string> = {
      position: 'Position',
      rotation: 'Turn',
      scale: 'Scale',
      color: 'Color',
      attenuation: 'Density',
      offset: 'Offset',
      startY: 'Floor',
      height: 'Height',
      alpha: 'Brightness',
      bloom: 'Glow',
    };
    const byPart = new Map<AnimPart, typeof picked>();
    for (const item of picked) {
      let list = byPart.get(item.part);
      if (list === undefined) byPart.set(item.part, (list = []));
      list.push(item);
    }
    for (const [part, items] of byPart) {
      const firstKey = items[0]!.key;
      const partIds = new Set(items.map((i) => i.key.id));
      if (part === 'position' || part === 'rotation' || part === 'scale') {
        const step = part === 'rotation' ? 1 : part === 'scale' ? 0.05 : 0.1;
        const min = part === 'rotation' ? -1080 : part === 'scale' ? 0 : -500;
        const max = part === 'rotation' ? 1080 : part === 'scale' ? 200 : 500;
        const line = document.createElement('div');
        line.className = 'env-line';
        const label = Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr(PART_LABELS[part]) });
        if (items.length > 1) label.title = tr('Changes all {0} selected keys by the same offset', items.length);
        line.append(label);
        const drums = document.createElement('div');
        drums.className = 'env-drums';
        for (let axis = 0; axis < 3; axis++) {
          const val = firstKey.value[axis] ?? (part === 'scale' ? 1 : 0);
          const cell = document.createElement('label');
          cell.append(
            Object.assign(document.createElement('span'), { className: ['axis-x', 'axis-y', 'axis-z'][axis]!, textContent: ['X', 'Y', 'Z'][axis]! }),
            numberDrum(
              `env:keyval:${firstKey.id}:${part}:${String(axis)}:${String(items.length)}`,
              val,
              (next) => {
                const rounded = Math.round(next * 1000) / 1000;
                if (items.length === 1) {
                  editor.changeAnimKeys(partIds, (key) => (key.value[axis] = rounded), `anim:val:${part}:${String(axis)}`);
                } else {
                  const curFirst = editor.sceneAnims().flatMap((a) => a.keys[part] ?? []).find((k) => k.id === firstKey.id)?.value[axis] ?? val;
                  const delta = rounded - curFirst;
                  editor.changeAnimKeys(partIds, (key) => (key.value[axis] = Math.round(((key.value[axis] ?? 0) + delta) * 1000) / 1000), `anim:val:${part}:${String(axis)}`);
                }
              },
              { step, min, max, digits: 3 },
            ),
          );
          drums.append(cell);
        }
        line.append(drums);
        box.append(line);
      } else if (part === 'color') {
        const line = document.createElement('div');
        line.className = 'env-line env-line-wide';
        line.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr('Color') }));
        const pair = document.createElement('div');
        pair.className = 'env-pair';
        const hex = (c: number) => Math.max(0, Math.min(255, Math.round(c * 255))).toString(16).padStart(2, '0');
        const colInput = Object.assign(document.createElement('input'), {
          type: 'color',
          value: `#${hex(firstKey.value[0] ?? 1)}${hex(firstKey.value[1] ?? 1)}${hex(firstKey.value[2] ?? 1)}`,
        });
        colInput.addEventListener('input', () => {
          const v = colInput.value;
          const r = parseInt(v.slice(1, 3), 16) / 255;
          const g = parseInt(v.slice(3, 5), 16) / 255;
          const b = parseInt(v.slice(5, 7), 16) / 255;
          editor.changeAnimKeys(partIds, (key) => {
            key.value[0] = Math.round(r * 1000) / 1000;
            key.value[1] = Math.round(g * 1000) / 1000;
            key.value[2] = Math.round(b * 1000) / 1000;
          }, 'anim:val:color');
        });
        const alphaDrum = numberDrum(
          `env:keyval:${firstKey.id}:alpha`,
          firstKey.value[3] ?? 1,
          (next) => editor.changeAnimKeys(partIds, (key) => (key.value[3] = Math.max(0, Math.round(next * 1000) / 1000)), 'anim:val:alpha'),
          { step: 0.05, min: 0, max: 10, digits: 2 },
        );
        pair.append(colInput, alphaDrum);
        line.append(pair);
        box.append(line);
      } else {
        const line = document.createElement('div');
        line.className = 'env-line env-line-wide';
        line.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr(PART_LABELS[part]) }));
        const pair = document.createElement('div');
        pair.className = 'env-pair';
        pair.append(
          numberDrum(
            `env:keyval:${firstKey.id}:${part}`,
            firstKey.value[0] ?? 0,
            (next) => editor.changeAnimKeys(partIds, (key) => (key.value[0] = Math.round(next * 10000) / 10000), `anim:val:${part}`),
            { step: part === 'attenuation' ? 0.0005 : 0.25, min: -1000, max: 1000, digits: 4 },
          ),
        );
        line.append(pair);
        box.append(line);
      }
    }

    // Runs / Curves / Spline controls
    const toolsRow = document.createElement('div');
    toolsRow.className = 'env-line env-line-wide';
    toolsRow.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: tr('Curves') }));
    const controls = document.createElement('div');
    controls.className = 'env-pair';
    const runs = document.createElement('label');
    runs.className = 'env-mini';
    runs.title = tr('How many times in a row this property\'s keys play (1 — once)');
    runs.append(Object.assign(document.createElement('span'), { textContent: '↻' }), numberDrum(`env:runs:${one.anim.target}:${one.part}`, animRuns(one.anim, one.part), (next) => editor.setAnimRuns(one.anim.target, one.part, next), { step: 1, min: 1, max: 64, digits: 0 }));
    controls.append(runs);
    const thing = editor.animKeyOf(one.anim);
    const curve = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '〰', title: tr('This property\'s curves — in its line on the timeline') });
    curve.disabled = thing === null;
    curve.classList.toggle('active', thing !== null && editor.curveRows.has(`${thing}|${one.part}`));
    curve.addEventListener('click', () => thing !== null && editor.toggleCurve(thing, one.part));
    controls.append(curve);
    if (one.part !== 'rotation') {
      const smooth = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '∿', title: tr('Smooth curve through the keys') });
      smooth.classList.toggle('active', one.anim.spline?.[one.part] === true);
      smooth.addEventListener('click', () => editor.setAnimSpline(one.anim.target, one.part, one.anim.spline?.[one.part] !== true));
      controls.append(smooth);
    }
    toolsRow.append(controls);
    box.append(toolsRow);

    root.append(box);
  }


  /** Many of the picked: none, or a row, a round, a grid, a line, a scatter — and its numbers. */
  private renderArray(root: HTMLElement, keys: readonly string[], object: SceneObject | undefined) {
    const editor = this.editor;
    const array = object?.array;
    const box = document.createElement('div');
    box.className = 'env-row';
    const kind = document.createElement('select');
    kind.append(Object.assign(document.createElement('option'), { value: '', textContent: 'None — a single object' }));
    for (const item of ARRAY_KINDS) kind.append(Object.assign(document.createElement('option'), { value: item, textContent: ARRAY_NAMES[item] }));
    kind.value = array?.kind ?? '';
    kind.title = 'Many objects like this: in a row, around a circle, as a grid, along a line or scattered. The number and step can be changed later';
    kind.addEventListener('change', () => editor.setArray(keys, kind.value === '' ? null : (base) => defaultArray(kind.value as ArrayKind, base)));
    box.append(kind);
    root.append(box);
    if (object === undefined || array === undefined) return;
    const uid = object.uid;
    const set = (patch: (next: SceneArray) => void, merge: string) =>
      editor.changeObjects([uid], (item) => {
        if (item.array !== undefined) patch(item.array);
      }, `env:array:${merge}`);
    const field = (label: string, hint: string, ...controls: HTMLElement[]) => {
      const line = document.createElement('label');
      line.className = 'env-field';
      line.title = hint;
      const pair = document.createElement('span');
      pair.className = 'env-pair';
      pair.append(...controls);
      line.append(Object.assign(document.createElement('span'), { textContent: label }), pair);
      root.append(line);
    };
    const one = (name: string, value: number, put: (next: SceneArray, value: number) => void, options: { step: number; min: number; max: number; digits: number }) => numberDrum(`env:array:${uid}:${name}`, value, (next) => set((item) => put(item, next), name), options);
    const three = (name: string, values: readonly number[], put: (next: SceneArray, axis: number, value: number) => void, options: { step: number; min: number; max: number; digits: number }) =>
      values.map((value, axis) => {
        const cell = document.createElement('span');
        cell.className = 'env-axis-cell';
        cell.append(
          Object.assign(document.createElement('span'), { className: ['axis-x', 'axis-y', 'axis-z'][axis]!, textContent: ['X', 'Y', 'Z'][axis]! }),
          one(`${name}:${String(axis)}`, value, (item, next) => put(item, axis, next), options),
        );
        return cell;
      });
    const count = { step: 1, min: 1, max: 500, digits: 0 };
    const metres = { step: 0.5, min: -500, max: 500, digits: 2 };
    const degrees = { step: 5, min: -360, max: 360, digits: 1 };
    if (array.kind === 'row') {
      field('How many in all', 'How many objects in the row, the first included', one('count', array.count, (item, next) => item.kind === 'row' && (item.count = Math.round(next)), count));
      const absStep = array.step.map((v) => Math.abs(v));
      const activeAxis: 0 | 1 | 2 = absStep[1]! > absStep[0]! && absStep[1]! >= absStep[2]! ? 1 : absStep[2]! > absStep[0]! && absStep[2]! > absStep[1]! ? 2 : 0;
      const axisRow = document.createElement('div');
      axisRow.className = 'env-axis-group';
      (['X', 'Y', 'Z'] as const).forEach((name, at) => {
        const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: name, className: `${['axis-x', 'axis-y', 'axis-z'][at]!}${activeAxis === at ? ' active' : ''}` });
        btn.addEventListener('click', () =>
          set((item) => {
            if (item.kind !== 'row') return;
            const currentVal = item.step[activeAxis]!;
            const mag = Math.abs(currentVal) > 1e-4 ? currentVal : 2;
            item.step = [0, 0, 0];
            item.step[at] = mag;
          }, 'axis'),
        );
        axisRow.append(btn);
      });
      field('Along axis', 'Quickly align the row along X, Y or Z', axisRow);
      field('Step, m', 'Distance between neighbours along the selected axis', one(`stepAxis:${String(activeAxis)}`, array.step[activeAxis]!, (item, next) => {
        if (item.kind !== 'row') return;
        item.step = [0, 0, 0];
        item.step[activeAxis] = next;
      }, metres));
      field('Step, m (X Y Z)', 'Fine 3-axis step for diagonal rows', ...three('step', array.step, (item, axis, next) => item.kind === 'row' && (item.step[axis] = next), metres));
      field('Extra turn, ° (X Y Z)', 'How much each next one is turned relative to the previous', ...three('turn', array.turn, (item, axis, next) => item.kind === 'row' && (item.turn[axis] = next), degrees));
      field('Size growth', 'How many times each next one is bigger than the previous (1 — all the same)', one('grow', array.grow, (item, next) => item.kind === 'row' && (item.grow = next), { step: 0.05, min: 0.1, max: 3, digits: 2 }));
    } else if (array.kind === 'circle') {
      field('How many in all', 'How many objects around the circle, the first included', one('count', array.count, (item, next) => item.kind === 'circle' && (item.count = Math.round(next)), count));
      const axis = document.createElement('div');
      axis.className = 'env-axis-group';
      (['X', 'Y', 'Z'] as const).forEach((name, at) => {
        const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: name, className: `${['axis-x', 'axis-y', 'axis-z'][at]!}${array.axis === at ? ' active' : ''}` });
        btn.addEventListener('click', () => set((item) => item.kind === 'circle' && (item.axis = at as 0 | 1 | 2), 'axis'));
        axis.append(btn);
      });
      field('Around axis', 'The axis the circle goes around: Y — horizontally around a pole, Z — as a wheel facing the player', axis);
      field('Centre, m (X Y Z)', 'The point the objects stand around; the radius is the distance from the first object to it', ...three('centre', array.centre, (item, at, next) => item.kind === 'circle' && (item.centre[at] = next), metres));
      field('Arc, °', '360 — a full circle; less — a part of it from the first object', one('angle', array.angle, (item, next) => item.kind === 'circle' && (item.angle = next), { step: 15, min: -360, max: 360, digits: 1 }));
      const face = Object.assign(document.createElement('input'), { type: 'checkbox', checked: array.face });
      face.addEventListener('change', () => set((item) => item.kind === 'circle' && (item.face = face.checked), 'face'));
      field('Turn with the circle', 'Each object is turned as far as it is moved around the circle (all face the centre alike)', face);
    } else if (array.kind === 'grid') {
      field('How many (X Y Z)', 'How many objects to the right, up and forward', ...three('counts', array.counts, (item, at, next) => item.kind === 'grid' && (item.counts[at] = Math.round(next)), { step: 1, min: 1, max: 100, digits: 0 }));
      field('Step, m (X Y Z)', 'Distance between neighbours along each axis', ...three('steps', array.steps, (item, at, next) => item.kind === 'grid' && (item.steps[at] = next), metres));
    } else if (array.kind === 'line') {
      field('How many in all', 'How many objects along the line, the first included', one('count', array.count, (item, next) => item.kind === 'line' && (item.count = Math.max(2, Math.round(next))), { ...count, min: 2 }));
      field('End, m (X Y Z)', 'Where the last object stands — counted from the first', ...three('end', array.end, (item, at, next) => item.kind === 'line' && (item.end[at] = next), metres));
      field('Bend, m (X Y Z)', 'Where and how far the middle of the line is bent (0 0 0 — straight)', ...three('bend', array.bend, (item, at, next) => item.kind === 'line' && (item.bend[at] = next), metres));
    } else {
      field('How many in all', 'How many objects in the scatter, the first included', one('count', array.count, (item, next) => item.kind === 'scatter' && (item.count = Math.round(next)), count));
      field('Volume, m (X Y Z)', 'Size of the area around the first object in which the rest are scattered', ...three('size', array.size, (item, at, next) => item.kind === 'scatter' && (item.size[at] = Math.max(0, next)), { ...metres, min: 0 }));
      field('Rotation spread, °', 'How strongly each is randomly turned (0 — all like the first)', one('turn', array.turn, (item, next) => item.kind === 'scatter' && (item.turn = next), { step: 15, min: 0, max: 180, digits: 0 }));
      field('Size from / to', 'Random size of each — as a multiple of the first', one('sizeFrom', array.sizeFrom, (item, next) => item.kind === 'scatter' && (item.sizeFrom = next), { step: 0.1, min: 0.05, max: 10, digits: 2 }), one('sizeTo', array.sizeTo, (item, next) => item.kind === 'scatter' && (item.sizeTo = next), { step: 0.1, min: 0.05, max: 10, digits: 2 }));
      field('Scatter no.', 'The number of the random scatter: the same number always gives the same result', seedControl(array.seed, (next) => set((item) => item.kind === 'scatter' && (item.seed = next), 'seed'), { min: 1, rerollTitle: 'Scatter differently (the same number — the same scatter)' }));
    }
    const nTotal = arrayCount(array);
    const arrayActions = document.createElement('div');
    arrayActions.className = 'env-anim-actions';
    const selAll = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Select all (×{0})', nTotal), title: tr('Select the original and all copies of this array') });
    selAll.addEventListener('click', () => editor.selectArrayAll(uid));
    const toGroup = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('＋ Group (×{0})', nTotal), title: tr('Create a timeline group linked to this array — changing the count automatically updates the group') });
    toGroup.addEventListener('click', () => editor.addSceneGroup(object.name, [`o:${uid}`]));
    const apart = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Make separate'), title: tr('Each copy becomes an ordinary object: they can be moved one by one, but the number and step can no longer be changed') });
    apart.addEventListener('click', () => editor.detachArrays([uid]));
    arrayActions.append(selAll, toGroup, apart);
    root.append(arrayActions);
  }

  /** A shape's own settings: what it is, what it's made of, its lamp. */
  private renderShape(root: HTMLElement, object: SceneObject, keys: readonly string[]) {
    const editor = this.editor;
    const uids = keys.filter((key) => key.startsWith('o:')).map((key) => key.slice(2));
    const shapes = editor.sceneObjects().filter((item) => uids.includes(item.uid) && item.kind === 'shape');
    const shapeUids = shapes.map((item) => item.uid);
    const materials = editor.sceneMaterials();
    const row = (label: string, ...controls: HTMLElement[]) => {
      const line = document.createElement('div');
      line.className = 'env-line env-line-wide';
      const pair = document.createElement('div');
      pair.className = 'env-pair';
      pair.append(...controls);
      line.append(Object.assign(document.createElement('span'), { className: 'env-line-name', textContent: label }), pair);
      root.append(line);
    };
    const shape = document.createElement('select');
    for (const item of SHAPES) shape.append(Object.assign(document.createElement('option'), { value: item, textContent: SHAPE_NAMES[item] }));
    shape.value = object.shape ?? 'Cube';
    shape.addEventListener('change', () => editor.changeObjects(shapeUids, (item) => (item.shape = shape.value as Shape)));
    shape.title = 'Shape';

    const material = document.createElement('select');
    for (const name of Object.keys(materials)) material.append(Object.assign(document.createElement('option'), { value: name, textContent: name }));
    material.append(Object.assign(document.createElement('option'), { value: '+', textContent: '＋ New material…' }));
    material.value = object.material ?? '';
    material.addEventListener('change', () => {
      if (material.value !== '+') {
        const next = materials[material.value];
        editor.changeObjects(shapeUids, (item) => {
          item.material = material.value;
          // (a lamp's material: a light ID of its own; another: none)
          if (next !== undefined && isLightShader(next.shader)) item.light ??= { type: 0, id: editor.freeLightId(0, shapes.flatMap((other) => (other.light?.type === 0 ? [other.light.id] : []))) };
          else delete item.light;
        });
        return;
      }
      let name = tr('Material');
      for (let n = 2; materials[name] !== undefined; n++) name = `${tr('Material')} ${String(n)}`;
      const base = object.material === undefined ? undefined : materials[object.material];
      editor.setSceneMaterial(name, base === undefined ? { shader: 'Standard', color: [0.6, 0.6, 0.65, 1] } : structuredClone(base));
      editor.changeObjects(shapeUids, (item) => (item.material = name), 'env:new-material');
      this.material = name;
      this.render();
    });
    material.title = 'Material';
    const edit = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '✎', title: 'The material\'s look and colour (changes for all objects made of it)' });
    edit.addEventListener('click', () => {
      this.material = object.material ?? null;
      this.render();
    });
    const own = Object.assign(document.createElement('button'), { type: 'button', className: 'env-icon', textContent: '⧉', title: 'Make the material local: create a copy only for the selected objects, leaving the others unchanged' });
    own.disabled = object.material === undefined;
    own.addEventListener('click', () => {
      const name = editor.makeMaterialOwn(shapeUids);
      if (name !== null) this.material = name;
      this.render();
    });
    row('Shape', shape, material, edit, own);

    const collision = document.createElement('label');
    collision.className = 'adjust-check';
    const collisionBox = Object.assign(document.createElement('input'), { type: 'checkbox', checked: object.collision === true });
    collisionBox.addEventListener('change', () => editor.changeObjects(shapeUids, (item) => {
      if (collisionBox.checked) item.collision = true;
      else delete item.collision;
    }));
    collision.append(collisionBox, ' Debris bounces (collision)');
    root.append(collision);

    const made = object.material === undefined ? undefined : materials[object.material];
    if (made === undefined || !isLightShader(made.shader)) return;
    // a lamp: which lights' events drive it, and its light ID
    const light = object.light ?? { type: 0, id: 0 };
    const types = [...new Set([0, 1, 2, 3, 4, ...editor.lightsByType.keys()])].sort((a, b) => a - b);
    const type = document.createElement('select');
    for (const item of types) type.append(Object.assign(document.createElement('option'), { value: String(item), textContent: `${tr(classicGroupName(item))} (${String(item)})` }));
    type.value = String(light.type);
    type.title = 'Which light event group controls the light (event type)';
    type.addEventListener('change', () => {
      const next = Number(type.value);
      const taken: number[] = [];
      editor.changeObjects(shapeUids, (item) => {
        const id = editor.freeLightId(next, taken);
        taken.push(id);
        item.light = { type: next, id };
      });
    });
    const id = document.createElement('label');
    id.className = 'env-mini';
    id.title = 'Light number (light ID)';
    if (shapes.length === 1) id.append(Object.assign(document.createElement('span'), { textContent: 'ID' }), numberDrum(`env:${object.uid}:light`, light.id, (next) => editor.changeObjects([object.uid], (item) => (item.light = { type: light.type, id: Math.max(0, Math.round(next)) }), 'env:light-id'), { step: 1, min: 0, max: 5000, digits: 0 }));
    const group = Object.assign(document.createElement('button'), { type: 'button', textContent: '💡 To a group', title: 'The selected lights as a separate row on the “Lights” tab: events and effects are placed on it' });
    group.addEventListener('click', () => {
      const lamps = shapes.filter((item) => item.light !== undefined);
      if (lamps.length === 0) return;
      const all = expandObjects(lamps);
      editor.addGroup(lamps.length === 1 ? lamps[0]!.name : tr('Scene lights ({0})', all.length), all.map((item) => ({ kind: 'light' as const, type: item.light!.type, id: item.light!.id })));
      editor.setStatus(tr('Light group created: it appeared as a row on the “Lights” tab'));
    });
    root.append(Object.assign(document.createElement('div'), { className: 'env-subhead', textContent: tr('Light events') }));
    row(tr('Group'), type);
    const lightRow = document.createElement('div');
    lightRow.className = 'env-light-row';
    if (shapes.length === 1) lightRow.append(id);
    lightRow.append(group);
    row(tr('Light ID'), lightRow);
  }

  /** A material: its name, look and colour (all the shapes made of it change with it). */
  private renderMaterial(root: HTMLElement, name: string) {
    const editor = this.editor;
    const material = editor.sceneMaterials()[name];
    if (material === undefined) return;
    const users = editor.sceneObjects().filter((object) => object.material === name);
    root.append(Object.assign(document.createElement('h3'), { textContent: tr('Material') }));
    const row = (label: string, control: HTMLElement) => {
      const line = document.createElement('label');
      line.className = 'env-field';
      line.append(Object.assign(document.createElement('span'), { textContent: label }), control);
      root.append(line);
    };
    const title = Object.assign(document.createElement('input'), { type: 'text', value: name });
    title.addEventListener('change', () => {
      const next = title.value.trim();
      if (next === '' || next === name || editor.sceneMaterials()[next] !== undefined) {
        title.value = name;
        return;
      }
      this.material = next;
      editor.setSceneMaterial(name, material, next);
    });
    row('Title', title);
    const pickShader = (next: Shader) => {
      editor.setSceneMaterial(name, { ...material, shader: next });
      // (a lamp now, or not any more: the shapes made of it get their light IDs, or lose them)
      const taken: number[] = [];
      editor.changeObjects(users.map((object) => object.uid), (item) => {
        if (!isLightShader(next)) delete item.light;
        else if (item.light === undefined) {
          const id = editor.freeLightId(0, taken);
          taken.push(id);
          item.light = { type: 0, id };
        }
      }, 'env:shader');
    };
    root.append(this.section(tr('View')));
    const tiles = document.createElement('div');
    tiles.className = 'env-tiles';
    for (const item of SHADERS) {
      const tile = Object.assign(document.createElement('button'), { type: 'button', className: 'env-tile', title: SHADER_NAMES[item] });
      tile.classList.toggle('active', item === material.shader);
      const look = document.createElement('span');
      look.style.background = SHADER_LOOK[item];
      tile.append(look, Object.assign(document.createElement('em'), { textContent: SHADER_NAMES[item] }));
      tile.addEventListener('click', () => pickShader(item));
      tiles.append(tile);
    }
    root.append(tiles);
    // (its colour as it is at the playhead — animated: a change is a key there)
    const thing = `m:${name}`;
    const shownColor = editor.shownValue(thing, 'color') ?? [...material.color];
    const color = Object.assign(document.createElement('input'), { type: 'color', value: hex(shownColor) });
    color.addEventListener('input', () => editor.setPart([thing], 'color', (_key, now) => [...fromHex(color.value), now[3] ?? 1], `env:color:${name}`));
    const colorPair = document.createElement('span');
    colorPair.className = 'env-pair';
    colorPair.append(color, this.keyButton([thing], 'color'));
    row('Color', colorPair);
    const player = document.createElement('select');
    for (const [id, text] of PLAYER_COLORS) player.append(Object.assign(document.createElement('option'), { value: id, textContent: tr(text) }));
    player.value = material.playerColor ?? '';
    player.title = tr('Colour as the player\'s things: the colour comes from their colour scheme (the own colour above — before the song starts and in editors without a scheme)');
    player.addEventListener('change', () => {
      const { playerColor: _old, ...rest } = material;
      editor.setSceneMaterial(name, player.value === '' ? rest : { ...rest, playerColor: player.value });
    });
    row('As the player\'s', player);
    row(isLightShader(material.shader) ? 'Brightness (alpha)' : 'Alpha', numberDrum(`env:alpha:${name}`, shownColor[3] ?? 1, (next) => editor.setPart([thing], 'color', (_key, now) => [now[0]!, now[1]!, now[2]!, next], `env:alpha:${name}`), { step: 0.05, min: 0, max: 5, digits: 2 }));
    this.renderKeys(root);
    if (isLightShader(material.shader)) root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('Light: an object of this material is controlled by light events. A “transparent” one is invisible until lit. In the game the colour comes from events; here it is only the look in the editor before the first event.') }));
    else if (material.shader !== 'Standard' && material.shader !== 'Glowing') root.append(Object.assign(document.createElement('div'), { className: 'ins-note', textContent: tr('The preview shows this look approximately — check it in the game.') }));
    // more: a track for its colour, the shader's keywords
    const more = document.createElement('details');
    more.className = 'env-written';
    more.open = material.track !== undefined || material.keywords !== undefined;
    more.append(Object.assign(document.createElement('summary'), { textContent: tr('Advanced') }));
    const tracked = document.createElement('label');
    tracked.className = 'adjust-check';
    tracked.title = 'The material gets a track: its colour can be changed through it by animation events';
    const trackBox = Object.assign(document.createElement('input'), { type: 'checkbox', checked: material.track !== undefined });
    trackBox.addEventListener('change', () => {
      const { track: _track, ...rest } = material;
      editor.setSceneMaterial(name, trackBox.checked ? { ...rest, track: `lumatic_material_${name.replace(/[^\p{L}\p{N}]+/gu, '_')}` } : rest);
    });
    tracked.append(trackBox, ' The colour can be animated');
    more.append(tracked);
    if (material.track !== undefined) more.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Track: {0}', material.track) }));
    const words = Object.assign(document.createElement('input'), { type: 'text', value: (material.keywords ?? []).join(', '), placeholder: 'the shader\'s defaults' });
    words.title = 'Shader keywords, comma-separated — instead of its own. For those who know the game\'s shaders; empty — the defaults';
    words.addEventListener('change', () => {
      const list = words.value.split(',').map((item) => item.trim()).filter((item) => item !== '');
      const { keywords: _keywords, ...rest } = material;
      editor.setSceneMaterial(name, list.length === 0 ? rest : { ...rest, keywords: list });
    });
    const wordsLine = document.createElement('label');
    wordsLine.className = 'env-field';
    wordsLine.append(Object.assign(document.createElement('span'), { textContent: 'Keywords' }), words);
    more.append(wordsLine);
    root.append(more);
    root.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: tr('Objects of this material: {0}', users.length) }));
    const buttons = document.createElement('div');
    buttons.className = 'ins-buttons';
    const pick = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Select the objects' });
    pick.disabled = users.length === 0;
    pick.addEventListener('click', () => {
      this.material = null;
      editor.selectEnv(users.map((object) => `o:${object.uid}`));
    });
    const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: '🗑 Delete', title: 'Delete the material (possible while no objects use it)' });
    remove.disabled = users.length > 0;
    remove.addEventListener('click', () => {
      this.material = null;
      editor.setSceneMaterial(name, null);
    });
    buttons.append(pick, remove);
    root.append(buttons);
    const written = document.createElement('details');
    written.className = 'env-written';
    written.append(Object.assign(document.createElement('summary'), { textContent: tr('How it\'s written into the map') }));
    const matJson = JSON.stringify({ [name]: materialCommand(material) }, null, 2);
    const matBar = document.createElement('div');
    matBar.className = 'env-code-bar';
    matBar.style.marginTop = '6px';
    matBar.append(Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: tr('Chroma JSON') }));
    const matCopy = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('📋 Copy') });
    matCopy.addEventListener('click', () => this.copyJson(matJson, matCopy));
    matBar.append(matCopy);
    written.append(matBar, Object.assign(document.createElement('pre'), { textContent: matJson }));
    root.append(written);
  }
}
