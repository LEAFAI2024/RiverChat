import { apiBaseUrl } from './api-endpoints';

export const rcAccountsEndpoint = (): string => `${apiBaseUrl()}/api/auth/leaf/rc/accounts`;
export const rcEnsureEndpoint = (): string => `${rcAccountsEndpoint()}/ensure`;
export const rcAutoEndpoint = (): string => `${rcAccountsEndpoint()}/auto`;
export const rcSelectionEndpoint = (): string => `${rcAccountsEndpoint()}/selection`;

export type RcAccountTransportResult = { status: number; body: unknown };

export async function requestRcAccount(
  path: string,
  token: string | undefined,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  method: 'GET' | 'POST' | 'PUT' = 'GET',
  body?: { projectId: string } | { id: string; version: number },
): Promise<RcAccountTransportResult> {
  if (!token) return { status: 401, body: null };
  const url = new URL(path, window.location.href);
  if (url.origin !== window.location.origin) throw new Error('RC_PREVIEW_CROSS_ORIGIN');
  const response = await fetcher(url.href, {
    method,
    headers: {
      Authorization: token,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 204) return { status: 204, body: null };
  if (response.status !== 200) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      /* Preserve the status. */
    }
    return { status: response.status, body };
  }
  return { status: response.status, body: await response.json() };
}
