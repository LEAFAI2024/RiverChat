import { tenantStorage } from '@librechat/data-schemas';
import type { NativeDataScope } from '@librechat/data-schemas';
import { createLeafNativeScopeResolver } from '../leaf/login/scopeResolution';
import { createUserErasureScopeResolver } from './erasureAuthority';

const principal = {
  id: '507f191e810c19729de860ea',
  provider: 'leaf',
  createdAt: '2026-10-01T00:00:00.000Z',
  tenantId: 'target-identity',
  idOnTheSource: '51',
};
function setup() {
  const readPrincipal = jest.fn(async () => principal);
  const resolve = jest.fn<Promise<NativeDataScope | undefined>, [unknown]>(async () => undefined);
  return {
    readPrincipal,
    resolve,
    run: createUserErasureScopeResolver({ readPrincipal, namespaceAuthority: { resolve } }),
  };
}

it('uses fresh target identity and formal authority rather than the administrator context', async () => {
  const { run, resolve } = setup();
  await tenantStorage.run(
    { tenantId: 'admin', nativeDataScope: { kind: 'tenant', tenantId: 'admin-native' } },
    async () => {
      expect(await run(principal.id, principal.tenantId)).toEqual({
        kind: 'tenant',
        tenantId: 'target-identity',
      });
      expect(tenantStorage.getStore()?.tenantId).toBe('admin');
    },
  );
  expect(resolve).toHaveBeenCalledWith({
    nativeUserId: principal.id,
    provider: 'leaf',
    createdAt: principal.createdAt,
    tenantId: 'target-identity',
    idOnTheSource: '51',
  });
});

it('preserves an operator-verified absent content namespace for a tenant identity', async () => {
  const { run, resolve } = setup();
  resolve.mockResolvedValue({ kind: 'absent' });
  expect(await run(principal.id, principal.tenantId)).toEqual({ kind: 'absent' });
});

it('does not add an undefined tenant field to a tenantless principal proof', async () => {
  const resolve = jest.fn(async (_principal: unknown) => ({ kind: 'absent' as const }));
  const { tenantId: _tenant, ...absent } = principal;
  const run = createUserErasureScopeResolver({
    readPrincipal: async () => absent,
    namespaceAuthority: { resolve },
  });
  expect(await run(principal.id)).toEqual({ kind: 'absent' });
  expect(resolve.mock.calls[0][0]).not.toHaveProperty('tenantId');
});

it('rejects a missing, replaced or tenant-changed principal before resolving its namespace', async () => {
  const resolve = jest.fn(async () => undefined);
  for (const row of [null, { ...principal, id: 'other' }, { ...principal, tenantId: 'changed' }]) {
    const run = createUserErasureScopeResolver({
      readPrincipal: async () => row,
      namespaceAuthority: { resolve },
    });
    await expect(run(principal.id, principal.tenantId)).rejects.toThrow();
  }
  expect(resolve).not.toHaveBeenCalled();
});

it('propagates authority unavailability instead of selecting a default namespace', async () => {
  const { run, resolve } = setup();
  const failure = new Error('authority file unavailable');
  resolve.mockRejectedValue(failure);
  await expect(run(principal.id, principal.tenantId)).rejects.toBe(failure);
});

it.each([
  { kind: 'system' },
  { kind: 'tenant', tenantId: '__SYSTEM__' },
  { kind: 'tenant', tenantId: '' },
  { kind: 'absent', tenantId: 'ambiguous' },
])('rejects malformed authority output %p', async (invalid) => {
  const { run, resolve } = setup();
  resolve.mockResolvedValue(invalid as NativeDataScope);
  await expect(run(principal.id, principal.tenantId)).rejects.toThrow(
    'USER_ERASURE_NATIVE_AUTHORITY_INVALID',
  );
});

it.each(['strict', 'registered-first'] as const)(
  'erasure uses DB registration and denies lookup failure in %s',
  async (mode) => {
    const lookup = jest.fn().mockResolvedValue({ state: 'registered', scope: { kind: 'absent' } });
    const legacy = { resolve: jest.fn(async () => undefined) };
    const run = createUserErasureScopeResolver({
      readPrincipal: async () => principal,
      namespaceAuthority: createLeafNativeScopeResolver({ mode, lookup, legacy }),
    });
    expect(await run(principal.id, principal.tenantId)).toEqual({ kind: 'absent' });
    await expect(run(principal.id, 'wrong-identity')).rejects.toThrow(
      'USER_ERASURE_IDENTITY_CHANGED',
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    lookup.mockRejectedValue(new Error('DB_UNAVAILABLE'));
    await expect(run(principal.id, principal.tenantId)).rejects.toThrow('DB_UNAVAILABLE');
    expect(legacy.resolve).not.toHaveBeenCalled();
  },
);
it.each(['strict', 'registered-first'] as const)(
  'erasure applies explicit unregistered policy in %s',
  async (mode) => {
    const run = createUserErasureScopeResolver({
      readPrincipal: async () => principal,
      namespaceAuthority: createLeafNativeScopeResolver({
        mode,
        lookup: async () => ({ state: 'unregistered' }),
        legacy: { resolve: async () => undefined },
      }),
    });
    if (mode === 'strict')
      await expect(run(principal.id, principal.tenantId)).rejects.toThrow(
        'NATIVE_SCOPE_UNREGISTERED',
      );
    else
      expect(await run(principal.id, principal.tenantId)).toEqual({
        kind: 'tenant',
        tenantId: principal.tenantId,
      });
  },
);
