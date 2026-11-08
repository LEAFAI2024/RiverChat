import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { roleSchema, runAsSystem, tenantStorage } from '@librechat/data-schemas';
import { PermissionTypes, roleDefaults, SystemRoles } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { LeafRuntimeOptions } from './runtime';
import { createPrivateEmailCredentialVault } from '../email/credential';
import * as whatsappSchema from '../whatsapp-company-lines/postgres';
import { sealPrivateEmailBundle } from '../email/credentialBundle';
import { LeafCompanyFormSync } from '../company-data/system-sync';
import { VoiceCredentialsStore } from '../../voice/credentials';
import { VoiceAdmissionsStore } from '../../voice/admissions';
import { WhatsAppSummaryStore } from '../whatsapp/summary';
import { VoiceSettingsStore } from '../../voice/settings';
import { LeafConversationStore } from './conversations';
import { WhatsAppStore } from '../whatsapp/store';
import * as shutdown from '../../app/shutdown';
import { LeafComposerStore } from './composer';
import { LeafWorkStore } from '../work/store';
import { createLeafRuntime } from './runtime';
import { LEAF_SESSION_COOKIE } from './http';
import { LeafLoginBridge } from './bridge';
import { LeafDraftStore } from './drafts';

it('rechecks the ordinary LEAF Email role after the provider returns', async () => {
  const shutdownTasks: Array<() => void | Promise<void>> = [];
  jest.spyOn(shutdown, 'registerShutdownTask').mockImplementation((_name, task) => {
    shutdownTasks.push(task);
  });
  // The HTTP router, role gate and return-time authorizer are real. Stub external startup stores.
  jest.spyOn(LeafLoginBridge.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(LeafDraftStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(LeafConversationStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(LeafComposerStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(LeafWorkStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(LeafCompanyFormSync.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(VoiceSettingsStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(VoiceCredentialsStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(VoiceAdmissionsStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(WhatsAppStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(WhatsAppSummaryStore.prototype, 'bootstrap').mockResolvedValue(undefined);
  jest.spyOn(whatsappSchema, 'bootstrapWhatsAppCompanyLineSchema').mockResolvedValue(undefined);

  const context = {
    tenantId: 'email-test-tenant',
    riverUserId: 'user-a',
    leafUserId: '61',
    sessionId: 'b'.repeat(64),
  };
  jest.spyOn(LeafLoginBridge.prototype, 'context').mockResolvedValue(context);
  const user = {
    _id: context.riverUserId,
    id: context.riverUserId,
    provider: 'leaf',
    idOnTheSource: context.leafUserId,
    tenantId: context.tenantId,
    role: SystemRoles.USER,
  };
  const Role = mongoose.model<IRole>('EmailRuntimeTestRole', roleSchema);
  let role = new Role(structuredClone(roleDefaults[SystemRoles.USER]));
  role.permissions[PermissionTypes.LEAF_EMAIL] = {
    USE: true,
    READ: true,
    CREATE: false,
    UPDATE: false,
    DELETE: false,
  };
  const findRolesByNames = jest.fn(async () => [role]);
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const mailboxId = '1'.repeat(24);
  const emailAddress = 'owner@example.test';
  const sealedCredential = sealPrivateEmailBundle(
    vault,
    { tenantId: context.tenantId, userId: context.riverUserId, mailboxId },
    emailAddress,
    'synthetic-secret',
    {
      username: emailAddress,
      storageHost: 'mail.example.test',
      storagePort: 993,
      storageSecurity: 'ssl',
    },
  );
  const providerResult = { folders: ['INBOX', 'private-provider-folder'] };
  const readProvider = jest.fn().mockResolvedValue(providerResult);
  const privateEmail: NonNullable<LeafRuntimeOptions['privateEmail']> = {
    vault,
    ...{ sourceReferenceKey: Buffer.alloc(32, 18) },
    signInBridgeKey: Buffer.alloc(32, 8),
    requireCsrf: (_req, _res, next) => next(),
    maxBodyBytes: 4096,
    maxResponseBytes: 4096,
    maxPasswordBytes: 128,
    canConnect: async () => false,
    canReadEmail: async (actor) => actor.surface === 'human',
    isProjectAllowed: async () => false,
    isPrivateContext: async () => false,
    verifyCredentials: jest.fn(),
    reportConnectFailure: jest.fn(),
    newMailboxId: () => mailboxId,
    createMailbox: jest.fn(),
    findMailbox: async () => ({
      id: mailboxId,
      tenantId: context.tenantId,
      ownerUserId: context.riverUserId,
      emailAddress,
      active: true,
      revision: 1,
    }),
    listMailboxes: async () => [],
    readCredential: async () => ({
      emailAddress,
      authMode: 'password',
      sealedCredential,
      revision: 1,
    }),
    readProvider,
    selectMailbox: async () => mailboxId,
    issueSignInTicket: jest.fn(),
    redeemSignInTicket: async () => null,
  };
  const runtime = createLeafRuntime({
    env: {
      LEAF_LOGIN_ENABLED: 'true',
      LEAF_PUBLIC_ORIGIN: 'http://127.0.0.1',
      LEAF_DATABASE_URL: 'postgres://unused:unused@127.0.0.1:1/email_runtime_test',
      LEAF_TENANT_ID: context.tenantId,
      LEAF_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
      LEAF_SESSION_TTL_MS: '60000',
      LEAF_ACCESS_MCP_URL: 'http://127.0.0.1:1/api/mcp',
      LEAF_ACCESS_MCP_KEY: 'test-key',
      LEAF_LOGIN_API_BASE: 'http://127.0.0.1:1/api/',
      LEAF_LOGIN_APP_SECRET: 'test-secret',
    },
    privateEmail,
    requireAuth: (req, _res, next) => {
      Object.assign(req, { user, cookies: { [LEAF_SESSION_COOKIE]: context.sessionId } });
      next();
    },
    isLeafUser: () => true,
    loginLimiter: (_req, _res, next) => next(),
    checkBan: (_req, _res, next) => next(),
    getNativeUserId: () => context.riverUserId,
    runAsSystem,
    tenantStorage,
    findNativeUser: async () => user,
    createNativeUser: jest.fn(),
    updateNativeUser: jest.fn(),
    invalidateNativeUser: jest.fn(),
    issueNativeSession: jest.fn(),
    getRoleByName: async () => role,
    findRolesByNames,
    reportFailure: jest.fn(),
  });
  const app = express();
  app.use(runtime.router);
  const read = () => request(app).post('/email/private/read').send({ operation: 'folders' });
  try {
    const allowed = await read().expect(200);
    expect(allowed.body.data).toEqual(providerResult);
    findRolesByNames.mockClear();
    readProvider.mockImplementationOnce(async () => {
      role = new Role(role.toObject());
      role.permissions[PermissionTypes.LEAF_EMAIL] = {
        USE: true,
        READ: false,
        CREATE: false,
        UPDATE: false,
        DELETE: false,
      };
      return providerResult;
    });
    const denied = await read().expect(403, { code: 'EMAIL_ACCESS_DENIED' });
    expect(denied.text).not.toContain('private-provider-folder');
    expect(denied.headers['cache-control']).toBe('no-store');
    expect(readProvider).toHaveBeenCalledTimes(2);
    expect(findRolesByNames).toHaveBeenCalledWith([SystemRoles.USER], 'permissions');
  } finally {
    for (const task of shutdownTasks) await task();
  }
});
