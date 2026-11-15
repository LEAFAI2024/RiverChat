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
    roleRestrictedForms: [],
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
        formGroupId: null,
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        title: 'Vendor Staff Registration Form',
        submissionCount: 1,
        schemaJson: JSON.stringify({ fields: [{ key: 'company_name', label: 'Company name' }] }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: null,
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
        formGroupId: null,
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
        archivedAt: null,
        dataJson: JSON.stringify({
          registered_company_name: 'Hillcrest Management Sdn. Bhd.',
          company_type: 'Property Management',
          ssm_registration_no: 'SSM-764',
          sst_registered: 'Yes',
          sst_registration_no: 'SST-764',
          registered_address: '1 Hillcrest Road',
          monday_opening_time: '09:00',
          monday_closing_time: '18:00',
          monday_operating_status: 'Open',
        }),
        sourceReadAt: observedAt,
      },
      {
        groupId: '764',
        formGroupId: null,
        threadId: 'vendor-thread',
        formId: 'vendor-form',
        submissionId: 'vendor-preview',
        title: 'Vendor Staff Registration Form',
        kind: 'vendor_registration',
        submittedAt: '2026-10-20T10:00:00.000Z',
        source: 'form-preview',
        platform: 'web',
        recordStatus: 'preview',
        archivedAt: null,
        dataJson: JSON.stringify({
          company_name: 'Preview vendor',
          company_type: 'Guarding',
          staff_name: 'Preview Contact',
          staff_role: 'Security',
          position: 'Supervisor',
          tel_no: '+60112223333',
          email_address: 'preview@example.test',
        }),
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
  test('limits scheduled sync to configured Groups and rejects malformed Group IDs', async () => {
    const { sync, queries } = createFixture();

    await expect(sync.dueGroups(['764'])).resolves.toEqual([]);
    expect(queries[queries.length - 1]?.sql).toContain('m.group_id=ANY($4::text[])');
    expect(queries[queries.length - 1]?.values).toEqual([
      'tenant-1',
      expect.any(Number),
      expect.any(Number),
      ['764'],
    ]);

    await expect(sync.dueGroups([])).resolves.toEqual([]);
    expect(queries[queries.length - 1]?.values?.[3]).toEqual([]);
    await expect(sync.dueGroups(['0'])).rejects.toMatchObject({ code: 'INVALID_WIKI_GROUP' });
  });

  test('persists verified Group forms and submissions, including explicitly tagged previews', async () => {
    const { sync, queries } = createFixture();

    await sync.bootstrap();
    await expect(sync.syncGroup('764')).resolves.toBe('completed');

    const profileView = queries.find(({ sql }) =>
      sql.includes('CREATE OR REPLACE VIEW leaf_foundation.company_profile_details AS'),
    );
    expect(profileView?.sql).toContain("data_json::jsonb->>'project_1_site_name'");
    expect(profileView?.sql).toContain("data_json::jsonb->>'project_1_emergency_contact'");
    expect(profileView?.sql).toContain("data_json::jsonb->>'lunch_break_start'");
    expect(profileView?.sql).toContain("data_json::jsonb->>'public_holiday_arrangement'");
    const contactsView = queries.find(({ sql }) =>
      sql.includes('CREATE OR REPLACE VIEW leaf_foundation.application_form_contacts AS'),
    );
    expect(contactsView?.sql).toContain('FROM leaf_foundation.company_profiles');
    expect(contactsView?.sql).toContain('FROM leaf_foundation.vendor_staff_contacts');
    expect(contactsView?.sql.match(/form_group_id IS NOT NULL/g)).toHaveLength(3);
    expect(contactsView?.sql).not.toContain('data_json');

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
    const normalizedProfile = queries.find(
      ({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.company_profiles') && sql.includes('VALUES ($1'),
    );
    expect(normalizedProfile?.values).toEqual(
      expect.arrayContaining([
        'Hillcrest Management Sdn. Bhd.',
        'Property Management',
        'SSM-764',
        'SST-764',
        '1 Hillcrest Road',
        'submitted',
      ]),
    );
    expect(normalizedProfile?.values).toHaveLength(29);
    const normalizedHours = queries.filter(
      ({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.company_operating_hour_records') &&
        sql.includes('VALUES ($1'),
    );
    expect(normalizedHours).toHaveLength(7);
    expect(normalizedHours[0]?.values).toEqual(
      expect.arrayContaining(['Monday', '09:00', '18:00', 'Open', 'submitted']),
    );
    expect(normalizedHours[0]?.values).toHaveLength(14);
    const normalizedVendor = queries.find(
      ({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.vendor_company_registrations') &&
        sql.includes('VALUES ($1'),
    );
    expect(normalizedVendor?.values).toEqual(
      expect.arrayContaining(['Preview vendor', 'Guarding', 'preview']),
    );
    expect(normalizedVendor?.values).toHaveLength(14);
    const normalizedContact = queries.find(
      ({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.vendor_staff_contacts') &&
        sql.includes('VALUES ($1'),
    );
    expect(normalizedContact?.values).toEqual(
      expect.arrayContaining([
        'Preview Contact',
        'Security',
        'Supervisor',
        '+60112223333',
        'preview@example.test',
        'preview',
      ]),
    );
    expect(normalizedContact?.values).toHaveLength(18);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('UPDATE leaf_foundation.vendor_staff_contacts SET form_group_id=$6') &&
          values?.[values.length - 1] === null,
      ),
    ).toBe(true);
    expect(normalizedContact?.values).not.toContain('Unknown');
    expect(
      queries.some(
        ({ sql }) =>
          sql.includes('INSERT INTO leaf_foundation.company_profiles') &&
          sql.includes('SELECT tenant_id'),
      ),
    ).toBe(true);
    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(true);
    expect(queries[queries.length - 2]?.sql).toBe('COMMIT');
  });

  test('exports vendor position separately from role and omits pass data from Contacts', async () => {
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({
          rows: [
            {
              group_id: '764',
              submission_id: 'vendor-1',
              source_kind: 'vendor_staff_registration',
              record_status: 'submitted',
              company_name: 'Example Services',
              contact_name: 'Vendor Staff',
              role: 'Maintenance',
              position: 'Site Supervisor',
              phone: '+60112223333',
              email: 'vendor@example.test',
              job_scope: 'Lift maintenance',
              register_date: '2026-10-20',
              submitted_at: '2026-10-20T10:00:00.000Z',
              source_read_at: observedAt,
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              status: 'completed',
              source_completeness: 'complete',
              form_count: 1,
              submission_count: 1,
              started_at: new Date(observedAt),
              finished_at: new Date(observedAt),
              last_completed_at: new Date(observedAt),
            },
          ],
        }),
    };
    const sync = new LeafCompanyFormSync(
      { query: jest.fn() } as unknown as Pool,
      'tenant-1',
      {} as never,
    );

    await expect(sync.exportContacts('764', db as never)).resolves.toMatchObject({
      items: [
        {
          sourceKind: 'vendor_staff_registration',
          role: 'Maintenance',
          position: 'Site Supervisor',
        },
      ],
    });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('position'), ['tenant-1', '764']);
    expect(db.query.mock.calls[0]?.[0]).not.toContain('special_pass');
  });

  test('persists unknown-status submissions as unverified without treating them as current', async () => {
    const source = snapshot();
    source.catalog[1]!.submissionCount = 2;
    source.forms[1]!.submissionCount = 2;
    source.submissions.push({
      ...source.submissions[1]!,
      submissionId: 'vendor-unverified',
      source: 'staff-entry',
      platform: 'web',
      recordStatus: 'unverified',
      dataJson: JSON.stringify({ company_name: 'Unverified vendor' }),
    });
    const { sync, queries } = createFixture(source);

    await sync.bootstrap();
    await expect(sync.syncGroup('764')).resolves.toBe('completed');

    const inserts = queries.filter(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.application_form_submissions'),
    );
    expect(inserts).toHaveLength(3);
    expect(inserts[2]?.values).toContain('unverified');
    expect(
      queries.some(({ sql }) =>
        sql.includes("CHECK (record_status IN ('submitted','preview','archived','unverified'))"),
      ),
    ).toBe(true);
  });

  test('rejects a smoke-test record mislabeled as submitted', async () => {
    const source = snapshot();
    source.submissions[1]!.source = 'staff-entry';
    source.submissions[1]!.platform = 'smoke-test';
    source.submissions[1]!.recordStatus = 'submitted';
    const { sync, queries } = createFixture(source);

    await expect(sync.syncGroup('764')).resolves.toBe('failed');

    expect(queries.some(({ sql }) => sql === 'ROLLBACK')).toBe(true);
    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(false);
  });

  test('accepts archived source records without an archive timestamp', async () => {
    const source = snapshot();
    source.submissions[0]!.recordStatus = 'archived';
    const { sync, queries } = createFixture(source);

    await expect(sync.syncGroup('764')).resolves.toBe('completed');
    expect(
      queries.find(({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.application_form_submissions'),
      )?.values,
    ).toContain('archived');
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

  test('withholds unverified answers from SQL and marks source completeness unestablished', async () => {
    const formJson = JSON.stringify({ fields: [{ key: 'company_name' }] });
    const formHash = createHash('sha256').update(formJson).digest('hex');
    const submittedAt = '2026-10-20T01:00:00.000Z';
    const dataJson = JSON.stringify({ company_name: 'Unverified company answer' });
    const sourceHash = createHash('sha256')
      .update(
        JSON.stringify({
          submittedAt,
          source: 'staff-entry',
          platform: 'web',
          recordStatus: 'unverified',
          archivedAt: null,
          data: JSON.parse(dataJson) as unknown,
        }),
      )
      .digest('hex');
    const sourceTime = new Date(observedAt);
    const query = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            status: 'completed',
            source_completeness: 'not_established',
            form_count: 1,
            submission_count: 1,
            started_at: sourceTime,
            finished_at: sourceTime,
            last_completed_at: sourceTime,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            form_group_id: '764',
            thread_id: 'vendor-thread',
            form_id: 'vendor-form',
            title: 'Vendor Staff Registration Form',
            submission_count: 1,
            schema_json: formJson,
            schema_hash: formHash,
            source_read_at: sourceTime,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            form_group_id: '764',
            thread_id: 'vendor-thread',
            form_id: 'vendor-form',
            title: 'Vendor Staff Registration Form',
            form_kind: 'vendor_registration',
            submission_count: 1,
            schema_json: formJson,
            schema_hash: formHash,
            source_read_at: sourceTime,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            form_group_id: '764',
            thread_id: 'vendor-thread',
            form_id: 'vendor-form',
            submission_id: 'vendor-unknown-status',
            form_title: 'Vendor Staff Registration Form',
            form_kind: 'vendor_registration',
            submitted_at: new Date(submittedAt),
            source: 'staff-entry',
            platform: 'web',
            record_status: 'unverified',
            archived_at: null,
            data_json: dataJson,
            source_hash: sourceHash,
            source_read_at: sourceTime,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            status: 'completed',
            source_completeness: 'complete',
            form_count: 1,
            submission_count: 1,
            started_at: sourceTime,
            finished_at: sourceTime,
            last_completed_at: sourceTime,
          },
        ],
      });
    const sync = new LeafCompanyFormSync({ query } as unknown as Pool, 'tenant-1', {} as never);

    await expect(sync.exportForSql('764')).resolves.toMatchObject({
      rows: [],
      sourceCompleteness: 'not_established',
    });
    expect(query).toHaveBeenCalledTimes(4);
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
          archivedAt: null,
          data: JSON.parse(dataJson) as unknown,
        }),
      )
      .digest('hex');
    const query = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            status: 'completed',
            source_completeness: 'complete',
            form_count: 1,
            submission_count: 1,
            started_at: new Date(observedAt),
            finished_at: new Date(observedAt),
            last_completed_at: new Date(observedAt),
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            group_id: '764',
            form_group_id: '764',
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
            form_group_id: '764',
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
            form_group_id: '764',
            thread_id: 'hours-thread',
            form_id: 'hours-form',
            submission_id: 'hours-1',
            form_title: 'Business Operating Hours Form',
            form_kind: 'business_operating_hours',
            submitted_at: new Date(submittedAt),
            source: 'staff-entry',
            platform: 'web',
            record_status: 'submitted',
            archived_at: null,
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
    expect(query).toHaveBeenCalledTimes(4);
    expect(submissionHash).not.toBe('incorrect-hash');
  });
});
