import { describe, expect, it, vi } from 'vitest';
import type { PermissionKey } from '@shared/types';
import { ToolRunner, type ToolRunnerDeps } from './ToolRunner';
import type { ActivityEntry, ConfirmRequest, ToolDefinition } from './types';

function setup(granted: PermissionKey[], answer: boolean) {
  const grants = new Set(granted);
  const log: Omit<ActivityEntry, 'id' | 'at'>[] = [];
  const confirm = vi.fn(async (_request: ConfirmRequest) => answer);
  const deps: ToolRunnerDeps = {
    isGranted: (p) => grants.has(p),
    grant: (p) => void grants.add(p),
    confirm,
    log: (e) => log.push(e),
    context: { bridge: {} as never },
  };
  const runner = new ToolRunner(deps);
  const run = vi.fn(async () => 42);
  const tool: ToolDefinition<void, number> = {
    name: 'screen.capture',
    title: 'Capture',
    description: '',
    permission: 'screen',
    sensitive: true,
    describe: () => 'take a screenshot',
    run,
  };
  runner.register(tool);
  return { runner, log, confirm, run, grants };
}

describe('ToolRunner', () => {
  it('asks for confirmation on every sensitive call, even when permitted', async () => {
    const { runner, confirm, run, log } = setup(['screen'], true);
    expect(await runner.run('screen.capture', undefined, 'user')).toEqual({
      status: 'ok',
      value: 42,
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(log.map((l) => l.kind)).toEqual(['requested', 'approved', 'completed']);
  });

  it('grants the permission when the user allows it', async () => {
    const { runner, grants, confirm } = setup([], true);
    await runner.run('screen.capture', undefined, 'ai');
    expect(grants.has('screen')).toBe(true);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ grants: 'screen' });
  });

  it('does not run when denied and logs it', async () => {
    const { runner, run, log } = setup([], false);
    expect((await runner.run('screen.capture', undefined, 'ai')).status).toBe('denied');
    expect(run).not.toHaveBeenCalled();
    expect(log.at(-1)?.kind).toBe('denied');
  });

  it('reports tool failures as errors, not exceptions', async () => {
    const { runner, run, log } = setup(['screen'], true);
    run.mockRejectedValueOnce(new Error('boom'));
    expect(await runner.run('screen.capture', undefined, 'user')).toEqual({
      status: 'error',
      error: 'boom',
    });
    expect(log.at(-1)).toMatchObject({ kind: 'failed', detail: 'boom' });
  });

  it('rejects unknown tools and duplicate registration', async () => {
    const { runner } = setup([], true);
    expect((await runner.run('nope', undefined, 'user')).status).toBe('error');
    expect(() => runner.register({ ...runner.list()[0]! } as ToolDefinition)).toThrow();
  });

  it('skips the dialog for non-sensitive tools that are permitted', async () => {
    const { runner, confirm } = setup(['system'], true);
    runner.register({
      name: 'system.info',
      title: 'Info',
      description: '',
      permission: 'system',
      sensitive: false,
      describe: () => 'read info',
      run: async () => 'ok',
    });
    expect(await runner.run('system.info', undefined, 'user')).toEqual({
      status: 'ok',
      value: 'ok',
    });
    expect(confirm).not.toHaveBeenCalled();
  });
});
