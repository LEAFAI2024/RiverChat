import { request } from 'librechat-data-provider';
import { createVoiceApi } from './api';

jest.mock('librechat-data-provider', () => ({
  apiBaseUrl: () => '',
  request: { post: jest.fn() },
}));
const sessionId = 'a1111111-1111-4111-8111-111111111111';
const conversationId = 'b1111111-1111-4111-8111-111111111111';
const body = {
  contract_version: '1',
  voice_session_id: sessionId,
  request_id: sessionId,
  state: 'prepared',
  expires_at: '2099-01-01T00:00:00Z',
  expired: false,
  media_ready: false,
  join_allowed: false,
  context_ref: conversationId,
};
const context = {
  principalId: 'user',
  groupId: '764',
  conversationId,
  agentId: 'agent',
  endpoint: 'agents',
  model: 'model',
};
beforeEach(() => jest.clearAllMocks());
it('uses the mounted native route with explicit timeout and abort signal', async () => {
  jest.mocked(request.post).mockResolvedValue(body);
  const signal = new AbortController().signal;
  const result = await createVoiceApi(1500).create(context, signal, sessionId);
  expect(result.sessionId).toBe(sessionId);
  expect(result.requestId).toBe(sessionId);
  expect(request.post).toHaveBeenCalledWith(
    '/api/auth/leaf/voice/admission',
    { groupId: '764', conversationId, request_id: sessionId },
    { signal, timeout: 1500 },
  );
});
it('rejects an unexpected secret field rather than accepting an Engine create response', async () => {
  jest
    .mocked(request.post)
    .mockResolvedValue({ ...body, admission_ticket: 'test-only-never-forward' });
  await expect(
    createVoiceApi(1500).create(context, new AbortController().signal, sessionId),
  ).rejects.toThrow('VOICE_ADMISSION_RESPONSE_INVALID');
});
it('does not retry a rejected create request', async () => {
  jest.mocked(request.post).mockRejectedValue(new Error('NETWORK_FAILED'));
  await expect(
    createVoiceApi(1500).create(context, new AbortController().signal, sessionId),
  ).rejects.toThrow('NETWORK_FAILED');
  expect(request.post).toHaveBeenCalledTimes(1);
});
it('refuses a close response for a different session', async () => {
  jest
    .mocked(request.post)
    .mockResolvedValue({ ...body, state: 'closed', voice_session_id: conversationId });
  await expect(createVoiceApi(1500).close(sessionId)).rejects.toThrow(
    'VOICE_CLOSE_RESPONSE_INVALID',
  );
});

it('accepts a closed session with background cleanup still pending', async () => {
  jest
    .mocked(request.post)
    .mockResolvedValue({ ...body, state: 'closed', cleanup_state: 'pending' });
  await expect(createVoiceApi(1500).close(sessionId)).resolves.toBeUndefined();
});

it.each([403, 503])(
  'preserves backend denial %s instead of returning a join grant',
  async (status) => {
    jest.mocked(request.post).mockRejectedValue(new Error(`VOICE_HTTP_${status}`));
    await expect(
      createVoiceApi(1500).join(sessionId, new AbortController().signal),
    ).rejects.toThrow(`VOICE_HTTP_${status}`);
    expect(request.post).toHaveBeenCalledTimes(1);
  },
);

it('rejects admission with no context reference', async () => {
  const { context_ref: _removed, ...missingContext } = body;
  jest.mocked(request.post).mockResolvedValue(missingContext);
  await expect(
    createVoiceApi(1500).create(context, new AbortController().signal, sessionId),
  ).rejects.toThrow('VOICE_ADMISSION_RESPONSE_INVALID');
});
it('rejects an admission response that does not echo the request ID', async () => {
  jest.mocked(request.post).mockResolvedValue({
    ...body,
    request_id: 'c1111111-1111-4111-8111-111111111111',
  });
  await expect(
    createVoiceApi(1500).create(context, new AbortController().signal, sessionId),
  ).rejects.toThrow('VOICE_ADMISSION_RESPONSE_INVALID');
});
it('rejects unknown remote RTC identities and non-loopback plain websocket grants', async () => {
  jest.mocked(request.post).mockResolvedValue({
    contract_version: '1',
    voice_session_id: sessionId,
    context_ref: conversationId,
    server_url: 'ws://example.com',
    participant_token: 'test-only',
    participant_identity: 'unexpected',
    room_name: `ve-${sessionId}`,
    agent_name: 'leaf-external-voice',
    token_ttl_seconds: 60,
    topic: 'leaf.voice.v1',
    media_ready: false,
    join_allowed: true,
    state: 'connecting',
  });
  await expect(createVoiceApi(1500).join(sessionId, new AbortController().signal)).rejects.toThrow(
    'VOICE_JOIN_RESPONSE_INVALID',
  );
});
