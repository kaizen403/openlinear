import { afterEach, describe, it, expect } from 'vitest';
import { createApp } from '../app';
import jwt from 'jsonwebtoken';
import { prisma } from '@openlinear/db';
import { hashToken } from '../services/sessions';
import { testJwtSecret } from './test-env';
import { startTestServer, useTestServer } from './http';

describe('Auth API', () => {
  const app = createApp();
  const http = useTestServer(() => app);
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalLocalLogin = process.env.OPENLINEAR_LOCAL_LOGIN;

  function restore(key: string, value: string | undefined) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  afterEach(() => {
    restore('CORS_ORIGIN', originalCorsOrigin);
    restore('OPENLINEAR_LOCAL_LOGIN', originalLocalLogin);
  });

  describe('CORS loopback origins', () => {
    it('allows the 127.0.0.1 desktop origin with default CORS settings', async () => {
      delete process.env.CORS_ORIGIN;

      // CORS origins are read when the app is built: a fresh app per case.
      const server = await startTestServer(createApp());
      try {
        const res = await server.client()
          .get('/api/auth/me')
          .set('Origin', 'http://127.0.0.1:3000');

        expect(res.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3000');
      } finally {
        await server.close();
      }
    });

    it('expands configured localhost origins to the matching 127.0.0.1 origin', async () => {
      process.env.CORS_ORIGIN = 'http://localhost:3000';

      const server = await startTestServer(createApp());
      try {
        const res = await server.client()
          .get('/api/auth/me')
          .set('Origin', 'http://127.0.0.1:3000');

        expect(res.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3000');
      } finally {
        await server.close();
      }
    });
  });

  describe('GitHub OAuth routes', () => {
    it('are gone', async () => {
      expect((await http().get('/api/auth/github').redirects(0)).status).toBe(404);
      expect((await http().get('/api/auth/github/callback').redirects(0)).status).toBe(404);
      expect((await http().post('/api/auth/desktop/authorize').send({})).status).toBe(404);
      expect((await http().post('/api/auth/desktop/token').send({})).status).toBe(404);
    });
  });

  describe('POST /api/auth/local', () => {
    it('reports local sign-in as available', async () => {
      const res = await http().get('/api/auth/providers');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ local: { enabled: true } });
    });

    it('mints a session for the local user', async () => {
      const res = await http().post('/api/auth/local');
      expect(res.status).toBe(200);
      expect(typeof res.body.token).toBe('string');
      expect(typeof res.body.refreshToken).toBe('string');

      const me = await http()
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${res.body.token}`);
      expect(me.status).toBe(200);
      expect(me.body.username).toBe('local');
      expect(me.body).not.toHaveProperty('accessToken');

      await http()
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${res.body.token}`);
    });

    it('stays off when OPENLINEAR_LOCAL_LOGIN=0', async () => {
      process.env.OPENLINEAR_LOCAL_LOGIN = '0';
      const providers = await http().get('/api/auth/providers');
      expect(providers.body.local.enabled).toBe(false);
      const res = await http().post('/api/auth/local');
      expect(res.status).toBe(503);
      expect(res.body.error?.code ?? res.body.code).toBe('LOCAL_LOGIN_DISABLED');
    });
  });

  describe('GET /api/auth/me', () => {
    it('returns 401 without authorization header', async () => {
      const res = await http().get('/api/auth/me');
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({
        code: 'UNAUTHORIZED',
        message: 'Authentication required',
      });
    });

    it('returns 401 with invalid token', async () => {
      const res = await http()
        .get('/api/auth/me')
        .set('Authorization', 'Bearer invalid-token-here');
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({
        code: 'UNAUTHORIZED',
        message: 'Invalid token',
      });
    });

    it('returns 401 with malformed authorization header', async () => {
      const res = await http()
        .get('/api/auth/me')
        .set('Authorization', 'NotBearer some-token');
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({
        code: 'UNAUTHORIZED',
        message: 'Authentication required',
      });
    });
  });

  describe('POST /api/auth/logout', () => {
    it('requires authentication', async () => {
      // Logout must revoke a specific session server-side, so it needs to know
      // which token is being surrendered. It used to be an unauthenticated
      // no-op that returned success while the bearer token stayed valid for its
      // full 7-day lifetime.
      const res = await http().post('/api/auth/logout');
      expect(res.status).toBe(401);
    });

    it('revokes the session so the token stops working', async () => {
      const user = await prisma.user.upsert({
        where: { username: 'logouttester' },
        update: {},
        create: {
          githubId: '990777',
          username: 'logouttester',
          email: 'logouttester@example.com',
        },
      });

      const token = jwt.sign(
        { userId: user.id, username: user.username },
        testJwtSecret(),
        { expiresIn: '1h' },
      );
      await prisma.session.create({
        data: { userId: user.id, tokenHash: hashToken(token) },
      });

      const before = await http()
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      expect(before.status).toBe(200);

      const out = await http()
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${token}`);
      expect(out.status).toBe(200);
      expect(out.body.success).toBe(true);

      const after = await http()
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      expect(after.status).toBe(401);

      await prisma.session.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    });
  });
});
