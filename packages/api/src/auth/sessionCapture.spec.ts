import { captureIssuedNativeSession, recordIssuedNativeSession } from './sessionCapture';

describe('native session issuance capture', () => {
  const identity = { userId: 'a'.repeat(24), sessionId: 'b'.repeat(24) };
  it('captures only fresh issuance for the matching response and cleans up afterward', async () => {
    const response = {};
    const other = {};
    const captured = await captureIssuedNativeSession(response, async () => {
      recordIssuedNativeSession(other, identity);
      recordIssuedNativeSession(response, { ...identity, sessionId: 'c'.repeat(24) }, false);
      recordIssuedNativeSession(response, identity);
      return 'ok';
    });
    expect(captured).toEqual({ result: 'ok', session: identity });
    recordIssuedNativeSession(response, identity);
    expect(await captureIssuedNativeSession(response, async () => 'pending')).toEqual({
      result: 'pending',
      session: undefined,
    });
  });

  it('separates concurrent requests and fails closed on duplicate or invalid issuance', async () => {
    const first = {};
    const second = {};
    const other = { ...identity, sessionId: 'c'.repeat(24) };
    const result = await Promise.all([
      captureIssuedNativeSession(first, async () => recordIssuedNativeSession(first, identity)),
      captureIssuedNativeSession(second, async () => recordIssuedNativeSession(second, other)),
    ]);
    expect(result.map((entry) => entry.session)).toEqual([identity, other]);
    await expect(
      captureIssuedNativeSession(first, async () => {
        recordIssuedNativeSession(first, identity);
        recordIssuedNativeSession(first, identity);
      }),
    ).resolves.toMatchObject({ invalid: true, session: undefined });
    await expect(
      captureIssuedNativeSession(first, async () =>
        recordIssuedNativeSession(first, { ...identity, sessionId: 'invalid' }),
      ),
    ).resolves.toMatchObject({ invalid: true, session: undefined });
    await expect(captureIssuedNativeSession(first, async () => 'reusable')).resolves.toMatchObject({
      result: 'reusable',
    });
  });
});
