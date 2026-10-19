import type { CommunityInput } from './community-tools';
import {
  communityDefinitions,
  createLeafCommunityTools,
  LeafCommunityReadClient,
} from './community-tools';

describe('community read-only tools', () => {
  const endpoint = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools';
  function source(text: string | string[], isError?: boolean) {
    return jest.fn(async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            content: (typeof text === 'string' ? [text] : text).map((text) => ({
              type: 'text',
              text,
            })),
            ...(isError !== undefined ? { isError } : {}),
          },
        }),
      );
    });
  }
  const house = 'ID: 123 | Unit: A-1 | Address: Test | Status: active | id_group: 764';
  const listedHouse = 'ID: 123 | Unit: A-1 | id_group: 764 | Status: active';
  const readInput: CommunityInput = {
    groupId: '764',
    houseId: '123',
    unitId: 'A-1',
    query: 'test-name',
    dateFrom: '2026-10-06 00:00:00',
    dateTo: '2026-10-07 00:00:00',
  };

  describe.each(communityDefinitions)('$name source failures', ({ name, schema }) => {
    test.each([
      'Error: denied',
      'Failed: denied',
      'Unable to read source',
      '{"success":false}',
      '{"ok":false,"error":"denied"}',
    ])('rejects %s even when isError is omitted', async (text) => {
      const fetcher = source(text);
      const client = new LeafCommunityReadClient(endpoint, fetcher);
      if (name === 'leaf_get_house_members' || name === 'leaf_find_house_members') {
        fetcher.mockImplementationOnce(source(listedHouse));
        await client.call('leaf_get_houses', { groupId: '764' });
      }
      const input = Object.fromEntries(
        Object.entries(readInput).filter(([key]) => key in schema.shape),
      ) as CommunityInput;
      await expect(client.call(name, input)).rejects.toThrow('COMMUNITY_SOURCE_FAILED');
    });
  });

  test.each([
    [house, 'Error: denied'],
    [house, '{"success":false}'],
    [`${house}\n Error: denied`],
    ['  { "success": false, "message": "denied" }  '],
  ])('rejects failure anywhere in content before authorizing houses: %j', async (...texts) => {
    const fetcher = source(texts);
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(
      client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
    ).rejects.toThrow('COMMUNITY_SOURCE_FAILED');
    await expect(
      client.call('leaf_get_house_members', { groupId: '764', houseId: '123' }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test.each(['Error: denied', '{"ok":false,"error":"denied"}'])(
    'returns failure from the registered tool without exposing source error details: %s',
    async (text) => {
      const client = new LeafCommunityReadClient(endpoint, source(text));
      const tool = createLeafCommunityTools((name, input) => client.call(name, input)).find(
        (tool) => tool.name === 'leaf_find_houses',
      );
      expect(tool).toBeDefined();
      expect(JSON.parse(await tool!.invoke({ groupId: '764', unitId: 'A-1' }))).toEqual({
        success: false,
        code: 'COMMUNITY_SOURCE_FAILED',
      });
    },
  );

  test.each([
    [],
    [''],
    ['   \n'],
    ['{}'],
    ['{"success":true}'],
    ['null'],
    ['[{}]'],
    ['unrecognized source response'],
    ['ID: malformed'],
    [listedHouse.replace('id_group: 764', 'id_group: missing')],
    [`${listedHouse}\nID: malformed`],
    [`${listedHouse}\nunrecognized source response`],
    [listedHouse, 'unrecognized source response'],
    [listedHouse, '[]'],
    ['[]', 'unrecognized source response'],
  ])('rejects invalid house listing without authorizing members: %j', async (...texts) => {
    const fetcher = source(texts);
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(client.call('leaf_get_houses', { groupId: '764' })).rejects.toThrow(
      'INVALID_COMMUNITY_RESPONSE',
    );
    for (const name of ['leaf_get_house_members', 'leaf_find_house_members']) {
      await expect(
        client.call(name, {
          groupId: '764',
          houseId: '123',
          ...(name === 'leaf_find_house_members' ? { query: 'test-name' } : {}),
        }),
      ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test.each([
    [`${listedHouse}\n Failed: denied`],
    [`${listedHouse}\r\n Unable to read source`],
    [`${listedHouse}\nError: denied`],
    [listedHouse, 'Failed: denied'],
    [listedHouse, 'Unable to read source'],
    [listedHouse, '{"ok":false,"error":"denied"}'],
    [listedHouse, '{"success":false}'],
  ])('rejects mixed house listing failures before authorizing members: %j', async (...texts) => {
    const fetcher = source(texts);
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(client.call('leaf_get_houses', { groupId: '764' })).rejects.toThrow(
      'COMMUNITY_SOURCE_FAILED',
    );
    await expect(
      client.call('leaf_get_house_members', { groupId: '764', houseId: '123' }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test.each(['[]', '  []\n', '[ \n ]'])(
    'preserves explicit empty house listing source content: %j',
    async (text) => {
      const fetcher = source(text);
      const client = new LeafCommunityReadClient(endpoint, fetcher);
      await expect(client.call('leaf_get_houses', { groupId: '764' })).resolves.toMatchObject({
        content: [text],
        groupId: '764',
        sourceTool: 'get_houses',
        completeness: 'bounded_source_response',
      });
      await expect(
        client.call('leaf_get_house_members', { groupId: '764', houseId: '123' }),
      ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  test('preserves successful house listing raw blocks and authorizes every validated house', async () => {
    const texts = [`${listedHouse}\r\n`, listedHouse.replace('ID: 123', 'ID: 999')];
    const fetcher = source('[]');
    fetcher.mockImplementationOnce(source(texts));
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(client.call('leaf_get_houses', { groupId: '764' })).resolves.toMatchObject({
      content: texts,
    });
    for (const houseId of ['123', '999']) {
      await client.call('leaf_get_house_members', { groupId: '764', houseId });
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  test.each([
    { tail: 'ID: malformed', code: 'INVALID_COMMUNITY_RESPONSE' },
    { tail: 'unrecognized source response', code: 'INVALID_COMMUNITY_RESPONSE' },
    {
      tail: listedHouse.replace('id_group: 764', 'id_group: 765'),
      code: 'WORK_READ_SCOPE_MISMATCH',
    },
    { tail: 'Failed: denied', code: 'COMMUNITY_SOURCE_FAILED' },
  ])(
    'keeps existing house scope without publishing failed listing rows: $tail',
    async ({ tail, code }) => {
      const fetcher = source('[]');
      fetcher.mockImplementationOnce(source(listedHouse));
      fetcher.mockImplementationOnce(source([listedHouse.replace('ID: 123', 'ID: 999'), tail]));
      const client = new LeafCommunityReadClient(endpoint, fetcher);
      await client.call('leaf_get_houses', { groupId: '764' });
      await expect(client.call('leaf_get_houses', { groupId: '764' })).rejects.toThrow(code);
      await expect(
        client.call('leaf_get_house_members', { groupId: '764', houseId: '999' }),
      ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
      expect(fetcher).toHaveBeenCalledTimes(2);
      await client.call('leaf_get_house_members', { groupId: '764', houseId: '123' });
      expect(fetcher).toHaveBeenCalledTimes(3);
    },
  );

  test.each([
    '',
    '   \n',
    '{}',
    '{"success":true}',
    '{"success":',
    'null',
    '[{}]',
    'unrecognized source response',
    'ID: malformed',
    house.replace('id_group: 764', 'id_group: missing'),
    `${house}\nID: malformed`,
    `${house}\nunrecognized source response`,
  ])('rejects malformed or unrecognized house search content: %j', async (text) => {
    const fetcher = source(text);
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(
      client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
    ).rejects.toThrow('INVALID_COMMUNITY_RESPONSE');
    await expect(
      client.call('leaf_get_house_members', { groupId: '764', houseId: '123' }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test.each([[], [house, '[]'], ['[]', 'unrecognized source response']])(
    'rejects absent or contradictory house search content: %j',
    async (...texts) => {
      const client = new LeafCommunityReadClient(endpoint, source(texts));
      await expect(
        client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
      ).rejects.toThrow('INVALID_COMMUNITY_RESPONSE');
    },
  );

  test.each(['[]', '  []\n', '[ \n ]'])(
    'preserves explicit empty house search content: %j',
    async (text) => {
      const fetcher = source(text);
      const client = new LeafCommunityReadClient(endpoint, fetcher);
      await expect(
        client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
      ).resolves.toMatchObject({ content: [], groupId: '764', sourceTool: 'find_houses' });
      await expect(
        client.call('leaf_get_house_members', { groupId: '764', houseId: '123' }),
      ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  test('accepts recognized foreign-Group rows as no matches without authorizing their house', async () => {
    const fetcher = source(house.replace('id_group: 764', 'id_group: 765'));
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(
      client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
    ).resolves.toMatchObject({ content: [] });
    for (const groupId of ['764', '765']) {
      await expect(
        client.call('leaf_get_house_members', { groupId, houseId: '123' }),
      ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('does not expose the raw source count that includes other Groups', async () => {
    const rawRows = [
      house,
      ...Array.from({ length: 49 }, (_, index) =>
        house.replace('ID: 123', `ID: ${index + 124}`).replace('id_group: 764', 'id_group: 765'),
      ),
    ];
    const fetcher = source('[]');
    fetcher.mockImplementationOnce(source(rawRows));
    const client = new LeafCommunityReadClient(endpoint, fetcher);

    await expect(
      client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1', limit: 50 }),
    ).resolves.toMatchObject({ content: [house], rawResultCount: 50 });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string).params.arguments.limit).toBe(50);

    const assistantTool = createLeafCommunityTools((name, input) => client.call(name, input)).find(
      (candidate) => candidate.name === 'leaf_find_houses',
    );
    fetcher.mockImplementationOnce(source(rawRows));
    const visibleResult = JSON.parse(
      await assistantTool!.invoke({ groupId: '764', unitId: 'A-1', limit: 50 }),
    );
    expect(visibleResult.data.content).toEqual([house]);
    expect(visibleResult.data).not.toHaveProperty('rawResultCount');
    expect(JSON.stringify(visibleResult)).not.toContain('rawResultCount');
  });

  test('preserves source rows across text blocks and CRLF without classifying row values as errors', async () => {
    const row = house.replace('Address: Test', 'Address: Error: Road');
    const client = new LeafCommunityReadClient(endpoint, source([`${row}\r\n`, house]));
    await expect(
      client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
    ).resolves.toMatchObject({ content: [row, house] });
  });

  test.each([
    '{"success":true,"data":[]}',
    '  {"ok":true,"data":[]}\n',
    'Address: Error: Road',
    'Address: Failed: Road',
    'Address: Unable Road',
  ])('preserves successful source content without inventing contact fields: %j', async (text) => {
    const client = new LeafCommunityReadClient(endpoint, source(text));
    await expect(client.call('leaf_get_group_users', { groupId: '764' })).resolves.toMatchObject({
      content: [text],
    });
  });

  test('continues rejecting MCP isError even when the text looks like a valid house', async () => {
    const client = new LeafCommunityReadClient(endpoint, source(house, true));
    await expect(
      client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' }),
    ).rejects.toThrow('INVALID_COMMUNITY_RESPONSE');
  });
  test.each(['leaf_get_houses', 'leaf_get_group_users', 'leaf_get_facility_items'])(
    '%s delegates omitted limits to the source and accepts explicit limits above 50',
    async (name) => {
      const fetcher = source('[]');
      const client = new LeafCommunityReadClient(endpoint, fetcher);
      const result = await client.call(name, { groupId: '764' });
      expect(
        JSON.parse(fetcher.mock.calls[0][1].body as string).params.arguments,
      ).not.toHaveProperty('limit');
      expect(result).not.toHaveProperty('limit');
      await client.call(name, { groupId: '764', limit: 200 });
      expect(JSON.parse(fetcher.mock.calls[1][1].body as string).params.arguments.limit).toBe(200);
    },
  );
  test('does not inject item or per-item slot ceilings into availability reads', async () => {
    const fetcher = source('[]');
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await client.call('leaf_get_facility_availability', {
      groupId: '764',
      dateFrom: '2026-10-06 00:00:00',
      dateTo: '2026-10-07 00:00:00',
    });
    const args = JSON.parse(fetcher.mock.calls[0][1].body as string).params.arguments;
    expect(args).not.toHaveProperty('item_limit');
    expect(args).not.toHaveProperty('slot_limit_per_item');
  });
  test('registers nine read tools and no send or mutation tool', () => {
    const tools = createLeafCommunityTools(jest.fn());
    expect(tools).toHaveLength(9);
    expect(tools.map((t) => t.name).join(' ')).not.toMatch(/send|create|delete|update/);
  });
  test('finds an exact unit, excludes other Groups, and searches only verified house members', async () => {
    const fetcher = source('[]');
    fetcher.mockImplementationOnce(
      source(
        'ID: 123 | Unit: A-1 | Address: Test | Status: active | id_group: 764\nID: 999 | Unit: A-1 | Address: Other | Status: active | id_group: 765',
      ),
    );
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    const result = await client.call('leaf_find_houses', { groupId: '764', unitId: 'A-1' });
    expect(result).toMatchObject({
      content: ['ID: 123 | Unit: A-1 | Address: Test | Status: active | id_group: 764'],
    });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string).params.arguments).toEqual({
      unitid: 'A-1',
    });
    await client.call('leaf_find_house_members', {
      groupId: '764',
      houseId: '123',
      query: 'test-name',
    });
    expect(JSON.parse(fetcher.mock.calls[1][1].body as string).params.arguments).toEqual({
      id_house: '123',
      query: 'test-name',
    });
    await expect(
      client.call('leaf_find_house_members', {
        groupId: '764',
        houseId: '999',
        query: 'test-name',
      }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  test('requires a same-run verified house before reading its members', async () => {
    const fetcher = source('[]');
    fetcher.mockImplementationOnce(source('ID: 123 | Unit: A-1 | id_group: 764 | Status: active'));
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(
      client.call('leaf_get_house_members', { groupId: '764', houseId: '123' }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    expect(fetcher).not.toHaveBeenCalled();
    await client.call('leaf_get_houses', { groupId: '764', limit: 5 });
    await client.call('leaf_get_house_members', { groupId: '764', houseId: '123', limit: 5 });
    const body = JSON.parse(fetcher.mock.calls[1][1].body as string);
    expect(body.params).toEqual({
      name: 'get_house_members',
      arguments: { id_house: '123', limit: 5 },
    });
    await expect(
      client.call('leaf_get_house_members', { groupId: '765', houseId: '123' }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
  });
  test('finds bounded members without a search term only after a same-client House verification', async () => {
    const fetcher = source('[]');
    fetcher.mockImplementationOnce(source(listedHouse));
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(
      client.call('leaf_find_house_members', { groupId: '764', houseId: '123', limit: 50 }),
    ).rejects.toThrow('HOUSE_SCOPE_NOT_VERIFIED');
    await client.call('leaf_get_houses', { groupId: '764', limit: 50 });
    await client.call('leaf_find_house_members', { groupId: '764', houseId: '123', limit: 50 });
    expect(JSON.parse(fetcher.mock.calls[1][1].body as string).params).toEqual({
      name: 'find_house_members',
      arguments: { id_house: '123', limit: 50 },
    });
  });
  test('rejects source houses belonging to another group', async () => {
    const client = new LeafCommunityReadClient(
      endpoint,
      source('ID: 123 | Unit: A-1 | id_group: 765 | Status: active'),
    );
    await expect(client.call('leaf_get_houses', { groupId: '764' })).rejects.toThrow(
      'WORK_READ_SCOPE_MISMATCH',
    );
  });
  test('rejects a member returned for a different house than the verified requested house', async () => {
    const fetcher = source(
      'ID: 17 | id_house: 999 | Name: Resident | Phone: 6012 | Owner: 1 | Tenant: 0',
    );
    fetcher.mockImplementationOnce(source(listedHouse));
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await client.call('leaf_get_houses', { groupId: '764' });
    await expect(
      client.call('leaf_find_house_members', { groupId: '764', houseId: '123' }),
    ).rejects.toThrow('HOUSE_SCOPE_MISMATCH');
  });
  test('returns a member only with the requested verified House ID', async () => {
    const member = 'ID: 17 | id_house: 123 | Name: Resident | Phone: 6012 | Owner: 1 | Tenant: 0';
    const fetcher = source(member);
    fetcher.mockImplementationOnce(source(listedHouse));
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await client.call('leaf_get_houses', { groupId: '764' });
    await expect(
      client.call('leaf_find_house_members', { groupId: '764', houseId: '123' }),
    ).resolves.toMatchObject({ houseId: '123', groupId: '764', content: [member] });
  });
  test('sends exact group scope and does not claim a population total', async () => {
    const fetcher = source('[]');
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    const result = await client.call('leaf_get_group_users', { groupId: '764', limit: 5 });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string).params.arguments).toEqual({
      id_group: 764,
      limit: 5,
    });
    expect(result).toMatchObject({ completeness: 'bounded_source_response', groupId: '764' });
    expect(result).not.toHaveProperty('total');
  });
  test('blocks arbitrary tools and reversed windows before network calls', async () => {
    const fetcher = source('[]');
    const client = new LeafCommunityReadClient(endpoint, fetcher);
    await expect(client.call('send_message', { groupId: '764' })).rejects.toThrow();
    await expect(
      client.call('leaf_get_facility_bookings', {
        groupId: '764',
        dateFrom: '2026-10-06 00:00:00',
        dateTo: '2026-10-05 00:00:00',
      }),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  test('rejects identity injection and hides private errors', async () => {
    const invoke = jest.fn(async () => {
      throw new Error('private-token');
    });
    const [tool] = createLeafCommunityTools(invoke);
    await expect(tool.invoke({ groupId: '764', token: 'secret' })).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
    expect(JSON.parse(await tool.invoke({ groupId: '764' }))).toEqual({
      success: false,
      code: 'COMMUNITY_TOOL_UNAVAILABLE',
    });
  });
});
