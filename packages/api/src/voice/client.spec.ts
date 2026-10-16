import { createEngineClient } from './client';

const configuration = {
  baseUrl: 'http://127.0.0.1:3210',
  serviceKey: 'isolated-test-key',
  timeoutMs: 1000,
};

describe('server-only Engine transport', () => {
  it('requires create 201 and does not retry an uncertain or duplicate admission', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 409 }));
    await expect(
      createEngineClient(configuration).create({
        contract_version: '1',
        request_id: '123e4567-e89b-42d3-a456-426614174000',
        principal_ref: 'fixture-user',
        tenant_ref: '764',
        context_ref: 'fixture-context',
        browser_origin: 'http://127.0.0.1:33090',
        language: 'en',
      }),
    ).rejects.toThrow('VOICE_ENGINE_HTTP_409');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
  it('rejects malformed join session ID without network access', () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    expect(() => createEngineClient(configuration).join('new')).toThrow('VOICE_SESSION_ID_INVALID');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  afterEach(() => jest.restoreAllMocks());

  it('uses exact capability route and never follows credential redirects', async () => {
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
    const response = new Response(JSON.stringify(capability), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const transport = jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    expect(await createEngineClient(configuration).capabilities()).toEqual(capability);
    expect(transport).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:3210/api/v1/capabilities'),
      expect.objectContaining({ redirect: 'error', method: 'GET' }),
    );
  });

  it('rejects a successful HTTP response for another session', async () => {
    const requested = '123e4567-e89b-42d3-a456-426614174000';
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          contract_version: '1',
          voice_session_id: '123e4567-e89b-42d3-a456-426614174001',
          request_id: requested,
          state: 'closed',
          expires_at: '2026-10-08T12:00:00Z',
          expired: false,
          media_ready: false,
          join_allowed: false,
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(createEngineClient(configuration).close(requested)).rejects.toThrow(
      'VOICE_ENGINE_RESPONSE_BINDING_INVALID',
    );
  });

  it('does not expose upstream secrets in errors or retry rejected authentication', async () => {
    const transport = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('private upstream details', { status: 401 }));
    await expect(createEngineClient(configuration).capabilities()).rejects.toThrow(
      'VOICE_ENGINE_HTTP_401',
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('aborts an Engine request when the configured timeout expires', async () => {
    const transport = jest.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      const signal = init?.signal;
      if (!(signal instanceof AbortSignal)) throw new Error('VOICE_REQUEST_SIGNAL_MISSING');
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (signal.aborted) reject(signal.reason);
      });
    });
    await expect(
      createEngineClient({ ...configuration, timeoutMs: 10 }).capabilities(),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([
    'http://remote.test',
    'http://127.0.0.1:3210/path',
    'https://user:password@remote.test',
  ])('rejects unsafe base %s', (baseUrl) => {
    expect(() => createEngineClient({ ...configuration, baseUrl })).toThrow(
      'VOICE_ENGINE_CONFIGURATION_INVALID',
    );
  });

  it('rejects missing credentials and invalid session IDs before network access', () => {
    expect(() => createEngineClient({ ...configuration, serviceKey: '' })).toThrow(
      'VOICE_ENGINE_CONFIGURATION_INVALID',
    );
    expect(() => createEngineClient(configuration).close('../other')).toThrow(
      'VOICE_SESSION_ID_INVALID',
    );
  });
});
