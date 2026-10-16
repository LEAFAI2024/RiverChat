import { readEngineError } from './schema';

describe('bounded sanitized Engine errors', () => {
  it('preserves status and the matching allowlisted error code', async () => {
    const error = await readEngineError(
      new Response('{"error":"INVALID_SERVICE_CREDENTIAL"}', {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(error.message).toBe('VOICE_ENGINE_HTTP_401:INVALID_SERVICE_CREDENTIAL');
  });
  it.each([
    '{"error":"ORIGIN_NOT_ALLOWED"}',
    '{"error":"secret-key"}',
    '{"error":"INVALID_SERVICE_CREDENTIAL","token":"secret"}',
  ])('rejects mismatched or extended error bodies', async (body) => {
    const error = await readEngineError(
      new Response(body, { status: 401, headers: { 'Content-Type': 'application/json' } }),
    );
    expect(error.message).toBe('VOICE_ENGINE_HTTP_401:UNEXPECTED_RESPONSE');
  });
  it('rejects huge and non-JSON proxy errors without including body text', async () => {
    const error = await readEngineError(
      new Response('private'.repeat(10000), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(error.message).toBe('VOICE_ENGINE_HTTP_500:UNEXPECTED_RESPONSE');
  });
});
