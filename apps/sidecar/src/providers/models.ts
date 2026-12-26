import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runShortCommand } from '../runners/shared/binary';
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
  if (instance.driver === 'claudeAgent') return [...CLAUDE_MODELS];

  const binary = resolveProviderBinary(instance, env);
  if (!binary) return [];
  const paths = runtimePathsFor(instance, env);
  const extra: Record<string, string> = { ...instance.config.environment };
  if (paths.effectiveHomePath && instance.driver === 'cursor') extra.CURSOR_CONFIG_DIR = paths.effectiveHomePath;

  if (instance.driver === 'opencode') {
    const result = await runShortCommand(binary, ['models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
    return parseOpenCodeModels(`${result.stdout}\n${result.stderr}`);
  }
  if (instance.driver === 'grok') {
    const result = await runShortCommand(binary, ['models'], { env: hostEnv(env, extra), timeoutMs: 12_000 });
    return parseListedModels(`${result.stdout}\n${result.stderr}`).map((model) => grokModel(model.slug, model.name));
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
