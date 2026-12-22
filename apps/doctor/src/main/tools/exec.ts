import { spawn } from 'node:child_process';
import { homedir } from 'node:os';

/** The environment for child processes, without any API keys or DOCTOR settings. */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (/_API_KEY$|^DOCTOR_|^ELECTRON_/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

export interface ExecOptions {
  timeoutMs?: number;
  maxOutput?: number;
}

/**
 * Runs a program and collects its output. With argv, no shell is involved. The
 * process (and on Unix its whole group) is killed on timeout or runaway output.
 */
export function execute(
  command: string | readonly string[],
  { timeoutMs = 60_000, maxOutput = 20_000 }: ExecOptions = {},
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const posix = process.platform !== 'win32';
    const base = {
      cwd: homedir(),
      env: childEnv(),
      windowsHide: true,
      detached: posix,
      stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
    };
    const child =
      typeof command === 'string'
        ? spawn(command, { ...base, shell: true })
        : spawn(command[0]!, command.slice(1), base);
    let output = '';
    let note = '';
    const kill = (why: string): void => {
      if (note) return;
      note = why;
      try {
        if (posix && child.pid) process.kill(-child.pid, 'SIGKILL');
        else if (child.pid)
          spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(
      () => kill(`[stopped after ${Math.round(timeoutMs / 1000)} s]`),
      timeoutMs,
    );
    const collect = (chunk: string): void => {
      output += chunk;
      if (output.length > maxOutput) {
        output = output.slice(0, maxOutput);
        kill('[output cut off]');
      }
    };
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output: note ? `${output}\n${note}` : output });
    });
  });
}
