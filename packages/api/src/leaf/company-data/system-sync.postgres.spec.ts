import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { CompanyFormSnapshot } from './types';
import { getIsolatedPostgresTestDatabaseURL } from '../login/postgres-test-guard';
import { LeafCompanyFormSync } from './system-sync';
import { LeafCompanyFormClient } from './client';

const enabled = process.env.LEAF_COMPANY_FORM_PG_TEST === '1';
const databaseUrl = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL, '55440');
if (enabled && !databaseUrl) throw new Error('LEAF_TEST_DATABASE_URL_REQUIRED');
const integration = enabled ? describe : describe.skip;

const observedAt = '2026-11-05T00:00:00.000Z';

function snapshot(
  completeness: CompanyFormSnapshot['sourceCompleteness'],
  variant: 'initial' | 'partial' | 'invalid-complete' | 'cleanup' | 'restricted',
): CompanyFormSnapshot {
  const companyForm = {
    groupId: '764',
    formGroupId: '764',
    threadId: 'company-thread',
    formId: 'company-form',
    title: 'Company Profile & Operating Details',
    submissionCount: 1,
    schemaJson: JSON.stringify({ fields: [{ key: 'registered_company_name' }] }),
    sourceReadAt: observedAt,
  };
  const vendorForm = {
    groupId: '764',
    formGroupId: '765',
    threadId: 'vendor-thread',
    formId: 'vendor-form',
    title: 'Vendor Staff Registration Form',
    kind: 'vendor_registration' as const,
    submissionCount: variant === 'cleanup' ? 1 : 2,
    schemaJson: JSON.stringify({ fields: [{ key: 'staff_name' }] }),
    sourceReadAt: observedAt,
  };
  const vendorCatalog = {
    groupId: vendorForm.groupId,
    formGroupId: vendorForm.formGroupId,
    threadId: vendorForm.threadId,
    formId: vendorForm.formId,
    title: vendorForm.title,
    submissionCount: vendorForm.submissionCount,
    schemaJson: vendorForm.schemaJson,
    sourceReadAt: vendorForm.sourceReadAt,
  };
  let catalog = [vendorCatalog];
  if (variant === 'initial') catalog = [companyForm, vendorCatalog];
  if (variant === 'restricted') catalog = [companyForm];
  const forms = variant === 'restricted' ? [] : [vendorForm];
  let submissions = [
    {
      groupId: '764',
      formGroupId: vendorForm.formGroupId,
      threadId: 'vendor-thread',
      formId: 'vendor-form',
      submissionId: 'vendor-submission-1',
      title: vendorForm.title,
      kind: vendorForm.kind,
      submittedAt: '2026-11-03T09:00:00.000Z',
      source: 'staff-entry',
      platform: 'wiki-form',
      recordStatus: 'submitted' as const,
      archivedAt: null,
      dataJson: JSON.stringify({
        staff_name: variant === 'partial' ? 'Updated Staff Name' : 'Uncommitted Name',
      }),
      sourceReadAt: observedAt,
    },
  ];
  if (variant === 'initial')
    submissions = [
      {
        groupId: '764',
        formGroupId: vendorForm.formGroupId,
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        submissionId: 'vendor-submission-1',
        title: vendorForm.title,
        kind: vendorForm.kind,
        submittedAt: '2026-11-02T09:00:00.000Z',
        source: 'staff-entry',
        platform: 'wiki-form',
        recordStatus: 'submitted' as const,
        archivedAt: null,
        dataJson: JSON.stringify({ staff_name: 'Original Staff Name' }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: vendorForm.formGroupId,
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        submissionId: 'vendor-submission-2',
        title: vendorForm.title,
        kind: vendorForm.kind,
        submittedAt: '2026-11-02T10:00:00.000Z',
        source: 'staff-entry',
        platform: 'wiki-form',
        recordStatus: 'submitted' as const,
        archivedAt: null,
        dataJson: JSON.stringify({ staff_name: 'Omitted Staff Name' }),
        sourceReadAt: observedAt,
      },
    ];
  if (variant === 'restricted') submissions = [];

  return {
    groupId: '764',
    observedAt,
    sourceCompleteness: completeness,
    roleRestrictedForms:
      variant === 'restricted' ? [{ threadId: 'vendor-thread', formId: 'vendor-form' }] : [],
    catalog,
    forms,
    submissions,
  };
}

integration('Wiki company form sync in isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const tenantId = `company-form-test-${randomUUID()}`;
  let currentSnapshot = snapshot('complete', 'initial');
  const source = { readGroup: jest.fn(async () => currentSnapshot) };
  const sync = new LeafCompanyFormSync(pool, tenantId, source as never);
  let initialized = false;

  beforeAll(async () => {
    const check = await pool.query('SELECT current_database() AS name');
    if (check.rows[0]?.name !== 'leaf_foundation_test')
      throw new Error('COMPANY_FORM_TEST_REQUIRES_TASK_OWNED_DATABASE');
    await pool.query('CREATE SCHEMA IF NOT EXISTS leaf_foundation');
    await pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.identities (
      tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
      email text NOT NULL, name text NOT NULL, verified_at timestamptz NOT NULL,
      PRIMARY KEY (tenant_id,river_user_id), UNIQUE (tenant_id,leaf_user_id)
    )`);
    await pool.query(
      `INSERT INTO leaf_foundation.identities (
         tenant_id,river_user_id,leaf_user_id,email,name,verified_at
       ) VALUES ($1,'river-company-form-test','leaf-company-form-test',
                'company-form-test@example.invalid','Company Form Test','2026-11-05T00:00:00.000Z')`,
      [tenantId],
    );
    await pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.memberships (
      tenant_id text NOT NULL, river_user_id text NOT NULL, group_id text NOT NULL,
      name text NOT NULL, roles jsonb NOT NULL, verified_at timestamptz NOT NULL,
      revoked_at timestamptz, PRIMARY KEY (tenant_id,river_user_id,group_id),
      FOREIGN KEY (tenant_id,river_user_id)
        REFERENCES leaf_foundation.identities (tenant_id,river_user_id)
    )`);
    await pool.query(
      `INSERT INTO leaf_foundation.memberships (
         tenant_id,river_user_id,group_id,name,roles,verified_at,revoked_at
       ) VALUES ($1,'river-company-form-test','764','Hillcrest','["ROLE_MANAGER"]',
                '2026-11-05T00:00:00.000Z',NULL)`,
      [tenantId],
    );
    initialized = true;
    await sync.bootstrap();
    await pool.query('DROP VIEW IF EXISTS leaf_foundation.company_profile_details');
    await pool.query('DROP VIEW IF EXISTS leaf_foundation.company_operating_hours');
    await pool.query(`ALTER TABLE leaf_foundation.application_form_catalog
      DROP COLUMN form_group_id`);
    await pool.query(`ALTER TABLE leaf_foundation.application_forms
      DROP COLUMN form_group_id`);
    await pool.query(`ALTER TABLE leaf_foundation.application_form_submissions
      DROP COLUMN form_group_id`);
    await sync.bootstrap();
  });

  afterAll(async () => {
    try {
      if (initialized) {
        for (const table of [
          'company_operating_hour_records',
          'vendor_staff_contacts',
          'vendor_company_registrations',
          'company_profiles',
          'application_form_submissions',
          'application_forms',
          'application_form_catalog',
          'application_form_sync_runs',
          'memberships',
          'identities',
        ]) {
          const exists = await pool.query<{ present: boolean }>(
            'SELECT to_regclass($1) IS NOT NULL AS present',
            [`leaf_foundation.${table}`],
          );
          if (exists.rows[0]?.present)
            await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id=$1`, [tenantId]);
        }
      }
    } finally {
      await pool.end();
    }
  });

  test('retains source-backed submission identity when a partial Group snapshot omits a form', async () => {
    await expect(sync.syncGroup('764')).resolves.toBe('completed');

    currentSnapshot = snapshot('not_established', 'partial');
    await expect(sync.syncGroup('764')).resolves.toBe('partial');

    const exported = await sync.exportForSql('764');
    expect(exported.sourceCompleteness).toBe('not_established');
    expect(exported.catalog.map(({ formId }) => formId).sort()).toEqual([
      'company-form',
      'vendor-form',
    ]);
    expect(exported.forms.map(({ formId }) => formId)).toEqual(['vendor-form']);
    expect(exported.forms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ groupId: '764', formGroupId: '765', formId: 'vendor-form' }),
      ]),
    );
    expect(exported.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          groupId: '764',
          formGroupId: '765',
          threadId: 'vendor-thread',
          formId: 'vendor-form',
          submissionId: 'vendor-submission-1',
          source: 'staff-entry',
          dataJson: JSON.stringify({ staff_name: 'Updated Staff Name' }),
        }),
        expect.objectContaining({
          groupId: '764',
          threadId: 'vendor-thread',
          formId: 'vendor-form',
          submissionId: 'vendor-submission-2',
          source: 'staff-entry',
          dataJson: JSON.stringify({ staff_name: 'Omitted Staff Name' }),
        }),
      ]),
    );
    const otherTenant = new LeafCompanyFormSync(pool, `${tenantId}-other`, source as never);
    await expect(otherTenant.exportForSql('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_READ_NOT_VERIFIED',
    });
  });

  test('deactivates prior restricted form, answer and normalized rows while preserving accessible form metadata', async () => {
    currentSnapshot = snapshot('complete', 'initial');
    await expect(sync.syncGroup('764')).resolves.toBe('completed');

    currentSnapshot = snapshot('not_established', 'restricted');
    const result = await sync.syncGroup('764');
    const latestRun = await pool.query<{ status: string; error_code: string | null }>(
      `SELECT status,error_code FROM leaf_foundation.application_form_sync_runs
       WHERE tenant_id=$1 AND group_id=$2 ORDER BY started_at DESC LIMIT 1`,
      [tenantId, '764'],
    );
    expect({ result, run: latestRun.rows[0] }).toEqual({
      result: 'partial',
      run: expect.objectContaining({ status: 'partial', error_code: null }),
    });

    for (const table of [
      'application_form_catalog',
      'application_forms',
      'application_form_submissions',
      'vendor_company_registrations',
      'vendor_staff_contacts',
    ]) {
      const active = await pool.query<{ count: string }>(
        `SELECT count(*) AS count FROM leaf_foundation.${table}
         WHERE tenant_id=$1 AND group_id=$2 AND thread_id=$3 AND form_id=$4 AND active=true`,
        [tenantId, '764', 'vendor-thread', 'vendor-form'],
      );
      expect(active.rows[0]?.count).toBe('0');
    }
    const exported = await sync.exportForSql('764');
    expect(exported.sourceCompleteness).toBe('not_established');
    expect(exported.catalog.map(({ formId }) => formId)).not.toContain('vendor-form');
    expect(exported.forms.map(({ formId }) => formId)).not.toContain('vendor-form');
    expect(exported.rows.map(({ formId }) => formId)).not.toContain('vendor-form');
  });

  test('rejects a complete snapshot whose source counts disagree', async () => {
    currentSnapshot = snapshot('complete', 'invalid-complete');
    await expect(sync.syncGroup('764')).resolves.toBe('failed');

    await expect(sync.exportForSql('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_READ_NOT_VERIFIED',
    });
  });

  test('rolls back upserts and earlier cleanup when submission cleanup fails', async () => {
    currentSnapshot = snapshot('complete', 'initial');
    await expect(sync.syncGroup('764')).resolves.toBe('completed');
    const suffix = randomUUID().replaceAll('-', '');
    const functionName = `test_form_cleanup_${suffix}`;
    const triggerName = `test_form_cleanup_${suffix}`;
    try {
      await pool.query(`CREATE FUNCTION leaf_foundation.${functionName}() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF OLD.tenant_id='${tenantId}' AND NEW.active=false THEN
            RAISE EXCEPTION 'TEST_FORM_CLEANUP_FAILURE';
          END IF;
          RETURN NEW;
        END $$`);
      await pool.query(`CREATE TRIGGER ${triggerName}
        BEFORE UPDATE OF active ON leaf_foundation.application_form_submissions
        FOR EACH ROW EXECUTE FUNCTION leaf_foundation.${functionName}()`);
      currentSnapshot = snapshot('complete', 'cleanup');
      await expect(sync.syncGroup('764')).resolves.toBe('failed');
    } finally {
      await pool.query(
        `DROP TRIGGER IF EXISTS ${triggerName} ON leaf_foundation.application_form_submissions`,
      );
      await pool.query(`DROP FUNCTION IF EXISTS leaf_foundation.${functionName}()`);
    }

    await expect(sync.exportForSql('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_READ_NOT_VERIFIED',
    });
  });

  test('stores Group 764 rows with an unknown source owner and blocks unverified export', async () => {
    currentSnapshot = snapshot('complete', 'initial');
    currentSnapshot.catalog.forEach((entry) => {
      entry.formGroupId = null;
    });
    currentSnapshot.forms.forEach((entry) => {
      entry.formGroupId = null;
    });
    currentSnapshot.submissions.forEach((entry) => {
      entry.formGroupId = null;
    });

    await expect(sync.syncGroup('764')).resolves.toBe('completed');
    const stored = await pool.query<{ group_id: string; form_group_id: string | null }>(
      `SELECT group_id, form_group_id FROM leaf_foundation.application_form_submissions
       WHERE tenant_id=$1 AND group_id=$2 AND active=true`,
      [tenantId, '764'],
    );
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows.every((row) => row.group_id === '764' && row.form_group_id === null)).toBe(
      true,
    );
    await expect(sync.exportForSql('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_VISIBILITY_NOT_VERIFIED',
    });
  });

  test('syncs a Hillcrest-shaped MCP response through the client to PostgreSQL', async () => {
    const fetchImpl: typeof fetch = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body)) as {
          id: string;
          params: { name: string; arguments: Record<string, unknown> };
        };
        const form = {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          visible_to_roles: [],
          submission_count: 1,
        };
        const responses: Record<string, unknown> = {
          sop_smartio_list_forms: {
            ok: true,
            status: 200,
            group_id: '764',
            count: 1,
            forms: [form],
          },
          sop_smartio_get_form: {
            ok: true,
            status: 200,
            thread_id: form.thread_id,
            form_id: form.form_id,
            fields: [],
          },
          sop_smartio_list_submissions: {
            ok: true,
            status: 200,
            count: 1,
            filters: { group_id: '764' },
            submissions: [
              {
                id: 'synthetic-preview',
                group_id: '764',
                submitted_at: '2026-10-16T11:46:09+08:00',
                source: 'form-preview',
                platform: 'form-preview',
                data: { example: 'preview' },
              },
            ],
          },
        };
        const response = responses[request.params.name];
        if (!response) throw new Error('Unexpected test tool');
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: { content: [{ type: 'text', text: JSON.stringify(response) }] },
          }),
          { status: 200 },
        );
      },
      { preconnect: () => {} },
    );
    const sourceClient = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'synthetic-token',
      fetchImpl,
    );
    const pipeline = new LeafCompanyFormSync(pool, tenantId, sourceClient);
    await expect(pipeline.syncGroup('764')).resolves.toBe('completed');
    const result = await pool.query<{
      group_id: string;
      form_group_id: string | null;
      record_status: string;
    }>(
      `SELECT group_id, form_group_id, record_status FROM leaf_foundation.application_form_submissions
       WHERE tenant_id=$1 AND group_id=$2 AND submission_id=$3 AND active=true`,
      [tenantId, '764', 'synthetic-preview'],
    );
    expect(result.rows).toEqual([
      { group_id: '764', form_group_id: null, record_status: 'preview' },
    ]);
    await expect(pipeline.exportForSql('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_VISIBILITY_NOT_VERIFIED',
    });
  });

  const liveSource = process.env.LEAF_COMPANY_FORM_LIVE_TEST === '1' ? describe : describe.skip;
  liveSource('live Wiki source', () => {
    test('fails closed until live Wiki source roles are mapped to RiverChat access', async () => {
      const token = process.env.LEAF_COMPANY_FORM_LIVE_TOKEN;
      if (!token) throw new Error('LIVE_WIKI_TEST_TOKEN_REQUIRED');
      const sourceClient = new LeafCompanyFormClient(
        'https://doc.leaf.com.my/api/ai/sop/mcp',
        () => token,
      );
      const pipeline = new LeafCompanyFormSync(pool, tenantId, sourceClient);
      await expect(pipeline.syncGroup('764')).resolves.toBe('failed');
      const failure = await pool.query<{ error_code: string | null }>(
        `SELECT error_code FROM leaf_foundation.application_form_sync_runs
         WHERE tenant_id=$1 AND group_id=$2 ORDER BY started_at DESC LIMIT 1`,
        [tenantId, '764'],
      );
      expect(failure.rows[0]?.error_code).toBe('WIKI_FORM_ROLE_ACCESS_UNVERIFIED');
      const submissions = await pool.query<{ count: string }>(
        `SELECT count(*) AS count FROM leaf_foundation.application_form_submissions
         WHERE tenant_id=$1 AND group_id=$2 AND active=true`,
        [tenantId, '764'],
      );
      expect(Number(submissions.rows[0].count)).toBe(0);
    }, 120_000);
  });
});
