import {
  createWhatsAppCompanyLineAdminUserResolvers,
  mapWhatsAppCompanyLineAdminUsers,
} from './users';

describe('mapWhatsAppCompanyLineAdminUsers', () => {
  test('returns plain user directory records including the current role', () => {
    expect(
      mapWhatsAppCompanyLineAdminUsers([
        {
          platformUserId: 'platform-user-1',
          displayName: 'Teow',
          role: 'USER',
        },
        { platformUserId: 'platform-user-2', displayName: 'Admin', role: null },
      ]),
    ).toEqual([
      { platformUserId: 'platform-user-1', displayName: 'Teow', role: 'USER' },
      { platformUserId: 'platform-user-2', displayName: 'Admin', role: null },
    ]);
  });

  test.each([
    { users: [{ platformUserId: '', displayName: 'Teow', role: 'USER' }] },
    { users: [{ platformUserId: 'user-1', displayName: ' ', role: 'USER' }] },
    { users: [{ platformUserId: 'user-1', displayName: 'Teow ', role: 'USER' }] },
  ])('rejects invalid directory records: $users', ({ users }) => {
    expect(() => mapWhatsAppCompanyLineAdminUsers(users)).toThrow(
      /Platform user (?:directory record|role record) is invalid/,
    );
  });

  test('rejects a directory record with a numeric role at runtime', () => {
    const users = [{ platformUserId: 'user-1', displayName: 'Teow', role: 1 }];
    expect(() => {
      // @ts-expect-error Unvalidated directory data can violate the declared role type at runtime.
      mapWhatsAppCompanyLineAdminUsers(users);
    }).toThrow('Platform user role record is invalid');
  });
});

describe('createWhatsAppCompanyLineAdminUserResolvers', () => {
  const identity = {
    riverUserId: 'river-user-1',
    leafUserId: 'leaf-user-1',
    displayName: 'Teow',
  };

  test('lists users with verified tenant identities and checks assignments against the exact ID', async () => {
    const listVerifiedLeafTenantUsers = jest.fn(async () => [
      { platformUserId: 'river-user-1', displayName: 'Teow', role: 'USER' },
    ]);
    const resolvers = createWhatsAppCompanyLineAdminUserResolvers(listVerifiedLeafTenantUsers);
    const context = { tenantId: 'tenant-a', actorUserId: 'admin' };

    await expect(resolvers.isEligiblePlatformUser(context, identity)).resolves.toBe(true);
    await expect(
      resolvers.listEligiblePlatformUsers(context, [identity], {
        search: 'Teow',
        offset: 0,
        limit: 51,
      }),
    ).resolves.toEqual([{ platformUserId: 'river-user-1', displayName: 'Teow', role: 'USER' }]);
    expect(listVerifiedLeafTenantUsers).toHaveBeenLastCalledWith({
      tenantId: 'tenant-a',
      identities: [identity],
      search: 'Teow',
      offset: 0,
      limit: 51,
    });
  });

  test('does not mark an identity eligible when the exact platform user is absent', async () => {
    const resolvers = createWhatsAppCompanyLineAdminUserResolvers(async () => [
      { platformUserId: 'different-user', displayName: 'Teow', role: 'USER' },
    ]);

    await expect(
      resolvers.isEligiblePlatformUser({ tenantId: 'tenant-a' }, identity),
    ).resolves.toBe(false);
  });
});
