import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { prisma } from '@openlinear/db';
import { createApp } from '../app';
import { testJwtSecret } from './test-env';
import { useTestServer } from './http';

const execFileAsync = promisify(execFile);
const JWT_SECRET = testJwtSecret();
const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function generateToken(userId: string, username: string) {
  return jwt.sign({ userId, username }, JWT_SECRET, { expiresIn: '1h' });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENLINEAR_GH_TOKEN;
  delete process.env.OPENLINEAR_PROJECT_SCAN_ROOTS;
});

describe('Project detect API', () => {
  const app = createApp();
  const http = useTestServer(() => app);

  it('lists GitHub CLI repos and local git folders, then adopts one', async () => {
    const user = await prisma.user.create({
      data: {
        githubId: `detect-${suffix}`,
        username: `detect-${suffix}`,
        email: `detect-${suffix}@example.com`,
      },
    });
    const workspace = await prisma.workspace.create({
      data: { name: `Detect WS ${suffix}`, slug: `detect-ws-${suffix}` },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: workspace.id, userId: user.id, role: 'owner' },
    });

    const root = await mkdtemp(join(tmpdir(), 'ol-detect-api-'));
    const localRepo = join(root, 'local-notes');
    await mkdir(localRepo);
    await execFileAsync('git', ['init'], { cwd: localRepo });

    process.env.OPENLINEAR_PROJECT_SCAN_ROOTS = root;
    process.env.OPENLINEAR_GH_TOKEN = 'github-token';

    vi.stubGlobal('fetch', vi.fn().mockImplementation((rawUrl: string) => {
      const url = new URL(rawUrl);
      if (url.pathname === '/user') {
        return Promise.resolve(new Response(JSON.stringify({
          id: 42,
          login: 'octo',
          email: 'octo@example.com',
          avatar_url: 'https://github.com/octo.png',
        }), { status: 200 }));
      }
      if (url.pathname === '/user/repos') {
        expect(url.searchParams.get('affiliation')).toBe('owner');
        return Promise.resolve(new Response(JSON.stringify([
          {
            id: 77,
            name: 'notes',
            full_name: 'octo/notes',
            clone_url: 'https://github.com/octo/notes.git',
            default_branch: 'main',
            private: false,
            description: 'Notes',
            owner: { login: 'octo', avatar_url: null },
          },
        ]), { status: 200 }));
      }
      if (url.pathname === '/repos/octo/notes') {
        return Promise.resolve(new Response(JSON.stringify({
          id: 77,
          name: 'notes',
          full_name: 'octo/notes',
          clone_url: 'https://github.com/octo/notes.git',
          default_branch: 'main',
          private: false,
          description: 'Notes',
        }), { status: 200 }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }));

    const token = generateToken(user.id, user.username);
    const detectRes = await http()
      .get(`/api/projects/detect?workspaceId=${workspace.id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(detectRes.status).toBe(200);
    expect(detectRes.body.githubAuthenticated).toBe(true);
    expect(detectRes.body.local.map((entry: { name: string }) => entry.name)).toContain('local-notes');
    expect(detectRes.body.github.map((entry: { fullName: string }) => entry.fullName)).toContain('octo/notes');

    const adoptLocal = await http()
      .post('/api/projects/detect/adopt')
      .set('Authorization', `Bearer ${token}`)
      .send({ workspaceId: workspace.id, source: 'local', path: localRepo });

    expect(adoptLocal.status).toBe(201);
    expect(adoptLocal.body.name).toBe('local-notes');
    expect(adoptLocal.body.localPath).toBe(localRepo);

    const adoptGitHub = await http()
      .post('/api/projects/detect/adopt')
      .set('Authorization', `Bearer ${token}`)
      .send({ workspaceId: workspace.id, source: 'github', repoUrl: 'https://github.com/octo/notes' });

    expect(adoptGitHub.status).toBe(201);
    expect(adoptGitHub.body.name).toBe('notes');
    expect(adoptGitHub.body.repoUrl).toMatch(/github.com\/octo\/notes/);

    const again = await http()
      .post('/api/projects/detect/adopt')
      .set('Authorization', `Bearer ${token}`)
      .send({ workspaceId: workspace.id, source: 'github', repoUrl: 'https://github.com/octo/notes' });
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(adoptGitHub.body.id);
  });
});
