// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { environmentGallery } from './environment-gallery';
import { environmentParts, findPreset, fitsV2, modsFragment, ringSystemParts, type EnvironmentMods, type RingLook } from './environment-mods';
import { difficultyFile, difficultyVersion } from '../map/map-io';
import { STANDARD_ENVIRONMENTS } from '../map/new-map';
import { tr } from '../i18n';

/**
 * "Environment": a ready-made environment for the map (MadChase's, Phøenix's, Lonely's), or the environment as it is
 * with parts taken away and its rings and their lights made bigger. Applying saves the map and opens
 * it again (the 3D view and the lights as they then are). While it's open it stands off the 3D view,
 * every lamp lit white, and the parts ticked off are taken away there at once (tried, not saved).
 */
export async function environmentDialog(editor: Editor): Promise<void> {
  const map = editor.map;
  const row = editor.row;
  const project = editor.project;
  if (map === null || row === null || project === null) return;
  const file = difficultyFile(row);
  const version = difficultyVersion(await map.folder.readText(file));
  const mods: EnvironmentMods = structuredClone(project.environmentMods ?? {});
  const source = await editor.environmentSource().catch(() => null);
  const environment = row.environmentId ?? 'DefaultEnvironment';

  return new Promise((resolve) => {
    const shade = document.createElement('div');
    shade.className = 'ce-shade env-shade';
    const box = document.createElement('div');
    box.className = 'ce-dialog env-dialog';
    // (off the 3D view: under it, or beside it — where there's room)
    const view = document.getElementById('preview-wrap')?.getBoundingClientRect();
    if (view !== undefined && view.width > 0) {
      const below = window.innerHeight - view.bottom;
      const right = window.innerWidth - view.right;
      const left = view.left;
      box.classList.add('env-docked');
      if (below >= 300) Object.assign(box.style, { top: `${String(view.bottom + 6)}px`, left: '8px', width: `${String(Math.min(900, window.innerWidth - 16))}px`, maxHeight: `${String(below - 14)}px` });
      else if (right >= 380 || left >= 380) Object.assign(box.style, { top: '8px', [right >= left ? 'right' : 'left']: '8px', width: `${String(Math.min(900, Math.max(right, left) - 14))}px`, maxHeight: `${String(window.innerHeight - 16)}px` });
      else box.classList.remove('env-docked');
    }
    box.innerHTML = `
      <div class="ce-dialog-title">Map environment</div>
      <div class="env-tabs"><button type="button" data-tab="presets">Environments</button><button type="button" data-tab="parts">Parts and rings</button></div>
      <div class="env-page" data-page="presets"></div>
      <div class="env-page" data-page="parts"></div>
      <div class="nm-status" data-id="status"></div>
      <div class="ce-dialog-buttons"><button type="button" data-id="render-toggle" title="Switch between uniform Workbench lighting and full map Render preview"></button><button type="button" data-id="light-events-toggle" title="Show map light events on top of Workbench lighting (when off, all lamps stay at 20%)"></button><span class="adjust-gap"></span><button type="button" data-id="close">Close</button><button type="button" class="primary" data-id="apply">Apply</button></div>`;
    shade.append(box);
    document.body.append(shade);
    const el = <T extends HTMLElement>(selector: string) => box.querySelector<T>(selector)!;
    const status = el<HTMLElement>('[data-id="status"]');
    const renderToggle = el<HTMLButtonElement>('[data-id="render-toggle"]');
    const lightEventsToggle = el<HTMLButtonElement>('[data-id="light-events-toggle"]');
    let busy = false;
    editor.envDialogOpen = true;
    editor.rebuildPreview(true);
    const syncRenderToggle = () => {
      const rendered = !editor.workbenchMode;
      renderToggle.classList.toggle('active', rendered);
      renderToggle.textContent = tr(rendered ? '✨ Render preview' : '🧊 Workbench');
      lightEventsToggle.hidden = rendered;
      lightEventsToggle.classList.toggle('active', editor.workbenchLightEvents);
      lightEventsToggle.textContent = tr('💡 Light events');
    };
    syncRenderToggle();
    renderToggle.addEventListener('click', () => {
      editor.setScenePreviewRender(editor.workbenchMode);
      syncRenderToggle();
    });
    lightEventsToggle.addEventListener('click', () => {
      editor.setWorkbenchLightEvents(!editor.workbenchLightEvents);
      syncRenderToggle();
    });
    const offEditor = editor.onChange(syncRenderToggle);
    let applied = false;
    const finish = () => {
      offEditor();
      shade.remove();
      window.removeEventListener('keydown', escape, true);
      if (previewTimer !== null) window.clearTimeout(previewTimer);
      editor.envDialogOpen = false;
      // (not applied: the map's own again — with the scene's changes not saved yet, if there are any)
      if (!applied) void editor.previewEnvironmentMods((editor.project?.environmentMods?.scene ?? []).length > 0 ? (editor.project?.environmentMods ?? null) : null);
      editor.rebuildPreview(true);
      resolve();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    window.addEventListener('keydown', escape, true);
    // the changes tried in the 3D view a moment after each one
    let previewTimer: number | null = null;
    const tryOut = () => {
      if (previewTimer !== null) window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => {
        previewTimer = null;
        void editor.previewEnvironmentMods(currentMods()).catch((error: unknown) => console.error('[lumatic] environment preview failed', error));
      }, 120);
    };
    el('[data-id="close"]').addEventListener('click', () => {
      if (!busy) finish();
    });

    const apply = async (next: EnvironmentMods, nextEnvironment?: string) => {
      if (busy) return;
      busy = true;
      status.textContent = 'Saving the map and opening it again…';
      try {
        applied = true;
        await editor.setEnvironmentMods(next, nextEnvironment);
        editor.setStatus('Map environment changed');
        finish();
      } catch (error) {
        console.error(error);
        status.textContent = `Failed: ${error instanceof Error ? error.message : String(error)}`;
        applied = false;
        busy = false;
      }
    };

    // ----- ready-made environments
    const presets = el<HTMLElement>('[data-page="presets"]');
    const note = document.createElement('div');
    note.className = 'nm-dim env-note';
    note.textContent = 'Game environments change the map\'s environment (Info.dat). Ready-made ones are a whole environment from Chroma (some also need Noodle Extensions): the map will require them. The map\'s environment changes to the one it is built on. Light numbers (light IDs) are in each one\'s description.';
    presets.append(note);
    presets.append(
      environmentGallery({
        mode: 'apply',
        current: { environment, preset: mods.preset },
        standard: STANDARD_ENVIRONMENTS,
        version,
        choose: (choice) => {
          const preset = findPreset(choice.preset);
          if (preset === undefined && choice.environment !== environment) {
            // another of the game's environments: the parts taken away and the rings changed were this one's
            const current = findPreset(mods.preset);
            const off = current !== undefined ? ` The environment "${current.name}" will be removed.` : (mods.hidden ?? []).length > 0 || Object.keys(mods.rings ?? {}).length > 0 ? ' Removed parts and ring settings will be reset.' : '';
            if (window.confirm(`Change the map's environment to ${choice.environment}?${off} The map will be saved.`)) void apply({ ...mods, preset: undefined, hidden: [], rings: {} }, choice.environment);
            return;
          }
          if (preset === undefined) {
            const current = findPreset(mods.preset);
            if (window.confirm(`Remove the environment "${current?.name ?? ''}"? The map will be saved.`)) void apply({ ...mods, preset: undefined });
            return;
          }
          const change = preset.environment !== environment ? ` The map's environment will change to ${preset.environment}.` : '';
          if (window.confirm(`Apply the environment "${preset.name}" (by ${preset.author})?${change} The map will be saved.`)) void apply({ ...mods, preset: preset.id }, preset.environment);
        },
      }),
    );

    // ----- parts and rings
    const parts = el<HTMLElement>('[data-page="parts"]');
    const hidden = new Set(mods.hidden ?? []);
    const rings: Record<string, RingLook> = structuredClone(mods.rings ?? {});
    /** The changes as they're set now. */
    function currentMods(): EnvironmentMods {
      const cleaned: Record<string, RingLook> = {};
      for (const [ring, look] of Object.entries(rings)) {
        const kept = Object.fromEntries(Object.entries(look).filter(([, value]) => (typeof value === 'number' ? Math.abs(value - 1) > 1e-6 : value === true))) as RingLook;
        if (Object.keys(kept).length > 0) cleaned[ring] = kept;
      }
      return { ...mods, hidden: [...hidden], rings: cleaned };
    }
    if (source === null) parts.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: 'Couldn\'t load the environment data.' }));
    else {
      parts.append(Object.assign(document.createElement('div'), { className: 'nm-dim env-note', textContent: `${environment}: the checked parts are removed from the environment (Chroma). It works for every player with Chroma and does not depend on the game's version.` }));
      const list = document.createElement('div');
      list.className = 'env-parts';
      for (const part of environmentParts(source)) {
        const label = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = hidden.has(part.name);
        check.addEventListener('change', () => {
          if (check.checked) hidden.add(part.name);
          else hidden.delete(part.name);
          tryOut();
        });
        label.append(check, ` Remove ${part.name}${part.count > 1 ? ` ×${String(part.count)}` : ''}${part.lights ? ' 💡' : ''}`);
        label.title = part.lights ? 'This part has lights — removing it removes them too' : '';
        list.append(label);
      }
      parts.append(list);
      const systems = ringSystemParts(source);
      if (systems.length > 0) {
        parts.append(Object.assign(document.createElement('div'), { className: 'env-subtitle', textContent: 'Rings' }));
        for (const system of systems) {
          const look = (rings[system.ring] ??= {});
          const line = document.createElement('div');
          line.className = 'env-ring';
          line.append(Object.assign(document.createElement('span'), { className: 'env-ring-name', textContent: `${system.ring.replace(/\(Clone\)$/u, '')} ×${String(system.count)}` }));
          const field = (label: string, key: 'size' | 'thickness' | 'length', title: string, enabled = true) => {
            const wrap = document.createElement('label');
            wrap.title = title;
            const input = document.createElement('input');
            input.type = 'number';
            input.step = '0.1';
            input.min = '0.1';
            input.value = String(look[key] ?? 1);
            input.disabled = !enabled;
            input.addEventListener('change', () => {
              const value = Number(input.value);
              if (Number.isFinite(value) && value > 0) look[key] = value;
              tryOut();
            });
            wrap.append(label, input);
            return wrap;
          };
          line.append(
            field('Size ×', 'size', 'How many times bigger the rings themselves are'),
            field('Thicker light ×', 'thickness', system.lights.length > 0 ? 'How many times thicker the rings\' glowing tubes are' : 'These rings have no glowing tubes', system.lights.length > 0),
            field('Longer light ×', 'length', system.lights.length > 0 ? 'How many times longer the rings\' glowing tubes are' : 'These rings have no glowing tubes', system.lights.length > 0),
          );
          parts.append(line);
        }
      }
    }

    el('[data-id="apply"]').addEventListener('click', () => {
      const next = currentMods();
      if (version === '2' && !fitsV2(modsFragment(next, source))) status.textContent = 'Some of the changes don\'t fit a v2 map and won\'t be written.';
      void apply(next);
    });

    // tabs
    const show = (tab: string) => {
      box.querySelectorAll<HTMLElement>('[data-page]').forEach((page) => (page.hidden = page.dataset.page !== tab));
      box.querySelectorAll<HTMLElement>('[data-tab]').forEach((button) => button.classList.toggle('active', button.dataset.tab === tab));
      el<HTMLButtonElement>('[data-id="apply"]').hidden = tab !== 'parts';
    };
    box.querySelectorAll<HTMLElement>('[data-tab]').forEach((button) => button.addEventListener('click', () => show(button.dataset.tab!)));
    show(mods.preset !== undefined || (mods.hidden ?? []).length > 0 || Object.keys(mods.rings ?? {}).length > 0 ? (mods.preset !== undefined ? 'presets' : 'parts') : 'presets');
  });
}
