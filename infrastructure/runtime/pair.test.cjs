const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ReadableStream } = require('node:stream/web');
const { inspectPair } = require('./pair.cjs');

function page(text, status = 200, url = 'http://127.0.0.1:33080/') {
  const bytes = Buffer.from(text);
  return {
    ok: status === 200,
    status,
    redirected: false,
    url,
    headers: { get: (name) => (name === 'content-length' ? String(bytes.length) : null) },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

test('identical API and browser entry artifacts pass', async () => {
  const result = await inspectPair(async (url) => page('<html>same build</html>', 200, url));
  assert.equal(result.paired, true);
  assert.equal(result.error_code, null);
});

test('two healthy but different frontend builds fail', async () => {
  const result = await inspectPair(async (url) =>
    page(
      url.includes(':33080') ? '<html>WhatsApp build</html>' : '<html>Work Order build</html>',
      200,
      url,
    ),
  );
  assert.equal(result.paired, false);
  assert.equal(result.error_code, 'FRONTEND_BACKEND_BUILD_MISMATCH');
  assert.notEqual(result.results[0].html_sha256, result.results[1].html_sha256);
});

test('an unavailable page cannot be reported as paired', async () => {
  const result = await inspectPair(async (url) =>
    page('', url.includes(':33080') ? 200 : 503, url),
  );
  assert.deepEqual(result, {
    paired: false,
    error_code: 'RUNTIME_PAGE_UNAVAILABLE',
    service: 'browser',
  });
});

test('redirected API or browser pages cannot be reported as paired', async () => {
  const result = await inspectPair(async (url) => ({
    ...page('<html>login page</html>', 302, url),
  }));
  assert.deepEqual(result, {
    paired: false,
    error_code: 'RUNTIME_PAGE_REDIRECTED',
    service: 'api',
  });
});

test('automatically followed redirects are refused even when the destination is healthy', async () => {
  const result = await inspectPair(async (url) => ({
    ...page('<html>same build</html>'),
    redirected: true,
    url: url.replace('33080', '33090'),
  }));
  assert.deepEqual(result, {
    paired: false,
    error_code: 'RUNTIME_PAGE_REDIRECTED',
    service: 'api',
  });
});

test('an oversized streamed page is cancelled and cannot exhaust startup memory', async () => {
  let cancelled = false;
  const response = {
    ok: true,
    status: 200,
    redirected: false,
    url: 'http://127.0.0.1:33080/',
    headers: { get: () => null },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel() {
        cancelled = true;
      },
    }),
  };
  assert.deepEqual(await inspectPair(async () => response), {
    paired: false,
    error_code: 'RUNTIME_PAGE_TOO_LARGE',
    service: 'api',
  });
  assert.equal(cancelled, true);
});

test('a declared oversized page is cancelled before reading its body', async () => {
  let cancelled = false;
  const response = {
    ok: true,
    status: 200,
    redirected: false,
    url: 'http://127.0.0.1:33080/',
    headers: { get: () => String(1024 * 1024 + 1) },
    body: new ReadableStream({
      start() {},
      cancel() {
        cancelled = true;
      },
    }),
  };
  assert.deepEqual(await inspectPair(async () => response), {
    paired: false,
    error_code: 'RUNTIME_PAGE_TOO_LARGE',
    service: 'api',
  });
  assert.equal(cancelled, true);
});
