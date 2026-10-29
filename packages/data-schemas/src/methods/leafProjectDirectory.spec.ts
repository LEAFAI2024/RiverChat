import type { LeafProjectDirectoryClient, LeafProjectDirectoryPool } from './leafProjectDirectory';
import { LeafProjectDirectoryStore } from './leafProjectDirectory';

function setup() {
  const query = jest.fn();
  const release = jest.fn();
  const client: LeafProjectDirectoryClient = { query, release };
  const pool: LeafProjectDirectoryPool = { connect: jest.fn().mockResolvedValue(client) };
  return { query, release, pool, store: new LeafProjectDirectoryStore(pool) };
}

describe('LeafProjectDirectoryStore', () => {
  it('lists tenant projects and retains active membership observations', async () => {
    const { query, release, store } = setup();
    query.mockResolvedValue({ rows: [{ group_id: '764', name: 'Hillcrest' }], rowCount: 1 });
    await expect(store.listProjects('tenant-a')).resolves.toEqual([
      { groupId: '764', name: 'Hillcrest' },
    ]);
    expect(query.mock.calls[0][0]).toContain('revoked_at IS NULL');
    expect(query.mock.calls[0][0]).toContain(
      'FROM leaf_foundation.projects p WHERE p.tenant_id=$1',
    );
    expect(query.mock.calls[0][0]).toContain('p.tenant_id=m.tenant_id AND p.group_id=m.group_id');
    expect(query.mock.calls[0][1]).toEqual(['tenant-a']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('joins members to identities by tenant and river user', async () => {
    const { query, release, store } = setup();
    query.mockResolvedValue({
      rows: [{ river_user_id: 'river-user', name: 'Teow', email: 'teow@example.com' }],
      rowCount: 1,
    });
    await expect(store.listMembers('tenant-a', '764')).resolves.toEqual([
      { userId: 'river-user', name: 'Teow', email: 'teow@example.com' },
    ]);
    expect(query.mock.calls[0][0]).toContain('USING (tenant_id,river_user_id)');
    expect(query.mock.calls[0][0]).toContain('m.group_id=$2 AND m.revoked_at IS NULL');
    expect(query.mock.calls[0][1]).toEqual(['tenant-a', '764']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid identifiers before connecting', async () => {
    const { pool, store } = setup();
    await expect(store.listProjects(' ')).rejects.toMatchObject({
      code: 'LEAF_PROJECT_DIRECTORY_INVALID',
    });
    await expect(store.listMembers('tenant-a', '')).rejects.toMatchObject({
      code: 'LEAF_PROJECT_DIRECTORY_INVALID',
    });
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('propagates query failures and releases the connection', async () => {
    const { query, release, store } = setup();
    const failure = new Error('database failure');
    query.mockRejectedValue(failure);
    await expect(store.listMembers('tenant-a', '764')).rejects.toBe(failure);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
