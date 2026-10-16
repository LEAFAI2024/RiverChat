import { Client, Pool } from 'pg';
import { VoiceSettingsStore } from './settings';

describe('VoiceSettingsStore', () => {
  const pool = new Pool();
  afterAll(async () => pool.end());

  it('requires a global and a specific Group opt-in', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [{ enabled: false }],
      rowCount: 1,
      command: 'SELECT',
      oid: 0,
      fields: [],
    }));
    const settings = new VoiceSettingsStore(pool);
    expect(await settings.isEnabled('tenant-1', '764')).toBe(false);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('AND EXISTS'), ['tenant-1', '764']);
    query.mockRestore();
  });

  it('uses the supplied transaction executor without borrowing or querying the pool', async () => {
    const poolConnect = jest.spyOn(pool, 'connect');
    const poolQuery = jest.spyOn(pool, 'query');
    const transactionClient = new Client();
    const transactionQuery = jest
      .spyOn(transactionClient, 'query')
      .mockImplementation(async () => ({
        rows: [{ enabled: true }],
        rowCount: 1,
        command: 'SELECT',
        oid: 0,
        fields: [],
      }));
    const settings = new VoiceSettingsStore(pool);

    await expect(settings.isEnabled('tenant-1', '764', transactionClient)).resolves.toBe(true);

    expect(transactionQuery).toHaveBeenCalledTimes(1);
    expect(transactionQuery.mock.calls[0][0]).toContain('voice_global_settings');
    expect(poolConnect).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('rejects missing or invalid tenant and Group IDs before database access', async () => {
    const query = jest.spyOn(pool, 'query');
    const settings = new VoiceSettingsStore(pool);
    await expect(settings.isEnabled('', '764')).rejects.toThrow('VOICE_TENANT_INVALID');
    await expect(settings.isEnabled('tenant-1', '0')).rejects.toThrow('VOICE_GROUP_ID_INVALID');
    await expect(settings.setGroup('tenant-1', '764', undefined as never)).rejects.toThrow(
      'VOICE_SETTING_INVALID',
    );
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
  });

  it('persists global and Group switches with tenant-scoped upserts', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [],
      rowCount: 1,
      command: 'INSERT',
      oid: 0,
      fields: [],
    }));
    const settings = new VoiceSettingsStore(pool);
    await settings.setGlobal('tenant-1', true);
    await settings.setGroup('tenant-1', '764', true);
    expect(query.mock.calls[0][0]).toContain('voice_global_settings');
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (tenant_id) DO UPDATE');
    expect(query.mock.calls[0][1]).toEqual(['tenant-1', true]);
    expect(query.mock.calls[1][0]).toContain('voice_group_settings');
    expect(query.mock.calls[1][0]).toContain('ON CONFLICT (tenant_id,group_id) DO UPDATE');
    expect(query.mock.calls[1][1]).toEqual(['tenant-1', '764', true]);
    query.mockRestore();
  });
});
