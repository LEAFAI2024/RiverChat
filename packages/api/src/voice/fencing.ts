import { z } from 'zod';
import type { EngineConfiguration, EngineJoin } from './client';
import { joinSchema, parseEngineResponse, sessionIdSchema } from './schema';
import { createEngineTransport } from './client';

const tenantSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value === value.trim() &&
      Array.from(value).every(
        (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
      ),
  );
const epochSchema = z.number().int().nonnegative().safe();
const capabilitiesV2Schema = z
  .object({
    contract_version: z.literal('2'),
    admission_available: z.literal(true),
    owner_epoch_supported: z.literal(true),
    media_close_confirmation_supported: z.literal(true),
    session_create_contract_version: z.literal('1'),
    session_ttl_seconds: z.number().int().min(60).max(1800),
  })
  .strict();
const statusSchema = z
  .object({
    contract_version: z.literal('2'),
    voice_session_id: sessionIdSchema,
    request_id: sessionIdSchema,
    tenant_ref: tenantSchema,
    state: z.enum(['prepared', 'closed']),
    expired: z.boolean(),
    owner_epoch: epochSchema,
    owner_claim_id: sessionIdSchema.nullable(),
    owner_purpose: z.enum(['session', 'close']).nullable(),
    contract_mode: z.enum(['1', '2']),
    media_close_state: z.enum(['not_requested', 'pending', 'confirmed']),
    media_close_confirmed: z.boolean(),
    media_close_confirmed_at: z.string().datetime({ offset: true }).nullable(),
    server_close_accepted: z.boolean().optional(),
    media_room_delete_accepted_at: z.string().datetime({ offset: true }).nullable().optional(),
    media_room_absent_confirmed_at: z.string().datetime({ offset: true }).nullable().optional(),
    worker_close_confirmed_at: z.string().datetime({ offset: true }).nullable().optional(),
    replay_safe_after: z.string().datetime({ offset: true }).optional(),
    expires_at: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((value) => {
    const confirmed = value.media_close_state === 'confirmed';
    return (
      value.media_close_confirmed === confirmed &&
      (value.media_close_confirmed_at !== null) === confirmed &&
      (!confirmed || value.state === 'closed') &&
      (value.server_close_accepted === undefined ||
        (value.server_close_accepted === (value.media_room_delete_accepted_at != null) &&
          (!value.server_close_accepted || value.state === 'closed')))
    );
  });
const joinV2Envelope = z
  .object({
    contract_version: z.literal('2'),
    tenant_ref: tenantSchema,
    owner_epoch: epochSchema,
  })
  .passthrough();

export type FencedEngineStatus = {
  contract_version: '2';
  voice_session_id: string;
  request_id: string;
  tenant_ref: string;
  state: 'prepared' | 'closed';
  expired: boolean;
  owner_epoch: number;
  owner_claim_id: string | null;
  owner_purpose: 'session' | 'close' | null;
  contract_mode: '1' | '2';
  media_close_state: 'not_requested' | 'pending' | 'confirmed';
  media_close_confirmed: boolean;
  media_close_confirmed_at: string | null;
  server_close_accepted?: boolean;
  media_room_delete_accepted_at?: string | null;
  media_room_absent_confirmed_at?: string | null;
  worker_close_confirmed_at?: string | null;
  replay_safe_after?: string;
  expires_at: string;
};
export type FencedEngineCapabilities = {
  contract_version: '2';
  admission_available: true;
  owner_epoch_supported: true;
  media_close_confirmation_supported: true;
  session_create_contract_version: '1';
  session_ttl_seconds: number;
};
export type FencedOwnerClaim = {
  tenantId: string;
  sessionId: string;
  requestId: string;
  claimId: string;
  expectedEpoch: number;
  purpose: 'session' | 'close';
};

/** Opt-in v2 control transport. It does not create or persist owner claims. */
export function createFencedEngineClient(configuration: EngineConfiguration) {
  const request = createEngineTransport(configuration);
  const identity = (tenantId: string, sessionId: string) => {
    if (!tenantSchema.safeParse(tenantId).success || !sessionIdSchema.safeParse(sessionId).success)
      throw new Error('VOICE_FENCING_REQUEST_INVALID');
  };
  const bound = (
    status: FencedEngineStatus,
    tenantId: string,
    sessionId: string,
    requestId: string,
  ) => {
    if (
      status.tenant_ref !== tenantId ||
      status.voice_session_id !== sessionId ||
      status.request_id !== requestId
    )
      throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
    return status;
  };
  return {
    async capabilities(): Promise<FencedEngineCapabilities> {
      const response = await request('/api/v2/capabilities', 'GET');
      return parseEngineResponse(response, capabilitiesV2Schema, 200);
    },
    async status(
      tenantId: string,
      sessionId: string,
      requestId: string,
    ): Promise<FencedEngineStatus> {
      identity(tenantId, sessionId);
      if (!sessionIdSchema.safeParse(requestId).success)
        throw new Error('VOICE_FENCING_REQUEST_INVALID');
      const response = await request(`/api/v2/sessions/${sessionId}`, 'GET');
      return bound(
        await parseEngineResponse(response, statusSchema, 200),
        tenantId,
        sessionId,
        requestId,
      );
    },
    async claim(input: FencedOwnerClaim): Promise<FencedEngineStatus> {
      identity(input.tenantId, input.sessionId);
      if (
        !sessionIdSchema.safeParse(input.claimId).success ||
        !sessionIdSchema.safeParse(input.requestId).success ||
        !epochSchema.safeParse(input.expectedEpoch).success ||
        input.expectedEpoch >= Number.MAX_SAFE_INTEGER ||
        !['session', 'close'].includes(input.purpose)
      )
        throw new Error('VOICE_FENCING_REQUEST_INVALID');
      const body = JSON.stringify({
        contract_version: '2',
        tenant_ref: input.tenantId,
        expected_owner_epoch: input.expectedEpoch,
        claim_id: input.claimId,
        purpose: input.purpose,
      });
      const response = await request(
        `/api/v2/sessions/${input.sessionId}/owner-claim`,
        'POST',
        body,
      );
      const value = bound(
        await parseEngineResponse(response, statusSchema, 201),
        input.tenantId,
        input.sessionId,
        input.requestId,
      );
      if (
        value.owner_claim_id !== input.claimId ||
        value.owner_epoch !== input.expectedEpoch + 1 ||
        value.owner_purpose !== input.purpose ||
        value.contract_mode !== '2'
      )
        throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
      return value;
    },
    async close(
      tenantId: string,
      sessionId: string,
      epoch: number,
      requestId: string,
    ): Promise<FencedEngineStatus> {
      identity(tenantId, sessionId);
      if (
        !epochSchema.safeParse(epoch).success ||
        epoch < 1 ||
        !sessionIdSchema.safeParse(requestId).success
      )
        throw new Error('VOICE_FENCING_REQUEST_INVALID');
      const body = JSON.stringify({
        contract_version: '2',
        tenant_ref: tenantId,
        owner_epoch: epoch,
      });
      const response = await request(`/api/v2/sessions/${sessionId}/close`, 'POST', body);
      const value = bound(
        await parseEngineResponse(response, statusSchema, 200),
        tenantId,
        sessionId,
        requestId,
      );
      if (
        value.owner_epoch !== epoch ||
        value.owner_purpose !== 'close' ||
        value.contract_mode !== '2' ||
        value.state !== 'closed' ||
        (value.media_close_state !== 'confirmed' &&
          !(value.media_close_state === 'pending' && value.server_close_accepted === true))
      )
        throw new Error('VOICE_ENGINE_CLOSE_UNCONFIRMED');
      return value;
    },
    async join(tenantId: string, sessionId: string, epoch: number): Promise<EngineJoin> {
      identity(tenantId, sessionId);
      if (!epochSchema.safeParse(epoch).success || epoch < 1)
        throw new Error('VOICE_FENCING_REQUEST_INVALID');
      const body = JSON.stringify({
        contract_version: '2',
        tenant_ref: tenantId,
        owner_epoch: epoch,
      });
      const response = await request(`/api/v2/sessions/${sessionId}/join`, 'POST', body);
      const envelope = await parseEngineResponse(response, joinV2Envelope, 200);
      if (envelope.tenant_ref !== tenantId || envelope.owner_epoch !== epoch)
        throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
      const { tenant_ref: _tenant, owner_epoch: _epoch, ...grant } = envelope;
      const result = joinSchema.safeParse({ ...grant, contract_version: '1' });
      if (!result.success || result.data.voice_session_id !== sessionId)
        throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
      return result.data;
    },
  };
}
