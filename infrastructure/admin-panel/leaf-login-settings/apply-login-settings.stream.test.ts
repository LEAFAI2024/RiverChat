import { describe, expect, test } from 'bun:test';
import { updateAdminServer } from './apply-login-settings.mjs';

// Execute the generated SSR adapter with Bun's real HTMLRewriter, not a mock.
const source = `routes: {
    '/health': () => new Response('ok'),
    '/*': async (req) => {
      /* SSR_BODY_START */
      const patched = new Response(res.body, res);
      /* SSR_BODY_END */
      return patched;
    }
  }`;
const patched = updateAdminServer(source);
const body = patched.split('/* SSR_BODY_START */')[1].split('/* SSR_BODY_END */')[0];
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const rewrite = new AsyncFunction('res', 'req', 'BASE_PATH', 'HTMLRewriter', body + '\nreturn patched;');
const request = (method = 'GET') => new Request('http://localhost/projects', { method });

function streamed(parts: string[], headers: HeadersInit = { 'Content-Type': 'text/html; charset=utf-8' }) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      for (const part of parts) {
        await Promise.resolve();
        controller.enqueue(encoder.encode(part));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 201, statusText: 'SSR content', headers });
}

describe('Bun SSR navigation injection', () => {
  test('buffers a chunked SSR body before rewriting and preserves HTTP metadata', async () => {
    const headers = new Headers({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': '999',
      ETag: 'stale-body',
      'Content-Security-Policy': "default-src 'self'",
      'X-Frame-Options': 'DENY',
    });
    headers.append('Set-Cookie', 'first=1; HttpOnly');
    headers.append('Set-Cookie', 'second=2; HttpOnly');
    const result: Response = await rewrite(streamed(['<!doctype html><html><bo', 'dy>Projects', '</body></html>'], headers), request(), '/admin', HTMLRewriter);
    expect(result.status).toBe(201);
    expect(result.statusText).toBe('SSR content');
    expect(result.headers.get('content-length')).toBeNull();
    expect(result.headers.get('etag')).toBeNull();
    expect(result.headers.get('content-security-policy')).toBe("default-src 'self'");
    expect(result.headers.getSetCookie()).toEqual(['first=1; HttpOnly', 'second=2; HttpOnly']);
    const html = await result.text();
    expect(html).toContain('Projects<script src="/admin/assets/leaf-login-settings-navigation.js" defer></script></body>');
    expect(html).toContain('<!doctype html>');
  });

  test('leaves JSON and HEAD responses untouched', async () => {
    const json = streamed(['{"value":1}'], { 'Content-Type': 'application/json', 'Content-Length': '11' });
    const result: Response = await rewrite(json, request(), '', HTMLRewriter);
    expect(await result.text()).toBe('{"value":1}');
    expect(result.headers.get('content-length')).toBe('11');
    const head: Response = await rewrite(streamed(['<html><body>HEAD</body></html>']), request('HEAD'), '', HTMLRewriter);
    expect(await head.text()).toBe('<html><body>HEAD</body></html>');
  });

  test('propagates SSR stream errors instead of returning an incomplete success page', async () => {
    const body = new ReadableStream({ start(controller) { controller.error(new Error('SSR read failed')); } });
    const response = new Response(body, { headers: { 'Content-Type': 'text/html' } });
    await expect(rewrite(response, request(), '', HTMLRewriter)).rejects.toThrow('SSR read failed');
  });
});

