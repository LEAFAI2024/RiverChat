import { lookupCommunityResidents } from './residents';

const house = 'ID: 123 | Unit: A-1 | Address: Test | Status: active | id_group: 764';
const member =
  'ID: 456 | id_house: 123 | Name: Resident | Phone: 0123456789 | Owner: 1 | Tenant: 0';
const readAt = '2026-10-08T01:00:00.000Z';
const source = (tool: string, content: string) => ({
  sourceTool: tool,
  groupId: '764',
  sourceReadAt: readAt,
  completeness: 'bounded_source_response',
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

  test('rejects a source response with no content blocks instead of treating it as an empty result', async () => {
    const read = jest.fn().mockResolvedValue({ ...source('find_houses', '[]'), content: [] });
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_SOURCE_INVALID',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('reports no exact House only when the source explicitly returns an empty array', async () => {
    const read = jest.fn().mockResolvedValue(source('find_houses', '[]'));
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_HOUSE_NOT_FOUND',
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('rejects a member response with no content blocks instead of returning zero residents', async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(source('find_houses', house))
      .mockResolvedValueOnce({ ...source('find_house_members', '[]'), content: [] });
    await expect(lookupCommunityResidents(read, '764', 'A-1')).rejects.toThrow(
      'CONTACTS_SOURCE_INVALID',
    );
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
