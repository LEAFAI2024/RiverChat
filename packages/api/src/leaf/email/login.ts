import { parseRoundcubeBase } from './identityTransport';
import { readBoundedUtf8 } from './response';

type SessionJar = {
  cookieHeader: () => string;
  updateCookies: (values: string[]) => void;
  clearCookies: () => Promise<void>;
};

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  jar: SessionJar;
  /** Must confirm the logged-in Roundcube username, server, port and TLS mode. */
  verifyIdentity: () => Promise<void>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
  signal?: AbortSignal;
};

function isCancelled(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true &&
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  );
}

const safeCodes = new Set([
  'EMAIL_LOGIN_CONFIGURATION_INVALID',
  'EMAIL_LOGIN_REQUEST_INVALID',
  'EMAIL_LOGIN_REJECTED',
  'EMAIL_LOGIN_RESPONSE_INVALID',
  'EMAIL_LOGIN_IDENTITY_MISMATCH',
  'EMAIL_LOGIN_IDENTITY_UNAVAILABLE',
  'EMAIL_LOGIN_SESSION_CLEANUP_FAILED',
]);

/** Host owns timeouts, exclusive jar access, and preventing credentials/cookies from entering logs. */
export async function loginRoundcube(
  credentials: { username: string; secret: string },
  deps: Dependencies,
): Promise<void> {
  try {
    let base: URL;
    try {
      base = parseRoundcubeBase(deps.baseUrl);
    } catch {
      throw new Error('EMAIL_LOGIN_CONFIGURATION_INVALID');
    }
    if (
      !Number.isSafeInteger(deps.maxBodyBytes) ||
      deps.maxBodyBytes <= 0 ||
      !Number.isSafeInteger(deps.maxCookieHeaderBytes) ||
      deps.maxCookieHeaderBytes <= 0
    ) {
      throw new Error('EMAIL_LOGIN_CONFIGURATION_INVALID');
    }
    if (
      typeof credentials.username !== 'string' ||
      !credentials.username ||
      credentials.username.trim() !== credentials.username ||
      /[\r\n]/.test(credentials.username) ||
      typeof credentials.secret !== 'string' ||
      !credentials.secret
    ) {
      throw new Error('EMAIL_LOGIN_REQUEST_INVALID');
    }
    try {
      await deps.jar.clearCookies();
    } catch {
      throw new Error('EMAIL_LOGIN_SESSION_CLEANUP_FAILED');
    }
    if (deps.jar.cookieHeader()) throw new Error('EMAIL_LOGIN_SESSION_CLEANUP_FAILED');
    const target = new URL(base);
    target.search = new URLSearchParams({ _task: 'login' }).toString();
    const applyCookies = (response: Response) => {
      const values = response.headers.getSetCookie();
      if (
        values.some((value) => /[\r\n]/.test(value)) ||
        values.reduce((sum, value) => sum + Buffer.byteLength(value, 'utf8'), 0) >
          deps.maxCookieHeaderBytes
      ) {
        throw new Error('EMAIL_LOGIN_RESPONSE_INVALID');
      }
      deps.jar.updateCookies(values);
    };
    const cookieHeader = () => {
      const cookie = deps.jar.cookieHeader();
      if (
        !cookie ||
        /[\r\n]/.test(cookie) ||
        Buffer.byteLength(cookie, 'utf8') > deps.maxCookieHeaderBytes
      ) {
        throw new Error('EMAIL_LOGIN_RESPONSE_INVALID');
      }
      return cookie;
    };

    const page = await deps.fetch(target, {
      method: 'GET',
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    if (
      page.status !== 200 ||
      page.redirected ||
      page.headers.has('location') ||
      !/^text\/html(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(
        page.headers.get('content-type') ?? '',
      )
    ) {
      throw new Error('EMAIL_LOGIN_RESPONSE_INVALID');
    }
    applyCookies(page);
    const html = await readBoundedUtf8(page, deps.maxBodyBytes, 'EMAIL_LOGIN_RESPONSE_INVALID');
    const tokens = [
      ...html.matchAll(
        /<input\b[^>]*\bname=["']_token["'][^>]*\bvalue=["']([A-Za-z0-9+/_=-]{16,128})["'][^>]*>/gi,
      ),
    ];
    if (
      tokens.length !== 1 ||
      !/\bname=["']_user["']/i.test(html) ||
      !/\bname=["']_pass["']/i.test(html)
    ) {
      throw new Error('EMAIL_LOGIN_RESPONSE_INVALID');
    }
    const body = new URLSearchParams({
      _task: 'login',
      _action: 'login',
      _token: tokens[0][1],
      _user: credentials.username,
      _pass: credentials.secret,
      _timezone: 'UTC',
    }).toString();
    if (Buffer.byteLength(body, 'utf8') > deps.maxBodyBytes) {
      throw new Error('EMAIL_LOGIN_REQUEST_INVALID');
    }
    const result = await deps.fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookieHeader() },
      body,
      redirect: 'manual',
    });
    if (
      !result.redirected &&
      (result.status === 401 || result.status === 200) &&
      result.headers.get('x-riverchat-roundcube-login') === 'rejected' &&
      /^text\/html(?:\s*;|$)/i.test(result.headers.get('content-type') ?? '')
    ) {
      await result.body?.cancel();
      throw new Error('EMAIL_LOGIN_REJECTED');
    }
    if (result.redirected || result.status !== 302) {
      await result.body?.cancel();
      throw new Error(
        result.redirected ? 'EMAIL_LOGIN_RESPONSE_INVALID' : 'EMAIL_LOGIN_UNAVAILABLE',
      );
    }
    const location = result.headers.get('location');
    if (!location) throw new Error('EMAIL_LOGIN_RESPONSE_INVALID');
    const redirect = new URL(location, base);
    if (redirect.origin !== base.origin) throw new Error('EMAIL_LOGIN_RESPONSE_INVALID');
    if (redirect.searchParams.has('_err') || redirect.searchParams.get('_task') === 'login') {
      throw new Error('EMAIL_LOGIN_REJECTED');
    }
    await result.body?.cancel();
    applyCookies(result);
    try {
      await deps.verifyIdentity();
    } catch (error) {
      if (isCancelled(error, deps.signal)) throw error;
      if (error instanceof Error && error.message === 'EMAIL_IDENTITY_MISMATCH') {
        throw new Error('EMAIL_LOGIN_IDENTITY_MISMATCH');
      }
      throw new Error('EMAIL_LOGIN_IDENTITY_UNAVAILABLE');
    }
  } catch (error) {
    const code =
      error instanceof Error && safeCodes.has(error.message)
        ? error.message
        : 'EMAIL_LOGIN_UNAVAILABLE';
    try {
      await deps.jar.clearCookies();
    } catch {
      throw new Error('EMAIL_LOGIN_SESSION_CLEANUP_FAILED');
    }
    if (isCancelled(error, deps.signal)) throw error;
    throw new Error(code);
  }
}
