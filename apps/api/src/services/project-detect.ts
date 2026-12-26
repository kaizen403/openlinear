import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { prisma } from '@openlinear/db';
import { HttpError } from '../errors';
import { gitHttpsUrlSchema } from '../schemas/git';
import { addRepository, addRepositoryFromCloneUrl, getGitHubRepos, type GitHubRepo } from './github';
import { getGhAuthToken, getGhGitHubUser, listGhLogins } from './github-cli';
import { buildAccessibleProjectsWhere, createProjectFull, type ProjectWithInclude } from './projects';
import { assertWorkspaceRole, ensureDefaultWorkspaceForUser } from './workspaces';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 4_000;
const GITHUB_PAGE_SIZE = 100;
const GITHUB_MAX_PAGES = 5;

const HOME_SKIP = new Set([
  'Applications',
  'Desktop',
  'Documents',
  'Downloads',
  'Library',
  'Movies',
  'Music',
  'Pictures',
  'Projects',
  'Public',
]);

export interface DetectedLocalProject {
  name: string;
  path: string;
  repoUrl: string | null;
  projectId: string | null;
}

export interface DetectedGitHubProject {
  name: string;
  fullName: string;
  repoUrl: string;
  defaultBranch: string;
  private: boolean;
  description: string | null;
  localPath: string | null;
  projectId: string | null;
}

export interface DetectedProjectsResult {
  githubAuthenticated: boolean;
  githubLogin: string | null;
  local: DetectedLocalProject[];
  github: DetectedGitHubProject[];
}

export interface AdoptDetectedProjectInput {
  userId: string;
  workspaceId?: string;
  source: 'local' | 'github';
  path?: string;
  repoUrl?: string;
  allowLocalPath: boolean;
}

interface ExistingProjectRef {
  id: string;
  localPath: string | null;
  repoUrl: string | null;
  fullName: string | null;
}

export function normalizeRepoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  return trimmed ? trimmed.toLowerCase() : null;
}

export function githubOwnerFromRepoUrl(repoUrl: string | null | undefined): string | null {
  const normalized = repoUrl ? githubHttpsUrlFromRemote(repoUrl) ?? normalizeRepoUrl(repoUrl) : null;
  if (!normalized) return null;
  const match = normalized.match(/^https:\/\/github\.com\/([^/]+)\//i);
  return match?.[1]?.toLowerCase() ?? null;
}

export function isOtherGhAccountRepo(
  repoUrl: string | null | undefined,
  activeLogin: string | null | undefined,
  ghLogins: string[],
): boolean {
  const owner = githubOwnerFromRepoUrl(repoUrl);
  if (!owner || !activeLogin) return false;
  const active = activeLogin.toLowerCase();
  if (owner === active) return false;
  return ghLogins.some((login) => login.toLowerCase() === owner);
}

export function githubHttpsUrlFromRemote(remote: string): string | null {
  const value = remote.trim();
  const ssh = value.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i)
    ?? value.match(/^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (ssh) return `https://github.com/${ssh[1]}/${ssh[2]}`;

  try {
    const parsed = new URL(value);
    if (parsed.hostname.toLowerCase() !== 'github.com') return null;
    const parts = parsed.pathname.replace(/\.git$/i, '').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    return `https://github.com/${parts[0]}/${parts[1]}`;
  } catch {
    return null;
  }
}

export function localScanRoots(home = homedir()): string[] {
  const override = process.env.OPENLINEAR_PROJECT_SCAN_ROOTS?.trim();
  if (override) {
    return override.split(delimiter).map((entry) => entry.trim()).filter(Boolean);
  }
  if (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'production') {
    return [];
  }
  return [
    join(home, 'Desktop'),
    join(home, 'Projects'),
    join(home, 'Documents', 'Projects'),
    home,
  ];
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function isGitRepo(dir: string): Promise<boolean> {
  try {
    const gitDir = await lstat(join(dir, '.git'));
    return gitDir.isDirectory() || gitDir.isFile();
  } catch {
    return false;
  }
}

async function readOriginUrl(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'remote', 'get-url', 'origin'], {
      timeout: GIT_TIMEOUT_MS,
    });
    const remote = stdout.trim();
    return remote || null;
  } catch {
    return null;
  }
}

async function listChildDirs(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => join(root, entry.name));
  } catch {
    return [];
  }
}

export async function scanLocalGitRepos(roots = localScanRoots()): Promise<Array<{ name: string; path: string; repoUrl: string | null }>> {
  const found = new Map<string, { name: string; path: string; repoUrl: string | null }>();
  const home = homedir();

  for (const root of roots) {
    if (!(await pathExists(root))) continue;
    const rootStat = await lstat(root).catch(() => null);
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;

    const candidates = root === home
      ? (await listChildDirs(root)).filter((dir) => !HOME_SKIP.has(dir.slice(home.length + 1)))
      : [root, ...(await listChildDirs(root))];

    for (const dir of candidates) {
      const stat = await lstat(dir).catch(() => null);
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
      if (!(await isGitRepo(dir))) continue;
      const remote = await readOriginUrl(dir);
      const repoUrl = remote ? githubHttpsUrlFromRemote(remote) : null;
      const name = dir.split('/').filter(Boolean).at(-1) ?? dir;
      found.set(dir, { name, path: dir, repoUrl });
    }
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function listAllGitHubRepos(userId: string, username: string, token: string): Promise<GitHubRepo[]> {
  const repos: GitHubRepo[] = [];
  for (let page = 1; page <= GITHUB_MAX_PAGES; page += 1) {
    const result = await getGitHubRepos(token, {
      userId,
      username,
      page,
      perPage: GITHUB_PAGE_SIZE,
      sort: 'pushed',
      filter: 'owned',
    });
    repos.push(...result.repos);
    if (!result.hasMore) break;
  }
  return repos;
}

async function loadExistingProjects(userId: string, workspaceId: string): Promise<ExistingProjectRef[]> {
  const projects = await prisma.project.findMany({
    where: await buildAccessibleProjectsWhere(userId, { workspaceId }),
    select: {
      id: true,
      localPath: true,
      repoUrl: true,
      repository: { select: { fullName: true } },
    },
  });
  return projects.map((project) => ({
    id: project.id,
    localPath: project.localPath,
    repoUrl: project.repoUrl,
    fullName: project.repository?.fullName ?? null,
  }));
}

function matchExistingProject(
  existing: ExistingProjectRef[],
  input: { path?: string | null; repoUrl?: string | null; fullName?: string | null },
): ExistingProjectRef | undefined {
  const repoUrl = normalizeRepoUrl(input.repoUrl);
  const fullName = input.fullName?.trim().toLowerCase() ?? null;
  return existing.find((project) => {
    if (input.path && project.localPath === input.path) return true;
    if (repoUrl && normalizeRepoUrl(project.repoUrl) === repoUrl) return true;
    if (fullName && project.fullName?.toLowerCase() === fullName) return true;
    return false;
  });
}

async function resolveWorkspaceId(userId: string, workspaceId?: string): Promise<string> {
  if (workspaceId) {
    await assertWorkspaceRole(workspaceId, userId, ['owner', 'admin', 'member', 'viewer']);
    return workspaceId;
  }
  const workspace = await ensureDefaultWorkspaceForUser(userId);
  if (!workspace) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
  return workspace.id;
}

export async function detectProjects(input: {
  userId: string;
  workspaceId?: string;
}): Promise<DetectedProjectsResult> {
  const workspaceId = await resolveWorkspaceId(input.userId, input.workspaceId);
  const existing = await loadExistingProjects(input.userId, workspaceId);
  const localRepos = await scanLocalGitRepos();
  const token = await getGhAuthToken();
  const githubUser = token ? await getGhGitHubUser() : null;
  const username = githubUser?.login
    ?? (await prisma.user.findUnique({ where: { id: input.userId }, select: { username: true } }))?.username
    ?? '';
  const ghLogins = await listGhLogins();

  const local: DetectedLocalProject[] = localRepos
    .filter((repo) => !isOtherGhAccountRepo(repo.repoUrl, username, ghLogins))
    .map((repo) => ({
      ...repo,
      projectId: matchExistingProject(existing, { path: repo.path, repoUrl: repo.repoUrl })?.id ?? null,
    }));

  const localByRepoUrl = new Map(
    local
      .filter((repo) => repo.repoUrl)
      .map((repo) => [normalizeRepoUrl(repo.repoUrl)!, repo.path]),
  );

  let github: DetectedGitHubProject[] = [];
  if (token) {
    try {
      const repos = await listAllGitHubRepos(input.userId, username, token);
      github = repos
        .filter((repo) => !username || repo.owner?.login.toLowerCase() === username.toLowerCase())
        .map((repo) => {
          const repoUrl = `https://github.com/${repo.full_name}`;
          return {
            name: repo.name,
            fullName: repo.full_name,
            repoUrl,
            defaultBranch: repo.default_branch || 'main',
            private: repo.private,
            description: repo.description,
            localPath: localByRepoUrl.get(normalizeRepoUrl(repoUrl)!) ?? null,
            projectId: matchExistingProject(existing, { repoUrl, fullName: repo.full_name })?.id ?? null,
          };
        });
    } catch {
      github = [];
    }
  }

  return {
    githubAuthenticated: Boolean(token),
    githubLogin: githubUser?.login ?? null,
    local,
    github,
  };
}

async function fetchGitHubRepo(token: string, fullName: string): Promise<GitHubRepo> {
  const [owner, repo] = fullName.split('/');
  if (!owner || !repo) {
    throw new HttpError(400, 'INVALID_REPO', 'GitHub repository must be owner/name');
  }
  const response = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'OpenLinear',
    },
  });
  if (!response.ok) {
    throw new HttpError(404, 'REPOSITORY_NOT_FOUND', `GitHub repository ${fullName} was not found`);
  }
  return (await response.json()) as GitHubRepo;
}

function parseGitHubFullName(repoUrl: string): string | null {
  const normalized = githubHttpsUrlFromRemote(repoUrl);
  if (!normalized) return null;
  return normalized.replace(/^https:\/\/github\.com\//i, '');
}

export async function adoptDetectedProject(input: AdoptDetectedProjectInput): Promise<ProjectWithInclude> {
  const workspaceId = await resolveWorkspaceId(input.userId, input.workspaceId);
  await assertWorkspaceRole(workspaceId, input.userId, ['owner', 'admin', 'member']);

  const detected = await detectProjects({ userId: input.userId, workspaceId });
  const localMatch = input.path
    ? detected.local.find((repo) => repo.path === input.path)
    : undefined;
  const githubMatch = input.repoUrl
    ? detected.github.find((repo) => normalizeRepoUrl(repo.repoUrl) === normalizeRepoUrl(input.repoUrl))
    : localMatch?.repoUrl
      ? detected.github.find((repo) => normalizeRepoUrl(repo.repoUrl) === normalizeRepoUrl(localMatch.repoUrl))
      : undefined;

  if (input.source === 'local' && !localMatch) {
    throw new HttpError(404, 'LOCAL_PROJECT_NOT_FOUND', 'That folder is not a detected local git repository');
  }
  if (input.source === 'github' && !githubMatch && !localMatch) {
    throw new HttpError(404, 'GITHUB_PROJECT_NOT_FOUND', 'That repository is not in the GitHub CLI account');
  }

  const localPath = localMatch?.path ?? githubMatch?.localPath ?? null;
  const repoUrl = localMatch?.repoUrl ?? githubMatch?.repoUrl ?? input.repoUrl ?? null;
  const name = githubMatch?.name ?? localMatch?.name ?? 'Project';
  const existingNow = matchExistingProject(await loadExistingProjects(input.userId, workspaceId), {
    path: localPath,
    repoUrl,
    fullName: githubMatch?.fullName ?? null,
  });
  const existingId = existingNow?.id ?? localMatch?.projectId ?? githubMatch?.projectId ?? null;

  if (existingId) {
    const existing = await prisma.project.findUnique({
      where: { id: existingId },
      include: {
        teams: true,
        repository: { select: { id: true, name: true, fullName: true, cloneUrl: true, defaultBranch: true } },
        workspace: { select: { id: true, name: true, slug: true, plan: true } },
        _count: { select: { tasks: true } },
      },
    });
    if (existing) return existing;
  }

  let repositoryId: string | undefined;
  let defaultBranch: string | undefined;
  const token = await getGhAuthToken();
  const fullName = repoUrl ? parseGitHubFullName(repoUrl) : githubMatch?.fullName ?? null;
  const safeRepoUrl = repoUrl && gitHttpsUrlSchema.safeParse(repoUrl).success ? repoUrl : undefined;
  if (token && fullName && safeRepoUrl) {
    try {
      const repo = await fetchGitHubRepo(token, fullName);
      const stored = await addRepository(input.userId, repo, false);
      repositoryId = stored.id;
      defaultBranch = repo.default_branch;
    } catch {
      const stored = await addRepositoryFromCloneUrl(input.userId, safeRepoUrl, githubMatch?.defaultBranch || 'main');
      repositoryId = stored.id;
      defaultBranch = stored.defaultBranch;
    }
  }

  const safeLocalPath = input.allowLocalPath && localPath ? localPath : undefined;

  return createProjectFull({
    userId: input.userId,
    isDesktopClient: Boolean(safeLocalPath),
    workspaceId,
    name,
    description: githubMatch?.description ?? undefined,
    repoUrl: safeRepoUrl,
    repositoryId,
    defaultBranch,
    localPath: safeLocalPath,
    status: 'in_progress',
    color: '#10b981',
  });
}
