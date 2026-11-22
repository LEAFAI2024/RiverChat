import { z } from 'zod';

export const sessionIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

const unavailable = z.enum([
  'EXTERNAL_VOICE_RUNTIME_NOT_CONFIGURED',
  'INVALID_EXTERNAL_VOICE_RUNTIME_CONFIG',
  'EXTERNAL_VOICE_WORKER_UNAVAILABLE',
  'WRONG_EXTERNAL_VOICE_WORKER',
  'EXTERNAL_WORKER_VERSION_MISMATCH',
]);

const errorsByStatus: Record<number, readonly string[]> = {
  400: [
    'INVALID_ADMISSION_FIELDS',
    'UNSUPPORTED_CONTRACT_VERSION',
    'UNSUPPORTED_LANGUAGE',
    'INVALID_JSON',
    'INVALID_OWNER_FIELDS',
  ],
  401: ['INVALID_SERVICE_CREDENTIAL'],
  403: ['ORIGIN_NOT_ALLOWED', 'ADMISSION_NO_LONGER_VALID', 'TENANT_MISMATCH'],
  404: ['SESSION_NOT_FOUND'],
  405: ['METHOD_NOT_ALLOWED'],
  409: [
    'ADMISSION_REQUEST_ALREADY_EXISTS',
    'OWNER_CLAIM_ID_REUSED',
    'OWNER_CLAIM_SUPERSEDED',
    'OWNER_EPOCH_MISMATCH',
    'OWNER_FENCING_REQUIRED',
    'CLOSE_OWNER_REQUIRED',
    'SESSION_OWNER_UNAVAILABLE',
    'VOICE_MEDIA_ALREADY_CLOSED',
  ],
  413: ['PAYLOAD_TOO_LARGE'],
  415: ['JSON_REQUIRED'],
  503: [
    'INVALID_SESSION_POLICY',
    'ADMISSION_STORAGE_UNAVAILABLE',
    'VOICE_ROOM_CLOSE_FAILED',
    ...unavailable.options,
  ],
};

export async function readEngineError(response: Response): Promise<Error> {
  const status = response.status;
  const schema = z
    .object({ error: z.string().refine((code) => errorsByStatus[status]?.includes(code) === true) })
    .strict();
  try {
    const body = await parseEngineResponse(response, schema, status);
    return new Error(`VOICE_ENGINE_HTTP_${status}:${body.error}`);
  } catch {
    return new Error(`VOICE_ENGINE_HTTP_${status}:UNEXPECTED_RESPONSE`);
  }
}

export const capabilitiesSchema = z
  .object({
    contract_version: z.literal('1'),
    admission_available: z.literal(true),
    external_answer_supported: z.literal(true),
    media_ready: z.literal(false),
    supported_languages: z.tuple([z.literal('en')]),
    session_ttl_seconds: z.number().int().min(60).max(1800),
    media_join_available: z.boolean(),
    status: z.union([z.literal('WORKER_HEALTHY_NOT_CALL_READY'), unavailable]),
  })
  .strict()
  .refine(
    (value) => value.media_join_available === (value.status === 'WORKER_HEALTHY_NOT_CALL_READY'),
  );

export const admissionSchema = z
  .object({
    contract_version: z.literal('1'),
    voice_session_id: sessionIdSchema,
    request_id: sessionIdSchema,
    state: z.enum(['prepared', 'closed']),
    expires_at: z.string().datetime({ offset: true }),
    expired: z.boolean(),
    media_ready: z.literal(false),
    join_allowed: z.literal(false),
  })
  .strict();

export const createSchema = admissionSchema
  .extend({ admission_ticket: z.string().min(1) })
  .refine((value) => value.state === 'prepared');

export const requestSchema = z
  .object({
    contract_version: z.literal('1'),
    request_id: sessionIdSchema,
    principal_ref: z.string().min(1).max(128),
    tenant_ref: z.string().min(1).max(128),
    context_ref: z.string().min(1).max(256),
    browser_origin: z
      .string()
      .url()
      .max(256)
      .refine((value) => {
        const url = new URL(value);
        return (
          !value.includes('*') && ['http:', 'https:'].includes(url.protocol) && url.origin === value
        );
      }),
    language: z.literal('en'),
  })
  .strict()
  .refine((value) =>
    [value.principal_ref, value.tenant_ref, value.context_ref, value.browser_origin].every(
      (field) =>
        field === field.trim() &&
        Array.from(field).every(
          (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
        ),
    ),
  );

export const joinSchema = z
  .object({
    contract_version: z.literal('1'),
    voice_session_id: sessionIdSchema,
    server_url: z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return (
          url.protocol === 'wss:' ||
          (url.protocol === 'ws:' && ['127.0.0.1', '[::1]'].includes(url.hostname))
        );
      }),
    participant_token: z.string().min(1),
    participant_identity: z.string().min(1),
    room_name: z.string().min(1),
    agent_name: z.literal('leaf-external-voice'),
    token_ttl_seconds: z.number().int().min(1).max(60),
    topic: z.literal('leaf.voice.v1'),
    media_ready: z.literal(false),
    join_allowed: z.literal(true),
    state: z.literal('connecting'),
  })
  .strict()
  .refine(
    (value) =>
      value.participant_identity === `voice-user-${value.voice_session_id}` &&
      value.room_name === `ve-${value.voice_session_id}`,
  );

export async function parseEngineResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
  status: number,
): Promise<T> {
  if (
    response.status !== status ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  ) {
    await response.body?.cancel();
    throw new Error('VOICE_ENGINE_RESPONSE_INVALID');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('VOICE_ENGINE_RESPONSE_INVALID');
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let text = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 65536) {
        await reader.cancel();
        throw new Error('VOICE_ENGINE_RESPONSE_INVALID');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return schema.parse(JSON.parse(text));
  } catch {
    try {
      await reader.cancel();
    } catch {
      throw new Error('VOICE_ENGINE_RESPONSE_AND_CLEANUP_FAILED');
    }
    // Upstream bodies may contain credentials; never include validation input in errors.
    throw new Error('VOICE_ENGINE_RESPONSE_INVALID');
  } finally {
    reader.releaseLock();
  }
}
