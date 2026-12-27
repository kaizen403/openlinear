import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runShortCommand } from '../runners/shared/binary';
import { acpLaunchFor, initializeAcp } from './acp';
import { ensureAcpAgentInstalled, fetchAcpRegistry } from './acp-registry';
import { resolveCodexHomeLayout } from './codex-home';
import { resolveProviderBinary, runtimePathsFor } from './detect';
import { resolveUserHome } from './paths';
import type { ProviderEffortOption, ProviderInstance, ProviderModel } from './types';

export interface DiscoveredModel {
  slug: string;
  name: string;
  efforts?: ProviderEffortOption[];
  defaultEffort?: string;
  contextWindow?: number;
  maxContextWindow?: number;
  supportsFast?: boolean;
}

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
};

const CLAUDE_EFFORTS: ProviderEffortOption[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra High' },
  { id: 'max', label: 'Max' },
];

const GROK_EFFORTS: ProviderEffortOption[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra High' },
];

const CLAUDE_MODELS: ReadonlyArray<DiscoveredModel> = [
  claudeModel('claude-opus-5-6', 'Claude Opus 5.6', 'medium'),
  claudeModel('claude-sonnet-5-6', 'Claude Sonnet 5.6', 'medium'),
  claudeModel('claude-opus-5-5', 'Claude Opus 5.5', 'medium', true),
  claudeModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'high'),
  claudeModel('claude-fable-5-2', 'Claude Fable 5.2', 'medium', true),
  claudeModel('claude-fable-5-1', 'Claude Fable 5.1', 'medium'),
  claudeModel('claude-haiku-5-5', 'Claude Haiku 5.5', 'medium'),
  claudeModel('opus', 'Opus', 'medium'),
  claudeModel('sonnet', 'Sonnet', 'medium'),
  claudeModel('fable', 'Fable', 'medium', true),
];

const cache = new Map<string, { at: number; models: DiscoveredModel[] }>();
const CACHE_MS = 30_000;

function claudeModel(slug: string, name: string, defaultEffort: string, supportsFast = false): DiscoveredModel {
  return {
    slug,
    name,
    efforts: CLAUDE_EFFORTS,
    defaultEffort,
    contextWindow: 1_000_000,
    supportsFast,
  };
}

function grokModel(slug: string, name: string): DiscoveredModel {
  return {
    slug,
    name,
    efforts: GROK_EFFORTS,
    defaultEffort: 'high',
    contextWindow: 256_000,
  };
}

function hostEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
  const home = resolveUserHome(env);
  return {
    PATH: env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    USER: env.USER ?? '',
    LANG: env.LANG ?? 'en_US.UTF-8',
    ...extra,
  };
}

function uniqueModels(models: DiscoveredModel[]): DiscoveredModel[] {
  const seen = new Set<string>();
  const out: DiscoveredModel[] = [];
  for (const model of models) {
    const slug = model.slug.trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ ...model, slug, name: model.name.trim() || slug });
  }
  return out;
}

function effortLabel(id: string): string {
  return EFFORT_LABELS[id] ?? id.replace(/[-_]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function parseCodexEfforts(value: unknown): ProviderEffortOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const effort = (item as { effort?: unknown }).effort;
    if (typeof effort !== 'string' || !effort.trim()) return [];
    const id = effort.trim();
    return [{ id, label: effortLabel(id) }];
  });
}

function codexSupportsFast(row: { additional_speed_tiers?: unknown; service_tiers?: unknown }): boolean {
  if (Array.isArray(row.additional_speed_tiers) && row.additional_speed_tiers.some((item) => item === 'fast')) return true;
  if (!Array.isArray(row.service_tiers)) return false;
  return row.service_tiers.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const tier = item as { id?: unknown; name?: unknown };
    return tier.id === 'fast' || tier.id === 'priority' || (typeof tier.name === 'string' && /fast/i.test(tier.name));
  });
}

export function parseCodexModelsCache(raw: unknown): DiscoveredModel[] {
  if (!raw || typeof raw !== 'object') return [];
  const models = (raw as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  return uniqueModels(models.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as {
      slug?: unknown;
      display_name?: unknown;
      visibility?: unknown;
      supported_reasoning_levels?: unknown;
      default_reasoning_level?: unknown;
      additional_speed_tiers?: unknown;
      service_tiers?: unknown;
      context_window?: unknown;
      max_context_window?: unknown;
    };
    if (typeof row.slug !== 'string' || !row.slug.trim()) return [];
    if (row.visibility === 'hide') return [];
    const name = typeof row.display_name === 'string' && row.display_name.trim() ? row.display_name.trim() : row.slug.trim();
    const efforts = parseCodexEfforts(row.supported_reasoning_levels);
    const defaultEffort = typeof row.default_reasoning_level === 'string' && row.default_reasoning_level.trim()
      ? row.default_reasoning_level.trim()
      : efforts[0]?.id;
    const contextWindow = asPositiveInt(row.context_window);
    const maxContextWindow = asPositiveInt(row.max_context_window);
    return [{
      slug: row.slug.trim(),
      name,
      ...(efforts.length ? { efforts, defaultEffort } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxContextWindow ? { maxContextWindow } : {}),
      ...(codexSupportsFast(row) ? { supportsFast: true } : {}),
    }];
  }));
}

export function parseOpenCodeModels(text: string): DiscoveredModel[] {
  return uniqueModels(text.split('\n').flatMap((line) => {
    const slug = line.trim();
    if (!slug || slug.startsWith('#') || /\s/.test(slug)) return [];
    const name = slug.includes('/') ? slug.slice(slug.indexOf('/') + 1) : slug;
    return [{ slug, name }];
  }));
}

export function parseListedModels(text: string): DiscoveredModel[] {
  const models: DiscoveredModel[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim().replace(/^[-*]\s+/, '');
    if (!trimmed) continue;
    if (/^(available models|default model|you are not authenticated)/i.test(trimmed)) continue;
    const starred = trimmed.replace(/^\*\s+/, '');
    const withoutDefault = starred.replace(/\s+\(default\)$/i, '');
    const match = /^([A-Za-z0-9._:/-]+)(?:\s+[|-]\s+|\s{2,})(.+)$/.exec(withoutDefault)
      ?? /^([A-Za-z0-9._:/-]+)$/.exec(withoutDefault);
    if (!match) continue;
    models.push({ slug: match[1], name: (match[2] ?? match[1]).trim() });
  }
  return uniqueModels(models);
}

const KIRO_MODEL_EFFORT: Readonly<Record<string, { levels: string[]; defaultLevel: string }>> = {
  'claude-fable-5.1': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high' },
  'claude-opus-5.5': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'medium' },
  'claude-opus-5': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high' },
  'claude-sonnet-5.5': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high' },
  'claude-sonnet-5': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high' },
  'gpt-5.6-sol': { levels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high' },
  'kimi-k3': { levels: ['low', 'high', 'max'], defaultLevel: 'max' },
};

const FX_BACKENDS = [
  { id: 'gateway', name: 'Vercel AI Gateway' },
  { id: 'google', name: 'Google' },
  { id: 'codex', name: 'Codex subscription' },
  { id: 'grok', name: 'Grok subscription' },
] as const;

const MUSE_EFFORTS: ProviderEffortOption[] = [
  { id: 'minimal', label: 'Minimal' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra High' },
  { id: 'max', label: 'Max' },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseClaudeCatalog(raw: unknown): DiscoveredModel[] {
  const root = asRecord(raw);
  const catalog = asRecord(root?.catalog) ?? root;
  const config = asRecord(catalog?.config) ?? catalog;
  const models = Array.isArray(config?.models) ? config.models : Array.isArray(root?.models) ? root.models : [];
  return uniqueModels(models.flatMap((item) => {
    const row = asRecord(item);
    const slug = typeof row?.id === 'string' ? row.id.trim() : typeof row?.slug === 'string' ? row.slug.trim() : '';
    if (!slug) return [];
    const name = typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : slug;
    const runtime = asRecord(row?.runtime);
    const thinking = asRecord(row?.thinking);
    const effortOptions = Array.isArray(thinking?.effort_options) ? thinking.effort_options : [];
    const efforts = effortOptions.flatMap((option) => {
      const entry = asRecord(option);
      const id = typeof entry?.id === 'string' ? entry.id : '';
      return id ? [{ id, label: typeof entry?.name === 'string' ? entry.name : effortLabel(id) }] : [];
    });
    const runtimeEfforts = Array.isArray(runtime?.effort_levels)
      ? runtime.effort_levels.flatMap((level) => typeof level === 'string' ? [{ id: level, label: effortLabel(level) }] : [])
      : [];
    const resolvedEfforts = efforts.length ? efforts : runtimeEfforts.length ? runtimeEfforts : CLAUDE_EFFORTS;
    const defaultEffort = typeof runtime?.default_effort === 'string' ? runtime.default_effort : 'medium';
    const contextWindow = asPositiveInt(runtime?.max_input_tokens) ?? 1_000_000;
    const supportsFast = Boolean(asRecord(row?.fast_mode));
    return [{
      slug,
      name,
      efforts: resolvedEfforts,
      defaultEffort,
      contextWindow,
      ...(supportsFast ? { supportsFast: true } : {}),
    }];
  }));
}

function readClaudeCatalog(instance: ProviderInstance, env: NodeJS.ProcessEnv): DiscoveredModel[] {
  const home = runtimePathsFor(instance, env).effectiveHomePath ?? join(resolveUserHome(env), '.claude');
  const dir = join(home, 'cache', 'model-catalog');
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.json') && !name.includes('failed') && name !== 'published-floor.json')
    .map((name) => join(dir, name));
  for (const file of files) {
    try {
      const models = parseClaudeCatalog(JSON.parse(readFileSync(file, 'utf8')));
      if (models.length > 0) return models;
    } catch {
      // Try the next catalog file.
    }
  }
  return [];
}

export function parseKiroModels(raw: unknown): DiscoveredModel[] {
  const root = asRecord(raw);
  const models = Array.isArray(root?.models) ? root.models : [];
  const defaultId = typeof root?.default_model === 'string' ? root.default_model : 'auto';
  const listed = models.flatMap((item) => {
    const row = asRecord(item);
    const slug = typeof row?.model_id === 'string' ? row.model_id.trim() : '';
    if (!slug) return [];
    const name = typeof row?.model_name === 'string' && row.model_name.trim() ? row.model_name.trim() : slug;
    const effort = KIRO_MODEL_EFFORT[slug];
    return [{
      slug,
      name,
      ...(effort ? { efforts: effort.levels.map((id) => ({ id, label: effortLabel(id) })), defaultEffort: effort.defaultLevel } : {}),
    }];
  });
  if (listed.length === 0) return [{ slug: 'default', name: 'Kiro default' }];
  const listedDefault = listed.find((model) => model.slug === defaultId);
  const rest = listed.filter((model) => model.slug !== defaultId);
  return uniqueModels([
    { slug: 'default', name: listedDefault?.name ?? 'Kiro default' },
    ...rest,
  ]);
}

export function parseFxModels(raw: unknown, backendId: string, backendName: string): DiscoveredModel[] {
  const root = asRecord(raw);
  const ids = Array.isArray(root?.ids) ? root.ids.flatMap((id) => typeof id === 'string' && id.trim() ? [id.trim()] : []) : [];
  const meta = new Map<string, { name: string; efforts?: ProviderEffortOption[] }>();
  if (Array.isArray(root?.models)) {
    for (const item of root.models) {
      const row = asRecord(item);
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      if (!id) continue;
      const efforts = Array.isArray(row?.efforts)
        ? row.efforts.flatMap((level) => typeof level === 'string' ? [{ id: level, label: effortLabel(level) }] : [])
        : undefined;
      meta.set(id, {
        name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : id,
        ...(efforts?.length ? { efforts } : {}),
      });
    }
  }
  return uniqueModels(ids.map((id) => {
    const info = meta.get(id);
    return {
      slug: `${backendId}/${id}`,
      name: `${backendName}: ${info?.name ?? id}`,
      ...(info?.efforts ? { efforts: info.efforts, defaultEffort: info.efforts.find((item) => item.id === 'medium')?.id ?? info.efforts[0]?.id } : {}),
    };
  }));
}

export function parseMuseCatalog(raw: unknown): DiscoveredModel[] {
  const root = asRecord(raw);
  const rows = Array.isArray(root?.rows) ? root.rows : Array.isArray(root?.models) ? root.models : [];
  return uniqueModels(rows.flatMap((item) => {
    const row = asRecord(item);
    const slug = typeof row?.model_id === 'string' ? row.model_id.trim() : typeof row?.modelId === 'string' ? row.modelId.trim() : '';
    if (!slug || row?.visibility === 'hidden') return [];
    const label = typeof row?.display_label === 'string' && row.display_label.trim()
      ? row.display_label.trim()
      : typeof row?.displayLabel === 'string' && row.displayLabel.trim()
        ? row.displayLabel.trim()
        : slug;
    const variants = Array.isArray(row?.reasoning_effort_variants) ? row.reasoning_effort_variants : Array.isArray(row?.reasoningEffortVariants) ? row.reasoningEffortVariants : [];
    const efforts = variants.flatMap((variant) => {
      const entry = asRecord(variant);
      const id = typeof entry?.tier === 'string' ? entry.tier : '';
      return id ? [{ id, label: effortLabel(id) }] : [];
    });
    const contextWindow = asPositiveInt(row?.context_limit) ?? asPositiveInt(row?.contextWindow);
    return [{
      slug,
      name: label,
      efforts: efforts.length ? efforts : MUSE_EFFORTS,
      defaultEffort: typeof row?.defaultReasoningEffort === 'string' ? row.defaultReasoningEffort : 'high',
      ...(contextWindow ? { contextWindow } : {}),
    }];
  }));
}

export function parsePiModels(raw: unknown): DiscoveredModel[] {
  const root = asRecord(raw);
  const data = asRecord(root?.data) ?? root;
  const models = Array.isArray(data?.models) ? data.models : Array.isArray(root?.models) ? root.models : Array.isArray(raw) ? raw : [];
  return uniqueModels(models.flatMap((item) => {
    const row = asRecord(item);
    const provider = typeof row?.provider === 'string' ? row.provider.trim() : '';
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    const slug = provider && id
      ? `${provider}/${id}`
      : typeof row?.slug === 'string' ? row.slug.trim() : id || (typeof row?.model === 'string' ? row.model.trim() : '');
    if (!slug) return [];
    const name = typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : slug;
    const thinking = Array.isArray(row?.thinkingLevels) ? row.thinkingLevels : Array.isArray(row?.efforts) ? row.efforts : [];
    const efforts = thinking.flatMap((level) => typeof level === 'string' ? [{ id: level, label: effortLabel(level) }] : []);
    return [{ slug, name, ...(efforts.length ? { efforts, defaultEffort: efforts[0]?.id } : {}) }];
  }));
}

export function parseCopilotModels(raw: unknown): DiscoveredModel[] {
  const root = asRecord(raw);
  const models = Array.isArray(root?.models) ? root.models : Array.isArray(raw) ? raw : [];
  return uniqueModels(models.flatMap((item) => {
    if (typeof item === 'string' && item.trim()) return [{ slug: item.trim(), name: item.trim() }];
    const row = asRecord(item);
    const provider = typeof row?.provider === 'string' ? row.provider.trim() : '';
    const id = typeof row?.id === 'string' ? row.id.trim() : typeof row?.slug === 'string' ? row.slug.trim() : '';
    const slug = provider && id && !id.startsWith(`${provider}/`) ? `${provider}/${id}` : id;
    if (!slug) return [];
    const name = typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : slug;
    const efforts = Array.isArray(row?.supportedReasoningEfforts)
      ? row.supportedReasoningEfforts.flatMap((level) => typeof level === 'string' ? [{ id: level, label: effortLabel(level) }] : [])
      : [];
    return [{ slug, name, ...(efforts.length ? { efforts, defaultEffort: efforts[0]?.id } : {}) }];
  }));
}

function readMuseCatalog(env: NodeJS.ProcessEnv): DiscoveredModel[] {
  const dir = join(resolveUserHome(env), '.local', 'share', 'muse', 'model-catalog');
  if (!existsSync(dir)) return [];
  for (const name of readdirSync(dir).filter((item) => item.endsWith('.json'))) {
    try {
      const models = parseMuseCatalog(JSON.parse(readFileSync(join(dir, name), 'utf8')));
      if (models.length > 0) return models;
    } catch {
      // Try the next catalog file.
    }
  }
  return [];
}

function readCopilotOwnModels(instance: ProviderInstance, env: NodeJS.ProcessEnv): DiscoveredModel[] {
  const home = runtimePathsFor(instance, env).effectiveHomePath ?? join(resolveUserHome(env), '.copilot');
  const file = join(home, 'providers.json');
  if (!existsSync(file)) return [];
  try {
    return parseCopilotModels(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

async function piRpcModels(binary: string, env: Record<string, string>): Promise<DiscoveredModel[]> {
  return new Promise((resolve) => {
    const child = spawn(binary, ['--mode', 'rpc'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve([]);
    }, 12_000);
    const finish = (models: DiscoveredModel[]) => {
      clearTimeout(timer);
      child.kill('SIGTERM');
      resolve(models);
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as { type?: unknown; success?: unknown; data?: unknown };
          if (parsed.type === 'response' && parsed.success === false) continue;
          const models = parsePiModels(parsed.data ?? parsed);
          if (models.length > 0) finish(models);
        } catch {
          // Keep reading.
        }
      }
    });
    child.once('error', () => finish([]));
    child.once('exit', () => finish([]));
    child.stdin?.write(`${JSON.stringify({ id: 'ol-state', type: 'get_state' })}\n`);
    child.stdin?.write(`${JSON.stringify({ id: 'ol-models', type: 'get_available_models' })}\n`);
  });
}

async function discoverFxModels(binary: string, env: NodeJS.ProcessEnv, extra: Record<string, string>): Promise<DiscoveredModel[]> {
  const models: DiscoveredModel[] = [{ slug: 'default', name: 'Default' }];
  for (const backend of FX_BACKENDS) {
    const backendEnv = hostEnv(env, { ...extra, FX_PROVIDER: backend.id, FX_MODEL: 'default' });
    const status = await runShortCommand(binary, ['status', '--json'], { env: backendEnv, timeoutMs: 8_000 });
    let signedIn = true;
    try {
      const parsed = JSON.parse(status.stdout) as { auth?: unknown };
      if (parsed.auth === 'missing') signedIn = false;
    } catch {
      signedIn = status.code === 0;
    }
    if (!signedIn) continue;
    const listed = await runShortCommand(binary, ['models', '--json'], { env: backendEnv, timeoutMs: 8_000 });
    try {
      models.push(...parseFxModels(JSON.parse(listed.stdout), backend.id, backend.name));
    } catch {
      models.push(...parseListedModels(`${listed.stdout}\n${listed.stderr}`).map((model) => ({
        ...model,
        slug: `${backend.id}/${model.slug}`,
        name: `${backend.name}: ${model.name}`,
      })));
    }
  }
  return uniqueModels(models);
}

async function discoverAcpModels(instance: ProviderInstance, binary: string, env: NodeJS.ProcessEnv, extra: Record<string, string>): Promise<DiscoveredModel[]> {
  const launch = acpLaunchFor(instance.driver, binary);
  const result = await initializeAcp({
    binary,
    args: [...launch.args, ...instance.config.launchArgs.split(/\s+/).filter(Boolean)],
    env: hostEnv(env, extra) as NodeJS.ProcessEnv,
  });
  return result.models;
}

function readCodexModels(instance: ProviderInstance, env: NodeJS.ProcessEnv): DiscoveredModel[] {
  const layout = resolveCodexHomeLayout({
    homePath: instance.config.homePath,
    shadowHomePath: instance.config.shadowHomePath,
  }, env);
  for (const home of [layout.effectiveHomePath, layout.sharedHomePath]) {
    const path = join(home, 'models_cache.json');
    if (!existsSync(path)) continue;
    try {
      return parseCodexModelsCache(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      // Try the next home.
    }
  }
  return [];
}

async function discoverDriverModels(
  instance: ProviderInstance,
  env: NodeJS.ProcessEnv,
): Promise<DiscoveredModel[]> {
  if (instance.driver === 'codex') return readCodexModels(instance, env);
  if (instance.driver === 'claudeAgent') {
    const live = readClaudeCatalog(instance, env);
    return live.length > 0 ? live : [...CLAUDE_MODELS];
  }

  const paths = runtimePathsFor(instance, env);
  const extra: Record<string, string> = { ...instance.config.environment };
  if (paths.effectiveHomePath && instance.driver === 'cursor') extra.CURSOR_CONFIG_DIR = paths.effectiveHomePath;
  if (paths.effectiveHomePath && instance.driver === 'githubCopilot') extra.COPILOT_HOME = paths.effectiveHomePath;
  if (paths.effectiveHomePath && instance.driver === 'fx') extra.FX_HOME = paths.effectiveHomePath;

  if (instance.driver === 'muse') {
    const cached = readMuseCatalog(env);
    const binary = resolveProviderBinary(instance, env);
    if (binary) {
      const listed = await runShortCommand(binary, ['exec', '--list-models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
      const fromCli = parseListedModels(`${listed.stdout}\n${listed.stderr}`).map((model) => {
        const rich = cached.find((item) => item.slug === model.slug);
        return rich ?? { ...model, efforts: MUSE_EFFORTS, defaultEffort: 'high' };
      });
      if (fromCli.length > 0) return fromCli;
    }
    return cached;
  }

  if (instance.driver === 'acpRegistry') {
    let binary = resolveProviderBinary(instance, env);
    let args: string[] = [];
    if (!binary && instance.config.agentId) {
      const agents = await fetchAcpRegistry();
      const agent = agents.find((item) => item.id === instance.config.agentId);
      if (agent) {
        const installed = await ensureAcpAgentInstalled(agent, env);
        binary = installed.binary;
        args = installed.args;
      }
    }
    if (!binary) return [];
    return discoverAcpModels({ ...instance, config: { ...instance.config, launchArgs: [instance.config.launchArgs, ...args].filter(Boolean).join(' ') } }, binary, env, extra);
  }

  const binary = resolveProviderBinary(instance, env);
  if (!binary) return instance.driver === 'githubCopilot' ? readCopilotOwnModels(instance, env) : [];

  if (instance.driver === 'opencode') {
    const result = await runShortCommand(binary, ['models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
    return parseOpenCodeModels(`${result.stdout}\n${result.stderr}`);
  }
  if (instance.driver === 'grok') {
    const result = await runShortCommand(binary, ['models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
    return parseListedModels(`${result.stdout}\n${result.stderr}`).map((model) => grokModel(model.slug, model.name));
  }
  if (instance.driver === 'kiro') {
    const whoami = await runShortCommand(binary, ['whoami', '--format', 'json'], {
      env: hostEnv(env, { ...extra, KIRO_NO_AUTO_UPDATE: '1' }),
      timeoutMs: 10_000,
    });
    if (whoami.stdout.includes('"account":null') || whoami.code !== 0) return [];
    const listed = await runShortCommand(binary, ['chat', '--list-models', '--format', 'json'], {
      env: hostEnv(env, { ...extra, KIRO_NO_AUTO_UPDATE: '1' }),
      timeoutMs: 12_000,
    });
    try {
      return parseKiroModels(JSON.parse(listed.stdout));
    } catch {
      return parseListedModels(`${listed.stdout}\n${listed.stderr}`);
    }
  }
  if (instance.driver === 'pi') {
    const models = await piRpcModels(binary, hostEnv(env, extra));
    if (models.length > 0) return models;
  }
  if (instance.driver === 'fx') return discoverFxModels(binary, env, extra);
  if (instance.driver === 'githubCopilot') {
    const own = readCopilotOwnModels(instance, env);
    const listed = await runShortCommand(binary, ['--list-models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
    try {
      return uniqueModels([...parseCopilotModels(JSON.parse(listed.stdout)), ...own]);
    } catch {
      return uniqueModels([...parseListedModels(`${listed.stdout}\n${listed.stderr}`), ...own]);
    }
  }
  if (instance.driver === 'antigravity') {
    const models = await discoverAcpModels(instance, binary, env, extra);
    if (models.length > 0) return models;
  }
  const listed = await runShortCommand(binary, ['--list-models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
  const fromFlag = parseListedModels(`${listed.stdout}\n${listed.stderr}`);
  if (fromFlag.length > 0) return fromFlag;
  const named = await runShortCommand(binary, ['models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
  return parseListedModels(`${named.stdout}\n${named.stderr}`);
}

export function mergeProviderModels(
  discovered: DiscoveredModel[],
  instance: ProviderInstance,
): ProviderModel[] {
  const hidden = new Set(instance.config.hiddenModels);
  const custom = instance.config.customModels.map((model) => ({ slug: model.slug, name: model.name, isCustom: true }));
  const builtIn = discovered.map((model) => ({ ...model, isCustom: false }));
  const merged = uniqueModels([...builtIn, ...custom]).map((model) => {
    const customMatch = custom.find((item) => item.slug === model.slug);
    const discoveredMatch = discovered.find((item) => item.slug === model.slug);
    return {
      slug: model.slug,
      name: customMatch?.name ?? model.name,
      isCustom: Boolean(customMatch),
      hidden: hidden.has(model.slug),
      ...(discoveredMatch?.efforts ? { efforts: discoveredMatch.efforts } : {}),
      ...(discoveredMatch?.defaultEffort ? { defaultEffort: discoveredMatch.defaultEffort } : {}),
      ...(discoveredMatch?.contextWindow ? { contextWindow: discoveredMatch.contextWindow } : {}),
      ...(discoveredMatch?.maxContextWindow ? { maxContextWindow: discoveredMatch.maxContextWindow } : {}),
      ...(discoveredMatch?.supportsFast ? { supportsFast: true } : {}),
    };
  });
  return merged;
}

export async function listProviderModels(
  instance: ProviderInstance,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProviderModel[]> {
  const key = `${instance.id}:${instance.driver}:${instance.config.binaryPath}:${instance.config.homePath}:${instance.config.shadowHomePath}`;
  const hit = cache.get(key);
  let discovered = hit && Date.now() - hit.at < CACHE_MS ? hit.models : null;
  if (!discovered) {
    try {
      discovered = await discoverDriverModels(instance, env);
    } catch {
      discovered = [];
    }
    cache.set(key, { at: Date.now(), models: discovered });
  }
  return mergeProviderModels(discovered, instance);
}

export function visibleProviderModels(models: ProviderModel[]): ProviderModel[] {
  return models.filter((model) => !model.hidden);
}
