const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const asar = require('@electron/asar');

const root = path.resolve(__dirname, '..');
const unpacked = path.join(root, 'release', 'win-unpacked');
const onlinePayload = path.join(root, 'release', 'online-payload');
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

function sameFile(baseDir, labelPrefix, relative, source) {
  const target = path.join(baseDir, relative);
  check(fs.existsSync(target), `Missing ${labelPrefix}${relative}`);
  if (fs.existsSync(target)) check(fs.readFileSync(target).equals(fs.readFileSync(path.join(root, source))), `${labelPrefix}${relative} differs from ${source}`);
}

function checkAsar(archive, label) {
  if (!fs.existsSync(archive)) return;
  const entries = asar.listPackage(archive).map((entry) => entry.replace(/\\/gu, '/'));
  check(!entries.some((entry) => entry.includes('node_modules')), `${label} must not contain node_modules`);
  check(!entries.some((entry) => entry.includes('@swc/helpers')), `${label} contains Apache-2.0 @swc/helpers`);
  check(!entries.some((entry) => /(?:^|\/)mp3\.wasm$/u.test(entry)), `${label} contains unused MP3/LAME WASM`);
  check(!entries.some((entry) => /\/dist\/(?:shows|screenshots|fonts)\//u.test(entry)), `${label} contains website-only media`);
  check(entries.some((entry) => /\/dist\/editor\.html$/u.test(entry)), `${label} is missing dist/editor.html`);
  check(entries.some((entry) => /\/dist-electron\/main\.cjs$/u.test(entry)), `${label} is missing dist-electron/main.cjs`);
}

for (const file of [
  'LICENSE.txt',
  'THIRD_PARTY_NOTICES.md',
  'AGENTS.md',
  'mcp/lumatic-mcp.mjs',
  'LICENSE.electron.txt',
  'LICENSES.chromium.html',
  'ffmpeg.dll',
  'resources/app.asar',
  'resources/game-environments.py',
  'resources/game-environment-materials.json',
]) {
  check(fs.existsSync(path.join(unpacked, file)), `Missing ${file}`);
}
sameFile(unpacked, '', 'LICENSE.txt', 'LICENSE');
sameFile(unpacked, '', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md');
sameFile(unpacked, '', 'AGENTS.md', 'docs/AGENTS.md');
sameFile(unpacked, '', 'mcp/lumatic-mcp.mjs', 'scripts/lumatic-mcp.mjs');
sameFile(unpacked, '', 'resources/game-environments.py', 'scripts/game-environments.py');
sameFile(unpacked, '', 'resources/game-environment-materials.json', 'scripts/game-environment-materials.json');
// (electron 45's npm package ships its own license as LICENSE instead of LICENSE.electron.txt;
//  the packaged app keeps the distribution zip's original name)
const electronLicenseSource = fs.existsSync(path.join(root, 'node_modules', 'electron', 'dist', 'LICENSE.electron.txt'))
  ? 'node_modules/electron/dist/LICENSE.electron.txt'
  : 'node_modules/electron/dist/LICENSE';
sameFile(unpacked, '', 'LICENSE.electron.txt', electronLicenseSource);
sameFile(unpacked, '', 'LICENSES.chromium.html', 'node_modules/electron/dist/LICENSES.chromium.html');

if (fs.existsSync(onlinePayload)) {
  const onlineArchive = path.join(onlinePayload, 'resources', 'app.asar');
  check(fs.existsSync(onlineArchive), 'Missing online-payload/resources/app.asar');
  sameFile(onlinePayload, 'online-payload/', 'LICENSE.txt', 'LICENSE');
  sameFile(onlinePayload, 'online-payload/', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md');
  sameFile(onlinePayload, 'online-payload/', 'AGENTS.md', 'docs/AGENTS.md');
  sameFile(onlinePayload, 'online-payload/', 'mcp/lumatic-mcp.mjs', 'scripts/lumatic-mcp.mjs');
  sameFile(onlinePayload, 'online-payload/', 'resources/game-environments.py', 'scripts/game-environments.py');
  sameFile(onlinePayload, 'online-payload/', 'resources/game-environment-materials.json', 'scripts/game-environment-materials.json');
  checkAsar(onlineArchive, 'online-payload/resources/app.asar');
}

checkAsar(path.join(unpacked, 'resources', 'app.asar'), 'app.asar');

function javascriptFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? javascriptFiles(file) : entry.isFile() && entry.name.endsWith('.js') ? [file] : [];
  });
}

const bundles = javascriptFiles(path.join(root, 'dist')).map((file) => fs.readFileSync(file, 'utf8'));
const mp3Signature = fs.readFileSync(path.join(root, 'node_modules/wasm-media-encoders/wasm/mp3.wasm')).toString('base64').slice(0, 240);
const oggSignature = fs.readFileSync(path.join(root, 'node_modules/wasm-media-encoders/wasm/ogg.wasm')).toString('base64').slice(0, 240);
check(!bundles.some((source) => source.includes(mp3Signature)), 'A renderer/worker bundle contains unused MP3/LAME WASM');
check(bundles.some((source) => source.includes(oggSignature)), 'Ogg Vorbis WASM was not found in the bundles');
check(!bundles.some((source) => source.includes('@swc/helpers')), 'A bundle contains @swc/helpers imports');

const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
const electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;
for (const required of [
  'https://github.com/Yougurton/Lumatic',
  `https://github.com/electron/electron/tree/v${electronVersion}`,
  'bada45718453ac27b56773ae663f7e65112f6a6e',
  '0657aee69dec8508a0011f47f3b69d7538e9d262',
]) {
  check(notices.includes(required), `THIRD_PARTY_NOTICES.md is missing ${required}`);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePngPixels(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error(`Not a PNG file: ${filePath}`);
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];
  for (let offset = 8; offset + 12 <= buf.length;) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, interlace=${interlace}) in ${filePath}`);
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error(`Unsupported PNG colorType=${colorType} in ${filePath}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + i];
      const a = i >= channels ? pixels[outStart + i - channels] : 0;
      const b = y > 0 ? pixels[outStart - stride + i] : 0;
      const c = y > 0 && i >= channels ? pixels[outStart - stride + i - channels] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      pixels[outStart + i] = val;
    }
  }

  const count = width * height;
  const rgba = Buffer.alloc(count * 4);
  const rgb = Buffer.alloc(count * 3);
  const l = Buffer.alloc(count);
  for (let i = 0; i < count; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    if (colorType === 6) {
      r = pixels[i * 4];
      g = pixels[i * 4 + 1];
      b = pixels[i * 4 + 2];
      a = pixels[i * 4 + 3];
    } else if (colorType === 2) {
      r = pixels[i * 3];
      g = pixels[i * 3 + 1];
      b = pixels[i * 3 + 2];
    } else if (colorType === 0) {
      r = g = b = pixels[i];
    } else if (colorType === 4) {
      r = g = b = pixels[i * 2];
      a = pixels[i * 2 + 1];
    } else if (colorType === 3 && palette) {
      const idx = pixels[i];
      r = palette[idx * 3] ?? 0;
      g = palette[idx * 3 + 1] ?? 0;
      b = palette[idx * 3 + 2] ?? 0;
      a = trns && idx < trns.length ? trns[idx] : 255;
    }
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    l[i] = Math.floor((r * 299 + g * 587 + b * 114 + 500) / 1000);
  }
  return { RGBA: rgba, RGB: rgb, L: l };
}

const texturesDir = path.join(root, 'public', 'environments', 'textures');
for (const entry of fs.readdirSync(texturesDir)) {
  const match = /^game-([0-9a-f]{8,40})\.png$/iu.exec(entry);
  if (!match) continue;
  const expectedDigest = match[1].toLowerCase();
  const modes = decodePngPixels(path.join(texturesDir, entry));
  for (const [mode, bytes] of Object.entries(modes)) {
    const actualDigest = crypto.createHash('sha1').update(bytes).digest('hex').slice(0, expectedDigest.length);
    check(actualDigest !== expectedDigest, `Texture ${entry} matches original game pixel SHA1 (${mode}: ${actualDigest})`);
  }
}

if (failures.length) {
  console.error(`Distribution verification failed (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('Distribution verification passed: notices present; app.asar has no node_modules, Apache SWC helpers or MP3/LAME; only Ogg WASM is bundled; no game texture digests matched.');
}
