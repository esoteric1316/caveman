import { describe, expect, it, vi } from 'vitest';
import { AGENT_TOOLS } from '@shared/agentTools';
import type { DoctorBridge } from '@shared/ipc';
import { TOOL_PERMISSION, createAgentToolset, type AgentToolDeps } from './agent';

function setup(options: { granted?: boolean; needsConfirm?: boolean; answer?: boolean }) {
  const invoke = vi.fn(async (channel: string) =>
    channel === 'tools:prepare'
      ? {
          ok: true,
          value: {
            id: 't1',
            needsConfirm: options.needsConfirm ?? false,
            title: 'Edit?',
            summary: 'Edit /a exactly so',
            target: '/a',
          },
        }
      : { ok: true, value: { text: 'done' } },
  );
  const deps: AgentToolDeps = {
    bridge: { invoke } as unknown as DoctorBridge,
    isGranted: () => options.granted ?? true,
    grant: vi.fn(async () => undefined),
    confirm: vi.fn(async () => options.answer ?? true),
    log: vi.fn(),
  };
  return { deps, invoke, tools: createAgentToolset(deps, new AbortController().signal) };
}

describe('agent tools', () => {
  it('knows the permission of every tool', () => {
    expect(Object.keys(TOOL_PERMISSION).sort()).toEqual(AGENT_TOOLS.map((t) => t.name).sort());
  });

  it('runs read-only actions without a dialog and logs them', async () => {
    const { deps, tools } = setup({});
    expect(await tools.run('read_file', { path: '/a' })).toEqual({ text: 'done' });
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'completed', tool: 'read_file', detail: '/a' }),
    );
  });

  it('shows the exact action and runs nothing when the user declines', async () => {
    const { deps, invoke, tools } = setup({ needsConfirm: true, answer: false });
    expect((await tools.run('edit_file', {})).text).toContain('declined');
    expect(deps.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Edit /a exactly so' }),
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith('tools:execute', expect.anything(), expect.anything());
  });

  it('asks before switching a permission on', async () => {
    const { deps, invoke, tools } = setup({ granted: false, answer: false });
    expect((await tools.run('take_screenshot', {})).text).toContain('did not allow screen');
    expect(deps.grant).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
