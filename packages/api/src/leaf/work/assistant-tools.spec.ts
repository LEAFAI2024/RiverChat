import { ToolNode } from '@librechat/agents';
import { AIMessage } from '@librechat/agents/langchain/messages';
import { createLeafWorkAssistantTools } from './assistant-tools';
import { FoundationError } from '../foundation/types';

const request = {
  groupId: '764',
  sources: ['tasks', 'work_orders'] as ('tasks' | 'work_orders' | 'company_data')[],
  sql: "SELECT count(*) AS total FROM tasks WHERE source_json LIKE '%leak%'",
};

describe('LEAF local SQL assistant boundary', () => {
  test('draft tool is callable through the real tool boundary without any source write', async () => {
    const invoke = jest.fn();
    const [, draft] = createLeafWorkAssistantTools(invoke, 200_000);
    const proposal = {
      target: { kind: 'subtask', groupId: '764', id: 9275, taskId: 2032 },
      fields: { action: 'Verified contractor' },
    };
    expect(JSON.parse(await draft.invoke(proposal))).toEqual({
      success: true,
      reviewRequired: true,
      submitted: false,
      proposal,
    });
    expect(invoke).not.toHaveBeenCalled();
    await expect(
      draft.invoke({ ...proposal, fields: { photo_url: 'https://example.test/x' } }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
  test('registers a general read-only query and an unsubmitted proposal tool', () => {
    expect(createLeafWorkAssistantTools(jest.fn(), 200_000).map((item) => item.name)).toEqual([
      'leaf_query_local_work_sql',
      'leaf_prepare_work_update',
    ]);
  });

  test('prepares Work Order schedule changes without writing and rejects dates on task proposals', async () => {
    const invoke = jest.fn();
    const [, draft] = createLeafWorkAssistantTools(invoke, 200_000);
    const proposal = {
      target: { kind: 'work_order', groupId: '764', id: 1164 },
      fields: { date: '2026-10-27', due_date: '2026-10-28' },
    };
    expect(JSON.parse(await draft.invoke(proposal))).toEqual({
      success: true,
      reviewRequired: true,
      submitted: false,
      proposal,
    });
    await expect(
      draft.invoke({ ...proposal, target: { ...proposal.target, kind: 'task' } }),
    ).rejects.toThrow();
    await expect(draft.invoke({ ...proposal, fields: { date: '2026-02-30' } })).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('preserves work identity guardrails and documents the company-data SQL schema', () => {
    const [query] = createLeafWorkAssistantTools(jest.fn(), 200_000);
    expect(query.description).toContain('Never ask the user for their own ID or name');
    expect(query.description).toContain('A coworker name is only a search condition');
    expect(query.description).toContain('cannot verify');
    expect(query.description).toContain('application_form_submissions');
    expect(query.description).toContain('application_form_catalog');
    expect(query.description).toContain('company_profiles');
    expect(query.description).toContain('vendor_contacts');
    expect(query.description).toContain('record_status=preview');
    expect(query.description).toContain('LEAF_WIKI READ access');
    expect(query.description).toContain('Whenever a detail/list answer includes one or more Task');
    expect(query.description).toContain(
      'even when IDs are also included in prose or markdown links',
    );
  });

  test('uses the same SQL tool for company data instead of registering another tool', async () => {
    const invoke = jest.fn().mockResolvedValue({ rows: [{ opening: '09:00' }] });
    const [query] = createLeafWorkAssistantTools(invoke, 200_000);
    const input = {
      groupId: '764',
      sources: ['company_data'] as ('tasks' | 'work_orders' | 'company_data')[],
      sql: "SELECT json_extract(profile_json,'$.opening') AS opening FROM company_profiles",
    };
    const response = await query.invoke(input);
    if (typeof response !== 'string') throw new Error('Expected JSON response text');
    expect(JSON.parse(response).data.rows).toEqual([{ opening: '09:00' }]);
    expect(invoke).toHaveBeenCalledWith(input);
    expect(createLeafWorkAssistantTools(invoke, 200_000)).toHaveLength(2);
  });

  test('forwards Group, categories, SQL and the optional refresh choice exactly', async () => {
    const invoke = jest.fn().mockResolvedValue({ rows: [{ total: 4 }], truncated: false });
    const [query] = createLeafWorkAssistantTools(invoke, 200_000);
    const refreshRequest = { ...request, refresh: true };
    const result = JSON.parse(await query.invoke(refreshRequest));
    expect(invoke).toHaveBeenCalledWith(refreshRequest);
    expect(result.data.rows).toEqual([{ total: 4 }]);
  });

  test('reauthorizes on every invocation and preserves public denial codes', async () => {
    const invoke = jest
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new FoundationError('GROUP_NOT_AUTHORIZED'));
    const [query] = createLeafWorkAssistantTools(invoke, 200_000);
    expect(JSON.parse(await query.invoke(request)).success).toBe(true);
    expect(JSON.parse(await query.invoke(request))).toEqual({
      success: false,
      code: 'GROUP_NOT_AUTHORIZED',
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  test('does not expose internal errors or report null as success', async () => {
    const [failed] = createLeafWorkAssistantTools(async () => {
      throw new Error('secret');
    }, 200_000);
    const output = await failed.invoke(request);
    expect(output).not.toContain('secret');
    expect(JSON.parse(output)).toEqual({ success: false, code: 'WORK_SQL_UNAVAILABLE' });
    const [empty] = createLeafWorkAssistantTools(async () => null, 200_000);
    expect(JSON.parse(await empty.invoke(request))).toEqual({
      success: false,
      code: 'WORK_SQL_EMPTY_RESULT',
    });
  });

  test('rejects injected identity, invalid Group, category and oversized SQL', async () => {
    const invoke = jest.fn();
    const [query] = createLeafWorkAssistantTools(invoke, 200_000);
    await expect(query.invoke({ ...request, userId: 'other' })).rejects.toThrow();
    await expect(query.invoke({ ...request, name: 'Manager' })).rejects.toThrow();
    await expect(query.invoke({ ...request, groupId: '0' })).rejects.toThrow();
    await expect(
      query.invoke({ ...request, sources: ['tasks', 'finance'] as never }),
    ).rejects.toThrow();
    await expect(query.invoke({ ...request, sources: [] })).rejects.toThrow();
    await expect(query.invoke({ ...request, sql: 'x'.repeat(4001) })).rejects.toThrow();
    await expect(query.invoke({ ...request, refresh: 'yes' } as never)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('rejects an output cap too small to carry a typed failure', () => {
    expect(() => createLeafWorkAssistantTools(jest.fn(), 8)).toThrow(RangeError);
    expect(() => createLeafWorkAssistantTools(jest.fn(), Number.NaN)).toThrow(RangeError);
  });

  test('returns an explicit oversized result with only source-verified references', async () => {
    const invoke = jest.fn().mockResolvedValue({
      scope: 'authorized_group_system_captures',
      groupId: '764',
      rows: [{ title: 'x'.repeat(3_000) }],
      selectableReferences: [
        {
          kind: 'task',
          groupId: '764',
          id: 2032,
          sourceId: 'system:task:2032',
          label: 'Work Permit Application - A-4-2',
        },
      ],
    });
    const [query] = createLeafWorkAssistantTools(invoke, 1_024);
    const output = await query.invoke(request);
    expect(output.length).toBeLessThanOrEqual(1_024);
    expect(JSON.parse(output)).toEqual({
      success: false,
      code: 'WORK_SQL_RESULT_TOO_LARGE',
      data: {
        scope: 'authorized_group_system_captures',
        groupId: '764',
        selectableReferences: [
          {
            kind: 'task',
            groupId: '764',
            id: 2032,
            sourceId: 'system:task:2032',
            label: 'Work Permit Application - A-4-2',
          },
        ],
      },
    });
  });

  test('does not truncate verified references when the reference envelope exceeds budget', async () => {
    const [query] = createLeafWorkAssistantTools(
      async () => ({
        scope: 'authorized_group_system_captures',
        groupId: '764',
        rows: [{ title: 'x'.repeat(3_000) }],
        selectableReferences: Array.from({ length: 30 }, (_, index) => ({
          kind: 'task',
          groupId: '764',
          id: index + 1,
          sourceId: `system:task:${index + 1}`,
          label: `Task ${index + 1}`,
        })),
      }),
      1_024,
    );
    expect(JSON.parse(await query.invoke(request))).toEqual({
      success: false,
      code: 'WORK_SQL_REFERENCES_TOO_LARGE',
    });
  });

  test('keeps the typed oversized result parseable through ToolNode stream events', async () => {
    const [workSql] = createLeafWorkAssistantTools(
      async () => ({
        scope: 'authorized_group_system_captures',
        groupId: '764',
        rows: [{ title: 'x'.repeat(3_000) }],
        selectableReferences: [
          {
            kind: 'task',
            groupId: '764',
            id: 2032,
            sourceId: 'system:task:2032',
            label: 'Work Permit Application - A-4-2',
          },
        ],
      }),
      1_024,
    );
    const node = new ToolNode({ agentId: 'root', tools: [workSql] });
    let emittedContent: unknown;
    for await (const event of node.streamEvents(
      {
        messages: [
          new AIMessage({
            content: '',
            tool_calls: [{ id: 'call-work', name: workSql.name, args: request }],
          }),
        ],
      },
      { version: 'v2' },
    )) {
      if (event.event === 'on_tool_end') {
        const output = event.data.output;
        if (output !== null && typeof output === 'object' && 'content' in output) {
          emittedContent = output.content;
        }
      }
    }

    expect(typeof emittedContent).toBe('string');
    expect(JSON.parse(emittedContent as string)).toMatchObject({
      success: false,
      code: 'WORK_SQL_RESULT_TOO_LARGE',
      data: {
        scope: 'authorized_group_system_captures',
        groupId: '764',
        selectableReferences: [{ kind: 'task', id: 2032, sourceId: 'system:task:2032' }],
      },
    });
  });
});
