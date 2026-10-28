import { createRcAccountStore } from './rcAccounts';
import type { RcConnection, RcPool } from './rcAccounts';

describe('RC metadata store', () => {
  let query: jest.Mock;
  let release: jest.Mock;
  let pool: RcPool;

  beforeEach(() => {
    query = jest.fn();
    release = jest.fn();
    pool = { connect: async () => ({ query, release }) as RcConnection };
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
