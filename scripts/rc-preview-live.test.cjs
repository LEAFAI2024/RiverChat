const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const root = process.env.RC_UI_TEST_NODE_MODULES;
if (!root || !path.isAbsolute(root)) throw new Error('RC_UI_TEST_NODE_MODULES is required');
const ts = require(path.join(root, 'typescript'));
const filename = path.join(__dirname, '../client/src/components/Leaf/rcPreviewTransport.ts');
const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  reportDiagnostics: true,
});
assert.deepEqual(output.diagnostics || [], []);
const mod = new Module(filename, module);
mod.filename = filename;
mod.paths = Module._nodeModulePaths(path.dirname(filename));
mod.require = (id) => {
  throw new Error(`Unexpected transport dependency: ${id}`);
};

const originalWindow = globalThis.window;
const originalLocation = globalThis.location;
const originalFetch = globalThis.fetch;
const origin = 'https://riverchat.example';
let redirects = 0;
const location = {
  href: `${origin}/chat`,
  origin,
  assign() {
    redirects += 1;
  },
  replace() {
    redirects += 1;
  },
};
globalThis.window = { location };
globalThis.location = location;
globalThis.fetch = () => {
  throw new Error('Real network access is forbidden');
};
after(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (originalLocation === undefined) delete globalThis.location;
  else globalThis.location = originalLocation;
  globalThis.fetch = originalFetch;
});
mod._compile(output.outputText, filename);
const { requestRcPreview } = mod.exports;
assert.equal(typeof requestRcPreview, 'function');

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function assertFailure(operation) {
  try {
    const result = await operation();
    assert.ok(result && (result.status < 200 || result.status >= 300), 'must not return success');
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
  }
}

test('same-origin requests use the injected fetcher, bearer token, credentials and signal', async () => {
  const controller = new AbortController();
  const body = { ok: true, value: { id: 'RC003' } };
  let calls = 0;
  const fetcher = async (input, init) => {
    calls += 1;
    assert.equal(new URL(String(input), origin).href, `${origin}/api/preview?version=1`);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.signal, controller.signal);
    return jsonResponse(200, body);
  };
  assert.deepEqual(
    await requestRcPreview(
      '/api/preview?version=1',
      'Bearer test-token',
      controller.signal,
      fetcher,
    ),
    { status: 200, body },
  );
  assert.equal(calls, 1);
});

test('accepts an absolute URL at the current origin', async () => {
  let calls = 0;
  const body = { ok: true };
  const result = await requestRcPreview(
    `${origin}/api/preview`,
    'token',
    new AbortController().signal,
    async () => {
      calls += 1;
      return jsonResponse(200, body);
    },
  );
  assert.deepEqual(result, { status: 200, body });
  assert.equal(calls, 1);
});

test('a missing token returns 401 without a request', async () => {
  for (const token of ['', null, undefined]) {
    let calls = 0;
    const result = await requestRcPreview(
      '/api/preview',
      token,
      new AbortController().signal,
      async () => {
        calls += 1;
        throw new Error('must not fetch');
      },
    );
    assert.equal(result.status, 401);
    assert.equal(calls, 0);
  }
});

test('cross-origin and malformed URLs are rejected without sending a token', async () => {
  for (const url of [
    'https://other.example/api/preview',
    '//other.example/api/preview',
    'https://riverchat.example.evil.test/api',
    'http://riverchat.example/api',
    'http://[',
  ]) {
    let calls = 0;
    await assertFailure(() =>
      requestRcPreview(url, 'token', new AbortController().signal, async () => {
        calls += 1;
        throw new Error('must not fetch');
      }),
    );
    assert.equal(calls, 0, url);
  }
});

test('preserves a JSON 401 response without redirecting to login', async () => {
  const body = { error: 'unauthorized' };
  const previousRedirects = redirects;
  const previousHref = location.href;
  const result = await requestRcPreview(
    '/api/preview',
    'token',
    new AbortController().signal,
    async () => jsonResponse(401, body),
  );
  assert.deepEqual(result, { status: 401, body });
  assert.equal(redirects, previousRedirects);
  assert.equal(location.href, previousHref);
  assert.equal(globalThis.window.location, location);
  assert.equal(globalThis.location, location);
});

test('cancellation before and during a request never returns success', async () => {
  const before = new AbortController();
  before.abort();
  await assertFailure(() =>
    requestRcPreview('/api/preview', 'token', before.signal, async (_input, init) => {
      assert.equal(init.signal, before.signal);
      throw new DOMException('Aborted', 'AbortError');
    }),
  );

  const during = new AbortController();
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pending = requestRcPreview('/api/preview', 'token', during.signal, (_input, init) => {
    assert.equal(init.signal, during.signal);
    started();
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true },
      );
    });
  });
  await Promise.race([
    ready,
    pending.then(() => {
      throw new Error('request completed before cancellation');
    }),
  ]);
  during.abort();
  await assertFailure(() => pending);
});

test('non-JSON response and fetch failures never return success', async () => {
  await assertFailure(() =>
    requestRcPreview(
      '/api/preview',
      'token',
      new AbortController().signal,
      async () =>
        new Response('<html>invalid</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ),
  );
  await assertFailure(() =>
    requestRcPreview('/api/preview', 'token', new AbortController().signal, async () => {
      throw new TypeError('network failed');
    }),
  );
});
