// SPDX-License-Identifier: GPL-2.0-only
import {
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  Vector3,
} from 'three';

import type { ReplayVector3 } from '../../core/replay/types';

export interface ReplayCutGuideItem {
  /** Song time in seconds when the cut occurred. */
  time: number;
  /** Unity world-space cut contact point. */
  cutPoint: ReplayVector3;
  /** Unity world-space unit normal of the cut plane. */
  cutNormal: ReplayVector3;
  /** Unity world-space unit direction of saber movement at the cut. */
  saberDirection: ReplayVector3;
  /** Expected note arrow direction in world XY (omitted for dot notes). */
  noteDirection?: ReplayVector3;
  /** Color severity: bad = red, warn = amber/orange, good = emerald. */
  severity: 'bad' | 'warn' | 'good';
  /** Selected note in the editor: stays visible longer after the cut. */
  selected: boolean;
}

const POOL_SIZE = 12;
const SLICE_LENGTH = 0.72;
const SLICE_WIDTH = 0.26;
const HEAD_LENGTH = 0.17;
const NOTE_ARROW_LENGTH = 0.56;
const NOTE_HEAD_LENGTH = 0.14;
/** Duration (seconds) over which the saber draws the cut arrow from tail to tip. */
const SWEEP_DURATION = 0.07;

const COLOR_BAD = new Color(0xff3b52);
const COLOR_WARN = new Color(0xff9f2e);
const COLOR_GOOD = new Color(0x34e0a1);
const COLOR_NOTE_DIR = new Color(0xb8c0cf);
const COLOR_WHITE = new Color(0xffffff);

interface GuideSlot {
  root: Group;
  cutGroup: Group;
  planeMesh: Mesh;
  edgeLines: LineSegments;
  shaftMesh: Mesh;
  headMesh: Mesh;
  ringMesh: Mesh;
  noteGroup: Group;
  planeMat: MeshBasicMaterial;
  edgeMat: LineBasicMaterial;
  arrowMat: MeshBasicMaterial;
  ringMat: MeshBasicMaterial;
  noteMat: MeshBasicMaterial;
}

/**
 * Renders sword-drawn 3D cut-plane ribbons and actual saber swing arrows starting at the exact
 * moment of saber contact, paired with a neutral grey arrow showing the note's expected cut
 * direction so mappers can directly compare intended vs actual swing angles.
 */
export class ReplayCutGuide {
  readonly root = new Group();
  private readonly slots: GuideSlot[] = [];
  private readonly sharedGeometries: BufferGeometry[] = [];
  private items: ReplayCutGuideItem[] = [];
  private enabled = true;

  private readonly pos = new Vector3();
  private readonly dir = new Vector3();
  private readonly normal = new Vector3();
  private readonly side = new Vector3();
  private readonly noteDir = new Vector3();
  private readonly noteSide = new Vector3();
  private readonly noteNormal = new Vector3(0, 0, 1);
  private readonly basis = new Matrix4();

  constructor() {
    this.root.name = 'ReplayCutGuide';
    this.root.visible = false;

    // Unit-length ribbon anchored at X ∈ [0, 1] so scaling X sweeps cleanly from tail to tip
    const planeGeo = new PlaneGeometry(1, SLICE_WIDTH);
    planeGeo.translate(0.5, 0, 0);
    const edgeGeo = new EdgesGeometry(planeGeo);

    // Unit-length shaft anchored at X ∈ [0, 1]
    const shaftGeo = new CylinderGeometry(0.015, 0.015, 1, 10);
    shaftGeo.rotateZ(-Math.PI / 2);
    shaftGeo.translate(0.5, 0, 0);

    // Arrowhead with base at X = 0 and tip at X = HEAD_LENGTH
    const headGeo = new ConeGeometry(0.052, HEAD_LENGTH, 12);
    headGeo.rotateZ(-Math.PI / 2);
    headGeo.translate(HEAD_LENGTH * 0.5, 0, 0);

    // Grey expected-note-direction arrow centered at cutPoint
    const noteShaftLen = NOTE_ARROW_LENGTH - NOTE_HEAD_LENGTH;
    const noteShaftGeo = new CylinderGeometry(0.011, 0.011, noteShaftLen, 10);
    noteShaftGeo.rotateZ(-Math.PI / 2);
    noteShaftGeo.translate(-NOTE_HEAD_LENGTH * 0.5, 0, 0);

    const noteHeadGeo = new ConeGeometry(0.038, NOTE_HEAD_LENGTH, 12);
    noteHeadGeo.rotateZ(-Math.PI / 2);
    noteHeadGeo.translate(noteShaftLen * 0.5, 0, 0);

    const ringGeo = new RingGeometry(0.03, 0.048, 20);
    this.sharedGeometries.push(planeGeo, edgeGeo, shaftGeo, headGeo, noteShaftGeo, noteHeadGeo, ringGeo);

    for (let i = 0; i < POOL_SIZE; i++) {
      const slotRoot = new Group();
      slotRoot.visible = false;

      const cutGroup = new Group();
      const planeMat = new MeshBasicMaterial({
        color: COLOR_BAD,
        transparent: true,
        opacity: 0.34,
        side: DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });
      const edgeMat = new LineBasicMaterial({
        color: COLOR_BAD,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        toneMapped: false,
      });
      const arrowMat = new MeshBasicMaterial({
        color: COLOR_BAD,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        toneMapped: false,
      });
      const ringMat = new MeshBasicMaterial({
        color: COLOR_WHITE,
        transparent: true,
        opacity: 0.92,
        side: DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });
      const noteMat = new MeshBasicMaterial({
        color: COLOR_NOTE_DIR,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
        toneMapped: false,
      });

      const planeMesh = new Mesh(planeGeo, planeMat);
      const edgeLines = new LineSegments(edgeGeo, edgeMat);
      const shaftMesh = new Mesh(shaftGeo, arrowMat);
      const headMesh = new Mesh(headGeo, arrowMat);
      const ringMesh = new Mesh(ringGeo, ringMat);
      ringMesh.position.z = 0.004;

      cutGroup.add(planeMesh, edgeLines, shaftMesh, headMesh, ringMesh);

      const noteGroup = new Group();
      const noteShaftMesh = new Mesh(noteShaftGeo, noteMat);
      const noteHeadMesh = new Mesh(noteHeadGeo, noteMat);
      noteGroup.add(noteShaftMesh, noteHeadMesh);
      noteGroup.visible = false;

      slotRoot.add(cutGroup, noteGroup);
      this.root.add(slotRoot);
      this.slots.push({
        root: slotRoot,
        cutGroup,
        planeMesh,
        edgeLines,
        shaftMesh,
        headMesh,
        ringMesh,
        noteGroup,
        planeMat,
        edgeMat,
        arrowMat,
        ringMat,
        noteMat,
      });
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.hideAll();
  }

  setItems(items: ReplayCutGuideItem[]) {
    this.items = items;
    if (items.length === 0) this.hideAll();
  }

  hideAll() {
    this.root.visible = false;
    for (const slot of this.slots) slot.root.visible = false;
  }

  update(replayTime: number, visible: boolean) {
    if (!visible || !this.enabled || this.items.length === 0) {
      this.hideAll();
      return;
    }

    let used = 0;
    for (let i = 0; i < this.items.length && used < POOL_SIZE; i++) {
      const item = this.items[i]!;
      const dt = replayTime - item.time;
      // Sword-drawn reveal: nothing appears before saber contact (dt < 0).
      if (dt < 0) continue;

      const holdDuration = item.selected ? 1.55 : 0.65;
      const fadeDuration = item.selected ? 0.45 : 0.25;
      const totalDuration = SWEEP_DURATION + holdDuration + fadeDuration;
      if (dt > totalDuration) continue;

      // Full crisp alpha immediately on contact; only fade out at the tail of the hold window.
      const fadeStart = SWEEP_DURATION + holdDuration;
      const alpha = dt <= fadeStart ? 1 : Math.max(0, 1 - (dt - fadeStart) / fadeDuration);
      if (alpha <= 0.01) continue;

      // Linear sweep from tail to tip as the saber passes through the block.
      const progress = Math.min(1, Math.max(0.04, dt / SWEEP_DURATION));

      // Unity left-handed (+X right, +Y up, +Z forward) -> Three.js (+X right, +Y up, -Z forward)
      this.dir.set(item.saberDirection.x, item.saberDirection.y, -item.saberDirection.z);
      if (this.dir.lengthSq() < 1e-6) continue;
      this.dir.normalize();

      this.normal.set(item.cutNormal.x, item.cutNormal.y, -item.cutNormal.z);
      if (this.normal.lengthSq() < 1e-6) {
        this.normal.set(0, 0, 1);
      } else {
        this.normal.normalize();
      }
      this.normal.addScaledVector(this.dir, -this.normal.dot(this.dir));
      if (this.normal.lengthSq() < 1e-6) {
        this.normal.set(Math.abs(this.dir.z) < 0.9 ? 0 : 1, 0, Math.abs(this.dir.z) < 0.9 ? 1 : 0);
        this.normal.addScaledVector(this.dir, -this.normal.dot(this.dir));
      }
      this.normal.normalize();
      this.side.crossVectors(this.normal, this.dir).normalize();

      this.pos.set(item.cutPoint.x, item.cutPoint.y, -item.cutPoint.z);
      this.basis.makeBasis(this.dir, this.side, this.normal);

      const slot = this.slots[used++]!;
      slot.root.visible = true;
      slot.root.position.copy(this.pos);
      const scale = item.selected ? 1.05 : 0.94;
      slot.root.scale.setScalar(scale);

      slot.cutGroup.quaternion.setFromRotationMatrix(this.basis);

      // Draw ribbon & arrow forward from tail (-SLICE_LENGTH / 2) along +X as progress grows 0 -> 1
      const tailX = -SLICE_LENGTH * 0.5;
      const drawnLen = SLICE_LENGTH * progress;
      slot.planeMesh.position.x = tailX;
      slot.planeMesh.scale.x = drawnLen;
      slot.edgeLines.position.x = tailX;
      slot.edgeLines.scale.x = drawnLen;

      const headLen = Math.min(HEAD_LENGTH, drawnLen * 0.45);
      const shaftLen = Math.max(0.001, drawnLen - headLen);
      slot.shaftMesh.position.x = tailX;
      slot.shaftMesh.scale.x = shaftLen;
      slot.headMesh.position.x = tailX + shaftLen;
      slot.headMesh.scale.set(headLen / HEAD_LENGTH, Math.min(1, progress * 2.2), Math.min(1, progress * 2.2));
      slot.ringMesh.visible = progress >= 0.45;

      const color = item.severity === 'bad' ? COLOR_BAD : item.severity === 'warn' ? COLOR_WARN : COLOR_GOOD;
      slot.planeMat.color.copy(color);
      slot.edgeMat.color.copy(color);
      slot.arrowMat.color.copy(color);

      slot.planeMat.opacity = (item.selected ? 0.34 : 0.24) * alpha;
      slot.edgeMat.opacity = 0.92 * alpha;
      slot.arrowMat.opacity = 0.96 * alpha;
      slot.ringMat.opacity = 0.9 * alpha;

      // Secondary grey arrow showing expected note cut direction (for non-dot notes)
      const nd = item.noteDirection;
      if (nd !== undefined && nd.x * nd.x + nd.y * nd.y + nd.z * nd.z > 1e-6) {
        this.noteDir.set(nd.x, nd.y, -nd.z).normalize();
        this.noteSide.crossVectors(this.noteNormal, this.noteDir);
        if (this.noteSide.lengthSq() < 1e-6) {
          this.noteSide.set(0, 1, 0);
        } else {
          this.noteSide.normalize();
        }
        this.basis.makeBasis(this.noteDir, this.noteSide, this.noteNormal);
        slot.noteGroup.visible = true;
        slot.noteGroup.position.set(0, 0, 0.025);
        slot.noteGroup.quaternion.setFromRotationMatrix(this.basis);
        slot.noteMat.opacity = 0.85 * alpha;
      } else {
        slot.noteGroup.visible = false;
      }
    }

    for (let i = used; i < POOL_SIZE; i++) {
      this.slots[i]!.root.visible = false;
    }
    this.root.visible = used > 0;
  }

  dispose() {
    for (const geo of this.sharedGeometries) geo.dispose();
    for (const slot of this.slots) {
      slot.planeMat.dispose();
      slot.edgeMat.dispose();
      slot.arrowMat.dispose();
      slot.ringMat.dispose();
      slot.noteMat.dispose();
    }
  }
}
