const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const RESERVED_E2E_PORTS = new Set(['80', '443', '3050', '3080', '3090', '3210', '33080', '33090']);

function finalizeLighthouseRun(status, root, invocationId) {
  if (status !== 0) return;
  const { finalizeCompletedReports } = require('../lighthouse/temp.ts');
  finalizeCompletedReports(path.resolve(root), invocationId);
}

function parseIsolatedEndpoint(rawURL) {
  let url;
  try {
    url = new URL(rawURL);
  } catch {
    throw new Error('E2E_BASE_URL_INVALID');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('E2E_HTTP_PROTOCOL_REQUIRED');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!['localhost', '127.0.0.1', '::1'].includes(hostname)) {
    throw new Error('E2E_ISOLATED_HOST_REQUIRED');
  }
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (RESERVED_E2E_PORTS.has(port)) {
    throw new Error('E2E_ISOLATED_PORT_REQUIRED');
  }
  return url;
}

function validatePlaywrightArgs(args, rawBaseURL) {
  const baseURL = parseIsolatedEndpoint(rawBaseURL);
  if (args[0] !== 'codegen' || args.includes('--help') || args.includes('-h')) {
    return;
  }

  const targets = [];
  for (let index = 1; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--proxy-server') {
      index++;
      continue;
    }
    if (arg.startsWith('--proxy-server=')) {
      continue;
    }
    if (/^https?:\/\//i.test(arg)) {
      targets.push(arg);
    }
  }
  if (targets.length === 0) {
    throw new Error('E2E_CODEGEN_TARGET_REQUIRED');
  }
  if (targets.length > 1) {
    throw new Error('E2E_CODEGEN_TARGET_AMBIGUOUS');
  }
  for (const target of targets) {
    if (parseIsolatedEndpoint(target).origin !== baseURL.origin) {
      throw new Error('E2E_TARGET_ORIGIN_MISMATCH');
    }
  }
}

function main() {
  require('dotenv').config();

  if (!Object.hasOwn(process.env, 'E2E_BASE_URL')) {
    process.env.E2E_BASE_URL = 'http://127.0.0.1:3333';
    console.info(`[e2e] E2E_BASE_URL is unset; using ${process.env.E2E_BASE_URL}`);
  }

  const args = process.argv.slice(2);
  try {
    validatePlaywrightArgs(args, process.env.E2E_BASE_URL);
  } catch (error) {
    console.error(`[e2e] ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const lighthouse =
    args[0] === 'test' &&
    !args.includes('--help') &&
    !args.includes('-h') &&
    !args.includes('--list') &&
    args.some((arg, index) => {
      let config = '';
      if (arg.startsWith('--config=')) config = arg.slice('--config='.length);
      else if (args[index - 1] === '--config') config = arg;
      return config.replaceAll('\\', '/').endsWith('e2e/playwright.config.lighthouse.ts');
    });
  const invocationId = lighthouse ? randomUUID() : undefined;
  if (invocationId) process.env.LIGHTHOUSE_INVOCATION_ID = invocationId;

  const result = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), ...args], {
    env: process.env,
    stdio: 'inherit',
  });

  if (result.error) {
    console.error('[e2e] Could not start Playwright:', result.error);
    process.exitCode = 1;
  } else if (result.status === null) {
    console.error(
      `[e2e] Playwright exited without a status (${result.signal ?? 'unknown signal'}).`,
    );
    process.exitCode = 1;
  } else {
    process.exitCode = result.status;
    if (result.status === 0 && invocationId) {
      try {
        finalizeLighthouseRun(
          result.status,
          process.env.LIGHTHOUSE_REPORTS_DIRECTORY ?? '.lighthouse',
          invocationId,
        );
      } catch {
        console.error('[e2e] Could not verify completed Lighthouse reports.');
        process.exitCode = 1;
      }
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseIsolatedEndpoint, validatePlaywrightArgs, finalizeLighthouseRun };
