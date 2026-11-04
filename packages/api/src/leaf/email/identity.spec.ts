import { verifyRoundcubeIdentity } from './identity';

const expected = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};

function setup() {
  let cookie = 'session=one';
  const deps = {
    cookieHeader: jest.fn(() => cookie),
    updateCookies: jest.fn((values: string[]) => {
      if (values[0]) cookie = values[0];
    }),
    clearCookies: jest.fn().mockResolvedValue(undefined),
    requestIdentity: jest.fn().mockResolvedValue({ status: 200, body: expected, setCookies: [] }),
    maxAttempts: 2,
  };
  return deps;
}

it('accepts only a matching authenticated identity with stable cookies', async () => {
  const deps = setup();
  await expect(verifyRoundcubeIdentity(expected, deps)).resolves.toBeUndefined();
  expect(deps.requestIdentity).toHaveBeenCalledWith('session=one');
  expect(deps.clearCookies).not.toHaveBeenCalled();
});

it.each([
  ['different username', { ...expected, username: 'other@example.test' }],
  ['different host', { ...expected, storageHost: 'other.example.test' }],
  ['different port', { ...expected, storagePort: 143 }],
  ['different security', { ...expected, storageSecurity: 'tls' }],
  ['unexpected field', { ...expected, password: 'synthetic-secret' }],
])('rejects %s and clears the session', async (_label, body) => {
  const deps = setup();
  deps.requestIdentity.mockResolvedValue({ status: 200, body, setCookies: [] });
  await expect(verifyRoundcubeIdentity(expected, deps)).rejects.toThrow();
  expect(deps.clearCookies).toHaveBeenCalledTimes(1);
});

it('rechecks the identity after an authentication cookie rotates', async () => {
  const deps = setup();
  deps.requestIdentity.mockResolvedValueOnce({
    status: 200,
    body: expected,
    setCookies: ['session=two'],
  });
  await expect(verifyRoundcubeIdentity(expected, deps)).resolves.toBeUndefined();
  expect(deps.requestIdentity).toHaveBeenLastCalledWith('session=two');
});

it('clears the session on repeated rotation or transport failure', async () => {
  const rotating = setup();
  rotating.requestIdentity
    .mockResolvedValueOnce({ status: 200, body: expected, setCookies: ['session=two'] })
    .mockResolvedValueOnce({ status: 200, body: expected, setCookies: ['session=three'] });
  await expect(verifyRoundcubeIdentity(expected, rotating)).rejects.toThrow(
    'EMAIL_SESSION_ROTATION_UNSTABLE',
  );
  expect(rotating.clearCookies).toHaveBeenCalledTimes(1);

  const failed = setup();
  failed.requestIdentity.mockRejectedValue(new Error('transport error'));
  await expect(verifyRoundcubeIdentity(expected, failed)).rejects.toThrow('transport error');
  expect(failed.clearCookies).toHaveBeenCalledTimes(1);
});

it('rejects an identity change after cookie rotation', async () => {
  const deps = setup();
  deps.requestIdentity
    .mockResolvedValueOnce({ status: 200, body: expected, setCookies: ['session=two'] })
    .mockResolvedValueOnce({
      status: 200,
      body: { ...expected, username: 'other@example.test' },
      setCookies: [],
    });
  await expect(verifyRoundcubeIdentity(expected, deps)).rejects.toThrow('EMAIL_IDENTITY_MISMATCH');
  expect(deps.clearCookies).toHaveBeenCalledTimes(1);
});

it('rejects invalid cookies or response headers without forwarding them', async () => {
  const badRequest = setup();
  badRequest.cookieHeader.mockReturnValue('session=one\r\nInjected: true');
  await expect(verifyRoundcubeIdentity(expected, badRequest)).rejects.toThrow(
    'EMAIL_SESSION_REQUIRED',
  );
  expect(badRequest.requestIdentity).not.toHaveBeenCalled();
  const badResponse = setup();
  badResponse.requestIdentity.mockResolvedValue({
    status: 200,
    body: expected,
    setCookies: ['x=1\r\nInjected: true'],
  });
  await expect(verifyRoundcubeIdentity(expected, badResponse)).rejects.toThrow(
    'EMAIL_IDENTITY_UNAVAILABLE',
  );
  expect(badResponse.updateCookies).not.toHaveBeenCalled();
});

it('does not hide a failed session cleanup', async () => {
  const deps = setup();
  deps.requestIdentity.mockRejectedValue(new Error('transport failure'));
  deps.clearCookies.mockRejectedValue(new Error('cleanup failure'));
  await expect(verifyRoundcubeIdentity(expected, deps)).rejects.toThrow(
    'EMAIL_SESSION_CLEANUP_FAILED',
  );
});
