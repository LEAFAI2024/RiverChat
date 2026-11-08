import type { Pool } from 'pg';
import { LeafMasterSettingsStore, matchesMasterTenant } from './master';

describe('Master deployment settings', () => {
  const query = jest.fn();
  const settings = new LeafMasterSettingsStore({ query } as unknown as Pool);

  beforeEach(() => query.mockReset());

  it('matches only the exact configured tenant, never an absent or different one', () => {
    expect(matchesMasterTenant('deployment-a', 'deployment-a')).toBe(true);
    expect(matchesMasterTenant('deployment-a', 'deployment-b')).toBe(false);
    expect(matchesMasterTenant('deployment-a', undefined)).toBe(false);
    expect(matchesMasterTenant('deployment-a', ' deployment-a')).toBe(false);
    expect(matchesMasterTenant('', '')).toBe(false);
  });

  it('returns an existing Agent reference for the exact deployment', async () => {
    query.mockResolvedValueOnce({ rows: [{ agent_id: 'agent_master' }] });
    await expect(settings.read('deployment-a')).resolves.toBe('agent_master');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('tenant_id=$1'), ['deployment-a']);
  });

  it('distinguishes unconfigured settings from a failed lookup', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('database offline'));
    await expect(settings.read('deployment-a')).resolves.toBeNull();
    await expect(settings.read('deployment-a')).rejects.toThrow('database offline');
  });

  it('rejects invalid identifiers before writing', async () => {
    await expect(settings.set('deployment-a', ' ')).rejects.toThrow('MASTER_SETTINGS_INVALID');
    await expect(settings.set(' deployment-a', 'agent_master')).rejects.toThrow(
      'MASTER_SETTINGS_INVALID',
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('updates the Agent reference within the configured deployment only', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await settings.set('deployment-a', 'agent_master');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT(tenant_id)'), [
      'deployment-a',
      'agent_master',
    ]);
  });
});
