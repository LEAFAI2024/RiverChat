import { createServer as createHttpServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import {
  CodexMcpError,
  createArtifactStream,
  createExecutionService,
  formatTaskResult,
} from './execution.mjs';

const VERSION = '0.1.0';
const DATA_DIRECTORY = process.env.CODEX_MCP_DATA_DIR ?? '/var/lib/codex-mcp';
const CODEX_MODEL = process.env.CODEX_MCP_MODEL ?? 'gpt-6-luna';
const PORT = Number(process.env.CODEX_MCP_PORT ?? 3210);
const ARTIFACT_BASE_URL = process.env.CODEX_MCP_PUBLIC_BASE_URL;
const BEARER_TOKEN = process.env.CODEX_MCP_BEARER_TOKEN;
const ARTIFACT_SIGNING_KEY = process.env.CODEX_MCP_ARTIFACT_SIGNING_KEY;

function secureEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const first = Buffer.from(left);
  const second = Buffer.from(right);
  return (
    first.byteLength === second.byteLength &&
    first.byteLength > 0 &&
    requireTimingSafeEqual(first, second)
  );
}

function requireTimingSafeEqual(left, right) {
  return timingSafeEqual(left, right);
}

function authorize(request, bearerToken) {
  const expected = `Bearer ${bearerToken}`;
  const userId = request.headers['x-librechat-user-id'];
  if (!secureEqual(request.headers.authorization, expected)) return { authorized: false };
  if (userId === undefined) return { authorized: true, userId: undefined };
  if (typeof userId !== 'string' || !userId.trim() || userId.length > 256) {
    return { authorized: false };
  }
  return { authorized: true, userId };
}

function requireCaller(userId) {
  if (!userId) throw new CodexMcpError('CALLER_IDENTITY_REQUIRED');
}

function getArtifactMimeType(name) {
  const extension = name.split('.').at(-1)?.toLowerCase();
  return (
    {
      csv: 'text/csv; charset=utf-8',
      json: 'application/json',
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      txt: 'text/plain; charset=utf-8',
      zip: 'application/zip',
    }[extension] ?? 'application/octet-stream'
  );
}

function toolError(error) {
  const code = error instanceof CodexMcpError ? error.code : 'CODEX_EXECUTION_FAILED';
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error_code: code }) }] };
}

function createCodexServer(execution, userId) {
  const server = new McpServer({ name: 'riverchat-codex', version: VERSION });
  server.registerTool(
    'codex_execute',
    {
      title: 'Run an isolated Codex analysis task',
      description:
        'Optional coding and analysis tool for Python calculations, comparing supplied reports, reconciliations, maintenance-cost analysis, attendance statistics, and generating Excel/PDF/PowerPoint outputs. Use it only when local code or multi-step data processing materially helps; ordinary answers and simple calculations should stay with the normal model or existing tools. It receives only the files explicitly supplied to this call, runs in a per-user disposable workspace with network-disabled Codex command sandboxing, and cannot connect to RiverChat or LEAF databases. Set wait=false for an asynchronous task; use codex_status or codex_cancel with the returned task_id.',
      inputSchema: {
        task: z.string().trim().min(1).max(20_000),
        files: z
          .array(
            z.object({ name: z.string().min(1).max(128), content_base64: z.string() }).strict(),
          )
          .max(20)
          .optional(),
        timeout_ms: z.number().int().min(1_000).max(900_000).optional(),
        wait: z.boolean().default(true),
      },
    },
    async ({ task, files, timeout_ms: timeoutMs, wait }, extra) => {
      try {
        requireCaller(userId);
        const result = await execution.execute({
          userId,
          task,
          files,
          timeoutMs,
          wait,
          signal: extra.signal,
        });
        return { content: [{ type: 'text', text: formatTaskResult(result) }] };
      } catch (error) {
        return toolError(error);
      }
    },
  );
  server.registerTool(
    'codex_status',
    {
      title: 'Check Codex task status',
      description:
        'Return the status and result of a Codex task started by this same RiverChat user.',
      inputSchema: { task_id: z.string().uuid() },
    },
    async ({ task_id: taskId }) => {
      try {
        requireCaller(userId);
        return {
          content: [{ type: 'text', text: formatTaskResult(execution.status({ userId, taskId })) }],
        };
      } catch (error) {
        return toolError(error);
      }
    },
  );
  server.registerTool(
    'codex_cancel',
    {
      title: 'Cancel a Codex task',
      description: 'Cancel a running Codex task owned by this same RiverChat user.',
      inputSchema: { task_id: z.string().uuid() },
    },
    async ({ task_id: taskId }) => {
      try {
        requireCaller(userId);
        return {
          content: [{ type: 'text', text: JSON.stringify(execution.cancel({ userId, taskId })) }],
        };
      } catch (error) {
        return toolError(error);
      }
    },
  );
  return server;
}

function writeJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

export function createCodexMcpHttpServer({
  execution,
  bearerToken = BEARER_TOKEN,
  artifactBaseUrl = ARTIFACT_BASE_URL,
}) {
  if (!bearerToken || bearerToken.length < 32) {
    throw new Error('CODEX_MCP_BEARER_TOKEN must contain at least 32 characters');
  }
  if (!artifactBaseUrl) throw new Error('Artifact base URL is required');

  return createHttpServer(async (request, response) => {
    const url = new URL(request.url ?? '/', artifactBaseUrl);
    if (request.method === 'GET' && url.pathname === '/healthz') {
      return writeJson(response, 200, { status: 'ok', service: 'riverchat-codex-mcp' });
    }
    if (request.method === 'GET' && url.pathname.startsWith('/artifacts/')) {
      const userHash = url.searchParams.get('u');
      const expires = url.searchParams.get('e');
      const signature = url.searchParams.get('s');
      const [, , taskId, ...nameParts] = url.pathname.split('/');
      const file = await execution.readArtifact({
        taskId,
        relativeName: nameParts.join('/'),
        userHash,
        expires,
        signature,
      });
      if (!file) return writeJson(response, 404, { error: 'ARTIFACT_NOT_FOUND' });
      response.writeHead(200, {
        'content-type': getArtifactMimeType(file.name),
        'content-length': String(file.bytes),
        'content-disposition': `attachment; filename="${encodeURIComponent(file.name)}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=60',
      });
      return pipeline(createArtifactStream(file.path), response);
    }
    if (request.method !== 'POST' || url.pathname !== '/mcp') {
      return writeJson(response, 404, { error: 'NOT_FOUND' });
    }
    const caller = authorize(request, bearerToken);
    if (!caller.authorized) {
      return writeJson(response, 401, { error: 'UNAUTHORIZED' });
    }

    const mcp = createCodexServer(execution, caller.userId);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) writeJson(response, 500, { error: 'MCP_REQUEST_FAILED' });
      else response.end();
    } finally {
      await transport.close().catch(() => undefined);
      await mcp.close().catch(() => undefined);
    }
  });
}

function validateStartupConfig() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
    throw new Error('CODEX_MCP_PORT must be a valid TCP port');
  }
  if (!BEARER_TOKEN || BEARER_TOKEN.length < 32) {
    throw new Error('CODEX_MCP_BEARER_TOKEN must contain at least 32 characters');
  }
  if (!ARTIFACT_BASE_URL || !ARTIFACT_SIGNING_KEY || ARTIFACT_SIGNING_KEY.length < 32) {
    throw new Error('Artifact base URL and signing key must be configured');
  }
  new URL(ARTIFACT_BASE_URL);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  validateStartupConfig();
  const execution = createExecutionService({
    dataDirectory: DATA_DIRECTORY,
    apiKey: process.env.CODEX_API_KEY,
    model: CODEX_MODEL,
    artifactBaseUrl: ARTIFACT_BASE_URL,
    artifactSigningKey: ARTIFACT_SIGNING_KEY,
    maxTimeoutMs: Number(process.env.CODEX_MCP_MAX_TIMEOUT_MS ?? 900_000),
  });
  const server = createCodexMcpHttpServer({ execution });
  server.listen(PORT, '0.0.0.0');
  const shutdown = () => server.close(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
