/**
 * The tools DOCTOR's model may call. The specs are sent to the model as function
 * definitions; the main process validates every call against the same schema.
 */
export interface ToolParam {
  type: 'string' | 'boolean';
  description: string;
  maxLength?: number;
  enum?: readonly string[];
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, ToolParam>;
    required: readonly string[];
  };
}

const PATH: ToolParam = {
  type: 'string',
  description: 'Absolute path, or a path starting with ~/ for the home folder.',
  maxLength: 1024,
};
const MAX_CONTENT = 200_000;

export const AGENT_TOOLS: readonly ToolSpec[] = [
  {
    name: 'open_app',
    description:
      'Launches an installed application by name, or brings it to the front (e.g. "Steam").',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Application name, no path.', maxLength: 80 },
      },
      required: ['name'],
    },
  },
  {
    name: 'open_file',
    description: 'Opens a file or folder on the desktop in its default application.',
    parameters: { type: 'object', properties: { path: PATH }, required: ['path'] },
  },
  {
    name: 'read_file',
    description: 'Reads a text file and returns its contents.',
    parameters: { type: 'object', properties: { path: PATH }, required: ['path'] },
  },
  {
    name: 'list_folder',
    description: 'Lists the files and folders inside a folder.',
    parameters: { type: 'object', properties: { path: PATH }, required: ['path'] },
  },
  {
    name: 'write_file',
    description:
      'Creates a text file, or replaces or extends an existing one. The user is asked to approve it.',
    parameters: {
      type: 'object',
      properties: {
        path: PATH,
        content: { type: 'string', description: 'The text to write.', maxLength: MAX_CONTENT },
        mode: {
          type: 'string',
          description: 'overwrite (default) or append.',
          enum: ['overwrite', 'append'],
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replaces one exact, unique passage in a text file. Read the file first. The user is asked to approve it.',
    parameters: {
      type: 'object',
      properties: {
        path: PATH,
        find: {
          type: 'string',
          description: 'Exact existing text; must occur exactly once.',
          maxLength: MAX_CONTENT,
        },
        replace: { type: 'string', description: 'The new text.', maxLength: MAX_CONTENT },
      },
      required: ['path', 'find', 'replace'],
    },
  },
  {
    name: 'delete_file',
    description: 'Moves a file or folder to the trash. The user is asked to approve it.',
    parameters: { type: 'object', properties: { path: PATH }, required: ['path'] },
  },
  {
    name: 'run_command',
    description:
      'Runs a shell command and returns its output. Simple read-only commands run directly; anything else is shown to the user for approval first.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command line.', maxLength: 4000 },
      },
      required: ['command'],
    },
  },
  {
    name: 'take_screenshot',
    description: "Captures the user's current screen so you can see what is on it.",
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'system_info',
    description: 'Reads CPU load, memory use, uptime and the busiest processes.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
];

export type ToolInput = Record<string, string | boolean>;

/** Checks a model's arguments against the tool's schema. Unknown fields are refused. */
export function validateToolInput(
  name: unknown,
  input: unknown,
): { ok: true; spec: ToolSpec; input: ToolInput } | { ok: false; error: string } {
  const spec = AGENT_TOOLS.find((t) => t.name === name);
  if (!spec) return { ok: false, error: `Unknown tool: ${String(name).slice(0, 60)}` };
  const raw = input ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, error: 'Arguments must be an object.' };
  const out: ToolInput = {};
  for (const [key, value] of Object.entries(raw)) {
    const param = Object.hasOwn(spec.parameters.properties, key)
      ? spec.parameters.properties[key]
      : undefined;
    if (!param) return { ok: false, error: `Unknown argument "${key.slice(0, 60)}".` };
    if (typeof value !== param.type)
      return { ok: false, error: `"${key}" must be a ${param.type}.` };
    if (typeof value === 'string') {
      if (value.length > (param.maxLength ?? 1000))
        return { ok: false, error: `"${key}" is too long.` };
      if (param.enum && !param.enum.includes(value))
        return { ok: false, error: `"${key}" must be one of ${param.enum.join(', ')}.` };
    }
    out[key] = value as string | boolean;
  }
  for (const key of spec.parameters.required)
    if (out[key] === undefined) return { ok: false, error: `"${key}" is required.` };
  return { ok: true, spec, input: out };
}
