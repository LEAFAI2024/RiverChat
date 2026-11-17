const {
  createSocialNativeMessageReader,
  createSocialModelResultReader,
} = require('./socialTrigger');

const identity = { userId: 'user-a', tenantId: 'business-a' };

function setup(scope, message) {
  const readPrincipal = jest.fn(async () => ({ id: 'user-a', tenantId: 'identity-a' }));
  const resolveScope = jest.fn(async () => scope);
  const getMessage = jest.fn(async () => message);
  const runScoped = jest.fn(async (_scope, fn) => fn());
  return {
    read: createSocialNativeMessageReader({ readPrincipal, resolveScope, getMessage, runScoped }),
    readPrincipal,
    resolveScope,
    getMessage,
    runScoped,
  };
}

it('reads an absent-tenant native message in the verified owner scope', async () => {
  const d = setup({ kind: 'absent' }, { messageId: 'm' });
  await expect(d.read({ user: 'user-a', messageId: 'm', identity })).resolves.toEqual({
    messageId: 'm',
  });
  expect(d.resolveScope).toHaveBeenCalledWith('user-a', 'identity-a');
  expect(d.runScoped).toHaveBeenCalledWith(
    { tenantId: 'business-a', userId: 'user-a', nativeDataScope: { kind: 'absent' } },
    expect.any(Function),
  );
  expect(d.getMessage).toHaveBeenCalledWith({ user: 'user-a', messageId: 'm' });
});

it.each([
  [{ kind: 'absent' }, { tenantId: 'other' }],
  [{ kind: 'tenant', tenantId: 'native-a' }, {}],
  [{ kind: 'tenant', tenantId: 'native-a' }, { tenantId: 'native-b' }],
])('rejects a message outside the resolved native scope', async (scope, message) => {
  await expect(
    setup(scope, message).read({ user: 'user-a', messageId: 'm', identity }),
  ).resolves.toBeNull();
});

it('rejects an unbound owner and propagates an unavailable scope', async () => {
  const d = setup({ kind: 'absent' }, {});
  await expect(d.read({ user: 'user-b', messageId: 'm', identity })).resolves.toBeNull();
  expect(d.readPrincipal).not.toHaveBeenCalled();
  d.resolveScope.mockRejectedValueOnce(new Error('authority unavailable'));
  await expect(d.read({ user: 'user-a', messageId: 'm', identity })).rejects.toThrow(
    'authority unavailable',
  );
  expect(d.getMessage).not.toHaveBeenCalled();
});

it('returns a matching tenant message and denies missing or changed owner identities', async () => {
  const d = setup({ kind: 'tenant', tenantId: 'native-a' }, { tenantId: 'native-a' });
  await expect(d.read({ user: 'user-a', messageId: 'm', identity })).resolves.toEqual({
    tenantId: 'native-a',
  });
  d.readPrincipal.mockResolvedValueOnce(null);
  await expect(d.read({ user: 'user-a', messageId: 'm', identity })).resolves.toBeNull();
  d.resolveScope.mockRejectedValueOnce(new Error('USER_ERASURE_IDENTITY_CHANGED'));
  await expect(d.read({ user: 'user-a', messageId: 'm', identity })).rejects.toThrow(
    'USER_ERASURE_IDENTITY_CHANGED',
  );
});

it('requires generation scope authorization before creating the result reader', () => {
  expect(() =>
    createSocialModelResultReader({
      createGenerationReader: () => {},
      readModelResult: () => {},
      getAdmission: () => {},
      getGenerationJob: () => {},
      getMessage: () => {},
    }),
  ).toThrow('SOCIAL_MODEL_RESULT_READER_UNAVAILABLE');
});
