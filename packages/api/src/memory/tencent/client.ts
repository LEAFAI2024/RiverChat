import { z } from 'zod';
import { tencentMemorySchema } from 'librechat-data-provider';
import type { TencentMemoryConfig } from 'librechat-data-provider';
import type { MemoryNamespace } from './scope';
import { createMemorySession, TencentMemoryError } from './scope';

const envelopeSchema = z.object({ code: z.number(), data: z.unknown().optional() });
const readinessSchema = z.object({
  status: z.literal('ok'),
  stores: z.object({ vectorStore: z.literal(true) }),
  riverchat: z.object({
    captureContract: z.literal('riverchat-v1'),
    backend: z.literal('sqlite'),
    conversationMirror: z.literal(false),
  }),
});
export interface AtomicMemory {
  id: string;
  content: string;
  version: number;
  team_id: string;
  agent_id: string;
  user_id: string;
  score?: number;
}
export interface ProfileMemory {
  content: string;
  version?: number;
  updated_at: string;
  team_id: string;
  agent_id: string;
}
const atomicSchema: z.ZodType<AtomicMemory> = z.object({
  id: z.string().min(1),
  content: z.string(),
  version: z.number().int().nonnegative(),
  team_id: z.string().min(1),
  agent_id: z.string().min(1),
  user_id: z.string().min(1),
  score: z.number().optional(),
});
const atomicSearchSchema = z.object({ items: z.array(atomicSchema) });
const conversationSchema = z.object({
  accepted_ids: z.array(z.string().min(1)),
  total_count: z.number().int().nonnegative(),
});
const profileSchema: z.ZodType<ProfileMemory> = z.object({
  content: z.string(),
  version: z.number().int().nonnegative().optional(),
  updated_at: z.string().datetime(),
  team_id: z.string().min(1),
  agent_id: z.string().min(1),
});
const coreSchema = z.union([z.object({ content: z.null() }), profileSchema]);
const scenarioSchema = z.object({
  entries: z.array(z.object({ path: z.string().min(1), summary: z.string().optional() })),
});

export interface CapturedMemoryMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface MemoryCoreClient {
  ready: () => Promise<void>;
  capture: (input: {
    conversationId: string;
    idempotencyKey: string;
    messages: CapturedMemoryMessage[];
    signal?: AbortSignal;
  }) => Promise<{ acceptedIds: string[] }>;
  search: (query: string) => Promise<AtomicMemory[]>;
  readCore: () => Promise<ProfileMemory | null>;
  listScenarios: () => Promise<Array<{ path: string; summary?: string }>>;
  readScenario: (path: string) => Promise<ProfileMemory | null>;
}

type ResolvedConnection = TencentMemoryConfig & {
  endpoint: string;
  apiKey: string;
  serviceId: string;
};

/** Uses the existing v3 API. Credentials and addressing never come from model arguments. */
export function createTencentMemoryClient({
  config,
  namespace,
  fetch: request,
}: {
  config: ResolvedConnection;
  namespace: MemoryNamespace;
  fetch: typeof fetch;
}): MemoryCoreClient {
  const validated = tencentMemorySchema.safeParse(config);
  if (!validated.success || !validated.data.enabled || /\$\{/.test(config.apiKey)) {
    throw new TencentMemoryError('MEMORY_CONFIG_INVALID');
  }
  const identity = {
    team_id: namespace.teamId,
    agent_id: namespace.agentId,
    user_id: namespace.memoryUserId,
  };

  async function requestJson(
    path: string,
    body?: object,
    externalSignal?: AbortSignal,
  ): Promise<unknown> {
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted) abortFromCaller();
    else externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await request(new URL(config.endpoint.replace(/\/+$/, '') + path), {
        method: body == null ? 'GET' : 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
          'x-tdai-service-id': config.serviceId,
        },
        ...(body == null ? {} : { body: JSON.stringify({ ...body, ...identity }) }),
      });
      if (!response.ok || !response.body) {
        controller.abort();
        throw new TencentMemoryError('MEMORY_SERVICE_UNAVAILABLE');
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > config.maxResponseBytes) {
            controller.abort();
            throw new TencentMemoryError('MEMORY_RESPONSE_TOO_LARGE');
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
      if (error instanceof TencentMemoryError) throw error;
      throw new TencentMemoryError(
        controller.signal.aborted ? 'MEMORY_TIMEOUT' : 'MEMORY_SERVICE_UNAVAILABLE',
      );
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', abortFromCaller);
    }
  }

  let readiness: Promise<void> | undefined;
  function ready(): Promise<void> {
    readiness ??= requestJson('/health')
      .then((health) => {
        if (!readinessSchema.safeParse(health).success) {
          throw new TencentMemoryError('MEMORY_SERVICE_NOT_READY');
        }
      })
      .catch((error) => {
        readiness = undefined;
        throw error;
      });
    return readiness;
  }

  async function post<T>(
    path: string,
    body: object,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    await ready();
    const parsed = envelopeSchema.safeParse(await requestJson(path, body, signal));
    if (!parsed.success || parsed.data.code !== 0) {
      throw new TencentMemoryError('MEMORY_SERVICE_REJECTED');
    }
    const data = schema.safeParse(parsed.data.data);
    if (!data.success) throw new TencentMemoryError('MEMORY_RESPONSE_INVALID');
    return data.data;
  }

  return {
    ready,
    async capture({ conversationId, idempotencyKey, messages, signal }) {
      if (!idempotencyKey.trim() || messages.length < 1 || messages.length > 100) {
        throw new TencentMemoryError('MEMORY_CAPTURE_INVALID');
      }
      for (const message of messages) {
        if (
          !message.content.trim() ||
          message.content.length > config.maxCaptureChars ||
          !Number.isFinite(Date.parse(message.timestamp))
        ) {
          throw new TencentMemoryError('MEMORY_CAPTURE_INVALID');
        }
      }
      const data = await post(
        '/v3/conversation/add',
        {
          session_id: createMemorySession(namespace, conversationId),
          idempotency_key: idempotencyKey,
          messages,
        },
        conversationSchema,
        signal,
      );
      if (
        data.total_count !== messages.length ||
        data.accepted_ids.length !== messages.length ||
        new Set(data.accepted_ids).size !== messages.length
      ) {
        throw new TencentMemoryError('MEMORY_CAPTURE_INCOMPLETE');
      }
      return { acceptedIds: data.accepted_ids };
    },
    async search(query) {
      if (!query.trim()) return [];
      if (query.length > 2048) throw new TencentMemoryError('MEMORY_QUERY_TOO_LONG');
      const data = await post(
        '/v3/atomic/search',
        { query, limit: config.maxResults },
        atomicSearchSchema,
      );
      for (const item of data.items) {
        if (
          item.team_id !== identity.team_id ||
          item.agent_id !== identity.agent_id ||
          item.user_id !== identity.user_id
        ) {
          throw new TencentMemoryError('MEMORY_SCOPE_MISMATCH');
        }
      }
      return data.items.slice(0, config.maxResults);
    },
    async readCore() {
      const profile = await post('/v3/core/read', {}, coreSchema);
      if (profile.content === null) return null;
      if (profile.team_id !== identity.team_id || profile.agent_id !== identity.agent_id) {
        throw new TencentMemoryError('MEMORY_SCOPE_MISMATCH');
      }
      return profile;
    },
    async listScenarios() {
      return (await post('/v3/scenario/ls', {}, scenarioSchema)).entries.slice(
        0,
        config.maxResults,
      );
    },
    async readScenario(path) {
      if (
        !path.trim() ||
        path.startsWith('/') ||
        path.includes('\\') ||
        path.split('/').includes('..')
      ) {
        throw new TencentMemoryError('MEMORY_SCENARIO_INVALID');
      }
      const profile = await post('/v3/scenario/read', { path }, coreSchema);
      if (profile.content === null) return null;
      if (profile.team_id !== identity.team_id || profile.agent_id !== identity.agent_id) {
        throw new TencentMemoryError('MEMORY_SCOPE_MISMATCH');
      }
      return profile;
    },
  };
}
