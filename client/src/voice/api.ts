import { z } from 'zod';
import { apiBaseUrl, request } from 'librechat-data-provider';
import type { Admission, JoinGrant, SessionPorts } from './session';
import type { VoiceContext } from './binding';

const id = z.string().uuid();
const admission = z
  .object({
    contract_version: z.literal('1'),
    voice_session_id: id,
    request_id: id,
    state: z.enum(['prepared', 'closed']),
    expires_at: z.string().datetime({ offset: true }),
    expired: z.boolean(),
    media_ready: z.literal(false),
    join_allowed: z.literal(false),
    context_ref: id,
    cleanup_state: z.enum(['pending', 'confirmed']).optional(),
  })
  .strict();
const join = z
  .object({
    contract_version: z.literal('1'),
    voice_session_id: id,
    context_ref: id,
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
  .strict();

/** Same-origin native auth transport. Never exposes or asks the browser for a service key. */
export function createVoiceApi(timeoutMs: number): Pick<SessionPorts, 'create' | 'join' | 'close'> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
    throw new Error('VOICE_HTTP_TIMEOUT_INVALID');
  const base = `${apiBaseUrl()}/api/auth/leaf/voice/admission`;
  return {
    async create(
      context: VoiceContext,
      signal: AbortSignal,
      requestId: string,
    ): Promise<Admission> {
      if (!/^[1-9]\d*$/.test(context.groupId) || !id.safeParse(context.conversationId).success)
        throw new Error('VOICE_ADMISSION_REQUEST_INVALID');
      if (!id.safeParse(requestId).success) throw new Error('VOICE_ADMISSION_REQUEST_INVALID');
      const raw = await request.post(
        base,
        { groupId: context.groupId, conversationId: context.conversationId, request_id: requestId },
        { signal, timeout: timeoutMs },
      );
      const parsed = admission.safeParse(raw);
      if (!parsed.success) throw new Error('VOICE_ADMISSION_RESPONSE_INVALID');
      const value = parsed.data;
      if (
        value.state !== 'prepared' ||
        value.expired ||
        value.request_id !== requestId ||
        value.context_ref !== context.conversationId
      )
        throw new Error('VOICE_ADMISSION_RESPONSE_INVALID');
      return {
        sessionId: value.voice_session_id,
        requestId: value.request_id,
        contextRef: value.context_ref,
        expiresAt: Date.parse(value.expires_at),
      };
    },
    async join(sessionId: string, signal: AbortSignal): Promise<JoinGrant> {
      if (!id.safeParse(sessionId).success) throw new Error('VOICE_SESSION_ID_INVALID');
      const raw = await request.post(
        `${base}/${sessionId}/join`,
        {},
        { signal, timeout: timeoutMs },
      );
      const parsed = join.safeParse(raw);
      if (!parsed.success) throw new Error('VOICE_JOIN_RESPONSE_INVALID');
      const value = parsed.data;
      if (
        value.voice_session_id !== sessionId ||
        value.participant_identity !== `voice-user-${sessionId}` ||
        value.room_name !== `ve-${sessionId}`
      )
        throw new Error('VOICE_JOIN_RESPONSE_INVALID');
      return {
        sessionId,
        contextRef: value.context_ref,
        serverUrl: value.server_url,
        token: value.participant_token,
      };
    },
    async close(sessionId: string) {
      if (!id.safeParse(sessionId).success) throw new Error('VOICE_SESSION_ID_INVALID');
      const raw = await request.post(`${base}/${sessionId}/close`, {}, { timeout: timeoutMs });
      const parsed = admission.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.voice_session_id !== sessionId ||
        parsed.data.state !== 'closed'
      )
        throw new Error('VOICE_CLOSE_RESPONSE_INVALID');
    },
  };
}
