import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { sidecarAppDataDir } from '../config/app-data';
import { executableFile } from '../runners/shared/binary';

export const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

export interface AcpRegistryAgent {
  id: string;
  name: string;
  version: string;
  icon: string | null;
  command: string | null;
  args: string[];
}

interface RegistryBinary {
  archive?: unknown;
  cmd?: unknown;
  sha256?: unknown;
  args?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function platformKey(): string {
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  if (process.platform === 'darwin') return `darwin-${arch}`;
  if (process.platform === 'win32') return `windows-${arch}`;
  return `linux-${arch}`;
}

export function parseAcpRegistry(raw: unknown): AcpRegistryAgent[] {
  const root = asRecord(raw);
  const agents = Array.isArray(root?.agents) ? root.agents : Array.isArray(raw) ? raw : [];
  return agents.flatMap((item) => {
    const row = asRecord(item);
    if (!row || typeof row.id !== 'string' || !row.id.trim()) return [];
    const distribution = asRecord(row.distribution);
    const binary = asRecord(distribution?.binary);
    const platform = asRecord(binary?.[platformKey()]) as RegistryBinary | null;
    const npx = asRecord(distribution?.npx);
    const command = typeof platform?.cmd === 'string'
      ? platform.cmd
      : typeof npx?.package === 'string'
        ? 'npx'
        : null;
    const args = Array.isArray(platform?.args)
      ? platform.args.flatMap((value) => typeof value === 'string' ? [value] : [])
      : typeof npx?.package === 'string'
        ? ['-y', npx.package]
        : [];
    return [{
      id: row.id.trim(),
      name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : row.id.trim(),
      version: typeof row.version === 'string' ? row.version : '',
      icon: typeof row.icon === 'string' ? row.icon : null,
      command,
      args,
    }];
  });
}

export async function fetchAcpRegistry(): Promise<AcpRegistryAgent[]> {
  const response = await fetch(ACP_REGISTRY_URL);
  if (!response.ok) throw new Error(`ACP Registry returned ${response.status}`);
  return parseAcpRegistry(await response.json());
}

function registryRoot(env: NodeJS.ProcessEnv): string {
  return join(sidecarAppDataDir(env), 'acp-registry');
}

export function installedAcpBinary(agentId: string, version: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = join(registryRoot(env), agentId, version || 'latest');
  const candidates = ['agent', 'acp', agentId, `${agentId}.exe`];
  for (const name of candidates) {
    const found = executableFile(join(dir, name));
    if (found) return found;
  }
  return null;
}

async function download(url: string, dest: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Could not download ${url}`);
  await pipeline(response.body as unknown as NodeJS.ReadableStream, createWriteStream(dest));
}

export async function ensureAcpAgentInstalled(
  agent: AcpRegistryAgent,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ binary: string; args: string[] }> {
  const existing = installedAcpBinary(agent.id, agent.version, env);
  if (existing) return { binary: existing, args: agent.args };

  const response = await fetch(ACP_REGISTRY_URL);
  if (!response.ok) throw new Error(`ACP Registry returned ${response.status}`);
  const raw = asRecord(await response.json());
  const match = Array.isArray(raw?.agents)
    ? raw.agents.map(asRecord).find((item) => item?.id === agent.id)
    : null;
  const distribution = asRecord(match?.distribution);
  const binary = asRecord(distribution?.binary);
  const platform = asRecord(binary?.[platformKey()]);
  const archive = typeof platform?.archive === 'string' ? platform.archive : null;
  const cmd = typeof platform?.cmd === 'string' ? platform.cmd.replace(/^\.\//, '') : null;
  const sha256 = typeof platform?.sha256 === 'string' ? platform.sha256 : null;
  if (!archive || !cmd) {
    if (agent.command === 'npx') return { binary: 'npx', args: agent.args };
    throw new Error(`${agent.name} has no installable binary for this machine`);
  }

  const dir = join(registryRoot(env), agent.id, agent.version || 'latest');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const archivePath = join(tmpdir(), `ol-acp-${agent.id}-${Date.now()}.tar.gz`);
  await download(archive, archivePath);
  if (sha256) {
    const hash = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
    if (hash !== sha256) throw new Error(`${agent.name} download failed SHA-256 verification`);
  }
  const { spawnSync } = await import('node:child_process');
  const extracted = spawnSync('tar', ['-xzf', archivePath, '-C', dir], { encoding: 'utf8' });
  if (extracted.status !== 0) throw new Error(`Could not extract ${agent.name}`);
  const installed = executableFile(join(dir, cmd)) ?? installedAcpBinary(agent.id, agent.version, env);
  if (!installed || !existsSync(installed)) throw new Error(`${agent.name} installed but the command was not found`);
  return { binary: installed, args: agent.args };
}
