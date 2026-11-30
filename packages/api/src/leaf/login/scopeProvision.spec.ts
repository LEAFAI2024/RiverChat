import type { VerifiedIdentity } from '../foundation/types';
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

it('reuses a reviewed absent registration before and after the legacy identity gains its tenant', async () => {
  const legacy = nativeUser(false);
  const { store, provision, bindNativeUserTenant } = fixture(legacy);
  store.resolveRegisteredNamespace.mockResolvedValue({ kind: 'absent' });

  await provision(nativeUserId, identity);
  await provision(nativeUserId, identity);

  const beforeBinding = store.resolveRegisteredNamespace.mock.calls[0][0];
  expect(beforeBinding).toEqual({
    businessTenantId,
    nativeUserId,
    provider: 'leaf',
    idOnTheSource: identity.leafUserId,
    createdAt: originalCreatedAt,
  });
  expect(store.resolveRegisteredNamespace.mock.calls[1][0]).toEqual({
    ...beforeBinding,
    tenantId: businessTenantId,
  });
  expect(bindNativeUserTenant).toHaveBeenCalledTimes(1);
  expect(legacy.tenantId).toBe(businessTenantId);
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
});

it('rejects an unregistered legacy namespace before the provisioner mutates the user', async () => {
  const legacy = nativeUser(false);
  const { provision, store, bindNativeUserTenant, updateNativeUser, invalidateNativeUser } =
    fixture(legacy);

  await expect(provision(nativeUserId, identity)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });

  expect(legacy).not.toHaveProperty('tenantId');
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
  expect(updateNativeUser).not.toHaveBeenCalled();
  expect(invalidateNativeUser).not.toHaveBeenCalled();
});

it('rejects an unregistered existing named user without claiming its legacy content scope', async () => {
  const user = nativeUser();
  const { store, provision, bindNativeUserTenant, updateNativeUser, invalidateNativeUser } =
    fixture(user);

  await expect(provision(nativeUserId, identity)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });

  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
  expect(updateNativeUser).not.toHaveBeenCalled();
  expect(invalidateNativeUser).not.toHaveBeenCalled();
  expect(user.tenantId).toBe(businessTenantId);
});

it('reuses a reviewed absent mapping for an already tenant-stamped legacy user without registering named', async () => {
  const { store, provision, bindNativeUserTenant } = fixture(nativeUser());
  store.resolveRegisteredNamespace.mockResolvedValue({ kind: 'absent' });

  await provision(nativeUserId, identity);

  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
});

it('resumes provisioning only after the store attests the persisted newly-created login provenance', async () => {
  const { store, provision, createNativeUser, bindNativeUserTenant, updateNativeUser } =
    fixture(nativeUser());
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
  store.resolveRegisteredNamespace.mockRejectedValue(new Error('DB_UNAVAILABLE'));

  await expect(provision(nativeUserId, identity)).rejects.toThrow('DB_UNAVAILABLE');

  expect(legacy).not.toHaveProperty('tenantId');
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(bindNativeUserTenant).not.toHaveBeenCalled();
  expect(updateNativeUser).not.toHaveBeenCalled();
  expect(invalidateNativeUser).not.toHaveBeenCalled();
});

it('keeps unregistered existing users on prior provisioning behavior only in registered-first mode', async () => {
  const { store } = fixture(nativeUser());
  const register = createLeafScopeProvisioning(
    store,
    { businessTenantId, identityTenantId: businessTenantId },
    'registered-first',
  );
  await expect(register(nativeUser(), identity, 'existing')).resolves.toBeUndefined();
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
});
it('does not treat an incomplete registered identity as an unregistered legacy user', async () => {
  const { store } = fixture(nativeUser());
  store.lookupRegisteredNamespace.mockResolvedValue({ state: 'pending-identity' });
  const register = createLeafScopeProvisioning(
    store,
    { businessTenantId, identityTenantId: businessTenantId },
    'registered-first',
  );
  await expect(register(nativeUser(), identity, 'existing')).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });
  expect(store.assertRegisteredLoginScope).toHaveBeenCalled();
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
});

it('does not provision or register an existing user when transition lookup fails', async () => {
  const { store } = fixture(nativeUser());
  store.lookupRegisteredNamespace.mockRejectedValue(new Error('DB_UNAVAILABLE'));
  const register = createLeafScopeProvisioning(
    store,
    { businessTenantId, identityTenantId: businessTenantId },
    'registered-first',
  );
  await expect(register(nativeUser(), identity, 'existing')).rejects.toThrow('DB_UNAVAILABLE');
  expect(store.registerVerifiedLoginScope).not.toHaveBeenCalled();
  expect(store.assertRegisteredLoginScope).not.toHaveBeenCalled();
});
