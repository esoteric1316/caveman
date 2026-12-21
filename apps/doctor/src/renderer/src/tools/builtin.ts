import type { PickedFile, ScreenCapture, SystemInfo } from '@shared/types';
import type { ToolDefinition } from './types';

const unwrap = <T>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

export const pickFileTool: ToolDefinition<void, PickedFile | null> = {
  name: 'fs.pickFile',
  title: 'Read a file',
  description: 'Opens a file picker and reads the chosen file.',
  permission: 'filesystem',
  sensitive: true,
  describe: () => 'Open a file picker and read the file you choose',
  run: async (_input, { bridge }) => unwrap(await bridge.invoke('fs:pickFile')),
};

export const captureScreenTool: ToolDefinition<void, ScreenCapture> = {
  name: 'screen.capture',
  title: 'Capture the screen',
  description: 'Takes one screenshot of the primary display.',
  permission: 'screen',
  sensitive: true,
  describe: () => 'Take one screenshot of your primary display',
  run: async (_input, { bridge }) => unwrap(await bridge.invoke('screen:capture')),
};

export const systemInfoTool: ToolDefinition<void, SystemInfo> = {
  name: 'system.info',
  title: 'Read system information',
  description: 'Reads OS, architecture, CPU count and memory.',
  permission: 'system',
  sensitive: false,
  describe: () => 'Read basic system information (OS, CPU, memory)',
  run: async (_input, { bridge }) => unwrap(await bridge.invoke('system:info')),
};

export const BUILTIN_TOOLS: readonly ToolDefinition<void, unknown>[] = [
  pickFileTool,
  captureScreenTool,
  systemInfoTool,
];
