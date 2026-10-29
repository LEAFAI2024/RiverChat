import type { RcConnection, RcPool } from './rcAccounts';
import { createRcAccountStore } from './rcAccounts';

describe('RC metadata store', () => {
  let query: jest.Mock;
  let release: jest.Mock;
  let pool: RcPool;

  beforeEach(() => {
    query = jest.fn();
    release = jest.fn();
    pool = { connect: async () => ({ query, release }) as RcConnection };
  });

  it('reads one assignment using both tenant and RC ID', async () => {
    query.mockResolvedValueOnce({
      rows: [{ id: 'rc', tenant_id: 't', project_id: 'p', holder_id: 'b', version: 2 }],
    });
    expect(await createRcAccountStore(pool).getById('t', 'rc')).toEqual({
      id: 'rc',
      tenantId: 't',
      projectId: 'p',
      holderId: 'b',
      version: 2,
    });
    expect(query.mock.calls[0][0]).toContain('WHERE tenant_id=$1 AND id=$2');
    expect(query.mock.calls[0][1]).toEqual(['t', 'rc']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('reads an RC preference only for the authenticated tenant and holder', async () => {
    query.mockResolvedValueOnce({ rows: [{ rc_id: 'rc-a', version: 3 }] });
    await expect(createRcAccountStore(pool).getSelectionPreference('tenant-a', 'user-a')).resolves.toEqual({
      rcId: 'rc-a',
      version: 3,
    });
    expect(query.mock.calls[0][0]).toContain(
      'WHERE tenant_id=$1 AND river_user_id=$2',
    );
    expect(query.mock.calls[0][1]).toEqual(['tenant-a', 'user-a']);
  });

  it('saves an RC preference only while the exact assignment version is current', async () => {
    query.mockImplementation(async (sql) =>
      String(sql).includes('SELECT project_id')
        ? { rows: [{ project_id: 'site-a' }] }
        : String(sql).includes('INSERT INTO leaf_foundation.rc_selection_preferences')
          ? { rows: [{ rc_id: 'rc-a' }] }
          : { rows: [] },
    );
    await expect(
      createRcAccountStore(pool).setSelectionPreference('tenant-a', 'user-a', 'rc-a', 3),
    ).resolves.toBe(true);
    expect(query.mock.calls[0][0]).toBe('BEGIN');
    expect(query.mock.calls[1][0]).toContain('holder_id=$3 AND version=$4 FOR SHARE');
    expect(query.mock.calls[1][1]).toEqual(['tenant-a', 'rc-a', 'user-a', 3]);
    expect(query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });

  it('does not save a preference for a stale or reassigned RC', async () => {
    query.mockImplementation(async (sql) =>
      String(sql) === 'BEGIN' ? { rows: [] } : { rows: [] },
    );
    await expect(
      createRcAccountStore(pool).setSelectionPreference('tenant-a', 'user-a', 'rc-a', 2),
    ).resolves.toBe(false);
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[2][0]).toBe('ROLLBACK');
  });

  it('provisions at most one RC per eligible holder and project in one transaction', async () => {
    query.mockImplementation(async (sql) =>
      String(sql).includes('WITH eligible')
        ? { rows: [{ id: 'RC-created-or-existing' }] }
        : String(sql).includes('bridge_sessions')
          ? { rows: [{ leaf_user_id: 'leaf' }] }
          : String(sql).includes('leaf_foundation.sessions')
            ? { rows: [{ session_hash: 'hash' }] }
            : String(sql).includes('leaf_foundation.identities')
              ? { rows: [{ leaf_user_id: 'leaf' }] }
              : { rows: [] },
    );
    await createRcAccountStore(pool, async () => true).ensureForHolderProjects(
      'tenant',
      'holder',
      'leaf',
      'session',
      ['site-a', 'site-b'],
    );
    expect(query.mock.calls[0][0]).toBe('BEGIN');
    const inserts = query.mock.calls.filter(([sql]) =>
      String(sql).includes('INSERT INTO leaf_foundation.rc_accounts'),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts[0][0]).toContain('JOIN leaf_foundation.memberships');
    expect(inserts[0][0]).toContain('NOT EXISTS (SELECT 1 FROM existing)');
    expect(inserts[0][1]?.[2]).toBe('site-a');
    expect(inserts[1][1]?.[2]).toBe('site-b');
    expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('COMMIT');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('fails closed when a project is no longer backed by an active membership', async () => {
    query.mockImplementation(async (sql) => {
      if (String(sql).includes('bridge_sessions')) return { rows: [{ leaf_user_id: 'leaf' }] };
      if (String(sql).includes('leaf_foundation.sessions'))
        return { rows: [{ session_hash: 'hash' }] };
      if (
        String(sql).includes('leaf_foundation.identities') &&
        !String(sql).includes('WITH eligible')
      )
        return { rows: [{ leaf_user_id: 'leaf' }] };
      return { rows: [] };
    });
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        'tenant',
        'holder',
        'leaf',
        'session',
        ['site'],
      ),
    ).rejects.toThrow('RC_PROVISION_MEMBERSHIP_NOT_CONFIRMED');
    expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('rolls back if automatic RC provisioning fails', async () => {
    const failure = new Error('database unavailable');
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ rows: [] });
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        'tenant',
        'holder',
        'leaf',
        'session',
        ['site'],
      ),
    ).rejects.toBe(failure);
    expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('rejects provisioning without a snapshot verifier', async () => {
    await expect(
      createRcAccountStore(pool).ensureForHolderProjects('tenant', 'holder', 'leaf', 'session', [
        'site',
      ]),
    ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
    expect(query).not.toHaveBeenCalled();
  });

  it('returns null only when the requested assignment is absent', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    expect(await createRcAccountStore(pool).getById('t', 'missing')).toBeNull();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('propagates assignment lookup failure and releases the connection', async () => {
    const failure = new Error('database unavailable');
    query.mockRejectedValueOnce(failure);
    await expect(createRcAccountStore(pool).getById('t', 'rc')).rejects.toBe(failure);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate assignments rather than selecting an arbitrary record', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'rc' }, { id: 'rc' }] });
    await expect(createRcAccountStore(pool).getById('t', 'rc')).rejects.toThrow(
      'DUPLICATE_RC_ASSIGNMENT',
    );
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('scopes personal accounts to the current tenant and holder', async () => {
    query.mockResolvedValueOnce({
      rows: [
        {
          id: 'rc',
          tenant_id: 't',
          project_id: 'p',
          holder_id: 'b',
          version: 1,
          project_name: 'Site',
        },
      ],
    });
    expect(await createRcAccountStore(pool).listForHolder('t', 'b')).toEqual([
      {
        id: 'rc',
        tenantId: 't',
        projectId: 'p',
        holderId: 'b',
        version: 1,
        holderName: null,
        projectName: 'Site',
      },
    ]);
    expect(query.mock.calls[0][0]).toContain('rc.tenant_id=$1 AND rc.holder_id=$2');
    expect(query.mock.calls[0][1]).toEqual(['t', 'b']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('looks up holder names only in the same tenant and preserves missing identities', async () => {
    query.mockResolvedValueOnce({
      rows: [
        {
          id: 'rc-a',
          tenant_id: 't',
          project_id: 'p',
          holder_id: 'a',
          version: 1,
          holder_name: 'Alice',
          project_name: 'Site',
        },
        {
          id: 'rc-b',
          tenant_id: 't',
          project_id: 'p',
          holder_id: null,
          version: 0,
          holder_name: null,
          project_name: 'Site',
        },
        {
          id: 'rc-c',
          tenant_id: 't',
          project_id: 'p',
          holder_id: 'missing',
          version: 1,
          holder_name: null,
          project_name: null,
        },
      ],
    });
    expect(await createRcAccountStore(pool).listForManagement('t')).toEqual([
      {
        id: 'rc-a',
        tenantId: 't',
        projectId: 'p',
        holderId: 'a',
        version: 1,
        holderName: 'Alice',
        projectName: 'Site',
      },
      {
        id: 'rc-b',
        tenantId: 't',
        projectId: 'p',
        holderId: null,
        version: 0,
        holderName: null,
        projectName: 'Site',
      },
      {
        id: 'rc-c',
        tenantId: 't',
        projectId: 'p',
        holderId: 'missing',
        version: 1,
        holderName: null,
        projectName: null,
      },
    ]);
    expect(query.mock.calls[0][0]).toContain('i.tenant_id=rc.tenant_id');
    expect(query.mock.calls[0][0]).toContain('p.tenant_id=rc.tenant_id');
    expect(query.mock.calls[0][1]).toEqual(['t']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('propagates a database failure and releases the connection', async () => {
    const failure = new Error('database unavailable');
    query.mockRejectedValueOnce(failure);
    await expect(createRcAccountStore(pool).listForManagement('t')).rejects.toBe(failure);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
