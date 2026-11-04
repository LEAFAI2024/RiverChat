import { Pool } from 'pg';
import { LeafLoginBridge, MAX_LEAF_SESSION_TTL_MS } from './bridge';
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
    expect(() => createBridge(MAX_LEAF_SESSION_TTL_MS)).not.toThrow();
  });

  it('rejects a session lifetime beyond three years', () => {
    expect(() => createBridge(MAX_LEAF_SESSION_TTL_MS + 1)).toThrow('INVALID_BRIDGE_CONFIGURATION');
  });
});
