// SPDX-License-Identifier: GPL-2.0-only
import { drum } from './grids';
import { tr } from '../i18n';

export interface LayerDrumSpec {
  /** Stable key distinguishing Lights vs Scene layer drum for wheel-active state. */
  key: string;
  /** Existing sorted layer numbers (e.g. [0, 1, 2]). */
  layers: readonly number[];
  /** Currently focused layer number, or null for "All". */
  active: number | null;
  /** Called when the user picks "All" (null) or a specific layer number. */
  onSelect: (layer: number | null) => void;
  /** Called when the user picks "+" to create a new layer. */
  onCreate: () => void;
}

/**
 * Compact horizontal drum for layer focus:
 * [All] | [0] | [1] | ... | [N] | [+]
 * - "All": shows all layers together (standard stacked display).
 * - Specific layer: focuses that layer at full row height and dims all other layers.
 * - "+": creates a new layer above the highest existing layer and switches to it.
 */
export function layerDrum(spec: LayerDrumSpec): HTMLElement {
  const { layers, active } = spec;
  const count = layers.length + 2; // 0 = All, 1..layers.length = layer values, last = '+'
  const initial = active === null ? 0 : Math.max(0, layers.indexOf(active) + 1);
  const el = drum({
    key: `layer:${spec.key}:${layers.join(',')}`,
    count,
    initial,
    label: (index) => {
      if (index === 0) return tr('All');
      if (index === count - 1) return '＋';
      return String(layers[index - 1]!);
    },
    change: (index) => {
      if (index === 0) spec.onSelect(null);
      else if (index === count - 1) spec.onCreate();
      else {
        const next = layers[index - 1];
        if (next !== undefined) spec.onSelect(next);
      }
    },
  });
  el.classList.add('layer-drum');
  el.title = tr('Layer filter: “All” shows all layers; pick a number to focus one layer at full row height (others dimmed); “＋” creates a new layer');
  return el;
}
