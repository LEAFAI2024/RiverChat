import { validateCommunityResidentLookup } from './communityResidents';

const snapshot = {
  groupId: '764',
  houseId: '123',
  unitId: 'A-1',
  sourceReadAt: '2026-10-08T01:00:00.000Z',
  sourceLimit: 50,
  coverage: 'bounded_source_response',
  items: [{ memberId: '456', houseId: '123', name: 'Resident', isOwner: true, isTenant: false }],
};

describe('resident response validation', () => {
  test('accepts the exact Group, unit and House relationship', () => {
    expect(validateCommunityResidentLookup(snapshot, '764', 'A-1')).toEqual(snapshot);
  });
  test.each([
    ['wrong Group', { ...snapshot, groupId: '765' }],
    ['wrong House', { ...snapshot, items: [{ ...snapshot.items[0], houseId: '999' }] }],
    ['duplicate member', { ...snapshot, items: [...snapshot.items, snapshot.items[0]] }],
    ['unsupported completeness', { ...snapshot, coverage: 'complete' }],
    [
      'too many members',
      {
        ...snapshot,
        items: Array.from({ length: 51 }, (_, index) => ({
          ...snapshot.items[0],
          memberId: String(index + 1),
        })),
      },
    ],
  ])('rejects %s', (_case, value) => {
    expect(() => validateCommunityResidentLookup(value, '764', 'A-1')).toThrow();
  });
  test('rejects a different requested unit even when the source result looks valid', () => {
    expect(() => validateCommunityResidentLookup(snapshot, '764', 'A-2')).toThrow();
  });
});
