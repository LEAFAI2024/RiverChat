import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loginRoundcube } from '../../../../packages/api/src/leaf/email/login';
import { verifyRoundcubeIdentity } from '../../../../packages/api/src/leaf/email/identity';
import { createRoundcubeIdentityTransport } from '../../../../packages/api/src/leaf/email/identityTransport';
import { createRoundcubeCookieJar } from '../../../../packages/api/src/leaf/email/cookie';
import { createRoundcubePrivateReadProvider } from '../../../../packages/api/src/leaf/email/roundcubeProvider';
import { createRoundcubeReadTransport } from '../../../../packages/api/src/leaf/email/readTransport';
import { createPrivateEmailCredentialVault } from '../../../../packages/api/src/leaf/email/credential';
import {
  sealPrivateEmailBundle,
  openPrivateEmailBundle,
} from '../../../../packages/api/src/leaf/email/credentialBundle';
import { createPrivateEmailService } from '../../../../packages/api/src/leaf/email/service';
import { registerPrivateEmailReadTool } from '../../../../packages/api/src/leaf/email/mcp';
import { createPrivateMailboxConnector } from '../../../../packages/api/src/leaf/email/connect';
import { createRoundcubeCredentialVerifier } from '../../../../packages/api/src/leaf/email/verifyCredentials';

async function run(secret: string, expectedUsername: string) {
  const jar = createRoundcubeCookieJar('http://127.0.0.1/');
  const fetchWithTimeout = (url: URL, init: RequestInit) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const requestIdentity = createRoundcubeIdentityTransport({
    baseUrl: 'http://127.0.0.1/',
    fetch: fetchWithTimeout,
    maxBodyBytes: 4096,
    maxCookieHeaderBytes: 4096,
  });
  const verifyIdentity = () =>
    verifyRoundcubeIdentity(
      {
        username: expectedUsername,
        storageHost: '127.0.0.1',
        storagePort: 1143,
        storageSecurity: 'ssl',
      },
      { ...jar, requestIdentity, maxAttempts: 2 },
    );
  try {
    await loginRoundcube(
      { username: 'synthetic@example.test', secret },
      {
        baseUrl: 'http://127.0.0.1/',
        fetch: fetchWithTimeout,
        jar,
        verifyIdentity,
        maxBodyBytes: 1_000_000,
        maxCookieHeaderBytes: 4096,
      },
    );
  } catch (error) {
    assert.equal(jar.cookieHeader(), '');
    throw error;
  }
}

async function main() {
  await run('synthetic-password', 'synthetic@example.test');
  await assert.rejects(() => run('invalid-password', 'synthetic@example.test'));
  await assert.rejects(
    () => run('synthetic-password', 'other@example.test'),
    /EMAIL_LOGIN_IDENTITY_MISMATCH/,
  );
  const transportConfig = {
    baseUrl: 'http://127.0.0.1/',
    fetch: (url: URL, init: RequestInit) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
    maxBodyBytes: 1_000_000,
    maxCookieHeaderBytes: 4096,
  };
  const providerIdentity = {
    username: 'synthetic@example.test',
    storageHost: '127.0.0.1',
    storagePort: 1143,
    storageSecurity: 'ssl' as const,
  };
  const read = createRoundcubePrivateReadProvider({
    ...transportConfig,
    readSession: createRoundcubeReadTransport(transportConfig),
    maxIdentityAttempts: 2,
  });
  assert.deepEqual(
    await read(
      {
        emailAddress: 'synthetic@example.test',
        authMode: 'password',
        secret: 'synthetic-password',
        identity: providerIdentity,
      },
      { operation: 'folders' },
    ),
    { folders: ['INBOX'] },
  );
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const connectorId = '0123456789abcdef01234567';
  let savedCredential = '';
  const connect = createPrivateMailboxConnector({
    vault,
    maxPasswordBytes: 4096,
    isSessionValid: async () => true,
    canConnect: async () => true,
    verifyCredentials: createRoundcubeCredentialVerifier({
      ...transportConfig,
      maxIdentityAttempts: 2,
    }),
    newMailboxId: () => connectorId,
    createMailbox: async (_owner, data) => {
      savedCredential = data.sealedCredential;
      return { id: data.id };
    },
  });
  const connectActor = {
    tenantId: 'synthetic-tenant',
    userId: 'synthetic-owner',
    sessionId: 'synthetic-session',
    surface: 'human' as const,
    projectId: null,
  };
  await assert.rejects(() =>
    connect(connectActor, { emailAddress: 'synthetic@example.test', password: 'invalid-password' }),
  );
  assert.equal(savedCredential, '');
  await connect(connectActor, {
    emailAddress: 'synthetic@example.test',
    password: 'synthetic-password',
  });
  assert.notEqual(savedCredential, 'synthetic-password');
  assert.deepEqual(
    openPrivateEmailBundle(
      vault,
      { tenantId: connectActor.tenantId, userId: connectActor.userId, mailboxId: connectorId },
      savedCredential,
    ),
    {
      emailAddress: 'synthetic@example.test',
      password: 'synthetic-password',
      identity: providerIdentity,
    },
  );
  const owner = {
    tenantId: 'synthetic-tenant',
    userId: 'synthetic-owner',
    mailboxId: 'synthetic-mailbox',
  };
  const sealedCredential = sealPrivateEmailBundle(
    vault,
    owner,
    'synthetic@example.test',
    'synthetic-password',
    providerIdentity,
  );
  const service = createPrivateEmailService({
    vault,
    findMailbox: async (actor, mailboxId) =>
      actor.userId === owner.userId &&
      actor.tenantId === owner.tenantId &&
      mailboxId === owner.mailboxId
        ? {
            id: owner.mailboxId,
            tenantId: owner.tenantId,
            ownerUserId: owner.userId,
            active: true,
            revision: 1,
          }
        : null,
    readCredential: async () => ({
      emailAddress: 'synthetic@example.test',
      authMode: 'password',
      sealedCredential,
      revision: 1,
    }),
    isSessionValid: async () => true,
    canReadEmail: async () => true,
    isProjectAllowed: async () => true,
    isPrivateContext: async () => true,
    readProvider: read,
  });
  let userId = owner.userId;
  const server = new McpServer({ name: 'synthetic-email', version: '1.0.0' });
  registerPrivateEmailReadTool(server, {
    maxResponseBytes: 4096,
    resolveContext: async () => ({
      actor: {
        userId,
        tenantId: owner.tenantId,
        sessionId: 'synthetic-session',
        surface: 'ai',
        projectId: 'synthetic-project',
      },
      mailboxId: owner.mailboxId,
    }),
    read: service,
  });
  const client = new Client({ name: 'synthetic-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    assert.notEqual(result.isError, true);
    assert.match(JSON.stringify(result), /INBOX/);
    assert.doesNotMatch(JSON.stringify(result), /synthetic-password/);
    userId = 'different-user';
    const denied = await client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    assert.equal(denied.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
  process.stdout.write(
    'PASS: verified synthetic credential enrollment, real IMAP folders, MCP owner access and other-user denial\n',
  );
}

main().catch((error: unknown) => {
  let code = 'UNKNOWN';
  if (error instanceof Error) {
    code = /^EMAIL_[A-Z_]+$/.test(error.message) ? error.message : error.name;
  }
  process.stderr.write(`FAIL: backend synthetic verification: ${code}\n`);
  process.exitCode = 1;
});
