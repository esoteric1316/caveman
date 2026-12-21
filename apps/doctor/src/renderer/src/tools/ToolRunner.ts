import type { PermissionKey } from '@shared/types';
import type {
  ActivityEntry,
  ConfirmRequest,
  ToolContext,
  ToolDefinition,
  ToolResult,
  ToolSource,
} from './types';

export interface ToolRunnerDeps {
  isGranted(permission: PermissionKey): boolean;
  grant(permission: PermissionKey): void | Promise<void>;
  confirm(request: ConfirmRequest): Promise<boolean>;
  log(entry: Omit<ActivityEntry, 'id' | 'at'>): void;
  context: ToolContext;
}

export const PERMISSION_LABEL: Record<PermissionKey, string> = {
  camera: 'camera',
  microphone: 'microphone',
  screen: 'screen',
  filesystem: 'file system',
  network: 'network',
  system: 'system',
  ai: 'AI API',
};

/** The single gate every tool call goes through. */
export class ToolRunner {
  private readonly tools = new Map<string, ToolDefinition<never, unknown>>();

  constructor(private readonly deps: ToolRunnerDeps) {}

  register<I, O>(tool: ToolDefinition<I, O>): void {
    if (this.tools.has(tool.name)) throw new Error(`Tool ${tool.name} is already registered`);
    this.tools.set(tool.name, tool as unknown as ToolDefinition<never, unknown>);
  }

  list(): ToolDefinition<never, unknown>[] {
    return [...this.tools.values()];
  }

  async run<O = unknown>(name: string, input: unknown, source: ToolSource): Promise<ToolResult<O>> {
    const tool = this.tools.get(name) as ToolDefinition<unknown, O> | undefined;
    if (!tool) {
      this.deps.log({ kind: 'failed', tool: name, source, detail: 'Unknown tool' });
      return { status: 'error', error: `Unknown tool: ${name}` };
    }
    const what = tool.describe(input);
    this.deps.log({ kind: 'requested', tool: name, source, detail: what });

    const granted = this.deps.isGranted(tool.permission);
    if (!granted || tool.sensitive) {
      const label = PERMISSION_LABEL[tool.permission];
      const request: ConfirmRequest = granted
        ? { title: tool.title, body: what, confirmLabel: 'Allow once' }
        : {
            title: `Allow ${label} access?`,
            body: `${what}\n\nThis turns ${label} access on. You can switch it off in the status bar.`,
            grants: tool.permission,
            confirmLabel: `Allow ${label}`,
          };
      if (source === 'ai') request.body = `DOCTOR wants to: ${request.body}`;
      let ok: boolean;
      try {
        ok = await this.deps.confirm(request);
      } catch {
        ok = false;
      }
      if (!ok) {
        this.deps.log({ kind: 'denied', tool: name, source, detail: what });
        return { status: 'denied', reason: 'Declined' };
      }
      if (!granted) await this.deps.grant(tool.permission);
      this.deps.log({ kind: 'approved', tool: name, source, detail: what });
    }

    try {
      const value = await tool.run(input, this.deps.context);
      this.deps.log({ kind: 'completed', tool: name, source, detail: what });
      return { status: 'ok', value };
    } catch (error) {
      const message = (error as Error)?.message || String(error);
      this.deps.log({ kind: 'failed', tool: name, source, detail: message });
      return { status: 'error', error: message };
    }
  }
}
