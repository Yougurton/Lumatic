// SPDX-License-Identifier: GPL-2.0-only
import { boxGroupRows, readBoxGroups, type BoxGroupBlock, type BoxGroupRow } from './box-groups';
import type { BoxGroupSource } from './box-group-lanes';
import { readEditableBoxGroups, type GlsBaseSnapshot, type GlsDeltaState } from './gls-document';
import { resolveEnvironmentGroups, type GroupCapableEnvironmentData, type LightGroupDescription } from './gls-environment';
import type { Preview } from '../preview/preview';

/**
 * What the timeline shows of the map's own light groups: the 3D view's parsed event box groups on
 * the environment's groups' rows. Made again only when the view's groups or environment change.
 */

export class PreviewBoxGroups implements BoxGroupSource {
  private cache: { version: number; blocks: BoxGroupBlock[]; rows: BoxGroupRow[]; groups: LightGroupDescription[] } | null = null;
  private pickedId: string | null = null;
  /** Set by the timeline: a block picked (or let go) — the properties panel follows it. */
  onPick: ((id: string | null) => void) | null = null;

  constructor(
    private readonly preview: Preview,
    private readonly seek: (beat: number) => void,
    private readonly editableSource?: () => { base: GlsBaseSnapshot | null; delta: GlsDeltaState; chromaGls: boolean },
  ) {}

  private made() {
    const version = this.preview.boxGroupsVersion;
    if (this.cache?.version === version) return this.cache;
    // (the environment's data is not there until it has loaded: the groups are then only the map's)
    const environment = this.preview.environmentData() as unknown as GroupCapableEnvironmentData | null | undefined;
    const groups = resolveEnvironmentGroups(environment);
    const editable = this.editableSource?.();
    let blocks: BoxGroupBlock[];
    if (editable !== undefined && editable.base !== null) {
      blocks = readEditableBoxGroups(editable.base, editable.delta, groups, editable.chromaGls);
    } else {
      const set = this.preview.boxGroupsSet();
      blocks = set === null ? [] : readBoxGroups(set, groups);
    }
    this.cache = { version, blocks, rows: boxGroupRows(blocks, groups), groups };
    return this.cache;
  }

  /** The environment's resolved GLS light group descriptions (name, element count, capabilities). */
  groups(): LightGroupDescription[] {
    return this.made().groups;
  }

  /** The blocks, in time (for the properties and the checks). */
  blocks() {
    return this.made().blocks;
  }

  rows() {
    return this.made().rows;
  }

  version() {
    return this.preview.boxGroupsVersion;
  }

  picked() {
    return this.pickedId;
  }

  pick(id: string | null, beat: number | null) {
    this.pickedId = id;
    if (beat !== null) this.seek(beat);
    this.onPick?.(id);
  }
}
