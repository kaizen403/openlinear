import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export function expandHomePath(value: string, home: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return join(home, trimmed.slice(2));
  return trimmed;
}

export function resolveUserHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME?.trim() || homedir();
}

export function resolveConfiguredPath(value: string, home: string): string | null {
  const expanded = expandHomePath(value, home);
  if (!expanded) return null;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(home, expanded);
}

export function defaultHomeFor(driver: string, home: string): string | null {
  if (driver === 'codex') return join(home, '.codex');
  if (driver === 'claudeAgent') return join(home, '.claude');
  if (driver === 'grok') return join(home, '.grok');
  if (driver === 'opencode') return join(home, '.local', 'share', 'opencode');
  if (driver === 'githubCopilot') return join(home, '.copilot');
  if (driver === 'antigravity') return join(home, '.gemini');
  if (driver === 'kiro') return join(home, '.kiro');
  if (driver === 'pi') return join(home, '.pi', 'agent');
  if (driver === 'muse') return join(home, '.config', 'muse');
  if (driver === 'fx') return join(home, '.fx');
  return null;
}
