import { Pool } from 'pg';
import { z } from 'zod';
import { LeafLoginAuthority } from './authority';
import { LeafLoginClient } from './client';
import { createLeafAuthorityApp } from './authority-http';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Missing authority configuration ' + name);
  return value;
}
const key = Buffer.from(required('LEAF_AUTHORITY_ENCRYPTION_KEY'), 'base64');
if (key.length !== 32 || key.toString('base64') !== required('LEAF_AUTHORITY_ENCRYPTION_KEY'))
  throw new Error('Invalid authority encryption key');
const deployments = z
  .array(z.object({ id: z.string().min(1), key: z.string().min(32), administrative: z.boolean() }))
  .min(1)
  .parse(JSON.parse(required('LEAF_AUTHORITY_DEPLOYMENTS')));
const pool = new Pool({
  connectionString: required('LEAF_AUTHORITY_DATABASE_URL'),
  max: 8,
  connectionTimeoutMillis: 10000,
});
pool.on('error', () => {
  console.error('[leaf-authority] database connection unavailable');
});
const authority = new LeafLoginAuthority({
  pool,
  encryptionKey: key,
  sessionTtlMs:
    process.env.LEAF_AUTHORITY_SESSION_TTL_MS === undefined
      ? 3 * 365 * 86400000
      : Number(process.env.LEAF_AUTHORITY_SESSION_TTL_MS),
  loginClient: new LeafLoginClient({
    baseUrl: required('LEAF_LOGIN_API_BASE'),
    getAppSecret: () => required('LEAF_LOGIN_APP_SECRET'),
  }),
});
const ready = authority.bootstrap();
void ready.catch(() => {
  console.error('[leaf-authority] initialization failed');
});
const app = createLeafAuthorityApp({ authority, deployments, ready });
const port = Number(process.env.LEAF_AUTHORITY_PORT ?? '33190');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid authority port');
const server = app.listen(port, '0.0.0.0', () => console.log('[leaf-authority] listening'));
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.maxRequestsPerSocket = 100;
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      void pool.end().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
    setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 15000).unref();
  });
