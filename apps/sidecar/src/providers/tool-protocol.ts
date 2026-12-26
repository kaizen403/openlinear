export const MAX_PROVIDER_TOOL_CALLS = 8;
export const MALFORMED_TOOL_CALL = 'MALFORMED_TOOL_CALL';

export interface ProviderChatTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: unknown;
  };
}

export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ProviderProtocolMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: ProviderToolCall[];
}

export class MalformedToolCallError extends Error {
  readonly code = MALFORMED_TOOL_CALL;

  constructor(message = 'The model returned a malformed tool call') {
    super(message);
    this.name = 'MalformedToolCallError';
  }
}

export function isMalformedToolCallError(error: unknown): error is MalformedToolCallError {
  return error instanceof MalformedToolCallError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseToolCalls(value: unknown): ProviderToolCall[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  const calls: ProviderToolCall[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    if (typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.arguments !== 'string') return undefined;
    const id = item.id.trim();
    const name = item.name.trim();
    if (!id || !name) return undefined;
    calls.push({ id, name, arguments: item.arguments });
  }
  return calls;
}

export function parseChatMessages(value: unknown): ProviderProtocolMessage[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Chat messages are required');
  }
  return value.flatMap((item): ProviderProtocolMessage[] => {
    if (!isRecord(item)) return [];
    if (item.role !== 'user' && item.role !== 'assistant' && item.role !== 'system' && item.role !== 'tool') return [];
    if (typeof item.content !== 'string') return [];
    const content = item.content.trim();
    if (item.role === 'tool') {
      if (item.toolCallId !== undefined && typeof item.toolCallId !== 'string') return [];
      if (item.toolName !== undefined && typeof item.toolName !== 'string') return [];
      const toolCallId = typeof item.toolCallId === 'string' ? item.toolCallId.trim() : '';
      const toolName = typeof item.toolName === 'string' ? item.toolName.trim() : '';
      if (!toolCallId && !toolName) return [];
      return [{
        role: 'tool',
        content,
        ...(toolCallId ? { toolCallId } : {}),
        ...(toolName ? { toolName } : {}),
      }];
    }
    if (item.role === 'assistant') {
      const toolCalls = parseToolCalls(item.toolCalls);
      if (item.toolCalls !== undefined && !toolCalls) return [];
      if (!content && !(toolCalls && toolCalls.length > 0)) return [];
      return [{
        role: 'assistant',
        content,
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      }];
    }
    return content ? [{ role: item.role, content }] : [];
  });
}

export function parseChatTools(value: unknown): ProviderChatTool[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error('Chat tools must be an array');
  }
  if (value.length === 0) return undefined;
  const tools: ProviderChatTool[] = [];
  for (const item of value) {
    if (!isRecord(item) || item.type !== 'function' || !isRecord(item.function)) {
      throw new Error('Each chat tool must be a function spec');
    }
    const name = typeof item.function.name === 'string' ? item.function.name.trim() : '';
    const description = typeof item.function.description === 'string' ? item.function.description : '';
    if (!name) throw new Error('Each chat tool needs a name');
    tools.push({
      type: 'function',
      function: {
        name,
        description,
        parameters: item.function.parameters ?? {},
      },
    });
  }
  return tools;
}

export function formatToolCatalogue(tools: ProviderChatTool[]): string {
  return tools.map((tool) => {
    const params = JSON.stringify(tool.function.parameters ?? {});
    return `- ${tool.function.name}: ${tool.function.description}\n  parameters: ${params}`;
  }).join('\n');
}

export const TOOL_JSON_CONTRACT = [
  'Reply with user-facing text OR JSON {"tool":"<name>","args":{...}} OR a JSON array of those objects.',
  'No markdown fences around tool JSON.',
  'Use only the tools listed above. The host runs the tools; you only emit the JSON.',
  `Emit at most ${MAX_PROVIDER_TOOL_CALLS} tool calls.`,
].join('\n');

export function looksLikeToolAttempt(stdout: string): boolean {
  const text = stdout.trim();
  if (!text) return false;
  return text.startsWith('{') || text.startsWith('[') || text.startsWith('```');
}

function unwrapToolPayload(stdout: string): string {
  const text = stdout.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return fenced ? fenced[1].trim() : text;
}

function parseOneToolCall(value: unknown, index: number): ProviderToolCall | null {
  if (!isRecord(value)) return null;
  const name = typeof value.tool === 'string' ? value.tool.trim() : '';
  if (!name) return null;
  if (!isRecord(value.args)) return null;
  const id = typeof value.id === 'string' && value.id.trim() ? value.id.trim() : `call_${index + 1}`;
  return {
    id,
    name,
    arguments: JSON.stringify(value.args),
  };
}

export function parseProviderToolStdout(stdout: string): ProviderToolCall[] | null {
  if (!looksLikeToolAttempt(stdout)) return null;
  const payload = unwrapToolPayload(stdout);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new MalformedToolCallError();
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  if (items.length === 0 || items.length > MAX_PROVIDER_TOOL_CALLS) {
    throw new MalformedToolCallError();
  }
  const calls: ProviderToolCall[] = [];
  const usedIds = new Set<string>();
  for (const [index, item] of items.entries()) {
    const call = parseOneToolCall(item, index);
    if (!call) throw new MalformedToolCallError();
    let id = call.id;
    if (usedIds.has(id)) id = `call_${index + 1}`;
    if (usedIds.has(id)) throw new MalformedToolCallError();
    usedIds.add(id);
    calls.push({ ...call, id });
  }
  return calls;
}
