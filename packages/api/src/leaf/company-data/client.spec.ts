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
            forms: response,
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

describe('LeafCompanyFormClient', () => {
  test('reads every Group template and only approved submissions, tagging previews', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: 764,
          thread_id: 'hours-thread',
          form_id: 'hours-form',
          title: 'Business Operating Hours Form',
          submission_count: 1,
        },
        {
          group_id: '764',
          thread_id: 'vendor-thread',
          form_id: 'vendor-form',
          label: 'Vendor Staff Registration Form',
          submission_count: 1,
        },
        {
          group_id: '764',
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

    const snapshot = await client.readGroup('764');

    expect(snapshot.sourceCompleteness).toBe('complete');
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
    expect(snapshot.submissions.map(({ recordStatus }) => recordStatus)).toEqual([
      'preview',
      'submitted',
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

  test('does not treat a capped submission list as a complete snapshot', async () => {
    const { fetchImpl } = createFetch([
      [
        {
          group_id: '764',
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
          group_id: null,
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
      forms: [{ kind: 'vendor_registration', groupId: '764' }],
      submissions: [
        { groupId: '764', recordStatus: 'submitted', submissionId: 'vendor-submission' },
      ],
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

  test('does not import a broad company profile as an operating-hours form', async () => {
    const { fetchImpl, calls } = createFetch([
      [
        {
          group_id: '764',
          thread_id: 'profile-thread',
          form_id: 'profile-form',
          label: 'Company Profile & Operating Details',
          submission_count: 1,
        },
      ],
      [{ ok: true, status: 200, thread_id: 'profile-thread', form_id: 'profile-form' }],
    ]);
    const client = new LeafCompanyFormClient(
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => 'test-token',
      fetchImpl,
    );

    await expect(client.readGroup('764')).resolves.toMatchObject({
      catalog: [{ title: 'Company Profile & Operating Details' }],
      forms: [],
      submissions: [],
    });
    expect(calls.map(({ name }) => name)).toEqual([
      'sop_smartio_list_forms',
      'sop_smartio_get_form',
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
