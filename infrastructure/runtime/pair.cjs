const { createHash } = require('node:crypto');

const MAX_PAGE_BYTES = 1024 * 1024;

async function digestBoundedBody(response) {
  if (!response.body || typeof response.body.getReader !== 'function')
    return { error: 'RUNTIME_PAGE_BODY_UNAVAILABLE' };
  const declaredLength = response.headers?.get('content-length');
  if (/^\d+$/.test(declaredLength ?? '') && Number(declaredLength) > MAX_PAGE_BYTES) {
    await response.body.cancel();
    return { error: 'RUNTIME_PAGE_TOO_LARGE' };
  }

  const reader = response.body.getReader();
  const digest = createHash('sha256');
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PAGE_BYTES) {
        await reader.cancel();
        return { error: 'RUNTIME_PAGE_TOO_LARGE' };
      }
      digest.update(value);
    }
    return { sha256: digest.digest('hex') };
  } finally {
    reader.releaseLock();
  }
}

async function inspectPair(fetchPage) {
  const results = [];
  for (const [name, url] of [
    ['api', 'http://127.0.0.1:33080/'],
    ['browser', 'http://127.0.0.1:33090/'],
  ]) {
    const response = await fetchPage(url);
    if (
      response.redirected !== false ||
      response.url !== url ||
      (response.status >= 300 && response.status < 400)
    ) {
      return { paired: false, error_code: 'RUNTIME_PAGE_REDIRECTED', service: name };
    }
    if (!response.ok || response.status !== 200) {
      return { paired: false, error_code: 'RUNTIME_PAGE_UNAVAILABLE', service: name };
    }
    const body = await digestBoundedBody(response);
    if (body.error) return { paired: false, error_code: body.error, service: name };
    results.push({
      service: name,
      status: response.status,
      html_sha256: body.sha256,
    });
  }
  return {
    paired: results[0].html_sha256 === results[1].html_sha256,
    error_code:
      results[0].html_sha256 === results[1].html_sha256 ? null : 'FRONTEND_BACKEND_BUILD_MISMATCH',
    results,
  };
}

module.exports = { inspectPair };

if (require.main === module) {
  inspectPair((url) =>
    fetch(url, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
      redirect: 'manual',
      headers: { 'Accept-Language': 'en-US' },
    }),
  )
    .then((result) => {
      console.log(JSON.stringify(result));
      process.exitCode = result.paired ? 0 : 1;
    })
    .catch(() => {
      console.log(JSON.stringify({ paired: false, error_code: 'RUNTIME_PAIR_CHECK_UNAVAILABLE' }));
      process.exitCode = 1;
    });
}
