import { mapWhatsAppCompanyLineAdminUsers } from './users';

describe('mapWhatsAppCompanyLineAdminUsers', () => {
  test('returns plain user directory records including the current role', () => {
    expect(
      mapWhatsAppCompanyLineAdminUsers([
        {
          _id: { toString: () => 'platform-user-1' },
          name: 'Teow',
          role: 'USER',
        },
        { _id: 'platform-user-2', name: 'Admin', role: null },
      ]),
    ).toEqual([
      { platformUserId: 'platform-user-1', displayName: 'Teow', role: 'USER' },
      { platformUserId: 'platform-user-2', displayName: 'Admin', role: null },
    ]);
  });

  test.each([
    { users: [{ _id: null, name: 'Teow', role: 'USER' }] },
    { users: [{ _id: 'user-1', name: ' ', role: 'USER' }] },
    { users: [{ _id: 'user-1', name: 'Teow ', role: 'USER' }] },
    { users: [{ _id: 'user-1', name: 'Teow', role: 1 }] },
  ])('rejects invalid directory records: $users', ({ users }) => {
    expect(() => mapWhatsAppCompanyLineAdminUsers(users)).toThrow(
      /Platform user (?:directory record|role record) is invalid/,
    );
  });
});
