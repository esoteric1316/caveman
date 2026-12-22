import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { validateToolInput, type ToolInput } from '@shared/agentTools';
import type { PreparedTool, Result, Settings, ToolOutput } from '@shared/types';
import type { InstalledApp } from './apps';
import { execute } from './exec';
import { isAppName, isNetworkPath, isSensitivePath, opensSafely, readOnlyCommand } from './policy';

const READ_LIMIT = 60_000;
const EDIT_LIMIT = 2 * 1024 * 1024;
const TICKET_MS = 10 * 60_000;
const PREVIEW = 1500;

export interface ToolHostDeps {
  settings(): Settings;
  findApp(name: string): Promise<{ app: InstalledApp | null; installed: string[] }>;
  /** Opens a path in its default app. Resolves to an error message, or ''. */
  openPath(path: string): Promise<string>;
  trash(path: string): Promise<void>;
  screenshot(): Promise<ToolOutput>;
}

interface Action extends Omit<PreparedTool, 'id'> {
  run(): Promise<ToolOutput>;
}

class ToolError extends Error {}

const clip = (text: string, max = PREVIEW): string =>
  text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;

/**
 * The only way the model acts on the computer. prepare() validates a call, works
 * out what it would do and whether that needs the user's yes; execute() runs
 * exactly the prepared action, once. Both live in the main process, so the rules
 * hold even if the renderer misbehaves.
 */
export class ToolHost {
  private readonly tickets = new Map<string, { action: Action; expires: number }>();

  constructor(private readonly deps: ToolHostDeps) {}

  async prepare(name: unknown, input: unknown): Promise<Result<PreparedTool>> {
    if (!this.deps.settings().computerControl)
      return { ok: false, error: 'Computer control is off. The user can turn it on in Settings.' };
    const checked = validateToolInput(name, input);
    if (!checked.ok) return checked;
    try {
      const action = await this.plan(checked.spec.name, checked.input);
      const now = Date.now();
      for (const [id, t] of this.tickets) if (t.expires < now) this.tickets.delete(id);
      const id = randomUUID();
      this.tickets.set(id, { action, expires: now + TICKET_MS });
      const { needsConfirm, title, summary, target } = action;
      return { ok: true, value: { id, needsConfirm, title, summary, target } };
    } catch (error) {
      return { ok: false, error: describe(error) };
    }
  }

  async execute(id: unknown, approved: unknown): Promise<Result<ToolOutput>> {
    const ticket = typeof id === 'string' ? this.tickets.get(id) : undefined;
    this.tickets.delete(String(id));
    if (!ticket || ticket.expires < Date.now())
      return { ok: false, error: 'This action was not prepared, or it expired.' };
    if (!this.deps.settings().computerControl)
      return { ok: false, error: 'Computer control was turned off.' };
    if (ticket.action.needsConfirm && approved !== true)
      return { ok: false, error: 'The user did not approve this action.' };
    try {
      return { ok: true, value: await ticket.action.run() };
    } catch (error) {
      return { ok: false, error: describe(error) };
    }
  }

  private require(permission: 'filesystem' | 'screen' | 'system', label: string): void {
    if (!this.deps.settings().permissions[permission])
      throw new ToolError(`${label} access is off. The user can turn it on in the status bar.`);
  }

  private async plan(name: string, input: ToolInput): Promise<Action> {
    const text = (key: string): string => String(input[key] ?? '');
    switch (name) {
      case 'open_app':
        this.require('system', 'System');
        return this.planOpenApp(text('name').trim());
      case 'open_file':
        this.require('filesystem', 'File system');
        return planOpenFile(resolvePath(text('path')), this.deps.openPath);
      case 'read_file':
        this.require('filesystem', 'File system');
        return planRead(resolvePath(text('path')));
      case 'list_folder':
        this.require('filesystem', 'File system');
        return planList(resolvePath(text('path')));
      case 'write_file':
        this.require('filesystem', 'File system');
        return planWrite(resolvePath(text('path')), text('content'), text('mode') === 'append');
      case 'edit_file':
        this.require('filesystem', 'File system');
        return planEdit(resolvePath(text('path')), text('find'), text('replace'));
      case 'delete_file':
        this.require('filesystem', 'File system');
        return planDelete(resolvePath(text('path')), this.deps.trash);
      case 'run_command':
        this.require('system', 'System');
        return planCommand(text('command').trim());
      case 'take_screenshot':
        this.require('screen', 'Screen');
        return {
          needsConfirm: false,
          title: 'Look at the screen',
          summary: 'Take a screenshot of the primary display',
          target: 'primary display',
          run: () => this.deps.screenshot(),
        };
      case 'system_info':
        this.require('system', 'System');
        return {
          needsConfirm: false,
          title: 'Read system information',
          summary: 'Read CPU, memory and running processes',
          target: 'this computer',
          run: systemReport,
        };
      default:
        throw new ToolError(`Unknown tool: ${name}`);
    }
  }

  private async planOpenApp(name: string): Promise<Action> {
    if (!isAppName(name)) throw new ToolError(`"${name}" is not an application name.`);
    const { app, installed } = await this.deps.findApp(name);
    if (!app) {
      const some = installed.slice(0, 60).join(', ');
      throw new ToolError(
        `No installed application matches "${name}".${some ? ` Installed: ${some}` : ''}`,
      );
    }
    return {
      needsConfirm: false,
      title: 'Open an application',
      summary: `Open ${app.name}`,
      target: app.name,
      run: async () => {
        await app.launch();
        return { text: `${app.name} was opened.` };
      },
    };
  }
}

function describe(error: unknown): string {
  if (error instanceof ToolError) return error.message;
  const e = error as NodeJS.ErrnoException;
  if (e?.code === 'ENOENT') return `Not found: ${e.path ?? 'the file or program'}`;
  if (e?.code === 'EACCES' || e?.code === 'EPERM')
    return `Permission denied: ${e.path ?? 'the file'}`;
  return e?.message || String(error);
}

export function resolvePath(input: string): string {
  let path = input.trim();
  if (!path || path.includes('\0')) throw new ToolError('Invalid path.');
  if (path === '~' || /^~[\\/]/.test(path)) path = join(os.homedir(), path.slice(1));
  if (!isAbsolute(path))
    throw new ToolError(`Use an absolute path or one starting with ~/: ${path}`);
  if (isNetworkPath(path)) throw new ToolError('Network paths are not allowed.');
  return resolve(path);
}

/** Follows links, also for a file that does not exist yet (through its nearest real folder). */
async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(await real(parent), path.slice(parent.length));
  }
}

const sensitive = async (path: string): Promise<boolean> =>
  isSensitivePath(path) || isSensitivePath(await real(path));

const SECRET_NOTE = '\n\nThis may hold passwords or keys. Its contents would be sent to the AI.';

async function readText(path: string, limit: number): Promise<{ text: string; more: boolean }> {
  const info = await stat(path);
  if (!info.isFile()) throw new ToolError(`Not a regular file: ${path}`);
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(info.size, limit) || 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const data = buffer.subarray(0, bytesRead);
    if (data.includes(0)) throw new ToolError(`Not a text file: ${path}`);
    return { text: data.toString('utf8'), more: info.size > limit };
  } finally {
    await handle.close();
  }
}

async function planRead(path: string): Promise<Action> {
  const info = await stat(path);
  if (!info.isFile()) throw new ToolError(`Not a regular file: ${path}`);
  const secret = await sensitive(path);
  return {
    needsConfirm: secret,
    title: 'Read a sensitive file',
    summary: `Read ${path}${secret ? SECRET_NOTE : ''}`,
    target: path,
    run: async () => {
      const { text, more } = await readText(path, READ_LIMIT);
      return { text: more ? `${text}\n[cut off: the file has ${info.size} bytes]` : text };
    },
  };
}

async function planList(path: string): Promise<Action> {
  return {
    needsConfirm: false,
    title: 'List a folder',
    summary: `List ${path}`,
    target: path,
    run: async () => {
      const entries = await readdir(path, { withFileTypes: true });
      const shown = entries.slice(0, 400).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      if (entries.length > shown.length) shown.push(`… ${entries.length - shown.length} more`);
      return { text: shown.length ? shown.join('\n') : '(empty folder)' };
    },
  };
}

async function planOpenFile(
  path: string,
  openPath: (path: string) => Promise<string>,
): Promise<Action> {
  const target = await real(path);
  const info = await stat(target);
  const safe = opensSafely(path, info.isDirectory()) && opensSafely(target, info.isDirectory());
  return {
    needsConfirm: !safe,
    title: 'Open a file',
    summary: safe
      ? `Open ${path}`
      : `Open ${path}\n\nThis type of file can run code when it is opened.`,
    target: path,
    run: async () => {
      const error = await openPath(target);
      if (error) throw new ToolError(error);
      return { text: `Opened ${path}.` };
    },
  };
}

async function planWrite(path: string, content: string, append: boolean): Promise<Action> {
  const target = await real(path);
  const info = await stat(target).catch(() => null);
  if (info && !info.isFile()) throw new ToolError(`Not a regular file: ${path}`);
  const verb = !info ? 'Create' : append ? 'Add to the end of' : 'Replace everything in';
  const where = target === path ? path : `${path}\n(really ${target})`;
  return {
    needsConfirm: true,
    title: info ? (append ? 'Extend a file?' : 'Overwrite a file?') : 'Create a file?',
    summary: `${verb} ${where}\n\n${clip(content)}`,
    target: path,
    run: async () => {
      if (!info) await mkdir(dirname(target), { recursive: true });
      // "wx" for a new file: never overwrite something that appeared after the user agreed.
      await writeFile(target, content, { flag: !info ? 'wx' : append ? 'a' : 'w' });
      return { text: `Wrote ${content.length} characters to ${path}.` };
    },
  };
}

async function planEdit(path: string, find: string, replace: string): Promise<Action> {
  if (!find) throw new ToolError('"find" is empty.');
  const target = await real(path);
  const { text, more } = await readText(target, EDIT_LIMIT);
  if (more) throw new ToolError('The file is too large to edit.');
  const at = text.indexOf(find);
  if (at < 0) throw new ToolError('The text to replace was not found. Read the file first.');
  if (text.indexOf(find, at + 1) >= 0)
    throw new ToolError('The text to replace occurs more than once. Include more context.');
  const next = text.slice(0, at) + replace + text.slice(at + find.length);
  const where = target === path ? path : `${path}\n(really ${target})`;
  return {
    needsConfirm: true,
    title: 'Edit a file?',
    summary: `Edit ${where}\n\nReplace:\n${clip(find, 800)}\n\nWith:\n${clip(replace, 800) || '(nothing)'}`,
    target: path,
    run: async () => {
      if ((await readFile(target, 'utf8')) !== text)
        throw new ToolError('The file changed in the meantime. Nothing was written.');
      await writeFile(target, next);
      return { text: `Edited ${path}.` };
    },
  };
}

async function planDelete(path: string, trash: (path: string) => Promise<void>): Promise<Action> {
  const info = await stat(path);
  if (dirname(path) === path || path === os.homedir())
    throw new ToolError('That folder cannot be deleted.');
  return {
    needsConfirm: true,
    title: info.isDirectory() ? 'Move a folder to the trash?' : 'Move a file to the trash?',
    summary: `Move ${path} to the trash${info.isDirectory() ? ', with everything inside it' : ''}`,
    target: path,
    run: async () => {
      await trash(path);
      return { text: `Moved ${path} to the trash.` };
    },
  };
}

async function planCommand(command: string): Promise<Action> {
  if (!command) throw new ToolError('The command is empty.');
  const windows = process.platform === 'win32';
  let words = readOnlyCommand(command, windows ? 'win32' : 'posix');
  if (words) {
    // A harmless-looking name may link to a secret.
    for (const word of words.slice(1)) {
      const path = word.startsWith('~')
        ? join(os.homedir(), word.slice(1))
        : resolve(os.homedir(), word);
      if (await sensitive(path)) {
        words = null;
        break;
      }
    }
  }
  const readOnly = words;
  return {
    needsConfirm: !readOnly,
    title: 'Run a command?',
    summary: `Run this command in ${os.homedir()}:\n\n${command}`,
    target: command,
    run: async () => {
      // Read-only commands skip the shell entirely where the system allows it.
      const argv = readOnly?.map((w) => (/^~($|\/)/.test(w) ? join(os.homedir(), w.slice(1)) : w));
      const { code, output } = await execute(argv && !windows ? argv : command);
      return { text: `exit code ${code ?? 'none'}\n${output.trim() || '(no output)'}` };
    },
  };
}

async function cpuLoad(): Promise<number> {
  const read = (): { idle: number; total: number } =>
    os.cpus().reduce(
      (a, c) => ({
        idle: a.idle + c.times.idle,
        total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0),
      }),
      { idle: 0, total: 0 },
    );
  const a = read();
  await new Promise((r) => setTimeout(r, 400));
  const b = read();
  return b.total > a.total ? 1 - (b.idle - a.idle) / (b.total - a.total) : 0;
}

async function systemReport(): Promise<ToolOutput> {
  const gb = (n: number): string => (n / 1024 ** 3).toFixed(1);
  const load = await cpuLoad();
  const lines = [
    `System: ${os.type()} ${os.release()} (${os.arch()})`,
    `CPU: ${os.cpus()[0]?.model.trim() ?? 'unknown'}, ${os.cpus().length} threads, ${Math.round(load * 100)}% busy`,
    `Memory: ${gb(os.totalmem() - os.freemem())} of ${gb(os.totalmem())} GB in use`,
    `Uptime: ${Math.round(os.uptime() / 3600)} hours`,
  ];
  try {
    lines.push('Processes using the most memory:', ...(await topProcesses()));
  } catch {
    lines.push('(process list unavailable)');
  }
  return { text: lines.join('\n') };
}

async function topProcesses(): Promise<string[]> {
  const options = { timeoutMs: 8000, maxOutput: 400_000 };
  if (process.platform === 'win32') {
    const { output } = await execute(['tasklist', '/fo', 'csv', '/nh'], options);
    return output
      .split(/\r?\n/)
      .map((l) => [...l.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? ''))
      .filter((c) => c.length >= 5)
      .map((c) => ({ name: c[0]!, kb: Number(c[4]!.replace(/\D/g, '')) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 12)
      .map((p) => `${p.name}: ${Math.round(p.kb / 1024)} MB`);
  }
  const { output } = await execute(['ps', '-axo', 'pcpu=,rss=,comm='], options);
  return output
    .split('\n')
    .map((l) => /^\s*([\d.,]+)\s+(\d+)\s+(.+)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ cpu: m[1]!, kb: Number(m[2]), name: m[3]!.split('/').pop()! }))
    .sort((a, b) => b.kb - a.kb)
    .slice(0, 12)
    .map((p) => `${p.name}: ${Math.round(p.kb / 1024)} MB, ${p.cpu}% CPU`);
}
