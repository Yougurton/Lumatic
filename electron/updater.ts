// SPDX-License-Identifier: GPL-2.0-only
import { app, net } from 'electron';
import { execFile } from 'node:child_process';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Updates from the project's GitHub releases: the newest release's version and what's new in it (its
 * description), its Windows zip downloaded, and — once the app is closed — put in place of the app's
 * files by a small PowerShell script, the app started again.
 */

/** Where the releases are (a public repository: the app asks without a sign-in). */
export const UPDATE_REPO = 'Yougurton/Lumatic';

export interface UpdateInfo {
  /** The app's own version. */
  current: string;
  /** The newest release's version (null: no release at all). */
  latest: string | null;
  newer: boolean;
  /** What's new (the release's description, Markdown). */
  notes: string;
  /** The release's page. */
  page: string;
  /** The zip for Windows in it (null: none). */
  asset: { url: string; size: number; name: string } | null;
}

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

function parseVersion(value: string) {
  const clean = value.trim().replace(/^v/iu, '').split('+', 1)[0] ?? '';
  const dash = clean.indexOf('-');
  const coreText = dash < 0 ? clean : clean.slice(0, dash);
  const preText = dash < 0 ? '' : clean.slice(dash + 1);
  const core = coreText.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const pre = preText === '' ? [] : preText.split('.');
  return { core, pre };
}

/** Whether version `a` is later than `b` (SemVer 2.0.0: 1.2.10 > 1.2.9, 0.2.0 > 0.2.0-beta). */
export function laterThan(a: string, b: string): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let k = 0; k < Math.max(x.core.length, y.core.length); k++) {
    const diff = (x.core[k] ?? 0) - (y.core[k] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  if (x.pre.length === 0 && y.pre.length === 0) return false;
  if (x.pre.length === 0) return true;
  if (y.pre.length === 0) return false;
  for (let k = 0; k < Math.max(x.pre.length, y.pre.length); k++) {
    const left = x.pre[k];
    const right = y.pre[k];
    if (left === undefined) return false;
    if (right === undefined) return true;
    if (left === right) continue;
    const leftNum = /^\d+$/u.test(left);
    const rightNum = /^\d+$/u.test(right);
    if (leftNum && rightNum) return Number(left) > Number(right);
    if (leftNum !== rightNum) return !leftNum;
    return left > right;
  }
  return false;
}

/**
 * Picks the best Windows update archive from GitHub release assets:
 * prefers a full versioned Windows zip (includes Electron runtime) when present, and falls back
 * to the app-only payload zip (`Lumatic-win-x64.zip`) that updates `resources/app.asar` in place.
 */
export function pickUpdateAsset(assets: readonly ReleaseAsset[]): ReleaseAsset | undefined {
  const zips = assets.filter((asset) => /\.zip$/iu.test(asset.name) && !/-source\.zip$/iu.test(asset.name));
  const fullWinZip = zips.find((asset) => /win/iu.test(asset.name) && !/^lumatic-win-x64\.zip$/iu.test(asset.name));
  if (fullWinZip !== undefined) return fullWinZip;
  return zips.find((asset) => /^lumatic-win-x64\.zip$/iu.test(asset.name));
}

export async function checkForUpdate(): Promise<UpdateInfo> {
  const current = app.getVersion();
  const response = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Lumatic' } });
  if (response.status === 404) return { current, latest: null, newer: false, notes: '', page: `https://github.com/${UPDATE_REPO}/releases`, asset: null };
  if (!response.ok) throw new Error(`GitHub: ${String(response.status)}`);
  const release = (await response.json()) as { tag_name?: string; name?: string; body?: string; html_url?: string; assets?: ReleaseAsset[] };
  const latest = (release.tag_name ?? release.name ?? '').replace(/^v/iu, '');
  const zip = pickUpdateAsset(release.assets ?? []);
  return {
    current,
    latest,
    newer: latest !== '' && laterThan(latest, current),
    notes: release.body ?? '',
    page: release.html_url ?? `https://github.com/${UPDATE_REPO}/releases`,
    asset: zip === undefined ? null : { url: zip.browser_download_url, size: zip.size, name: zip.name },
  };
}

const updateFolder = () => path.join(app.getPath('temp'), 'lumatic-update');

/** The release's zip downloaded (`progress`: 0…1). Where it is. */
export async function downloadUpdate(url: string, size: number, progress: (done: number) => void): Promise<string> {
  const folder = updateFolder();
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, 'update.zip');
  const response = await net.fetch(url, { headers: { 'User-Agent': 'Lumatic' } });
  if (!response.ok || response.body === null) throw new Error(`download: ${String(response.status)}`);
  const total = Number(response.headers.get('content-length')) || size || 1;
  const out = createWriteStream(file);
  const reader = response.body.getReader();
  let done = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    done += chunk.value.byteLength;
    if (!out.write(chunk.value)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
    progress(Math.min(1, done / total));
  }
  await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
  return file;
}

/** Whether this app can put an update in place itself (the Windows app, not run from the sources). */
export const canInstall = () => process.platform === 'win32' && app.isPackaged;

async function isWritableDir(dir: string): Promise<boolean> {
  const probe = path.join(dir, `.lumatic-write-test-${String(process.pid)}`);
  try {
    await fs.writeFile(probe, '', 'utf8');
    await fs.unlink(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * The downloaded zip put in place of the app's files once the app has closed, the app started again:
 * a PowerShell script waits for this process to end, unpacks the zip and copies it over the app's
 * folder (files only added and replaced — nothing of the user's deleted). Elevates via UAC when
 * installed in a protected folder such as Program Files. The app quits after.
 */
export async function installUpdate(zip: string): Promise<void> {
  if (!canInstall()) throw new Error('not the Windows app');
  const appDir = path.dirname(process.execPath);
  const exe = path.basename(process.execPath);
  const exePath = path.join(appDir, exe);
  const unpacked = path.join(updateFolder(), 'unpacked');
  const logFile = path.join(updateFolder(), 'update.log');
  const needsElevation = !(await isWritableDir(appDir));
  const quote = (value: string) => `'${value.replace(/'/gu, "''")}'`;
  const quoteArg = (value: string) => quote(`"${value.replace(/"/gu, '\\"')}"`);
  const relaunchLine = needsElevation
    ? `Start-Process -FilePath 'explorer.exe' -ArgumentList ${quoteArg(exePath)}`
    : `Start-Process -FilePath ${quote(exePath)}`;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$logFile = ${quote(logFile)}`,
    'try {',
    `  try { Wait-Process -Id ${String(process.pid)} -Timeout 60 -ErrorAction SilentlyContinue } catch {}`,
    `  if (Test-Path -LiteralPath ${quote(unpacked)}) { Remove-Item -LiteralPath ${quote(unpacked)} -Recurse -Force }`,
    '  Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `  [System.IO.Compression.ZipFile]::ExtractToDirectory(${quote(zip)}, ${quote(unpacked)})`,
    '  # (a zip with the app in a folder of its own: that folder)',
    `  $from = ${quote(unpacked)}`,
    '  $inner = @(Get-ChildItem -LiteralPath $from)',
    '  if ($inner.Count -eq 1 -and $inner[0].PSIsContainer) { $from = $inner[0].FullName }',
    `  $hasAsar = Test-Path -LiteralPath (Join-Path $from 'resources\\app.asar')`,
    `  $hasExe = Test-Path -LiteralPath (Join-Path $from ${quote(exe)})`,
    "  if (-not $hasAsar -and -not $hasExe) { throw 'Downloaded archive does not contain Lumatic application files.' }",
    `  $roboOut = & robocopy $from ${quote(appDir)} /E /R:5 /W:1 /NFL /NDL /NJH /NJS /NP 2>&1`,
    '  if ($LASTEXITCODE -ge 8) { throw "Could not copy update files (robocopy exit code $LASTEXITCODE): $($roboOut -join [Environment]::NewLine)" }',
    `  ${relaunchLine}`,
    '} catch {',
    '  $message = $_.Exception.Message',
    '  try { Set-Content -LiteralPath $logFile -Value $message -Encoding UTF8 } catch {}',
    '  try { (New-Object -ComObject WScript.Shell).Popup("Lumatic update failed:`r`n$message`r`n`r`nLog: $logFile", 0, "Lumatic Update", 16) | Out-Null } catch {}',
    '  exit 1',
    '}',
  ].join('\r\n');
  const file = path.join(updateFolder(), 'update.ps1');
  await fs.writeFile(file, `\uFEFF${script}`, 'utf8');
  // Spawn via PowerShell Start-Process (ShellExecuteEx) rather than Node's detached spawn:
  // Windows PowerShell 5.1 exits silently before running -File when spawned directly with DETACHED_PROCESS.
  const verb = needsElevation ? '-Verb RunAs ' : '';
  const launchCmd = `Start-Process -FilePath 'powershell.exe' ${verb}-WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',${quoteArg(file)}`;
  await new Promise<void>((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', launchCmd], { windowsHide: true }, (error) => {
      if (error !== null) {
        reject(new Error(needsElevation ? 'Administrator permission is required to update Lumatic in this folder.' : `Could not launch updater: ${error.message}`));
      } else {
        resolve();
      }
    });
  });
  setTimeout(() => app.quit(), 200);
}
