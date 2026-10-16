import { Pool } from 'pg';
import { VoiceCredentialsStore } from './credentials';

const previousKey = process.env.CREDS_KEY;
beforeEach(() => {
  process.env.CREDS_KEY = '11'.repeat(32);
});
afterEach(() => {
  if (previousKey === undefined) delete process.env.CREDS_KEY;
  else process.env.CREDS_KEY = previousKey;
});

describe('VoiceCredentialsStore', () => {
  const pool = new Pool();
  afterAll(async () => pool.end());

  it('stores only authenticated ciphertext and reads the original key', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementationOnce(async () => ({
      rows: [],
      rowCount: 1,
      command: 'INSERT',
      oid: 0,
      fields: [],
    }));
    const store = new VoiceCredentialsStore(pool, 5000);
    await store.save('tenant-1', 'https://engine.example/', 'private-test-key');
    const sealedKey = String((query.mock.calls[0][1] as string[])[2]);
    expect(sealedKey).toMatch(/^gcm1:/);
    expect(sealedKey).not.toContain('private-test-key');
    query.mockImplementation(async () => ({
      rows: [{ base_url: 'https://engine.example/', sealed_key: sealedKey }],
      rowCount: 1,
      command: 'SELECT',
      oid: 0,
      fields: [],
    }));
    expect(await store.read('tenant-1')).toEqual({
      baseUrl: 'https://engine.example/',
      serviceKey: 'private-test-key',
    });
    expect(await store.publicState('tenant-1')).toEqual({
      configured: true,
      baseUrl: 'https://engine.example/',
      keyPreview: 'Configured',
    });
    query.mockRestore();
  });

  it('fails closed when the encryption key is absent', async () => {
    const query = jest.spyOn(pool, 'query');
    delete process.env.CREDS_KEY;
    const store = new VoiceCredentialsStore(pool, 5000);
    await expect(
      store.save('tenant-1', 'https://engine.example/', 'private-test-key'),
    ).rejects.toThrow('VOICE_SECRET_ENCRYPTION_UNAVAILABLE');
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
  });

  it('rejects ciphertext tampering rather than reporting configured', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [
        {
          base_url: 'https://engine.example/',
          sealed_key: `gcm1:${'00'.repeat(12)}:${'00'.repeat(16)}:00`,
        },
      ],
      rowCount: 1,
      command: 'SELECT',
      oid: 0,
      fields: [],
    }));
    const store = new VoiceCredentialsStore(pool, 5000);
    await expect(store.publicState('tenant-1')).rejects.toThrow();
    query.mockRestore();
  });
});
