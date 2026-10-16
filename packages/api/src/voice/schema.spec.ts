import {
  admissionSchema,
  capabilitiesSchema,
  parseEngineResponse,
  requestSchema,
  sessionIdSchema,
} from './schema';

const capability = {
  contract_version: '1',
  admission_available: true,
  external_answer_supported: true,
  media_ready: false,
  supported_languages: ['en'],
  session_ttl_seconds: 1800,
  media_join_available: false,
  status: 'EXTERNAL_VOICE_WORKER_UNAVAILABLE',
};

describe('Engine contract response validation', () => {
  it('cancels the unread body after malformed UTF-8', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([255]));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      parseEngineResponse(
        new Response(body, { headers: { 'Content-Type': 'application/json' } }),
        capabilitiesSchema,
        200,
      ),
    ).rejects.toThrow('VOICE_ENGINE_RESPONSE_INVALID');
    expect(cancelled).toBe(true);
  });
  it('rejects uppercase UUIDs', () => {
    expect(sessionIdSchema.safeParse('123E4567-E89B-42D3-A456-426614174000').success).toBe(false);
  });
  it.each([
    'http://127.0.0.1:33090/',
    'http://127.0.0.1:33090/path',
    'https://user@host.test',
    'http://*.example.test',
  ])('rejects non-origin URL %s', (origin) => {
    expect(
      requestSchema.safeParse({
        contract_version: '1',
        request_id: '123e4567-e89b-42d3-a456-426614174000',
        principal_ref: 'test-user',
        tenant_ref: '764',
        context_ref: 'test-context',
        browser_origin: origin,
        language: 'en',
      }).success,
    ).toBe(false);
  });
  it('rejects oversized bodies before parsing them', async () => {
    const response = new Response('x'.repeat(65537), {
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(parseEngineResponse(response, capabilitiesSchema, 200)).rejects.toThrow(
      'VOICE_ENGINE_RESPONSE_INVALID',
    );
  });
  it('accepts unavailable capability without converting it to Ready', async () => {
    const result = await parseEngineResponse(
      new Response(JSON.stringify(capability), { headers: { 'Content-Type': 'application/json' } }),
      capabilitiesSchema,
      200,
    );
    expect(result.media_ready).toBe(false);
    expect(result.media_join_available).toBe(false);
  });
  it.each([
    { media_ready: true },
    { session_ttl_seconds: 0 },
    { status: 'Ready' },
    { media_join_available: true },
    { success: true },
  ])('rejects incompatible fields %j', (change) => {
    expect(capabilitiesSchema.safeParse({ ...capability, ...change }).success).toBe(false);
  });
  it.each([
    new Response('{}', { status: 201, headers: { 'Content-Type': 'application/json' } }),
    new Response('<html>private</html>'),
    new Response('private-token', { headers: { 'Content-Type': 'application/json' } }),
  ])('rejects unexpected status/content without leaking body', async (response) => {
    await expect(parseEngineResponse(response, capabilitiesSchema, 200)).rejects.toThrow(
      'VOICE_ENGINE_RESPONSE_INVALID',
    );
  });
  it('accepts closed but not time-expired admission as distinct states', () => {
    const result = admissionSchema.parse({
      contract_version: '1',
      voice_session_id: '123e4567-e89b-42d3-a456-426614174000',
      request_id: '123e4567-e89b-42d3-a456-426614174001',
      state: 'closed',
      expires_at: '2026-10-08T12:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    });
    expect(result.state).toBe('closed');
    expect(result.expired).toBe(false);
  });
});
