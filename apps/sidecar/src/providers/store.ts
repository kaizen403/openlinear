import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sidecarAppDataDir } from '../config/app-data';
import {
  DRIVER_LABELS,
  emptyConfig,
  isProviderDriver,
  type ProviderDriver,
  type ProviderInstance,
  type ProviderInstanceConfig,
  type ProviderModelSelection,
  type ProviderStoreFile,
} from './types';

const DEFAULT_IDS: readonly ProviderDriver[] = ['codex', 'claudeAgent', 'cursor', 'grok', 'opencode'];

export function providerStorePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(sidecarAppDataDir(env), 'providers.json');
}

export function defaultInstances(): ProviderInstance[] {
  return DEFAULT_IDS.map((driver) => ({
    id: driver,
    driver,
    displayName: DRIVER_LABELS[driver],
    enabled: true,
    config: emptyConfig(driver),
  }));
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asEnvironment(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (typeof entry === 'string' && !entry.includes('\0')) out[key] = entry;
  }
  return out;
}

function normalizeConfig(driver: ProviderDriver, value: unknown): ProviderInstanceConfig {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const defaults = emptyConfig(driver);
  return {
    binaryPath: asString(raw.binaryPath, defaults.binaryPath) || defaults.binaryPath,
    homePath: asString(raw.homePath),
    shadowHomePath: driver === 'codex' ? asString(raw.shadowHomePath) : '',
    launchArgs: asString(raw.launchArgs),
    environment: asEnvironment(raw.environment),
    customModels: Array.isArray(raw.customModels)
      ? raw.customModels.flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const slug = asString((item as { slug?: unknown }).slug).trim();
        const name = asString((item as { name?: unknown }).name).trim() || slug;
        return slug ? [{ slug, name }] : [];
      })
      : [],
    hiddenModels: Array.isArray(raw.hiddenModels)
      ? raw.hiddenModels.flatMap((item) => typeof item === 'string' && item.trim() ? [item.trim()] : [])
      : [],
  };
}

function normalizeSelection(value: unknown): ProviderModelSelection | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { instanceId?: unknown; model?: unknown; effort?: unknown; contextWindow?: unknown; fast?: unknown };
  const instanceId = asString(raw.instanceId).trim();
  const model = asString(raw.model).trim();
  if (!instanceId || !model) return null;
  const effort = asString(raw.effort).trim();
  const contextWindow = typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0
    ? Math.round(raw.contextWindow)
    : undefined;
  return {
    instanceId,
    model,
    ...(effort ? { effort } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(typeof raw.fast === 'boolean' ? { fast: raw.fast } : {}),
  };
}

function normalizeInstance(value: unknown): ProviderInstance | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (!isProviderDriver(raw.driver)) return null;
  const id = asString(raw.id).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) return null;
  return {
    id,
    driver: raw.driver,
    displayName: asString(raw.displayName, DRIVER_LABELS[raw.driver]).trim() || DRIVER_LABELS[raw.driver],
    enabled: raw.enabled !== false,
    accentColor: typeof raw.accentColor === 'string' ? raw.accentColor : undefined,
    config: normalizeConfig(raw.driver, raw.config),
  };
}

export function readProviderStore(env: NodeJS.ProcessEnv = process.env): ProviderStoreFile | null {
  const path = providerStorePath(env);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { instances?: unknown; defaultModelSelection?: unknown };
    const instances = Array.isArray(parsed.instances)
      ? parsed.instances.map(normalizeInstance).filter((item): item is ProviderInstance => item !== null)
      : [];
    return { version: 1, instances, defaultModelSelection: normalizeSelection(parsed.defaultModelSelection) };
  } catch {
    return { version: 1, instances: defaultInstances(), defaultModelSelection: null };
  }
}

export function writeProviderStore(store: ProviderStoreFile, env: NodeJS.ProcessEnv = process.env): void {
  const dir = sidecarAppDataDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(providerStorePath(env), `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
}

export function ensureProviderStore(env: NodeJS.ProcessEnv = process.env): ProviderStoreFile {
  const existing = readProviderStore(env);
  if (existing && existing.instances.length > 0) {
    const ids = new Set(existing.instances.map((item) => item.id));
    const missing = defaultInstances().filter((item) => !ids.has(item.id));
    if (missing.length === 0) return existing;
    const next = { version: 1 as const, instances: [...existing.instances, ...missing], defaultModelSelection: existing.defaultModelSelection };
    writeProviderStore(next, env);
    return next;
  }
  const created = { version: 1 as const, instances: defaultInstances(), defaultModelSelection: null };
  writeProviderStore(created, env);
  return created;
}

export function extraCodexShadowHome(instanceId: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(sidecarAppDataDir(env), 'providers', 'codex', instanceId, 'shadow');
}
