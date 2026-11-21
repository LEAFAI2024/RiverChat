import { requestHandler } from '@tanstack/start-server-core';
import { useAppSession, getSessionConfig } from './session';
import { apiFetch } from './utils/api';

const basePath = (process.env.VITE_BASE_PATH || '').replace(/\/$/, '');
const pagePath = `${basePath}/login-settings`;
const noStore = { 'Cache-Control': 'no-store' };
const sessionIdentifier = /^(?:[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;

interface LoginSettingsSession {
  data: { token?: string; user?: unknown; lastActivity?: number };
  update: (data: { lastActivity: number }) => Promise<unknown>;
  clear: () => Promise<unknown>;
}

export interface LoginSettingsDependencies {
  session: () => Promise<LoginSettingsSession>;
  idleTimeout: () => number;
  api: (path: string, init?: RequestInit) => Promise<Response>;
  readPage: () => Promise<string>;
  now: () => number;
}

function jsonError(status: number, error: string) {
  return Response.json({ error }, { status, headers: noStore });
}

/** Uses the same sealed cookie, refresh logic and API authorization as existing Admin pages. */
export function createLoginSettingsHandler(deps: LoginSettingsDependencies) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const isPage = url.pathname === pagePath;
    const isPolicy = url.pathname === `${pagePath}/policy`;
    const isSessions = url.pathname === `${pagePath}/sessions`;
    const isUsers = url.pathname === `${pagePath}/users`;
    const sessionPrefix = `${pagePath}/sessions/`;
    const sessionSuffix = url.pathname.startsWith(sessionPrefix) ? url.pathname.slice(sessionPrefix.length) : '';
    const sessionId = sessionIdentifier.test(sessionSuffix) ? sessionSuffix : undefined;
    if (!isPage && !isPolicy && !isSessions && !isUsers && !sessionId) {
      return jsonError(404, 'NOT_FOUND');
    }
    const allowed = isPolicy ? ['GET', 'PUT'] : sessionId ? ['DELETE'] : ['GET'];
    if (!allowed.includes(request.method)) {
      return jsonError(405, 'METHOD_NOT_ALLOWED');
    }
    if (['PUT', 'DELETE'].includes(request.method) && request.headers.get('origin') !== url.origin) {
      return jsonError(403, 'INVALID_ORIGIN');
    }

    const session = await deps.session();
    const now = deps.now();
    const idleExpired = session.data.lastActivity !== undefined &&
      now - session.data.lastActivity > deps.idleTimeout();
    if (!session.data.token || !session.data.user || idleExpired) {
      if (idleExpired) await session.clear();
      return isPage
        ? Response.redirect(`${url.origin}${basePath}/login`, 302)
        : jsonError(401, 'ADMIN_SESSION_REQUIRED');
    }

    let body: string | undefined;
    if (request.method === 'PUT' || request.method === 'DELETE') {
      let input: unknown;
      try {
        input = await request.json();
      } catch {
        return jsonError(400, 'INVALID_LOGIN_POLICY');
      }
      const data = input as { maxDevices?: unknown; riverUserId?: unknown } | null;
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).length !== 1) {
        return jsonError(400, 'INVALID_LOGIN_POLICY');
      }
      if (isPolicy && (!Number.isInteger(data.maxDevices) ||
        (data.maxDevices as number) < 1 || (data.maxDevices as number) > 20)) {
        return jsonError(400, 'INVALID_LOGIN_POLICY');
      }
      if (sessionId && (typeof data.riverUserId !== 'string' ||
        !data.riverUserId.trim() || data.riverUserId.length > 256)) {
        return jsonError(400, 'INVALID_ACCOUNT_ID');
      }
      body = JSON.stringify(data);
    }

    let apiPath = '/api/admin/leaf-login-policy';
    if (isSessions) {
      const userId = url.searchParams.get('riverUserId');
      if (!userId?.trim() || userId.length > 256 || [...url.searchParams.keys()].length !== 1) {
        return jsonError(400, 'INVALID_ACCOUNT_ID');
      }
      apiPath = `/api/admin/leaf-login-sessions?riverUserId=${encodeURIComponent(userId)}`;
    }
    if (sessionId) apiPath = `/api/admin/leaf-login-sessions/${sessionId}`;
    if (isUsers) {
      const query = url.searchParams.get('q');
      if (!query || query.trim().length < 2 || query.length > 200 || [...url.searchParams.keys()].length !== 1) {
        return jsonError(400, 'INVALID_ACCOUNT_SEARCH');
      }
      apiPath = `/api/admin/users/search?q=${encodeURIComponent(query.trim())}`;
    }

    let upstream: Response;
    try {
      upstream = await deps.api(apiPath, {
        method: request.method,
        ...(body === undefined ? {} : { body }),
      });
    } catch {
      return jsonError(502, 'LOGIN_POLICY_REQUEST_FAILED');
    }
    if (!upstream.ok) {
      return jsonError(upstream.status, 'LOGIN_POLICY_REQUEST_REJECTED');
    }
    if (sessionId) {
      await session.update({ lastActivity: now });
      return new Response(null, { status: 204, headers: noStore });
    }
    if (isUsers) {
      let payload: unknown;
      try { payload = await upstream.json(); } catch { return jsonError(502, 'INVALID_USERS_RESPONSE'); }
      const users = (payload as { users?: unknown })?.users;
      if (!Array.isArray(users) || users.length > 50 || users.some((user) =>
        !user || typeof user.id !== 'string' || !user.id ||
        typeof user.name !== 'string' || typeof user.email !== 'string')) {
        return jsonError(502, 'INVALID_USERS_RESPONSE');
      }
      await session.update({ lastActivity: now });
      return Response.json({ users: users.map(({ id, name, email }) => ({ id, name, email })) }, { headers: noStore });
    }
    if (isSessions) {
      let payload: unknown;
      try { payload = await upstream.json(); } catch { return jsonError(502, 'INVALID_SESSION_RESPONSE'); }
      const sessions = (payload as { sessions?: unknown })?.sessions;
      if (!Array.isArray(sessions) || sessions.some((item) =>
        !item || typeof item.id !== 'string' || !sessionIdentifier.test(item.id) ||
        (item.createdAt !== null && !Number.isFinite(Date.parse(item.createdAt))) ||
        !Number.isFinite(Date.parse(item.lastAttemptAt)) || !Number.isFinite(Date.parse(item.expiresAt)))) {
        return jsonError(502, 'INVALID_SESSION_RESPONSE');
      }
      await session.update({ lastActivity: now });
      return Response.json({ sessions: sessions.map(({ id, createdAt, lastAttemptAt, expiresAt }) =>
        ({ id, createdAt, lastAttemptAt, expiresAt })) }, { headers: noStore });
    }
    let policy: { maxDevices?: unknown };
    try {
      policy = await upstream.json();
    } catch {
      return jsonError(502, 'INVALID_LOGIN_POLICY_RESPONSE');
    }
    if (!policy || typeof policy !== 'object' ||
      !Number.isInteger(policy.maxDevices) ||
      (policy.maxDevices as number) < 1 || (policy.maxDevices as number) > 20) {
      return jsonError(502, 'INVALID_LOGIN_POLICY_RESPONSE');
    }
    await session.update({ lastActivity: now });
    if (!isPage) return Response.json({ maxDevices: policy.maxDevices }, { headers: noStore });
    return new Response(await deps.readPage(), {
      headers: { ...noStore, 'Content-Type': 'text/html; charset=utf-8' },
    });
  };
}

export const loginSettingsHandler = requestHandler(createLoginSettingsHandler({
  session: useAppSession,
  idleTimeout: () => getSessionConfig().idleTimeout,
  api: apiFetch,
  readPage: () => Bun.file(new URL('../../leaf-login-settings/index.html', import.meta.url)).text(),
  now: Date.now,
}));
