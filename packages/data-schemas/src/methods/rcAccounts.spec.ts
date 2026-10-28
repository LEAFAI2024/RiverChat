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
