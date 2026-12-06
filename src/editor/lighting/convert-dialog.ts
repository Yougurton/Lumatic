// SPDX-License-Identifier: GPL-2.0-only
import { convertMap, mapVersion } from './convert';
import type { Editor } from '../editor';
import { safeName } from '../map/new-map';
import { createMapFolder } from '../platform';

/**
 * The map in the other format, as a copy in a new folder (the one open stays as it is): v3 → v4 or
 * v4 → v3. The copy is opened when it's made; what didn't go across is told.
 */
export async function convertMapFolder(editor: Editor, status: (text: string) => void): Promise<boolean> {
  const map = editor.map;
  const infoName = map?.folder.files.find((name) => name.toLowerCase() === 'info.dat');
  if (map === null || infoName === undefined) return false;
  const from = mapVersion(await map.folder.readText(infoName));
  const to = from === '4' ? '3' : '4';
  const note =
    to === '4'
      ? 'Chroma and Noodle support for v4 is incomplete, and Lumatic only saves v2/v3 for now: a v4 map can be viewed, but lights are better edited in v3.'
      : 'Lights and notes carry over completely; light group color transition curves (easing) become linear in v3.';
  if (!window.confirm(`Convert the map to format v${to}? A copy will be made in a new folder and this map will stay as it is.\n\n${note}`)) return false;
  if (editor.dirty) {
    if (!window.confirm('Save the changes first? Otherwise the copy gets the map as it is saved now.')) return false;
    await editor.save();
  }
  status('Reading the map…');
  const texts: Record<string, string> = {};
  for (const name of map.folder.files) if (/\.(dat|json)$/iu.test(name)) texts[name] = await map.folder.readText(name);
  const result = convertMap({ infoName, texts, song: editor.songSamples() }, to);
  const info = JSON.parse(texts[infoName]!) as { _songName?: string; song?: { title?: string } };
  const folder = await createMapFolder(safeName(`${info._songName ?? info.song?.title ?? 'Map'} (v${to})`));
  if (folder === null) return false;
  const skip = new Set(result.dropped);
  let done = 0;
  for (const name of map.folder.files) {
    if (skip.has(name) || result.files[name] !== undefined) continue;
    status(`Copying ${name}…`);
    if (texts[name] !== undefined) await folder.writeText(name, texts[name]);
    else await folder.writeBinary(name, await map.folder.readBinary(name));
    done++;
  }
  for (const [name, text] of Object.entries(result.files)) {
    status(`Writing ${name}…`);
    await folder.writeText(name, text);
    done++;
  }
  await folder.refresh();
  status('Opening the copy…');
  await editor.open(folder);
  editor.setStatus(`Map converted to v${to}: ${String(done)} files in ${folder.name}`);
  if (result.warnings.length > 0) window.alert(`Map converted to v${to}. What was not carried over:\n\n• ${result.warnings.slice(0, 20).join('\n• ')}${result.warnings.length > 20 ? `\n…and ${String(result.warnings.length - 20)} more` : ''}`);
  return true;
}
