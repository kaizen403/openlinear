import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { materializeCodexShadowHome, resolveCodexHomeLayout, tokenizeLaunchArgs } from './codex-home';
import { defaultHomeFor, resolveConfiguredPath, resolveUserHome } from './paths';
import { extraCodexShadowHome, readProviderStore } from './store';
import type { ProviderDriver, ProviderInstance } from './types';
import { resolveProviderBinary } from './detect';

export interface ProviderSessionBinding {
  instance: ProviderInstance;
  binary: string | null;
  homePath: string | null;
  sharedHomePath: string | null;
  launchArgs: string[];
  environment: Record<string, string>;
  writableHomes: string[];
}

function pickInstance(driver: ProviderDriver, env: NodeJS.ProcessEnv): ProviderInstance | null {
  const store = readProviderStore(env);
  if (!store) return null;
  const preferredId = driver;
  const preferred = store.instances.find((item) => item.id === preferredId && item.driver === driver && item.enabled);
  if (preferred) return preferred;
  return store.instances.find((item) => item.driver === driver && item.enabled) ?? null;
}

export function resolveCodexSession(env: NodeJS.ProcessEnv = process.env): ProviderSessionBinding | null {
  const instance = pickInstance('codex', env);
  if (!instance) return null;
  const shadow = instance.config.shadowHomePath.trim()
    || (instance.id === 'codex' ? '' : extraCodexShadowHome(instance.id, env));
  const layout = resolveCodexHomeLayout({ homePath: instance.config.homePath, shadowHomePath: shadow }, env);
  mkdirSync(layout.sharedHomePath, { recursive: true, mode: 0o700 });
  mkdirSync(layout.effectiveHomePath, { recursive: true, mode: 0o700 });
  materializeCodexShadowHome(layout);
  const writableHomes = layout.mode === 'authOverlay'
    ? [layout.effectiveHomePath, layout.sharedHomePath]
    : [layout.effectiveHomePath];
  return {
    instance,
    binary: resolveProviderBinary(instance, env),
    homePath: layout.effectiveHomePath,
    sharedHomePath: layout.sharedHomePath,
    launchArgs: tokenizeLaunchArgs(instance.config.launchArgs),
    environment: instance.config.environment,
    writableHomes,
  };
}

export function resolveClaudeSession(env: NodeJS.ProcessEnv = process.env): ProviderSessionBinding | null {
  const instance = pickInstance('claudeAgent', env);
  if (!instance) return null;
  const home = resolveUserHome(env);
  const homePath = resolveConfiguredPath(instance.config.homePath, home) ?? defaultHomeFor('claudeAgent', home);
  if (homePath) mkdirSync(homePath, { recursive: true, mode: 0o700 });
  return {
    instance,
    binary: resolveProviderBinary(instance, env),
    homePath,
    sharedHomePath: homePath,
    launchArgs: tokenizeLaunchArgs(instance.config.launchArgs),
    environment: instance.config.environment,
    writableHomes: homePath ? [homePath] : [],
  };
}

export function codexAuthFileForSession(binding: ProviderSessionBinding): string | null {
  if (!binding.homePath) return null;
  const file = join(binding.homePath, 'auth.json');
  return existsSync(file) ? file : null;
}
