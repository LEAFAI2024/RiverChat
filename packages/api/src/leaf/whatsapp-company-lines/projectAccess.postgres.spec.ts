import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  WhatsAppAccessStore,
  WhatsAppCompanyPolicyStore,
  WhatsAppCompanySummaryStore,
  WhatsAppEnrollmentStore,
  WhatsAppRegistryStore,
  companyChatPreferences,
} from '@librechat/data-schemas';
import type { SummaryModel } from '../whatsapp/summaryModel';
import {
  confirmWhatsAppPhoneIdentity,
  parseWacliPhoneIdentityObservation,
} from './providerIdentity';
import { WhatsAppConnectionRegistry } from '../whatsapp/connectionRegistry';
import { WhatsAppCompanySummaries } from '../whatsapp/companySummary';
import { createWhatsAppSummaryRouter } from '../whatsapp/summaryHttp';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { WhatsAppCompanyLineDataStore } from './line-data';
import { bootstrapSQL } from '../foundation/migration';
import { WhatsAppCompanyLineStore } from './store';

const integrationEnabled = process.env.LEAF_WHATSAPP_POLICY_PG_TEST === '1';
const policyConnectionString = process.env.LEAF_WHATSAPP_POLICY_PG_URL;
if (integrationEnabled && policyConnectionString) {
  let target: URL;
  try {
    target = new URL(policyConnectionString);
  } catch {
    throw new Error('A loopback wa_session_test database URL is required');
  }
  if (
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    !['127.0.0.1', 'localhost'].includes(target.hostname) ||
    target.pathname !== '/wa_session_test' ||
    target.search !== '' ||
    target.hash !== ''
  ) {
    throw new Error('A loopback wa_session_test database URL is required');
  }
}
const integration = integrationEnabled ? describe : describe.skip;

integration(
  'administrator Group grants and company phone enrollment in isolated PostgreSQL',
  () => {
    const pool = new Pool({
      ...(policyConnectionString
        ? { connectionString: policyConnectionString }
        : {
            host: '127.0.0.1',
            port: 55449,
            database: 'leaf_policy_verified_20261023',
            user: 'leaf_test',
            password: 'isolated_local_test_only',
          }),
      max: 6,
      connectionTimeoutMillis: 3000,
    });
    const access = new WhatsAppAccessStore(pool);
    const registry = new WhatsAppRegistryStore(pool);
    const policies = new WhatsAppCompanyPolicyStore(pool);
    const enrollments = new WhatsAppEnrollmentStore(pool);
    const lines = new WhatsAppCompanyLineStore(pool);
    const data = new WhatsAppCompanyLineDataStore(pool);
    let tenantId: string;
    let lineId: string;
    let accountId: string;
    let userA: string;
    let userB: string;
    const admin = 'synthetic-administrator';
    const at = '2026-10-23T00:00:00.000Z';

    beforeAll(async () => {
      await pool.query(bootstrapSQL);
      await bootstrapWhatsAppCompanyLineSchema(pool);
      await new WhatsAppConnectionRegistry(
        pool,
        join(tmpdir(), 'synthetic-company-registry'),
        pool,
      ).bootstrap();
      await pool.query(
        `UPDATE leaf_whatsapp_company.line_policies SET daily_summary_enabled=false,summary_enabled_at=NULL,receiving_enabled=false`,
      );
    });
    afterEach(async () => {
      await pool.query(
        `UPDATE leaf_whatsapp_company.line_policies SET daily_summary_enabled=false,summary_enabled_at=NULL,receiving_enabled=false WHERE tenant_id=$1`,
        [tenantId],
      );
    });
    afterAll(async () => {
      await pool.end();
    });

    beforeEach(async () => {
      tenantId = randomUUID();
      lineId = randomUUID();
      accountId = randomUUID();
      userA = randomUUID();
      userB = randomUUID();
      for (const [id, name] of [
        [userA, 'Synthetic Zhang'],
        [userB, 'Synthetic Ming'],
      ]) {
        await pool.query(
          `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at) VALUES ($1,$2,$2,$3,$4,$5)`,
          [tenantId, id, `${id}@example.invalid`, name, at],
        );
        await pool.query(
          `INSERT INTO leaf_foundation.memberships (tenant_id,river_user_id,group_id,name,roles,verified_at) VALUES ($1,$2,'group-a','Synthetic site A','[]',$3)`,
          [tenantId, id, at],
        );
      }
      await pool.query(
        `INSERT INTO leaf_foundation.projects
          (tenant_id,group_id,source_name,source_scope,first_observed_at,last_observed_at)
         VALUES ($1,'group-a','Synthetic site A','membership_observation',$2,$2),
                ($1,'group-b','Synthetic site B','membership_observation',$2,$2)`,
        [tenantId, at],
      );
      await pool.query(
        `INSERT INTO leaf_foundation.memberships (tenant_id,river_user_id,group_id,name,roles,verified_at) VALUES ($1,$2,'group-b','Synthetic site B','[]',$3)`,
        [tenantId, userA, at],
      );
      await lines.createLine({
        tenantId,
        lineId,
        createdByUserId: admin,
        displayName: 'Synthetic company number',
      });
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: true,
        dailySummaryEnabled: false,
        timeZone: 'Asia/Singapore',
        expectedRevision: 0,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Isolated policy test',
        occurredAt: at,
      });
    });

    const configure = (groupId: string, expectedRevision = 0) =>
      access.configure({
        tenantId,
        lineId,
        groupId,
        enabled: true,
        isDefault: true,
        expectedRevision,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Isolated Project number link test',
      });
    const assignRegistrationHolder = () =>
      registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: userA,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Synthetic registration holder',
      });

    test('keeps Company, Number, and LEAF Project records independent while reusing Number links', async () => {
      const companyId = randomUUID();
      const created = await registry.createCompany({
        tenantId,
        companyId,
        name: 'Hillcrest Management',
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Register isolated company',
      });
      expect(created).toMatchObject({
        companyId,
        name: 'Hillcrest Management',
        revision: 1,
        numberIds: [],
      });

      await registry.setCompanyNumber({
        tenantId,
        companyId,
        lineId,
        enabled: true,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Link isolated company number',
      });
      await registry.setProjectCompany({
        tenantId,
        groupId: 'group-a',
        companyId,
        enabled: true,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Link company to Project A',
      });
      await registry.setProjectCompany({
        tenantId,
        groupId: 'group-b',
        companyId,
        enabled: true,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Link company to Project B',
      });

      const renamed = await registry.renameCompany({
        tenantId,
        companyId,
        name: 'Hillcrest Property Management',
        expectedRevision: 1,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Correct official company name',
      });
      expect(renamed).toMatchObject({
        companyId,
        name: 'Hillcrest Property Management',
        revision: 2,
        numberIds: [lineId],
      });
      expect(await registry.listProjectCompanies(tenantId)).toEqual(
        expect.arrayContaining([
          { groupId: 'group-a', companyId, enabled: true, revision: 1 },
          { groupId: 'group-b', companyId, enabled: true, revision: 1 },
        ]),
      );
      expect(await registry.listProjects(tenantId)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            groupId: 'group-a',
            name: 'Synthetic site A',
            sourceScope: 'membership_observation',
            activeMemberCount: 2,
            memberUserIds: [userA, userB].sort(),
          }),
          expect.objectContaining({
            groupId: 'group-b',
            name: 'Synthetic site B',
            sourceScope: 'membership_observation',
            activeMemberCount: 1,
            memberUserIds: [userA].sort(),
          }),
        ]),
      );
      const numberRows = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM leaf_whatsapp_company.lines WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(numberRows.rows).toEqual([{ count: '1' }]);
      const eventCount = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM leaf_whatsapp_company.registry_events WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(eventCount.rows[0]?.count).toBe('5');
    });

    test('rejects one of two concurrent first writes to the same Project Company relationship', async () => {
      const companyId = randomUUID();
      await registry.createCompany({
        tenantId,
        companyId,
        name: 'Synthetic concurrent Company',
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Register Company for concurrency test',
      });
      const write = () =>
        registry.setProjectCompany({
          tenantId,
          groupId: 'group-a',
          companyId,
          enabled: true,
          expectedRevision: 0,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Create Project Company relationship concurrently',
        });

      const results = await Promise.allSettled([write(), write()]);

      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
      expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
        reason: { code: 'WHATSAPP_REGISTRY_CONFLICT' },
      });
    });

    test('rejects one of two concurrent first writes to the same Company Number relationship', async () => {
      const companyId = randomUUID();
      await registry.createCompany({
        tenantId,
        companyId,
        name: 'Synthetic concurrent Number Company',
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Register Company for Number concurrency test',
      });
      const write = () =>
        registry.setCompanyNumber({
          tenantId,
          companyId,
          lineId,
          enabled: true,
          expectedRevision: 0,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Create Company Number relationship concurrently',
        });

      const results = await Promise.allSettled([write(), write()]);

      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
      expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
        reason: { code: 'WHATSAPP_REGISTRY_CONFLICT' },
      });
    });

    test('keeps Project Number access when independent Company links change', async () => {
      const companyId = randomUUID();
      await registry.createCompany({
        tenantId,
        companyId,
        name: 'Synthetic isolated Company',
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Register Company for relationship test',
      });
      await registry.setProjectCompany({
        tenantId,
        groupId: 'group-a',
        companyId,
        enabled: true,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Link Project to Company',
      });

      await registry.setCompanyNumber({
        tenantId,
        companyId,
        lineId,
        enabled: true,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Register Number to Company',
      });
      await configure('group-a');
      await configure('group-b');
      await registry.setProjectCompany({
        tenantId,
        groupId: 'group-a',
        companyId,
        enabled: false,
        expectedRevision: 1,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Change Project Company independently',
      });
      await registry.setCompanyNumber({
        tenantId,
        companyId,
        lineId,
        enabled: false,
        expectedRevision: 1,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Change Company Number list independently',
      });
      expect(await access.listProjectLines(tenantId)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ groupId: 'group-a', lineId, enabled: true, isDefault: true }),
          expect.objectContaining({ groupId: 'group-b', lineId, enabled: true, isDefault: true }),
        ]),
      );
      expect(await access.projectMemberLineIds(tenantId, userA)).toEqual([lineId]);
    });

    test('a Number can be reused across Projects while direct User assignment limits WhatsApp access', async () => {
      await configure('group-a');
      await configure('group-b');
      await registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: userA,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Assign Number to synthetic User',
      });
      expect(await access.projectMemberLineIds(tenantId, userA)).toEqual([lineId]);
      expect(await access.projectMemberLineIds(tenantId, userB)).toEqual([lineId]);
      expect(await lines.listAssignedLines(tenantId, userA)).toHaveLength(1);
      expect(await lines.listAssignedLines(tenantId, userB)).toEqual([]);
      expect(await lines.listAssignedLines(randomUUID(), userA)).toEqual([]);
      expect(await access.listProjectLines(tenantId)).toHaveLength(2);
      const events = await pool.query(
        `SELECT audit_id FROM leaf_whatsapp_company.project_line_events WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(events.rows).toHaveLength(2);
    });

    test('Number assignment supports reassignment and unassignment with revision and audit history', async () => {
      const first = await registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: userA,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Assign Number to synthetic User A',
      });
      const second = await registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: userB,
        expectedRevision: first.revision,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Transfer Number to synthetic User B',
      });

      expect(first).toEqual({ lineId, userId: userA, revision: 1 });
      expect(second).toEqual({ lineId, userId: userB, revision: 2 });
      await expect(
        registry.assignNumberToUser({
          tenantId,
          lineId,
          userId: userA,
          expectedRevision: 1,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Attempt stale Number assignment',
        }),
      ).rejects.toMatchObject({ code: 'WHATSAPP_REGISTRY_CONFLICT' });
      const unassigned = await registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: null,
        expectedRevision: second.revision,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Remove current Number assignment',
      });

      expect(unassigned).toEqual({ lineId, userId: null, revision: 3 });
      expect(await registry.listNumberUserAssignments(tenantId)).toEqual([
        { lineId, userId: null, revision: 3 },
      ]);
      const history = await pool.query(
        `SELECT previous_user_id,user_id,revision FROM leaf_whatsapp_company.number_user_assignment_events
         WHERE tenant_id=$1 AND line_id=$2 ORDER BY revision`,
        [tenantId, lineId],
      );
      expect(history.rows).toEqual([
        { previous_user_id: null, user_id: userA, revision: 1 },
        { previous_user_id: userA, user_id: userB, revision: 2 },
        { previous_user_id: userB, user_id: null, revision: 3 },
      ]);
    });

    test('rejects empty Projects, cross-tenant lines and stale revisions', async () => {
      await expect(configure('group-empty')).rejects.toMatchObject({
        code: 'WHATSAPP_ACCESS_DENIED',
      });
      await configure('group-a');
      await expect(configure('group-a')).rejects.toMatchObject({
        code: 'WHATSAPP_ACCESS_CONFLICT',
      });
      await expect(
        access.configure({
          tenantId: randomUUID(),
          lineId,
          groupId: 'group-a',
          enabled: true,
          isDefault: true,
          expectedRevision: 0,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Cross-tenant test',
        }),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_DENIED' });
      expect(await access.projectMemberLineIds(tenantId, userA)).toEqual([lineId]);
      expect(await access.projectMemberLineIds(randomUUID(), userB)).toEqual([]);
    });

    test('Group revocation and user offboarding remove access while preserving the line', async () => {
      await configure('group-a');
      await pool.query(
        `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND river_user_id=$2`,
        [tenantId, userA],
      );
      expect(await access.projectMemberLineIds(tenantId, userA)).toEqual([]);
      expect(await lines.listAssignedLines(tenantId, userA)).toEqual([]);
      await lines.offboardPlatformUser({
        tenantId,
        platformUserId: userB,
        changedByUserId: admin,
        reason: 'Isolated offboarding',
        occurredAt: at,
      });
      expect(await access.projectMemberLineIds(tenantId, userB)).toEqual([]);
      expect(await lines.listAssignedLines(tenantId, userB)).toEqual([]);
      expect(await lines.getLine(tenantId, lineId)).not.toBeNull();
      await expect(
        access.configure({
          tenantId,
          lineId,
          groupId: 'group-a',
          enabled: false,
          isDefault: false,
          expectedRevision: 1,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Disable after all members leave',
        }),
      ).resolves.toMatchObject({ enabled: false });
    });

    test('receiver discovery compares UUID connections with text provider references safely', async () => {
      const columns = await pool.query(
        `SELECT table_schema,column_name,data_type FROM information_schema.columns
         WHERE (table_schema='leaf_whatsapp' AND table_name='connections' AND column_name='account_id')
            OR (table_schema='leaf_whatsapp_company' AND table_name='identity_generations' AND column_name='provider_account_reference')
         ORDER BY table_schema`,
      );
      expect(columns.rows.map((row: { data_type: string }) => row.data_type)).toEqual([
        'uuid',
        'text',
      ]);
      expect(await policies.receivingAccounts()).toEqual([]);
      await assignRegistrationHolder();
      const auditId = randomUUID();
      await enrollments.enroll({
        tenantId,
        lineId,
        accountId,
        expectedAccountId: null,
        expectedPhoneNumber: '+12025550123',
        actorUserId: admin,
        auditId,
        reason: 'Synthetic receiver discovery',
        label: 'Synthetic receiver',
        storePath: join(tmpdir(), accountId),
        timeZone: 'Asia/Singapore',
      });
      const observation = parseWacliPhoneIdentityObservation(
        {
          success: true,
          error: null,
          data: {
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550123',
          },
        },
        { providerAccountReference: accountId, observedAt: at },
      );
      await lines.verifyIdentity(
        { tenantId, lineId },
        confirmWhatsAppPhoneIdentity(observation, {
          tenantId,
          lineId,
          identityGeneration: 1,
          confirmedPhoneNumber: '+12025550123',
          confirmedByUserId: admin,
          verificationReference: `admin-enrollment:${auditId}`,
          verifiedAt: at,
        }),
      );
      expect(await policies.receivingAccounts()).toEqual([]);
      await pool.query(
        `UPDATE leaf_whatsapp.connections SET authenticated=true WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId],
      );
      expect(await policies.receivingAccounts()).toEqual([{ tenantId, accountId }]);
      await pool.query(
        `UPDATE leaf_whatsapp.connections SET registered=false WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId],
      );
      expect(await policies.receivingAccounts()).toEqual([]);
      await pool.query(
        `UPDATE leaf_whatsapp.connections SET registered=true WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId],
      );
      await pool.query(
        `UPDATE leaf_whatsapp_company.line_policies SET receiving_enabled=false WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(await policies.receivingAccounts()).toEqual([]);
      await pool.query(
        `UPDATE leaf_whatsapp_company.line_policies SET receiving_enabled=true WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      await pool.query(
        `UPDATE leaf_whatsapp_company.identity_generations SET provider_account_reference='synthetic-non-uuid-reference' WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(await policies.receivingAccounts()).toEqual([]);
    });

    test('registers a pending company connection atomically and reserves it from personal writes', async () => {
      await assignRegistrationHolder();
      const enrolled = await enrollments.enroll({
        tenantId,
        lineId,
        accountId,
        expectedAccountId: null,
        expectedPhoneNumber: '+12025550123',
        actorUserId: admin,
        auditId: randomUUID(),
        reason: 'Isolated phone enrollment',
        label: 'Synthetic phone',
        storePath: join(tmpdir(), accountId),
        timeZone: 'Asia/Singapore',
      });
      expect(enrolled.lifecycle).toBe('pending_verification');
      expect(await lines.isCompanyProviderAccountReference(tenantId, accountId)).toBe(true);
      expect(await lines.listCompanyProviderAccountReferences(tenantId)).toContain(accountId);
      const connection = await pool.query(
        `SELECT river_user_id,registered,authenticated,desired_running FROM leaf_whatsapp.connections WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId],
      );
      expect(connection.rows).toEqual([
        {
          river_user_id: `company-line:${lineId}`,
          registered: true,
          authenticated: false,
          desired_running: false,
        },
      ]);
      await expect(
        enrollments.enroll({
          tenantId,
          lineId,
          expectedAccountId: null,
          accountId: randomUUID(),
          expectedPhoneNumber: '+12025550124',
          actorUserId: admin,
          auditId: randomUUID(),
          reason: 'Duplicate enrollment',
          label: 'Synthetic phone',
          storePath: join(tmpdir(), randomUUID()),
          timeZone: 'Asia/Singapore',
        }),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });
      expect(await enrollments.list(tenantId)).toHaveLength(1);
    });

    test('resetting pending pairing revokes the previous QR and keeps both attempts reserved', async () => {
      const first = {
        tenantId,
        lineId,
        accountId,
        expectedAccountId: null,
        expectedPhoneNumber: '+12025550123',
        actorUserId: admin,
        auditId: randomUUID(),
        reason: 'Initial isolated enrollment',
        label: 'Synthetic phone',
        storePath: join(tmpdir(), accountId),
        timeZone: 'Asia/Singapore',
      };
      await assignRegistrationHolder();
      await enrollments.enroll(first);
      await pool.query(
        `UPDATE leaf_whatsapp.connections SET desired_running=true,qr_code='synthetic-old-qr',qr_expires_at=clock_timestamp()+interval '1 minute' WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId],
      );
      const replacementId = randomUUID();
      await enrollments.enroll({
        ...first,
        accountId: replacementId,
        expectedAccountId: accountId,
        auditId: randomUUID(),
        reason: 'Reset isolated pairing',
        storePath: join(tmpdir(), replacementId),
      });
      expect(await enrollments.byAccount(tenantId, accountId)).toBeNull();
      expect((await enrollments.byAccount(tenantId, replacementId))?.accountId).toBe(replacementId);
      expect(await lines.isCompanyProviderAccountReference(tenantId, accountId)).toBe(true);
      expect(await lines.isCompanyProviderAccountReference(tenantId, replacementId)).toBe(true);
      const previous = await pool.query(
        `SELECT desired_running,qr_code,qr_expires_at FROM leaf_whatsapp.connections WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId],
      );
      expect(previous.rows).toEqual([
        { desired_running: false, qr_code: null, qr_expires_at: null },
      ]);
      await expect(
        enrollments.enroll({
          ...first,
          accountId: randomUUID(),
          expectedAccountId: accountId,
          auditId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_CONFLICT' });
      const history = await pool.query(
        `SELECT account_id FROM leaf_whatsapp_company.line_enrollment_attempts WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(history.rows.map((row: { account_id: string }) => row.account_id).sort()).toEqual(
        [accountId, replacementId].sort(),
      );
      const observed = parseWacliPhoneIdentityObservation(
        {
          success: true,
          error: null,
          data: {
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550123',
          },
        },
        { providerAccountReference: accountId, observedAt: at },
      );
      const staleEvidence = confirmWhatsAppPhoneIdentity(observed, {
        tenantId,
        lineId,
        identityGeneration: 1,
        confirmedPhoneNumber: '+12025550123',
        confirmedByUserId: admin,
        verificationReference: `admin-enrollment:${first.auditId}`,
        verifiedAt: at,
      });
      await expect(lines.verifyIdentity({ tenantId, lineId }, staleEvidence)).rejects.toMatchObject(
        { code: 'WHATSAPP_ACCESS_CONFLICT' },
      );
      expect((await lines.getLine(tenantId, lineId))?.line.lifecycle).toBe('pending_verification');
    });

    test('handover and revoked Group membership cannot erase or read line-owned captured data', async () => {
      await configure('group-a');
      await registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: userA,
        expectedRevision: 0,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Assign Number before synthetic handover',
      });
      const observation = parseWacliPhoneIdentityObservation(
        {
          success: true,
          error: null,
          data: {
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550123',
          },
        },
        { providerAccountReference: accountId, observedAt: at },
      );
      await lines.verifyIdentity(
        { tenantId, lineId },
        confirmWhatsAppPhoneIdentity(observation, {
          tenantId,
          lineId,
          identityGeneration: 1,
          confirmedPhoneNumber: '+12025550123',
          confirmedByUserId: admin,
          verificationReference: 'synthetic-admin-enrollment',
          verifiedAt: at,
        }),
      );
      const scope = {
        tenantId,
        lineId,
        identityGeneration: 1,
        providerAccountReference: accountId,
      };
      const scanId = randomUUID();
      const lock = await pool.connect();
      try {
        await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
          JSON.stringify([tenantId, lineId, 1]),
        ]);
        await data.beginSourceScan(scope, scanId, undefined, lock);
      } finally {
        await lock.query('SELECT pg_advisory_unlock_all()');
        lock.release();
      }
      await data.capture(
        scope,
        {
          messages: [
            {
              id: 'synthetic-message',
              chatId: '12025550124@s.whatsapp.net',
              timestamp: at,
              fromMe: false,
              text: 'Synthetic retained company message',
            },
          ],
          removals: [],
          sourceCursor: 1,
        },
        scanId,
      );
      expect((await data.listChats(scope, { platformUserId: userA }, {})).items).toHaveLength(1);
      const preferenceClient = await pool.connect();
      try {
        expect(
          (
            await companyChatPreferences(
              preferenceClient,
              scope,
              userA,
              '12025550124@s.whatsapp.net',
              { pinned: true },
            )
          ).pinned,
        ).toBe(true);
        expect(
          (await data.listChats(scope, { platformUserId: userA }, { includePreferences: true }))
            .items[0],
        ).toMatchObject({
          preferences: { pinned: true, chatId: '12025550124@s.whatsapp.net' },
        });
        await expect(
          companyChatPreferences(preferenceClient, scope, userA, '12025550124@s.whatsapp.net', {
            dailySummaryEnabled: true,
          }),
        ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_DENIED' });
        await expect(
          companyChatPreferences(preferenceClient, scope, userA, '12025550124@s.whatsapp.net', {
            readPosition: { messageId: 'invented-message', timestamp: at },
          }),
        ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_INVALID' });
      } finally {
        preferenceClient.release();
      }
      await registry.assignNumberToUser({
        tenantId,
        lineId,
        userId: userB,
        expectedRevision: 1,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Transfer Number to synthetic User B',
      });
      expect(await lines.listAssignedLines(tenantId, userA)).toEqual([]);
      expect(await lines.listAssignedLines(tenantId, userB)).toHaveLength(1);
      expect((await data.listChats(scope, { platformUserId: userA }, {})).items).toHaveLength(1);
      expect((await data.listChats(scope, { platformUserId: userB }, {})).items).toHaveLength(1);
      const privateClient = await pool.connect();
      try {
        expect(
          (await companyChatPreferences(privateClient, scope, userB, '12025550124@s.whatsapp.net'))
            .pinned,
        ).toBe(false);
        expect(
          (await companyChatPreferences(privateClient, scope, userA, '12025550124@s.whatsapp.net'))
            .pinned,
        ).toBe(true);
      } finally {
        privateClient.release();
      }
      await pool.query(
        `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND river_user_id=$2`,
        [tenantId, userB],
      );
      await expect(data.listChats(scope, { platformUserId: userB }, {})).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
      expect((await data.listChats(scope, { platformUserId: userA }, {})).items).toHaveLength(1);
      const retained = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.messages WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(retained.rows[0].count).toBe(1);
    });

    const setupSummaryDayFixtures = async () => {
      await configure('group-a');
      const observation = parseWacliPhoneIdentityObservation(
        {
          success: true,
          error: null,
          data: {
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550123',
          },
        },
        { providerAccountReference: accountId, observedAt: at },
      );
      await lines.verifyIdentity(
        { tenantId, lineId },
        confirmWhatsAppPhoneIdentity(observation, {
          tenantId,
          lineId,
          identityGeneration: 1,
          confirmedPhoneNumber: '+12025550123',
          confirmedByUserId: admin,
          verificationReference: 'synthetic-admin-enrollment',
          verifiedAt: at,
        }),
      );
      const scope = {
        tenantId,
        lineId,
        identityGeneration: 1,
        providerAccountReference: accountId,
      };
      const scanId = randomUUID();
      const lock = await pool.connect();
      try {
        await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
          JSON.stringify([tenantId, lineId, 1]),
        ]);
        await data.beginSourceScan(scope, scanId, undefined, lock);
      } finally {
        await lock.query('SELECT pg_advisory_unlock_all()');
        lock.release();
      }
      await data.capture(
        scope,
        {
          messages: [
            {
              id: 'date-a',
              chatId: '12025550124@s.whatsapp.net',
              timestamp: at,
              fromMe: false,
              text: 'Synthetic first day',
            },
            {
              id: 'date-b',
              chatId: '12025550124@s.whatsapp.net',
              timestamp: '2026-10-24T00:00:00.000Z',
              fromMe: false,
              text: 'Synthetic next day',
            },
          ],
          removals: [],
          sourceCursor: 1,
        },
        scanId,
      );
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: false,
        dailySummaryEnabled: true,
        timeZone: 'Asia/Singapore',
        expectedRevision: 1,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Enable isolated summaries',
        occurredAt: at,
      });
      return scope;
    };

    test('concurrent company summary workers do not call the model twice for one date', async () => {
      await setupSummaryDayFixtures();
      let release!: () => void;
      let markEntered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        markEntered();
        await blocked;
        return {
          text: 'Synthetic summary',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const due = new Date('2026-10-23T15:00:00.000Z');
      const first = makeWorker().tick(due, () => false);
      try {
        await entered;
        await makeWorker().tick(due, () => false);
        expect(summarize).toHaveBeenCalledTimes(1);
        const reserved = await pool.query(
          `SELECT local_date::text,attempts,last_error FROM leaf_whatsapp_company.summary_date_failures
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
          [tenantId, lineId],
        );
        expect(reserved.rows).toEqual([
          { local_date: '2026-10-23', attempts: 1, last_error: 'WHATSAPP_SUMMARY_PENDING' },
        ]);
      } finally {
        release();
        await first;
      }
      const saved = await pool.query(
        `SELECT local_date::text FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(saved.rows).toEqual([{ local_date: '2026-10-23' }]);
      const failures = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(failures.rows[0].count).toBe(0);
    });

    test('three interrupted first attempts with no prior state do not block the next day', async () => {
      await setupSummaryDayFixtures();
      const interruptedAt = new Date('2026-10-23T15:00:00.000Z');
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.summary_date_failures
           (tenant_id,line_id,identity_generation,local_date,policy_revision,attempts,last_error,last_attempt)
         SELECT tenant_id,line_id,1,'2026-10-23',revision,3,'WHATSAPP_SUMMARY_PENDING',$3
         FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId, interruptedAt],
      );
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        return {
          text: 'Synthetic summary date-b',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const nextDay = new Date('2026-10-24T15:00:00.000Z');
      await makeWorker().tick(nextDay, () => false);
      await makeWorker().tick(new Date(nextDay.getTime() + 60000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-b')).toHaveLength(1);
      const saved = await pool.query(
        `SELECT local_date::text FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(saved.rows).toEqual([{ local_date: '2026-10-24' }]);
      const failures = await pool.query(
        `SELECT local_date::text,attempts,last_error FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(failures.rows).toEqual([
        { local_date: '2026-10-23', attempts: 3, last_error: 'WHATSAPP_SUMMARY_PENDING' },
      ]);
    });

    test('three source changes do not consume retries or skip the original date', async () => {
      await setupSummaryDayFixtures();
      let changeSource = true;
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        if (changeSource) {
          await pool.query(
            `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{text}',to_jsonb($3::text)),updated_at=clock_timestamp()
             WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
            [tenantId, lineId, `Synthetic source revision ${summarize.mock.calls.length}`],
          );
        }
        return {
          text: 'Synthetic summary date-a',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const worker = new WhatsAppCompanySummaries({
        pool,
        policies,
        model: () => ({ summarize }),
        reportFailure: jest.fn(),
      });
      const due = new Date('2026-10-23T15:00:00.000Z');
      for (let i = 0; i < 3; i++)
        await worker.tick(new Date(due.getTime() + i * 10 * 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(3);
      const before = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(before.rows[0].count).toBe(0);
      changeSource = false;
      await worker.tick(new Date(due.getTime() + 30 * 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(4);
      const saved = await pool.query(
        `SELECT local_date::text,payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(saved.rows).toMatchObject([
        { local_date: '2026-10-23', payload: { text: 'Synthetic summary date-a' } },
      ]);
    });

    test('three graceful worker stops do not consume retries or skip the original date', async () => {
      await setupSummaryDayFixtures();
      let stopOnModel = true;
      let stopped = false;
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        stopped = stopOnModel;
        return {
          text: 'Synthetic summary date-a',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const worker = new WhatsAppCompanySummaries({
        pool,
        policies,
        model: () => ({ summarize }),
        reportFailure: jest.fn(),
      });
      const due = new Date('2026-10-23T15:00:00.000Z');
      for (let i = 0; i < 3; i++) {
        stopped = false;
        await worker.tick(new Date(due.getTime() + i * 10 * 60000), () => stopped);
      }
      expect(summarize).toHaveBeenCalledTimes(3);
      stopOnModel = false;
      stopped = false;
      await worker.tick(new Date(due.getTime() + 30 * 60000), () => stopped);
      expect(summarize).toHaveBeenCalledTimes(4);
      const saved = await pool.query(
        `SELECT local_date::text,payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(saved.rows).toMatchObject([
        { local_date: '2026-10-23', payload: { text: 'Synthetic summary date-a' } },
      ]);
    });

    test('three persisted interrupted attempts remain capped after worker restart', async () => {
      await setupSummaryDayFixtures();
      const interruptedAt = new Date('2026-10-23T15:00:00.000Z');
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.summary_state
           (tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,attempts,policy_revision)
         SELECT tenant_id,line_id,1,summary_enabled_at,time_zone,'2026-10-23',0,revision
         FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.summary_date_failures
           (tenant_id,line_id,identity_generation,local_date,policy_revision,attempts,last_error,last_attempt)
         SELECT tenant_id,line_id,1,'2026-10-23',revision,3,'WHATSAPP_SUMMARY_PENDING',$3
         FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId, interruptedAt],
      );
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        return {
          text: 'Synthetic summary date-b',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const nextDay = new Date('2026-10-24T15:00:00.000Z');
      await makeWorker().tick(nextDay, () => false);
      await makeWorker().tick(new Date(nextDay.getTime() + 60000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-b')).toHaveLength(1);
      const failures = await pool.query(
        `SELECT local_date::text,attempts,last_error FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(failures.rows).toEqual([
        { local_date: '2026-10-23', attempts: 3, last_error: 'WHATSAPP_SUMMARY_PENDING' },
      ]);
      const saved = await pool.query(
        `SELECT local_date::text FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(saved.rows).toEqual([{ local_date: '2026-10-24' }]);
    });

    const setupMigratedLegacyHold = async () => {
      await setupSummaryDayFixtures();
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        return {
          text: `Synthetic summary ${messages[0].id}`,
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const failedAt = new Date('2026-10-23T15:00:00.000Z');
      await makeWorker().tick(failedAt, () => false);
      await pool.query(
        `UPDATE leaf_whatsapp_company.daily_summaries SET checked_at='2026-10-23T14:58:00Z'
         WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      await pool.query(
        `UPDATE leaf_whatsapp_company.messages
         SET payload=jsonb_set(payload,'{text}',to_jsonb($3::text)),updated_at='2026-10-23T14:59:00Z'
         WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
        [tenantId, lineId, 'Synthetic changed old source'],
      );
      await pool.query(
        `UPDATE leaf_whatsapp_company.summary_state
         SET next_date='2026-10-23',last_error='WHATSAPP_SUMMARY_SOURCE_REF_INVALID',attempts=3,last_attempt=$3
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId, failedAt],
      );
      summarize.mockClear();
      await makeWorker().tick(new Date('2026-10-24T15:00:00.000Z'), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-b')).toHaveLength(1);
      return { summarize, makeWorker, failedAt };
    };

    test('a new policy revision preserves the legacy date hold', async () => {
      const { summarize, makeWorker, failedAt } = await setupMigratedLegacyHold();
      const before = await policies.get(tenantId, lineId);
      const beforeState = await pool.query(
        `SELECT summary_enabled_at,time_zone FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: true,
        dailySummaryEnabled: true,
        timeZone: 'Asia/Singapore',
        expectedRevision: 2,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Change receiving without restarting summaries',
        occurredAt: '2026-10-24T15:01:00.000Z',
      });
      const after = await policies.get(tenantId, lineId);
      const afterState = await pool.query(
        `SELECT summary_enabled_at,time_zone FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(afterState.rows).toEqual(beforeState.rows);
      expect(after).toMatchObject({
        dailySummaryEnabled: true,
        timeZone: 'Asia/Singapore',
        revision: 3,
      });
      expect(before?.dailySummaryEnabled).toBe(true);
      await makeWorker().tick(new Date('2026-10-25T15:00:00.000Z'), () => false);
      await makeWorker().tick(new Date('2026-10-25T15:01:00.000Z'), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
      const holds = await pool.query(
        `SELECT next_date::text,attempts,last_error,last_attempt,policy_revision,enabled_at,time_zone
         FROM leaf_whatsapp_company.summary_legacy_holds
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(holds.rows).toEqual([
        {
          next_date: '2026-10-23',
          attempts: 3,
          last_error: 'WHATSAPP_SUMMARY_SOURCE_REF_INVALID',
          last_attempt: failedAt,
          policy_revision: 2,
          enabled_at: new Date(at),
          time_zone: 'Asia/Singapore',
        },
      ]);
    });

    test('a new failure after a late legacy success keeps counters aligned', async () => {
      await setupSummaryDayFixtures();
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (_messages, authorize) => {
        await authorize();
        throw new Error('SYNTHETIC_MODEL_FAILURE');
      });
      const worker = new WhatsAppCompanySummaries({
        pool,
        policies,
        model: () => ({ summarize }),
        reportFailure: jest.fn(),
      });
      const due = new Date('2026-10-23T15:00:00.000Z');
      await worker.tick(due, () => false);
      await worker.tick(new Date(due.getTime() + 10 * 60000), () => false);
      const initial = await pool.query(
        `SELECT attempts,tracked_attempts FROM leaf_whatsapp_company.summary_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(initial.rows).toEqual([{ attempts: 2, tracked_attempts: 2 }]);

      const dayBAt = new Date('2026-10-24T15:00:00.000Z');
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.summary_date_failures
           (tenant_id,line_id,identity_generation,local_date,policy_revision,attempts,last_error,last_attempt)
         SELECT tenant_id,line_id,1,'2026-10-24',revision,1,'WHATSAPP_SUMMARY_PENDING',$3
         FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId, dayBAt],
      );
      await pool.query(
        `UPDATE leaf_whatsapp_company.summary_state
         SET next_date='2026-10-24',attempts=0,last_error=NULL,last_attempt=NULL
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      const reset = await pool.query(
        `SELECT attempts,tracked_attempts FROM leaf_whatsapp_company.summary_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(reset.rows).toEqual([{ attempts: 0, tracked_attempts: 2 }]);

      const store = new WhatsAppCompanySummaryStore(pool);
      await store.recordFailure(
        {
          tenantId,
          lineId,
          generation: 1,
          policyRevision: 2,
          timeZone: 'Asia/Singapore',
          enabledAt: at,
          nextDate: '2026-10-24',
          lastError: null,
          repairDate: null,
        },
        '2026-10-24',
        'WHATSAPP_COMPANY_SUMMARY_FAILED',
        dayBAt,
      );
      const after = await pool.query(
        `SELECT attempts,tracked_attempts,last_error FROM leaf_whatsapp_company.summary_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(after.rows).toEqual([
        { attempts: 1, tracked_attempts: 1, last_error: 'WHATSAPP_COMPANY_SUMMARY_FAILED' },
      ]);
      const failures = await pool.query(
        `SELECT local_date::text,attempts,last_error FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(failures.rows).toEqual([
        { local_date: '2026-10-23', attempts: 2, last_error: 'WHATSAPP_COMPANY_SUMMARY_FAILED' },
        { local_date: '2026-10-24', attempts: 1, last_error: 'WHATSAPP_COMPANY_SUMMARY_FAILED' },
      ]);
      const schedules = await store.schedules(new Date(dayBAt.getTime() + 10 * 60000));
      expect(schedules.some((job) => job.tenantId === tenantId && job.lineId === lineId)).toBe(
        true,
      );
    });

    test('a late legacy success does not leave tracked attempts blocking later dates', async () => {
      await setupSummaryDayFixtures();
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        if (messages[0].id === 'date-a') throw new Error('SYNTHETIC_MODEL_FAILURE');
        return {
          text: 'Synthetic summary date-b',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const due = new Date('2026-10-23T15:00:00.000Z');
      await makeWorker().tick(due, () => false);
      await makeWorker().tick(new Date(due.getTime() + 10 * 60000), () => false);
      const before = await pool.query(
        `SELECT attempts,tracked_attempts FROM leaf_whatsapp_company.summary_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(before.rows).toEqual([{ attempts: 2, tracked_attempts: 2 }]);

      // Legacy success updates the original fields but does not know about tracked_attempts.
      await pool.query(
        `UPDATE leaf_whatsapp_company.summary_state
         SET next_date='2026-10-24',attempts=0,last_error=NULL,last_attempt=NULL
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      const legacySuccess = await pool.query(
        `SELECT attempts,tracked_attempts,last_error,last_attempt FROM leaf_whatsapp_company.summary_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(legacySuccess.rows).toEqual([
        { attempts: 0, tracked_attempts: 2, last_error: null, last_attempt: null },
      ]);
      const nextDay = new Date('2026-10-24T15:00:00.000Z');
      await makeWorker().tick(nextDay, () => false);
      await makeWorker().tick(new Date(nextDay.getTime() + 60000), () => false);
      await makeWorker().tick(new Date(nextDay.getTime() + 120000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(3);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-b')).toHaveLength(1);
      const saved = await pool.query(
        `SELECT local_date::text,payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(saved.rows).toMatchObject([
        { local_date: '2026-10-24', payload: { text: 'Synthetic summary date-b' } },
      ]);
      const failures = await pool.query(
        `SELECT local_date::text,attempts FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(failures.rows).toEqual([{ local_date: '2026-10-23', attempts: 3 }]);
      const holds = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.summary_legacy_holds
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(holds.rows[0].count).toBe(0);
    });

    test('a newer daily failure does not hide a late older legacy state', async () => {
      await setupSummaryDayFixtures();
      const dayBAt = new Date('2026-10-24T15:00:00.000Z');
      const lateOldAt = new Date('2026-10-23T15:00:00.000Z');
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.summary_state
           (tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,last_error,attempts,last_attempt,policy_revision)
         SELECT tenant_id,line_id,1,summary_enabled_at,time_zone,'2026-10-24',
           'WHATSAPP_COMPANY_SUMMARY_FAILED',1,$3,revision
         FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId, dayBAt],
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.summary_date_failures
           (tenant_id,line_id,identity_generation,local_date,policy_revision,attempts,last_error,last_attempt)
         SELECT tenant_id,line_id,1,'2026-10-24',revision,1,'WHATSAPP_COMPANY_SUMMARY_FAILED',$3
         FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId, dayBAt],
      );
      // A legacy writer may report its older attempt after the new worker has recorded B.
      await pool.query(
        `UPDATE leaf_whatsapp_company.summary_state
         SET last_error='WHATSAPP_SUMMARY_SOURCE_REF_INVALID',attempts=2,last_attempt=$3
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId, lateOldAt],
      );
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        return {
          text: `Synthetic summary ${messages[0].id}`,
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      await makeWorker().tick(new Date('2026-10-25T15:00:00.000Z'), () => false);
      const holds = await pool.query(
        `SELECT next_date::text,attempts,last_error,last_attempt FROM leaf_whatsapp_company.summary_legacy_holds
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(holds.rows).toEqual([
        {
          next_date: '2026-10-24',
          attempts: 2,
          last_error: 'WHATSAPP_SUMMARY_SOURCE_REF_INVALID',
          last_attempt: lateOldAt,
        },
      ]);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
      const guessedA = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      expect(guessedA.rows[0].count).toBe(0);
    });

    test('a late legacy failure is retained without losing the earlier hold or blocking new dates', async () => {
      const { summarize, makeWorker, failedAt } = await setupMigratedLegacyHold();
      const lateAt = new Date('2026-10-24T15:02:00.000Z');
      await pool.query(
        `UPDATE leaf_whatsapp_company.summary_state
         SET last_error='WHATSAPP_COMPANY_SUMMARY_FAILED',attempts=2,last_attempt=$3
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId, lateAt],
      );
      await makeWorker().tick(new Date('2026-10-25T15:00:00.000Z'), () => false);
      await makeWorker().tick(new Date('2026-10-25T15:01:00.000Z'), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
      const holds = await pool.query(
        `SELECT next_date::text,attempts,last_error,last_attempt FROM leaf_whatsapp_company.summary_legacy_holds
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY last_attempt`,
        [tenantId, lineId],
      );
      expect(holds.rows).toEqual([
        {
          next_date: '2026-10-23',
          attempts: 3,
          last_error: 'WHATSAPP_SUMMARY_SOURCE_REF_INVALID',
          last_attempt: failedAt,
        },
        {
          next_date: '2026-10-25',
          attempts: 2,
          last_error: 'WHATSAPP_COMPANY_SUMMARY_FAILED',
          last_attempt: lateAt,
        },
      ]);
      const state = await pool.query(
        `SELECT next_date::text FROM leaf_whatsapp_company.summary_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId],
      );
      expect(state.rows).toEqual([{ next_date: '2026-10-26' }]);
      const guessedDates = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND local_date<='2026-10-24'`,
        [tenantId, lineId],
      );
      expect(guessedDates.rows[0].count).toBe(0);
    });

    test.each([1, 2, 3])(
      'legacy failure count %i is held without blocking later dates',
      async (attempts) => {
        await setupSummaryDayFixtures();
        const failedAt = new Date('2026-10-23T15:00:00.000Z');
        const summarize = jest.fn<
          ReturnType<SummaryModel['summarize']>,
          Parameters<SummaryModel['summarize']>
        >(async (messages, authorize) => {
          await authorize();
          return {
            text: `Synthetic summary ${messages[0].id}`,
            citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
            calls: 1,
            chunks: 1,
          };
        });
        const makeWorker = () =>
          new WhatsAppCompanySummaries({
            pool,
            policies,
            model: () => ({ summarize }),
            reportFailure: jest.fn(),
          });
        await makeWorker().tick(failedAt, () => false);
        const original = await pool.query(
          `SELECT payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND local_date='2026-10-23'`,
          [tenantId, lineId],
        );
        expect(original.rows).toHaveLength(1);
        await pool.query(
          `UPDATE leaf_whatsapp_company.daily_summaries SET checked_at='2026-10-23T14:58:00Z'
           WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
          [tenantId, lineId],
        );
        await pool.query(
          `UPDATE leaf_whatsapp_company.messages
         SET payload=jsonb_set(payload,'{text}',to_jsonb($3::text)),updated_at='2026-10-23T14:59:00Z'
         WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
          [tenantId, lineId, 'Synthetic changed old source'],
        );
        await pool.query(
          `UPDATE leaf_whatsapp_company.summary_state
         SET next_date='2026-10-23',last_error='WHATSAPP_SUMMARY_SOURCE_REF_INVALID',attempts=$3,last_attempt=$4
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
          [tenantId, lineId, attempts, failedAt],
        );
        summarize.mockClear();
        await makeWorker().tick(new Date('2026-10-24T15:00:00.000Z'), () => false);
        await makeWorker().tick(new Date('2026-10-24T15:01:00.000Z'), () => false);
        expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(0);
        expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-b')).toHaveLength(1);
        const retained = await pool.query(
          `SELECT next_date::text,attempts,last_error,last_attempt,policy_revision,enabled_at,time_zone
         FROM leaf_whatsapp_company.summary_legacy_holds
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
          [tenantId, lineId],
        );
        expect(retained.rows).toEqual([
          {
            next_date: '2026-10-23',
            attempts,
            last_error: 'WHATSAPP_SUMMARY_SOURCE_REF_INVALID',
            last_attempt: failedAt,
            policy_revision: 2,
            enabled_at: new Date(at),
            time_zone: 'Asia/Singapore',
          },
        ]);
        const dates = await pool.query(
          `SELECT count(*)::int AS count FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND local_date='2026-10-23'`,
          [tenantId, lineId],
        );
        expect(dates.rows[0].count).toBe(0);
        const saved = await pool.query(
          `SELECT local_date::text,payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY local_date`,
          [tenantId, lineId],
        );
        expect(saved.rows).toHaveLength(2);
        expect(saved.rows[0]).toEqual({
          local_date: '2026-10-23',
          payload: original.rows[0].payload,
        });
        expect(saved.rows[1]).toMatchObject({
          local_date: '2026-10-24',
          payload: { text: 'Synthetic summary date-b' },
        });
      },
    );

    test('changed source under a legacy hold is retried per date without replacing a failed summary', async () => {
      await setupSummaryDayFixtures();
      let failRepair = false;
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        if (failRepair && messages[0].id === 'date-a') throw new Error('SYNTHETIC_FAILURE');
        return {
          text: `Synthetic summary ${messages[0].id}`,
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const worker = new WhatsAppCompanySummaries({
        pool,
        policies,
        model: () => ({ summarize }),
        reportFailure: jest.fn(),
      });
      const failedAt = new Date('2026-10-23T15:00:00Z');
      await worker.tick(failedAt, () => false);
      const before = await pool.query(
        `SELECT payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      expect(before.rows).toHaveLength(1);
      await pool.query(
        `UPDATE leaf_whatsapp_company.daily_summaries SET checked_at='2026-10-23T14:58:00Z'
         WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      await pool.query(
        `UPDATE leaf_whatsapp_company.summary_state
         SET next_date='2026-10-23',last_error='WHATSAPP_SUMMARY_SOURCE_REF_INVALID',attempts=3,last_attempt=$3
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
        [tenantId, lineId, failedAt],
      );
      const nextDay = new Date('2026-10-24T15:00:00Z');
      await worker.tick(nextDay, () => false);
      await worker.tick(new Date(nextDay.getTime() + 60000), () => false);
      await pool.query(
        `UPDATE leaf_whatsapp_company.messages SET updated_at=clock_timestamp()
         WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
        [tenantId, lineId],
      );
      await worker.tick(new Date(nextDay.getTime() + 120000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(1);
      await pool.query(
        `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{text}',to_jsonb($3::text)),
         updated_at=clock_timestamp()+interval '1 second' WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
        [tenantId, lineId, 'Synthetic changed source after legacy failure'],
      );
      failRepair = true;
      for (const minute of [3, 13, 23, 33])
        await worker.tick(new Date(nextDay.getTime() + minute * 60000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(4);
      const after = await pool.query(
        `SELECT payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      expect(after.rows).toEqual(before.rows);
      const failure = await pool.query(
        `SELECT attempts FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      expect(failure.rows).toEqual([{ attempts: 3 }]);
      const hold = await pool.query(
        `SELECT attempts FROM leaf_whatsapp_company.summary_legacy_holds WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(hold.rows).toEqual([{ attempts: 3 }]);
    });

    test('changed source under a legacy hold can repair the old summary', async () => {
      const { summarize, makeWorker } = await setupMigratedLegacyHold();
      await pool.query(
        `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{text}',to_jsonb($3::text)),
         updated_at=clock_timestamp()+interval '1 second' WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
        [tenantId, lineId, 'Synthetic source updated after failure'],
      );
      const worker = makeWorker();
      await worker.tick(new Date('2026-10-24T15:05:00Z'), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(1);
      const client = await pool.connect();
      try {
        const scope = {
          tenantId,
          lineId,
          identityGeneration: 1,
          providerAccountReference: accountId,
        };
        const visible = await worker.list(scope, userA, false, client);
        expect(visible.items.find((item) => item.date === '2026-10-23')).toMatchObject({
          state: 'current',
          text: 'Synthetic summary date-a',
        });
      } finally {
        client.release();
      }
      const hold = await pool.query(
        `SELECT attempts FROM leaf_whatsapp_company.summary_legacy_holds WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(hold.rows).toEqual([{ attempts: 3 }]);
    });

    test('an initial failed summary date is retained without blocking a later date', async () => {
      const scope = await setupSummaryDayFixtures();
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        if (messages[0].id === 'date-a') throw new Error('SYNTHETIC_MODEL_FAILURE');
        return {
          text: 'Synthetic summary date-b',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const due = new Date('2026-10-23T15:00:00.000Z');
      const worker = makeWorker();
      await worker.tick(due, () => false);
      await worker.tick(new Date(due.getTime() + 10 * 60000), () => false);
      await worker.tick(new Date(due.getTime() + 20 * 60000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(3);

      const failures = await pool.query(
        `SELECT local_date::text,attempts,last_error FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(failures.rows).toEqual([
        { local_date: '2026-10-23', attempts: 3, last_error: 'WHATSAPP_COMPANY_SUMMARY_FAILED' },
      ]);
      const restarted = makeWorker();
      const nextDay = new Date('2026-10-24T15:00:00.000Z');
      await restarted.tick(nextDay, () => false);
      await restarted.tick(new Date(nextDay.getTime() + 60000), () => false);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-a')).toHaveLength(3);
      expect(summarize.mock.calls.filter(([items]) => items[0].id === 'date-b')).toHaveLength(1);
      const after = await pool.query(
        `SELECT local_date::text,payload FROM leaf_whatsapp_company.daily_summaries
         WHERE tenant_id=$1 AND line_id=$2 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(after.rows).toHaveLength(1);
      expect(after.rows[0]).toMatchObject({
        local_date: '2026-10-24',
        payload: { text: 'Synthetic summary date-b' },
      });
      const remainingFailures = await pool.query(
        `SELECT local_date::text,attempts,last_error FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(remainingFailures.rows).toEqual(failures.rows);
      const client = await pool.connect();
      try {
        const visible = await restarted.list(scope, userA, false, client);
        expect(visible.items).toHaveLength(1);
        expect(visible.items[0]).toMatchObject({ date: '2026-10-24', state: 'current' });
      } finally {
        client.release();
      }
    });

    test('a failed company summary date does not block later dates after restart', async () => {
      await setupSummaryDayFixtures();
      let failA = false;
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        if (messages[0].id === 'date-a' && failA) {
          throw new Error('SYNTHETIC_MODEL_FAILURE');
        }
        return {
          text: `Synthetic summary ${messages[0].id}`,
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const makeWorker = () =>
        new WhatsAppCompanySummaries({
          pool,
          policies,
          model: () => ({ summarize }),
          reportFailure: jest.fn(),
        });
      const due = new Date('2026-10-23T15:00:00.000Z');
      const worker = makeWorker();
      await worker.tick(due, () => false);
      const before = await pool.query(
        `SELECT payload FROM leaf_whatsapp_company.daily_summaries WHERE tenant_id=$1 AND line_id=$2 AND local_date='2026-10-23'`,
        [tenantId, lineId],
      );
      expect(before.rows).toHaveLength(1);

      await pool.query(
        `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{text}',to_jsonb($3::text)),updated_at=clock_timestamp() WHERE tenant_id=$1 AND line_id=$2 AND message_id='date-a'`,
        [tenantId, lineId, 'Synthetic changed first day'],
      );
      failA = true;
      await worker.tick(due, () => false);
      await worker.tick(new Date(due.getTime() + 10 * 60000), () => false);
      await worker.tick(new Date(due.getTime() + 20 * 60000), () => false);
      const countA = () =>
        summarize.mock.calls.filter(([items]) => items[0].id === 'date-a').length;
      expect(countA()).toBe(4); // one success and three failed repairs

      const restarted = makeWorker();
      const nextDay = new Date('2026-10-24T15:00:00.000Z');
      await restarted.tick(nextDay, () => false);
      await restarted.tick(new Date(nextDay.getTime() + 60000), () => false);
      expect(countA()).toBe(4);
      expect(summarize.mock.calls.some(([items]) => items[0].id === 'date-b')).toBe(true);
      const after = await pool.query(
        `SELECT local_date::text,payload FROM leaf_whatsapp_company.daily_summaries WHERE tenant_id=$1 AND line_id=$2 ORDER BY local_date`,
        [tenantId, lineId],
      );
      expect(after.rows).toHaveLength(2);
      expect(after.rows[0].payload).toEqual(before.rows[0].payload);
      expect(after.rows[1].local_date).toBe('2026-10-24');
      expect(after.rows[1].payload.text).toBe('Synthetic summary date-b');
    });

    test('company summaries use administrator policy and persist across user handover', async () => {
      await configure('group-a');
      const observation = parseWacliPhoneIdentityObservation(
        {
          success: true,
          error: null,
          data: {
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550123',
          },
        },
        { providerAccountReference: accountId, observedAt: at },
      );
      await lines.verifyIdentity(
        { tenantId, lineId },
        confirmWhatsAppPhoneIdentity(observation, {
          tenantId,
          lineId,
          identityGeneration: 1,
          confirmedPhoneNumber: '+12025550123',
          confirmedByUserId: admin,
          verificationReference: 'synthetic-admin-enrollment',
          verifiedAt: at,
        }),
      );
      const scope = {
        tenantId,
        lineId,
        identityGeneration: 1,
        providerAccountReference: accountId,
      };
      const scanId = randomUUID();
      const lock = await pool.connect();
      try {
        await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
          JSON.stringify([tenantId, lineId, 1]),
        ]);
        await data.beginSourceScan(scope, scanId, undefined, lock);
      } finally {
        await lock.query('SELECT pg_advisory_unlock_all()');
        lock.release();
      }
      await data.capture(
        scope,
        {
          messages: [
            {
              id: 'summary-source',
              chatId: '12025550124@s.whatsapp.net',
              timestamp: at,
              fromMe: false,
              text: 'Synthetic retained source for model boundary',
            },
          ],
          removals: [],
          sourceCursor: 1,
        },
        scanId,
      );
      const summarize = jest.fn<
        ReturnType<SummaryModel['summarize']>,
        Parameters<SummaryModel['summarize']>
      >(async (messages, authorize) => {
        await authorize();
        return {
          text: 'Synthetic external model result',
          citedRefs: [{ chatId: messages[0].chatId, messageId: messages[0].id }],
          calls: 1,
          chunks: 1,
        };
      });
      const reportFailure = jest.fn();
      const summaries = new WhatsAppCompanySummaries({
        pool,
        policies,
        model: () => ({ summarize }),
        reportFailure,
      });
      const owner = { tenantId, riverUserId: userA };
      const app = express()
        .use(express.json())
        .use(
          createWhatsAppSummaryRouter({
            pool,
            publicOrigin: 'http://localhost:33090',
            requireAuth: (_req, _res, next) => next(),
            context: async () => owner,
            authorizeWrite: async () => undefined,
            reportFailure,
            resolveBinding: async () => ({
              ...owner,
              accountId,
              label: 'Synthetic company phone',
              storePath: join(tmpdir(), accountId),
              timeZone: 'Asia/Singapore',
              companyLine: true,
            }),
            model: () => ({ summarize }),
            companySummaries: {
              list: (_owner, _id, client, cursor) =>
                summaries.list(scope, userA, false, client, cursor),
              settings: (_owner, _id, client) => summaries.settings(scope, client),
            },
          }),
        );
      await request(app)
        .get(`/accounts/${accountId}/summary-settings`)
        .expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ enabled: false, revision: 1 }));
      await request(app)
        .get(`/accounts/${accountId}/summaries`)
        .expect(200)
        .expect(({ body }) => expect(body.items).toEqual([]));
      await request(app)
        .patch(`/accounts/${accountId}/summary-settings`)
        .set('Origin', 'http://localhost:33090')
        .send({ enabled: true, expectedRevision: 1 })
        .expect(403);
      await request(app)
        .post(`/accounts/${accountId}/summaries`)
        .set('Origin', 'http://localhost:33090')
        .send({ date: '2026-10-23' })
        .expect(403);
      expect((await policies.get(tenantId, lineId))?.dailySummaryEnabled).toBe(false);
      expect(reportFailure.mock.calls).toEqual([
        ['WHATSAPP_COMPANY_POLICY_ADMIN_ONLY'],
        ['WHATSAPP_COMPANY_POLICY_ADMIN_ONLY'],
      ]);
      reportFailure.mockClear();
      const due = new Date('2026-10-23T15:00:00.000Z');
      await summaries.tick(due, () => false);
      expect(summarize).not.toHaveBeenCalled();
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: false,
        dailySummaryEnabled: true,
        timeZone: 'Asia/Singapore',
        expectedRevision: 1,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Enable company summary independently of reception',
        occurredAt: at,
      });
      await summaries.tick(due, () => false);
      expect(summarize).toHaveBeenCalledTimes(1);
      expect(reportFailure).not.toHaveBeenCalled();
      await configure('group-a', 1);
      await pool.query(
        `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp()
         WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='group-a'`,
        [tenantId, userA],
      );
      const client = await pool.connect();
      try {
        expect((await summaries.list(scope, userA, false, client)).items).toEqual([]);
        const saved = await summaries.list(scope, userB, false, client);
        expect(saved.items).toHaveLength(1);
        expect(saved.items[0].sourceRefs[0].messageId).toBe('summary-source');
        expect((await summaries.settings(scope, client)).nextDate).toBe('2026-10-24');
      } finally {
        client.release();
      }
      await summaries.tick(due, () => false);
      expect(summarize).toHaveBeenCalledTimes(1);
      await pool.query(
        `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{text}','"Synthetic late source update"'::jsonb),updated_at=clock_timestamp() WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      const staleClient = await pool.connect();
      try {
        expect((await summaries.list(scope, userB, false, staleClient)).items[0]).toMatchObject({
          state: 'stale',
          text: null,
        });
      } finally {
        staleClient.release();
      }
      await summaries.tick(due, () => false);
      expect(summarize).toHaveBeenCalledTimes(2);
      const repairedClient = await pool.connect();
      try {
        expect((await summaries.list(scope, userB, false, repairedClient)).items[0].state).toBe(
          'current',
        );
        expect((await summaries.settings(scope, repairedClient)).nextDate).toBe('2026-10-24');
      } finally {
        repairedClient.release();
      }
      await pool.query(
        `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{text}','"Synthetic source requiring retry"'::jsonb),updated_at=clock_timestamp() WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      summarize.mockRejectedValue(new Error('PRIVATE_MODEL_DIAGNOSTIC'));
      await summaries.tick(due, () => false);
      expect(summarize).toHaveBeenCalledTimes(3);
      await summaries.tick(new Date(due.getTime() + 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(3);
      await summaries.tick(new Date(due.getTime() + 10 * 60000), () => false);
      await summaries.tick(new Date(due.getTime() + 20 * 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(5);
      await summaries.tick(new Date(due.getTime() + 30 * 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(5);
      const failedClient = await pool.connect();
      try {
        expect((await summaries.settings(scope, failedClient)).lastError).toBe(
          'WHATSAPP_COMPANY_SUMMARY_FAILED',
        );
      } finally {
        failedClient.release();
      }
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: false,
        dailySummaryEnabled: false,
        timeZone: 'Asia/Singapore',
        expectedRevision: 2,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Disable isolated summary',
        occurredAt: '2026-10-23T00:10:00.000Z',
      });
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: false,
        dailySummaryEnabled: true,
        timeZone: 'Asia/Singapore',
        expectedRevision: 3,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Reenable isolated summary',
        occurredAt: '2026-10-23T00:20:00.000Z',
      });
      await summaries.tick(due, () => false);
      expect(summarize).toHaveBeenCalledTimes(6);
      await summaries.tick(new Date(due.getTime() + 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(6);
      const restarted = await pool.query(
        `SELECT attempts,policy_revision,time_zone,next_date::text FROM leaf_whatsapp_company.summary_state WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(restarted.rows).toEqual([
        {
          attempts: 1,
          policy_revision: 4,
          time_zone: 'Asia/Singapore',
          next_date: '2026-10-23',
        },
      ]);
      await policies.set({
        tenantId,
        lineId,
        receivingEnabled: false,
        dailySummaryEnabled: true,
        timeZone: 'UTC',
        expectedRevision: 4,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Change isolated summary timezone',
        occurredAt: '2026-10-23T00:30:00.000Z',
      });
      const utcDue = new Date('2026-10-23T23:00:00.000Z');
      await summaries.tick(utcDue, () => false);
      expect(summarize).toHaveBeenCalledTimes(7);
      await summaries.tick(new Date(utcDue.getTime() + 60000), () => false);
      expect(summarize).toHaveBeenCalledTimes(7);
      const changedZone = await pool.query(
        `SELECT attempts,policy_revision,time_zone,next_date::text FROM leaf_whatsapp_company.summary_state WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(changedZone.rows).toEqual([
        {
          attempts: 1,
          policy_revision: 5,
          time_zone: 'UTC',
          next_date: '2026-10-23',
        },
      ]);
    });
  },
);
