import {
  ChatLLMError,
  type ChatLLMClient,
  type ChatLLMContentPart,
  type ChatLLMEvent,
  type ChatLLMFunctionSpec,
  type ChatLLMMessage,
  type StreamChatCompletionInput,
} from '../lib/chat-llm';

export interface LocalProviderChatInput {
  instanceId: string;
  model: string;
  effort?: string;
  contextWindow?: number;
  fast?: boolean;
  authorization: string;
}

/** Drivers the sidecar detects on this machine, plus extra instances named `${driver}-…`. */
export const LOCAL_CHAT_DRIVERS = [
  'codex',
  'claudeAgent',
  'cursor',
  'grok',
  'opencode',
  'githubCopilot',
  'antigravity',
  'kiro',
  'pi',
  'muse',
  'fx',
  'acpRegistry',
  'acp',
] as const;

export function isLocalChatProvider(provider: string): boolean {
  if (provider === 'local') return true;
  return LOCAL_CHAT_DRIVERS.some((driver) => provider === driver || provider.startsWith(`${driver}-`));
}

export interface LocalSidecarChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
}

function sidecarBaseUrl(): string {
  return (process.env.OPENLINEAR_SIDECAR_URL ?? 'http://127.0.0.1:3003').replace(/\/$/, '');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function stripProviderAnsi(text: string): string {
  return text
    .replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\*?\[(?:\d{1,3};?)*\d{1,3}m/g, '')
    .replace(/\u001B/g, '')
    .trim();
}

function flattenContent(content: ChatLLMMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: ChatLLMContentPart) => {
      if (part.type === 'text') return part.text ?? '';
      if (part.type === 'image_url') return '[image]';
      return '';
    })
    .filter((text) => text.length > 0)
    .join('\n');
}

function argumentsText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function isJsonObjectText(raw: string): boolean {
  if (!raw.trim()) return true;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** Convert hosted ChatLLM messages into the sidecar local-chat contract. */
export function toSidecarMessages(messages: ChatLLMMessage[]): LocalSidecarChatMessage[] {
  const toolNames = new Map<string, string>();
  const converted: LocalSidecarChatMessage[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const toolCalls = message.tool_calls.map((call) => {
        toolNames.set(call.id, call.function.name);
        return { id: call.id, name: call.function.name, arguments: call.function.arguments };
      });
      converted.push({
        role: 'assistant',
        content: flattenContent(message.content),
        toolCalls,
      });
      continue;
    }
    if (message.role === 'tool') {
      const toolCallId = message.tool_call_id;
      converted.push({
        role: 'tool',
        content: flattenContent(message.content),
        ...(toolCallId ? { toolCallId } : {}),
        ...(toolCallId && toolNames.get(toolCallId) ? { toolName: toolNames.get(toolCallId) } : {}),
      });
      continue;
    }
    converted.push({
      role: message.role,
      content: flattenContent(message.content),
    });
  }
  return converted;
}

function frameData(frame: string): string | null {
  const dataLines = frame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''));
  if (dataLines.length === 0) return null;
  return dataLines.join('\n').trim();
}

async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let separator = buffer.indexOf('\n\n');
      while (separator !== -1) {
        const data = frameData(buffer.slice(0, separator));
        buffer = buffer.slice(separator + 2);
        if (data) yield data;
        separator = buffer.indexOf('\n\n');
      }
    }
    const tail = frameData((buffer + decoder.decode()).replace(/\r\n/g, '\n'));
    if (tail) yield tail;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

interface ParsedToolCall {
  id: string;
  name: string;
  arguments: string;
}

function parseSidecarToolCalls(payload: Record<string, unknown>): ParsedToolCall[] {
  const rawCalls = Array.isArray(payload.calls) ? payload.calls : [];
  const calls: ParsedToolCall[] = [];
  for (const [index, raw] of rawCalls.entries()) {
    const call = asRecord(raw);
    if (!call) {
      throw new ChatLLMError('MALFORMED_TOOL_CALL', `Tool call ${index} is not an object`, 502, { kind: 'stream', retryable: true });
    }
    const id = stringValue(call.id)?.trim() || `local_call_${index}`;
    const name = stringValue(call.name)?.trim();
    if (!name) {
      throw new ChatLLMError('MALFORMED_TOOL_CALL', `Tool call ${id} is missing a name`, 502, { kind: 'stream', retryable: true });
    }
    const args = argumentsText(call.arguments);
    if (!isJsonObjectText(args)) {
      throw new ChatLLMError('MALFORMED_TOOL_CALL', `Tool call ${name} arguments are not a JSON object`, 502, { kind: 'stream', retryable: true });
    }
    calls.push({ id, name, arguments: args });
  }
  return calls;
}

export class LocalSidecarChatLLM implements ChatLLMClient {
  readonly model: string;
  readonly provider: string;

  constructor(private readonly options: LocalProviderChatInput) {
    this.model = options.model;
    this.provider = options.instanceId;
  }

  async *streamChatCompletion(input: StreamChatCompletionInput): AsyncIterable<ChatLLMEvent> {
    const startedAt = Date.now();
    let response: Response;
    try {
      response = await fetch(`${sidecarBaseUrl()}/api/providers/chat`, {
        method: 'POST',
        headers: {
          Authorization: this.options.authorization,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          instanceId: this.options.instanceId,
          model: this.options.model,
          effort: this.options.effort,
          contextWindow: this.options.contextWindow,
          fast: this.options.fast,
          messages: toSidecarMessages(input.messages),
          ...(input.tools?.length ? { tools: input.tools as ChatLLMFunctionSpec[] } : {}),
        }),
        signal: input.abortSignal,
      });
    } catch (error) {
      if (input.abortSignal?.aborted) {
        throw new ChatLLMError('CLIENT_ABORTED', 'Chat request was aborted by the client', 499, { kind: 'aborted', retryable: false });
      }
      const detail = error instanceof Error ? error.message : undefined;
      throw new ChatLLMError('LLM_NETWORK_ERROR', 'Could not reach the local model sidecar', 502, {
        kind: 'network',
        retryable: true,
        ...(detail ? { providerMessage: detail } : {}),
      });
    }

    if (!response.ok || !response.body) {
      const text = stripProviderAnsi(await response.text().catch(() => ''));
      throw new ChatLLMError(
        'LOCAL_PROVIDER_CHAT_FAILED',
        text || `Local provider chat failed (${response.status})`,
        response.status >= 500 ? 502 : response.status,
        { kind: 'unavailable', httpStatus: response.status, providerMessage: text || undefined },
      );
    }

    let streamed = '';
    let sawToolCalls = false;
    let sawDone = false;
    let firstTokenAt: number | undefined;

    for await (const data of readSseData(response.body)) {
      let payload: Record<string, unknown> | null;
      try {
        payload = asRecord(JSON.parse(data));
      } catch {
        throw new ChatLLMError('LLM_STREAM_MALFORMED', 'The local model stream contained a malformed frame', 502, { kind: 'stream', retryable: false });
      }
      if (!payload) continue;
      const type = stringValue(payload.type);
      if (type === 'assistant_delta') {
        const content = stringValue(payload.content);
        if (content) {
          firstTokenAt ??= Date.now();
          streamed += content;
          yield { type: 'delta', content };
        }
      } else if (type === 'tool_calls') {
        const calls = parseSidecarToolCalls(payload);
        sawToolCalls = calls.length > 0;
        for (const [index, call] of calls.entries()) {
          firstTokenAt ??= Date.now();
          yield {
            type: 'tool_call_delta',
            index,
            id: call.id,
            name: call.name,
            argumentsDelta: call.arguments,
          };
        }
      } else if (type === 'assistant_final') {
        const content = stringValue(payload.content) ?? '';
        if (content && content !== streamed) {
          const remainder = content.startsWith(streamed) ? content.slice(streamed.length) : (streamed ? '' : content);
          if (remainder) {
            firstTokenAt ??= Date.now();
            streamed += remainder;
            yield { type: 'delta', content: remainder };
          } else if (!streamed) {
            firstTokenAt ??= Date.now();
            streamed = content;
            yield { type: 'delta', content };
          }
        }
      } else if (type === 'error') {
        const code = stringValue(payload.code) ?? 'LOCAL_PROVIDER_CHAT_FAILED';
        const message = stripProviderAnsi(stringValue(payload.message) ?? 'Local provider chat failed') || 'Local provider chat failed';
        throw new ChatLLMError(code, message, 502, {
          kind: code === 'MALFORMED_TOOL_CALL' ? 'stream' : 'unavailable',
          retryable: code === 'MALFORMED_TOOL_CALL' || code === 'LOCAL_PROVIDER_USAGE_LIMIT',
          providerMessage: message,
        });
      } else if (type === 'done') {
        sawDone = true;
        break;
      }
    }

    if (!sawDone && !sawToolCalls && !streamed) {
      throw new ChatLLMError('LLM_STREAM_TRUNCATED', 'The local model stream ended before the response was complete', 502, { kind: 'stream', retryable: true });
    }

    yield {
      type: 'done',
      finishReason: sawToolCalls ? 'tool_calls' : 'stop',
      usage: null,
      attempt: 1,
      latencyMs: Date.now() - startedAt,
      ...(firstTokenAt !== undefined ? { firstTokenMs: firstTokenAt - startedAt } : {}),
      model: this.model,
    };
  }
}

let testClient: ChatLLMClient | null = null;

export function setLocalChatLLMClientForTesting(client: ChatLLMClient | null): void {
  testClient = client;
}

export function getLocalChatLLMClient(options: LocalProviderChatInput): ChatLLMClient {
  return testClient ?? new LocalSidecarChatLLM(options);
}
