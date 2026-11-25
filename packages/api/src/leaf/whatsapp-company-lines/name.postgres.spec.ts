import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import {
  WhatsAppRegistryStore,
  WhatsAppAccessStore,
  WhatsAppCompanyPolicyStore,
} from '@librechat/data-schemas';
import type { WhatsAppCompanyLineAdminOptions } from './admin';
import { bootstrapWhatsAppCompanyLineSchema, COMPANY_LINE_SCHEMA_BOOTSTRAP } from './postgres';
import { createWhatsAppCompanyLineAdminRouter } from './admin';
import { WhatsAppCompanyLineStore } from './store';

const url = process.env.TEST_POSTGRES_URL;
const integration = url ? describe : describe.skip;

integration(
  'Number name persistence and actual Admin audit boundary in synthetic PostgreSQL',
  () => {
    const parent = new Pool({ connectionString: url });
    let pool: Pool;
    let store: WhatsAppRegistryStore;
    let lines: WhatsAppCompanyLineStore;
    let existingLineName: Awaited<ReturnType<WhatsAppRegistryStore['getNumberName']>> | undefined;
    let existingLineId: string | undefined;
    let tenantId: string;
    let lineId: string;
    const actorUserId = 'synthetic-admin';
    const input = () => ({
      tenantId,
      lineId,
      displayName: 'Operations mobile',
      expectedRevision: 1,
      auditId: randomUUID(),
      actorUserId,
      reason: 'Synthetic rename verification',
    });
    type Intent = Parameters<WhatsAppCompanyLineStore['recordAdminAuditEvent']>[0];
    const persistIntent = async (
      change: ReturnType<typeof input>,
      overrides: Partial<Intent> = {},
    ) => {
      await lines.recordAdminAuditEvent({
        tenantId: change.tenantId,
        auditId: change.auditId,
        action: 'line.display_name.rename',
        resourceId: change.lineId,
        changedByUserId: change.actorUserId,
        reason: change.reason,
        occurredAt: new Date().toISOString(),
        ...overrides,
      });
    };
    const names = () =>
      pool.query(
        'SELECT previous_display_name,display_name,revision FROM leaf_whatsapp_company.line_display_name_events WHERE tenant_id=$1',
        [tenantId],
      );

    beforeAll(async () => {
      const parsed = new URL(url!);
      if (
        parsed.hostname !== '127.0.0.1' ||
        parsed.port !== '55452' ||
        parsed.pathname !== '/wa_number_test'
      )
        throw new Error('SYNTHETIC_DATABASE_REQUIRED');
      await parent.query('DROP DATABASE IF EXISTS wa_name_test WITH (FORCE)');
      await parent.query('CREATE DATABASE wa_name_test');
      parsed.pathname = '/wa_name_test';
      pool = new Pool({ connectionString: parsed.toString() });
      store = new WhatsAppRegistryStore(pool);
      lines = new WhatsAppCompanyLineStore(pool);
      await pool.query('CREATE SCHEMA leaf_whatsapp_company');
      await pool.query(COMPANY_LINE_SCHEMA_BOOTSTRAP[1]);
      existingLineId = randomUUID();
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.lines (tenant_id,line_id,display_name,created_by_user_id) VALUES ('synthetic-migration',$1,'Original phone','synthetic-admin')`,
        [existingLineId],
      );
      await bootstrapWhatsAppCompanyLineSchema(pool);
      await bootstrapWhatsAppCompanyLineSchema(pool);
      existingLineName = await store.getNumberName('synthetic-migration', existingLineId);
    });
    test('classifies a legacy registration after the schema upgrade', () => {
      expect(existingLineName).toEqual({
        lineId: existingLineId,
        displayName: 'Original phone',
        revision: 1,
      });
    });
    beforeEach(async () => {
      tenantId = randomUUID();
      lineId = randomUUID();
      await lines.createLine({
        tenantId,
        lineId,
        createdByUserId: actorUserId,
        displayName: 'Original phone',
      });
    });
    afterAll(async () => {
      if (pool) await pool.end();
      await parent.end();
    });

    function app() {
      const unexpected = async () => {
        throw new Error('UNEXPECTED_SYNTHETIC_TEST_PATH');
      };
      const api = express();
      api.use(express.json());
      const projectServices: WhatsAppCompanyLineAdminOptions['projectServices'] = {
        listFilexSettings: unexpected,
        setFilexEnabled: unexpected,
        setFilexResource: unexpected,
        listRiverchatSettings: unexpected,
        setRiverchatEnabled: unexpected,
        listBrowserSettings: unexpected,
        isBrowserEnabled: unexpected,
        setBrowserEnabled: unexpected,
      };
      api.use(
        '/admin/whatsapp-company-lines',
        createWhatsAppCompanyLineAdminRouter({
          store: lines,
          projectServices,
          registryStore: store,
          policyStore: new WhatsAppCompanyPolicyStore(pool),
          accessStore: new WhatsAppAccessStore(pool),
          resolveTrustedContext: async () => ({ tenantId, actorUserId }),
          authorize: async () => true,
          recordMutationIntent: (intent) => lines.recordAdminAuditEvent(intent),
          listEnrollments: unexpected,
          enrollLine: unexpected,
          isEligiblePlatformUser: unexpected,
          listEligiblePlatformUsers: unexpected,
          diagnoseBrowserAccess: unexpected,
          listProviderAccounts: unexpected,
          persistMigrationSnapshot: unexpected,
          listMigrationLedger: unexpected,
          resolveIdentityConfirmation: unexpected,
        }),
      );
      return api;
    }

    test('actual route persists its intent once and completes rename including a 2000-character reason', async () => {
      const reason = 'r'.repeat(2000);
      const result = await request(app())
        .put(`/admin/whatsapp-company-lines/lines/${lineId}/display-name`)
        .send({ displayName: 'Route phone', expectedRevision: 1, reason });
      expect(result.status).toBe(200);
      expect(result.body.displayName).toEqual({ lineId, displayName: 'Route phone', revision: 2 });
      expect(
        (
          await pool.query(
            'SELECT audit_id,action,resource_id,changed_by_user_id,reason FROM leaf_whatsapp_company.admin_audit_events WHERE tenant_id=$1',
            [tenantId],
          )
        ).rows,
      ).toEqual([
        {
          audit_id: result.body.auditId,
          action: 'line.display_name.rename',
          resource_id: lineId,
          changed_by_user_id: actorUserId,
          reason,
        },
      ]);
      expect((await names()).rows).toEqual([
        { previous_display_name: 'Original phone', display_name: 'Route phone', revision: 2 },
      ]);
    });

    test('accepts an exact already persisted intent without inserting a duplicate audit', async () => {
      const change = input();
      await persistIntent(change);
      await expect(store.updateNumberName(change)).resolves.toEqual({
        lineId,
        displayName: change.displayName,
        revision: 2,
      });
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM leaf_whatsapp_company.admin_audit_events WHERE tenant_id=$1',
            [tenantId],
          )
        ).rows[0].count,
      ).toBe(1);
    });

    test.each([
      { action: 'company.rename' },
      { resourceId: 'another-line' },
      { changedByUserId: 'another-admin' },
      { reason: 'another reason' },
      { tenantId: 'another-tenant' },
    ])('rejects mismatched persisted intent before name or event write: %j', async (overrides) => {
      const change = input();
      await persistIntent(change, overrides);
      await expect(store.updateNumberName(change)).rejects.toMatchObject({
        code: 'NUMBER_NAME_AUDIT_INVALID',
      });
      expect(await store.getNumberName(tenantId, lineId)).toEqual({
        lineId,
        displayName: 'Original phone',
        revision: 1,
      });
      expect((await names()).rows).toEqual([]);
    });

    test('rejects a missing persisted intent without manufacturing one', async () => {
      await expect(store.updateNumberName(input())).rejects.toMatchObject({
        code: 'NUMBER_NAME_AUDIT_INVALID',
      });
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM leaf_whatsapp_company.admin_audit_events WHERE tenant_id=$1',
            [tenantId],
          )
        ).rows[0].count,
      ).toBe(0);
    });

    test('serializes concurrent edits and writes exactly one name event', async () => {
      const first = input(),
        second = { ...input(), displayName: 'Second edit' };
      await persistIntent(first);
      await persistIntent(second);
      const results = await Promise.allSettled([
        store.updateNumberName(first),
        store.updateNumberName(second),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        status: 'rejected',
        reason: { code: 'DATABASE_WRITE_CONFLICT' },
      });
      expect((await store.getNumberName(tenantId, lineId)).revision).toBe(2);
      expect((await names()).rows).toHaveLength(1);
    });

    test('tenant mismatch cannot read or mutate the number', async () => {
      await expect(store.getNumberName('other-tenant', lineId)).rejects.toMatchObject({
        code: 'COMPANY_LINE_NOT_FOUND',
      });
      const change = { ...input(), tenantId: 'other-tenant' };
      await persistIntent(change);
      await expect(store.updateNumberName(change)).rejects.toMatchObject({
        code: 'COMPANY_LINE_NOT_FOUND',
      });
      expect((await store.getNumberName(tenantId, lineId)).revision).toBe(1);
    });

    test('actual route cannot rename if its persisted intent write fails', async () => {
      await pool.query(
        `CREATE FUNCTION leaf_whatsapp_company.reject_name_intent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_AUDIT_INTENT_FAILURE'; END $$`,
      );
      await pool.query(
        `CREATE TRIGGER reject_name_intent BEFORE INSERT ON leaf_whatsapp_company.admin_audit_events FOR EACH ROW EXECUTE FUNCTION leaf_whatsapp_company.reject_name_intent()`,
      );
      try {
        const result = await request(app())
          .put(`/admin/whatsapp-company-lines/lines/${lineId}/display-name`)
          .send({
            displayName: 'Must not write',
            expectedRevision: 1,
            reason: 'Synthetic intent failure',
          });
        expect(result.status).toBe(503);
        expect(JSON.stringify(result.body)).not.toContain('SYNTHETIC_AUDIT_INTENT_FAILURE');
        expect(await store.getNumberName(tenantId, lineId)).toEqual({
          lineId,
          displayName: 'Original phone',
          revision: 1,
        });
        expect((await names()).rows).toEqual([]);
        expect(
          (
            await pool.query(
              'SELECT count(*)::int AS count FROM leaf_whatsapp_company.admin_audit_events WHERE tenant_id=$1',
              [tenantId],
            )
          ).rows[0].count,
        ).toBe(0);
      } finally {
        await pool.query(
          'DROP TRIGGER reject_name_intent ON leaf_whatsapp_company.admin_audit_events',
        );
        await pool.query('DROP FUNCTION leaf_whatsapp_company.reject_name_intent()');
      }
    });

    test('reusing a consumed audit ID cannot change the name again', async () => {
      const change = input();
      await persistIntent(change);
      await store.updateNumberName(change);
      const before = await store.getNumberName(tenantId, lineId);
      await expect(
        store.updateNumberName({ ...change, displayName: 'Replayed name', expectedRevision: 2 }),
      ).rejects.toMatchObject({ code: '23505' });
      expect(await store.getNumberName(tenantId, lineId)).toEqual(before);
      expect((await names()).rows).toHaveLength(1);
    });

    test('actual route rolls back name and revision if name-event persistence fails', async () => {
      await pool.query(
        `CREATE FUNCTION leaf_whatsapp_company.reject_name_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_AUDIT_EVENT_FAILURE'; END $$`,
      );
      await pool.query(
        `CREATE TRIGGER reject_name_event BEFORE INSERT ON leaf_whatsapp_company.line_display_name_events FOR EACH ROW EXECUTE FUNCTION leaf_whatsapp_company.reject_name_event()`,
      );
      try {
        const result = await request(app())
          .put(`/admin/whatsapp-company-lines/lines/${lineId}/display-name`)
          .send({
            displayName: 'Must roll back',
            expectedRevision: 1,
            reason: 'Synthetic event failure',
          });
        expect(result.status).toBe(503);
        expect(JSON.stringify(result.body)).not.toContain('SYNTHETIC_AUDIT_EVENT_FAILURE');
        expect(await store.getNumberName(tenantId, lineId)).toEqual({
          lineId,
          displayName: 'Original phone',
          revision: 1,
        });
        expect((await names()).rows).toEqual([]);
        expect(
          (
            await pool.query(
              'SELECT count(*)::int AS count FROM leaf_whatsapp_company.admin_audit_events WHERE tenant_id=$1',
              [tenantId],
            )
          ).rows[0].count,
        ).toBe(1);
      } finally {
        await pool.query(
          'DROP TRIGGER reject_name_event ON leaf_whatsapp_company.line_display_name_events',
        );
        await pool.query('DROP FUNCTION leaf_whatsapp_company.reject_name_event()');
      }
    });

    test.each(['', '   ', 'a'.repeat(201), 'bad\0name'])(
      'rejects invalid name before any persistence: %j',
      async (displayName) => {
        await expect(store.updateNumberName({ ...input(), displayName })).rejects.toMatchObject({
          code: 'NUMBER_NAME_INVALID',
        });
        expect((await store.getNumberName(tenantId, lineId)).revision).toBe(1);
      },
    );
  },
);
