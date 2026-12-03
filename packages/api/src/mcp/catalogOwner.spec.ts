import { createCatalogOwnerPolicies } from './catalogOwner';

const userId = 'a'.repeat(24);
const context = { tenantId: 'tenant-a', actorUserId: userId };

test('management uses the fresh Owner record rather than the ADMIN role', async () => {
  let owner = false;
  const readAdministrationAccess = jest.fn(async () => ({
    userId,
    ownerUserId: owner ? userId : 'another-user',
    isOwner: owner,
  }));
  const policies = createCatalogOwnerPolicies({
    readAdministrationAccess,
    currentScope: () => ({ tenantId: context.tenantId, userId }),
    listManagedKeys: async () => [],
  });
  const request = { user: { id: userId, role: 'ADMIN' } };
  const execute = jest.fn(async () => 'ok');
  expect((await policies.withRequestContext(request as never, 'manage', execute)).ok).toBe(false);
  expect(execute).not.toHaveBeenCalled();
  owner = true;
  expect(await policies.withRequestContext(request as never, 'manage', execute)).toEqual({
    ok: true,
    value: 'ok',
  });
  expect(readAdministrationAccess).toHaveBeenCalledTimes(2);
});

test('only the Owner may list managed keys and the query uses the request scope', async () => {
  let owner = false;
  const listManagedKeys = jest.fn(async () => [
    { sourceKind: 'api' as const, sourceRef: 'module', name: 'find' },
  ]);
  const policies = createCatalogOwnerPolicies({
    readAdministrationAccess: async () => ({
      userId,
      ownerUserId: owner ? userId : 'other',
      isOwner: owner,
    }),
    currentScope: () => ({ tenantId: context.tenantId, userId }),
    listManagedKeys,
  });
  expect((await policies.selectAvailable(context)).ok).toBe(false);
  expect(listManagedKeys).not.toHaveBeenCalled();
  owner = true;
  expect(await policies.selectAvailable(context)).toEqual({
    ok: true,
    value: [{ sourceKind: 'api', sourceRef: 'module', name: 'find' }],
  });
  expect(listManagedKeys).toHaveBeenCalledWith('tenant-a', userId);
});

test('an unavailable Owner authority is not treated as permission', async () => {
  const policies = createCatalogOwnerPolicies({
    readAdministrationAccess: async () => {
      throw new Error('ADMINISTRATION_NOT_INITIALIZED');
    },
    currentScope: () => ({ tenantId: context.tenantId, userId }),
    listManagedKeys: async () => [],
  });
  const execute = jest.fn(async () => 'ok');
  await expect(
    policies.withRequestContext({ user: { id: userId } } as never, 'manage', execute),
  ).rejects.toThrow('ADMINISTRATION_NOT_INITIALIZED');
  expect(execute).not.toHaveBeenCalled();
});

test('an authenticated Owner can use an explicitly absent tenant without inventing one', async () => {
  const policies = createCatalogOwnerPolicies({
    readAdministrationAccess: async () => ({ userId, ownerUserId: userId, isOwner: true }),
    currentScope: () => ({ userId }),
    listManagedKeys: async () => [],
  });
  await expect(
    policies.withRequestContext(
      { user: { id: userId } } as never,
      'manage',
      async (context) => context,
    ),
  ).resolves.toEqual({ ok: true, value: { tenantId: undefined, actorUserId: userId } });
  const missingScope = createCatalogOwnerPolicies({
    readAdministrationAccess: async () => ({ userId, ownerUserId: userId, isOwner: true }),
    currentScope: () => undefined,
    listManagedKeys: async () => [],
  });
  expect(
    (
      await missingScope.withRequestContext(
        { user: { id: userId } } as never,
        'manage',
        async () => true,
      )
    ).ok,
  ).toBe(false);
  const systemScope = createCatalogOwnerPolicies({
    readAdministrationAccess: async () => ({ userId, ownerUserId: userId, isOwner: true }),
    currentScope: () => ({ tenantId: '__SYSTEM__', userId }),
    listManagedKeys: async () => [],
  });
  expect(
    (
      await systemScope.withRequestContext(
        { user: { id: userId } } as never,
        'manage',
        async () => true,
      )
    ).ok,
  ).toBe(false);
});
