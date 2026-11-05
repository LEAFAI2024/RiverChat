import { readBoundedUtf8 } from './response';

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
};

const loopbackHosts = new Set(['127.0.0.1', 'localhost']);
const roundcubeDockerGateway = { hostname: 'host.docker.internal', port: '33095' };

function isAllowedHttpBase(base: URL): boolean {
  return (
    loopbackHosts.has(base.hostname) ||
    (base.hostname === roundcubeDockerGateway.hostname && base.port === roundcubeDockerGateway.port)
  );
}

export function parseRoundcubeBase(baseUrl: string): URL {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error('EMAIL_IDENTITY_CONFIGURATION_INVALID');
  }
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith('/') ||
    !(base.protocol === 'https:' || (base.protocol === 'http:' && isAllowedHttpBase(base)))
  ) {
    throw new Error('EMAIL_IDENTITY_CONFIGURATION_INVALID');
  }
  return base;
}

/** Host must provide a trusted deployment URL and a transport with bounded connection time. */
export function createRoundcubeIdentityTransport(deps: Dependencies) {
  const base = parseRoundcubeBase(deps.baseUrl);
  if (
    !Number.isSafeInteger(deps.maxBodyBytes) ||
    deps.maxBodyBytes <= 0 ||
    !Number.isSafeInteger(deps.maxCookieHeaderBytes) ||
    deps.maxCookieHeaderBytes <= 0
  ) {
    throw new Error('EMAIL_IDENTITY_CONFIGURATION_INVALID');
  }
  const target = new URL(base);
  target.search = new URLSearchParams({
    _task: 'mail',
    _action: 'plugin.riverchat_identity',
  }).toString();

  return async (
    cookie: string,
  ): Promise<{ status: number; body: unknown; setCookies: string[] }> => {
    if (
      typeof cookie !== 'string' ||
      !cookie ||
      /[\r\n]/.test(cookie) ||
      Buffer.byteLength(cookie, 'utf8') > deps.maxCookieHeaderBytes
    ) {
      throw new Error('EMAIL_SESSION_INVALID');
    }
    const response = await deps.fetch(target, {
      method: 'GET',
      headers: { accept: 'application/json', cookie },
      redirect: 'manual',
    });
    if (response.redirected || response.headers.has('location'))
      throw new Error('EMAIL_IDENTITY_REDIRECT');
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: response.status, body: null, setCookies: [] };
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(contentType)) {
      throw new Error('EMAIL_IDENTITY_RESPONSE_INVALID');
    }
    const cookies = response.headers.getSetCookie();
    if (
      cookies.some((value) => /[\r\n]/.test(value)) ||
      cookies.reduce((total, value) => total + Buffer.byteLength(value, 'utf8'), 0) >
        deps.maxCookieHeaderBytes
    ) {
      throw new Error('EMAIL_IDENTITY_RESPONSE_INVALID');
    }
    const text = await readBoundedUtf8(
      response,
      deps.maxBodyBytes,
      'EMAIL_IDENTITY_RESPONSE_INVALID',
    );
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error('EMAIL_IDENTITY_RESPONSE_INVALID');
    }
    return { status: response.status, body, setCookies: cookies };
  };
}
