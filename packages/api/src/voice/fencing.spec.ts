import { createFencedEngineClient } from './fencing';

const config = { baseUrl: 'http://127.0.0.1:3210', serviceKey: 'fixture-key', timeoutMs: 1000 };
const sessionId = '11111111-1111-4111-8111-111111111111';
const claimId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const pending = {
  contract_version: '2',
  voice_session_id: sessionId,
  request_id: requestId,
  tenant_ref: 'tenant-a',
  state: 'closed',
  expired: false,
  owner_epoch: 1,
  owner_claim_id: claimId,
  owner_purpose: 'close',
  contract_mode: '2',
  media_close_state: 'pending',
  media_close_confirmed: false,
  media_close_confirmed_at: null,
  expires_at: '2026-11-22T12:00:00Z',
};
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
afterEach(() => jest.restoreAllMocks());

it('requires the complete v2 capability contract before enabling fencing', async () => {
  const capabilities = {
    contract_version: '2',
    admission_available: true,
    owner_epoch_supported: true,
    media_close_confirmation_supported: true,
    session_create_contract_version: '1',
    session_ttl_seconds: 1800,
  };
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response(capabilities))
    .mockResolvedValueOnce(response({ ...capabilities, owner_epoch_supported: false }));
  const client = createFencedEngineClient(config);
  expect(await client.capabilities()).toEqual(capabilities);
  await expect(client.capabilities()).rejects.toThrow('VOICE_ENGINE_RESPONSE_INVALID');
});

it('sends a tenant-scoped, stable owner claim and validates its receipt', async () => {
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(response(pending, 201));
  const input = {
    tenantId: 'tenant-a',
    sessionId,
    requestId,
    claimId,
    expectedEpoch: 0,
    purpose: 'close' as const,
  };
  expect(await createFencedEngineClient(config).claim(input)).toEqual(pending);
  expect(fetchSpy).toHaveBeenCalledWith(
    new URL(`http://127.0.0.1:3210/api/v2/sessions/${sessionId}/owner-claim`),
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        contract_version: '2',
        tenant_ref: 'tenant-a',
        expected_owner_epoch: 0,
        claim_id: claimId,
        purpose: 'close',
      }),
    }),
  );
});

it('rejects an owner receipt for another tenant or claim', async () => {
  const fetchSpy = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response({ ...pending, tenant_ref: 'tenant-b' }, 201))
    .mockResolvedValueOnce(response({ ...pending, owner_claim_id: sessionId }, 201));
  const client = createFencedEngineClient(config);
  const input = {
    tenantId: 'tenant-a',
    sessionId,
    requestId,
    claimId,
    expectedEpoch: 0,
    purpose: 'close' as const,
  };
  await expect(client.claim(input)).rejects.toThrow('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
  await expect(client.claim(input)).rejects.toThrow('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it('rejects a status response bound to a different admission request', async () => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(response({ ...pending, request_id: claimId }));
  await expect(
    createFencedEngineClient(config).status('tenant-a', sessionId, requestId),
  ).rejects.toThrow('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
});

it('validates the two-stage delete receipt without treating pending as confirmed', async () => {
  const receipt = {
    ...pending,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-11-22T11:30:00Z',
    media_room_absent_confirmed_at: null,
    worker_close_confirmed_at: null,
    replay_safe_after: '2026-11-22T12:01:05Z',
  };
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response(receipt))
    .mockResolvedValueOnce(response({ ...receipt, media_room_delete_accepted_at: null }));
  const client = createFencedEngineClient(config);
  expect(await client.status('tenant-a', sessionId, requestId)).toEqual(receipt);
  await expect(client.status('tenant-a', sessionId, requestId)).rejects.toThrow(
    'VOICE_ENGINE_RESPONSE_INVALID',
  );
});

it('rejects a v2 owner receipt that did not switch the session to v2 mode', async () => {
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(response({ ...pending, contract_mode: '1' }, 201));
  await expect(
    createFencedEngineClient(config).claim({
      tenantId: 'tenant-a',
      sessionId,
      requestId,
      claimId,
      expectedEpoch: 0,
      purpose: 'close',
    }),
  ).rejects.toThrow('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
});

it('never treats a closed but pending media room as a successful close', async () => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(response(pending));
  await expect(
    createFencedEngineClient(config).close('tenant-a', sessionId, 1, requestId),
  ).rejects.toThrow('VOICE_ENGINE_CLOSE_UNCONFIRMED');
});

it('accepts a pending close only when room deletion has a receipt', async () => {
  const accepted = {
    ...pending,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-11-22T11:30:00Z',
    media_room_absent_confirmed_at: null,
    worker_close_confirmed_at: null,
    replay_safe_after: '2026-11-22T12:01:05Z',
  };
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(response(accepted));
  expect(await createFencedEngineClient(config).close('tenant-a', sessionId, 1, requestId)).toEqual(
    accepted,
  );
});

it('accepts only a session-bound, epoch-bound confirmed media close', async () => {
  const confirmed = {
    ...pending,
    media_close_state: 'confirmed',
    media_close_confirmed: true,
    media_close_confirmed_at: '2026-11-22T12:01:00Z',
  };
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response(confirmed))
    .mockResolvedValueOnce(response({ ...confirmed, owner_epoch: 2 }));
  const client = createFencedEngineClient(config);
  expect(await client.close('tenant-a', sessionId, 1, requestId)).toEqual(confirmed);
  await expect(client.close('tenant-a', sessionId, 1, requestId)).rejects.toThrow(
    'VOICE_ENGINE_CLOSE_UNCONFIRMED',
  );
});

it('rejects an invalid claim before contacting the Engine', async () => {
  const spy = jest.spyOn(globalThis, 'fetch');
  await expect(
    createFencedEngineClient(config).claim({
      tenantId: 'tenant-a',
      sessionId,
      requestId,
      claimId: 'bad',
      expectedEpoch: 0,
      purpose: 'close',
    }),
  ).rejects.toThrow('VOICE_FENCING_REQUEST_INVALID');
  expect(spy).not.toHaveBeenCalled();
});

it('reports a stale epoch without retrying the owner claim', async () => {
  const spy = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(response({ error: 'OWNER_EPOCH_MISMATCH' }, 409));
  await expect(
    createFencedEngineClient(config).claim({
      tenantId: 'tenant-a',
      sessionId,
      requestId,
      claimId,
      expectedEpoch: 0,
      purpose: 'close',
    }),
  ).rejects.toThrow('VOICE_ENGINE_HTTP_409:OWNER_EPOCH_MISMATCH');
  expect(spy).toHaveBeenCalledTimes(1);
});

it('binds v2 join to the tenant, epoch, session, participant, and room', async () => {
  const grant = {
    contract_version: '2',
    tenant_ref: 'tenant-a',
    owner_epoch: 1,
    voice_session_id: sessionId,
    server_url: 'wss://voice.example.test',
    participant_token: 'fixture-token',
    participant_identity: `voice-user-${sessionId}`,
    room_name: `ve-${sessionId}`,
    agent_name: 'leaf-external-voice',
    token_ttl_seconds: 60,
    topic: 'leaf.voice.v1',
    media_ready: false,
    join_allowed: true,
    state: 'connecting',
  };
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response(grant))
    .mockResolvedValueOnce(response({ ...grant, tenant_ref: 'tenant-b' }))
    .mockResolvedValueOnce(response({ ...grant, room_name: 'wrong-room' }));
  const client = createFencedEngineClient(config);
  expect((await client.join('tenant-a', sessionId, 1)).contract_version).toBe('1');
  await expect(client.join('tenant-a', sessionId, 1)).rejects.toThrow(
    'VOICE_ENGINE_RESPONSE_BINDING_INVALID',
  );
  await expect(client.join('tenant-a', sessionId, 1)).rejects.toThrow(
    'VOICE_ENGINE_RESPONSE_BINDING_INVALID',
  );
});

it('accepts the Engine owner Django Client v2 response fixtures', async () => {
  const id = 'c426c471-5101-4482-ad3b-184c83696fe3';
  const engineRequestId = '474c2f58-109f-40dc-82d5-7f4e05fd98ca';
  const sessionClaim = '2418c7a1-11da-4953-a93d-0167f0265a4c';
  const closeClaim = 'de1fdf57-d8d0-4250-8351-25d4d8edf57a';
  const state = {
    contract_mode: '1',
    contract_version: '2',
    request_id: engineRequestId,
    expired: false,
    expires_at: '2026-11-22T11:13:28.946539+00:00',
    media_close_confirmed: false,
    media_close_confirmed_at: null,
    media_close_state: 'not_requested',
    owner_claim_id: null,
    owner_epoch: 0,
    owner_purpose: null,
    state: 'prepared',
    tenant_ref: 'fixture-tenant',
    voice_session_id: id,
  };
  const session = {
    ...state,
    contract_mode: '2',
    owner_claim_id: sessionClaim,
    owner_epoch: 1,
    owner_purpose: 'session',
  };
  const closing = {
    ...session,
    state: 'closed',
    owner_claim_id: closeClaim,
    owner_epoch: 2,
    owner_purpose: 'close',
    media_close_state: 'pending',
  };
  const confirmed = {
    ...closing,
    media_close_state: 'confirmed',
    media_close_confirmed: true,
    media_close_confirmed_at: '2026-11-22T10:36:57.675152+00:00',
  };
  const grant = {
    agent_name: 'leaf-external-voice',
    contract_version: '2',
    join_allowed: true,
    media_ready: false,
    owner_epoch: 1,
    participant_identity: `voice-user-${id}`,
    participant_token: 'test-only-placeholder',
    room_name: `ve-${id}`,
    server_url: 'wss://livekit.example.test',
    state: 'connecting',
    tenant_ref: 'fixture-tenant',
    token_ttl_seconds: 60,
    topic: 'leaf.voice.v1',
    voice_session_id: id,
  };
  const capabilities = {
    admission_available: true,
    contract_version: '2',
    media_close_confirmation_supported: true,
    owner_epoch_supported: true,
    session_create_contract_version: '1',
    session_ttl_seconds: 1800,
  };
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response(capabilities))
    .mockResolvedValueOnce(response(state))
    .mockResolvedValueOnce(response(session, 201))
    .mockResolvedValueOnce(response(grant))
    .mockResolvedValueOnce(response(closing, 201))
    .mockResolvedValueOnce(response(confirmed));
  const client = createFencedEngineClient(config);
  expect(await client.capabilities()).toEqual(capabilities);
  expect(await client.status('fixture-tenant', id, engineRequestId)).toEqual(state);
  expect(
    await client.claim({
      tenantId: 'fixture-tenant',
      sessionId: id,
      requestId: engineRequestId,
      claimId: sessionClaim,
      expectedEpoch: 0,
      purpose: 'session',
    }),
  ).toEqual(session);
  expect((await client.join('fixture-tenant', id, 1)).voice_session_id).toBe(id);
  expect(
    await client.claim({
      tenantId: 'fixture-tenant',
      sessionId: id,
      requestId: engineRequestId,
      claimId: closeClaim,
      expectedEpoch: 1,
      purpose: 'close',
    }),
  ).toEqual(closing);
  expect(await client.close('fixture-tenant', id, 2, engineRequestId)).toEqual(confirmed);
});
