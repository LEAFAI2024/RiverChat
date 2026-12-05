import type { PrivateEmailProviderInput } from './input';
import { parseRoundcubeBase } from './identityTransport';
import { privateEmailProviderInput } from './input';
import { readBoundedUtf8 } from './response';

export class RoundcubeSourceStaleError extends Error {}

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
};

export type RoundcubeReadSession = {
  cookieHeader: () => string;
  updateCookies: (values: string[]) => void;
  verifyIdentity: () => Promise<void>;
};

export type RoundcubeReadResult = { value: unknown; setCookies: string[] };

/** The host supplies a trusted endpoint and enforces network timeouts and upstream read limits. */
export function createRoundcubeReadTransport(
  deps: Dependencies,
): (
  session: RoundcubeReadSession,
  input: PrivateEmailProviderInput,
) => Promise<RoundcubeReadResult> {
  const base = parseRoundcubeBase(deps.baseUrl);
  if (
    !Number.isSafeInteger(deps.maxBodyBytes) ||
    deps.maxBodyBytes <= 0 ||
    !Number.isSafeInteger(deps.maxCookieHeaderBytes) ||
    deps.maxCookieHeaderBytes <= 0
  ) {
    throw new Error('EMAIL_READ_CONFIGURATION_INVALID');
  }
  return async (
    session: RoundcubeReadSession,
    input: PrivateEmailProviderInput,
  ): Promise<RoundcubeReadResult> => {
    const cookie = session.cookieHeader();
    const parsed = privateEmailProviderInput.safeParse(input);
    if (
      !parsed.success ||
      typeof cookie !== 'string' ||
      !cookie ||
      /[\r\n]/.test(cookie) ||
      Buffer.byteLength(cookie, 'utf8') > deps.maxCookieHeaderBytes
    ) {
      throw new Error('EMAIL_READ_REQUEST_INVALID');
    }
    const tokenTarget = new URL(base);
    tokenTarget.search = new URLSearchParams({
      _task: 'mail',
      _action: 'plugin.riverchat_read_token',
    }).toString();
    const tokenResponse = await deps.fetch(tokenTarget, {
      method: 'GET',
      headers: { accept: 'application/json', cookie },
      redirect: 'manual',
    });
    if (
      tokenResponse.redirected ||
      tokenResponse.headers.has('location') ||
      tokenResponse.status !== 200 ||
      !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(
        tokenResponse.headers.get('content-type') ?? '',
      )
    ) {
      await tokenResponse.body?.cancel();
      throw new Error('EMAIL_READ_TOKEN_UNAVAILABLE');
    }
    const tokenCookies = tokenResponse.headers.getSetCookie();
    if (
      tokenCookies.some((value) => /[\r\n]/.test(value)) ||
      tokenCookies.reduce((sum, value) => sum + Buffer.byteLength(value, 'utf8'), 0) >
        deps.maxCookieHeaderBytes
    ) {
      await tokenResponse.body?.cancel();
      throw new Error('EMAIL_READ_TOKEN_UNAVAILABLE');
    }
    const tokenText = await readBoundedUtf8(
      tokenResponse,
      Math.min(deps.maxBodyBytes, 512),
      'EMAIL_READ_TOKEN_UNAVAILABLE',
    );
    let tokenData: unknown;
    try {
      tokenData = JSON.parse(tokenText);
    } catch {
      throw new Error('EMAIL_READ_TOKEN_UNAVAILABLE');
    }
    if (
      !tokenData ||
      typeof tokenData !== 'object' ||
      Object.keys(tokenData).length !== 1 ||
      !('token' in tokenData) ||
      typeof tokenData.token !== 'string' ||
      !/^[A-Za-z0-9]{16,128}$/.test(tokenData.token)
    ) {
      throw new Error('EMAIL_READ_TOKEN_UNAVAILABLE');
    }
    if (tokenCookies.length > 0) {
      session.updateCookies(tokenCookies);
      await session.verifyIdentity();
    }
    const activeCookie = session.cookieHeader();
    if (
      !activeCookie ||
      /[\r\n]/.test(activeCookie) ||
      Buffer.byteLength(activeCookie, 'utf8') > deps.maxCookieHeaderBytes
    ) {
      throw new Error('EMAIL_READ_REQUEST_INVALID');
    }
    const params = new URLSearchParams({
      _task: 'mail',
      _action: 'plugin.riverchat_email_read',
    });
    const target = new URL(base);
    target.search = params.toString();
    const response = await deps.fetch(target, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-roundcube-request': tokenData.token,
        cookie: activeCookie,
      },
      body: JSON.stringify(parsed.data),
      redirect: 'manual',
    });
    if (
      (input.operation === 'source' ||
        input.operation === 'source_attachment' ||
        input.operation === 'read_many' ||
        (input.operation === 'search' && input.cursor !== undefined)) &&
      !response.redirected &&
      !response.headers.has('location') &&
      response.status === 409
    ) {
      await response.body?.cancel();
      throw new RoundcubeSourceStaleError('EMAIL_SOURCE_STALE');
    }
    if (response.redirected || response.headers.has('location') || response.status !== 200) {
      await response.body?.cancel();
      throw new Error('EMAIL_READ_UNAVAILABLE');
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(contentType)) {
      await response.body?.cancel();
      throw new Error('EMAIL_READ_RESPONSE_INVALID');
    }
    const setCookies = response.headers.getSetCookie();
    if (
      setCookies.some((value) => /[\r\n]/.test(value)) ||
      setCookies.reduce((sum, value) => sum + Buffer.byteLength(value, 'utf8'), 0) >
        deps.maxCookieHeaderBytes
    ) {
      await response.body?.cancel();
      throw new Error('EMAIL_READ_RESPONSE_INVALID');
    }
    const text = await readBoundedUtf8(response, deps.maxBodyBytes, 'EMAIL_READ_RESPONSE_INVALID');
    try {
      return { value: JSON.parse(text) as unknown, setCookies };
    } catch {
      throw new Error('EMAIL_READ_RESPONSE_INVALID');
    }
  };
}
