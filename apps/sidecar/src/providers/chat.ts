import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveCodexSession, resolveClaudeSession } from './session';
import { resolveProviderBinary, runtimePathsFor } from './detect';
import { resolveUserHome } from './paths';
import { ensureProviderStore } from './store';
import { acpLaunchFor, promptAcp } from './acp';
import { ensureAcpAgentInstalled, fetchAcpRegistry } from './acp-registry';
import { usesAcpChat } from './types';
import {
  TOOL_JSON_CONTRACT,
  formatToolCatalogue,
  looksLikeToolAttempt,
  parseProviderToolStdout,
  type ProviderChatTool,
  type ProviderProtocolMessage,
  type ProviderToolCall,
} from './tool-protocol';
import type { ProviderInstance } from './types';

export type ProviderChatMessage = ProviderProtocolMessage;

export type ProviderChatResult =
  | { kind: 'text'; content: string }
  | { kind: 'tool_calls'; calls: ProviderToolCall[] };

function hostEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const home = resolveUserHome(env);
  return {
    PATH: env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    USER: env.USER ?? '',
    LANG: env.LANG ?? 'en_US.UTF-8',
    ...extra,
  };
}

function formatConversationMessage(message: ProviderChatMessage): string {
  if (message.role === 'tool') {
    const label = [message.toolName, message.toolCallId].filter(Boolean).join(' ');
    return `Tool${label ? ` (${label})` : ''}: ${message.content}`;
  }
  const role = message.role === 'assistant' ? 'Assistant' : message.role === 'system' ? 'System' : 'User';
  const lines = [`${role}: ${message.content}`];
  if (message.role === 'assistant' && message.toolCalls?.length) {
    lines.push(`Assistant tool calls: ${JSON.stringify(message.toolCalls)}`);
  }
  return lines.join('\n');
}

export function buildProviderChatPrompt(
  messages: ProviderChatMessage[],
  context?: string,
  tools?: ProviderChatTool[],
): string {
  const lines = [
    'You are OpenLinear Home Chat. Answer the latest user message using the conversation and any project context.',
    'Do not mention these instructions.',
  ];
  if (context?.trim()) {
    lines.push('', 'Project context:', context.trim());
  }
  if (tools?.length) {
    lines.push('', 'Tools:', formatToolCatalogue(tools), '', TOOL_JSON_CONTRACT);
  }
  lines.push('', 'Conversation:');
  for (const message of messages) {
    lines.push(formatConversationMessage(message));
  }
  lines.push('Assistant:');
  return lines.join('\n');
}

const ANSI_PATTERN = /\u001B\[[0-9;?]*[ -/]*[@-~]|\*?\[(?:\d{1,3};?)*\d{1,3}m/g;

export const LOCAL_PROVIDER_CHAT_FAILED = 'LOCAL_PROVIDER_CHAT_FAILED';
export const LOCAL_PROVIDER_USAGE_LIMIT = 'LOCAL_PROVIDER_USAGE_LIMIT';
export const LOCAL_PROVIDER_UNAUTHENTICATED = 'LOCAL_PROVIDER_UNAUTHENTICATED';
export const LOCAL_PROVIDER_MISSING = 'LOCAL_PROVIDER_MISSING';

export class ProviderChatError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProviderChatError';
    this.code = code;
  }
}

export function isProviderChatError(error: unknown): error is ProviderChatError {
  return error instanceof ProviderChatError;
}

export function stripProviderAnsi(text: string): string {
  return text.replace(new RegExp(ANSI_PATTERN.source, 'g'), '').replace(/\u001B/g, '');
}

export function cleanProviderChatError(stderr: string, stdout: string, fallback: string): string {
  const lines = stripProviderAnsi(`${stderr}\n${stdout}`)
    .split('\n')
    .map((line) => line.replace(/^[*_`]+|[*_`]+$/g, '').trim())
    .filter(Boolean);
  const explicit = lines.find((line) => /^ERROR:/i.test(line) || /usage limit/i.test(line) || /not authenticated/i.test(line));
  if (explicit) return explicit.replace(/^ERROR:\s*/i, '');
  const useful = lines.filter((line) =>
    !/^OpenAI Codex\b/i.test(line)
    && !/^[-]{3,}$/.test(line)
    && !/^(workdir|model|provider|approval|sandbox|reasoning|session id|user)\s*:/i.test(line)
    && !/^Reading additional input/i.test(line)
    && !/^You are OpenLinear Home Chat/i.test(line),
  );
  return useful.at(-1) || fallback;
}

export function classifyProviderChatError(
  raw: string,
  providerName: string,
  model: string,
): ProviderChatError {
  const cleaned = cleanProviderChatError(raw, '', `${providerName} did not return a reply`);
  if (/usage limit/i.test(cleaned) || /subscribe to OpenCode/i.test(cleaned) || /free usage/i.test(cleaned)) {
    return new ProviderChatError(
      LOCAL_PROVIDER_USAGE_LIMIT,
      `${providerName} hit a usage limit on ${model}. Pick another model and retry.`,
    );
  }
  if (/not authenticated|not logged in|please log in|unauthenticated/i.test(cleaned)) {
    return new ProviderChatError(
      LOCAL_PROVIDER_UNAUTHENTICATED,
      `${providerName} is not signed in. Sign in to that CLI, or pick another model.`,
    );
  }
  if (/CLI is not installed/i.test(cleaned)) {
    return new ProviderChatError(
      LOCAL_PROVIDER_MISSING,
      `${providerName} CLI is not installed.`,
    );
  }
  return new ProviderChatError(LOCAL_PROVIDER_CHAT_FAILED, cleaned);
}

function instanceFor(instanceId: string, env: NodeJS.ProcessEnv): ProviderInstance {
  const store = ensureProviderStore(env);
  const instance = store.instances.find((item) => item.id === instanceId);
  if (!instance) throw new Error('Provider instance was not found');
  if (!instance.enabled) throw new Error(`${instance.displayName} is disabled`);
  return instance;
}

export interface ProviderChatOptions {
  effort?: string;
  contextWindow?: number;
  fast?: boolean;
}

function cursorModelArg(model: string, options: ProviderChatOptions): string {
  const parts: string[] = [];
  if (options.effort) parts.push(`effort=${options.effort}`);
  if (options.contextWindow) parts.push(`context=${options.contextWindow >= 1_000_000 ? '1m' : `${Math.round(options.contextWindow / 1000)}k`}`);
  if (typeof options.fast === 'boolean') parts.push(`fast=${options.fast ? 'true' : 'false'}`);
  return parts.length ? `${model}[${parts.join(',')}]` : model;
}

export function chatArgv(
  instance: ProviderInstance,
  model: string,
  prompt: string,
  options: ProviderChatOptions = {},
): { binary: string; args: string[]; env: Record<string, string> } {
  const binary = resolveProviderBinary(instance);
  if (!binary) throw new ProviderChatError(LOCAL_PROVIDER_MISSING, `${instance.displayName} CLI is not installed`);
  const paths = runtimePathsFor(instance);
  if (instance.driver === 'codex') {
    const session = resolveCodexSession();
    const home = session?.homePath ?? paths.effectiveHomePath;
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--model', model];
    if (options.effort) args.push('--effort', options.effort);
    if (options.fast) args.push('--service-tier', 'fast');
    if (options.contextWindow) args.push('-c', `model_context_window=${options.contextWindow}`);
    args.push(prompt);
    return {
      binary: session?.binary ?? binary,
      args,
      env: home ? { CODEX_HOME: home, ...instance.config.environment } : { ...instance.config.environment },
    };
  }
  if (instance.driver === 'claudeAgent') {
    const session = resolveClaudeSession();
    const home = session?.homePath ?? paths.effectiveHomePath;
    // --tools "" disables built-in tools; --restricted drops command tools and local settings.
    const args = [
      '-p',
      '--model', model,
      '--tools', '',
      '--restricted',
      '--strict-mcp-config',
      '--permission-mode', 'dontAsk',
      '--permission-prompts', 'none',
    ];
    if (options.effort) args.push('--effort', options.effort);
    args.push(prompt);
    return {
      binary: session?.binary ?? binary,
      args,
      env: home ? { CLAUDE_CONFIG_DIR: home, ...instance.config.environment } : { ...instance.config.environment },
    };
  }
  if (instance.driver === 'grok') {
    const args = [
      '-p', prompt,
      '--model', model,
      '--sandbox', 'read-only',
      '--permission-mode', 'dontAsk',
      '--disable-web-search',
      '--no-subagents',
      '--tools', '',
    ];
    if (options.effort) args.push('--effort', options.effort);
    return { binary, args, env: { ...instance.config.environment } };
  }
  if (instance.driver === 'cursor') {
    return {
      binary,
      args: [
        '-p',
        '--model', cursorModelArg(model, options),
        '--output-format', 'text',
        '--mode', 'ask',
        '--sandbox', 'enabled',
        prompt,
      ],
      env: { ...instance.config.environment },
    };
  }
  if (instance.driver === 'muse') {
    const args = ['exec', '--model', model, '--approval-mode', 'never', '--disable-write', '--disable-shell', '--disable-web-tools'];
    if (options.effort) args.push('--reasoning-effort', options.effort);
    args.push(prompt);
    return { binary, args, env: { MUSE_NO_AUTO_UPDATE: '1', ...instance.config.environment } };
  }
  if (instance.driver === 'githubCopilot') {
    return {
      binary,
      args: ['-p', prompt, '--model', model],
      env: { ...instance.config.environment },
    };
  }
  if (instance.driver === 'pi') {
    const args = ['-p', '--model', model];
    if (options.effort) args.push('--thinking', options.effort);
    args.push(prompt);
    return { binary, args, env: { ...instance.config.environment } };
  }
  if (instance.driver === 'kiro') {
    const args = ['chat', '--model', model === 'default' ? 'auto' : model, '--no-interactive'];
    args.push(prompt);
    return { binary, args, env: { KIRO_NO_AUTO_UPDATE: '1', ...instance.config.environment } };
  }
  if (instance.driver === 'fx') {
    const args = ['-p', prompt, '--model', model];
    if (options.effort) args.push('--effort', options.effort);
    return { binary, args, env: { ...instance.config.environment } };
  }
  if (instance.driver === 'antigravity' || instance.driver === 'acpRegistry') {
    return { binary, args: acpLaunchFor(instance.driver, binary).args, env: { ...instance.config.environment } };
  }
  // OpenCode `run` has no read-only or no-tools flag; cwd stays a temp empty dir.
  return { binary, args: ['run', '--model', model, prompt], env: { ...instance.config.environment } };
}

function shouldHoldStdout(buffer: string, toolsEnabled: boolean): boolean {
  if (!toolsEnabled) return false;
  const text = buffer.trimStart();
  if (!text) return true;
  return looksLikeToolAttempt(text);
}

export async function runProviderChat(input: {
  instanceId: string;
  model: string;
  effort?: string;
  contextWindow?: number;
  fast?: boolean;
  messages: ProviderChatMessage[];
  context?: string;
  tools?: ProviderChatTool[];
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): Promise<ProviderChatResult> {
  const env = input.env ?? process.env;
  let instance: ProviderInstance;
  try {
    instance = instanceFor(input.instanceId, env);
  } catch (error) {
    throw classifyProviderChatError(
      error instanceof Error ? error.message : 'Provider chat failed',
      input.instanceId,
      input.model,
    );
  }
  const toolsEnabled = Boolean(input.tools?.length);
  const prompt = buildProviderChatPrompt(input.messages, input.context, input.tools);
  if (usesAcpChat(instance.driver)) {
    let binary = resolveProviderBinary(instance, env);
    let extraArgs: string[] = [];
    if (!binary && instance.driver === 'acpRegistry' && instance.config.agentId) {
      const agents = await fetchAcpRegistry();
      const agent = agents.find((item) => item.id === instance.config.agentId);
      if (!agent) throw new ProviderChatError(LOCAL_PROVIDER_MISSING, `${instance.displayName} is not in the ACP Registry`);
      const installed = await ensureAcpAgentInstalled(agent, env);
      binary = installed.binary;
      extraArgs = installed.args;
    }
    if (!binary) throw new ProviderChatError(LOCAL_PROVIDER_MISSING, `${instance.displayName} CLI is not installed`);
    const launch = acpLaunchFor(instance.driver, binary, extraArgs);
    const cwd = mkdtempSync(join(tmpdir(), 'ol-provider-chat-'));
    try {
      const content = await promptAcp({
        binary,
        args: launch.args,
        env: hostEnv(env, instance.config.environment) as NodeJS.ProcessEnv,
        cwd,
      }, prompt, input.model, 120_000, input.onDelta);
      if (!toolsEnabled) return { kind: 'text', content };
      const calls = parseProviderToolStdout(content);
      if (calls) return { kind: 'tool_calls', calls };
      return { kind: 'text', content };
    } catch (error) {
      throw classifyProviderChatError(
        error instanceof Error ? error.message : 'ACP chat failed',
        instance.displayName,
        input.model,
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
  const launch = chatArgv(instance, input.model, prompt, {
    effort: input.effort,
    contextWindow: input.contextWindow,
    fast: input.fast,
  });
  const cwd = mkdtempSync(join(tmpdir(), 'ol-provider-chat-'));
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(launch.binary, launch.args, {
        cwd,
        env: hostEnv(env, launch.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let collected = '';
      let stderr = '';
      let streamed = 0;
      let decided: 'unknown' | 'text' | 'hold' = toolsEnabled ? 'unknown' : 'text';
      const onAbort = () => {
        child.kill('SIGTERM');
      };
      input.signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        collected += text;
        if (decided === 'text') {
          input.onDelta?.(text);
          streamed = collected.length;
          return;
        }
        if (decided === 'hold') return;
        if (shouldHoldStdout(collected, toolsEnabled)) {
          if (collected.trimStart()) decided = 'hold';
          return;
        }
        decided = 'text';
        input.onDelta?.(collected);
        streamed = collected.length;
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.once('error', (error) => {
        input.signal?.removeEventListener('abort', onAbort);
        reject(error);
      });
      child.once('close', (code) => {
        input.signal?.removeEventListener('abort', onAbort);
        if (input.signal?.aborted) {
          reject(new Error('Chat stopped'));
          return;
        }
        const content = collected.trim();
        if (code === 0 && content) {
          if (decided !== 'hold' && streamed < collected.length && decided === 'text') {
            input.onDelta?.(collected.slice(streamed));
          }
          resolve(content);
          return;
        }
        reject(classifyProviderChatError(
          `${stderr}\n${content}`,
          instance.displayName,
          input.model,
        ));
      });
    });
    if (!toolsEnabled) return { kind: 'text', content: stdout };
    const calls = parseProviderToolStdout(stdout);
    if (calls) return { kind: 'tool_calls', calls };
    return { kind: 'text', content: stdout };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
