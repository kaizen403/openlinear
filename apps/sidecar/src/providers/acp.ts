import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
export interface AcpDiscoveredModel {
  slug: string;
  name: string;
  efforts?: Array<{ id: string; label: string }>;
  defaultEffort?: string;
}

export interface AcpLaunch {
  binary: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function effortLabel(id: string): string {
  return id.replace(/[-_]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

export function modelsFromAcpConfig(options: unknown): AcpDiscoveredModel[] {
  if (!Array.isArray(options)) return [];
  const modelOption = options.map(asRecord).find((item) => item && (item.id === 'model' || item.category === 'model'));
  const choices = modelOption && Array.isArray(modelOption.options) ? modelOption.options : [];
  const models: AcpDiscoveredModel[] = [];
  for (const choice of choices) {
    const row = asRecord(choice);
    if (!row) continue;
    const slug = typeof row.value === 'string' ? row.value.trim() : typeof row.id === 'string' ? row.id.trim() : '';
    if (!slug) continue;
    const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : slug;
    models.push({ slug, name });
  }
  const thought = options.map(asRecord).find((item) => item && (item.id === 'thought_level' || item.id === 'reasoningEffort' || item.category === 'thought_level'));
  if (thought && Array.isArray(thought.options) && models.length > 0) {
    const efforts = thought.options.flatMap((item) => {
      const row = asRecord(item);
      const id = typeof row?.value === 'string' ? row.value : typeof row?.id === 'string' ? row.id : '';
      return id ? [{ id, label: typeof row?.name === 'string' ? row.name : effortLabel(id) }] : [];
    });
    const current = typeof thought.currentValue === 'string' ? thought.currentValue : efforts[0]?.id;
    if (efforts.length) {
      return models.map((model) => ({ ...model, efforts, defaultEffort: current }));
    }
  }
  return models;
}

class AcpClient {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly notifications: JsonRpcMessage[] = [];
  private closed = false;

  constructor(private readonly child: ChildProcess) {
    const stdout = child.stdout;
    if (!stdout) throw new Error('ACP process has no stdout');
    const lines = createInterface({ input: stdout });
    lines.on('line', (line) => this.onLine(line));
    child.once('exit', () => {
      this.closed = true;
      for (const waiter of this.pending.values()) waiter.reject(new Error('ACP process exited'));
      this.pending.clear();
    });
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      return;
    }
    if (typeof message.id === 'number' && this.pending.has(message.id)) {
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (!waiter) return;
      if (message.error) waiter.reject(new Error(message.error.message || 'ACP request failed'));
      else waiter.resolve(message.result);
      return;
    }
    this.notifications.push(message);
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('ACP process exited'));
    const id = this.nextId++;
    const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.child.stdin?.write(payload);
    });
  }

  notify(method: string, params: unknown): void {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  takeNotifications(): JsonRpcMessage[] {
    return this.notifications.splice(0, this.notifications.length);
  }
}

async function withAcp<T>(launch: AcpLaunch, timeoutMs: number, run: (client: AcpClient) => Promise<T>): Promise<T> {
  const child = spawn(launch.binary, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const client = new AcpClient(child);
  const killer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
  try {
    return await run(client);
  } finally {
    clearTimeout(killer);
    child.kill('SIGTERM');
  }
}

export async function initializeAcp(launch: AcpLaunch, timeoutMs = 12_000): Promise<{ version: string | null; models: AcpDiscoveredModel[] }> {
  return withAcp(launch, timeoutMs + 2_000, async (client) => {
    const initialized = asRecord(await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'openlinear', version: '0.0.1' },
    }, timeoutMs));
    const agentInfo = asRecord(initialized?.agentInfo);
    const version = typeof agentInfo?.version === 'string' ? agentInfo.version : null;
    const cwd = launch.cwd ?? process.cwd();
    try {
      const session = asRecord(await client.request('session/new', { cwd, mcpServers: [] }, timeoutMs));
      const models = modelsFromAcpConfig(session?.configOptions ?? session?.models);
      return { version, models };
    } catch {
      return { version, models: [] };
    }
  });
}

export async function promptAcp(
  launch: AcpLaunch,
  prompt: string,
  model: string,
  timeoutMs = 120_000,
  onDelta?: (text: string) => void,
): Promise<string> {
  return withAcp(launch, timeoutMs + 2_000, async (client) => {
    await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'openlinear', version: '0.0.1' },
    }, 12_000);
    const session = asRecord(await client.request('session/new', { cwd: launch.cwd ?? process.cwd(), mcpServers: [] }, 12_000));
    const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : '';
    if (!sessionId) throw new Error('ACP agent did not start a session');
    if (model && model !== 'default') {
      await client.request('session/set_config_option', { sessionId, configId: 'model', value: model }, 12_000).catch(() => undefined);
    }
    let collected = '';
    const promptPromise = client.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: prompt }],
    }, timeoutMs);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      for (const note of client.takeNotifications()) {
        if (note.method !== 'session/update') continue;
        const params = asRecord(note.params);
        const update = asRecord(params?.update) ?? params;
        const content = asRecord(update?.content);
        const text = typeof content?.text === 'string' ? content.text : typeof update?.text === 'string' ? update.text : '';
        if (text) {
          collected += text;
          onDelta?.(text);
        }
      }
      const settled = await Promise.race([
        promptPromise.then((value) => ({ done: true as const, value })),
        new Promise<{ done: false }>((resolve) => setTimeout(() => resolve({ done: false }), 50)),
      ]);
      if (settled.done) {
        const result = asRecord(settled.value);
        const extra = typeof result?.text === 'string' ? result.text : '';
        if (extra && !collected) {
          collected = extra;
          onDelta?.(extra);
        }
        break;
      }
    }
    await promptPromise.catch(() => undefined);
    if (!collected.trim()) throw new Error('ACP agent did not return a reply');
    return collected.trim();
  });
}

export function acpLaunchFor(driver: string, binary: string, extraArgs: string[] = []): { args: string[] } {
  if (driver === 'antigravity') return { args: ['acp', ...extraArgs] };
  if (driver === 'kiro') return { args: ['acp', '--agent-engine=v3', '--auth-method=cli', ...extraArgs] };
  if (driver === 'fx') return { args: ['acp', ...extraArgs] };
  if (driver === 'muse') return { args: ['acp', ...extraArgs] };
  return { args: extraArgs };
}
