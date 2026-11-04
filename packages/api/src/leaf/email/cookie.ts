import { parseRoundcubeBase } from './identityTransport';

type StoredCookie = { value: string; expires: number | null };
const acceptedNames = new Set(['roundcube_sessid', 'roundcube_sessauth']);

/** Request-local jar. Never share an instance across users, sessions, or concurrent operations. */
export function createRoundcubeCookieJar(baseUrl: string, now: () => number = Date.now) {
  const base = parseRoundcubeBase(baseUrl);
  let cookies = new Map<string, StoredCookie>();
  const pathMatches = (cookiePath: string) =>
    cookiePath.startsWith('/') &&
    (cookiePath === base.pathname ||
      (base.pathname.startsWith(cookiePath) &&
        (cookiePath.endsWith('/') || base.pathname[cookiePath.length] === '/')));

  return {
    cookieHeader(): string {
      const current = now();
      if (!Number.isSafeInteger(current)) throw new Error('EMAIL_COOKIE_CLOCK_INVALID');
      return [...cookies]
        .filter(([, cookie]) => cookie.expires === null || cookie.expires > current)
        .map(([name, cookie]) => `${name}=${cookie.value}`)
        .join('; ');
    },

    updateCookies(headers: string[]): void {
      const current = now();
      if (!Number.isSafeInteger(current)) throw new Error('EMAIL_COOKIE_CLOCK_INVALID');
      const next = new Map(cookies);
      for (const header of headers) {
        if (typeof header !== 'string' || /[\r\n]/.test(header))
          throw new Error('EMAIL_COOKIE_INVALID');
        const [pair, ...attributes] = header.split(';').map((value) => value.trim());
        const equals = pair.indexOf('=');
        if (equals < 1) throw new Error('EMAIL_COOKIE_INVALID');
        const name = pair.slice(0, equals);
        if (!acceptedNames.has(name)) continue;
        const value = pair.slice(equals + 1);
        if (value && !/^[A-Za-z0-9._~+/%=-]+$/.test(value)) throw new Error('EMAIL_COOKIE_INVALID');
        let path: string | undefined;
        let httpOnly = false;
        let secure = false;
        let expires: number | null = null;
        let maxAge: number | undefined;
        const seen = new Set<string>();
        for (const attribute of attributes) {
          const separator = attribute.indexOf('=');
          const key = (separator < 0 ? attribute : attribute.slice(0, separator))
            .trim()
            .toLowerCase();
          const attributeValue = separator < 0 ? '' : attribute.slice(separator + 1).trim();
          if (!key || seen.has(key)) throw new Error('EMAIL_COOKIE_INVALID');
          seen.add(key);
          if (key === 'domain') throw new Error('EMAIL_COOKIE_SCOPE_INVALID');
          if (key === 'path') path = attributeValue;
          if (key === 'httponly') httpOnly = true;
          if (key === 'secure') secure = true;
          if (key === 'expires') {
            expires = Date.parse(attributeValue);
            if (!Number.isFinite(expires)) throw new Error('EMAIL_COOKIE_INVALID');
          }
          if (key === 'max-age') {
            if (!/^-?\d+$/.test(attributeValue)) throw new Error('EMAIL_COOKIE_INVALID');
            maxAge = Number(attributeValue);
            if (!Number.isSafeInteger(maxAge)) throw new Error('EMAIL_COOKIE_INVALID');
          }
        }
        if (
          !path ||
          !pathMatches(path) ||
          !httpOnly ||
          (secure && base.protocol !== 'https:') ||
          (!secure && base.protocol === 'https:')
        ) {
          throw new Error('EMAIL_COOKIE_SCOPE_INVALID');
        }
        if (maxAge !== undefined) {
          expires = current + maxAge * 1000;
          if (!Number.isSafeInteger(expires)) throw new Error('EMAIL_COOKIE_INVALID');
        }
        if (!value || (expires !== null && expires <= current)) next.delete(name);
        else next.set(name, { value, expires });
      }
      cookies = next;
    },

    async clearCookies(): Promise<void> {
      cookies.clear();
    },
  };
}
