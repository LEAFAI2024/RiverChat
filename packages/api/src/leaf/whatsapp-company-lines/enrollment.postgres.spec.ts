import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  WhatsAppEnrollmentStore,
  WhatsAppRegistryStore,
  assertCompanyEnrollmentEvidence,
} from '@librechat/data-schemas';
import type { VerifiedPhoneIdentityEvidence } from './types';
import { WhatsAppConnectionRegistry } from '../whatsapp/connectionRegistry';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { bootstrapSQL } from '../foundation/migration';
import { WhatsAppCompanyLineStore } from './store';

const connectionString = process.env.LEAF_WHATSAPP_ENROLLMENT_PG_URL;
const integration = connectionString ? describe : describe.skip;

integration('existing paired account confirmation in isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000 });
  const lines = new WhatsAppCompanyLineStore(pool);
  const enrollments = new WhatsAppEnrollmentStore(pool);
  const registry = new WhatsAppRegistryStore(pool);
  const phone = '+12025550123';
  const actor = 'synthetic-administrator';
  let tenantId: string;
  let lineId: string;
  let pendingAccountId: string;
  let pairedAccountId: string;
  let enrollmentAuditId: string;
  let confirmationAuditId: string;

  const evidence = (): VerifiedPhoneIdentityEvidence => ({
    verificationStatus: 'verified',
    tenantId,
    lineId,
    identityGeneration: 1,
    providerAccountReference: pairedAccountId,
    observedPhoneNumber: phone,
    sourceKind: 'wacli_auth_status_v0.20.0',
    sourceReference: 'synthetic-provider-observation',
    observedAt: '2026-10-24T00:00:00.000Z',
    verifiedAt: '2026-10-24T00:00:00.000Z',
    verifiedByUserId: actor,
    verificationReference: `admin:${confirmationAuditId}`,
  });
  const currentEnrollment = async () =>
    (
      await pool.query(
        'SELECT account_id,audit_id FROM leaf_whatsapp_company.line_enrollments WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, lineId],
      )
    ).rows;
  const confirm = (value = evidence()) => lines.verifyIdentity({ tenantId, lineId }, value);

  test('rejects enrollment when an unassignment commits while it waits for the line lock', async () => {
    const raceLineId = randomUUID();
    const raceAccountId = randomUUID();
    await lines.createLine({
      tenantId,
      lineId: raceLineId,
      createdByUserId: actor,
      displayName: 'Synthetic concurrent number',
    });
    await registry.assignNumberToUser({
      tenantId,
      lineId: raceLineId,
      userId: actor,
      expectedRevision: 0,
      auditId: randomUUID(),
      actorUserId: actor,
      reason: 'Synthetic concurrent registration holder',
    });

    const blocker = await pool.connect();
    let enrollment: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT line_id FROM leaf_whatsapp_company.lines WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE',
        [tenantId, raceLineId],
      );
      await blocker.query(
        `UPDATE leaf_whatsapp_company.number_user_assignments
         SET user_id=NULL,revision=revision+1 WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, raceLineId],
      );

      enrollment = enrollments.enroll({
        tenantId,
        lineId: raceLineId,
        accountId: raceAccountId,
        expectedAccountId: null,
        expectedPhoneNumber: phone,
        actorUserId: actor,
        auditId: randomUUID(),
        reason: 'Synthetic concurrent enrollment',
        label: 'Synthetic concurrent line',
        storePath: `/synthetic/${raceAccountId}`,
        timeZone: 'UTC',
      });
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const locks = await pool.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname=current_database() AND wait_event_type='Lock'
             AND query LIKE '%FOR UPDATE OF l,g%'`,
        );
        if (locks.rows.length > 0) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await blocker.query('COMMIT');
      await expect(enrollment).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });

      const persisted = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM leaf_whatsapp_company.line_enrollment_attempts
             WHERE tenant_id=$1 AND line_id=$2) AS attempts,
           (SELECT COUNT(*)::int FROM leaf_whatsapp_company.line_enrollments
             WHERE tenant_id=$1 AND line_id=$2) AS enrollments,
           (SELECT COUNT(*)::int FROM leaf_whatsapp.connections
             WHERE tenant_id=$1 AND account_id=$3) AS connections`,
        [tenantId, raceLineId, raceAccountId],
      );
      expect(persisted.rows[0]).toEqual({ attempts: 0, enrollments: 0, connections: 0 });
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      if (enrollment) await Promise.allSettled([enrollment]);
    }
  });

  beforeAll(async () => {
    if (!connectionString || new URL(connectionString).pathname !== '/wa_session_test')
      throw new Error('A dedicated wa_session_test database is required');
    await pool.query(bootstrapSQL);
    await bootstrapWhatsAppCompanyLineSchema(pool);
    await new WhatsAppConnectionRegistry(pool, tmpdir(), pool).bootstrap();
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    tenantId = randomUUID();
    lineId = randomUUID();
    pendingAccountId = randomUUID();
    pairedAccountId = randomUUID();
    enrollmentAuditId = randomUUID();
    confirmationAuditId = randomUUID();
    await lines.createLine({
      tenantId,
      lineId,
      createdByUserId: actor,
      displayName: 'Synthetic Number',
    });
    await registry.assignNumberToUser({
      tenantId,
      lineId,
      userId: actor,
      expectedRevision: 0,
      auditId: randomUUID(),
      actorUserId: actor,
      reason: 'Synthetic registration holder',
    });
    await enrollments.enroll({
      tenantId,
      lineId,
      accountId: pendingAccountId,
      expectedAccountId: null,
      expectedPhoneNumber: phone,
      actorUserId: actor,
      auditId: enrollmentAuditId,
      reason: 'Synthetic registration',
      label: 'Synthetic pending',
      storePath: `/synthetic/${pendingAccountId}`,
      timeZone: 'UTC',
    });
    await pool.query(
      `INSERT INTO leaf_whatsapp.connections
      (tenant_id,river_user_id,account_id,label,store_path,time_zone,registered,authenticated,phase,error_code)
      VALUES ($1,'synthetic-original-user',$2,'Synthetic paired',$3,'UTC',true,true,'failed','SYNTHETIC_PREVIOUS_ERROR')`,
      [tenantId, pairedAccountId, `/synthetic/${pairedAccountId}`],
    );
    await lines.recordAdminAuditEvent({
      tenantId,
      auditId: confirmationAuditId,
      action: 'line.confirm_identity',
      resourceId: lineId,
      changedByUserId: actor,
      reason: 'Synthetic existing account confirmation',
      occurredAt: '2026-10-24T00:00:00.000Z',
    });
  });

  test('reuses the paired account atomically while preserving both provider rows and prior attempts', async () => {
    const before = (
      await pool.query(
        'SELECT to_jsonb(c) AS record FROM leaf_whatsapp.connections c WHERE tenant_id=$1 ORDER BY account_id',
        [tenantId],
      )
    ).rows;
    const verified = await confirm();
    expect(verified.lifecycle).toBe('active');
    expect(verified.phoneIdentity.evidence.providerAccountReference).toBe(pairedAccountId);
    expect(await currentEnrollment()).toEqual([
      { account_id: pairedAccountId, audit_id: confirmationAuditId },
    ]);
    expect(
      (
        await pool.query(
          'SELECT account_id FROM leaf_whatsapp_company.line_enrollment_attempts WHERE tenant_id=$1 ORDER BY account_id',
          [tenantId],
        )
      ).rows,
    ).toHaveLength(2);
    expect(
      (
        await pool.query(
          'SELECT to_jsonb(c) AS record FROM leaf_whatsapp.connections c WHERE tenant_id=$1 ORDER BY account_id',
          [tenantId],
        )
      ).rows,
    ).toEqual(before);
  });

  test.each([
    'phone',
    'audit',
    'actor',
    'tenant',
    'authentication',
    'provider_tenant',
    'registered',
  ])('refuses %s mismatches without replacing the pending account', async (mismatch) => {
    const value = { ...evidence() };
    if (mismatch === 'phone') value.observedPhoneNumber = '+12025550124';
    if (mismatch === 'audit') value.verificationReference = `admin:${randomUUID()}`;
    if (mismatch === 'actor') value.verifiedByUserId = 'different-administrator';
    if (mismatch === 'tenant') value.tenantId = 'different-tenant';
    if (mismatch === 'authentication')
      await pool.query(
        'UPDATE leaf_whatsapp.connections SET authenticated=false WHERE account_id=$1',
        [pairedAccountId],
      );
    if (mismatch === 'provider_tenant')
      await pool.query('UPDATE leaf_whatsapp.connections SET tenant_id=$1 WHERE account_id=$2', [
        'different-tenant',
        pairedAccountId,
      ]);
    if (mismatch === 'registered')
      await pool.query(
        'UPDATE leaf_whatsapp.connections SET registered=false WHERE account_id=$1',
        [pairedAccountId],
      );
    await expect(confirm(value)).rejects.toBeInstanceOf(Error);
    expect(await currentEnrollment()).toEqual([
      { account_id: pendingAccountId, audit_id: enrollmentAuditId },
    ]);
    expect((await lines.getLine(tenantId, lineId))?.line.lifecycle).toBe('pending_verification');
  });

  test.each(['target_running', 'target_lease', 'pending_authenticated'])(
    'refuses %s provider state without disrupting a session',
    async (state) => {
      if (state === 'target_running')
        await pool.query(
          'UPDATE leaf_whatsapp.connections SET desired_running=true WHERE account_id=$1',
          [pairedAccountId],
        );
      if (state === 'target_lease')
        await pool.query(
          "UPDATE leaf_whatsapp.connections SET lease_until=clock_timestamp()+interval '1 minute' WHERE account_id=$1",
          [pairedAccountId],
        );
      if (state === 'pending_authenticated')
        await pool.query(
          'UPDATE leaf_whatsapp.connections SET authenticated=true WHERE account_id=$1',
          [pendingAccountId],
        );
      await expect(confirm()).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });
      expect(await currentEnrollment()).toEqual([
        { account_id: pendingAccountId, audit_id: enrollmentAuditId },
      ]);
    },
  );

  test('does not permit automatic pairing evidence to adopt a different account', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await expect(
        assertCompanyEnrollmentEvidence(client, {
          ...evidence(),
          verificationReference: `admin-enrollment:${enrollmentAuditId}`,
        }),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect(await currentEnrollment()).toEqual([
      { account_id: pendingAccountId, audit_id: enrollmentAuditId },
    ]);
  });

  test('preserves a retired provider reservation even when it predates enrollment history', async () => {
    const historicalLineId = randomUUID();
    await lines.createLine({ tenantId, lineId: historicalLineId, createdByUserId: actor });
    await lines.verifyIdentity(
      { tenantId, lineId: historicalLineId },
      {
        ...evidence(),
        lineId: historicalLineId,
        verificationReference: 'synthetic-historical-proof',
      },
    );
    await pool.query(
      "UPDATE leaf_whatsapp_company.identity_generations SET lifecycle='retired' WHERE tenant_id=$1 AND line_id=$2",
      [tenantId, historicalLineId],
    );
    await expect(confirm()).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });
    expect(await currentEnrollment()).toEqual([
      { account_id: pendingAccountId, audit_id: enrollmentAuditId },
    ]);
  });

  test('rejects a prior enrollment attempt for another phone on the same provider account', async () => {
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.line_enrollment_attempts
      (tenant_id,line_id,generation,account_id,expected_phone_number,enrolled_by_user_id,audit_id)
      VALUES ($1,$2,1,$3,'+12025550124',$4,$5)`,
      [tenantId, lineId, pairedAccountId, actor, confirmationAuditId],
    );
    await expect(confirm()).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });
    expect(await currentEnrollment()).toEqual([
      { account_id: pendingAccountId, audit_id: enrollmentAuditId },
    ]);
  });

  test('rolls back the enrollment change when identity persistence fails', async () => {
    await pool.query(`CREATE FUNCTION public.reject_synthetic_identity() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'Synthetic identity write failure'; END $$;
      CREATE TRIGGER reject_synthetic_identity BEFORE UPDATE ON leaf_whatsapp_company.identity_generations
      FOR EACH ROW EXECUTE FUNCTION public.reject_synthetic_identity()`);
    try {
      await expect(confirm()).rejects.toThrow('Synthetic identity write failure');
    } finally {
      await pool.query(
        'DROP TRIGGER reject_synthetic_identity ON leaf_whatsapp_company.identity_generations; DROP FUNCTION public.reject_synthetic_identity()',
      );
    }
    expect(await currentEnrollment()).toEqual([
      { account_id: pendingAccountId, audit_id: enrollmentAuditId },
    ]);
    expect(
      (
        await pool.query(
          'SELECT account_id FROM leaf_whatsapp_company.line_enrollment_attempts WHERE tenant_id=$1',
          [tenantId],
        )
      ).rows,
    ).toEqual([{ account_id: pendingAccountId }]);
  });
});
