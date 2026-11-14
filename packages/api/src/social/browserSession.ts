import type { HubOpenIMUserSession } from './hubOpenIMSession';

type BrowserAddresses = Pick<HubOpenIMUserSession, 'apiAddr' | 'wsAddr'>;

/** Browser URLs must be explicit; the Hub's container-only addresses are not browser URLs. */
export function getBrowserOpenIMAddresses(env: NodeJS.ProcessEnv): BrowserAddresses | null {
  const apiAddr = env.OPENIM_PUBLIC_API_URL;
  const wsAddr = env.OPENIM_PUBLIC_WS_URL;
  if (!apiAddr || !wsAddr || apiAddr.trim() !== apiAddr || wsAddr.trim() !== wsAddr) return null;

  const valid = (value: string, secure: string, insecure: string): boolean => {
    try {
      const url = new URL(value);
      const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      return (
        (url.protocol === secure || (url.protocol === insecure && loopback)) &&
        !url.username &&
        !url.password &&
        url.pathname === '/' &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  };
  if (!valid(apiAddr, 'https:', 'http:') || !valid(wsAddr, 'wss:', 'ws:')) return null;
  if ((new URL(apiAddr).protocol === 'https:') !== (new URL(wsAddr).protocol === 'wss:'))
    return null;
  return { apiAddr, wsAddr };
}
