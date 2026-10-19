import { LeafCommunityReadClient } from '../work/community-tools';
import { lookupCommunityResidents } from './residents';

const house = 'ID: 123 | Unit: A-1 | Address: Test | Status: active | id_group: 764';
const member =
  'ID: 456 | id_house: 123 | Name: Resident | Phone: 0123456789 | Owner: 1 | Tenant: 0';
const readAt = '2026-10-08T01:00:00.000Z';
const source = (tool: string, content: string, rawResultCount?: number) => ({
  sourceTool: tool,
  groupId: '764',
  sourceReadAt: readAt,
  completeness: 'bounded_source_response',
  ...(tool === 'find_houses'
    ? {
        rawResultCount:
          rawResultCount ??
          (content === '[]' ? 0 : content.split(/\r?\n/).filter((row) => row.trim()).length),
      }
    : {}),
  content: [content],
});

describe('bounded community resident lookup', () => {
  test('uses an exact same-Group House before reading member contacts', async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(source('find_houses', house))
      .mockResolvedValueOnce(source('find_house_members', member));
    const result = await lookupCommunityResidents(read, '764', 'A-1');
    expect(read.mock.calls).toEqual([
      ['leaf_find_houses', { groupId: '764', unitId: 'A-1', limit: 50 }],
      ['leaf_find_house_members', { groupId: '764', houseId: '123', limit: 50 }],
    ]);
    expect(result).toMatchObject({
      houseId: '123',
      sourceLimit: 50,
      coverage: 'bounded_source_response',
      items: [{ memberId: '456', phone: '0123456789', isOwner: true, isTenant: false }],
    });
  });

  test('refuses uniqueness when 50 raw results leave one House after Group filtering', async () => {
    const rawRows = [
      house,
      ...Array.from({ length: 49 }, (_, index) =>
        house.replace('ID: 123', `ID: ${index + 124}`).replace('id_group: 764', 'id_group: 765'),
      ),
    ];
    const requestSource = jest.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { content: rawRows.map((text) => ({ type: 'text', text })) },
        }),
      );
    });
    const client = new LeafCommunityReadClient(
      'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
      requestSource,
    );

    await expect(
      lookupCommunityResidents((name, input) => client.call(name, input), '764', 'A-1'),
    ).rejects.toThrow('CONTACTS_SOURCE_COVERAGE_INSUFFICIENT');
    expect(requestSource).toHaveBeenCalledTimes(1);
  });

  test('treats a successful result filtered to no same-Group Houses as insufficient coverage', async () => {
    const foreignHouse = house.replace('id_group: 764', 'id_group: 765');
    const requestSource = jest.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { content: [{ type: 'text', text: foreignHouse }] },
        }),
      );
    });
    const client = new LeafCommunityReadClient(
      'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
      requestSource,
    );

    await expect(
      lookupCommunityResidents((name, input) => client.call(name, input), '764', 'A-1'),
    ).rejects.toThrow('CONTACTS_SOURCE_COVERAGE_INSUFFICIENT');
    expect(requestSource).toHaveBeenCalledTimes(1);
  });

  test('allows an exact same-Group House when the raw source result is below the limit', async () => {
    const requestSource = jest.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string);
      const text = request.params.name === 'find_houses' ? house : member;
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { content: [{ type: 'text', text }] },
        }),
      );
    });
    const client = new LeafCommunityReadClient(
      'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
      requestSource,
    );

    await expect(
      lookupCommunityResidents((name, input) => client.call(name, input), '764', 'A-1'),
    ).resolves.toMatchObject({ houseId: '123', items: [{ memberId: '456' }] });
    expect(requestSource).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['other Group', house.replace('id_group: 764', 'id_group: 765')],
    ['wrong unit', house.replace('Unit: A-1', 'Unit: A-2')],
    ['ambiguous house', `${house}\n${house.replace('ID: 123', 'ID: 124')}`],
    ['malformed', 'ID: malformed'],
  ])('blocks %s before member read', async (_case, listing) => {
    const read = jest.fn().mockResolvedValue(source('find_houses', listing));
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('treats an empty house result as insufficient coverage, not a missing House', async () => {
    const read = jest.fn().mockResolvedValue({
      ...source('find_houses', '', 0),
      content: [],
    });
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_SOURCE_COVERAGE_INSUFFICIENT',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('propagates source errors instead of treating them as an empty result', async () => {
    const read = jest.fn().mockRejectedValue(new Error('COMMUNITY_SOURCE_HTTP_FAILED'));
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'COMMUNITY_SOURCE_HTTP_FAILED',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('rejects a missing content field instead of treating a malformed source response as empty', async () => {
    const { content: _content, ...malformed } = source('find_houses', '[]');
    const read = jest.fn().mockResolvedValue(malformed);
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_SOURCE_INVALID',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('does not report an absent House from an empty bounded response', async () => {
    const read = jest.fn().mockResolvedValue(source('find_houses', '[]'));
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_SOURCE_COVERAGE_INSUFFICIENT',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('returns an empty resident list for a successful member query with no rows', async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(source('find_houses', house))
      .mockResolvedValueOnce({ ...source('find_house_members', ''), content: [] });
    await expect(lookupCommunityResidents(read, '764', 'A-1')).resolves.toMatchObject({
      groupId: '764',
      houseId: '123',
      items: [],
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  test.each([
    '2026-02-30T01:00:00.000Z',
    '2026-10-08T01:00:00Z',
    '2026-10-08T09:00:00.000+08:00',
    'yesterday',
  ])('rejects incomplete or noncanonical source timestamp %s', async (sourceReadAt) => {
    const read = jest.fn().mockResolvedValue({
      ...source('find_houses', house),
      sourceReadAt,
    });
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_SOURCE_INVALID',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test.each([
    member.replace('id_house: 123', 'id_house: 999'),
    `${member}\n${member}`,
    'ID: malformed',
  ])('blocks invalid member rows', async (listing) => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(source('find_houses', house))
      .mockResolvedValueOnce(source('find_house_members', listing));
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow();
  });

  test('does not invent absent contact fields', async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(source('find_houses', house))
      .mockResolvedValueOnce(
        source(
          'find_house_members',
          'ID: 456 | id_house: 123 | Name:  | Phone:  | Owner: 0 | Tenant: 0',
        ),
      );
    const result = await lookupCommunityResidents(read, '764', 'A-1');
    expect(result.items).toEqual([
      { memberId: '456', houseId: '123', isOwner: false, isTenant: false },
    ]);
  });
});
