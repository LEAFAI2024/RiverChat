import type { SqlConnection, VerifiedIdentity } from '../foundation/types';
import type { NativeLeafUser } from './provision';
import { createLeafNativeUserProvisioner } from './provision';
import { createLeafScopeProvisioning } from './scopeProvision';
import { FoundationError } from '../foundation/types';

const businessTenantId = 'verified-business-tenant';
const nativeUserId = 'a'.repeat(24);
const originalCreatedAt = new Date('2026-01-01T00:00:00.000Z');
const identity: VerifiedIdentity = {
  leafUserId: 'verified-leaf-subject',
  email: 'verified@example.org',
  name: 'Verified User',
  memberships: [],
};
type ScopeStore = Parameters<typeof createLeafScopeProvisioning>[0];

function nativeUser(named = true): NativeLeafUser {
  return {
    _id: { toString: () => nativeUserId },
    provider: 'leaf',
    idOnTheSource: identity.leafUserId,
    createdAt: originalCreatedAt,
    ...(named ? { tenantId: businessTenantId } : {}),
  };
}

function fixture(initialUser: NativeLeafUser | null) {
  let persisted = initialUser;
  const store: jest.Mocked<ScopeStore> = {
    resolveRegisteredNamespace: jest.fn(),
    lookupRegisteredNamespace: jest
      .fn<
        ReturnType<ScopeStore['lookupRegisteredNamespace']>,
        Parameters<ScopeStore['lookupRegisteredNamespace']>
      >()
      .mockResolvedValue({ state: 'unregistered' }),
    registerVerifiedLoginScope: jest.fn(),
    assertRegisteredLoginScope: jest
      .fn()
      .mockRejectedValue(new FoundationError('NATIVE_SCOPE_UNREGISTERED')),
  };
  const findNativeUser = jest.fn(async () => persisted);
  const createNativeUser = jest.fn(
    async (_id: string, verified: VerifiedIdentity, tenantId: string) => {
      persisted = {
        ...nativeUser(),
        idOnTheSource: verified.leafUserId,
        tenantId,
        leafWorkspaceSetupStatus: 'required',
      };
    },
  );
  const bindNativeUserTenant = jest.fn(async () => {
    if (!persisted) throw new Error('Fixture user missing');
    persisted.tenantId = businessTenantId;
  });
  const updateNativeUser = jest.fn(async () => {});
  const invalidateNativeUser = jest.fn(async () => {});
  const provision = createLeafNativeUserProvisioner({
    tenantId: businessTenantId,
    findNativeUser,
    createNativeUser,
    bindNativeUserTenant,
    registerNativeNamespace: createLeafScopeProvisioning(store, {
      businessTenantId,
      identityTenantId: businessTenantId,
    }),
    updateNativeUser,
    invalidateNativeUser,
    reportFailure: jest.fn(),
  });
  return {
    store,
    provision,
    currentUser: () => persisted,
    findNativeUser,
    createNativeUser,
    bindNativeUserTenant,
    updateNativeUser,
    invalidateNativeUser,
  };
}

it('rejects a newly created user missing its required named tenant before any DB registration', async () => {
  const { store } = fixture(null);
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await expect(register(nativeUser(false), identity, 'newly-provisioned')).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_IDENTITY_MISMATCH',
  });
  expect(store.resolveRegisteredNamespace).not.toHaveBeenCalled();
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
});

it('keeps distinct business and identity tenant values separate during registration', async () => {
  const { store } = fixture(null);
  const identityTenantId = 'verified-identity-tenant';
  const user = { ...nativeUser(), tenantId: identityTenantId };
  const register = createLeafScopeProvisioning(store, { businessTenantId, identityTenantId });
  await register(user, identity, 'existing');
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledWith(
    expect.objectContaining({
      businessTenantId,
      identity: expect.objectContaining({ identityTenantId }),
      principal: expect.objectContaining({ tenantId: identityTenantId }),
      registration: 'existing-named',
    }),
  );
});

it('reuses a reviewed absent registration before and after the legacy identity gains its tenant', async () => {
  const legacy = nativeUser(false);
  const { store, provision, bindNativeUserTenant } = fixture(legacy);
  store.lookupRegisteredNamespace.mockResolvedValue({
    state: 'registered',
    scope: { kind: 'absent' },
  });

  await provision(nativeUserId, identity);
  await provision(nativeUserId, identity);

  const beforeBinding = store.lookupRegisteredNamespace.mock.calls[0][0];
  expect(beforeBinding).toEqual({
    businessTenantId,
    nativeUserId,
    provider: 'leaf',
    idOnTheSource: identity.leafUserId,
    createdAt: originalCreatedAt,
  });
  expect(store.lookupRegisteredNamespace.mock.calls[1][0]).toEqual({
    ...beforeBinding,
    tenantId: businessTenantId,
  });
  expect(bindNativeUserTenant).toHaveBeenCalledTimes(1);
  expect(legacy.tenantId).toBe(businessTenantId);
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
});

it('registers an absent tenant before binding the identity tenant and reuses it on retry', async () => {
  const legacy = nativeUser(false);
  const { provision, store, bindNativeUserTenant } = fixture(legacy);
  let registered = false;
  store.lookupRegisteredNamespace.mockImplementation(async () =>
    registered
      ? { state: 'registered', scope: { kind: 'tenant', tenantId: businessTenantId } }
      : { state: 'unregistered' },
  );
  store.registerVerifiedLoginScope.mockImplementation(async (input) => {
    expect(input.principal).not.toHaveProperty('tenantId');
    expect(input.registration).toBe('existing-named');
    expect(bindNativeUserTenant).not.toHaveBeenCalled();
    registered = true;
    return { scope: { kind: 'tenant', tenantId: businessTenantId }, revision: 1 };
  });
  await provision(nativeUserId, identity);
  await provision(nativeUserId, identity);
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledTimes(1);
  expect(bindNativeUserTenant).toHaveBeenCalledTimes(1);
  expect(legacy.tenantId).toBe(businessTenantId);
});

it.each([null, undefined, 'other-tenant'])(
  'rejects explicit invalid tenant %s before binding',
  async (tenant) => {
    const user = nativeUser(false);
    Object.defineProperty(user, 'tenantId', { value: tenant, writable: true, enumerable: true });
    const { provision, store, bindNativeUserTenant } = fixture(user);
    await expect(provision(nativeUserId, identity)).rejects.toBeInstanceOf(FoundationError);
    expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
    expect(bindNativeUserTenant).not.toHaveBeenCalled();
  },
);

it('does not bind an absent tenant when registration fails', async () => {
  const legacy = nativeUser(false);
  const { provision, store, bindNativeUserTenant } = fixture(legacy);
  store.registerVerifiedLoginScope.mockRejectedValue(new Error('DB_UNAVAILABLE'));
  await expect(provision(nativeUserId, identity)).rejects.toThrow('DB_UNAVAILABLE');
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
  expect(legacy).not.toHaveProperty('tenantId');
});

it('retries tenant binding after registration succeeds and the first bind fails', async () => {
  const legacy = nativeUser(false);
  const { provision, store, bindNativeUserTenant } = fixture(legacy);
  let registered = false;
  store.lookupRegisteredNamespace.mockImplementation(async () =>
    registered
      ? { state: 'registered', scope: { kind: 'tenant', tenantId: businessTenantId } }
      : { state: 'unregistered' },
  );
  store.registerVerifiedLoginScope.mockImplementation(async () => {
    registered = true;
    return { scope: { kind: 'tenant', tenantId: businessTenantId }, revision: 1 };
  });
  bindNativeUserTenant.mockRejectedValueOnce(new Error('BIND_FAILED'));

  await expect(provision(nativeUserId, identity)).rejects.toThrow('BIND_FAILED');
  expect(legacy).not.toHaveProperty('tenantId');
  await provision(nativeUserId, identity);

  expect(store.registerVerifiedLoginScope).toHaveBeenCalledTimes(1);
  expect(bindNativeUserTenant).toHaveBeenCalledTimes(2);
  expect(legacy.tenantId).toBe(businessTenantId);
});

it.each(['tenant', 'source'] as const)(
  'rejects a mismatched existing %s before registration',
  async (field) => {
    const user = nativeUser();
    if (field === 'tenant') user.tenantId = 'other-tenant';
    else user.idOnTheSource = 'other-subject';
    const { store, provision } = fixture(user);
    await expect(provision(nativeUserId, identity)).rejects.toBeInstanceOf(FoundationError);
    expect(store.lookupRegisteredNamespace).not.toHaveBeenCalled();
    expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  },
);

it('registers an unregistered existing named user using the verified server identity', async () => {
  const { store, provision } = fixture(nativeUser());
  await provision(nativeUserId, identity);
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledWith({
    businessTenantId,
    identity: {
      identityTenantId: businessTenantId,
      riverUserId: nativeUserId,
      leafUserId: identity.leafUserId,
    },
    principal: {
      nativeUserId,
      provider: 'leaf',
      idOnTheSource: identity.leafUserId,
      createdAt: originalCreatedAt,
      tenantId: businessTenantId,
    },
    registration: 'existing-named',
  });
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
});

it.each(['NATIVE_SCOPE_IDENTITY_MISMATCH', 'NATIVE_SCOPE_CONFLICT', 'DB_UNAVAILABLE'])(
  'propagates %s without refreshing an existing user',
  async (code) => {
    const { store, provision, updateNativeUser, invalidateNativeUser } = fixture(nativeUser());
    store.registerVerifiedLoginScope.mockRejectedValue(new FoundationError(code));
    await expect(provision(nativeUserId, identity)).rejects.toMatchObject({ code });
    expect(updateNativeUser).not.toHaveBeenCalled();
    expect(invalidateNativeUser).not.toHaveBeenCalled();
  },
);

it('reuses a reviewed absent mapping for an already tenant-stamped legacy user without registering named', async () => {
  const { store, provision, bindNativeUserTenant } = fixture(nativeUser());
  store.lookupRegisteredNamespace.mockResolvedValue({
    state: 'registered',
    scope: { kind: 'absent' },
  });

  await provision(nativeUserId, identity);

  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
});

it('resumes provisioning only after the store attests the persisted newly-created login provenance', async () => {
  const { store, provision, createNativeUser, bindNativeUserTenant, updateNativeUser } =
    fixture(nativeUser());
  store.lookupRegisteredNamespace.mockResolvedValue({ state: 'pending-identity' });
  store.assertRegisteredLoginScope.mockResolvedValue(undefined);

  await provision(nativeUserId, identity);

  expect(store.assertRegisteredLoginScope).toHaveBeenCalledWith({
    businessTenantId,
    identity: {
      identityTenantId: businessTenantId,
      riverUserId: nativeUserId,
      leafUserId: identity.leafUserId,
    },
    principal: {
      nativeUserId,
      provider: 'leaf',
      idOnTheSource: identity.leafUserId,
      createdAt: originalCreatedAt,
      tenantId: businessTenantId,
    },
  });
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(createNativeUser).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
  expect(updateNativeUser).toHaveBeenCalledTimes(1);
});

it('propagates retry assertion failures before refreshing the native user', async () => {
  const { store, provision, updateNativeUser, invalidateNativeUser } = fixture(nativeUser());
  store.lookupRegisteredNamespace.mockResolvedValue({ state: 'pending-identity' });
  store.assertRegisteredLoginScope.mockRejectedValue(new Error('RETRY_DB_UNAVAILABLE'));

  await expect(provision(nativeUserId, identity)).rejects.toThrow('RETRY_DB_UNAVAILABLE');

  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(updateNativeUser).not.toHaveBeenCalled();
  expect(invalidateNativeUser).not.toHaveBeenCalled();
});

it('registers a newly created named user before returning and reuses that registration on retry', async () => {
  const { store, provision, currentUser, createNativeUser, findNativeUser, invalidateNativeUser } =
    fixture(null);
  let registered = false;
  store.resolveRegisteredNamespace.mockImplementation(async () =>
    registered ? { kind: 'tenant', tenantId: businessTenantId } : undefined,
  );
  store.lookupRegisteredNamespace.mockImplementation(async () =>
    registered
      ? { state: 'registered', scope: { kind: 'tenant', tenantId: businessTenantId } }
      : { state: 'unregistered' },
  );
  store.registerVerifiedLoginScope.mockImplementation(async (input) => {
    expect(currentUser()).not.toBeNull();
    expect(input.registration).toBe('newly-provisioned');
    expect(input.principal).toEqual({
      nativeUserId,
      provider: 'leaf',
      idOnTheSource: identity.leafUserId,
      createdAt: originalCreatedAt,
      tenantId: businessTenantId,
    });
    expect(input.identity).toEqual({
      identityTenantId: businessTenantId,
      riverUserId: nativeUserId,
      leafUserId: identity.leafUserId,
    });
    expect(invalidateNativeUser).not.toHaveBeenCalled();
    registered = true;
    return { scope: { kind: 'tenant', tenantId: businessTenantId }, revision: 1 };
  });

  await provision(nativeUserId, identity);
  await provision(nativeUserId, identity);

  expect(registered).toBe(true);
  expect(createNativeUser).toHaveBeenCalledTimes(1);
  expect(findNativeUser).toHaveBeenCalledTimes(3);
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledTimes(1);
  expect(invalidateNativeUser).toHaveBeenCalledWith(nativeUserId);
});

it('propagates DB resolution failure without registering or binding a legacy identity', async () => {
  const legacy = nativeUser(false);
  const { store, provision, bindNativeUserTenant, updateNativeUser, invalidateNativeUser } =
    fixture(legacy);
  store.lookupRegisteredNamespace.mockRejectedValue(new Error('DB_UNAVAILABLE'));

  await expect(provision(nativeUserId, identity)).rejects.toThrow('DB_UNAVAILABLE');

  expect(legacy).not.toHaveProperty('tenantId');
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
  expect(updateNativeUser).not.toHaveBeenCalled();
  expect(invalidateNativeUser).not.toHaveBeenCalled();
});

it('registers an unregistered existing user without consulting a legacy namespace', async () => {
  const { store } = fixture(nativeUser());
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await expect(register(nativeUser(), identity, 'existing')).resolves.toBeUndefined();
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledWith(
    expect.objectContaining({ registration: 'existing-named' }),
  );
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
});
it('does not treat an incomplete registered identity as an unregistered legacy user', async () => {
  const { store } = fixture(nativeUser());
  store.lookupRegisteredNamespace.mockResolvedValue({ state: 'pending-identity' });
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await expect(register(nativeUser(), identity, 'existing')).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });
  expect(store.assertRegisteredLoginScope).toHaveBeenCalled();
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
});

it('does not provision or register an existing user when transition lookup fails', async () => {
  const { store } = fixture(nativeUser());
  store.lookupRegisteredNamespace.mockRejectedValue(new Error('DB_UNAVAILABLE'));
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await expect(register(nativeUser(), identity, 'existing')).rejects.toThrow('DB_UNAVAILABLE');
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
});

it('uses the caller transaction for an unregistered existing user without releasing it', async () => {
  const { store } = fixture(nativeUser());
  const client = { query: jest.fn(), release: jest.fn() } as unknown as SqlConnection;
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await register(nativeUser(), identity, 'existing', client);
  expect(store.lookupRegisteredNamespace).toHaveBeenCalledWith(expect.any(Object), client);
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledWith(
    expect.objectContaining({ registration: 'existing-named' }),
    client,
  );
  expect(client.release).not.toHaveBeenCalled();
});

it('uses the caller transaction for pending registration retry and propagates rejection', async () => {
  const { store } = fixture(nativeUser());
  const client = { query: jest.fn(), release: jest.fn() } as unknown as SqlConnection;
  store.lookupRegisteredNamespace.mockResolvedValue({ state: 'pending-identity' });
  store.assertRegisteredLoginScope.mockRejectedValue(
    new FoundationError('NATIVE_SCOPE_UNREGISTERED'),
  );
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await expect(register(nativeUser(), identity, 'existing', client)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });
  expect(store.assertRegisteredLoginScope).toHaveBeenCalledWith(expect.any(Object), client);
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(client.release).not.toHaveBeenCalled();
});

it('uses the caller transaction for new-user lookup and registration', async () => {
  const { store } = fixture(nativeUser());
  const client = { query: jest.fn(), release: jest.fn() } as unknown as SqlConnection;
  const register = createLeafScopeProvisioning(store, {
    businessTenantId,
    identityTenantId: businessTenantId,
  });
  await register(nativeUser(), identity, 'newly-provisioned', client);
  expect(store.resolveRegisteredNamespace).toHaveBeenCalledWith(expect.any(Object), client);
  expect(store.registerVerifiedLoginScope).toHaveBeenCalledWith(
    expect.objectContaining({ registration: 'newly-provisioned' }),
    client,
  );
  expect(client.release).not.toHaveBeenCalled();
});
