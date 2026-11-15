import { LeafCompanyFormClient } from './client';

function createFetch(responses: unknown[]) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const fetchImpl: typeof fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as {
        id: string;
        params: { name: string; arguments: Record<string, unknown> };
      };
      calls.push({ name: request.params.name, args: request.params.arguments });
      const response = responses.shift();
      let result = response;
      if (Array.isArray(response)) {
        if (request.params.name === 'sop_smartio_list_forms') {
          result = {
            ok: true,
            status: 200,
            group_id: request.params.arguments.group_id,
            count: response.length,
            forms: response.map((form) => ({ visible_to_roles: [], ...form })),
          };
        } else if (request.params.name === 'sop_smartio_list_submissions') {
          result = {
            ok: true,
            status: 200,
            group_id: request.params.arguments.group_id,
            count: response.length,
            filters: { group_id: request.params.arguments.group_id },
            submissions: response,
          };
        } else {
          result = response.map((row) => ({ ok: true, status: 200, ...row }))[0];
        }
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
    { preconnect: () => {} },
  );
  return { fetchImpl, calls };
}

function formsEnvelope(forms: unknown[], groupId: string | number = 764, count = forms.length) {
  return {
    ok: true,
    status: 200,
    group_id: groupId,
    count,
    forms: forms.map((form) => ({ visible_to_roles: [], ...(form as Record<string, unknown>) })),
  };
}

function submissionsEnvelope(
  submissions: unknown[],
  groupId: string | number = 764,
  count = submissions.length,
) {
  return {
    ok: true,
    status: 200,
    group_id: groupId,
    count,
    filters: { group_id: groupId },
    submissions,
  };
}

describe('LeafCompanyFormClient', () => {
  test('tags previews and keeps smoke-test submissions unverified', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: 764,
          form_group_id: 764,
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          title: 'Business Operating Hours Form',
          submission_count: 1,
        },
        {
          group_id: '764',
          form_group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 2,
        },
        {
          group_id: '764',
          form_group_id: '764',
          thread_id: 'other-thread',
          form_id: 'other',
          title: 'Other Form',
          submission_count: 0,
        },
      ],
      [{ group_id: 764, thread_id: 'hours-thread', form_id: 'hours-form', fields: [] }],
      [{ group_id: 764, thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      [
        {
          group_id: 764,
          thread_id: 'other-thread',
          form_id: 'other',
          fields: [{ key: 'details' }],
        },
      ],
      [
        {
          group_id: '764',
          form_group_id: '764',
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          submission_id: 'hours-submission',
          submitted_at: '2026-10-20T09:00:00+08:00',
          source: 'form-preview',
          platform: 'form-preview',
          data: { opening: '09:00', closing: '18:00' },
        },
      ],
      [
        {
          group_id: '764',
          form_group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          submission_id: 37,
          submitted_at: '2026-10-20T10:00:00Z',
          status: 'active',
          source: 'staff-entry',
          platform: 'web',
          data: { company_name: 'Example Services' },
        },
        {
          group_id: '764',
          form_group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          submission_id: 'vendor-smoke-test',
          submitted_at: '2026-10-20T11:00:00Z',
          status: 'active',
          source: 'staff-entry',
          platform: 'smoke-test',
          data: { company_name: 'Test-only vendor' },
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    const snapshot = await client.readGroup('764');

    expect(snapshot.sourceCompleteness).toBe('not_established');
    expect(snapshot.forms.map(({ kind }) => kind)).toEqual([
      'business_operating_hours',
      'vendor_registration',
    ]);
    expect(snapshot.catalog.map(({ title }) => title)).toEqual([
      'Business Operating Hours Form',
      'Vendor Staff Registration Form',
      'Other Form',
    ]);
    expect(snapshot.catalog[2]).toMatchObject({ submissionCount: 0, formId: 'other' });
    expect(snapshot.catalog.map(({ formGroupId }) => formGroupId)).toEqual(['764', '764', '764']);
    expect(snapshot.submissions.map(({ recordStatus }) => recordStatus)).toEqual([
      'preview',
      'submitted',
      'unverified',
    ]);
    expect(snapshot.submissions.map(({ formGroupId }) => formGroupId)).toEqual([
      '764',
      '764',
      '764',
    ]);
    expect(JSON.parse(snapshot.submissions[0].dataJson)).toEqual({
      opening: '09:00',
      closing: '18:00',
    });
    expect(calls.map(({ name }) => name)).toEqual([
      'sop_smartio_list_forms',
      'sop_smartio_get_form',
      'sop_smartio_get_form',
      'sop_smartio_get_form',
      'sop_smartio_list_submissions',
      'sop_smartio_list_submissions',
    ]);
    expect(calls[4].args).toMatchObject({ group_id: '764', include_data: true, limit: 200 });
  });

  test('requires explicit form sharing and submitter Group when source owners are absent', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: '',
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
        {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          title: 'Business Operating Hours Form',
          submission_count: 1,
        },
      ],
      [{ group_id: '', thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      [{ group_id: null, thread_id: 'hours-thread', form_id: 'hours-form', fields: [] }],
      [
        {
          group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          submission_id: 'vendor-submission',
          submitted_at: '2026-10-20T10:00:00Z',
          data: { staff_name: 'Example Staff' },
        },
      ],
      [
        {
          group_id: '764',
          form_group_id: '',
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          submission_id: 'hours-submission',
          submitted_at: '2026-10-20T09:00:00Z',
          data: { monday_opening_time: '09:00' },
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    const snapshot = await client.readGroup('764');

    expect(snapshot.sourceCompleteness).toBe('not_established');
    expect(snapshot.forms).toHaveLength(2);
    expect(
      snapshot.forms.every((form) => form.groupId === '764' && form.formGroupId === null),
    ).toBe(true);
    expect(snapshot.submissions).toHaveLength(2);
    expect(snapshot.submissions.every((submission) => submission.groupId === '764')).toBe(true);
    expect(snapshot.submissions.map(({ recordStatus }) => recordStatus)).toEqual([
      'unverified',
      'unverified',
    ]);
    expect(calls[0]).toMatchObject({
      name: 'sop_smartio_list_forms',
      args: { group_id: '764', with_counts: true, limit: 500 },
    });
    expect(calls.filter(({ name }) => name === 'sop_smartio_list_submissions')).toHaveLength(2);
    expect(
      calls
        .filter(({ name }) => name === 'sop_smartio_list_submissions')
        .every(({ args }) => args.group_id === '764'),
    ).toBe(true);
  });

  test('preserves source form ownership separately from the queried shared Group', async () => {
    const { fetchImpl } = createFetch([
      formsEnvelope([
        {
          group_id: '765',
          shared_with_groups: [{ id: '764' }],
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          label: 'Business Operating Hours Form',
          submission_count: 1,
        },
      ]),
      {
        ok: true,
        status: 200,
        group_id: 765,
        thread_id: 'hours-thread',
        form_id: 'hours-form',
        fields: [],
      },
      submissionsEnvelope([
        {
          group_id: '764',
          form_group_id: '765',
          id: 'hours-shared-submission',
          submitted_at: '2026-10-20T09:00:00Z',
          data: { opening: '09:00' },
        },
      ]),
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      groupId: '764',
      forms: [{ groupId: '764', formGroupId: '765' }],
      submissions: [{ groupId: '764', formGroupId: '765' }],
    });
  });

  test('does not treat a capped submission list as a complete snapshot', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '764',
          form_group_id: '764',
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          title: 'Business Operating Hours Form',
          submission_count: 201,
        },
      ],
      [{ group_id: '764', thread_id: 'hours-thread', form_id: 'hours-form' }],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      sourceCompleteness: 'not_established',
      submissions: [],
    });
  });

  test('accepts an object-shared form owned by another Group and scopes submissions by submitter', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '765',
          shared_with_groups: [{ id: 764 }, '1'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      [
        {
          group_id: '764',
          form_group_id: '765',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          id: 'vendor-submission',
          submitted_at: '2026-10-20T10:00:00Z',
          status: 'active',
          source: 'staff-entry',
          platform: 'web',
          data: { company_name: 'Example Services' },
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      sourceCompleteness: 'complete',
      forms: [{ kind: 'vendor_registration', groupId: '764', formGroupId: '765' }],
      submissions: [
        {
          groupId: '764',
          formGroupId: '765',
          recordStatus: 'submitted',
          submissionId: 'vendor-submission',
        },
      ],
    });
  });

  test('rejects a submission that claims a different form owner Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '765',
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      formsEnvelope([
        {
          group_id: '764',
          form_group_id: '766',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          id: 'misattributed-submission',
          submitted_at: '2026-10-20T10:00:00Z',
          data: { company_name: 'Example Services' },
        },
      ]),
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_SCOPE_NOT_VERIFIED',
    });
  });

  test.each([
    ['thread_id', 'other-thread'],
    ['form_id', 'other-form'],
  ])('rejects a submission whose returned %s differs from the listed form', async (key, value) => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      [
        {
          group_id: '764',
          form_group_id: '765',
          thread_id: key === 'thread_id' ? value : 'vendor-thread',
          form_id: key === 'form_id' ? value : 'vendor-form',
          id: 'vendor-submission',
          submitted_at: '2026-10-20T10:00:00Z',
          data: { company_name: 'Example Services' },
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_SCOPE_NOT_VERIFIED',
    });
  });

  test('rejects a submission from another submitter Group even when its form owner is shared', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '765',
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      [
        {
          group_id: '765',
          form_group_id: '765',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          id: 'foreign-submission',
          submitted_at: '2026-10-20T10:00:00Z',
          data: { company_name: 'Other Group Services' },
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_SCOPE_NOT_VERIFIED',
    });
  });

  test('rejects another Group submission when a shared form has no owner Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      [
        {
          group_id: '765',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          id: 'submission-with-unverified-form-owner',
          submitted_at: '2026-10-20T10:00:00Z',
          data: { company_name: 'Other Group Services' },
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_SCOPE_NOT_VERIFIED',
    });
  });

  test('captures a Group-scoped shared form with a null owner and source-shaped submission envelope', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      {
        ok: true,
        status: 200,
        count: 1,
        filters: { group_id: '764' },
        submissions: [
          {
            group_id: '764',
            id: 'preview-1',
            submitted_at: '2026-10-16T11:46:09+08:00',
            source: 'form-preview',
            platform: 'form-preview',
            data: { example: 'preview' },
          },
        ],
      },
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      groupId: '764',
      sourceCompleteness: 'complete',
      catalog: [{ groupId: '764', formGroupId: null }],
      forms: [{ groupId: '764', formGroupId: null }],
      submissions: [{ groupId: '764', formGroupId: null, recordStatus: 'preview' }],
    });
    expect(calls[2].args.group_id).toBe('764');
  });

  test('rejects a null-owner form unless the source explicitly shares it with the requested Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: null,
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 0,
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_INVENTORY_INCOMPLETE',
    });
  });

  test('reads Group-visible forms with no role restriction and excludes restricted forms without reading their details', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: '764',
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          title: 'Business Operating Hours Form',
          submission_count: 0,
          visible_to_roles: [],
        },
        {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 6,
          visible_to_roles: ['72731'],
        },
      ],
      { ok: true, status: 200, thread_id: 'hours-thread', form_id: 'hours-form', fields: [] },
      [],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      sourceCompleteness: 'not_established',
      catalog: [expect.objectContaining({ formId: 'hours-form' })],
      forms: [expect.objectContaining({ formId: 'hours-form' })],
      roleRestrictedForms: [{ threadId: 'vendor-thread', formId: 'vendor-form' }],
    });
    expect(calls.map(({ name }) => name)).toEqual([
      'sop_smartio_list_forms',
      'sop_smartio_get_form',
      'sop_smartio_list_submissions',
    ]);
  });

  test('rejects malformed role visibility metadata before reading form details', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          title: 'Vendor Staff Registration Form',
          submission_count: 6,
          visible_to_roles: [null],
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_ROLE_ACCESS_UNVERIFIED',
    });
    expect(calls.map(({ name }) => name)).toEqual(['sop_smartio_list_forms']);
  });

  test('rejects a scoped submission row without an explicit submitter Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      {
        ok: true,
        status: 200,
        count: 1,
        filters: { group_id: '764' },
        submissions: [
          {
            group_id: null,
            id: 'submission-without-owner',
            submitted_at: '2026-10-16T11:46:09+08:00',
            source: 'form-preview',
            platform: 'form-preview',
            data: { example: 'preview' },
          },
        ],
      },
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_SCOPE_NOT_VERIFIED',
    });
  });

  test('rejects a null-owner form not explicitly shared with the requested Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: null,
          shared_with_groups: ['765'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 0,
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );
    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_INVENTORY_INCOMPLETE',
    });
  });

  test('rejects a submission envelope whose Group filter is not the requested Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: null,
          shared_with_groups: ['764'],
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 0,
        },
      ],
      [{ thread_id: 'vendor-thread', form_id: 'vendor-form', fields: [] }],
      { ok: true, status: 200, count: 0, filters: { group_id: '765' }, submissions: [] },
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );
    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_SCOPE_NOT_VERIFIED',
    });
  });

  test('fails closed when the Wiki returns a record from another Group', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '765',
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          title: 'Business Operating Hours Form',
          submission_count: 0,
        },
      ],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_INVENTORY_INCOMPLETE',
    });
  });

  test('fails closed when the source envelope count does not match its rows', async () => {
    const { fetchImpl } = createFetch([
      {
        ok: true,
        status: 200,
        group_id: '764',
        count: 1,
        forms: [],
      },
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_INVENTORY_INCOMPLETE',
    });
  });

  test('recognizes the current company profile form title as the operating-hours source', async () => {
    const { fetchImpl, calls } = createFetch([
      formsEnvelope([
        {
          group_id: '764',
          thread_id: 'profile-thread',
          form_id: 'profile-form',
          label: 'Company Profile & Operating Details',
          submission_count: 0,
        },
      ]),
      [{ ok: true, status: 200, thread_id: 'profile-thread', form_id: 'profile-form' }],
      submissionsEnvelope([]),
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      catalog: [{ title: 'Company Profile & Operating Details' }],
      forms: [{ kind: 'business_operating_hours' }],
      submissions: [],
    });
    expect(calls.map(({ name }) => name)).toEqual([
      'sop_smartio_list_forms',
      'sop_smartio_get_form',
      'sop_smartio_list_submissions',
    ]);
  });

  test('fails closed when the Wiki omits a form submission count', async () => {
    const { fetchImpl } = createFetch([
      [{ group_id: '764', thread_id: 'blank-thread', form_id: 'blank-form', title: 'Blank Form' }],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_FORM_INVENTORY_INCOMPLETE',
    });
  });

  test('requires a configured system token before making a source call', async () => {
    const fetchImpl: typeof fetch = Object.assign(
      jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(),
      { preconnect: () => {} },
    );
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => undefined,
      fetchImpl,
    );

    await expect(client.readGroup('764')).rejects.toMatchObject({
      code: 'WIKI_MCP_TOKEN_NOT_CONFIGURED',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
