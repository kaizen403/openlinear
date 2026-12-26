import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import type { GitHubUser } from './github';

const execFileAsync = promisify(execFile);

const GH_TIMEOUT_MS = 8_000;

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function extraBinDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME?.trim() || homedir();
  return [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    '/usr/bin',
  ];
}

/** GUI launches on macOS often inherit `/usr/bin:/bin` and miss Homebrew. */
export function githubCliPath(env: NodeJS.ProcessEnv = process.env): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const dir of [...extraBinDirs(env), ...(env.PATH ?? '').split(delimiter)]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    parts.push(dir);
  }
  return parts.join(delimiter);
}

export function resolveGhBinary(env: NodeJS.ProcessEnv = process.env): string {
  for (const dir of githubCliPath(env).split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, 'gh');
    if (isExecutable(candidate)) return candidate;
  }
  return 'gh';
}

function ghEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PATH: githubCliPath(process.env) };
}

async function runGh(args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(resolveGhBinary(), args, {
      timeout: GH_TIMEOUT_MS,
      env: ghEnv(),
    });
    const value = stdout.trim();
    return value || null;
  } catch {
    return null;
  }
}

/**
 * GitHub credentials come from the GitHub CLI (`gh auth token`), not from an
 * OAuth app. Tests set `OPENLINEAR_GH_TOKEN` so the suite never shells out to
 * a developer machine's `gh` login.
 *
 * `gh` can hold more than one account. Always use the active account only.
 */
export async function getActiveGhLogin(): Promise<string | null> {
  const override = process.env.OPENLINEAR_GH_TOKEN?.trim();
  if (override) return null;
  if (process.env.NODE_ENV === 'test') return null;
  return runGh(['api', 'user', '--jq', '.login']);
}

export async function listGhLogins(): Promise<string[]> {
  if (process.env.OPENLINEAR_GH_TOKEN?.trim()) return [];
  if (process.env.NODE_ENV === 'test') return [];

  const raw = await runGh(['auth', 'status', '--json', 'hosts']);
  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw) as {
      hosts?: Record<string, Array<{ login?: string }>>;
    };
    const logins = new Set<string>();
    for (const accounts of Object.values(parsed.hosts ?? {})) {
      for (const account of accounts) {
        if (account.login) logins.add(account.login);
      }
    }
    return [...logins];
  } catch {
    return [];
  }
}

export async function getGhAuthToken(): Promise<string | null> {
  const override = process.env.OPENLINEAR_GH_TOKEN?.trim();
  if (override) return override;
  if (process.env.NODE_ENV === 'test') return null;

  const login = await getActiveGhLogin();
  if (login) {
    const pinned = await runGh(['auth', 'token', '--user', login]);
    if (pinned) return pinned;
  }
  return runGh(['auth', 'token']);
}

export async function getGhGitHubUser(): Promise<GitHubUser | null> {
  const token = await getGhAuthToken();
  if (!token) return null;
  try {
    const { getGitHubUser } = await import('./github');
    return await getGitHubUser(token);
  } catch {
    return null;
  }
}

export async function isGhAuthenticated(): Promise<boolean> {
  return (await getGhAuthToken()) !== null;
}
