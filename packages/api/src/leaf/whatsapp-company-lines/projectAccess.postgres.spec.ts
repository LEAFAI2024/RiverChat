import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  WhatsAppAccessStore,
  WhatsAppCompanyPolicyStore,
  WhatsAppEnrollmentStore,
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

const integration = process.env.LEAF_WHATSAPP_POLICY_PG_TEST === '1' ? describe : describe.skip;

integration(
  'administrator Group grants and company phone enrollment in isolated PostgreSQL',
  () => {
    const pool = new Pool({
      host: '127.0.0.1',
      port: 55449,
      database: 'leaf_policy_verified_20261023',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 6,
      connectionTimeoutMillis: 3000,
    });
    const access = new WhatsAppAccessStore(pool);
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

    const configure = (
      groupId: string,
      grants: { userId: string; canPair: boolean }[],
      expectedRevision = 0,
    ) =>
      access.configure({
        tenantId,
        lineId,
        groupId,
        grants,
        enabled: true,
        isDefault: true,
        expectedRevision,
        auditId: randomUUID(),
        actorUserId: admin,
        reason: 'Isolated grant test',
      });

    test('one line is shared across Groups and several users without a staff-profile assignment', async () => {
      await configure('group-a', [
        { userId: userA, canPair: true },
        { userId: userB, canPair: false },
      ]);
      await configure('group-b', [{ userId: userA, canPair: true }]);
      expect(await access.grantedLineIds(tenantId, userA)).toEqual([lineId]);
      expect(await access.grantedLineIds(tenantId, userB)).toEqual([lineId]);
      expect(await access.grantedLineIds(tenantId, userB, true)).toEqual([]);
      expect(await lines.listAssignedLines(tenantId, userA)).toHaveLength(1);
      expect(await lines.listAssignedLines(tenantId, userB)).toHaveLength(1);
      expect(await lines.listAssignedLines(randomUUID(), userA)).toEqual([]);
      const groups = await access.listGroups(tenantId);
      expect(groups.find((group) => group.groupId === 'group-a')?.members).toHaveLength(2);
      const events = await pool.query(
        `SELECT grants FROM leaf_whatsapp_company.project_line_events WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(events.rows).toHaveLength(2);
    });

    test('rejects nonmembers, cross-tenant lines and stale revisions without changing grants', async () => {
      await expect(configure('group-b', [{ userId: userB, canPair: true }])).rejects.toMatchObject({
        code: 'WHATSAPP_ACCESS_DENIED',
      });
      await configure('group-a', [{ userId: userA, canPair: true }]);
      await expect(configure('group-a', [{ userId: userB, canPair: true }])).rejects.toMatchObject({
        code: 'WHATSAPP_ACCESS_CONFLICT',
      });
      await expect(
        access.configure({
          tenantId: randomUUID(),
          lineId,
          groupId: 'group-a',
          grants: [],
          enabled: true,
          isDefault: true,
          expectedRevision: 0,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Cross-tenant test',
        }),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_DENIED' });
      expect(await access.grantedLineIds(tenantId, userA, true)).toEqual([lineId]);
      expect(await access.grantedLineIds(tenantId, userB)).toEqual([]);
    });

    test('Group revocation and user offboarding remove access while preserving the line', async () => {
      await configure('group-a', [
        { userId: userA, canPair: true },
        { userId: userB, canPair: true },
      ]);
      await pool.query(
        `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND river_user_id=$2`,
        [tenantId, userA],
      );
      expect(await access.grantedLineIds(tenantId, userA)).toEqual([]);
      expect(await lines.listAssignedLines(tenantId, userA)).toEqual([]);
      await lines.offboardPlatformUser({
        tenantId,
        platformUserId: userB,
        changedByUserId: admin,
        reason: 'Isolated offboarding',
        occurredAt: at,
      });
      expect(await access.grantedLineIds(tenantId, userB)).toEqual([]);
      expect(await lines.listAssignedLines(tenantId, userB)).toEqual([]);
      expect(await lines.getLine(tenantId, lineId)).not.toBeNull();
      await expect(
        access.configure({
          tenantId,
          lineId,
          groupId: 'group-a',
          grants: [],
          enabled: false,
          isDefault: false,
          expectedRevision: 1,
          auditId: randomUUID(),
          actorUserId: admin,
          reason: 'Disable after all members leave',
        }),
      ).resolves.toMatchObject({ enabled: false, grants: [] });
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
      await configure('group-a', [{ userId: userA, canPair: true }]);
      const holderProfileId = randomUUID();
      await lines.saveStaffProfile({
        tenantId,
        staffProfileId: holderProfileId,
        displayName: 'Synthetic current holder',
        platformUserId: userA,
        status: 'active',
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Synthetic holder assignment for isolation test',
        occurredAt: at,
        sourceReference: 'test:project-access-holder',
      });
      await lines.assignLine({
        tenantId,
        lineId,
        assignedStaffProfileId: holderProfileId,
        auditId: randomUUID(),
        changedByUserId: admin,
        reason: 'Synthetic holder assignment for isolation test',
        occurredAt: at,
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
        ).toMatchObject({ preferences: { pinned: true, chatId: '12025550124@s.whatsapp.net' } });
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
      await configure('group-a', [{ userId: userB, canPair: true }], 1);
      expect(await lines.listCurrentHolderLines(tenantId, userA)).toHaveLength(1);
      expect(await lines.listCurrentHolderLines(tenantId, userB)).toHaveLength(0);
      expect(await lines.listAssignedLines(tenantId, userA)).toEqual([]);
      await expect(data.listChats(scope, { platformUserId: userA }, {})).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
      expect((await data.listChats(scope, { platformUserId: userB }, {})).items).toHaveLength(1);
      const privateClient = await pool.connect();
      try {
        expect(
          (await companyChatPreferences(privateClient, scope, userB, '12025550124@s.whatsapp.net'))
            .pinned,
        ).toBe(false);
        await expect(
          companyChatPreferences(privateClient, scope, userA, '12025550124@s.whatsapp.net'),
        ).rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_DENIED' });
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
      const retained = await pool.query(
        `SELECT count(*)::int AS count FROM leaf_whatsapp_company.messages WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      expect(retained.rows[0].count).toBe(1);
    });

    test('company summaries use administrator policy and persist across user handover', async () => {
      await configure('group-a', [{ userId: userA, canPair: true }]);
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
      await configure('group-a', [{ userId: userB, canPair: false }], 1);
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
        { attempts: 1, policy_revision: 4, time_zone: 'Asia/Singapore', next_date: '2026-10-23' },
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
        { attempts: 1, policy_revision: 5, time_zone: 'UTC', next_date: '2026-10-23' },
      ]);
    });
  },
);
