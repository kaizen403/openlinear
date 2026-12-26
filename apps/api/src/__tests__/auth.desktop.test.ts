/**
 * Local sign-in replaced the GitHub OAuth desktop PKCE flow.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { useTestServer } from './http';

describe('local sign-in', () => {
  const app = createApp();
  const http = useTestServer(() => app);
  const original = process.env.OPENLINEAR_LOCAL_LOGIN;

  afterEach(() => {
    if (original === undefined) delete process.env.OPENLINEAR_LOCAL_LOGIN;
    else process.env.OPENLINEAR_LOCAL_LOGIN = original;
  });

  it('does not expose GitHub OAuth desktop endpoints', async () => {
    expect((await http().post('/api/auth/desktop/authorize').send({
      codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      codeChallengeMethod: 'S256',
      state: 'app-state-0123456789',
    })).status).toBe(404);
  });

  it('issues tokens from POST /api/auth/local', async () => {
    const res = await http().post('/api/auth/local');
    expect(res.status).toBe(200);
    expect(res.body.tokenType).toBe('Bearer');
    expect(typeof res.body.token).toBe('string');
    expect(typeof res.body.refreshToken).toBe('string');
  });
});
