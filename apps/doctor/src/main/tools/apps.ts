import { execFile, spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { shell } from 'electron';
import { childEnv } from './exec';
import { matchApp } from './policy';

const run = promisify(execFile);

export interface InstalledApp {
  name: string;
  /** Launches the app, or brings it to the front if it is already running. */
  launch(): Promise<void>;
}

async function walk(dir: string, ext: string, depth: number): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.name.toLowerCase().endsWith(ext)) out.push(path);
    else if (e.isDirectory() && depth > 0) out.push(...(await walk(path, ext, depth - 1)));
  }
  return out;
}

async function windowsApps(): Promise<InstalledApp[]> {
  const roots = [process.env.ProgramData, process.env.APPDATA]
    .filter((r): r is string => Boolean(r))
    .map((r) => join(r, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  const links = (await Promise.all(roots.map((r) => walk(r, '.lnk', 4)))).flat();
  const apps: InstalledApp[] = links.map((path) => ({
    name: basename(path).slice(0, -4),
    launch: async () => {
      const error = await shell.openPath(path);
      if (error) throw new Error(error);
    },
  }));
  try {
    // Store apps have no shortcut; Get-StartApps lists them with their ids.
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | ConvertTo-Json -Compress'],
      { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as unknown;
    for (const a of (Array.isArray(parsed) ? parsed : [parsed]) as Array<{
      Name?: string;
      AppID?: string;
    }>) {
      if (!a.Name || !a.AppID) continue;
      const id = a.AppID;
      apps.push({
        name: a.Name,
        launch: async () => {
          spawn('explorer.exe', [`shell:AppsFolder\\${id}`], {
            detached: true,
            stdio: 'ignore',
          }).unref();
        },
      });
    }
  } catch {
    /* shortcuts alone still cover most programs */
  }
  return apps;
}

async function macApps(): Promise<InstalledApp[]> {
  const roots = ['/Applications', '/System/Applications', join(homedir(), 'Applications')];
  const paths = (await Promise.all(roots.map((r) => walk(r, '.app', 1)))).flat();
  return paths.map((path) => ({
    name: basename(path).slice(0, -4),
    launch: async () => {
      await run('/usr/bin/open', ['-a', path], { timeout: 15_000 });
    },
  }));
}

/** Splits a desktop entry's Exec line into words, dropping field codes such as %U. */
export function parseExec(line: string): string[] {
  const words: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const word = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]!;
    if (!/^%[a-zA-Z]$/.test(word)) words.push(word.replace(/%%/g, '%'));
  }
  return words;
}

async function linuxApps(): Promise<InstalledApp[]> {
  const data = [
    process.env.XDG_DATA_HOME || join(homedir(), '.local/share'),
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(delimiter),
    '/var/lib/flatpak/exports/share',
    join(homedir(), '.local/share/flatpak/exports/share'),
    '/var/lib/snapd/desktop',
  ];
  const files = (
    await Promise.all([...new Set(data)].map((d) => walk(join(d, 'applications'), '.desktop', 1)))
  ).flat();
  const apps: InstalledApp[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    const entry = text.split(/^\[/m).find((s) => s.startsWith('Desktop Entry]')) ?? '';
    const field = (key: string): string =>
      new RegExp(`^${key}\\s*=\\s*(.*)$`, 'm').exec(entry)?.[1]?.trim() ?? '';
    const name = field('Name');
    const exec = parseExec(field('Exec'));
    if (!name || !exec[0] || field('NoDisplay') === 'true' || field('Hidden') === 'true') continue;
    apps.push({
      name,
      launch: () =>
        new Promise((resolve, reject) => {
          const child = spawn(exec[0]!, exec.slice(1), {
            detached: true,
            stdio: 'ignore',
            cwd: homedir(),
            env: childEnv(),
          });
          child.once('error', reject);
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        }),
    });
  }
  return apps;
}

export async function findApp(
  name: string,
): Promise<{ app: InstalledApp | null; installed: string[] }> {
  const apps =
    process.platform === 'win32'
      ? await windowsApps()
      : process.platform === 'darwin'
        ? await macApps()
        : await linuxApps();
  return { app: matchApp(apps, name), installed: [...new Set(apps.map((a) => a.name))].sort() };
}
