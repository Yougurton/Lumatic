// SPDX-License-Identifier: GPL-2.0-only
import type { Editor } from '../editor';
import { setSettings, settings } from '../ui/settings';

/**
 * "Send to Quest" (the desktop app): adb found or fetched, the headsets on the cable or Wi-Fi, and the
 * map saved and sent to SongCore's folder on the headset — so that the game shows the new version
 * without the level being deleted in it first (the game started again, or a folder of a new name and
 * "Refresh Songs"; see electron/quest.ts).
 */

interface QuestDevice {
  serial: string;
  state: string;
  model: string;
  wifi: boolean;
}

export interface QuestApi {
  findAdb(picked?: string): Promise<{ path: string; version: string } | null>;
  downloadAdb(): Promise<{ path: string; version: string } | null>;
  pickAdb(): Promise<{ path: string; version: string } | null>;
  devices(): Promise<QuestDevice[]>;
  connect(address: string): Promise<{ ok: boolean; text: string; address: string }>;
  disconnect(address: string): Promise<void>;
  enableWifi(serial: string): Promise<{ ok: boolean; text: string; address: string }>;
  discover(remembered: string[]): Promise<{ connected: string[]; tried: string[]; pairing: string[]; unpaired: string[]; failed: { address: string; text: string }[] }>;
  mdns(): Promise<{ type: 'connect' | 'pairing' | 'tcp'; name: string; address: string; port: number }[]>;
  pair(address: string, code: string): Promise<{ ok: boolean; text: string }>;
  upload(options: { serial: string; folder: string; name: string; target: 'wip' | 'custom'; mode: 'restart' | 'fresh' }, progress: (text: string) => void): Promise<{ remote: string; name: string; files: number }>;
}

const quest = () => (window.chroeditorNative as { quest?: QuestApi } | undefined)?.quest;

export const canSendToQuest = () => quest() !== undefined;

const message = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/u, '') : String(error));

export function questDialog(editor: Editor, save: () => Promise<void>) {
  const api = quest();
  if (api === undefined || editor.map === null) return;
  const shade = document.createElement('div');
  shade.className = 'ce-shade';
  const box = document.createElement('div');
  box.className = 'ce-dialog quest-dialog';
  box.innerHTML = `
    <div class="ce-dialog-title">Send to Quest</div>
    <div class="qd-section">
      <div class="qd-head">adb</div>
      <div data-id="adb" class="nm-dim">Looking for adb…</div>
      <div class="qd-row" data-id="adb-buttons" hidden>
        <button type="button" data-id="download" title="Download platform-tools from dl.google.com into Lumatic's folder">Download adb (Google)</button>
        <button type="button" data-id="pick">Choose adb…</button>
      </div>
    </div>
    <div class="qd-section">
      <div class="qd-head">Headset <button type="button" data-id="refresh" title="Refresh the list">⟳</button><button type="button" data-id="discover" title="Find the headset on the local network (adb over Wi‑Fi already on — by SideQuest, say) and connect">🔍 Find over Wi‑Fi</button><span class="nm-dim" data-id="discovering"></span></div>
      <div data-id="devices" class="qd-devices"></div>
      <div class="qd-row">
        <button type="button" data-id="wifi" title="The headset is on the cable: turn on Wi‑Fi debugging and connect without the cable">📶 Turn on Wi‑Fi</button>
        <input type="text" data-id="address" placeholder="The headset's IP, or IP:port">
        <button type="button" data-id="connect">Connect</button>
      </div>
      <details class="qd-pair">
        <summary>Pair with a code (wireless debugging, no cable)</summary>
        <div class="nm-dim qd-hint">In the headset's developer settings: \"Wireless debugging\" → \"Pair device with pairing code\". The address fills in by itself while that window is open in the headset (or type the address with its port from there) — enter the six-digit code.</div>
        <div class="qd-row">
          <input type="text" data-id="pair-address" placeholder="192.168.1.20:37123">
          <input type="text" data-id="pair-code" placeholder="code" class="qd-code">
          <button type="button" data-id="pair">Pair</button>
        </div>
      </details>
      <div class="nm-dim qd-hint">Wi‑Fi: if adb over Wi‑Fi is already on (say, by SideQuest), the headset is found by itself — "🔍 Find over Wi‑Fi". Otherwise connect the cable once and press "📶 Turn on Wi‑Fi" (it holds until the headset restarts), or pair by code. Cable: developer mode, "Allow" in the headset.</div>
    </div>
    <div class="qd-section">
      <div class="qd-head">Where and how</div>
      <label class="qd-line"><span>Folder in the game</span><select data-id="target"><option value="wip">Custom WIP Levels (drafts, no scores)</option><option value="custom">Custom Levels</option></select></label>
      <label class="qd-line"><span>For the game to see the new version</span><select data-id="mode"><option value="restart">Restart Beat Saber (reliable)</option><option value="fresh">No restart: a new folder, \"Refresh Songs\" in the game</option></select></label>
      <div class="nm-dim qd-hint" data-id="mode-hint"></div>
    </div>
    <div class="qd-log" data-id="log"></div>
    <div class="ce-dialog-buttons">
      <button type="button" data-id="close">Close</button>
      <span class="adjust-gap"></span>
      <button type="button" class="primary" data-id="send">📤 Save and send</button>
    </div>`;
  shade.append(box);
  document.body.append(shade);
  const el = <T extends HTMLElement>(id: string) => box.querySelector<T>(`[data-id="${id}"]`)!;
  const log = (text: string, kind: 'ok' | 'bad' | '' = '') => {
    const line = Object.assign(document.createElement('div'), { textContent: text });
    if (kind !== '') line.className = `qd-${kind}`;
    el('log').append(line);
    el('log').scrollTop = el('log').scrollHeight;
  };
  let picked = settings().questSerial;
  let list: QuestDevice[] = [];
  let busy = false;
  const target = el<HTMLSelectElement>('target');
  const mode = el<HTMLSelectElement>('mode');
  target.value = settings().questTarget;
  mode.value = settings().questMode;
  el<HTMLInputElement>('address').value = settings().questAddress;
  const modeHint = () => {
    el('mode-hint').textContent =
      mode.value === 'restart'
        ? 'The map is replaced in the same folder and the game starts again: SongCore reads levels only when it starts. The level is new at once, no need to delete it in the game.'
        : 'The map goes into a folder with a new name (the old one is deleted): "Refresh Songs" in the game loads it as a new level. The old copy stays in the list until the game restarts (it can\'t be played).';
  };
  modeHint();
  target.addEventListener('change', () => setSettings({ questTarget: target.value as 'wip' | 'custom' }));
  mode.addEventListener('change', () => {
    setSettings({ questMode: mode.value as 'restart' | 'fresh' });
    modeHint();
  });

  const ready = () => list.find((device) => device.serial === picked && device.state === 'device');
  const sync = () => {
    el<HTMLButtonElement>('send').disabled = busy || ready() === undefined;
    const usb = list.find((device) => device.serial === picked && !device.wifi && device.state === 'device');
    el<HTMLButtonElement>('wifi').disabled = busy || usb === undefined;
  };
  const drawDevices = () => {
    const holder = el('devices');
    holder.replaceChildren();
    if (list.length === 0) {
      holder.append(Object.assign(document.createElement('div'), { className: 'nm-dim', textContent: 'No headsets. Plug in the cable or enter the IP for Wi‑Fi.' }));
    }
    if (ready() === undefined) picked = list.find((device) => device.state === 'device')?.serial ?? picked;
    for (const device of list) {
      const row = document.createElement('label');
      row.className = 'qd-device';
      const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'qd-device', checked: device.serial === picked });
      radio.addEventListener('change', () => {
        picked = device.serial;
        setSettings({ questSerial: picked });
        sync();
      });
      const state = device.state === 'device' ? '' : device.state === 'unauthorized' ? ' — allow debugging in the headset' : ` — ${device.state}`;
      row.append(radio, `${device.wifi ? '📶' : '🔌'} ${device.model || 'Device'} `, Object.assign(document.createElement('span'), { className: 'nm-dim', textContent: `${device.serial}${state}` }));
      if (device.wifi) {
        const off = Object.assign(document.createElement('button'), { type: 'button', textContent: '✕', title: 'Disconnect' });
        off.addEventListener('click', (event) => {
          event.preventDefault();
          void api.disconnect(device.serial).then(refresh);
        });
        row.append(off);
      }
      holder.append(row);
    }
    sync();
  };
  const refresh = async () => {
    try {
      list = await api.devices();
    } catch (error) {
      list = [];
      log(message(error), 'bad');
    }
    drawDevices();
  };
  const showAdb = (found: { path: string; version: string } | null) => {
    el('adb').textContent = found === null ? 'adb not found. Download it (Google\'s platform-tools, ~7 MB) or choose your own — e.g. SideQuest\'s.' : `✓ ${found.version} — ${found.path}`;
    el('adb-buttons').hidden = found !== null;
    if (found !== null) {
      void refresh().then(() => {
        // (no headset seen: looked for on the network at once, as SideQuest does)
        if (!list.some((device) => device.state === 'device')) void look();
      });
    }
  };
  /** The network searched for headsets with adb over Wi-Fi on, and connected to. */
  const look = async () => {
    el('discovering').textContent = 'searching the network…';
    el<HTMLButtonElement>('discover').disabled = true;
    try {
      const result = await api.discover([settings().questAddress]);
      if (result.connected.length > 0) {
        log(`Found and connected: ${result.connected.join(', ')}`, 'ok');
        picked = result.connected[0]!;
        setSettings({ questAddress: picked.split(':')[0] ?? '' });
      } else if (result.unpaired.length > 0) {
        // (wireless debugging seen, but this computer isn't paired with it: SideQuest's own pairing is its own)
        log(`The headset (${result.unpaired.join(', ')}) was found but is not paired with Lumatic yet. In the headset open "Wireless debugging" → "Pair device with code" and enter the code below — this is a one-time step.`, 'bad');
        openPairing();
      } else if (!list.some((device) => device.state === 'device')) log('No headset with adb over Wi‑Fi found on the network. Turn on "Wireless debugging" in the headset, or connect with the cable and press "Turn on Wi‑Fi", or enter its IP.');
      if (result.pairing.length > 0) fillPairing(result.pairing[0]!);
    } catch (error) {
      log(message(error), 'bad');
    } finally {
      el('discovering').textContent = '';
      el<HTMLButtonElement>('discover').disabled = false;
    }
    await refresh();
  };
  el('discover').addEventListener('click', () => void look());
  // pairing: the headset's pairing address picked up while its pairing window is open
  const pairBox = box.querySelector<HTMLDetailsElement>('.qd-pair')!;
  const fillPairing = (address: string) => {
    const input = el<HTMLInputElement>('pair-address');
    if (input.value.trim() === address) return;
    input.value = address;
    log(`The pairing window on the headset: ${address} — enter the code`);
    el<HTMLInputElement>('pair-code').focus();
  };
  let watching = 0;
  const openPairing = () => {
    pairBox.open = true;
  };
  pairBox.addEventListener('toggle', () => {
    window.clearInterval(watching);
    if (!pairBox.open) return;
    const poll = () =>
      void api.mdns().then((services) => {
        const service = services.find((item) => item.type === 'pairing');
        if (service !== undefined) fillPairing(`${service.address}:${String(service.port)}`);
      }, () => undefined);
    poll();
    watching = window.setInterval(poll, 3000);
  });
  el('pair').addEventListener('click', () => {
    const address = el<HTMLInputElement>('pair-address').value.trim();
    const code = el<HTMLInputElement>('pair-code').value.trim();
    if (address === '' || code === '') return;
    log(`Pairing with ${address}…`);
    void api.pair(address, code).then(
      async (result) => {
        log(result.text, result.ok ? 'ok' : 'bad');
        if (result.ok) await look();
      },
      (error: unknown) => log(message(error), 'bad'),
    );
  });
  void api.findAdb(settings().adbPicked).then(showAdb, (error: unknown) => log(message(error), 'bad'));
  el('download').addEventListener('click', () => {
    el('adb').textContent = 'Downloading platform-tools…';
    void api.downloadAdb().then(showAdb, (error: unknown) => {
      el('adb').textContent = 'Download failed.';
      log(message(error), 'bad');
    });
  });
  el('pick').addEventListener('click', () =>
    void api.pickAdb().then((found) => {
      if (found === null) return;
      // (only an adb picked by hand is kept: otherwise SideQuest's is preferred, sharing its connections)
      setSettings({ adbPicked: found.path });
      showAdb(found);
    }),
  );
  el('refresh').addEventListener('click', () => void refresh());
  el('connect').addEventListener('click', () => {
    const address = el<HTMLInputElement>('address').value.trim();
    if (address === '') return;
    setSettings({ questAddress: address });
    log(`Connecting to ${address}…`);
    void api.connect(address).then(
      async (result) => {
        log(result.text, result.ok ? 'ok' : 'bad');
        if (result.ok) picked = result.address;
        await refresh();
      },
      (error: unknown) => log(message(error), 'bad'),
    );
  });
  el('wifi').addEventListener('click', () => {
    if (picked === '') return;
    log('Turning on Wi‑Fi debugging…');
    void api.enableWifi(picked).then(
      async (result) => {
        log(result.ok ? `Connected over Wi‑Fi: ${result.address}. The cable can be unplugged.` : result.text, result.ok ? 'ok' : 'bad');
        if (result.ok) {
          picked = result.address;
          setSettings({ questAddress: result.address, questSerial: result.address });
          el<HTMLInputElement>('address').value = result.address;
        }
        await refresh();
      },
      (error: unknown) => log(message(error), 'bad'),
    );
  });
  el('send').addEventListener('click', () => {
    const device = ready();
    const map = editor.map;
    if (device === undefined || map === null) return;
    busy = true;
    sync();
    void (async () => {
      try {
        if (editor.dirty) {
          log('Saving…');
          await save();
          if (editor.dirty) throw new Error('the map wasn\'t saved');
        }
        const folder = map.folder.name;
        const name = folder.split(/[\\/]/u).filter((part) => part !== '').pop() ?? 'Lumatic map';
        log(`Sending "${name}" to ${device.model || device.serial}…`);
        const result = await api.upload({ serial: device.serial, folder, name, target: target.value as 'wip' | 'custom', mode: mode.value as 'restart' | 'fresh' }, (text) => log(text));
        log(mode.value === 'restart' ? `✓ Done: ${String(result.files)} files. Beat Saber is restarting — the level will be in "${target.value === 'wip' ? 'Custom WIP Levels' : 'Custom Levels'}".` : `✓ Done: ${String(result.files)} files in "${result.name}". Press "Refresh Songs" in the game.`, 'ok');
        editor.setStatus('Map sent to Quest');
      } catch (error) {
        log(`Not sent: ${message(error)}`, 'bad');
      } finally {
        busy = false;
        sync();
      }
    })();
  });
  const close = () => {
    window.clearInterval(watching);
    shade.remove();
    window.removeEventListener('keydown', keys, true);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
  window.addEventListener('keydown', keys, true);
  el('close').addEventListener('click', close);
  sync();
}
