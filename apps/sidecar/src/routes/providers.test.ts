import express, { type NextFunction, type Request, type Response } from 'express';
import http, { type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createErrorHandler } from '../lib/errors';

vi.mock('../auth/principal', () => ({
  requireSidecarAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const { createProvidersRouter } = await import('./providers');

const root = mkdtempSync(join(tmpdir(), 'ol-providers-'));
const env = { ...process.env, HOME: root, OPENLINEAR_APP_DATA: join(root, 'app-data'), PATH: '/usr/bin:/bin' };

let server: Server | undefined;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/providers', createProvidersRouter({ env }));
  app.use(createErrorHandler());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

describe('GET/PATCH /api/providers', () => {
  it('seeds the default CLI provider instances and can disable one', async () => {
    const listed = await fetch(`${base}/api/providers`);
    expect(listed.status).toBe(200);
    const body = await listed.json() as { providers: Array<{ id: string; driver: string; enabled: boolean; models: unknown[] }>; defaultModelSelection: unknown };
    expect(body.providers.map((item) => item.id)).toEqual([
      'codex', 'claudeAgent', 'cursor', 'grok', 'opencode',
      'githubCopilot', 'antigravity', 'kiro', 'pi', 'muse', 'fx',
    ]);
    expect(body.providers.every((item) => Array.isArray(item.models))).toBe(true);
    expect(body.defaultModelSelection).toBeNull();

    const patched = await fetch(`${base}/api/providers/codex`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, config: { binaryPath: 'codex', homePath: '', shadowHomePath: join(root, 'shadow') } }),
    });
    expect(patched.status).toBe(200);
    const updated = await patched.json() as { provider: { enabled: boolean; status: string; config: { shadowHomePath: string } } };
    expect(updated.provider.enabled).toBe(false);
    expect(updated.provider.status).toBe('disabled');
    expect(updated.provider.config.shadowHomePath).toBe(join(root, 'shadow'));

    const selected = await fetch(`${base}/api/providers/selection`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId: 'codex', model: 'gpt-6.3-astra' }),
    });
    expect(selected.status).toBe(200);
    const selection = await selected.json() as { defaultModelSelection: { instanceId: string; model: string } };
    expect(selection.defaultModelSelection).toEqual({ instanceId: 'codex', model: 'gpt-6.3-astra' });
  });
});
