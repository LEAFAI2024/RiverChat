import { sortLeafGroups } from './groupSort';

describe('sortLeafGroups', () => {
  test('sorts English display names naturally regardless of source order', () => {
    const groups = [
      { groupId: '10', name: 'Building 10' },
      { groupId: 'b', name: 'beta' },
      { groupId: '2', name: 'Building 2' },
      { groupId: 'a', name: 'Alpha' },
    ];

    expect(sortLeafGroups(groups, (group) => group.name).map((group) => group.name)).toEqual([
      'Alpha',
      'beta',
      'Building 2',
      'Building 10',
    ]);
  });

  test('uses a deterministic code-unit Group ID tie-break for case-insensitive name ties', () => {
    const groups = [
      { groupId: 'g10', name: 'alpha' },
      { groupId: 'g2', name: 'Alpha' },
      { groupId: 'G2', name: 'ALPHA' },
    ];
    const displayName = (group: (typeof groups)[number]) => group.name;

    expect(sortLeafGroups(groups, displayName).map((group) => group.groupId)).toEqual([
      'G2',
      'g10',
      'g2',
    ]);
    expect(
      sortLeafGroups([...groups].reverse(), displayName).map((group) => group.groupId),
    ).toEqual(['G2', 'g10', 'g2']);
  });
});
