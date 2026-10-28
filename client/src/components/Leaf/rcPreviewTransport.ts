/** RC account transport. A 401 is returned to the UI, never converted into a navigation. */
export async function requestRcPreview(
  path: string,
  token: string | undefined,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  method: 'GET' | 'POST' = 'GET',
): Promise<{ status: number; body: unknown }> {
  if (!token) return { status: 401, body: null };
  const url = new URL(path, window.location.href);
  if (url.origin !== window.location.origin) throw new Error('RC_PREVIEW_CROSS_ORIGIN');
  const response = await fetcher(url.href, {
    method,
    headers: { Authorization: token, Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (response.status === 204) return { status: 204, body: null };
  if (response.status !== 200) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      /* Preserve the failure status even if the body is not JSON. */
    }
    return { status: response.status, body };
  }
  return { status: response.status, body: await response.json() };
}
