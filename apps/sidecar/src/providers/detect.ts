import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { executableFile, findOnPath, runShortCommand } from '../runners/shared/binary';
import { materializeCodexShadowHome, resolveCodexHomeLayout } from './codex-home';
import { defaultHomeFor, resolveConfiguredPath, resolveUserHome } from './paths';
import { extraCodexShadowHome } from './store';
import type { ProviderAuth, ProviderInstance, ProviderRuntimePaths, ProviderSnapshot } from './types';

function knownBinaries(name: string, env: NodeJS.ProcessEnv): string[] {
  const home = resolveUserHome(env);
  return [
    join(home, '.local', 'bin', name),
    join(home, '.grok', 'bin', name),
    '/opt/homebrew/bin/' + name,
    '/usr/local/bin/' + name,
    '/usr/bin/' + name,
  ];
}

export function resolveProviderBinary(instance: ProviderInstance, env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = instance.config.binaryPath.trim();
  if (!configured) return null;
  if (configured.includes('/') || configured.startsWith('~')) {
    return executableFile(resolveConfiguredPath(configured, resolveUserHome(env)) ?? configured);
  }
  const onPath = findOnPath(configured, env.PATH);
  if (onPath) return onPath;
  for (const candidate of knownBinaries(configured, env)) {
    const found = executableFile(candidate);
    if (found) return found;
  }
  if (instance.driver === 'cursor') {
    const agent = findOnPath('agent', env.PATH) ?? executableFile(join(resolveUserHome(env), '.local', 'bin', 'agent'));
    if (agent) return agent;
  }
  return null;
}

function versionFrom(text: string): string | null {
  const match = /(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/.exec(text);
  return match?.[1] ?? (text.trim().split('\n')[0]?.trim() || null);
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

export function runtimePathsFor(instance: ProviderInstance, env: NodeJS.ProcessEnv = process.env): ProviderRuntimePaths {
  const home = resolveUserHome(env);
  if (instance.driver === 'codex') {
    const shadow = instance.config.shadowHomePath.trim()
      || (instance.id === 'codex' ? '' : extraCodexShadowHome(instance.id, env));
    const layout = resolveCodexHomeLayout({ homePath: instance.config.homePath, shadowHomePath: shadow }, env);
    return {
      homePath: layout.sharedHomePath,
      shadowHomePath: layout.mode === 'authOverlay' ? layout.effectiveHomePath : null,
      effectiveHomePath: layout.effectiveHomePath,
    };
  }
  const configured = resolveConfiguredPath(instance.config.homePath, home);
  const fallback = defaultHomeFor(instance.driver, home);
  return {
    homePath: configured ?? fallback,
    shadowHomePath: null,
    effectiveHomePath: configured ?? fallback,
  };
}

async function authFor(instance: ProviderInstance, binary: string, paths: ProviderRuntimePaths, env: NodeJS.ProcessEnv): Promise<ProviderAuth> {
  if (instance.driver === 'codex') {
    const layout = resolveCodexHomeLayout({
      homePath: instance.config.homePath,
      shadowHomePath: paths.shadowHomePath ?? '',
    }, env);
    materializeCodexShadowHome(layout);
    const result = await runShortCommand(binary, ['login', 'status'], {
      env: hostEnv(env, { CODEX_HOME: layout.effectiveHomePath, ...instance.config.environment }),
      timeoutMs: 10_000,
    });
    const text = `${result.stdout}\n${result.stderr}`.trim();
    if (/not logged in/i.test(text) || result.code !== 0) {
      return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `codex login`.' };
    }
    if (/chatgpt/i.test(text)) return { status: 'authenticated', label: 'ChatGPT subscription', detail: 'Authenticated with the Codex CLI login.' };
    if (/api key/i.test(text)) return { status: 'authenticated', label: 'API key', detail: 'Authenticated with a Codex API key.' };
    return { status: 'authenticated', label: 'Codex login', detail: 'Authenticated with the Codex CLI login.' };
  }

  if (instance.driver === 'claudeAgent') {
    const extra: Record<string, string> = { ...instance.config.environment };
    if (paths.effectiveHomePath) extra.CLAUDE_CONFIG_DIR = paths.effectiveHomePath;
    const result = await runShortCommand(binary, ['auth', 'status'], { env: hostEnv(env, extra), timeoutMs: 10_000 });
    try {
      const parsed = JSON.parse(result.stdout) as { loggedIn?: unknown; authMethod?: unknown };
      if (parsed.loggedIn === true) {
        const method = typeof parsed.authMethod === 'string' && parsed.authMethod !== 'none' ? parsed.authMethod : 'Claude account';
        return { status: 'authenticated', label: method, detail: 'Authenticated with the Claude CLI login.' };
      }
    } catch {
      // Fall through to the unauthenticated message.
    }
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `claude auth login`.' };
  }

  if (instance.driver === 'grok') {
    const authFile = join(paths.effectiveHomePath ?? join(resolveUserHome(env), '.grok'), 'auth.json');
    if (existsSync(authFile)) return { status: 'authenticated', label: 'Grok login', detail: 'Authenticated with the Grok CLI login.' };
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `grok login`.' };
  }

  if (instance.driver === 'cursor') {
    const result = await runShortCommand(binary, ['status'], { env: hostEnv(env, instance.config.environment), timeoutMs: 10_000 });
    const text = `${result.stdout}\n${result.stderr}`;
    if (/logged in/i.test(text) && !/not logged in/i.test(text)) {
      return { status: 'authenticated', label: 'Cursor account', detail: 'Authenticated with the Cursor account.' };
    }
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Sign in with the Cursor CLI.' };
  }

  if (instance.driver === 'githubCopilot') {
    const result = await runShortCommand(binary, ['auth', 'status'], { env: hostEnv(env, instance.config.environment), timeoutMs: 10_000 });
    const text = `${result.stdout}\n${result.stderr}`;
    if (/logged in|authenticated/i.test(text) && !/not logged in|not authenticated/i.test(text)) {
      return { status: 'authenticated', label: 'GitHub Copilot', detail: 'Authenticated with the Copilot login.' };
    }
    const gh = await runShortCommand('gh', ['auth', 'status'], { env: hostEnv(env), timeoutMs: 8_000 });
    if (gh.code === 0) return { status: 'authenticated', label: 'GitHub CLI', detail: 'Using the GitHub CLI login.' };
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Sign in to GitHub Copilot or run `gh auth login`.' };
  }

  if (instance.driver === 'kiro') {
    const result = await runShortCommand(binary, ['whoami', '--format', 'json'], {
      env: hostEnv(env, { ...instance.config.environment, KIRO_NO_AUTO_UPDATE: '1' }),
      timeoutMs: 10_000,
    });
    if (result.stdout.includes('"account":null') || result.code !== 0) {
      return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `kiro-cli login`.' };
    }
    return { status: 'authenticated', label: 'Kiro account', detail: 'Authenticated with the Kiro CLI login.' };
  }

  if (instance.driver === 'fx') {
    const result = await runShortCommand(binary, ['status', '--json'], { env: hostEnv(env, instance.config.environment), timeoutMs: 10_000 });
    try {
      const parsed = JSON.parse(result.stdout) as { auth?: unknown };
      if (parsed.auth && parsed.auth !== 'missing') {
        return { status: 'authenticated', label: String(parsed.auth), detail: 'Authenticated with the fx login.' };
      }
    } catch {
      // Fall through.
    }
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `fx login`.' };
  }

  if (instance.driver === 'muse') {
    const authFile = join(paths.effectiveHomePath ?? join(resolveUserHome(env), '.config', 'muse'), 'auth.json');
    if (existsSync(authFile) || instance.config.environment.META_API_KEY) {
      return { status: 'authenticated', label: 'Muse login', detail: 'Authenticated with the Muse Code login.' };
    }
    return { status: 'unknown', label: null, detail: 'Muse Code status does not prove login. Run `muse login` if turns fail.' };
  }

  if (instance.driver === 'pi') {
    const authDir = paths.effectiveHomePath ?? join(resolveUserHome(env), '.pi', 'agent');
    if (existsSync(authDir)) return { status: 'authenticated', label: 'Pi login', detail: 'Pi agent directory is present. Run `pi` then `/login` if turns fail.' };
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `pi` then `/login`.' };
  }

  if (instance.driver === 'antigravity') {
    const result = await runShortCommand(binary, ['--version'], { env: hostEnv(env, instance.config.environment), timeoutMs: 10_000 });
    if (result.code === 0) return { status: 'unknown', label: null, detail: 'Antigravity is installed. Sign in with Google if model listing fails.' };
    return { status: 'unauthenticated', label: null, detail: 'Antigravity CLI did not start.' };
  }

  if (instance.driver === 'acpRegistry') {
    return { status: 'unknown', label: null, detail: 'ACP agents report models after they start.' };
  }

  if (instance.driver !== 'opencode') {
    return { status: 'unknown', label: null, detail: null };
  }

  const result = await runShortCommand(binary, ['auth', 'list'], { env: hostEnv(env, instance.config.environment), timeoutMs: 10_000 });
  const text = `${result.stdout}\n${result.stderr}`;
  if (/no authenticated/i.test(text) || result.code !== 0) {
    return { status: 'unauthenticated', label: null, detail: 'Not authenticated. Run `opencode auth login`.' };
  }
  return { status: 'authenticated', label: 'OpenCode login', detail: 'Authenticated with an OpenCode provider login.' };
}

export async function snapshotProvider(instance: ProviderInstance, env: NodeJS.ProcessEnv = process.env): Promise<ProviderSnapshot> {
  const checkedAt = new Date().toISOString();
  const paths = runtimePathsFor(instance, env);
  if (!instance.enabled) {
    return {
      ...instance,
      installed: false,
      version: null,
      binary: null,
      status: 'disabled',
      auth: { status: 'unknown', label: null, detail: null },
      message: 'Disabled',
      runtimePaths: paths,
      models: [],
      checkedAt,
    };
  }

  let binary = resolveProviderBinary(instance, env);
  if (!binary && instance.driver === 'acpRegistry' && instance.config.agentId) {
    binary = instance.config.binaryPath.includes('/') ? instance.config.binaryPath : null;
  }
  if (!binary) {
    return {
      ...instance,
      installed: false,
      version: null,
      binary: null,
      status: 'missing',
      auth: { status: 'unauthenticated', label: null, detail: null },
      message: `${instance.displayName} CLI is not installed on this machine.`,
      runtimePaths: paths,
      models: [],
      checkedAt,
    };
  }

  const versionResult = await runShortCommand(binary, ['--version'], { env: hostEnv(env), timeoutMs: 10_000 });
  const version = versionResult.code === 0 ? versionFrom(`${versionResult.stdout}\n${versionResult.stderr}`) : null;
  try {
    const auth = await authFor(instance, binary, paths, env);
    const status = auth.status === 'unauthenticated' ? 'unauthenticated' : 'ready';
    return {
      ...instance,
      installed: true,
      version,
      binary,
      status,
      auth,
      message: auth.status === 'authenticated' ? null : auth.detail,
      runtimePaths: paths,
      models: [],
      checkedAt,
    };
  } catch (err) {
    return {
      ...instance,
      installed: true,
      version,
      binary,
      status: 'error',
      auth: { status: 'unknown', label: null, detail: null },
      message: err instanceof Error ? err.message : 'Provider check failed',
      runtimePaths: paths,
      models: [],
      checkedAt,
    };
  }
}
