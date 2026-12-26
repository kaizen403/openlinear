import { Router, Request, Response } from 'express';
import { createOrUpdateUser, getUserById } from '../services/github';
import { getGhGitHubUser, isGhAuthenticated } from '../services/github-cli';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { prisma } from '@openlinear/db';
import { buildErrorEnvelope } from '../lib/http';
import { hashToken, revokeSessionByTokenHash } from '../services/sessions';
import { issueSession, issueTwoFactorPendingToken, rotateRefreshToken } from '../lib/auth-tokens';
import { REFRESH_TOKEN_TTL_MS } from '@openlinear/api-core';
import { toCurrentUser } from '../lib/selects';
import { ensureDefaultWorkspaceForUser } from '../services/workspaces';

const router: Router = Router();

const REFRESH_COOKIE = 'ol_refresh';
const REFRESH_COOKIE_PATH = '/api/auth';
const LOCAL_USERNAME = 'local';

/**
 * Local sign-in is the app identity path. GitHub access, when needed, comes
 * from the GitHub CLI on the machine running the API.
 *
 * Enabled unless `OPENLINEAR_LOCAL_LOGIN=0`. Production deployments that
 * should not mint a local session set that flag.
 */
export function localLoginEnabled(): boolean {
  return process.env.OPENLINEAR_LOCAL_LOGIN !== '0';
}

function setRefreshCookie(res: Response, refreshToken: string): void {
  res.cookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
  });
}

async function ensureLocalUser() {
  const githubUser = await getGhGitHubUser();
  if (githubUser) {
    const user = await createOrUpdateUser(githubUser);
    await ensureDefaultWorkspaceForUser(user.id);
    return user;
  }

  const user = await prisma.user.upsert({
    where: { username: LOCAL_USERNAME },
    update: {},
    create: {
      username: LOCAL_USERNAME,
      displayName: 'Local',
    },
  });
  await ensureDefaultWorkspaceForUser(user.id);
  return user;
}

/** Public: which sign-in methods this deployment currently accepts. */
router.get('/providers', (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store').json({
    local: { enabled: localLoginEnabled() },
  });
});

/**
 * Mint a session for the local operator. When `gh` is authenticated, the
 * session is bound to that GitHub account; otherwise a local user is used.
 */
router.post('/local', async (req: Request, res: Response) => {
  if (!localLoginEnabled()) {
    res.status(503).json(
      buildErrorEnvelope(
        'LOCAL_LOGIN_DISABLED',
        'Local sign-in is disabled on this server.',
      ),
    );
    return;
  }

  try {
    const user = await ensureLocalUser();

    if (user.totpEnabled) {
      const tempToken = await issueTwoFactorPendingToken({
        id: user.id,
        username: user.username,
      });
      res.set('Cache-Control', 'no-store').json({
        twoFactorRequired: true,
        tempToken,
      });
      return;
    }

    const issued = await issueSession(
      { id: user.id, username: user.username },
      req,
    );
    setRefreshCookie(res, issued.refreshToken);
    res.set('Cache-Control', 'no-store').json({
      token: issued.accessToken,
      refreshToken: issued.refreshToken,
      tokenType: 'Bearer',
    });
  } catch (err) {
    console.error('[Auth] Local sign-in failed:', err);
    res.status(500).json(buildErrorEnvelope('LOCAL_LOGIN_FAILED', 'Could not start a local session'));
  }
});

router.get('/me', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = await getUserById(req.userId!);

    if (!user) {
      res.status(401).json(buildErrorEnvelope('USER_NOT_FOUND', 'User not found'));
      return;
    }

    res.json(toCurrentUser(user, await isGhAuthenticated()));
  } catch {
    res.status(500).json(buildErrorEnvelope('USER_LOOKUP_FAILED', 'Failed to load current user'));
  }
});

router.post('/refresh', async (req: Request, res: Response) => {
  const bodyToken =
    typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
  const cookieHeader = req.headers.cookie ?? '';
  const cookieMatch = /(?:^|;\s*)ol_refresh=([^;]+)/.exec(cookieHeader);
  const cookieToken = cookieMatch?.[1] ? decodeURIComponent(cookieMatch[1]) : '';
  const refreshToken = bodyToken || cookieToken;
  if (!refreshToken) {
    res.status(401).json(buildErrorEnvelope('REFRESH_REQUIRED', 'Refresh token is required'));
    return;
  }

  const issued = await rotateRefreshToken(refreshToken, req);
  if (!issued) {
    if (!bodyToken) clearRefreshCookie(res);
    res.status(401).json(buildErrorEnvelope('INVALID_REFRESH', 'Refresh token is invalid or expired'));
    return;
  }

  res.set('Cache-Control', 'no-store');
  if (bodyToken) {
    res.json({ token: issued.accessToken, refreshToken: issued.refreshToken });
    return;
  }
  setRefreshCookie(res, issued.refreshToken);
  res.json({ token: issued.accessToken });
});

router.patch('/me', requireAuth, async (_req: AuthRequest, res: Response) => {
  res.status(501).json(
    buildErrorEnvelope(
      'EMAIL_CHANGE_UNAVAILABLE',
      'Changing your email address is temporarily unavailable. Contact your workspace owner.',
    ),
  );
});

router.post('/logout', requireAuth, async (req: AuthRequest, res: Response) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;

  if (token) {
    try {
      await revokeSessionByTokenHash(hashToken(token));
    } catch {
      res.status(500).json(buildErrorEnvelope('LOGOUT_FAILED', 'Failed to revoke session'));
      return;
    }
  }

  clearRefreshCookie(res);
  res.json({ success: true });
});

export default router;
