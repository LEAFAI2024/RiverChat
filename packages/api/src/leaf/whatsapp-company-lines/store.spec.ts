import type { Pool } from 'pg';
import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import type { VerifiedPhoneIdentityEvidence } from './types';
import { WhatsAppCompanyLineStore } from './store';

const acceptsApplicationPool: (pool: Pool) => WhatsAppCompanyLineStore = (pool) =>
  new WhatsAppCompanyLineStore(pool);
void acceptsApplicationPool;

interface QueryCall {
  readonly sql: string;
  readonly values?: unknown[];
}

type QueryHandler = (sql: string, values?: unknown[]) => PostgresQueryResult<object>;

class ScriptedPool implements PostgresPool {
  readonly calls: QueryCall[] = [];
  readonly released: boolean[] = [];
  handler: QueryHandler = () => ({ rows: [], rowCount: 0 });
  failureSql: string | undefined;
  failure: Error | undefined;
  rollbackFailure: Error | undefined;

  async connect() {
    return {
      query: async <Row extends object = object>(sql: string, values?: unknown[]) => {
        this.calls.push({ sql, values });
        if (sql === this.failureSql && this.failure) throw this.failure;
        if (sql === 'ROLLBACK' && this.rollbackFailure) throw this.rollbackFailure;
        return this.handler(sql, values) as PostgresQueryResult<Row>;
      },
      release: (error?: Error | boolean) => {
        this.released.push(error === undefined ? false : Boolean(error));
      },
    };
  }
}

const tenantId = 'company-line-store-test';
const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const staffProfileId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const auditId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const timestamp = '2026-10-12T00:00:00.000Z';
const evidence: VerifiedPhoneIdentityEvidence = {
  verificationStatus: 'verified',
  tenantId,
  lineId,
  identityGeneration: 1,
  providerAccountReference: 'provider-account-reference',
  observedPhoneNumber: '+12025550123',
  observedAt: timestamp,
  sourceKind: 'authenticated-provider-session',
  sourceReference: 'provider-session:account-1',
  verifiedAt: timestamp,
  verifiedByUserId: 'admin-user',
  verificationReference: 'verification-operation-1',
};

function rows<Row extends object>(items: Row[], rowCount = items.length): PostgresQueryResult<Row> {
  return { rows: items, rowCount };
}

function currentLineRow(lifecycle = 'pending_verification') {
  return {
    generation: 1,
    lifecycle,
    e164_phone_number: lifecycle === 'pending_verification' ? null : evidence.observedPhoneNumber,
    provider_account_reference:
      lifecycle === 'pending_verification' ? null : evidence.providerAccountReference,
    evidence_source_kind: lifecycle === 'pending_verification' ? null : evidence.sourceKind,
    evidence_source_reference:
      lifecycle === 'pending_verification' ? null : evidence.sourceReference,
    identity_observed_at: lifecycle === 'pending_verification' ? null : evidence.observedAt,
    verified_at: lifecycle === 'pending_verification' ? null : timestamp,
    verified_by_user_id: lifecycle === 'pending_verification' ? null : evidence.verifiedByUserId,
    verification_reference:
      lifecycle === 'pending_verification' ? null : evidence.verificationReference,
  };
}

describe('WhatsApp company-line PostgreSQL store', () => {
  test('stores append-only administrator intent in the trusted tenant scope', async () => {
    const pool = new ScriptedPool();
    pool.handler = () => rows([], 1);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.recordAdminAuditEvent({
        tenantId,
        auditId,
        action: 'line.create_pending',
        resourceId: lineId,
        changedByUserId: 'admin-user',
        reason: 'register company-owned line',
        occurredAt: timestamp,
      }),
    ).resolves.toBeUndefined();

    expect(pool.calls[0].values).toEqual([
      tenantId,
      auditId,
      'line.create_pending',
      lineId,
      'admin-user',
      'register company-owned line',
      timestamp,
    ]);
    expect(pool.calls[0].sql).toContain('admin_audit_events');
    expect(pool.calls[0].sql).toContain('ON CONFLICT (tenant_id,audit_id) DO NOTHING');
  });

  test('rejects duplicate administrator audit IDs rather than silently accepting them', async () => {
    const pool = new ScriptedPool();
    pool.handler = () => rows([], 0);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.recordAdminAuditEvent({
        tenantId,
        auditId,
        action: 'line.assign',
        resourceId: lineId,
        changedByUserId: 'admin-user',
        reason: 'assign company line',
        occurredAt: timestamp,
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_AUDIT_ID' });
  });

  test('creates the line and first pending generation atomically', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineStore(pool);

    const line = await store.createLine({
      tenantId,
      lineId,
      displayName: 'Facilities line',
      createdByUserId: 'admin-user',
    });

    expect(line).toMatchObject({ tenantId, lineId, identityGeneration: 1 });
    expect(pool.calls.map(({ sql }) => sql)).toEqual([
      'BEGIN',
      expect.stringContaining('INSERT INTO leaf_whatsapp_company.lines'),
      expect.stringContaining('INSERT INTO leaf_whatsapp_company.identity_generations'),
      'COMMIT',
    ]);
    expect(pool.calls[1].sql).toContain(
      '(tenant_id,line_id,display_name,created_by_user_id,number_type)',
    );
    expect(pool.calls[1].sql).toContain("VALUES ($1,$2,$3,$4,'company')");
    expect(pool.calls[1].values).toEqual([tenantId, lineId, 'Facilities line', 'admin-user']);
    expect(pool.released).toEqual([false]);
  });

  test('resolves only the current verified active generation for the exact tenant provider account', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
        return rows([
          {
            tenant_id: tenantId,
            line_id: lineId,
            ...currentLineRow('active'),
          },
        ]);
      return rows([]);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.resolveActiveProviderAccount(tenantId, evidence.providerAccountReference),
    ).resolves.toEqual({
      tenantId,
      lineId,
      identityGeneration: 1,
      providerAccountReference: evidence.providerAccountReference,
    });
    expect(pool.calls[0].values).toEqual([tenantId, evidence.providerAccountReference]);
    expect(pool.calls[0].sql).toContain("lifecycle='active'");
    expect(pool.calls[0].sql).toContain('LIMIT 2');
  });

  test('rejects a legacy active identity without verification evidence instead of inferring it', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
        return rows([
          {
            tenant_id: tenantId,
            line_id: lineId,
            ...currentLineRow('active'),
            identity_observed_at: null,
            verified_by_user_id: null,
            verification_reference: null,
          },
        ]);
      return rows([]);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.resolveActiveProviderAccount(tenantId, evidence.providerAccountReference),
    ).rejects.toMatchObject({ code: 'DATABASE_RECORD_INVALID' });
    expect(pool.calls).toHaveLength(1);
  });

  test('does not resolve disconnected, retired, or unverified provider identities', async () => {
    const pool = new ScriptedPool();
    pool.handler = () => rows([]);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.resolveActiveProviderAccount(tenantId, evidence.providerAccountReference),
    ).resolves.toBeNull();
  });

  test('lists direct registrations for a holder without requiring a Project assignment', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(store.listAssignedRegistrationLines(tenantId, 'holder-a')).resolves.toEqual([]);

    expect(pool.calls).toHaveLength(1);
    expect(pool.calls[0].values).toEqual([tenantId, 'holder-a']);
    expect(pool.calls[0].sql).toContain('number_user_assignments assignment');
    expect(pool.calls[0].sql).toContain(
      "g.lifecycle IN ('pending_verification','active','disconnected')",
    );
    expect(pool.calls[0].sql).toContain('offboarded_platform_users');
    expect(pool.calls[0].sql).not.toContain('leaf_whatsapp_company.project_lines');
  });

  test('reserves every registered provider account reference from personal fallback', async () => {
    const pool = new ScriptedPool();
    pool.handler = () => rows([{ provider_account_reference: 'private-provider-account' }]);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(store.listRegisteredProviderAccountReferences(tenantId)).resolves.toEqual([
      'private-provider-account',
    ]);
    expect(pool.calls[0].values).toEqual([tenantId]);
    expect(pool.calls[0].sql).toContain('identity_generations');
    expect(pool.calls[0].sql).toContain('line_enrollment_attempts');
    expect(pool.calls[0].sql).not.toContain("number_type='company'");
  });

  test('rolls line creation back and preserves the database error', async () => {
    const pool = new ScriptedPool();
    const failure = new Error('generation insert failed');
    pool.handler = (sql) => {
      if (sql.includes('identity_generations')) throw failure;
      return rows([]);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.createLine({ tenantId, lineId, createdByUserId: 'admin-user' }),
    ).rejects.toBe(failure);

    expect(pool.calls[0].sql).toBe('BEGIN');
    expect(pool.calls[1].sql).toContain('INSERT INTO leaf_whatsapp_company.lines');
    expect(pool.calls[2].sql).toContain('INSERT INTO leaf_whatsapp_company.identity_generations');
    expect(pool.calls[3].sql).toBe('ROLLBACK');
    expect(pool.calls.some(({ sql }) => sql === 'COMMIT')).toBe(false);
    expect(pool.released).toEqual([false]);
  });

  test('verifies a pending line only with correctly scoped evidence', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('SELECT line_id FROM leaf_whatsapp_company.lines'))
        return rows([{ line_id: lineId }]);
      if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
        return rows([currentLineRow()]);
      if (sql.startsWith('UPDATE leaf_whatsapp_company.identity_generations')) return rows([], 1);
      return rows([]);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    const verified = await store.verifyIdentity({ tenantId, lineId }, evidence);

    expect(verified).toMatchObject({ lifecycle: 'active', identityGeneration: 1 });
    expect(verified.phoneIdentity.e164PhoneNumber).toBe(evidence.observedPhoneNumber);
    const update = pool.calls.find(({ sql }) => sql.startsWith('UPDATE'));
    expect(update?.values).toEqual([
      tenantId,
      lineId,
      1,
      evidence.observedPhoneNumber,
      evidence.providerAccountReference,
      evidence.sourceKind,
      evidence.sourceReference,
      timestamp,
      timestamp,
      evidence.verifiedByUserId,
      evidence.verificationReference,
    ]);
  });

  test('does not write when identity evidence belongs to another tenant', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('SELECT line_id FROM leaf_whatsapp_company.lines'))
        return rows([{ line_id: lineId }]);
      if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
        return rows([currentLineRow()]);
      return rows([]);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.verifyIdentity({ tenantId, lineId }, { ...evidence, tenantId: 'different-tenant' }),
    ).rejects.toMatchObject({ code: 'IDENTITY_EVIDENCE_SCOPE_MISMATCH' });

    expect(pool.calls.some(({ sql }) => sql.startsWith('UPDATE'))).toBe(false);
    expect(pool.calls[pool.calls.length - 1].sql).toBe('ROLLBACK');
  });

  test('requires administrator-maintained staff provenance and writes an audit event', async () => {
    const pool = new ScriptedPool();
    pool.handler = () => rows([]);
    const store = new WhatsAppCompanyLineStore(pool);

    await store.saveStaffProfile({
      tenantId,
      staffProfileId,
      displayName: 'Facilities operator',
      platformUserId: null,
      status: 'active',
      auditId,
      changedByUserId: 'admin-user',
      reason: 'initial staff directory entry',
      occurredAt: timestamp,
      sourceReference: 'admin-form:request-1',
    });

    const insert = pool.calls.find(({ sql }) => sql.includes('staff_profile_events'));
    const staffMutationLock = pool.calls.findIndex(({ sql }) =>
      sql.includes(
        "pg_advisory_xact_lock(hashtext($1), hashtext('leaf.whatsapp-company.staff-profiles'))",
      ),
    );
    const profileMutation = pool.calls.findIndex(
      ({ sql }) =>
        sql.includes('staff_profiles') && (sql.startsWith('SELECT') || sql.startsWith('INSERT')),
    );
    expect(staffMutationLock).toBeGreaterThanOrEqual(0);
    expect(profileMutation).toBeGreaterThan(staffMutationLock);
    expect(insert?.values).toEqual([
      tenantId,
      staffProfileId,
      auditId,
      'admin-user',
      'initial staff directory entry',
      'admin-form:request-1',
      null,
      'Facilities operator',
      null,
      null,
      null,
      'active',
      timestamp,
    ]);
  });

  test('a profile cannot be linked after platform-user offboarding has been recorded', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) =>
      sql.includes('offboarded_platform_users')
        ? rows([{ platform_user_id: 'platform-user-to-delete' }])
        : rows([]);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.saveStaffProfile({
        tenantId,
        staffProfileId,
        displayName: 'Facilities operator',
        platformUserId: 'platform-user-to-delete',
        status: 'active',
        auditId,
        changedByUserId: 'admin-user',
        reason: 'stale assignment request',
        occurredAt: timestamp,
        sourceReference: 'admin-form:stale-request',
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_USER_OFFBOARDED' });

    expect(pool.calls.some(({ sql }) => sql.startsWith('INSERT INTO'))).toBe(false);
    expect(pool.calls.some(({ sql }) => sql.startsWith('UPDATE'))).toBe(false);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
  });

  test('deactivating staff atomically unassigns every currently assigned line', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('SELECT line_id FROM leaf_whatsapp_company.lines')) {
        return rows([{ line_id: lineId }]);
      }
      if (sql.includes('FROM leaf_whatsapp_company.staff_profiles')) {
        return rows([
          {
            tenant_id: tenantId,
            staff_profile_id: staffProfileId,
            display_name: 'Facilities operator',
            platform_user_id: null,
            status: 'active',
          },
        ]);
      }
      if (sql.includes('SELECT DISTINCT ON (line_id)')) {
        return rows([
          {
            line_id: lineId,
            sequence_number: '4',
            assigned_staff_profile_id: staffProfileId,
          },
        ]);
      }
      return rows([], 1);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    await store.saveStaffProfile({
      tenantId,
      staffProfileId,
      displayName: 'Facilities operator',
      platformUserId: null,
      status: 'inactive',
      auditId,
      changedByUserId: 'admin-user',
      reason: 'employee offboarding',
      occurredAt: timestamp,
      sourceReference: 'admin-form:offboarding',
    });

    const lineLocks = pool.calls.findIndex(({ sql }) =>
      sql.includes('ORDER BY line_id FOR UPDATE'),
    );
    const staffMutationLock = pool.calls.findIndex(({ sql }) =>
      sql.includes(
        "pg_advisory_xact_lock(hashtext($1), hashtext('leaf.whatsapp-company.staff-profiles'))",
      ),
    );
    const profileLock = pool.calls.findIndex(
      ({ sql }) => sql.includes('staff_profiles') && sql.includes('FOR UPDATE'),
    );
    expect(staffMutationLock).toBeGreaterThanOrEqual(0);
    expect(lineLocks).toBeGreaterThan(staffMutationLock);
    const assignmentRead = pool.calls.findIndex(({ sql }) =>
      sql.includes('SELECT DISTINCT ON (line_id)'),
    );
    const assignmentWrite = pool.calls.find(
      ({ sql }) => sql.startsWith('INSERT INTO') && sql.includes('line_assignment_events'),
    );
    expect(lineLocks).toBeGreaterThanOrEqual(0);
    expect(profileLock).toBeGreaterThan(lineLocks);
    expect(assignmentRead).toBeGreaterThan(profileLock);
    expect(assignmentWrite?.values).toEqual([
      tenantId,
      lineId,
      '5',
      expect.stringMatching(/^[\da-f-]{36}$/i),
      staffProfileId,
      'admin-user',
      'employee offboarding',
      timestamp,
    ]);
    expect(assignmentWrite?.sql).toContain('assigned_staff_profile_id,changed_by_user_id');
  });

  test('platform user offboarding deactivates matching profiles and unassigns their lines atomically', async () => {
    const platformUserId = 'platform-user-to-delete';
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('SELECT line_id FROM leaf_whatsapp_company.lines')) {
        return rows([{ line_id: lineId }]);
      }
      if (sql.includes('FROM leaf_whatsapp_company.staff_profiles')) {
        return rows([
          {
            tenant_id: tenantId,
            staff_profile_id: staffProfileId,
            display_name: 'Facilities operator',
            platform_user_id: platformUserId,
            status: 'active',
          },
        ]);
      }
      if (sql.includes('SELECT current.line_id')) {
        return rows([
          {
            line_id: lineId,
            sequence_number: '4',
            assigned_staff_profile_id: staffProfileId,
          },
        ]);
      }
      return rows([], 1);
    };
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.offboardPlatformUser({
        tenantId,
        platformUserId,
        changedByUserId: platformUserId,
        reason: 'Platform account deletion requested',
        occurredAt: timestamp,
      }),
    ).resolves.toEqual({ deactivatedProfiles: 1, unassignedLines: 1 });

    const lineLocks = pool.calls.findIndex(({ sql }) =>
      sql.includes('ORDER BY line_id FOR UPDATE'),
    );
    const staffMutationLock = pool.calls.findIndex(({ sql }) =>
      sql.includes(
        "pg_advisory_xact_lock(hashtext($1), hashtext('leaf.whatsapp-company.staff-profiles'))",
      ),
    );
    const offboardingFence = pool.calls.findIndex(({ sql }) =>
      sql.startsWith('INSERT INTO leaf_whatsapp_company.offboarded_platform_users'),
    );
    const profileLock = pool.calls.findIndex(
      ({ sql }) => sql.includes('staff_profiles') && sql.includes('FOR UPDATE'),
    );
    const assignmentRead = pool.calls.findIndex(({ sql }) =>
      sql.includes('SELECT current.line_id'),
    );
    expect(staffMutationLock).toBeGreaterThanOrEqual(0);
    expect(offboardingFence).toBeGreaterThan(staffMutationLock);
    expect(lineLocks).toBeGreaterThan(offboardingFence);
    expect(lineLocks).toBeGreaterThanOrEqual(0);
    expect(profileLock).toBeGreaterThan(lineLocks);
    expect(assignmentRead).toBeGreaterThan(profileLock);
    expect(
      pool.calls.find(({ sql }) => sql.startsWith('UPDATE') && sql.includes('staff_profiles'))
        ?.values,
    ).toEqual([tenantId, staffProfileId, timestamp]);
    expect(
      pool.calls.find(({ sql }) =>
        sql.includes('INSERT INTO leaf_whatsapp_company.staff_profile_events'),
      )?.values,
    ).toEqual([
      tenantId,
      staffProfileId,
      expect.stringMatching(/^[\da-f-]{36}$/i),
      platformUserId,
      'Platform account deletion requested',
      `platform-user-deletion:${platformUserId}`,
      'Facilities operator',
      platformUserId,
      timestamp,
    ]);
    expect(
      pool.calls.find(
        ({ sql }) => sql.startsWith('INSERT INTO') && sql.includes('line_assignment_events'),
      )?.values,
    ).toEqual([
      tenantId,
      lineId,
      '5',
      expect.stringMatching(/^[\da-f-]{36}$/i),
      staffProfileId,
      platformUserId,
      'Platform account deletion requested',
      timestamp,
    ]);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('COMMIT');
  });

  test('platform user offboarding makes no changes when no tenant profile matches', async () => {
    const pool = new ScriptedPool();
    pool.handler = () => rows([]);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.offboardPlatformUser({
        tenantId,
        platformUserId: 'platform-user-without-profile',
        changedByUserId: 'platform-user-without-profile',
        reason: 'Platform account deletion requested',
        occurredAt: timestamp,
      }),
    ).resolves.toEqual({ deactivatedProfiles: 0, unassignedLines: 0 });

    expect(pool.calls.some(({ sql }) => sql.startsWith('UPDATE'))).toBe(false);
    expect(
      pool.calls.some(({ sql }) =>
        sql.startsWith('INSERT INTO leaf_whatsapp_company.offboarded_platform_users'),
      ),
    ).toBe(true);
    expect(
      pool.calls.some(({ sql }) =>
        sql.startsWith('INSERT INTO leaf_whatsapp_company.staff_profile_events'),
      ),
    ).toBe(false);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('COMMIT');
  });

  test('platform user offboarding rolls back when an assignment audit write fails', async () => {
    const platformUserId = 'platform-user-to-delete';
    const pool = new ScriptedPool();
    pool.handler = (sql) => {
      if (sql.includes('FROM leaf_whatsapp_company.staff_profiles')) {
        return rows([
          {
            tenant_id: tenantId,
            staff_profile_id: staffProfileId,
            display_name: 'Facilities operator',
            platform_user_id: platformUserId,
            status: 'active',
          },
        ]);
      }
      if (sql.includes('SELECT current.line_id')) {
        return rows([
          {
            line_id: lineId,
            sequence_number: '4',
            assigned_staff_profile_id: staffProfileId,
          },
        ]);
      }
      return rows([], 1);
    };
    pool.failureSql = `INSERT INTO leaf_whatsapp_company.line_assignment_events
            (tenant_id,line_id,sequence_number,audit_id,previous_staff_profile_id,
              assigned_staff_profile_id,changed_by_user_id,reason,occurred_at)
            VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8)`;
    pool.failure = new Error('assignment append failed');
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(
      store.offboardPlatformUser({
        tenantId,
        platformUserId,
        changedByUserId: platformUserId,
        reason: 'Platform account deletion requested',
        occurredAt: timestamp,
      }),
    ).rejects.toThrow('assignment append failed');

    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
    expect(pool.calls.some(({ sql }) => sql === 'COMMIT')).toBe(false);
  });

  test.each(['active', 'pending_verification'])(
    'assignment writes an append-only event for a %s line',
    async (lifecycle) => {
      const pool = new ScriptedPool();
      pool.handler = (sql) => {
        if (sql.includes('SELECT line_id FROM leaf_whatsapp_company.lines'))
          return rows([{ line_id: lineId }]);
        if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
          return rows([currentLineRow(lifecycle)]);
        if (sql.includes('FROM leaf_whatsapp_company.line_assignment_events')) return rows([]);
        if (sql.includes('FROM leaf_whatsapp_company.staff_profiles'))
          return rows([
            {
              tenant_id: tenantId,
              staff_profile_id: staffProfileId,
              display_name: 'Facilities operator',
              platform_user_id: null,
              status: 'active',
            },
          ]);
        return rows([]);
      };
      const store = new WhatsAppCompanyLineStore(pool);

      const event = await store.assignLine({
        tenantId,
        lineId,
        assignedStaffProfileId: staffProfileId,
        auditId,
        changedByUserId: 'admin-user',
        reason: 'responsibility handover',
        occurredAt: timestamp,
      });

      expect(event).toMatchObject({
        tenantId,
        lineId,
        previousStaffProfileId: null,
        assignedStaffProfileId: staffProfileId,
      });
      const lineLock = pool.calls.find(({ sql }) => sql.includes('SELECT line_id FROM'));
      expect(lineLock?.sql).toContain('tenant_id=$1 AND line_id=$2 FOR UPDATE');
      const insert = pool.calls.find(
        ({ sql }) => sql.startsWith('INSERT INTO') && sql.includes('line_assignment_events'),
      );
      expect(insert?.values).toEqual([
        tenantId,
        lineId,
        1,
        auditId,
        null,
        staffProfileId,
        'admin-user',
        'responsibility handover',
        timestamp,
      ]);
    },
  );

  test('scopes line reads to both tenant and stable line identity', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(store.getLine(tenantId, lineId)).resolves.toBeNull();

    expect(pool.calls[0].sql).toContain('WHERE l.tenant_id=$1 AND l.line_id=$2');
    expect(pool.calls[0].values).toEqual([tenantId, lineId]);
  });

  test('lists requested lines within the tenant and skips empty access lists', async () => {
    const pool = new ScriptedPool();
    pool.handler = (sql) =>
      sql.includes('FROM leaf_whatsapp_company.lines')
        ? rows([
            {
              tenant_id: tenantId,
              line_id: lineId,
              display_name: 'Facilities line',
              created_by_user_id: 'admin-user',
              created_at: timestamp,
              ...currentLineRow(),
            },
          ])
        : rows([]);
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(store.listLinesByIds(tenantId, [lineId])).resolves.toMatchObject([
      { line: { tenantId, lineId, lifecycle: 'pending_verification' } },
    ]);
    expect(pool.calls[0].values).toEqual([tenantId, [lineId]]);
    expect(pool.calls[0].sql).toContain('l.line_id=ANY($2::uuid[])');

    pool.calls.length = 0;
    await expect(store.listLinesByIds(tenantId, [])).resolves.toEqual([]);
    expect(pool.calls).toEqual([]);
  });

  test('reuses a supplied client for visible-line reads without releasing the caller client', async () => {
    const pool = new ScriptedPool();
    const lineRow = {
      tenant_id: tenantId,
      line_id: lineId,
      display_name: 'Facilities line',
      created_by_user_id: 'admin-user',
      created_at: timestamp,
      ...currentLineRow('active'),
    };
    const query = jest.fn(async () => rows([lineRow]));
    const release = jest.fn();
    const client = { query, release } as unknown as PostgresClient;
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(store.listLines(tenantId, client)).resolves.toMatchObject([
      { line: { tenantId, lineId, lifecycle: 'active' } },
    ]);
    await expect(store.listLinesByIds(tenantId, [lineId], client)).resolves.toMatchObject([
      { line: { tenantId, lineId, lifecycle: 'active' } },
    ]);

    expect(query).toHaveBeenCalledTimes(2);
    expect(pool.calls).toEqual([]);
    expect(release).not.toHaveBeenCalled();
  });

  test('rejects invalid requested line IDs before querying', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineStore(pool);

    await expect(store.listLinesByIds(tenantId, ['not-a-uuid'])).rejects.toMatchObject({
      code: 'INVALID_LINE_ID',
    });
    expect(pool.calls).toEqual([]);
  });
});
