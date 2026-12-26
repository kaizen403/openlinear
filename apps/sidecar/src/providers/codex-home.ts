import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultHomeFor, resolveConfiguredPath, resolveUserHome } from './paths';
import type { ProviderInstanceConfig } from './types';

const KNOWN_SHARED_DIRECTORIES = [
  'sessions',
  'archived_sessions',
  'sqlite',
  'shell_snapshots',
  'worktrees',
  'skills',
  'plugins',
  'cache',
  'logs',
  'mcp-oauth-locks',
  'thread-writer-locks',
] as const;

const PRIVATE_ENTRY_NAMES = new Set(['auth.json', 'auth.lock', 'models_cache.json']);
const SHADOW_LOCAL_ENTRY_NAMES = new Set(['log', 'memories', 'tmp', '.DS_Store']);

export interface CodexHomeLayout {
  mode: 'direct' | 'authOverlay';
  sharedHomePath: string;
  effectiveHomePath: string;
  continuationKey: string;
}

export function resolveCodexHomeLayout(
  config: Pick<ProviderInstanceConfig, 'homePath' | 'shadowHomePath'>,
  env: NodeJS.ProcessEnv = process.env,
): CodexHomeLayout {
  const home = resolveUserHome(env);
  const sharedHomePath = resolveConfiguredPath(config.homePath, home) ?? defaultHomeFor('codex', home)!;
  const shadow = resolveConfiguredPath(config.shadowHomePath, home);
  if (!shadow) {
    return {
      mode: 'direct',
      sharedHomePath,
      effectiveHomePath: sharedHomePath,
      continuationKey: `codex:home:${sharedHomePath}`,
    };
  }
  return {
    mode: 'authOverlay',
    sharedHomePath,
    effectiveHomePath: shadow,
    continuationKey: `codex:home:${sharedHomePath}`,
  };
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

function ensureSymlink(sharedHomePath: string, effectiveHomePath: string, entryName: string): void {
  const targetPath = join(sharedHomePath, entryName);
  const linkPath = join(effectiveHomePath, entryName);
  if (!existsSync(targetPath)) return;
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      if (resolve(readlinkSync(linkPath)) === resolve(targetPath) || readlinkSync(linkPath) === targetPath) return;
      unlinkSync(linkPath);
    } else {
      throw new Error(`Cannot create Codex shadow home entry '${entryName}' because '${linkPath}' already exists and is not a symlink.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  symlinkSync(targetPath, linkPath);
}

function removePrivateSymlink(effectiveHomePath: string, entryName: string): void {
  const linkPath = join(effectiveHomePath, entryName);
  try {
    if (lstatSync(linkPath).isSymbolicLink()) unlinkSync(linkPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * T3-style Codex shadow home: the account-specific directory keeps auth.json
 * private, while sessions, skills, and other shared state stay in CODEX_HOME.
 */
export function materializeCodexShadowHome(layout: CodexHomeLayout): void {
  if (layout.mode !== 'authOverlay') return;
  if (layout.sharedHomePath === layout.effectiveHomePath) {
    throw new Error(`Codex shadow home path '${layout.effectiveHomePath}' must be different from the shared home path '${layout.sharedHomePath}'.`);
  }
  ensureDir(layout.sharedHomePath);
  ensureDir(layout.effectiveHomePath);
  for (const directory of KNOWN_SHARED_DIRECTORIES) ensureDir(join(layout.sharedHomePath, directory));

  const entries = new Set<string>(KNOWN_SHARED_DIRECTORIES);
  for (const entryName of readdirSync(layout.sharedHomePath)) {
    if (!PRIVATE_ENTRY_NAMES.has(entryName) && !SHADOW_LOCAL_ENTRY_NAMES.has(entryName)) entries.add(entryName);
  }

  for (const entryName of PRIVATE_ENTRY_NAMES) {
    if (entryName === 'auth.json') continue;
    removePrivateSymlink(layout.effectiveHomePath, entryName);
  }
  for (const entryName of entries) {
    if (PRIVATE_ENTRY_NAMES.has(entryName)) continue;
    ensureSymlink(layout.sharedHomePath, layout.effectiveHomePath, entryName);
  }

  const authPath = join(layout.effectiveHomePath, 'auth.json');
  try {
    if (lstatSync(authPath).isSymbolicLink()) {
      throw new Error(`Codex shadow home private entry 'auth.json' at '${authPath}' must not be a symlink.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export function tokenizeLaunchArgs(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"' && input[index + 1]) {
        current += input[index + 1];
        index += 1;
      } else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}
