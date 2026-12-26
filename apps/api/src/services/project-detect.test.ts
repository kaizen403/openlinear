import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  githubHttpsUrlFromRemote,
  githubOwnerFromRepoUrl,
  isOtherGhAccountRepo,
  localScanRoots,
  normalizeRepoUrl,
  scanLocalGitRepos,
} from './project-detect';

const execFileAsync = promisify(execFile);

afterEach(() => {
  delete process.env.OPENLINEAR_PROJECT_SCAN_ROOTS;
});

describe('githubHttpsUrlFromRemote', () => {
  it('normalizes GitHub remotes to https URLs', () => {
    expect(githubHttpsUrlFromRemote('git@github.com:octo/app.git')).toBe('https://github.com/octo/app');
    expect(githubHttpsUrlFromRemote('https://github.com/octo/app.git')).toBe('https://github.com/octo/app');
    expect(githubHttpsUrlFromRemote('ssh://git@github.com/octo/app.git')).toBe('https://github.com/octo/app');
    expect(githubHttpsUrlFromRemote('https://gitlab.com/octo/app.git')).toBeNull();
  });
});

describe('isOtherGhAccountRepo', () => {
  it('skips a local folder that belongs to the other GitHub CLI account', () => {
    expect(githubOwnerFromRepoUrl('https://github.com/anjusinghn/triage')).toBe('anjusinghn');
    expect(isOtherGhAccountRepo(
      'https://github.com/anjusinghn/triage',
      'kaizen403',
      ['kaizen403', 'anjusinghn'],
    )).toBe(true);
    expect(isOtherGhAccountRepo(
      'https://github.com/kaizen403/openlinear',
      'kaizen403',
      ['kaizen403', 'anjusinghn'],
    )).toBe(false);
    expect(isOtherGhAccountRepo(
      'https://github.com/harsha-cpp/lims',
      'kaizen403',
      ['kaizen403', 'anjusinghn'],
    )).toBe(false);
  });
});

describe('normalizeRepoUrl', () => {
  it('strips .git and trailing slashes', () => {
    expect(normalizeRepoUrl('https://github.com/Octo/App.git/')).toBe('https://github.com/octo/app');
  });
});

describe('scanLocalGitRepos', () => {
  it('finds git folders under the configured scan roots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ol-detect-'));
    const repo = join(root, 'desktop-app');
    await mkdir(repo);
    await execFileAsync('git', ['init'], { cwd: repo });
    await writeFile(join(repo, 'README.md'), 'hello');
    await mkdir(join(root, 'not-a-repo'));

    process.env.OPENLINEAR_PROJECT_SCAN_ROOTS = root;
    expect(localScanRoots()).toEqual([root]);

    const found = await scanLocalGitRepos();
    expect(found.map((entry) => entry.name)).toEqual(['desktop-app']);
    expect(found[0]?.path).toBe(repo);
  });
});
