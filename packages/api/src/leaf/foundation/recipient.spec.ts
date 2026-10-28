import { workOrderReadPermission } from '../workorders/permissions';
import { accessFixture } from './fixtures';
import { LeafFoundation } from './service';

const recipient = { tenantId: 'tenant-one', userId: 'recipient-one' };
const groupId = '764';

function setup() {
  let leafUserId: string | null = '202';
  let crossTenantCollision = false;
  const queries: Array<{ statement: string; values?: readonly unknown[] }> = [];
  const connection = {
    query: jest.fn(async (statement: string, values?: readonly unknown[]) => {
      queries.push({ statement, values });
      if (statement.includes('SELECT i.leaf_user_id FROM leaf_foundation.identities')) {
        return { rows: leafUserId && !crossTenantCollision ? [{ leaf_user_id: leafUserId }] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const getUserAccess = jest.fn(async (userId: string, selectedGroup: string) =>
    accessFixture(userId, selectedGroup),
  );
  const foundation = new LeafFoundation({
    pool: { connect: jest.fn(async () => connection) } as never,
    accessClient: { getUserAccess },
  });
  return {
    foundation,
    getUserAccess,
    connection,
    queries,
    setLeafUserId: (value: string | null) => {
      leafUserId = value;
    },
    setCrossTenantCollision: (value: boolean) => {
      crossTenantCollision = value;
    },
  };
}

it('looks up candidate bindings by exact tenant, Group and source IDs', async () => {
  const f = setup();
  await expect(f.foundation.recipientBindings('tenant-one', '764', ['202'])).resolves.toEqual([]);
  const query = f.queries.find(({ statement }) =>
    statement.includes('SELECT i.leaf_user_id, i.river_user_id'),
  );
  expect(query?.values).toEqual(['tenant-one', '764', ['202']]);
  expect(query?.statement).toContain('m.revoked_at IS NULL');
  expect(query?.statement).toContain('other.tenant_id<>i.tenant_id');
  await expect(
    f.foundation.recipientBindings('tenant-one', '764', ['507f191e810c19729de860ea']),
  ).rejects.toThrow('INVALID_RECIPIENT_SCOPE');
});

describe('offline recipient Group read verification', () => {
  it('denies a session whose LEAF identity differs from the current binding', async () => {
    const f = setup();
    await expect(
      f.foundation.verifyUserGroupAccess({ ...recipient, leafUserId: 'former' }, groupId),
    ).resolves.toBe(false);
    expect(f.getUserAccess).not.toHaveBeenCalled();
    await expect(
      f.foundation.verifyUserGroupAccess({ ...recipient, leafUserId: '202' }, groupId),
    ).resolves.toBe(true);
    expect(f.getUserAccess).toHaveBeenCalledWith('202', groupId);
  });

  it('rejects an invalid expected LEAF identity before contacting Access Right', async () => {
    const f = setup();
    await expect(
      f.foundation.verifyUserGroupAccess({ ...recipient, leafUserId: '' }, groupId),
    ).rejects.toThrow('INVALID_ID');
    expect(f.getUserAccess).not.toHaveBeenCalled();
  });

  it('uses the original expected identity if the caller mutates its object during lookup', async () => {
    const f = setup();
    const sessionRecipient = { ...recipient, leafUserId: 'former' };
    f.connection.query.mockImplementation(async (statement) => {
      if (statement.includes('SELECT i.leaf_user_id FROM leaf_foundation.identities')) {
        sessionRecipient.leafUserId = '202';
        return { rows: [{ leaf_user_id: '202' }] };
      }
      return { rows: [] };
    });
    await expect(f.foundation.verifyUserGroupAccess(sessionRecipient, groupId)).resolves.toBe(
      false,
    );
    expect(f.getUserAccess).not.toHaveBeenCalled();
  });

  it('denies when the session identity binding changes during the LEAF read', async () => {
    const f = setup();
    f.getUserAccess.mockImplementationOnce(async (userId, selectedGroup) => {
      f.setLeafUserId('203');
      return accessFixture(userId, selectedGroup);
    });
    await expect(
      f.foundation.verifyUserGroupAccess({ ...recipient, leafUserId: '202' }, groupId),
    ).resolves.toBe(false);
  });
  it('checks current group eligibility without granting a resource operation', async () => {
    const f = setup();
    await expect(f.foundation.verifyUserGroupAccess(recipient, groupId)).resolves.toBe(true);
    expect(f.getUserAccess).toHaveBeenCalledWith('202', groupId);
    f.setLeafUserId(null);
    await expect(f.foundation.verifyUserGroupAccess(recipient, groupId)).resolves.toBe(false);
  });
  it('uses exact tenant, recipient and Group, then checks live Access Right', async () => {
    const f = setup();
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).resolves.toBe(true);
    const identityQueries = f.queries.filter((item) =>
      item.statement.includes('SELECT i.leaf_user_id'),
    );
    expect(identityQueries).toHaveLength(2);
    expect(identityQueries.map((item) => item.values)).toEqual([
      [recipient.tenantId, recipient.userId, groupId],
      [recipient.tenantId, recipient.userId, groupId],
    ]);
    expect(identityQueries[0].statement).toContain('m.revoked_at IS NULL');
    expect(identityQueries[0].statement).toContain('other.tenant_id<>i.tenant_id');
    expect(f.getUserAccess).toHaveBeenCalledWith('202', groupId);
  });

  it('denies a missing or revoked membership before contacting Access Right', async () => {
    const f = setup();
    f.setLeafUserId(null);
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).resolves.toBe(false);
    expect(f.getUserAccess).not.toHaveBeenCalled();
  });

  it('denies an observed cross-tenant LEAF identity collision before contacting Access Right', async () => {
    const f = setup();
    f.setCrossTenantCollision(true);
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).resolves.toBe(false);
    expect(f.getUserAccess).not.toHaveBeenCalled();
  });

  it('denies identity changes during the external read', async () => {
    const f = setup();
    f.getUserAccess.mockImplementationOnce(async (userId, selectedGroup) => {
      f.setLeafUserId(null);
      return accessFixture(userId, selectedGroup);
    });
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).resolves.toBe(false);
  });

  it('denies a read-disabled module and rejects malformed permission before remote access', async () => {
    const f = setup();
    const payload = accessFixture('202', groupId);
    payload.packages[0].modules[0].actions.disabled = ['all'];
    f.getUserAccess.mockResolvedValueOnce(payload);
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).resolves.toBe(false);
    f.getUserAccess.mockClear();
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, {
        ...workOrderReadPermission,
        moduleCode: ' MODULE__PMS',
      }),
    ).rejects.toThrow('INVALID_PERMISSION');
    expect(f.getUserAccess).not.toHaveBeenCalled();
  });

  it('fails closed on a mismatched response and on Access Right outage', async () => {
    const f = setup();
    f.getUserAccess.mockResolvedValueOnce(accessFixture('another-user', groupId));
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).rejects.toThrow('ACCESS_IDENTITY_MISMATCH');
    f.getUserAccess.mockRejectedValueOnce(new Error('ACCESS_TRANSPORT_FAILED'));
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).rejects.toThrow('ACCESS_TRANSPORT_FAILED');
  });

  it('denies an empty Access Right package set and propagates a database outage', async () => {
    const f = setup();
    f.getUserAccess.mockResolvedValueOnce({
      ...accessFixture('202', groupId),
      packages: [],
    });
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).rejects.toThrow('ACCESS_NO_GROUP_ACCESS');
    f.setLeafUserId(null);
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).resolves.toBe(false);
    f.connection.query.mockRejectedValueOnce(new Error('DATABASE_UNAVAILABLE'));
    await expect(
      f.foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    ).rejects.toThrow('DATABASE_UNAVAILABLE');
  });
});
