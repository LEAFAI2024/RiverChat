import { createHash, randomUUID } from 'node:crypto';
import type { NativeDataScope } from '@librechat/data-schemas';
import type { SqlConnection, SqlPool } from './types';
import { FoundationError } from './types';

export type { NativeDataScope } from '@librechat/data-schemas';

/** Values projected from the current, server-loaded native User and runtime tenant config. */
export interface NativeScopePrincipal {
  readonly businessTenantId: string;
  readonly nativeUserId: string;
  readonly provider?: string | null;
  readonly idOnTheSource?: string | null;
  readonly createdAt?: Date | string;
  /** Compared with the verified identity tenant when present; never used as the data-scope fallback. */
  readonly tenantId?: string | null;
}

export interface NativeScopeIdentity {
  readonly identityTenantId: string;
  readonly riverUserId: string;
  readonly leafUserId: string;
}

export type NativeScopeRegistrationSource = 'newly-provisioned' | 'existing-named';

export interface NativeScopeRegistrationResult {
  readonly scope: { readonly kind: 'tenant'; readonly tenantId: string };
  readonly revision: number;
}

export type NativeScopeLookup =
  | { readonly state: 'unregistered' }
  | { readonly state: 'pending-identity' }
  | { readonly state: 'registered'; readonly scope: NativeDataScope };

interface NativeScopeBindingRow {
  business_tenant_id: string;
  identity_tenant_id: string;
  river_user_id: string;
  leaf_user_id: string;
  native_user_id: string;
  provider: string;
  id_on_the_source: string;
  native_user_created_at: Date | string;
  native_user_tenant_present: boolean;
  native_user_tenant_id: string | null;
  scope_kind: 'tenant' | 'absent';
  scope_tenant_id: string | null;
  registration_source: 'verified_login' | 'reviewed_legacy';
  source_digest: string;
  source_user_proof_sha256: string | null;
  receipt_sha256: string | null;
  reviewed_by_user_id: string | null;
  imported_by_user_id: string | null;
  reviewed_at: Date | null;
  revision: number;
}

interface NativeScopeReadRow extends Omit<NativeScopeBindingRow, 'native_user_id'> {
  native_user_id: string | null;
  identity_leaf_user_id: string | null;
  login_leaf_user_id: string | null;
  history_present: boolean;
}

const nativeUserIdPattern = /^[a-f0-9]{24}$/;

function fail(code: string): never {
  throw new FoundationError(code);
}

function canonicalTimestamp(value: Date | string | undefined): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string') {
    const date = new Date(value);
    if (Number.isFinite(date.getTime()) && date.toISOString() === value) return value;
  }
  return fail('NATIVE_SCOPE_INVALID_PRINCIPAL');
}

function exactText(value: unknown, error = 'NATIVE_SCOPE_INVALID_PRINCIPAL'): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.includes('\0')
  ) {
    return fail(error);
  }
  return value;
}

function scopeFromRow(
  row: Pick<NativeScopeBindingRow, 'scope_kind' | 'scope_tenant_id'>,
): NativeDataScope {
  if (row.scope_kind === 'absent' && row.scope_tenant_id === null) {
    return Object.freeze({ kind: 'absent' });
  }
  if (row.scope_kind === 'tenant' && typeof row.scope_tenant_id === 'string') {
    return Object.freeze({ kind: 'tenant', tenantId: exactText(row.scope_tenant_id) });
  }
  return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
}

function pgErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = error.code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function capturedPrincipal(input: NativeScopePrincipal): {
  businessTenantId: string;
  nativeUserId: string;
  provider: 'leaf';
  idOnTheSource: string;
  createdAt: string;
  hasTenantId: boolean;
  tenantId?: string;
} {
  if (!input || typeof input !== 'object') return fail('NATIVE_SCOPE_INVALID_PRINCIPAL');
  const businessTenantId = exactText(input.businessTenantId);
  if (typeof input.nativeUserId !== 'string' || !nativeUserIdPattern.test(input.nativeUserId)) {
    return fail('NATIVE_SCOPE_INVALID_PRINCIPAL');
  }
  if (input.provider !== 'leaf') return fail('NATIVE_SCOPE_INVALID_PRINCIPAL');
  const idOnTheSource = exactText(input.idOnTheSource);
  const hasTenantId = Object.prototype.hasOwnProperty.call(input, 'tenantId');
  let tenantId: string | undefined;
  if (hasTenantId) {
    tenantId = exactText(input.tenantId, 'NATIVE_SCOPE_IDENTITY_MISMATCH');
  }
  return Object.freeze({
    businessTenantId,
    nativeUserId: input.nativeUserId,
    provider: 'leaf',
    idOnTheSource,
    createdAt: canonicalTimestamp(input.createdAt),
    hasTenantId,
    ...(hasTenantId ? { tenantId } : {}),
  });
}

function capturedIdentity(input: NativeScopeIdentity): NativeScopeIdentity {
  if (!input || typeof input !== 'object') return fail('NATIVE_SCOPE_INVALID_PRINCIPAL');
  return Object.freeze({
    identityTenantId: exactText(input.identityTenantId),
    riverUserId: exactText(input.riverUserId),
    leafUserId: exactText(input.leafUserId),
  });
}

function sourceDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function newlyProvisionedNativeScopeDigest(input: {
  businessTenantId: string;
  identity: NativeScopeIdentity;
  principal: Omit<NativeScopePrincipal, 'businessTenantId'>;
}): string {
  const principal = capturedPrincipal({
    ...input.principal,
    businessTenantId: input.businessTenantId,
  });
  const identity = capturedIdentity(input.identity);
  if (
    principal.nativeUserId !== identity.riverUserId ||
    principal.idOnTheSource !== identity.leafUserId ||
    !principal.hasTenantId ||
    principal.tenantId !== identity.identityTenantId
  ) {
    return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
  }
  return sourceDigest({
    businessTenantId: principal.businessTenantId,
    identityTenantId: identity.identityTenantId,
    riverUserId: identity.riverUserId,
    leafUserId: identity.leafUserId,
    nativeUserId: principal.nativeUserId,
    provider: principal.provider,
    idOnTheSource: principal.idOnTheSource,
    createdAt: principal.createdAt,
    nativeTenantPresent: principal.hasTenantId,
    nativeTenantId: principal.tenantId ?? null,
    scope: { kind: 'tenant', tenantId: identity.identityTenantId },
    registration: 'newly-provisioned',
  });
}

/**
 * PostgreSQL is the canonical native-content namespace registry. This store is deliberately
 * separate from request identity resolution: the reader joins its row to the verified Foundation
 * identity and Login Bridge binding before returning a native scope.
 */
export class LeafNativeScopeStore {
  constructor(private readonly pool: SqlPool) {}

  /**
   * Resolves only a persisted scope for the exact current native principal. The current native
   * tenant field is checked against the verified identity tenant when present, but never selects
   * the native content scope. No row means no registered authorization and returns undefined.
   */
  async resolveRegisteredNamespace(
    input: NativeScopePrincipal,
    client?: SqlConnection,
  ): Promise<NativeDataScope | undefined> {
    const result = await this.lookupRegisteredNamespace(input, client);
    return result.state === 'registered' ? result.scope : undefined;
  }

  async lookupRegisteredNamespace(
    input: NativeScopePrincipal,
    client?: SqlConnection,
  ): Promise<NativeScopeLookup> {
    const principal = capturedPrincipal(input);
    const connection = client ?? (await this.pool.connect());
    try {
      const result = await connection.query<NativeScopeReadRow>(
        `SELECT b.*,
                i.leaf_user_id AS identity_leaf_user_id,
                lb.leaf_user_id AS login_leaf_user_id,
                EXISTS (SELECT 1 FROM leaf_foundation.native_scope_events e
                  WHERE e.business_tenant_id=$1 AND e.native_user_id=$2) AS history_present
         FROM (SELECT 1) AS anchor
         LEFT JOIN leaf_foundation.native_scope_bindings b
           ON b.business_tenant_id=$1 AND b.native_user_id=$2
         LEFT JOIN leaf_foundation.identities i
           ON i.tenant_id=b.identity_tenant_id AND i.river_user_id=b.river_user_id
         LEFT JOIN leaf_foundation.login_bindings lb
           ON lb.tenant_id=b.identity_tenant_id AND lb.river_user_id=b.river_user_id
         `,
        [principal.businessTenantId, principal.nativeUserId],
      );
      if (result.rows.length !== 1) return fail('NATIVE_SCOPE_CONFLICT');
      const row = result.rows[0];
      if (row.native_user_id === null) {
        if (row.history_present !== false) return fail('NATIVE_SCOPE_UNREGISTERED');
        return Object.freeze({ state: 'unregistered' });
      }
      if (
        row.native_user_id !== row.river_user_id ||
        principal.nativeUserId !== row.river_user_id ||
        row.provider !== principal.provider ||
        row.id_on_the_source !== row.leaf_user_id ||
        row.id_on_the_source !== principal.idOnTheSource ||
        canonicalTimestamp(row.native_user_created_at) !== principal.createdAt
      ) {
        return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
      }
      if (row.identity_leaf_user_id === null || row.login_leaf_user_id === null)
        return Object.freeze({ state: 'pending-identity' });
      if (
        row.identity_leaf_user_id !== row.leaf_user_id ||
        row.login_leaf_user_id !== row.leaf_user_id
      ) {
        return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
      }
      if (principal.hasTenantId && principal.tenantId !== row.identity_tenant_id) {
        return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
      }
      return Object.freeze({ state: 'registered', scope: scopeFromRow(row) });
    } finally {
      if (!client) connection.release();
    }
  }

  /** Lock and revalidate the registered scope inside a caller's publication transaction. */
  async lockRegisteredNamespace(
    input: NativeScopePrincipal,
    expected: NativeDataScope,
    client: SqlConnection,
  ): Promise<void> {
    const principal = capturedPrincipal(input);
    const locked = await client.query(
      `SELECT 1 FROM leaf_foundation.native_scope_bindings
       WHERE business_tenant_id=$1 AND native_user_id=$2 FOR SHARE`,
      [principal.businessTenantId, principal.nativeUserId],
    );
    if (locked.rows.length !== 1) return fail('NATIVE_SCOPE_UNREGISTERED');
    const current = await this.lookupRegisteredNamespace(input, client);
    if (
      current.state !== 'registered' ||
      current.scope.kind !== expected.kind ||
      (current.scope.kind === 'tenant' &&
        (expected.kind !== 'tenant' || current.scope.tenantId !== expected.tenantId))
    )
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
  }

  /**
   * Confirms that a just-provisioned login may retry bindSession after its scope row committed
   * but the first identity write failed. This is a read-only provisioning assertion, not the JWT
   * reader: an identity row may be absent, while any present mismatch or missing scope is denied.
   */
  async assertRegisteredLoginScope(
    input: {
      businessTenantId: string;
      identity: NativeScopeIdentity;
      principal: Omit<NativeScopePrincipal, 'businessTenantId'>;
    },
    client?: SqlConnection,
  ): Promise<void> {
    const principal = capturedPrincipal({
      ...input.principal,
      businessTenantId: input.businessTenantId,
    });
    const identity = capturedIdentity(input.identity);
    if (
      principal.nativeUserId !== identity.riverUserId ||
      principal.idOnTheSource !== identity.leafUserId ||
      (principal.hasTenantId && principal.tenantId !== identity.identityTenantId)
    ) {
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
    }

    const connection = client ?? (await this.pool.connect());
    let transactionOpen = false;
    try {
      if (!client) {
        await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        transactionOpen = true;
      } else {
        // The caller owns the transaction; serialize with scope writers before checking provenance.
        await this.lock(connection, principal, identity);
      }
      const loginBinding = await connection.query<{ leaf_user_id: string }>(
        `SELECT leaf_user_id FROM leaf_foundation.login_bindings
         WHERE tenant_id=$1 AND river_user_id=$2${client ? ' FOR KEY SHARE' : ''}`,
        [identity.identityTenantId, identity.riverUserId],
      );
      if (
        loginBinding.rows.length !== 1 ||
        loginBinding.rows[0].leaf_user_id !== identity.leafUserId
      ) {
        return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
      }

      const identityRows = await connection.query<{ leaf_user_id: string }>(
        `SELECT leaf_user_id FROM leaf_foundation.identities
         WHERE tenant_id=$1 AND river_user_id=$2${client ? ' FOR KEY SHARE' : ''}`,
        [identity.identityTenantId, identity.riverUserId],
      );
      if (
        identityRows.rows.length > 1 ||
        (identityRows.rows.length === 1 &&
          identityRows.rows[0].leaf_user_id !== identity.leafUserId)
      ) {
        return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
      }

      const registered = await connection.query<NativeScopeBindingRow>(
        `SELECT * FROM leaf_foundation.native_scope_bindings
         WHERE business_tenant_id=$1 AND native_user_id=$2${client ? ' FOR SHARE' : ''}`,
        [principal.businessTenantId, principal.nativeUserId],
      );
      if (registered.rows.length !== 1) {
        return fail(
          registered.rows.length === 0 ? 'NATIVE_SCOPE_UNREGISTERED' : 'NATIVE_SCOPE_CONFLICT',
        );
      }
      if (!this.samePrincipal(registered.rows[0], principal, identity)) {
        return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
      }
      const row = registered.rows[0];
      if (
        row.registration_source !== 'verified_login' ||
        row.revision !== 1 ||
        row.scope_kind !== 'tenant' ||
        row.scope_tenant_id !== identity.identityTenantId ||
        (row.native_user_tenant_present
          ? row.native_user_tenant_id !== identity.identityTenantId || !principal.hasTenantId
          : row.native_user_tenant_id !== null)
      ) {
        return fail('NATIVE_SCOPE_UNREGISTERED');
      }
      // Reconstruct the exact original tenant presence, not the current User value: a
      // successful binder may have stamped the identity tenant after scope registration.
      const expectedExistingDigest = sourceDigest({
        businessTenantId: principal.businessTenantId,
        identityTenantId: identity.identityTenantId,
        riverUserId: identity.riverUserId,
        leafUserId: identity.leafUserId,
        nativeUserId: principal.nativeUserId,
        provider: principal.provider,
        idOnTheSource: principal.idOnTheSource,
        createdAt: principal.createdAt,
        nativeTenantPresent: row.native_user_tenant_present,
        nativeTenantId: row.native_user_tenant_id,
        scope: { kind: 'tenant', tenantId: identity.identityTenantId },
        registration: 'existing-named',
      });
      const expectedNewDigest =
        row.native_user_tenant_present && principal.hasTenantId
          ? newlyProvisionedNativeScopeDigest({
              businessTenantId: principal.businessTenantId,
              identity,
              principal: input.principal,
            })
          : undefined;
      if (row.source_digest !== expectedExistingDigest && row.source_digest !== expectedNewDigest) {
        return fail('NATIVE_SCOPE_UNREGISTERED');
      }
      const creationEvent = await connection.query<{ event_id: string }>(
        `SELECT event_id FROM leaf_foundation.native_scope_events
         WHERE business_tenant_id=$1 AND native_user_id=$2 AND revision=1
           AND identity_tenant_id=$3 AND river_user_id=$4 AND leaf_user_id=$5
           AND registration_source='verified_login' AND source_digest=$6
           AND scope_kind='tenant' AND scope_tenant_id=$3
           AND native_user_tenant_present=$7 AND native_user_tenant_id IS NOT DISTINCT FROM $8
           AND previous_scope_kind IS NULL AND previous_scope_tenant_id IS NULL`,
        [
          principal.businessTenantId,
          principal.nativeUserId,
          identity.identityTenantId,
          identity.riverUserId,
          identity.leafUserId,
          row.source_digest,
          row.native_user_tenant_present,
          row.native_user_tenant_id,
        ],
      );
      if (creationEvent.rows.length !== 1) return fail('NATIVE_SCOPE_UNREGISTERED');
      if (!client) {
        await connection.query('COMMIT');
        transactionOpen = false;
      }
    } catch (error) {
      if (transactionOpen) {
        try {
          await connection.query('ROLLBACK');
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'NATIVE_SCOPE_ASSERT_ROLLBACK_FAILED');
        }
      }
      throw error;
    } finally {
      if (!client) connection.release();
    }
  }

  /**
   * Persists a named namespace from an authenticated Login Bridge identity before its subsequent
   * Foundation bindSession call. The login binding must already exist. A new user may have no
   * identities row yet; the middleware reader will remain closed until bindSession creates it.
   * A supplied client must already be in a transaction owned by the verified login caller.
   */
  async registerVerifiedLoginScope(
    input: {
      businessTenantId: string;
      identity: NativeScopeIdentity;
      principal: Omit<NativeScopePrincipal, 'businessTenantId'>;
      registration: NativeScopeRegistrationSource;
    },
    client?: SqlConnection,
  ): Promise<NativeScopeRegistrationResult> {
    const principal = capturedPrincipal({
      ...input.principal,
      businessTenantId: input.businessTenantId,
    });
    const identity = capturedIdentity(input.identity);
    if (
      principal.nativeUserId !== identity.riverUserId ||
      principal.idOnTheSource !== identity.leafUserId
    ) {
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
    }
    if (
      (input.registration === 'newly-provisioned' && !principal.hasTenantId) ||
      (principal.hasTenantId && principal.tenantId !== identity.identityTenantId)
    ) {
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
    }
    if (input.registration !== 'newly-provisioned' && input.registration !== 'existing-named') {
      return fail('NATIVE_SCOPE_INVALID_PRINCIPAL');
    }

    const scope: NativeDataScope = Object.freeze({
      kind: 'tenant',
      tenantId: identity.identityTenantId,
    });
    const provenanceDigest =
      input.registration === 'newly-provisioned'
        ? newlyProvisionedNativeScopeDigest({
            businessTenantId: input.businessTenantId,
            identity,
            principal: input.principal,
          })
        : sourceDigest({
            businessTenantId: principal.businessTenantId,
            identityTenantId: identity.identityTenantId,
            riverUserId: identity.riverUserId,
            leafUserId: identity.leafUserId,
            nativeUserId: principal.nativeUserId,
            provider: principal.provider,
            idOnTheSource: principal.idOnTheSource,
            createdAt: principal.createdAt,
            nativeTenantPresent: principal.hasTenantId,
            nativeTenantId: principal.tenantId ?? null,
            scope,
            registration: input.registration,
          });

    const register = async (connection: SqlConnection): Promise<NativeScopeRegistrationResult> => {
      await this.lock(connection, principal, identity);
      await this.verifyLoginBinding(connection, identity, false);
      const current = await this.currentBinding(connection, principal);
      if (current) {
        if (
          this.samePrincipal(current, principal, identity) &&
          current.scope_kind === 'tenant' &&
          current.scope_tenant_id === scope.tenantId
        ) {
          return Object.freeze({ scope, revision: current.revision });
        }
        return fail('NATIVE_SCOPE_CONFLICT');
      }
      const history = await connection.query(
        `SELECT 1 FROM leaf_foundation.native_scope_events
         WHERE business_tenant_id=$1 AND native_user_id=$2 LIMIT 1`,
        [principal.businessTenantId, principal.nativeUserId],
      );
      if (history.rows.length !== 0) return fail('NATIVE_SCOPE_CONFLICT');
      await connection.query(
        `INSERT INTO leaf_foundation.native_scope_bindings
          (business_tenant_id,identity_tenant_id,river_user_id,leaf_user_id,native_user_id,
           provider,id_on_the_source,native_user_created_at,native_user_tenant_present,
           native_user_tenant_id,scope_kind,scope_tenant_id,
           registration_source,source_digest,revision)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'tenant',$11,'verified_login',$12,1)`,
        [
          principal.businessTenantId,
          identity.identityTenantId,
          identity.riverUserId,
          identity.leafUserId,
          principal.nativeUserId,
          principal.provider,
          principal.idOnTheSource,
          principal.createdAt,
          principal.hasTenantId,
          principal.tenantId ?? null,
          scope.tenantId,
          provenanceDigest,
        ],
      );
      await this.insertEvent(connection, {
        principal,
        identity,
        revision: 1,
        previousScope: null,
        scope,
        source: 'verified_login',
        sourceDigest: provenanceDigest,
      });
      return Object.freeze({ scope, revision: 1 });
    };
    if (!client) return this.transaction(register);
    try {
      return await register(client);
    } catch (error) {
      if (pgErrorCode(error) === '23505') return fail('NATIVE_SCOPE_CONFLICT');
      throw error;
    }
  }

  private async transaction<T>(run: (connection: SqlConnection) => Promise<T>): Promise<T> {
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      const result = await run(connection);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      if (pgErrorCode(error) === '23505') return fail('NATIVE_SCOPE_CONFLICT');
      throw error;
    } finally {
      connection.release();
    }
  }

  private async lock(
    connection: SqlConnection,
    principal: ReturnType<typeof capturedPrincipal>,
    identity: NativeScopeIdentity,
  ): Promise<void> {
    const keys = [
      JSON.stringify(['leaf-native-scope', principal.businessTenantId, principal.nativeUserId]),
      JSON.stringify([
        'leaf-native-scope-source',
        principal.businessTenantId,
        principal.provider,
        principal.idOnTheSource,
      ]),
      JSON.stringify([
        'leaf-native-scope-owner',
        principal.businessTenantId,
        identity.identityTenantId,
        identity.riverUserId,
      ]),
    ].sort();
    for (const key of keys) {
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    }
  }

  private async verifyLoginBinding(
    connection: SqlConnection,
    identity: NativeScopeIdentity,
    requireIdentityRow: boolean,
  ): Promise<void> {
    const binding = await connection.query<{ leaf_user_id: string }>(
      `SELECT leaf_user_id FROM leaf_foundation.login_bindings
       WHERE tenant_id=$1 AND river_user_id=$2 FOR KEY SHARE`,
      [identity.identityTenantId, identity.riverUserId],
    );
    if (binding.rows.length !== 1 || binding.rows[0].leaf_user_id !== identity.leafUserId) {
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
    }
    const existingIdentity = await connection.query<{ leaf_user_id: string }>(
      `SELECT leaf_user_id FROM leaf_foundation.identities
       WHERE tenant_id=$1 AND river_user_id=$2 FOR KEY SHARE`,
      [identity.identityTenantId, identity.riverUserId],
    );
    if (
      existingIdentity.rows.length > 1 ||
      (requireIdentityRow && existingIdentity.rows.length !== 1)
    ) {
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
    }
    if (
      existingIdentity.rows.length === 1 &&
      existingIdentity.rows[0].leaf_user_id !== identity.leafUserId
    ) {
      return fail('NATIVE_SCOPE_IDENTITY_MISMATCH');
    }
  }

  private async currentBinding(
    connection: SqlConnection,
    principal: ReturnType<typeof capturedPrincipal>,
  ): Promise<NativeScopeBindingRow | undefined> {
    const result = await connection.query<NativeScopeBindingRow>(
      `SELECT * FROM leaf_foundation.native_scope_bindings
       WHERE business_tenant_id=$1 AND native_user_id=$2 FOR UPDATE`,
      [principal.businessTenantId, principal.nativeUserId],
    );
    if (result.rows.length > 1) return fail('NATIVE_SCOPE_CONFLICT');
    return result.rows[0];
  }

  private samePrincipal(
    row: NativeScopeBindingRow,
    principal: ReturnType<typeof capturedPrincipal>,
    identity: NativeScopeIdentity,
  ): boolean {
    return (
      row.business_tenant_id === principal.businessTenantId &&
      row.identity_tenant_id === identity.identityTenantId &&
      row.river_user_id === identity.riverUserId &&
      row.leaf_user_id === identity.leafUserId &&
      row.native_user_id === principal.nativeUserId &&
      row.provider === principal.provider &&
      row.id_on_the_source === principal.idOnTheSource &&
      canonicalTimestamp(row.native_user_created_at) === principal.createdAt
    );
  }

  private async insertEvent(
    connection: SqlConnection,
    input: {
      principal: ReturnType<typeof capturedPrincipal>;
      identity: NativeScopeIdentity;
      revision: number;
      previousScope: NativeDataScope | null;
      scope: NativeDataScope;
      source: 'verified_login' | 'reviewed_legacy';
      sourceDigest: string;
      sourceUserProofSha256?: string;
      receiptSha256?: string;
      reviewedByUserId?: string;
      importedByUserId?: string;
    },
  ): Promise<void> {
    await connection.query(
      `INSERT INTO leaf_foundation.native_scope_events
        (event_id,business_tenant_id,identity_tenant_id,river_user_id,leaf_user_id,native_user_id,
         revision,previous_scope_kind,previous_scope_tenant_id,scope_kind,scope_tenant_id,
         native_user_tenant_present,native_user_tenant_id,registration_source,source_digest,
         source_user_proof_sha256,receipt_sha256,
         reviewed_by_user_id,imported_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [
        randomUUID(),
        input.principal.businessTenantId,
        input.identity.identityTenantId,
        input.identity.riverUserId,
        input.identity.leafUserId,
        input.principal.nativeUserId,
        input.revision,
        input.previousScope?.kind ?? null,
        input.previousScope?.kind === 'tenant' ? input.previousScope.tenantId : null,
        input.scope.kind,
        input.scope.kind === 'tenant' ? input.scope.tenantId : null,
        input.principal.hasTenantId,
        input.principal.tenantId ?? null,
        input.source,
        input.sourceDigest,
        input.sourceUserProofSha256 ?? null,
        input.receiptSha256 ?? null,
        input.reviewedByUserId ?? null,
        input.importedByUserId ?? null,
      ],
    );
  }
}
