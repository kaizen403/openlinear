import { randomUUID } from 'node:crypto';
import type {
  AgentRunner,
  AgentSession,
  ModelDescriptor,
  ResumeInput,
  RunnerCapabilities,
  RunnerFeatures,
  RunnerHealth,
  RunnerId,
  StartInput,
} from '@openlinear/execution-core';
import { buildRunnerProcessEnv } from '../../sandbox/env';
import { findOnPath, runShortCommand } from '../shared/binary';
import { RunnerUnavailableError } from '../shared/errors';
import type { ExitInfo } from '../shared/process-group';
import { ProcessAgentSession } from '../shared/process-session';
import { launchRunnerProcess, type RunnerProcess, type RunnerProcessSpec } from '../shared/sandboxed-process';
import { ensureProviderStore } from '../../providers/store';
import { resolveProviderBinary, runtimePathsFor } from '../../providers/detect';
import { listProviderModels } from '../../providers/models';
import { usesAcpChat, type ProviderDriver, type ProviderInstance } from '../../providers/types';
import { acpLaunchFor } from '../../providers/acp';
import { ensureAcpAgentInstalled, fetchAcpRegistry } from '../../providers/acp-registry';

const CAPABILITIES: RunnerCapabilities = {
  streamingDeltas: true,
  reasoningDeltas: false,
  permissionReply: false,
  interrupt: true,
  compact: false,
  revert: false,
  fork: false,
  cacheSplitUsage: false,
};

const FEATURES: RunnerFeatures = {
  resume: 'none',
  interrupt: 'process-abort',
  approvals: 'policy-only',
  models: { discovery: 'live', aliases: [], passthrough: true },
  maxContextTokens: null,
  usage: { cost: 'none', cacheSplit: false, reasoning: false, semantics: 'delta-per-turn' },
  isolation: 'sandbox-provider-process',
};

export interface CliRunnerSpec {
  id: Exclude<RunnerId, 'opencode' | 'claude-code' | 'codex'>;
  driver: ProviderDriver;
  binary: string;
  egressProviders: string[];
  argv(input: { model?: string; prompt: string }): string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

class CliTextSession extends ProcessAgentSession {
  private readonly id: string;
  private collected = '';

  constructor(id: string, signal: AbortSignal) {
    super({ signal });
    this.id = id;
    this.stdoutMode = 'text';
  }

  get externalId(): string {
    return this.id;
  }

  begin(proc: RunnerProcess): void {
    this.attach(proc);
    this.deferUntilConsumed(() => {
      this.closeStdin();
    });
  }

  notStarted(): void {
    this.finishNotStarted('signal');
  }

  protected onText(text: string): void {
    if (!text) return;
    this.collected += text;
    this.emit({ t: 'message.delta', text });
  }

  protected onStreamsClosed(exit: ExitInfo): boolean {
    if (exit.code === 0 && this.collected.trim()) {
      this.finish([], 'idle');
      return true;
    }
    return false;
  }

  protected onMessage(): void {
    // CLI runners stream plain text, not JSONL events.
  }

  protected eofFailure(): { code: string; message: string } {
    return { code: 'cli', message: this.stderrSummary() || 'The CLI exited without a reply' };
  }
}

class AcpRunSession extends ProcessAgentSession {
  private readonly id: string;
  private nextId = 1;
  private collected = '';
  private sessionId = '';
  private prompt = '';
  private model = '';
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  constructor(id: string, signal: AbortSignal) {
    super({ signal });
    this.id = id;
  }

  get externalId(): string {
    return this.sessionId || this.id;
  }

  begin(proc: RunnerProcess, prompt: string, model: string): void {
    this.prompt = prompt;
    this.model = model;
    this.attach(proc);
    this.deferUntilConsumed(() => {
      void this.runTurn().catch((error: unknown) => {
        if (this.finished) return;
        this.finish([
          { t: 'error', code: 'acp', message: error instanceof Error ? error.message : 'ACP turn failed', retryable: false },
        ], 'error');
      });
    });
  }

  notStarted(): void {
    this.finishNotStarted('signal');
  }

  protected onMessage(value: unknown): void {
    const message = asRecord(value);
    if (!message) return;
    if (typeof message.id === 'number' && this.pending.has(message.id)) {
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (!waiter) return;
      const error = asRecord(message.error);
      if (error) waiter.reject(new Error(typeof error.message === 'string' ? error.message : 'ACP request failed'));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method !== 'session/update') return;
    const params = asRecord(message.params);
    const update = asRecord(params?.update) ?? params;
    const content = asRecord(update?.content);
    const text = typeof content?.text === 'string' ? content.text : typeof update?.text === 'string' ? update.text : '';
    if (!text) return;
    this.collected += text;
    this.emit({ t: 'message.delta', text });
  }

  protected eofFailure(): { code: string; message: string } {
    return { code: 'acp', message: this.stderrSummary() || 'ACP stream closed before the turn ended' };
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    if (!this.writeLine({ jsonrpc: '2.0', id, method, params })) {
      return Promise.reject(new Error('ACP stdin closed'));
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  private async runTurn(): Promise<void> {
    await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'openlinear', version: '0.0.1' },
    });
    const session = asRecord(await this.request('session/new', {
      cwd: this.proc?.metadata.worktree ?? process.cwd(),
      mcpServers: [],
    }));
    this.sessionId = typeof session?.sessionId === 'string' ? session.sessionId : '';
    if (!this.sessionId) throw new Error('ACP agent did not start a session');
    if (this.model && this.model !== 'default') {
      await this.request('session/set_config_option', { sessionId: this.sessionId, configId: 'model', value: this.model }).catch(() => undefined);
    }
    const result = asRecord(await this.request('session/prompt', {
      sessionId: this.sessionId,
      prompt: [{ type: 'text', text: this.prompt }],
    }));
    const extra = typeof result?.text === 'string' ? result.text : '';
    if (extra && !this.collected) {
      this.collected = extra;
      this.emit({ t: 'message.delta', text: extra });
    }
    if (!this.collected.trim()) throw new Error('ACP agent did not return a reply');
    this.finish([], 'idle');
  }
}

export class CliAgentRunner implements AgentRunner {
  readonly capabilities = CAPABILITIES;
  readonly features = FEATURES;
  readonly id: CliRunnerSpec['id'];

  constructor(private readonly spec: CliRunnerSpec, private readonly env: NodeJS.ProcessEnv = process.env) {
    this.id = spec.id;
  }

  private instance(): ProviderInstance | undefined {
    return ensureProviderStore(this.env).instances.find((item) => item.driver === this.spec.driver && item.enabled);
  }

  private async resolveLaunch(): Promise<{ binary: string; argsPrefix: string[]; instance: ProviderInstance | undefined }> {
    const instance = this.instance();
    if (instance) {
      const resolved = resolveProviderBinary(instance, this.env);
      if (resolved) {
        return {
          binary: resolved,
          argsPrefix: usesAcpChat(instance.driver) ? acpLaunchFor(instance.driver, resolved).args : [],
          instance,
        };
      }
      if (instance.driver === 'acpRegistry' && instance.config.agentId) {
        const agents = await fetchAcpRegistry();
        const agent = agents.find((item) => item.id === instance.config.agentId);
        if (!agent) throw new RunnerUnavailableError(this.id, `${instance.displayName} is not in the ACP Registry`);
        const installed = await ensureAcpAgentInstalled(agent, this.env);
        return { binary: installed.binary, argsPrefix: installed.args, instance };
      }
    }
    if (this.spec.binary) {
      const found = findOnPath(this.spec.binary, this.env.PATH);
      if (found) {
        return {
          binary: found,
          argsPrefix: usesAcpChat(this.spec.driver) ? acpLaunchFor(this.spec.driver, found).args : [],
          instance,
        };
      }
    }
    throw new RunnerUnavailableError(this.id, `${this.spec.binary || this.spec.driver} is not installed`);
  }

  async healthCheck(): Promise<RunnerHealth> {
    try {
      const launch = await this.resolveLaunch();
      const version = await runShortCommand(launch.binary, ['--version'], { env: buildRunnerProcessEnv(this.env), timeoutMs: 10_000 });
      if (version.code !== 0) return { ok: false, binary: launch.binary, detail: `${this.spec.binary || this.spec.driver} --version failed` };
      return { ok: true, binary: launch.binary, version: version.stdout.trim().split('\n')[0] ?? null };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : `${this.spec.driver} unavailable` };
    }
  }

  async listModels(): Promise<ModelDescriptor[]> {
    const instance = this.instance();
    if (!instance) return [];
    const models = await listProviderModels(instance, this.env);
    return models.filter((model) => !model.hidden).map((model) => ({ id: model.slug, provider: this.id, name: model.name }));
  }

  async preflight(_input: { env: Record<string, string> }): Promise<void> {
    await this.resolveLaunch();
  }

  canResume(): boolean {
    return false;
  }

  async start(input: StartInput): Promise<AgentSession> {
    const prompt = `${input.systemContract}\n\n${input.prompt}`;
    const acp = usesAcpChat(this.spec.driver);
    const session = acp
      ? new AcpRunSession(input.runId || randomUUID(), input.signal)
      : new CliTextSession(input.runId || randomUUID(), input.signal);
    if (input.signal.aborted) {
      session.notStarted();
      return session;
    }
    const launch = await this.resolveLaunch();
    const argv = acp
      ? launch.argsPrefix
      : this.spec.argv({ model: input.model?.id, prompt });
    const home = launch.instance ? runtimePathsFor(launch.instance, this.env).effectiveHomePath : null;
    const processSpec: RunnerProcessSpec = {
      runner: this.id,
      worktree: input.worktreePath,
      binary: launch.binary,
      argv: () => argv,
      enforceEnv: (_dirs, context) => ({
        PATH: context.path,
        ...(launch.instance?.config.environment ?? {}),
      }),
      hostEnv: () => buildRunnerProcessEnv(this.env, launch.instance?.config.environment),
      egressProviders: this.spec.egressProviders,
      ...(home ? { sessionHomes: [home], readRoots: [home] } : {}),
    };
    const proc = await launchRunnerProcess(processSpec, { env: this.env });
    if (session instanceof AcpRunSession) session.begin(proc, prompt, input.model?.id ?? '');
    else session.begin(proc);
    return session;
  }

  async resume(_externalSessionId: string, input: ResumeInput): Promise<AgentSession> {
    return this.start({
      runId: randomUUID(),
      worktreePath: input.worktreePath,
      systemContract: '',
      prompt: input.prompt ?? 'Continue the previous task.',
      model: input.model,
      budgets: { wallClockMs: 30 * 60_000 },
      permissions: input.permissions ?? { default: 'allow' },
      sandbox: { cwd: input.worktreePath, env: {} },
      env: input.env ?? {},
      signal: input.signal,
    });
  }
}

export const CLI_RUNNER_SPECS: CliRunnerSpec[] = [
  {
    id: 'cursor',
    driver: 'cursor',
    binary: 'cursor-agent',
    egressProviders: [],
    argv: ({ model, prompt }) => ['-p', '--model', model ?? 'gpt-5', '--output-format', 'text', prompt],
  },
  {
    id: 'grok',
    driver: 'grok',
    binary: 'grok',
    egressProviders: ['xai'],
    argv: ({ model, prompt }) => ['-p', prompt, '--model', model ?? 'grok-4'],
  },
  {
    id: 'github-copilot',
    driver: 'githubCopilot',
    binary: 'copilot',
    egressProviders: ['github-copilot'],
    argv: ({ model, prompt }) => ['-p', prompt, ...(model ? ['--model', model] : [])],
  },
  {
    id: 'antigravity',
    driver: 'antigravity',
    binary: 'agy',
    egressProviders: ['google'],
    argv: ({ prompt }) => ['-p', prompt],
  },
  {
    id: 'kiro',
    driver: 'kiro',
    binary: 'kiro-cli',
    egressProviders: [],
    argv: ({ model, prompt }) => ['chat', '--model', model && model !== 'default' ? model : 'auto', '--no-interactive', prompt],
  },
  {
    id: 'pi',
    driver: 'pi',
    binary: 'pi',
    egressProviders: [],
    argv: ({ model, prompt }) => ['-p', ...(model ? ['--model', model] : []), prompt],
  },
  {
    id: 'muse',
    driver: 'muse',
    binary: 'muse',
    egressProviders: [],
    argv: ({ model, prompt }) => ['exec', ...(model ? ['--model', model] : []), '--approval-mode', 'never', prompt],
  },
  {
    id: 'fx',
    driver: 'fx',
    binary: 'fx',
    egressProviders: [],
    argv: ({ model, prompt }) => ['-p', prompt, ...(model && model !== 'default' ? ['--model', model] : [])],
  },
  {
    id: 'acp',
    driver: 'acpRegistry',
    binary: '',
    egressProviders: [],
    argv: ({ prompt }) => [prompt],
  },
];
