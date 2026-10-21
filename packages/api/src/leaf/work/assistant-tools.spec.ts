import { createLeafWorkAssistantTools } from './assistant-tools';
import { FoundationError } from '../foundation/types';

const request = {
  groupId: '764',
  sources: ['tasks', 'work_orders'] as ('tasks' | 'work_orders' | 'company_data')[],
  sql: "SELECT count(*) AS total FROM tasks WHERE source_json LIKE '%leak%'",
};

describe('LEAF local SQL assistant boundary', () => {
  test('registers one general read-only query tool', () => {
    expect(createLeafWorkAssistantTools(jest.fn()).map((item) => item.name)).toEqual([
      'leaf_query_local_work_sql',
    ]);
  });

  test('preserves work identity guardrails and documents the company-data SQL schema', () => {
    const [query] = createLeafWorkAssistantTools(jest.fn());
    expect(query.description).toContain('Never ask the user for their own ID or name');
    expect(query.description).toContain('A coworker name is only a search condition');
    expect(query.description).toContain('cannot verify');
    expect(query.description).toContain('application_form_submissions');
    expect(query.description).toContain('company_profiles');
    expect(query.description).toContain('vendor_contacts');
    expect(query.description).toContain('record_status=preview');
    expect(query.description).toContain('LEAF_WIKI READ access');
  });

  test('uses the same SQL tool for company data instead of registering another tool', async () => {
    const invoke = jest.fn().mockResolvedValue({ rows: [{ opening: '09:00' }] });
    const [query] = createLeafWorkAssistantTools(invoke);
    const input = {
      groupId: '764',
      sources: ['company_data'],
      sql: "SELECT json_extract(profile_json,'$.opening') AS opening FROM company_profiles",
    };
    expect(JSON.parse(await query.invoke(input)).data.rows).toEqual([{ opening: '09:00' }]);
    expect(invoke).toHaveBeenCalledWith(input);
    expect(createLeafWorkAssistantTools(invoke)).toHaveLength(1);
  });

  test('forwards Group, categories, SQL and the optional refresh choice exactly', async () => {
    const invoke = jest.fn().mockResolvedValue({ rows: [{ total: 4 }], truncated: false });
    const [query] = createLeafWorkAssistantTools(invoke);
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
    const [query] = createLeafWorkAssistantTools(invoke);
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
    });
    const output = await failed.invoke(request);
    expect(output).not.toContain('secret');
    expect(JSON.parse(output)).toEqual({ success: false, code: 'WORK_SQL_UNAVAILABLE' });
    const [empty] = createLeafWorkAssistantTools(async () => null);
    expect(JSON.parse(await empty.invoke(request))).toEqual({
      success: false,
      code: 'WORK_SQL_EMPTY_RESULT',
    });
  });

  test('rejects injected identity, invalid Group, category and oversized SQL', async () => {
    const invoke = jest.fn();
    const [query] = createLeafWorkAssistantTools(invoke);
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
});
