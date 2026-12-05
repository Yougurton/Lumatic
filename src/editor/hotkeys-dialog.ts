// SPDX-License-Identifier: GPL-2.0-only
import { ACTIONS, bindings, comboOf, keyLabel, setBindings } from './hotkeys';

/**
 * "Keys": every action with its keys; a key clicked waits for the new one, "+" adds one more, "×"
 * takes it off. A key another action had moves over to this one (that one is told).
 */
export function hotkeysDialog(): Promise<void> {
  const keys = bindings();
  return new Promise((resolve) => {
    const shade = document.createElement('div');
    shade.className = 'ce-shade';
    const box = document.createElement('div');
    box.className = 'ce-dialog keys-dialog';
    box.innerHTML = `
      <div class="ce-dialog-title">Hotkeys</div>
      <div class="nm-dim">Click a key, then press the new one (Esc — cancel). Keys marked ◆ are as in ChroMapper. Keys are by their place on the keyboard; the layout doesn't matter.</div>
      <div class="keys-list" data-id="list"></div>
      <div class="nm-dim" data-id="status"></div>
      <div class="ce-dialog-buttons"><button type="button" data-id="reset">Back to defaults</button><span class="adjust-gap"></span><button type="button" data-id="cancel">Cancel</button><button type="button" class="primary" data-id="save">Save</button></div>`;
    shade.append(box);
    document.body.append(shade);
    const el = <T extends HTMLElement>(id: string) => box.querySelector<T>(`[data-id="${id}"]`)!;
    const status = el<HTMLElement>('status');
    /** Waiting for a key: for which action, in place of which key (null: an added one). */
    let waiting: { id: string; old: string | null } | null = null;

    const render = () => {
      const list = el<HTMLElement>('list');
      list.replaceChildren();
      let group = '';
      for (const action of ACTIONS) {
        if (action.group !== group) {
          group = action.group;
          list.append(Object.assign(document.createElement('div'), { className: 'keys-group', textContent: group }));
        }
        const row = document.createElement('div');
        row.className = 'keys-row';
        row.append(Object.assign(document.createElement('span'), { className: 'keys-name', textContent: `${action.label}${action.chromapper === true ? ' ◆' : ''}` }));
        const chips = document.createElement('span');
        chips.className = 'keys-chips';
        for (const combo of keys[action.id] ?? []) {
          const chip = document.createElement('span');
          chip.className = 'keys-chip';
          const name = document.createElement('button');
          name.type = 'button';
          const listening = waiting?.id === action.id && waiting.old === combo;
          name.textContent = listening ? 'Press a key…' : keyLabel(combo);
          name.classList.toggle('active', listening);
          name.addEventListener('click', () => {
            waiting = { id: action.id, old: combo };
            render();
          });
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'keys-remove';
          remove.textContent = '×';
          remove.title = 'Remove this key';
          remove.addEventListener('click', () => {
            keys[action.id] = (keys[action.id] ?? []).filter((item) => item !== combo);
            render();
          });
          chip.append(name, remove);
          chips.append(chip);
        }
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'keys-add';
        const adding = waiting?.id === action.id && waiting.old === null;
        add.textContent = adding ? 'Press a key…' : '+';
        add.classList.toggle('active', adding);
        add.title = 'Add a key';
        add.addEventListener('click', () => {
          waiting = { id: action.id, old: null };
          render();
        });
        chips.append(add);
        row.append(chips);
        list.append(row);
      }
    };

    const listen = (event: KeyboardEvent) => {
      if (waiting === null) {
        if (event.key === 'Escape') {
          event.stopPropagation();
          finish();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') {
        waiting = null;
        render();
        return;
      }
      const combo = comboOf(event);
      if (combo === null) return;
      const { id, old } = waiting;
      // (a key some other action had — on the same side of the editor: it is this one's now)
      const side = ACTIONS.find((action) => action.id === id)?.tab;
      for (const action of ACTIONS) {
        if (action.id === id || !(keys[action.id] ?? []).includes(combo)) continue;
        if (side !== undefined && action.tab !== undefined && action.tab !== side) continue;
        keys[action.id] = keys[action.id]!.filter((item) => item !== combo);
        status.textContent = `${keyLabel(combo)} is no longer "${action.label}"`;
      }
      const own = (keys[id] ?? []).filter((item) => item !== combo);
      if (old === null) own.push(combo);
      else own.splice(Math.max(0, (keys[id] ?? []).indexOf(old)), 0, combo);
      keys[id] = own.filter((item) => item !== old || old === combo);
      waiting = null;
      render();
    };
    window.addEventListener('keydown', listen, true);
    const finish = () => {
      window.removeEventListener('keydown', listen, true);
      shade.remove();
      resolve();
    };
    el('cancel').addEventListener('click', finish);
    el('save').addEventListener('click', () => {
      setBindings(keys);
      finish();
    });
    el('reset').addEventListener('click', () => {
      for (const action of ACTIONS) keys[action.id] = [...action.keys];
      status.textContent = 'All keys back to defaults (save to keep)';
      render();
    });
    render();
  });
}
