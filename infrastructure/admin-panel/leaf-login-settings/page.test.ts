import { describe, expect, test } from 'bun:test';
const { JSDOM } = await import(process.env.LEAF_TEST_JSDOM ?? 'jsdom') as typeof import('jsdom');

async function tick() { await new Promise((resolve) => setTimeout(resolve, 0)); }

async function page(fetcher: (url: string, init?: RequestInit) => Promise<Response>) {
  const dom = new JSDOM(await Bun.file('/app/leaf-login-settings/index.html').text(), {
    url: 'http://localhost:3050/login-settings', runScripts: 'outside-only',
  });
  dom.window.fetch = fetcher as typeof dom.window.fetch;
  dom.window.eval(await Bun.file('/app/leaf-login-settings/page.js').text());
  await tick();
  return dom;
}

describe('login settings form', () => {
  test('loads the actual policy and confirms a mutation by reading it back', async () => {
    let current = 3;
    const methods: string[] = [];
    const dom = await page(async (_url, init) => {
      const method = init?.method ?? 'GET';
      methods.push(method);
      if (method === 'PUT') current = JSON.parse(init?.body as string).maxDevices;
      return Response.json({ maxDevices: current });
    });
    const document = dom.window.document;
    const input = document.querySelector<HTMLInputElement>('#max-devices')!;
    expect(input.value).toBe('3');
    input.value = '4';
    document.querySelector('#policy-form')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await tick();
    expect(methods).toEqual(['GET', 'PUT', 'GET']);
    expect(document.querySelector('#status')!.textContent).toBe('Login settings saved.');
    dom.window.close();
  });

  test('shows a failed read and preserves a retry path without displaying a default', async () => {
    let unavailable = true;
    const dom = await page(async () => unavailable
      ? new Response(null, { status: 503 }) : Response.json({ maxDevices: 5 }));
    const document = dom.window.document;
    const input = document.querySelector<HTMLInputElement>('#max-devices')!;
    expect(input.value).toBe('');
    expect(input.disabled).toBe(true);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(false);
    unavailable = false;
    document.querySelector<HTMLButtonElement>('#retry')!.click();
    await tick();
    expect(input.value).toBe('5');
    expect(input.disabled).toBe(false);
    dom.window.close();
  });

  test('does not claim success when readback differs from the saved value', async () => {
    const dom = await page(async () => Response.json({ maxDevices: 3 }));
    const document = dom.window.document;
    document.querySelector<HTMLInputElement>('#max-devices')!.value = '4';
    document.querySelector('#policy-form')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await tick();
    expect(document.querySelector('#status')!.textContent).toBe('');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(false);
    expect(document.querySelector<HTMLButtonElement>('#save')!.disabled).toBe(true);
    dom.window.close();
  });

  test('session revocation carries the selected account and refreshes device rows', async () => {
    const session = { id: 'a'.repeat(64), createdAt: null, lastAttemptAt: '2026-11-21T00:00:00Z', expiresAt: '2026-11-22T00:00:00Z' };
    const deletes: unknown[] = [];
    let active = true;
    const dom = await page(async (url, init) => {
      if (init?.method === 'DELETE') {
        deletes.push(JSON.parse(init.body as string)); active = false;
        return new Response(null, { status: 204 });
      }
      if (url.includes('/users')) return Response.json({ users: [{ id: 'account-1', name: 'Account One', email: 'account@example.invalid' }] });
      return url.includes('/sessions') ? Response.json({ sessions: active ? [session] : [] }) : Response.json({ maxDevices: 3 });
    });
    const document = dom.window.document;
    document.querySelector<HTMLInputElement>('#account-search')!.value = 'account';
    document.querySelector('#user-search-form')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await tick();
    expect(document.querySelector('#account-id')!.textContent).toContain('Account One (account@example.invalid)');
    document.querySelector<HTMLSelectElement>('#account-id')!.value = 'account-1';
    document.querySelector('#sessions-form')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await tick();
    expect(document.querySelector('#sessions-list')!.textContent).toContain('Web browser');
    document.querySelector<HTMLButtonElement>('#sessions-list button')!.click();
    await tick();
    expect(deletes).toEqual([{ riverUserId: 'account-1' }]);
    expect(document.querySelector('#sessions-list')!.children.length).toBe(0);
    expect(document.querySelector('#sessions-status')!.textContent).toBe('No active device logins.');
    dom.window.close();
  });
});

test('adds one login settings link after Configuration and restores it after SPA rerender', async () => {
  const dom = new JSDOM('<html lang="en"><body><nav><a href="/configuration">Configuration</a></nav></body></html>', {
    url: 'http://localhost:3050/projects', runScripts: 'outside-only',
  });
  dom.window.eval(await Bun.file('/app/leaf-login-settings/navigation.js').text());
  expect(dom.window.document.querySelector('[data-leaf-login-settings]')?.getAttribute('href')).toBe('/login-settings');
  dom.window.document.querySelector('nav')!.innerHTML = '<a href="/configuration">Configuration</a>';
  await tick();
  expect(dom.window.document.querySelectorAll('[data-leaf-login-settings]').length).toBe(1);
  dom.window.close();
});
