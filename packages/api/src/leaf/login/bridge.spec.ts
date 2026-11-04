import { Pool } from 'pg';
import { LeafLoginBridge, MAX_LEAF_SESSION_TTL_MS, leafSessionTtlFromEnv } from './bridge';
import { LeafFoundation } from '../foundation/service';
import { LeafLoginClient } from './client';

describe('LeafLoginBridge session lifetime', () => {
  const pool = new Pool({ connectionString: 'postgres://unused:unused@127.0.0.1:1/unused' });
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async () => {
        throw new Error('not used');
      },
    },
  });
  const loginClient = new LeafLoginClient({
    baseUrl: 'https://leaf.example.test/api/',
    getAppSecret: () => 'test-secret',
  });

  afterAll(async () => {
    await pool.end();
  });

  const createBridge = (sessionTtlMs: number) =>
    new LeafLoginBridge({
      pool,
      foundation,
      tenantId: 'tenant',
      encryptionKey: Buffer.alloc(32, 1),
      sessionTtlMs,
      provisionUser: async () => {},
      loginClient,
    });

  it('accepts the three-year default', () => {
    expect(leafSessionTtlFromEnv({})).toBe(MAX_LEAF_SESSION_TTL_MS);
    expect(() => createBridge(leafSessionTtlFromEnv({}))).not.toThrow();
  });

  it('keeps an explicit session lifetime and rejects an invalid override', () => {
    expect(leafSessionTtlFromEnv({ LEAF_SESSION_TTL_MS: '60000' })).toBe(60000);
    expect(() => createBridge(leafSessionTtlFromEnv({ LEAF_SESSION_TTL_MS: 'invalid' }))).toThrow(
      'INVALID_BRIDGE_CONFIGURATION',
    );
  });

  it('rejects a session lifetime beyond three years', () => {
    expect(() => createBridge(MAX_LEAF_SESSION_TTL_MS + 1)).toThrow('INVALID_BRIDGE_CONFIGURATION');
  });
});
