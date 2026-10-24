import {
  currentTenantScope,
  resolveTenantScope,
  tenantFilter,
  sanitizeTenantMutation,
  scopeReplacement,
  tenantWritePredicate,
  stampTenantOnDocument,
  resetTenantStrictCache,
  assertNativeUpsertFilter,
} from './policy';
import {
  tenantStorage,
  getTenantId,
  getNativeDataScope,
  getNativeTenantId,
  SYSTEM_TENANT_ID,
} from '~/config/tenantContext';

test.each([
  { tenantId: 'foreign' },
  { tenantId: null },
  { tenantId: undefined },
  { tenantId: { $eq: 'foreign' } },
  { tenantId: { $in: ['foreign'] } },
  { 'tenantId.child': 'foreign' },
  { $and: [{ user: 'owner' }, { tenantId: null }] },
  { $or: [{ tenantId: { $exists: false } }, { tenantId: 'foreign' }] },
  { $nor: [{ tenantId: 'foreign' }] },
  { $and: [{ tenantId: { $exists: false, $eq: null } }] },
])('native absent upsert refuses namespace constraints instead of rewriting them %j', (filter) => {
  expect(() => assertNativeUpsertFilter({ kind: 'absent' }, filter, true)).toThrow(
    'NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN',
  );
});

test('native upsert guard preserves missing-field and owner filters and does not change non-upsert/identity behavior', () => {
  const filter = { $and: [{ user: 'owner' }, { tenantId: { $exists: false } }] };
  const original = structuredClone(filter);
  expect(() => assertNativeUpsertFilter({ kind: 'absent' }, filter, true)).not.toThrow();
  expect(() => assertNativeUpsertFilter({ kind: 'absent' }, { user: 'owner' }, true)).not.toThrow();
  expect(filter).toEqual(original);
  expect(() =>
    assertNativeUpsertFilter({ kind: 'absent' }, { tenantId: null }, false),
  ).not.toThrow();
  expect(() =>
    assertNativeUpsertFilter(
      { kind: 'scoped', tenantId: 'identity' },
      { tenantId: 'foreign' },
      true,
    ),
  ).not.toThrow();
  expect(() =>
    assertNativeUpsertFilter({ kind: 'system' }, { tenantId: 'foreign' }, true),
  ).not.toThrow();
});

test('identity and native data accessors do not collapse deliberate absence into identity fallback', async () => {
  await tenantStorage.run(
    { tenantId: 'identity', nativeDataScope: { kind: 'absent' } },
    async () => {
      expect(getTenantId()).toBe('identity');
      expect(getNativeDataScope()).toEqual({ kind: 'absent' });
      expect(getNativeTenantId()).toBeUndefined();
      expect(currentTenantScope()).toEqual({ kind: 'scoped', tenantId: 'identity' });
      expect(currentTenantScope('native')).toEqual({ kind: 'absent' });
    },
  );
  await tenantStorage.run(
    { tenantId: 'identity', nativeDataScope: { kind: 'tenant', tenantId: 'native' } },
    async () => {
      expect(getNativeTenantId()).toBe('native');
      expect(currentTenantScope('native')).toEqual({
        kind: 'scoped',
        tenantId: 'native',
        enforced: true,
      });
    },
  );
  await tenantStorage.run({ tenantId: 'identity' }, async () =>
    expect(getNativeTenantId()).toBe('identity'),
  );
});

test('explicit absent engine-neutral policy returns exact absence, never null/OR/wildcard', () => {
  const scope = { kind: 'absent' } as const;
  expect(tenantFilter(scope)).toEqual({ tenantId: { $exists: false } });
  expect(tenantWritePredicate(scope, false, undefined)).toEqual({ tenantId: { $exists: false } });
  for (const tenantId of [null, '', 'identity']) {
    expect(() => stampTenantOnDocument(scope, { tenantId })).toThrow();
    expect(() => scopeReplacement(scope, { tenantId })).toThrow();
    expect(() => tenantWritePredicate(scope, false, tenantId)).toThrow();
  }
  const doc = { name: 'native' };
  stampTenantOnDocument(scope, doc);
  expect(doc).toEqual({ name: 'native' });
  expect(scopeReplacement(scope, { name: 'native' }).replacement).toEqual({ name: 'native' });
  expect(() => sanitizeTenantMutation(scope, { $rename: { name: 'tenantId' } }, 'strip')).toThrow();
});

test('strict mode accepts explicit native absence but still refuses an unspecified identity context', async () => {
  const previous = process.env.TENANT_ISOLATION_STRICT;
  process.env.TENANT_ISOLATION_STRICT = 'true';
  resetTenantStrictCache();
  try {
    await tenantStorage.run({ nativeDataScope: { kind: 'absent' } }, async () => {
      expect(resolveTenantScope('read', 'native')).toEqual({ kind: 'absent' });
      expect(() => resolveTenantScope('read')).toThrow();
    });
    await tenantStorage.run(
      { tenantId: SYSTEM_TENANT_ID, nativeDataScope: { kind: 'absent' } },
      async () => expect(resolveTenantScope('read', 'native')).toEqual({ kind: 'system' }),
    );
  } finally {
    if (previous === undefined) delete process.env.TENANT_ISOLATION_STRICT;
    else process.env.TENANT_ISOLATION_STRICT = previous;
    resetTenantStrictCache();
  }
});
