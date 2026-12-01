import type { Request, Response } from 'express';
import type { LeafRuntimeOptions } from './runtime';
import { LeafCompanyFormSync } from '../company-data/system-sync';
import { WhatsAppSummaryStore } from '../whatsapp/summary';
import { registerShutdownTask } from '../../app/shutdown';
import { LeafConversationStore } from './conversations';
import { WhatsAppStore } from '../whatsapp/store';
import { LeafComposerStore } from './composer';
import { createLeafRuntime } from './runtime';
import { LeafWorkStore } from '../work/store';
import { LeafLoginBridge } from './bridge';
import { LeafMasterSettingsStore } from './master';
import { LeafDraftStore } from './drafts';

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    on: jest.fn(),
    connect: jest.fn(() => {
      throw new Error('DB_CONNECTION_FORBIDDEN');
    }),
    query: jest.fn(() => {
      throw new Error('DB_QUERY_FORBIDDEN');
    }),
    end: jest.fn(async () => {}),
  })),
}));
jest.mock('../../app/shutdown', () => ({ registerShutdownTask: jest.fn() }));

jest.mock('../whatsapp-company-lines/postgres', () => ({
  bootstrapWhatsAppCompanyLineSchema: jest.fn(async () => {}),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn() },
  WhatsAppAccessStore: jest.fn(() => ({})),
  WhatsAppCompanySummaryStore: jest.fn(() => ({})),
  WhatsAppCompanyPolicyStore: jest.fn(() => ({})),
  WhatsAppEnrollmentStore: jest.fn(() => ({})),
  WhatsAppRegistryStore: jest.fn(() => ({})),
  LeafPersonalContactsStore: jest.fn(() => ({})),
  LeafProjectDirectoryStore: jest.fn(() => ({})),
  ProjectServicesStore: jest.fn(() => ({ initializeFilexSettings: jest.fn(async () => {}) })),
  LeafWorkCategoryCatalogStore: jest.fn(() => ({})),
  createRcAccountStore: jest.fn(() => ({})),
  createRcConversationStore: jest.fn(() => ({})),
  createRcAssignmentWriter: jest.fn(() => ({})),
}));

function response() {
  return {
    locals: {},
    setHeader: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}
function options(flag?: string): LeafRuntimeOptions {
  const external = jest.fn(async () => {
    throw new Error('EXTERNAL_CALL_FORBIDDEN');
  });
  return {
    env: flag === undefined ? {} : { LEAF_LOGIN_ENABLED: flag },
    isLeafUser: (req) => !!req.user && 'provider' in req.user && req.user.provider === 'leaf',
    requireAuth: (_req, _res, next) => next(),
    loginLimiter: (_req, _res, next) => next(),
    checkBan: (_req, _res, next) => next(),
    getNativeUserId: () => 'synthetic-retained-native-user',
    runAsSystem: async <T>(operation: () => Promise<T>) => await operation(),
    tenantStorage: {
      run: async <T>(
        _context: Parameters<LeafRuntimeOptions['tenantStorage']['run']>[0],
        operation: () => Promise<T>,
      ) => await operation(),
    },
    findNativeUser: external,
    createNativeUser: external,
    updateNativeUser: external,
    invalidateNativeUser: external,
    issueNativeSession: external,
    reportFailure: jest.fn(),
  };
}

describe('actual disabled runtime factory without any DB/network initialization', () => {
  test.each(['false', undefined])(
    'flag %s rejects direct Leaf capture and existing stream access',
    async (flag) => {
      const runtime = createLeafRuntime(options(flag));
      const req = {
        method: 'POST',
        originalUrl: '/api/agents/chat/abort',
        user: { provider: 'leaf' },
        params: { streamId: 'synthetic-stream' },
        body: {},
        get: () => '2',
      } as unknown as Request;
      const res = response();
      const next = jest.fn();
      expect(
        await runtime.captureConversation(
          req,
          res as unknown as Response,
          'synthetic-conversation',
          true,
          2,
        ),
      ).toBe(false);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error_code: 'LEAF_LOGIN_DISABLED', write_allowed: false }),
      );
      await runtime.existingConversation(req, res as unknown as Response, next);
      expect(next).not.toHaveBeenCalled();
    },
  );
  test.each(['false', undefined])(
    'flag %s leaves non-Leaf capture/stream/logout unchanged',
    async (flag) => {
      const runtime = createLeafRuntime(options(flag));
      const req = {
        user: { provider: 'local' },
        params: {},
        body: { provider: 'leaf' },
        get: () => '2',
      } as unknown as Request;
      const res = response();
      const next = jest.fn();
      expect(
        await runtime.captureConversation(
          req,
          res as unknown as Response,
          'synthetic-conversation',
          true,
          1,
        ),
      ).toBe(true);
      await runtime.existingConversation(req, res as unknown as Response, next);
      await runtime.logout(req, res as unknown as Response, next);
      expect(next).toHaveBeenCalledTimes(2);
      expect(res.json).not.toHaveBeenCalled();
    },
  );
  test('enabled runtime retains mandatory configuration checks instead of the disabled no-op path', () => {
    expect(() => createLeafRuntime(options('true'))).toThrow('MISSING_LEAF_PUBLIC_ORIGIN');
  });
  test('disabled runtime rejects LEAF namespace resolution', async () => {
    const runtime = createLeafRuntime(options('false'));
    await expect(
      runtime.resolveRegisteredNativeNamespace({ nativeUserId: 'synthetic' }),
    ).rejects.toMatchObject({
      code: 'LEAF_LOGIN_DISABLED',
    });
  });
  test('enabled runtime rejects obsolete registered-first configuration', () => {
    const configured = options('true');
    Object.assign(configured.env, {
      LEAF_PUBLIC_ORIGIN: 'http://127.0.0.1',
      LEAF_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      LEAF_SESSION_TTL_MS: '60000',
      LEAF_DATABASE_URL: 'postgres://synthetic-fixture.invalid/never-connect',
      LEAF_TENANT_ID: 'synthetic-fixture',
      LEAF_NATIVE_SCOPE_ROLLOUT: 'registered-first',
    });
    expect(() => createLeafRuntime(configured)).toThrow('NATIVE_SCOPE_ROLLOUT_INVALID');
  });
  test('actual enabled runtime retains bridge-session enforcement and non-Leaf capture', async () => {
    jest.useFakeTimers();
    jest.spyOn(LeafLoginBridge.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(LeafDraftStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(LeafConversationStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(LeafMasterSettingsStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(LeafComposerStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(LeafWorkStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(LeafCompanyFormSync.prototype, 'bootstrap').mockResolvedValue();
    // This admission test forbids real database access, including the worker stores.
    jest.spyOn(WhatsAppStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(WhatsAppSummaryStore.prototype, 'bootstrap').mockResolvedValue();
    const bridgeContext = jest.spyOn(LeafLoginBridge.prototype, 'context');
    const capture = jest.spyOn(LeafConversationStore.prototype, 'capture');
    const configured = options('true');
    Object.assign(configured.env, {
      LEAF_PUBLIC_ORIGIN: 'http://127.0.0.1',
      LEAF_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      LEAF_SESSION_TTL_MS: '60000',
      LEAF_DATABASE_URL: 'postgres://synthetic-fixture.invalid/never-connect',
      LEAF_ACCESS_MCP_URL: 'http://127.0.0.1/api/mcp',
      LEAF_LOGIN_API_BASE: 'http://127.0.0.1',
      LEAF_TENANT_ID: 'synthetic-fixture',
    });
    try {
      const runtime = createLeafRuntime(configured);
      const leaf = {
        user: { provider: 'leaf' },
        params: { streamId: 'synthetic-stream' },
        body: {},
        get: () => '2',
      } as unknown as Request;
      const res = response();
      const next = jest.fn();
      expect(
        await runtime.captureConversation(
          leaf,
          res as unknown as Response,
          'synthetic-stream',
          false,
          2,
        ),
      ).toBe(false);
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error_code: 'SESSION_INVALID',
          generationProtocolVersion: 2,
          write_allowed: false,
        }),
      );
      await runtime.existingConversation(leaf, res as unknown as Response, next);
      expect(next).not.toHaveBeenCalled();
      const local = { user: { provider: 'local' } } as unknown as Request;
      expect(
        await runtime.captureConversation(
          local,
          res as unknown as Response,
          'synthetic-stream',
          false,
          2,
        ),
      ).toBe(true);
      expect(bridgeContext).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
      configured.env.LEAF_LOGIN_ENABLED = 'false';
      res.status.mockClear();
      expect(
        await runtime.captureConversation(
          leaf,
          res as unknown as Response,
          'synthetic-stream',
          false,
          2,
        ),
      ).toBe(false);
      expect(res.status).toHaveBeenCalledWith(403);
    } finally {
      const calls = jest.mocked(registerShutdownTask).mock.calls;
      for (const [, close] of calls) await close();
      jest.clearAllTimers();
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  });
});
