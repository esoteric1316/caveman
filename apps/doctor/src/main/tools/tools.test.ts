import { mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import type { PreparedTool } from '@shared/types';
import { parseExec } from './apps';
import { childEnv, execute } from './exec';
import { ToolHost, type ToolHostDeps } from './host';
import { isAppName, isSensitivePath, matchApp, opensSafely, readOnlyCommand } from './policy';

vi.mock('electron', () => ({ shell: {} }));

const posix = process.platform === 'win32' ? it.skip : it;

describe('tool policy', () => {
  it('lets only plain read-only commands run without asking', () => {
    for (const ok of ['ls', 'ls -la /tmp', 'uname -a', 'cat notes.txt', 'df -h', 'ps aux'])
      expect(readOnlyCommand(ok, 'posix'), ok).not.toBeNull();
    for (const ask of [
      'rm -rf /tmp/x',
      'ls; rm x',
      'ls && rm x',
      'ls | sh',
      'ls > out.txt',
      'cat $(rm x)',
      'cat `rm x`',
      'ls\nrm x',
      'echo $GEMINI_API_KEY',
      'env',
      'ps eww',
      'date -s 2020-01-01',
      'hostname evil',
      'tail -f log',
      'cat .env',
      'cat ~/.ssh/id_ed25519',
      'head /proc/self/environ',
      'find . -delete',
      'git status',
      './ls',
      'sudo ls',
      'constructor',
    ])
      expect(readOnlyCommand(ask, 'posix'), ask).toBeNull();
  });

  it('is as strict on Windows', () => {
    expect(readOnlyCommand('DIR C:\\Users', 'win32')).toEqual(['dir', 'C:\\Users']);
    for (const ask of [
      'dir & del x',
      'dir %USERPROFILE%',
      'dir ^& del x',
      'dir \\\\evil\\share',
      'ipconfig /release',
      'type C:\\app\\.env',
      'del x',
    ])
      expect(readOnlyCommand(ask, 'win32'), ask).toBeNull();
  });

  it('recognizes secrets', () => {
    for (const p of [
      '/a/.env',
      '/a/.env.local',
      '/h/.ssh/config',
      'C:\\k\\cert.PEM',
      '/h/secrets.json',
    ])
      expect(isSensitivePath(p), p).toBe(true);
    for (const p of ['/a/.env.example', '/a/readme.md', '/a/environment.ts'])
      expect(isSensitivePath(p), p).toBe(false);
  });

  it('asks before opening anything that can run code', () => {
    expect(opensSafely('/a/b.pdf', false)).toBe(true);
    expect(opensSafely('/a/folder', true)).toBe(true);
    for (const p of ['/a/x.sh', '/a/x.exe', '/a/x.html', '/a/x', '/a/x.desktop'])
      expect(opensSafely(p, false), p).toBe(false);
    expect(opensSafely('/a/Evil.app', true)).toBe(false);
  });

  it('matches app names and refuses paths, options and uninstallers', () => {
    expect(isAppName('Steam')).toBe(true);
    for (const bad of ['../x', '/bin/sh', '-rf', 'steam://run/1', 'a"b'])
      expect(isAppName(bad), bad).toBe(false);
    const apps = ['Steam', 'Uninstall Steam', 'Visual Studio Code', 'Steam Support Center'].map(
      (name) => ({ name }),
    );
    expect(matchApp(apps, 'steam')?.name).toBe('Steam');
    expect(matchApp(apps, 'studio code')?.name).toBe('Visual Studio Code');
    expect(matchApp(apps, 'photoshop')).toBeNull();
    expect(matchApp([{ name: 'Uninstall Foo' }], 'foo')).toBeNull();
  });

  it('parses desktop entries and strips keys from child processes', () => {
    expect(parseExec('"/opt/My App/run" --url %U --x=1')).toEqual([
      '/opt/My App/run',
      '--url',
      '--x=1',
    ]);
    expect(
      childEnv({
        PATH: '/bin',
        GEMINI_API_KEY: 'x',
        DOCTOR_API_KEY: 'y',
        ELECTRON_RUN_AS_NODE: '1',
      }),
    ).toEqual({ PATH: '/bin' });
  });
});

describe('ToolHost', () => {
  let dir: string;
  let settings = DEFAULT_SETTINGS;
  const launch = vi.fn(async () => undefined);
  const deps: ToolHostDeps = {
    settings: () => settings,
    findApp: async (name) => ({
      app: /steam/i.test(name) ? { name: 'Steam', launch } : null,
      installed: ['Steam'],
    }),
    openPath: async () => '',
    trash: vi.fn(async () => undefined),
    screenshot: async () => ({ text: 'shot', image: 'data:image/jpeg;base64,AA' }),
  };
  let host: ToolHost;
  const prepare = async (name: string, input: unknown): Promise<PreparedTool> => {
    const r = await host.prepare(name, input);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'doctor-')));
    settings = {
      ...DEFAULT_SETTINGS,
      computerControl: true,
      permissions: { ...DEFAULT_SETTINGS.permissions, filesystem: true, screen: true },
    };
    host = new ToolHost(deps);
    launch.mockClear();
  });

  it('is off by default and validates arguments', async () => {
    settings = DEFAULT_SETTINGS;
    expect(await host.prepare('open_app', { name: 'Steam' })).toMatchObject({ ok: false });
    settings = { ...DEFAULT_SETTINGS, computerControl: true };
    for (const [name, input] of [
      ['nope', {}],
      ['open_app', {}],
      ['open_app', { name: 5 }],
      ['open_app', { name: 'Steam', extra: 'x' }],
      ['open_app', { name: '/bin/sh' }],
      ['read_file', { path: join(dir, 'a') }], // file access is off
    ] as const)
      expect((await host.prepare(name, input)).ok, name).toBe(false);
  });

  it('opens apps without asking', async () => {
    const p = await prepare('open_app', { name: 'steam' });
    expect(p).toMatchObject({ needsConfirm: false, target: 'Steam' });
    expect(await host.execute(p.id, false)).toMatchObject({ ok: true });
    expect(launch).toHaveBeenCalledTimes(1);
    expect((await host.execute(p.id, true)).ok).toBe(false); // single use
  });

  it('writes only after approval, and shows exactly what it writes', async () => {
    const path = join(dir, 'sub', 'note.txt');
    const denied = await prepare('write_file', { path, content: 'hello' });
    expect(denied.needsConfirm).toBe(true);
    expect(denied.summary).toContain(path);
    expect(denied.summary).toContain('hello');
    expect((await host.execute(denied.id, false)).ok).toBe(false);
    await expect(readFile(path)).rejects.toThrow();
    const ok = await prepare('write_file', { path, content: 'hello' });
    expect((await host.execute(ok.id, true)).ok).toBe(true);
    expect(await readFile(path, 'utf8')).toBe('hello');
  });

  it('edits a unique passage and refuses a file that changed after approval', async () => {
    const path = join(dir, 'a.txt');
    await writeFile(path, 'one two one');
    expect((await host.prepare('edit_file', { path, find: 'one', replace: 'x' })).ok).toBe(false);
    const p = await prepare('edit_file', { path, find: 'two', replace: 'three' });
    await writeFile(path, 'one two one!');
    expect((await host.execute(p.id, true)).ok).toBe(false);
    const q = await prepare('edit_file', { path, find: 'two', replace: 'three' });
    expect((await host.execute(q.id, true)).ok).toBe(true);
    expect(await readFile(path, 'utf8')).toBe('one three one!');
  });

  posix('asks before reading secrets, even through a link', async () => {
    await writeFile(join(dir, '.env'), 'KEY=1');
    await writeFile(join(dir, 'plain.txt'), 'text');
    await symlink(join(dir, '.env'), join(dir, 'innocent.txt'));
    expect((await prepare('read_file', { path: join(dir, 'plain.txt') })).needsConfirm).toBe(false);
    expect((await prepare('read_file', { path: join(dir, 'innocent.txt') })).needsConfirm).toBe(
      true,
    );
    expect(
      (await prepare('run_command', { command: `cat ${join(dir, 'innocent.txt')}` })).needsConfirm,
    ).toBe(true);
  });

  posix('runs read-only commands directly and asks for the rest', async () => {
    await writeFile(join(dir, 'x'), '');
    const ls = await prepare('run_command', { command: `ls ${dir}` });
    expect(ls.needsConfirm).toBe(false);
    expect(await host.execute(ls.id, false)).toMatchObject({
      ok: true,
      value: { text: 'exit code 0\nx' },
    });
    const touch = await prepare('run_command', { command: `touch ${dir}/y` });
    expect(touch).toMatchObject({ needsConfirm: true });
    expect(touch.summary).toContain(`touch ${dir}/y`);
    expect((await host.execute(touch.id, false)).ok).toBe(false);
  });

  posix('stops commands that hang or flood', async () => {
    expect((await execute(['sleep', '5'], { timeoutMs: 100 })).output).toContain('stopped after');
    expect((await execute('yes', { maxOutput: 1000 })).output.length).toBeLessThan(1100);
  });

  it('reports the system', async () => {
    const p = await prepare('system_info', {});
    const r = await host.execute(p.id, false);
    expect(r.ok && r.value.text).toMatch(/Memory: .* GB in use/);
  });
});
