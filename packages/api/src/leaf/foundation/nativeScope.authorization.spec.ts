import { LeafNativeScopeStore } from './nativeScope';
import type { LegacyNativeScopeImportAuthorizationInput } from './nativeScope';
import type { SqlPool } from './types';

const identity = {
  identityTenantId: 'identity',
  riverUserId: 'a'.repeat(24),
  leafUserId: 'subject',
};
const principal = {
  nativeUserId: identity.riverUserId,
  provider: 'leaf',
  idOnTheSource: identity.leafUserId,
  createdAt: '2026-11-30T00:00:00.000Z',
  tenantId: identity.identityTenantId,
};
const base = {
  businessTenantId: 'business',
  identity,
  principal,
  scope: { kind: 'absent' as const },
  reviewedContentScope: { kind: 'absent' as const },
  sourceUserProofSha256: 'a'.repeat(64),
  receiptSha256: 'b'.repeat(64),
  reviewedByUserId: 'reviewer',
  importedByUserId: 'importer',
  reviewedAt: '2026-11-30T01:00:00.000Z',
  expectedRevision: null,
};

function fingerprint(value: LegacyNativeScopeImportAuthorizationInput): string {
  return JSON.stringify(value);
}

it('supplies the complete immutable plan, including scope, principal and CAS revision', async () => {
  const connect = jest.fn(async () => {
    throw new Error('unexpected DB access');
  });
  let captured: LegacyNativeScopeImportAuthorizationInput | undefined;
  const store = new LeafNativeScopeStore({ connect } as unknown as SqlPool, {
    authorizeLegacyImport: async (plan) => {
      captured = plan;
      expect(Object.isFrozen(plan)).toBe(true);
      expect(Object.isFrozen(plan.principal)).toBe(true);
      expect(Object.isFrozen(plan.identity)).toBe(true);
      expect(Object.isFrozen(plan.scope)).toBe(true);
      expect(Object.isFrozen(plan.reviewedContentScope)).toBe(true);
      return false;
    },
  });
  await expect(store.importReviewedLegacyScope(base)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_IMPORT_NOT_AUTHORIZED',
  });
  expect(captured).toMatchObject({
    principal,
    scope: base.scope,
    reviewedContentScope: base.reviewedContentScope,
    expectedRevision: null,
    reviewedAt: base.reviewedAt,
  });
  expect(connect).not.toHaveBeenCalled();
});

it.each(['scope', 'revision', 'principal'] as const)(
  'rejects %s changes even when proof and actors are unchanged',
  async (changed) => {
    let approved = '';
    const connect = jest.fn(async () => {
      throw new Error('DB_SENTINEL');
    });
    const store = new LeafNativeScopeStore({ connect } as unknown as SqlPool, {
      authorizeLegacyImport: async (plan) => fingerprint(plan) === approved,
    });
    const captureStore = new LeafNativeScopeStore({ connect } as unknown as SqlPool, {
      authorizeLegacyImport: async (plan) => {
        approved = fingerprint(plan);
        return false;
      },
    });
    await expect(captureStore.importReviewedLegacyScope(base)).rejects.toMatchObject({
      code: 'NATIVE_SCOPE_IMPORT_NOT_AUTHORIZED',
    });
    const modified =
      changed === 'scope'
        ? {
            ...base,
            scope: { kind: 'tenant' as const, tenantId: 'identity' },
            reviewedContentScope: { kind: 'tenant' as const, tenantId: 'identity' },
          }
        : changed === 'revision'
          ? { ...base, expectedRevision: 1 }
          : { ...base, principal: { ...principal, createdAt: '2026-11-29T00:00:00.000Z' } };
    await expect(store.importReviewedLegacyScope(modified)).rejects.toMatchObject({
      code: 'NATIVE_SCOPE_IMPORT_NOT_AUTHORIZED',
    });
    expect(connect).not.toHaveBeenCalled();
  },
);

it('captures the CAS value before awaiting authorization', async () => {
  const input = { ...base, expectedRevision: null as number | null };
  const query = jest.fn(async (sql: string) => {
    if (
      sql.includes('FROM leaf_foundation.login_bindings') ||
      sql.includes('FROM leaf_foundation.identities')
    )
      return { rows: [{ leaf_user_id: identity.leafUserId }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const connect = jest.fn(async () => ({ query, release: jest.fn() }));
  const store = new LeafNativeScopeStore({ connect } as unknown as SqlPool, {
    authorizeLegacyImport: async (plan) => {
      input.expectedRevision = 9;
      expect(plan.expectedRevision).toBeNull();
      return true;
    },
  });
  await expect(store.importReviewedLegacyScope(input)).resolves.toEqual({
    scope: { kind: 'absent' },
    revision: 1,
  });
  expect(
    query.mock.calls.some(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.native_scope_bindings'),
    ),
  ).toBe(true);
});

it('rolls back if a revision-fenced update affects no row', async () => {
  const current = {
    business_tenant_id: base.businessTenantId,
    identity_tenant_id: identity.identityTenantId,
    river_user_id: identity.riverUserId,
    leaf_user_id: identity.leafUserId,
    native_user_id: principal.nativeUserId,
    provider: principal.provider,
    id_on_the_source: principal.idOnTheSource,
    native_user_created_at: principal.createdAt,
    native_user_tenant_present: true,
    native_user_tenant_id: principal.tenantId,
    revision: 1,
    scope_kind: 'tenant',
    scope_tenant_id: identity.identityTenantId,
  };
  const query = jest.fn(async (sql: string) => {
    if (
      sql.includes('FROM leaf_foundation.login_bindings') ||
      sql.includes('FROM leaf_foundation.identities')
    )
      return { rows: [{ leaf_user_id: identity.leafUserId }], rowCount: 1 };
    if (sql.includes('FROM leaf_foundation.native_scope_bindings'))
      return { rows: [current], rowCount: 1 };
    if (sql.includes('UPDATE leaf_foundation.native_scope_bindings'))
      return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });
  const connect = jest.fn(async () => ({ query, release: jest.fn() }));
  const store = new LeafNativeScopeStore({ connect } as unknown as SqlPool, {
    authorizeLegacyImport: async () => true,
  });
  await expect(
    store.importReviewedLegacyScope({ ...base, expectedRevision: 1 }),
  ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_REVISION_CONFLICT' });
  expect(query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
  expect(
    query.mock.calls.some(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.native_scope_events'),
    ),
  ).toBe(false);
});

it('rejects non-boolean truthy authorizer responses', async () => {
  const connect = jest.fn(async () => {
    throw new Error('unexpected DB access');
  });
  const store = new LeafNativeScopeStore({ connect } as unknown as SqlPool, {
    authorizeLegacyImport: async () => ({ approved: true }) as unknown as boolean,
  });
  await expect(store.importReviewedLegacyScope(base)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_IMPORT_NOT_AUTHORIZED',
  });
  expect(connect).not.toHaveBeenCalled();
});
