import { AGENT_TOOLS } from '@shared/agentTools';
import type { DoctorBridge } from '@shared/ipc';
import type { PermissionKey } from '@shared/types';
import type { AgentToolset, ToolReply } from '../ai/types';
import { PERMISSION_LABEL } from './ToolRunner';
import type { ActivityEntry, ConfirmRequest } from './types';

/** The status-bar switch each tool depends on. */
export const TOOL_PERMISSION: Record<string, PermissionKey> = {
  open_app: 'system',
  open_file: 'filesystem',
  read_file: 'filesystem',
  list_folder: 'filesystem',
  write_file: 'filesystem',
  edit_file: 'filesystem',
  delete_file: 'filesystem',
  run_command: 'system',
  take_screenshot: 'screen',
  system_info: 'system',
};

export interface AgentToolDeps {
  bridge: DoctorBridge;
  isGranted(permission: PermissionKey): boolean;
  grant(permission: PermissionKey): Promise<void>;
  confirm(request: ConfirmRequest, signal: AbortSignal): Promise<boolean>;
  log(entry: Omit<ActivityEntry, 'id' | 'at'>): void;
}

/**
 * The tools offered to the model for one turn. Every call goes: permission,
 * preparation in the main process (which validates it and decides whether it
 * needs the user's yes), confirmation, execution. Every step is logged. The
 * main process refuses anything that skipped a step.
 */
export function createAgentToolset(deps: AgentToolDeps, signal: AbortSignal): AgentToolset {
  const { bridge, log } = deps;
  const run = async (name: string, input: unknown): Promise<ToolReply> => {
    const entry = (kind: ActivityEntry['kind'], detail: string): void =>
      log({ kind, tool: name, source: 'ai', detail });
    const refuse = (kind: 'denied' | 'failed', detail: string, reply = detail): ToolReply => {
      entry(kind, detail);
      return { text: kind === 'denied' ? reply : `Error: ${reply}` };
    };
    const permission = Object.hasOwn(TOOL_PERMISSION, name) ? TOOL_PERMISSION[name] : undefined;
    if (!permission) return refuse('failed', `Unknown tool: ${name}`);

    try {
      if (!deps.isGranted(permission)) {
        const label = PERMISSION_LABEL[permission];
        entry('requested', `${label} access`);
        const ok = await deps.confirm(
          {
            title: `Allow ${label} access?`,
            body: `DOCTOR needs ${label} access to do this (${name.replace(/_/g, ' ')}).\n\nThis turns ${label} access on. You can switch it off in the status bar.`,
            grants: permission,
            confirmLabel: `Allow ${label}`,
          },
          signal,
        );
        if (!ok) return refuse('denied', `The user did not allow ${label} access.`);
        await deps.grant(permission);
      }

      const prepared = await bridge.invoke('tools:prepare', name, input);
      if (!prepared.ok) return refuse('failed', prepared.error);
      const { id, needsConfirm, title, summary, target } = prepared.value;
      entry('requested', target);
      if (needsConfirm) {
        const ok = await deps.confirm({ title, body: summary, confirmLabel: 'Allow once' }, signal);
        if (!ok)
          return refuse('denied', target, 'The user declined this action. Do not try it again.');
        entry('approved', target);
      }
      if (signal.aborted) return refuse('denied', `${target} (stopped)`);
      const result = await bridge.invoke('tools:execute', id, needsConfirm);
      if (!result.ok) return refuse('failed', result.error);
      entry('completed', target);
      return result.value;
    } catch (error) {
      return refuse('failed', (error as Error)?.message || String(error));
    }
  };
  return { specs: AGENT_TOOLS, run };
}
