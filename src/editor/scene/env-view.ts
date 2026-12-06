// SPDX-License-Identifier: GPL-2.0-only
import { BoxGeometry, BufferGeometry, DoubleSide, EdgesGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, Object3D, Quaternion, Raycaster, Vector2, Vector3 } from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { EnvironmentData } from '../../engine/renderer/environment/types';
import type { Editor } from '../editor';
import { animRuns, animValue, placingMatrix, sortedKeys } from './env-anim';
import { NOTE_ZONE } from './env-checks';
import { childrenOf, dataRotation, generatedRootOf, generatedRoots, localFromWorld, objectBox, rayBox, shown, shownBoxes, worldMatrix } from './env-scene';
import { tr } from '../i18n';

export type GizmoMode = 'translate' | 'rotate' | 'scale';
export type GizmoSpace = 'local' | 'world';

/**
 * The Environment side in the 3D view: a click picks the thing under the mouse (again on the same
 * spot: the one behind it; Ctrl / Shift adds), the picked ones are framed, and the first of them has
 * handles — arrows to move it (W), rings to turn it (E), cubes to size it (R). Let go, the change is written — the other picked ones changed by as much — and the
 * environment built anew with it.
 */
export class EnvView {
  private readonly root = new Group();
  private readonly frames = new Group();
  private readonly corridor = new Group();
  private readonly corridorFill: Mesh;
  private readonly corridorEdges: LineSegments;
  private readonly proxy = new Object3D();
  private readonly controls: TransformControls;
  private readonly raycaster = new Raycaster();
  private children: { data: EnvironmentData; map: Map<number, number[]> } | null = null;
  private indexCache: {
    data: EnvironmentData;
    sourceCount: number;
    objects: readonly unknown[];
    roots: number[];
    rootToOrder: Map<number, number>;
    uidToIndex: Map<string, number>;
    othersByUid: Map<string, { index: number; key: string }[]>;
  } | null = null;
  private framedKey = '';
  private down: { x: number; y: number; box: boolean } | null = null;
  private readonly marquee = document.createElement('div');
  private lastPick: { x: number; y: number; order: string[]; at: number } | null = null;
  private dragging: 'translate' | 'rotate' | 'scale' | null = null;
  mode: GizmoMode = 'translate';
  space: GizmoSpace = 'local';
  snap = false;
  showCorridor = false;
  showLinks = true;
  /** Called when something is picked in the view (the tree shows it). */
  onPick: ((key: string) => void) | null = null;
  onMode: (() => void) | null = null;

  constructor(
    private readonly editor: Editor,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const view = editor.preview.view;
    this.root.visible = false;
    this.controls = new TransformControls(view.viewCamera, canvas);
    this.controls.attach(this.proxy);
    this.controls.setSpace('local');
    this.controls.addEventListener('objectChange', () => this.followProxy());
    this.controls.setSize(0.9);
    const { fill, edges } = createCorridorOverlay();
    this.corridorFill = fill;
    this.corridorEdges = edges;
    this.corridor.add(fill, edges);
    this.corridor.visible = false;
    this.root.add(this.corridor, this.frames, this.proxy, this.controls.getHelper());
    view.overlayScene.add(this.root);
    // (the note track draws in the same overlay: both kept up before each frame)
    const before = view.overlayUpdate;
    view.overlayUpdate = () => {
      before?.();
      this.update();
    };
    // (the overlay is drawn — and kept up — only while something in it shows: switched with the side)
    editor.onChange(() => {
      this.root.visible = this.active();
    });
    this.controls.addEventListener('dragging-changed', (event: unknown) => {
      const on = (event as { value: boolean }).value;
      if (on) this.dragging = this.controls.getMode();
      else {
        const mode = this.dragging;
        this.dragging = null;
        if (mode !== null) this.commit(mode);
      }
    });
    this.marquee.className = 'track-box';
    this.marquee.hidden = true;
    canvas.parentElement?.append(this.marquee);
    canvas.addEventListener('mousedown', (event) => {
      if (this.active() && event.button === 0 && this.dragging === null && this.controls.axis === null) {
        this.down = { x: event.clientX, y: event.clientY, box: false };
      }
    });
    window.addEventListener('mousemove', (event) => {
      const down = this.down;
      if (down === null) return;
      if (!this.active() || this.dragging !== null || this.controls.axis !== null) {
        this.down = null;
        this.marquee.hidden = true;
        return;
      }
      if (!down.box && Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 4) return;
      down.box = true;
      const rect = canvas.getBoundingClientRect();
      const x0 = Math.max(0, Math.min(rect.width, Math.min(down.x, event.clientX) - rect.left));
      const y0 = Math.max(0, Math.min(rect.height, Math.min(down.y, event.clientY) - rect.top));
      const x1 = Math.max(0, Math.min(rect.width, Math.max(down.x, event.clientX) - rect.left));
      const y1 = Math.max(0, Math.min(rect.height, Math.max(down.y, event.clientY) - rect.top));
      this.marquee.hidden = false;
      this.marquee.style.left = `${String(x0)}px`;
      this.marquee.style.top = `${String(y0)}px`;
      this.marquee.style.width = `${String(Math.max(1, x1 - x0))}px`;
      this.marquee.style.height = `${String(Math.max(1, y1 - y0))}px`;
    });
    window.addEventListener('mouseup', (event) => {
      const down = this.down;
      this.down = null;
      this.marquee.hidden = true;
      if (!this.active() || event.button !== 0 || down === null) return;
      if (this.dragging !== null || this.controls.axis !== null) return;
      const adding = event.ctrlKey || event.metaKey || event.shiftKey;
      if (down.box) {
        this.pickMarquee(down.x, down.y, event.clientX, event.clientY, adding, event.altKey);
        return;
      }
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
      this.pick(event.clientX, event.clientY, adding, event.altKey);
    });
    // W / E / R: move, turn, size (only on this side; the lights' brush keys stay theirs elsewhere)
    window.addEventListener(
      'keydown',
      (event) => {
        if (!this.active() || event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || document.querySelector('.ce-shade') !== null) return;
        if (event.code === 'KeyX') {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.setSpace(this.space === 'local' ? 'world' : 'local');
          return;
        }
        const mode: GizmoMode | null = event.code === 'KeyW' ? 'translate' : event.code === 'KeyE' ? 'rotate' : event.code === 'KeyR' ? 'scale' : null;
        if (mode === null) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.setMode(mode);
      },
      true,
    );
    this.setMode('translate', false);
  }

  private active() {
    return this.editor.envMode && this.editor.project !== null;
  }

  setMode(mode: GizmoMode, say = true) {
    this.mode = mode;
    this.controls.setMode(mode);
    this.onMode?.();
    if (say) this.editor.setStatus(tr(mode === 'translate' ? 'Move (W): drag an arrow along its axis, a square across its plane' : mode === 'rotate' ? 'Rotate (E): drag a ring' : 'Scale (R): drag an axis\'s cube, the centre for the whole object'));
  }

  setSpace(space: GizmoSpace, say = true) {
    this.space = space;
    this.controls.setSpace(space);
    this.onMode?.();
    if (say) this.editor.setStatus(tr(space === 'world' ? 'Gizmo axes: World (X)' : 'Gizmo axes: Local (X)'));
  }

  /** The handles step: a tenth of a metre, 15°, a tenth of the size. */
  setSnap(on: boolean) {
    this.snap = on;
    this.controls.setTranslationSnap(on ? 0.1 : null);
    this.controls.setRotationSnap(on ? (15 * Math.PI) / 180 : null);
    this.controls.setScaleSnap(on ? 0.1 : null);
    this.onMode?.();
  }

  setShowCorridor(on: boolean) {
    this.showCorridor = on;
    this.framedKey = '';
    this.onMode?.();
  }

  setShowLinks(on: boolean) {
    this.showLinks = on;
    this.framedKey = '';
    this.onMode?.();
  }

  /** World-space bounding sphere (Three.js coords) of the current selection for camera Focus (F). */
  selectionBounds(): { center: [number, number, number]; radius: number } | null {
    const data = this.data();
    const selection = this.editor.envSelection;
    if (data === null || selection.length === 0) return null;
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const corner = new Vector3();
    const expandBox = (bMin: readonly number[], bMax: readonly number[], matrix: Matrix4) => {
      for (let ix = 0; ix < 2; ix++) {
        for (let iy = 0; iy < 2; iy++) {
          for (let iz = 0; iz < 2; iz++) {
            corner.set(ix === 0 ? bMin[0]! : bMax[0]!, iy === 0 ? bMin[1]! : bMax[1]!, iz === 0 ? bMin[2]! : bMax[2]!).applyMatrix4(matrix);
            min.min(corner);
            max.max(corner);
          }
        }
      }
    };
    const kids = this.kids(data);
    for (const item of selection) {
      if (item === 'p:player') {
        expandBox(PLAYER_BOX.min, PLAYER_BOX.max, this.playerMatrix());
        continue;
      }
      const index = this.renderedIndex(item);
      if (index === null) continue;
      if (item.startsWith('g:')) {
        const boxes = shownBoxes(data, index, (at) => kids.get(at) ?? [], 3, (at) => this.liveMatrix(data, at));
        if (boxes.length === 0) {
          const pos = new Vector3().setFromMatrixPosition(this.liveMatrix(data, index));
          min.min(pos);
          max.max(pos);
        } else {
          for (const { box, matrix } of boxes) expandBox(box.min, box.max, matrix);
        }
      } else {
        const carried = this.placed(data, index, item).multiply(worldMatrix(data, index).invert());
        const boxes = shownBoxes(data, index, (at) => kids.get(at) ?? []);
        if (boxes.length === 0) {
          const pos = new Vector3().setFromMatrixPosition(this.placed(data, index, item));
          min.min(pos);
          max.max(pos);
        } else {
          for (const { box, matrix } of boxes) expandBox(box.min, box.max, carried.clone().multiply(matrix));
        }
      }
    }
    if (!Number.isFinite(min.x)) return null;
    const center = min.clone().add(max).multiplyScalar(0.5);
    const radius = Math.max(0.5, min.distanceTo(max) * 0.5);
    return { center: [center.x, center.y, center.z], radius };
  }

  /** The environment as the 3D view has it now (with the map's and the scene's changes). */
  private data(): EnvironmentData | null {
    return this.editor.preview.environmentData();
  }

  private kids(data: EnvironmentData) {
    if (this.children?.data !== data) this.children = { data, map: childrenOf(data) };
    return this.children.map;
  }

  private ensureIndexCache(data: EnvironmentData, sourceCount: number) {
    const objects = this.editor.sceneRendered();
    if (this.indexCache !== null && this.indexCache.data === data && this.indexCache.sourceCount === sourceCount && this.indexCache.objects === objects) {
      return this.indexCache;
    }
    const roots = generatedRoots(data, sourceCount);
    const rootToOrder = new Map<number, number>();
    const base = roots.length - objects.length;
    for (let i = Math.max(0, base); i < roots.length; i++) rootToOrder.set(roots[i]!, i - base);
    const uidToIndex = new Map<string, number>();
    const othersByUid = new Map<string, { index: number; key: string }[]>();
    if (roots.length >= objects.length) {
      for (let order = 0; order < objects.length; order++) {
        const obj = objects[order]!;
        const idx = roots[base + order];
        if (idx === undefined) continue;
        uidToIndex.set(obj.uid, idx);
        if (obj.of !== undefined) {
          let list = othersByUid.get(obj.of);
          if (list === undefined) othersByUid.set(obj.of, (list = []));
          list.push({ index: idx, key: `o:${obj.uid}` });
        }
      }
    }
    this.indexCache = { data, sourceCount, objects, roots, rootToOrder, uidToIndex, othersByUid };
    return this.indexCache;
  }

  /** Live Three.js world matrix of a rendered node (carries live ring rotation/zoom, lasers, GLS & Chroma tracks). */
  private liveMatrix(data: EnvironmentData, index: number): Matrix4 {
    const node = this.editor.preview.environmentNode(index);
    return node !== null ? node.matrixWorld.clone() : worldMatrix(data, index);
  }

  /** Where a picked thing is among the view's objects (null: not there — yet). */
  renderedIndex(key: string): number | null {
    const data = this.data();
    const source = this.editor.envSceneData;
    if (data === null || source === null) return null;
    if (key.startsWith('g:')) {
      const index = Number(key.slice(2));
      return data.objects[index] !== undefined && data.objects[index]!.name === source.objects[index]?.name ? index : null;
    }
    const cleanKey = key.startsWith('o:') && key.endsWith('#0') ? key.slice(0, -2) : key;
    if (!cleanKey.startsWith('o:')) return null;
    return this.ensureIndexCache(data, source.objects.length).uidToIndex.get(cleanKey.slice(2)) ?? null;
  }

  /** The key of the thing an object of the view belongs to (null: nothing that can be picked). */
  private keyOf(data: EnvironmentData, index: number, pickParentArray = false): string | null {
    const source = this.editor.envSceneData;
    if (source === null) return null;
    const count = source.objects.length;
    if (index < count) return data.objects[index]?.name === source.objects[index]?.name ? `g:${String(index)}` : null;
    const root = generatedRootOf(data, count, index);
    if (root === null) return null;
    const cache = this.ensureIndexCache(data, count);
    const order = cache.rootToOrder.get(root);
    if (order === undefined || order < 0) return null;
    const object = this.editor.sceneRendered()[order];
    if (object === undefined) return null;
    if (object.of !== undefined && pickParentArray) return `o:${object.of}`;
    return `o:${object.uid}`;
  }

  /** An array's others in the view with their live keys (O(1) cached lookup). */
  private othersOf(key: string): { index: number; key: string }[] {
    if (!key.startsWith('o:') || key.includes('#')) return [];
    const data = this.data();
    const source = this.editor.envSceneData;
    if (data === null || source === null) return [];
    return this.ensureIndexCache(data, source.objects.length).othersByUid.get(key.slice(2)) ?? [];
  }

  /** Where a picked thing stands in the world now — uses live Three.js node matrix for game objects (rings/lasers/GLS) and animated `sceneShown` for user objects. */
  private placed(data: EnvironmentData, index: number, key: string): Matrix4 {
    if (key.startsWith('g:')) {
      const live = this.editor.preview.environmentNode(index);
      if (live !== null) return live.matrixWorld.clone();
    }
    // (hung on another: carried along by its motion)
    const carry = this.editor.linkCarry(key);
    const now = this.editor.sceneShown(key);
    if (now === null || !now.moved) return carry === null ? worldMatrix(data, index) : carry.multiply(worldMatrix(data, index));
    const local = new Matrix4().compose(new Vector3(now.position[0], now.position[1], -now.position[2]), new Quaternion().fromArray(dataRotation(now.rotation)), new Vector3().fromArray(now.scale));
    const parent = data.objects[index]!.parent;
    const world = now.space === 'world' || parent < 0 ? local : worldMatrix(data, parent).multiply(local);
    return carry === null ? world : carry.multiply(world);
  }

  /** The player: where it stands at the playhead (it has no object of its own in the view). */
  private playerMatrix(): Matrix4 {
    const now = this.editor.sceneShown('p:player');
    return placingMatrix({ position: now?.position ?? [0, 0, 0], rotation: now?.rotation ?? [0, 0, 0], scale: [1, 1, 1] });
  }

  /** Before each frame: the frames round the picked things, the handles on the first of them. */
  private update() {
    if (!this.active()) return;
    const data = this.data();
    const selection = this.editor.envSelection;
    const camera = this.editor.preview.view.viewCamera;
    this.controls.camera = camera;
    const selGroup = this.editor.selectedSceneGroupId === null ? undefined : this.editor.sceneGroupById(this.editor.selectedSceneGroupId);
    const rigGroup = selGroup?.rig === true ? selGroup : undefined;
    const first = selection[0] === undefined ? null : this.renderedIndex(selection[0]);
    const player = selection[0] === 'p:player';
    const usable = data !== null && (rigGroup !== undefined || first !== null || player);
    this.controls.enabled = usable;
    this.controls.getHelper().visible = usable;
    if (data === null) return;
    const links = this.editor.sceneLinks();
    const hasGameSel = selection.some((item) => item.startsWith('g:'));
    const moving =
      hasGameSel ||
      selGroup !== undefined ||
      this.editor.sceneMotions().length > 0 ||
      selection.some((item) => this.editor.animOf(item) !== undefined || this.editor.linkParentOf(item) !== null || this.editor.motionsOf(item).length > 0) ||
      (this.showLinks && links.length > 0 && !this.editor.isPlaying());
    const key = `${selection.join(',')}|${String(this.editor.selectedSceneGroupId)}|${String(this.editor.version)}|${String(data.objects.length)}|${String(this.showCorridor)}|${String(this.showLinks)}|${moving || rigGroup !== undefined ? this.editor.playhead().toFixed(3) : ''}`;
    if ((key === this.framedKey && this.children?.data === data) || this.dragging !== null) return;
    this.framedKey = key;
    const kids = this.kids(data);
    this.clearFrames();
    const selSet = new Set(selection);
    // Batch all selection wireframes into at most 3 LineSegments (primary / multi / array copies) -> 3 draw calls even for 500 objects!
    const primaryPts: number[] = [];
    const multiPts: number[] = [];
    const arrayPts: number[] = [];
    const liveOf = (at: number) => this.liveMatrix(data, at);
    selection.forEach((item, order) => {
      const targetPts = order === 0 ? primaryPts : multiPts;
      const index = this.renderedIndex(item);
      if (index !== null) {
        if (item.startsWith('g:')) {
          for (const { box, matrix } of shownBoxes(data, index, (at) => kids.get(at) ?? [], 3, liveOf)) appendBoxEdges(targetPts, box.min, box.max, matrix);
        } else {
          const carried = this.placed(data, index, item).multiply(worldMatrix(data, index).invert());
          for (const { box, matrix } of shownBoxes(data, index, (at) => kids.get(at) ?? [])) appendBoxEdges(targetPts, box.min, box.max, carried.clone().multiply(matrix));
        }
      }
      for (const other of this.othersOf(item)) {
        if (selSet.has(other.key)) continue;
        const carriedOther = this.placed(data, other.index, other.key).multiply(worldMatrix(data, other.index).invert());
        for (const { box, matrix } of shownBoxes(data, other.index, (at) => kids.get(at) ?? [])) appendBoxEdges(arrayPts, box.min, box.max, carriedOther.clone().multiply(matrix));
      }
    });
    if (player) appendBoxEdges(primaryPts, PLAYER_BOX.min, PLAYER_BOX.max, this.playerMatrix());
    const emitBatch = (pts: number[], color: number) => {
      if (pts.length === 0) return;
      const geom = new BufferGeometry();
      geom.setAttribute('position', new Float32BufferAttribute(pts, 3));
      const lines = new LineSegments(geom, lineMaterial(color));
      lines.renderOrder = 10;
      lines.frustumCulled = false;
      this.frames.add(lines);
    };
    emitBatch(arrayPts, 0x4fd6a0);
    emitBatch(multiPts, 0x6aa6ff);
    emitBatch(primaryPts, 0xffe27a);
    if (this.showLinks && links.length > 0) this.addLinkLines(data, selection);
    this.updateCorridorOverlay(this.showCorridor && this.selectionHitsNoteZone());
    this.addPath(data, selection[0], first);
    if (selGroup !== undefined) {
      const gKey = `grp:${selGroup.id}`;
      const gShown = selGroup.rig === true ? this.editor.sceneShown(gKey) : null;
      const pivot = gShown?.position ?? this.editor.sceneGroupPivot(selGroup.id);
      const p3 = new Vector3(pivot[0], pivot[1], -pivot[2]);
      const r = 0.45;
      const d = 0.18;
      const pts = [
        p3.x - r, p3.y, p3.z, p3.x + r, p3.y, p3.z,
        p3.x, p3.y - r, p3.z, p3.x, p3.y + r, p3.z,
        p3.x, p3.y, p3.z - r, p3.x, p3.y, p3.z + r,
        p3.x - d, p3.y, p3.z, p3.x, p3.y + d, p3.z,
        p3.x, p3.y + d, p3.z, p3.x + d, p3.y, p3.z,
        p3.x + d, p3.y, p3.z, p3.x, p3.y - d, p3.z,
        p3.x, p3.y - d, p3.z, p3.x - d, p3.y, p3.z,
      ];
      const pg = new BufferGeometry();
      pg.setAttribute('position', new Float32BufferAttribute(pts, 3));
      const pivotCross = new LineSegments(pg, lineMaterial(0xd6b0ff, 0.98));
      pivotCross.renderOrder = 11;
      pivotCross.frustumCulled = false;
      this.frames.add(pivotCross);
    }
    if (usable) {
      let targetMatrix: Matrix4;
      if (rigGroup !== undefined) {
        const gShown = this.editor.sceneShown(`grp:${rigGroup.id}`);
        targetMatrix = placingMatrix({ position: gShown?.position ?? this.editor.sceneGroupPivot(rigGroup.id), rotation: gShown?.rotation ?? [0, 0, 0], scale: gShown?.scale ?? [1, 1, 1] });
      } else if (player) {
        targetMatrix = this.playerMatrix();
      } else {
        targetMatrix = this.placed(data, first!, selection[0]!);
      }
      targetMatrix.decompose(this.proxy.position, this.proxy.quaternion, this.proxy.scale);
      this.proxy.updateMatrixWorld(true);
    }
  }

  /** The way the first picked thing goes (its place's keys): a line through it, a dot a key. */
  private addPath(data: EnvironmentData, key: string | undefined, index: number | null) {
    this.pathKeys = [];
    if (key === undefined || (index === null && key !== 'p:player')) return;
    const anim = this.editor.animOf(key);
    const keys = sortedKeys(anim?.keys.position);
    if (keys.length < 2) return;
    const parent = index === null ? -1 : data.objects[index]!.parent;
    const base = parent < 0 ? new Matrix4() : worldMatrix(data, parent);
    const at = (value: readonly number[]) => new Vector3(value[0]!, value[1]!, -value[2]!).applyMatrix4(base);
    const [from, to] = [keys[0]!.beat, keys[keys.length - 1]!.beat];
    const points: number[] = [];
    const steps = Math.min(256, Math.max(16, keys.length * 16));
    let before: Vector3 | null = null;
    for (let n = 0; n <= steps; n++) {
      const value = animValue({ target: '', keys: { position: keys } }, 'position', from + ((to - from) * n) / steps);
      if (value === null) continue;
      const point = at(value);
      if (before !== null) points.push(before.x, before.y, before.z, point.x, point.y, point.z);
      before = point;
    }
    // (a little cross a key)
    for (const item of keys) {
      const point = at(item.value);
      this.pathKeys.push({ id: item.id, beat: item.beat, point });
      for (let k = 0; k < 3; k++) {
        const arm = [0, 0, 0];
        arm[k] = 0.12;
        points.push(point.x - arm[0]!, point.y - arm[1]!, point.z - arm[2]!, point.x + arm[0]!, point.y + arm[1]!, point.z + arm[2]!);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
    const line = new LineSegments(geometry, lineMaterial(animRuns(anim, 'position') > 1 ? 0x9fd0ff : 0x6aa6ff, 0.85));
    line.renderOrder = 9;
    line.frustumCulled = false;
    this.frames.add(line);
  }

  /** Draws 3D connector lines between linked children and their parent objects. */
  private addLinkLines(data: EnvironmentData, selection: readonly string[]) {
    const picked = new Set(selection);
    const activePts: number[] = [];
    const dimPts: number[] = [];
    const worldCenter = (key: string): Vector3 | null => {
      if (key === 'p:player') return new Vector3().setFromMatrixPosition(this.playerMatrix()).add(new Vector3(0, 0.9, 0));
      const index = this.renderedIndex(key);
      if (index === null) return null;
      return new Vector3().setFromMatrixPosition(this.placed(data, index, key));
    };
    const pushCross = (out: number[], p: Vector3, r: number) => {
      out.push(p.x - r, p.y, p.z, p.x + r, p.y, p.z, p.x, p.y - r, p.z, p.x, p.y + r, p.z, p.x, p.y, p.z - r, p.x, p.y, p.z + r);
    };
    for (const link of this.editor.sceneLinks()) {
      const childKey = this.editor.animKeyOf({ target: link.child, keys: {} });
      const parentKey = this.editor.animKeyOf({ target: link.parent, keys: {} });
      if (childKey === null || parentKey === null) continue;
      const a = worldCenter(childKey);
      const b = worldCenter(parentKey);
      if (a === null || b === null) continue;
      const out = picked.has(childKey) || picked.has(parentKey) ? activePts : dimPts;
      out.push(a.x, a.y, a.z, b.x, b.y, b.z);
      pushCross(out, b, 0.14);
    }
    const emit = (pts: number[], color: number, opacity: number) => {
      if (pts.length === 0) return;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(pts, 3));
      const line = new LineSegments(geometry, lineMaterial(color, opacity));
      line.renderOrder = 9;
      line.frustumCulled = false;
      this.frames.add(line);
    };
    emit(dimPts, 0x76a8ff, 0.45);
    emit(activePts, 0xffe27a, 0.95);
  }

  /** Whether any selected custom shape currently overlaps Beat Saber's note corridor. */
  private selectionHitsNoteZone(): boolean {
    for (const key of this.editor.envSelection) {
      const shown = this.editor.sceneShown(key);
      if (shown?.object?.kind !== 'shape' || shown.hidden) continue;
      if (hitsNoteZone(shown.position, shown.scale)) return true;
    }
    return false;
  }

  private updateCorridorOverlay(warning: boolean, forceWhileDrag = false) {
    const visible = this.showCorridor || (forceWhileDrag && warning);
    this.corridor.visible = visible;
    if (!visible) return;
    const color = warning ? 0xff7a5c : 0x5ca8ff;
    (this.corridorFill.material as MeshBasicMaterial).color.setHex(color);
    (this.corridorFill.material as MeshBasicMaterial).opacity = warning ? 0.14 : 0.06;
    this.corridorEdges.material = lineMaterial(color, warning ? 0.85 : 0.42);
  }

  /** The keys of the drawn path (a click on one goes to it). */
  private pathKeys: { id: string; beat: number; point: Vector3 }[] = [];

  private clearFrames() {
    for (const child of [...this.frames.children]) {
      this.frames.remove(child);
      // (the geometry only: the materials are shared — disposing them made the renderer drop their
      // shader and compile it again on the next frame, every frame while an animated thing played)
      (child as LineSegments).geometry.dispose();
    }
  }

  /** While a handle is dragged: the first thing's frame goes with it. */
  private followProxy() {
    const data = this.data();
    const selGroup = this.editor.selectedSceneGroupId === null ? undefined : this.editor.sceneGroupById(this.editor.selectedSceneGroupId);
    if (data !== null && selGroup?.rig === true) {
      const gKey = `grp:${selGroup.id}`;
      const gShown = this.editor.sceneShown(gKey);
      const baseMatrix = placingMatrix({ position: gShown?.position ?? this.editor.sceneGroupPivot(selGroup.id), rotation: gShown?.rotation ?? [0, 0, 0], scale: gShown?.scale ?? [1, 1, 1] });
      this.clearFrames();
      this.proxy.updateMatrixWorld(true);
      const delta = this.proxy.matrixWorld.clone().multiply(baseMatrix.invert());
      const kids = this.kids(data);
      for (const mk of this.editor.sceneGroupKeys(selGroup.id)) {
        const all = [{ index: this.renderedIndex(mk), key: mk }, ...this.othersOf(mk)];
        for (const item of all) {
          if (item.index === null) continue;
          const carried = this.placed(data, item.index, item.key).multiply(worldMatrix(data, item.index).invert());
          for (const { box, matrix } of shownBoxes(data, item.index, (at) => kids.get(at) ?? [])) {
            this.frames.add(frame(box.min, box.max, delta.clone().multiply(carried).multiply(matrix), 0xd6b0ff));
          }
        }
      }
      return;
    }
    const first = this.editor.envSelection[0] === undefined ? null : this.renderedIndex(this.editor.envSelection[0]);
    if (data !== null && this.editor.envSelection[0] === 'p:player') {
      this.clearFrames();
      this.proxy.updateMatrixWorld(true);
      this.frames.add(frame(PLAYER_BOX.min, PLAYER_BOX.max, this.proxy.matrixWorld.clone(), 0xffe27a));
      return;
    }
    if (data === null || first === null) return;
    this.clearFrames();
    this.proxy.updateMatrixWorld(true);
    const kids = this.kids(data);
    // (its own frame, or — a holder — its children's, carried along by how far it has gone)
    const delta = this.proxy.matrixWorld.clone().multiply(worldMatrix(data, first).invert());
    for (const { box, matrix } of shownBoxes(data, first, (at) => kids.get(at) ?? [])) this.frames.add(frame(box.min, box.max, delta.clone().multiply(matrix), 0xffe27a));
    const selected = this.editor.sceneValues(this.editor.envSelection[0]!);
    if (selected?.object?.kind === 'shape' && !selected.hidden) {
      const p = new Vector3().setFromMatrixPosition(this.proxy.matrixWorld);
      const s = new Vector3().setFromMatrixScale(this.proxy.matrixWorld);
      this.updateCorridorOverlay(hitsNoteZone([p.x, p.y, -p.z], [s.x, s.y, s.z]), true);
    }
  }

  /** A handle let go: where the first thing now stands, written as its own place, turn or size — the
   *  other picked ones moved, turned or sized by as much. */
  private commit(mode: 'translate' | 'rotate' | 'scale') {
    const editor = this.editor;
    const data = this.data();
    const keys = editor.envSelection;
    const first = keys[0] === undefined ? null : this.renderedIndex(keys[0]);
    this.framedKey = '';
    const selGroup = editor.selectedSceneGroupId === null ? undefined : editor.sceneGroupById(editor.selectedSceneGroupId);
    if (data !== null && selGroup?.rig === true) {
      this.proxy.updateMatrixWorld(true);
      const local = localFromWorld(this.proxy.matrixWorld, new Matrix4());
      const part = mode === 'translate' ? 'position' : mode === 'rotate' ? 'rotation' : 'scale';
      editor.applyScene([`grp:${selGroup.id}`], () => ({ [part]: local[part] }));
      return;
    }
    if (data !== null && keys[0] === 'p:player') {
      // (the player: its place and turn are keys — its size is the game's)
      this.proxy.updateMatrixWorld(true);
      const local = localFromWorld(this.proxy.matrixWorld, new Matrix4());
      if (mode !== 'scale') editor.applyScene(['p:player'], () => (mode === 'translate' ? { position: local.position } : { rotation: local.rotation }));
      return;
    }
    if (data === null || first === null) return;
    const before = editor.sceneShown(keys[0]!);
    if (before === null || (before.object === undefined && (before.id === null || before.id === undefined))) {
      editor.setStatus(tr('This object has no id for Chroma: it can\'t be changed'));
      return;
    }
    this.proxy.updateMatrixWorld(true);
    const object = data.objects[first]!;
    // (hung on another: where it would stand without that one's motion)
    const carry = editor.linkCarry(keys[0]!);
    const world = carry === null ? this.proxy.matrixWorld : carry.invert().multiply(this.proxy.matrixWorld);
    const local = localFromWorld(world, before.space === 'world' || object.parent < 0 ? new Matrix4() : worldMatrix(data, object.parent));
    const part = mode === 'translate' ? 'position' : mode === 'rotate' ? 'rotation' : 'scale';
    const was = before[part];
    const now = local[part];
    const tidy = (value: number) => Math.round(value * 10000) / 10000;
    // (the snap on, translated in world space: align each moved axis to nearby shapes or game objects)
    if (this.snap && mode === 'translate' && (before.object?.kind === 'shape' || before.space === 'world')) {
      const candidates: [number, number, number][] = [];
      for (const item of editor.sceneRendered()) {
        if (item.kind === 'shape' && !keys.includes(`o:${item.of ?? item.uid}`)) candidates.push(item.position);
      }
      const sourceCount = editor.envSceneData?.objects.length ?? 0;
      const pickedGame = new Set(keys.filter((k) => k.startsWith('g:')).map((k) => Number(k.slice(2))));
      const center = new Vector3();
      for (let idx = 0; idx < sourceCount && idx < data.objects.length; idx++) {
        if (pickedGame.has(idx)) continue;
        const obj = data.objects[idx]!;
        if (obj.mesh === undefined || obj.rendererEnabled === false || !shown(data, idx)) continue;
        const box = objectBox(data, idx);
        if (box === null) continue;
        center.set((box.min[0]! + box.max[0]!) * 0.5, (box.min[1]! + box.max[1]!) * 0.5, (box.min[2]! + box.max[2]!) * 0.5).applyMatrix4(worldMatrix(data, idx));
        const pos: [number, number, number] = [tidy(center.x), tidy(center.y), tidy(-center.z)];
        if (Math.hypot(pos[0] - now[0], pos[1] - now[1], pos[2] - now[2]) <= 12) candidates.push(pos);
      }
      for (let axis = 0; axis < 3; axis++) {
        if (Math.abs(now[axis]! - was[axis]!) < 1e-6) continue;
        const near = candidates.map((pos) => pos[axis]!).sort((a, b) => Math.abs(a - now[axis]!) - Math.abs(b - now[axis]!))[0];
        if (near !== undefined && Math.abs(near - now[axis]!) <= 0.25) now[axis] = near;
      }
    }
    editor.applyScene(keys, (key, values) => {
      // (the first: where the handle left it — a ready motion on it: by as much, its own place kept)
      if (key === keys[0] && editor.motionsOf(key).length === 0) return { [part]: now };
      // (the others: by as much — sizes by as many times)
      const own = values[part];
      return { [part]: own.map((value, axis) => tidy(part === 'scale' ? (Math.abs(was[axis]!) < 1e-9 ? value : (value * now[axis]!) / was[axis]!) : value + now[axis]! - was[axis]!)) as [number, number, number] };
    });
  }

  /** A click: the nearest thing with a mesh under the mouse (the same spot again: the next behind). */
  private pick(clientX: number, clientY: number, adding: boolean, exactArrayElement = false) {
    const data = this.data();
    if (data === null) return;
    const rect = this.canvas.getBoundingClientRect();
    const camera = this.editor.preview.view.viewCamera;
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), camera);
    const { origin, direction } = this.raycaster.ray;
    // (a key's cross on the path: the song taken to it, the key picked — the handles then change it)
    if (!adding && this.editor.linkPicking === null) {
      const near = this.pathKeys
        .map((item) => {
          const at = item.point.clone().project(camera);
          return { item, far: Math.hypot(rect.left + ((at.x + 1) / 2) * rect.width - clientX, rect.top + ((1 - at.y) / 2) * rect.height - clientY), behind: at.z > 1 };
        })
        .filter((item) => !item.behind && item.far <= 9)
        .sort((a, b) => a.far - b.far)[0];
      if (near !== undefined) {
        this.editor.seek(near.item.beat);
        this.editor.selectAnimKeys([near.item.id]);
        return;
      }
    }
    const hits = new Map<string, number>();
    data.objects.forEach((object, index) => {
      if (object.mesh === undefined || object.rendererEnabled === false || !shown(data, index)) return;
      const key = this.keyOf(data, index, exactArrayElement);
      if (key !== null && this.editor.sceneValues(key)?.locked === true) return;
      const box = key === null ? null : objectBox(data, index);
      if (key === null || box === null) return;
      const distance = rayBox(origin, direction, box, this.liveMatrix(data, index));
      if (distance !== null && distance < (hits.get(key) ?? Infinity)) hits.set(key, distance);
    });
    const order = [...hits].sort((a, b) => a[1] - b[1]).map(([key]) => key);
    if (order.length === 0) {
      if (!adding) this.editor.selectEnv([]);
      this.lastPick = null;
      return;
    }
    const last = this.lastPick;
    const again = last !== null && Math.hypot(last.x - clientX, last.y - clientY) < 4 && JSON.stringify(last.order) === JSON.stringify(order);
    const at = again ? (last.at + 1) % order.length : 0;
    this.lastPick = { x: clientX, y: clientY, order, at };
    const key = order[at]!;
    // (the parent being picked: this one)
    if (this.editor.linkPicking !== null) {
      this.editor.setLinkParent(this.editor.linkPicking, key);
      return;
    }
    this.editor.selectEnv([key], adding ? 'toggle' : 'replace');
    this.onPick?.(key);
  }

  /** Selects all visible unlocked 3D objects whose projected live center falls inside the dragged marquee rectangle. */
  private pickMarquee(x0: number, y0: number, x1: number, y1: number, adding: boolean, includeGameWithOwn: boolean) {
    const data = this.data();
    const source = this.editor.envSceneData;
    if (data === null || source === null) return;
    const rect = this.canvas.getBoundingClientRect();
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    const camera = this.editor.preview.view.viewCamera;
    camera.updateMatrixWorld();
    const ownHits: string[] = [];
    const gameHits: string[] = [];
    const seen = new Set<string>();
    const center = new Vector3();
    const treeNodes = this.editor.envTree()?.nodes;
    data.objects.forEach((object, index) => {
      if (object.mesh === undefined || object.rendererEnabled === false || !shown(data, index)) return;
      const key = this.keyOf(data, index, false);
      if (key === null || seen.has(key)) return;
      if (key.startsWith('g:') && treeNodes?.get(index)?.id == null) return;
      if (this.editor.sceneValues(key)?.locked === true) return;
      const box = objectBox(data, index);
      if (box === null) return;
      center.set((box.min[0]! + box.max[0]!) * 0.5, (box.min[1]! + box.max[1]!) * 0.5, (box.min[2]! + box.max[2]!) * 0.5);
      center.applyMatrix4(key.startsWith('g:') ? this.liveMatrix(data, index) : this.placed(data, index, key));
      center.project(camera);
      if (center.z < -1 || center.z > 1) return;
      const sx = rect.left + ((center.x + 1) * 0.5) * rect.width;
      const sy = rect.top + ((1 - center.y) * 0.5) * rect.height;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) return;
      seen.add(key);
      if (key.startsWith('o:')) ownHits.push(key);
      else gameHits.push(key);
    });
    const matched = ownHits.length > 0 && !includeGameWithOwn ? ownHits : [...ownHits, ...gameHits];
    if (matched.length === 0) {
      if (!adding) this.editor.selectEnv([]);
      return;
    }
    this.editor.selectEnv(matched, adding ? 'add' : 'replace');
    this.onPick?.(matched[0]!);
  }

  /** A place a few metres in front of the camera (Chroma's: z ahead) — where a new thing goes. */
  placeAhead(distance = 6): [number, number, number] {
    const camera = this.editor.preview.view.viewCamera;
    camera.updateMatrixWorld();
    const at = new Vector3();
    const way = new Vector3();
    camera.getWorldPosition(at);
    camera.getWorldDirection(way);
    at.addScaledVector(way, distance);
    const round = (value: number) => Math.round(value * 10) / 10;
    return [round(at.x), Math.max(0, round(at.y)), round(-at.z)];
  }
}

const LINE_MATERIALS = new Map<string, LineBasicMaterial>();

/** The frames' and paths' line material of a colour — one for good, shared. */
function lineMaterial(color: number, opacity = 1): LineBasicMaterial {
  const key = `${String(color)}|${String(opacity)}`;
  let material = LINE_MATERIALS.get(key);
  if (material === undefined) LINE_MATERIALS.set(key, (material = new LineBasicMaterial({ color, depthTest: false, transparent: true, opacity })));
  return material;
}

/** Checks whether a shape (Chroma metres) overlaps Beat Saber's note corridor. */
function hitsNoteZone(position: readonly [number, number, number], scale: readonly [number, number, number]): boolean {
  const reach = 0.5 * Math.hypot(scale[0], scale[1], scale[2]);
  const near = [0, 1, 2].map((k) => Math.max(NOTE_ZONE.min[k]!, Math.min(NOTE_ZONE.max[k]!, position[k]!)));
  return Math.hypot(position[0] - near[0]!, position[1] - near[1]!, position[2] - near[2]!) < reach;
}

/** Translucent 3D box + wireframe for Beat Saber's note corridor (Chroma +Z mapped to Three.js -Z). */
function createCorridorOverlay(): { fill: Mesh; edges: LineSegments } {
  const w = NOTE_ZONE.max[0]! - NOTE_ZONE.min[0]!;
  const h = NOTE_ZONE.max[1]! - NOTE_ZONE.min[1]!;
  const d = NOTE_ZONE.max[2]! - NOTE_ZONE.min[2]!;
  const cx = (NOTE_ZONE.min[0]! + NOTE_ZONE.max[0]!) * 0.5;
  const cy = (NOTE_ZONE.min[1]! + NOTE_ZONE.max[1]!) * 0.5;
  const cz = -((NOTE_ZONE.min[2]! + NOTE_ZONE.max[2]!) * 0.5);
  const geom = new BoxGeometry(w, h, d);
  const fillMat = new MeshBasicMaterial({ color: 0x5ca8ff, transparent: true, opacity: 0.06, depthWrite: false, side: DoubleSide });
  const fill = new Mesh(geom, fillMat);
  fill.position.set(cx, cy, cz);
  fill.renderOrder = 8;
  fill.frustumCulled = false;
  const edgeGeom = new EdgesGeometry(geom);
  const edges = new LineSegments(edgeGeom, lineMaterial(0x5ca8ff, 0.42));
  edges.position.set(cx, cy, cz);
  edges.renderOrder = 9;
  edges.frustumCulled = false;
  return { fill, edges };
}

/** The player's frame: as tall as a person, on the floor. */
const PLAYER_BOX = { min: [-0.35, 0, -0.35], max: [0.35, 1.8, 0.35] };

const UNIT_EDGES = new EdgesGeometry(new BoxGeometry(1, 1, 1)).getAttribute('position');
const TMP_PT = new Vector3();

/** Appends a box's 24 edge vertices transformed by `matrix` into `out` (batched rendering: 0 geometry allocs per box). */
function appendBoxEdges(out: number[], min: readonly number[], max: readonly number[], matrix: Matrix4) {
  const sx = Math.max(1e-3, max[0]! - min[0]!);
  const sy = Math.max(1e-3, max[1]! - min[1]!);
  const sz = Math.max(1e-3, max[2]! - min[2]!);
  const mx = (min[0]! + max[0]!) * 0.5;
  const my = (min[1]! + max[1]!) * 0.5;
  const mz = (min[2]! + max[2]!) * 0.5;
  for (let i = 0; i < UNIT_EDGES.count; i++) {
    TMP_PT.set(UNIT_EDGES.getX(i) * sx + mx, UNIT_EDGES.getY(i) * sy + my, UNIT_EDGES.getZ(i) * sz + mz).applyMatrix4(matrix);
    out.push(TMP_PT.x, TMP_PT.y, TMP_PT.z);
  }
}

/** A box's edges standing by `matrix`. */
function frame(min: readonly number[], max: readonly number[], matrix: Matrix4, color: number) {
  const points: number[] = [];
  appendBoxEdges(points, min, max, matrix);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
  const lines = new LineSegments(geometry, lineMaterial(color));
  lines.renderOrder = 10;
  lines.frustumCulled = false;
  return lines;
}
