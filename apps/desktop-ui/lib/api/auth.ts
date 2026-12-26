import { apiFetch, ApiError, NetworkError } from './fetch';
import { getCloudApiUrl } from './client';
import { isDesktopRuntime } from './runtime';
import { clearStoredSession, getToken, setRefreshToken, setToken } from './token-store';
import type { User } from './types';

const TOKEN_VERIFY_TIMEOUT_MS = 15_000;
const TOKEN_VERIFY_MIN_RETRY_MS = 300;
const TOKEN_VERIFY_MAX_RETRY_MS = 1_250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  return (
    err instanceof NetworkError ||
    (err instanceof ApiError && (err.status === 408 || err.status === 429 || err.status >= 500))
  );
}

function removeTokenIfCurrent(token: string): void {
  if (getToken() === token) {
    setToken(null);
  }
}

/** The signed-in user, or null. Always asks the cloud API. */
export async function fetchCurrentUser(): Promise<User | null> {
  if (typeof window === 'undefined') return null;
  const token = getToken();
  if (!token) return null;

  try {
    return await apiFetch<User>('/api/auth/me', { allowUnauthenticated: true });
  } catch (err) {
    if (err instanceof NetworkError) return null;
    if (err instanceof ApiError && err.status !== 401) return null;
    removeTokenIfCurrent(token);
    return null;
  }
}

/**
 * Verify an access token against the cloud API, then adopt it.
 *
 * Used by the web `/auth/session` route, the only place a token arrives in a
 * URL. Nothing is stored until the API has accepted the token.
 */
export async function verifyCallbackToken(token: string): Promise<User> {
  if (typeof window === 'undefined') {
    throw new NetworkError('Cannot verify callback token outside the browser');
  }

  const deadline = Date.now() + TOKEN_VERIFY_TIMEOUT_MS;
  let retryDelayMs = TOKEN_VERIFY_MIN_RETRY_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const user = await apiFetch<User>('/api/auth/me', { authToken: token });
      setToken(token);
      return user;
    } catch (err) {
      lastError = err;
      if (!isRetryableError(err)) throw err;
      await sleep(Math.min(retryDelayMs, Math.max(0, deadline - Date.now())));
      retryDelayMs = Math.min(TOKEN_VERIFY_MAX_RETRY_MS, retryDelayMs + 150);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Token verification failed');
}

export const LOCAL_LOGIN_UNAVAILABLE_MESSAGE =
  'Local sign-in is not available on this server.';

export interface AuthProviders {
  local: { enabled: boolean };
}

/** Which sign-in methods the cloud API accepts right now. */
export async function fetchAuthProviders(): Promise<AuthProviders> {
  try {
    const providers = await apiFetch<AuthProviders>('/api/auth/providers', { anonymous: true });
    return { local: { enabled: providers?.local?.enabled === true } };
  } catch {
    return { local: { enabled: false } };
  }
}

export type LoginResult =
  | { status: 'signed_in'; user: User }
  | { status: 'two_factor_required'; tempToken: string }
  | { status: 'unavailable' };

interface LocalLoginResponse {
  token?: string;
  refreshToken?: string;
  twoFactorRequired?: boolean;
  tempToken?: string;
}

async function adoptSession(token: string, refreshToken: string): Promise<User> {
  setToken(token);
  setRefreshToken(refreshToken);
  return apiFetch<User>('/api/auth/me');
}

/** Finish a sign-in that requires a TOTP code (`POST /api/auth/2fa/validate`). */
export async function completeTwoFactorLogin(tempToken: string, code: string): Promise<User> {
  const body = await apiFetch<{ token?: string; refreshToken?: string }>('/api/auth/2fa/validate', {
    method: 'POST',
    anonymous: true,
    body: JSON.stringify({ tempToken, code }),
  });
  if (!body.token) throw new ApiError(401, 'Two-factor sign-in failed');
  setToken(body.token);
  if (body.refreshToken) setRefreshToken(body.refreshToken);
  return apiFetch<User>('/api/auth/me');
}

/** Start a local session. */
export async function startLogin(): Promise<LoginResult> {
  const providers = await fetchAuthProviders();
  if (!providers.local.enabled) return { status: 'unavailable' };

  let body: LocalLoginResponse;
  try {
    body = await apiFetch<LocalLoginResponse>('/api/auth/local', {
      method: 'POST',
      anonymous: true,
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 503) return { status: 'unavailable' };
    throw err;
  }

  if (body.twoFactorRequired && body.tempToken) {
    return { status: 'two_factor_required', tempToken: body.tempToken };
  }
  if (!body.token || !body.refreshToken) {
    throw new ApiError(500, 'The server did not return a session.');
  }
  return { status: 'signed_in', user: await adoptSession(body.token, body.refreshToken) };
}

export async function updateEmail(email: string): Promise<User> {
  return apiFetch<User>('/api/auth/me', {
    method: 'PATCH',
    body: JSON.stringify({ email }),
  });
}

/**
 * Sign out: revoke the session at the cloud API (best effort — it also clears
 * the web refresh cookie), forget local credentials, and go home.
 */
export function logout(): void {
  const token = getToken();
  if (token) {
    const desktop = isDesktopRuntime();
    void fetch(`${getCloudApiUrl()}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      credentials: desktop ? 'omit' : 'include',
      keepalive: true,
    }).catch(() => undefined);
  }
  clearStoredSession();
  window.location.href = '/';
}
