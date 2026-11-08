import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { CompanyFormSnapshot } from './types';
import { FoundationError } from '../foundation/types';
import { LeafCompanyFormSync } from './system-sync';

const observedAt = '2026-10-20T10:00:00.000Z';

function snapshot(
  sourceCompleteness: CompanyFormSnapshot['sourceCompleteness'] = 'complete',
): CompanyFormSnapshot {
  return {
    groupId: '764',
    observedAt,
    sourceCompleteness,
    catalog: [
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'hours-thread',
        formId: 'hours-form',
        title: 'Business Operating Hours Form',
        submissionCount: sourceCompleteness === 'complete' ? 1 : 2,
        schemaJson: JSON.stringify({ fields: [{ key: 'opening', label: 'Opening time' }] }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        title: 'Vendor Staff Registration Form',
        submissionCount: 1,
        schemaJson: JSON.stringify({ fields: [{ key: 'company_name', label: 'Company name' }] }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'blank-thread',
        formId: 'blank-form',
        title: 'Blank Form',
        submissionCount: 0,
        schemaJson: JSON.stringify({ fields: [{ key: 'details' }] }),
        sourceReadAt: observedAt,
      },
    ],
    forms: [
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'hours-thread',
        formId: 'hours-form',
        title: 'Business Operating Hours Form',
        kind: 'business_operating_hours',
        submissionCount: sourceCompleteness === 'complete' ? 1 : 2,
        schemaJson: JSON.stringify({ fields: [{ key: 'opening', label: 'Opening time' }] }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        title: 'Vendor Staff Registration Form',
        kind: 'vendor_registration',
        submissionCount: 1,
        schemaJson: JSON.stringify({ fields: [{ key: 'company_name', label: 'Company name' }] }),
        sourceReadAt: observedAt,
      },
    ],
    submissions: [
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'hours-thread',
        formId: 'hours-form',
        submissionId: 'hours-1',
        title: 'Business Operating Hours Form',
        kind: 'business_operating_hours',
        submittedAt: '2026-10-20T09:00:00+08:00',
        source: 'staff-entry',
        platform: 'web',
        recordStatus: 'submitted',
        dataJson: JSON.stringify({ opening: '09:00', closing: '18:00' }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: '764',
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        submissionId: 'vendor-preview',
        title: 'Vendor Staff Registration Form',
        kind: 'vendor_registration',
        submittedAt: '2026-10-20T10:00:00.000Z',
        source: 'form-preview',
        platform: 'web',
        recordStatus: 'preview',
        dataJson: JSON.stringify({ company_name: 'Preview vendor' }),
        sourceReadAt: observedAt,
      },
    ],
  };
}

function createFixture(sourceSnapshot = snapshot()) {
  const queries: { sql: string; values?: unknown[] }[] = [];
  const query = jest.fn(async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }], rowCount: 1 };
    if (sql.includes('FROM leaf_foundation.memberships') && sql.includes('LIMIT 1'))
      return { rows: [{ allowed: 1 }], rowCount: 1 };
    if (sql.includes('pg_advisory_unlock'))
      return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const pool = {
    query,
    connect: jest.fn(async () => ({ query, release: jest.fn() })),
  } as unknown as Pool;
  const client = { readGroup: jest.fn().mockResolvedValue(sourceSnapshot) };
  const sync = new LeafCompanyFormSync(pool, 'tenant-1', client as never);
  return { sync, client, queries, query, pool };
}

describe('system-owned Wiki application form sync', () => {
  test('stores an unknown source owner without replacing it with the query Group', async () => {
    const data = snapshot();
    data.catalog.forEach((row) => {
      row.formGroupId = null;
    });
    data.forms.forEach((row) => {
      row.formGroupId = null;
    });
    data.submissions.forEach((row) => {
      row.formGroupId = null;
    });
    const { sync, queries } = createFixture(data);

    await expect(sync.syncGroup('764')).resolves.toBe('completed');
    const inserts = queries.filter(({ sql }) =>
      /INSERT INTO leaf_foundation\.application_form(?:_catalog|_submissions|s)/.test(sql),
    );
    expect(inserts.length).toBeGreaterThan(0);
    expect(inserts.every(({ values }) => values?.[1] === '764' && values?.[4] === null)).toBe(true);
  });

  test('does not export a catalog with an unknown source owner before visibility is verified', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ form_group_id: null }] });
    const sync = new LeafCompanyFormSync({ query } as unknown as Pool, 'tenant-1', {} as never);
    await expect(sync.exportForSql('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_VISIBILITY_NOT_VERIFIED',
    });
  });

  test('persists verified Group forms and submissions, including explicitly tagged previews', async () => {
    const { sync, queries } = createFixture();

    await expect(sync.syncGroup('764')).resolves.toBe('completed');

    const insertForms = queries.filter(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.application_forms'),
    );
    const insertSubmissions = queries.filter(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.application_form_submissions'),
    );
    expect(insertForms).toHaveLength(2);
    expect(
      queries.filter(({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.application_form_catalog'),
      ),
    ).toHaveLength(3);
    expect(insertSubmissions).toHaveLength(2);
    expect(insertSubmissions[0]?.values).toContain('submitted');
    expect(insertSubmissions[1]?.values).toContain('preview');
    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(true);
    expect(queries[queries.length - 2]?.sql).toBe('COMMIT');
  });

  test('keeps prior active records when source completeness is not established', async () => {
    const { sync, queries } = createFixture(snapshot('not_established'));

    await expect(sync.syncGroup('764')).resolves.toBe('partial');

    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(false);
    expect(queries.some(({ sql }) => sql === 'COMMIT')).toBe(true);
  });

  test('records source failure and never runs stale-record cleanup', async () => {
    const { sync, client, queries } = createFixture();
    client.readGroup.mockRejectedValue(new FoundationError('WIKI_FORM_SOURCE_UNAVAILABLE'));

    await expect(sync.syncGroup('764')).resolves.toBe('failed');

    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(false);
    expect(
      queries.find(({ sql }) => sql.includes("SET status='failed',error_code=$2"))?.values,
    ).toEqual([expect.any(String), 'WIKI_FORM_SOURCE_UNAVAILABLE']);
    expect(queries.some(({ sql }) => sql === 'BEGIN')).toBe(false);
  });

  test('rejects a complete snapshot whose source count disagrees with its records', async () => {
    const invalid = snapshot();
    invalid.forms[0]!.submissionCount = 2;
    const { sync, queries } = createFixture(invalid);

    await expect(sync.syncGroup('764')).resolves.toBe('failed');

    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(false);
    expect(queries.some(({ sql }) => sql === 'ROLLBACK')).toBe(true);
  });

  test('holds an active membership read lock for the SQL export and rolls back after revocation', async () => {
    const { sync, query } = createFixture();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM leaf_foundation.memberships') && sql.includes('FOR SHARE'))
        return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    });

    await expect(
      sync.withAuthorizedGroupRead(
        {
          tenantId: 'tenant-1',
          riverUserId: 'river-user-1',
          leafUserId: '27',
          sessionId: 'a'.repeat(64),
        },
        '764',
        async () => 'must not read',
      ),
    ).rejects.toMatchObject({ code: 'GROUP_NOT_AUTHORIZED' });

    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR SHARE'), [
      'tenant-1',
      'river-user-1',
      '764',
    ]);
    expect(query).toHaveBeenCalledWith('ROLLBACK');
  });

  test('detects tampered persisted form schema and submission answers before SQL export', async () => {
    const formJson = JSON.stringify({ fields: [{ key: 'opening' }] });
    const formHash = createHash('sha256').update(formJson).digest('hex');
    const submittedAt = '2026-10-20T01:00:00.000Z';
    const dataJson = JSON.stringify({ opening: '09:00' });
    const submissionHash = createHash('sha256')
      .update(
        JSON.stringify({
          submittedAt,
          source: 'staff-entry',
          platform: 'web',
          recordStatus: 'submitted',
          data: JSON.parse(dataJson) as unknown,
        }),
      )
      .digest('hex');
    const query = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            thread_id: 'hours-thread',
            form_id: 'hours-form',
            title: 'Business Operating Hours Form',
            submission_count: 1,
            schema_json: formJson,
            schema_hash: formHash,
            source_read_at: new Date(observedAt),
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            thread_id: 'hours-thread',
            form_id: 'hours-form',
            title: 'Business Operating Hours Form',
            form_kind: 'business_operating_hours',
            submission_count: 1,
            schema_json: formJson,
            schema_hash: formHash,
            source_read_at: new Date(observedAt),
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            thread_id: 'hours-thread',
            form_id: 'hours-form',
            submission_id: 'hours-1',
            form_title: 'Business Operating Hours Form',
            form_kind: 'business_operating_hours',
            submitted_at: new Date(submittedAt),
            source: 'staff-entry',
            platform: 'web',
            record_status: 'submitted',
            data_json: dataJson,
            source_hash: 'incorrect-hash',
            source_read_at: new Date(observedAt),
          },
        ],
      });
    const sync = new LeafCompanyFormSync({ query } as unknown as Pool, 'tenant-1', {} as never);

    await expect(sync.exportForSql('764')).rejects.toMatchObject({
      code: 'INVALID_STORED_WIKI_FORM',
    });
    expect(query).toHaveBeenCalledTimes(3);
    expect(submissionHash).not.toBe('incorrect-hash');
  });
});
