import type { DoctorBridge } from '@shared/ipc';
import type { PermissionKey } from '@shared/types';

/**
 * Tools are how DOCTOR will act on the computer. Every tool names the
 * permission it needs; sensitive tools also need an explicit confirmation for
 * each use. All requests, decisions and results go to the activity log.
 */
export interface ToolContext {
  bridge: DoctorBridge;
  signal?: AbortSignal;
}

export interface ToolDefinition<I = unknown, O = unknown> {
  name: string;
  title: string;
  description: string;
  permission: PermissionKey;
  sensitive: boolean;
  /** One line shown in the confirmation dialog and the activity log. */
  describe(input: I): string;
  run(input: I, context: ToolContext): Promise<O>;
}

export type ToolSource = 'user' | 'ai';

export type ToolResult<O> =
  | { status: 'ok'; value: O }
  | { status: 'denied'; reason: string }
  | { status: 'error'; error: string };

export interface ConfirmRequest {
  title: string;
  body: string;
  /** Permission that will be switched on if the user approves. */
  grants?: PermissionKey;
  confirmLabel: string;
}

export type ActivityKind = 'requested' | 'approved' | 'denied' | 'completed' | 'failed' | 'info';

export interface ActivityEntry {
  id: string;
  at: number;
  kind: ActivityKind;
  tool: string;
  source: ToolSource | 'system';
  detail: string;
}
