import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createExecutionService } from '../execution.mjs';
import { createCodexMcpHttpServer } from '../server.mjs';

test('registers optional Codex tools through MCP and binds task ownership to the request identity', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'riverchat-codex-mcp-http-'));
  const execution = createExecutionService({
    dataDirectory: path.join(root, 'data'),
    apiKey: 'synthetic-test-key',
    artifactBaseUrl: 'http://127.0.0.1',
    artifactSigningKey: 'x'.repeat(48),
    codexFactory: () => ({
      startThread: () => ({
        run: async () => ({
          finalResponse: 'Synthetic report analysis completed.',
          usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 3 },
        }),
      }),
    }),
  });
  const server = createCodexMcpHttpServer({
    execution,
    bearerToken: 'y'.repeat(48),
    artifactBaseUrl: 'http://127.0.0.1',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const client = new Client({ name: 'riverchat-codex-test', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${address.port}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${'y'.repeat(48)}`,
          'X-LibreChat-User-ID': 'riverchat-admin-1',
        },
      },
    },
  );

  try {
    await client.connect(transport);
    const catalog = await client.listTools();
    assert.deepEqual(catalog.tools.map((tool) => tool.name).sort(), [
      'codex_cancel',
      'codex_execute',
      'codex_status',
    ]);
    assert.match(
      catalog.tools.find((tool) => tool.name === 'codex_execute').description,
      /optional/i,
    );

    const result = await client.callTool({
      name: 'codex_execute',
      arguments: { task: 'Analyze one synthetic report.', files: [], wait: true },
    });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /Synthetic report analysis completed/);

    const otherUserTransport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${address.port}/mcp`),
      {
        requestInit: {
          headers: {
            Authorization: `Bearer ${'y'.repeat(48)}`,
            'X-LibreChat-User-ID': 'riverchat-maintenance-2',
          },
        },
      },
    );
    const otherClient = new Client({ name: 'riverchat-other-user', version: '0.1.0' });
    await otherClient.connect(otherUserTransport);
    const taskId = JSON.parse(result.content[0].text).task_id;
    const denied = await otherClient.callTool({
      name: 'codex_status',
      arguments: { task_id: taskId },
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /TASK_NOT_FOUND/);
    await otherClient.close();
  } finally {
    await client.close().catch(() => undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects unauthenticated MCP requests before initializing a protocol session', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'riverchat-codex-mcp-auth-'));
  const execution = createExecutionService({
    dataDirectory: path.join(root, 'data'),
    artifactBaseUrl: 'http://127.0.0.1',
    artifactSigningKey: 'x'.repeat(48),
  });
  const server = createCodexMcpHttpServer({
    execution,
    bearerToken: 'y'.repeat(48),
    artifactBaseUrl: 'http://127.0.0.1',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'UNAUTHORIZED' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('allows authenticated tool discovery without identity but denies execution without backend identity', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'riverchat-codex-mcp-discovery-'));
  const execution = createExecutionService({
    dataDirectory: path.join(root, 'data'),
    apiKey: 'synthetic-test-key',
    artifactBaseUrl: 'http://127.0.0.1',
    artifactSigningKey: 'x'.repeat(48),
  });
  const token = 'y'.repeat(48);
  const server = createCodexMcpHttpServer({
    execution,
    bearerToken: token,
    artifactBaseUrl: 'http://127.0.0.1',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const client = new Client({ name: 'riverchat-codex-discovery-test', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${address.port}/mcp`),
    { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
  );

  try {
    await client.connect(transport);
    const catalog = await client.listTools();
    assert.equal(
      catalog.tools.some((tool) => tool.name === 'codex_execute'),
      true,
    );
    const result = await client.callTool({
      name: 'codex_execute',
      arguments: { task: 'No identity' },
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /CALLER_IDENTITY_REQUIRED/);
  } finally {
    await client.close().catch(() => undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
