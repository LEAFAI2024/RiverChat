import { Pool } from 'pg';
import express from 'express';
import mongoose from 'mongoose';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { MemorySaver } from '@langchain/langgraph';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { test, before, after, mock } from 'node:test';
import { join, dirname, basename, resolve } from 'node:path';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import {
  SystemRoles,
  roleDefaults,
  PermissionTypes,
  EModelEndpoint,
  actionGovernanceConfigSchema,
  actionLogItemSchema,
} from 'librechat-data-provider';
import {
  createModels,
  createMethods,
  createActionGovernanceMethods,
  createOwnedNativeUserInstructionMethods,
  WhatsAppActionOutbox,
  tenantStorage,
  runAsSystem,
} from '@librechat/data-schemas';
import type {
  Agents,
  LeafContext,
  WhatsAppSendRequest,
  LeafRefreshResponse,
} from 'librechat-data-provider';
import type { Response, RequestHandler } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { WhatsAppSendProvider } from '../leaf/whatsapp/sendProvider';
import type { WhatsAppActionPort } from '../leaf/whatsapp/action-tools';
import type { LeafRuntimeOptions } from '../leaf/login/runtime';
import type { WhatsAppBinding } from '../leaf/whatsapp/types';
import type { ShutdownTaskOptions } from '../app/shutdown';
import type { ContextRequest } from '../middleware/tenant';
import type { ServerRequest } from '../types/http';
import { createWhatsAppCompanyLineAdminUserResolvers } from '../leaf/whatsapp-company-lines/users';
import { bindLeafExecutionTools, resolveLeafExecutionTools } from '../leaf/work/execution-tools';
import { buildHITLRunWiring, buildToolApprovalExecutionConfig } from '../agents/hitl/runtime';
import { createWhatsAppCompanyLineAdminAccess } from '../leaf/whatsapp-company-lines/adapter';
import { InMemoryEventTransport } from '../stream/implementations/InMemoryEventTransport';
import { bindNativeDataScope, resolveNativeRequestTenantId } from '../middleware/tenant';
import { bindConsumedActionApprovals, mergeActionApprovalHooks } from './approval';
import { WhatsAppCompanyLineStore } from '../leaf/whatsapp-company-lines/store';
import { InMemoryJobStore } from '../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../stream/GenerationJobManager';
import { createWhatsAppActionTools } from '../leaf/whatsapp/action-tools';
import { getLeafFeatureAuthorizer } from '../leaf/features/permissions';
import { generateCapabilityCheck } from '../middleware/capabilities';
import { bindActionTurn, bindActionPersistence } from './turn';
import { createToolExecuteHandler } from '../agents/handlers';
import { discoverLeafTools } from '../agents/leafDiscovery';
import { buildPendingAction } from '../agents/hitl/policy';
import { WhatsAppManualSend } from '../leaf/whatsapp/send';
import { createLeafRuntime } from '../leaf/login/runtime';
import { composeActionTerminalHandler } from './terminal';
import { WhatsAppStore } from '../leaf/whatsapp/store';
import * as shutdown from '../app/shutdown';
import { ActionDelivery } from './delivery';

/** Match initialize/discovery and the request-owned executor used by the live LEAF agent. */
function assignedToolDiscovery(response: Response, agentId: string) {
  const port: WhatsAppActionPort = response.locals.leafWhatsAppActionPort;
  assert.equal(typeof port, 'function');
  const tools = createWhatsAppActionTools(port, agentId, 20000);
  bindLeafExecutionTools(response, agentId, tools);
  const discovery = discoverLeafTools(tools);
  return {
    agent: {
      tools: discovery.tools,
      toolDefinitions: discovery.definitions,
      toolRegistry: discovery.registry,
      discoveredTools: tools.map((tool) => tool.name),
    },
    handlers: {
      on_tool_execute: createToolExecuteHandler({
        loadTools: async (names, executingAgentId) => ({
          loadedTools: resolveLeafExecutionTools(response, 'leaf', executingAgentId, names),
        }),
      }),
    },
  };
}

// This source uses the existing Linux isolated harness, not localhost aliases or live services.
if (!process.env.WHATSAPP_SEND_AUDIT_TEST_URL)
  throw new Error('ASSIGNED_WORKFLOW_SQL_TEST_URL_REQUIRED');
const sqlURL = new URL(process.env.WHATSAPP_SEND_AUDIT_TEST_URL);
if (
  !['postgres:', 'postgresql:'].includes(sqlURL.protocol) ||
  sqlURL.hostname !== 'wa-send-audit-postgres' ||
  sqlURL.pathname !== '/wa_send_audit_synthetic' ||
  sqlURL.search !== '' ||
  sqlURL.hash !== ''
)
  throw new Error('ASSIGNED_WORKFLOW_SQL_NOT_ISOLATED');
if (!process.env.WHATSAPP_NATIVE_WORKFLOW_MONGO_TEST_URL)
  throw new Error('ASSIGNED_WORKFLOW_MONGO_TEST_URL_REQUIRED');
const mongoURL = new URL(process.env.WHATSAPP_NATIVE_WORKFLOW_MONGO_TEST_URL);
if (
  mongoURL.protocol !== 'mongodb:' ||
  mongoURL.hostname !== 'wa-native-workflow-mongo' ||
  mongoURL.pathname !== '/wa_native_workflow_synthetic' ||
  mongoURL.search !== '' ||
  mongoURL.hash !== ''
)
  throw new Error('ASSIGNED_WORKFLOW_MONGO_NOT_ISOLATED');

const db = new mongoose.Mongoose();
db.set('bufferCommands', false);
// Freshness is checked before any model is allowed to initialize its collection/indexes.
db.set('autoCreate', false);
db.set('autoIndex', false);
const { User, Conversation: conversations, Message: messages } = createModels(db);
const methods = createMethods(db);
const capabilities = generateCapabilityCheck({
  getUserPrincipals: methods.getUserPrincipals,
  hasCapabilityForPrincipals: methods.hasCapabilityForPrincipals,
  hasAnyConfigReadAccess: methods.hasAnyConfigReadAccess,
  getHeldCapabilities: methods.getHeldCapabilities,
});
const pool = new Pool({ connectionString: sqlURL.toString(), max: 8 });
const outbox = new WhatsAppActionOutbox(pool);
const logs = createActionGovernanceMethods(db);
const sources = createOwnedNativeUserInstructionMethods(db);
const registered: Array<{
  run: () => void | Promise<void>;
  phase: 'pre-drain' | 'post-drain';
  priority: number;
}> = [];
const servers: Server[] = [];
let nativeManager: GenerationJobManagerClass | undefined;
let scratch: string | undefined;
let ownedTenantId: string | undefined;
let ownsFreshMongo = false;
const initializedCleanupRelations = new Set<string>();

before(async () => {
  await db.connect(mongoURL.toString(), { retryReads: false, retryWrites: false });
  const existingSQL = await pool.query<{ schema_name: string }>(
    `SELECT schema_name FROM information_schema.schemata
     WHERE schema_name IN ('leaf_foundation','leaf_whatsapp','leaf_whatsapp_company')`,
  );
  assert.deepEqual(existingSQL.rows, [], 'ASSIGNED_WORKFLOW_REQUIRES_NEW_SQL_CONTAINER');
  assert.ok(db.connection.db);
  const existingMongo = await db.connection.db.listCollections({}, { nameOnly: true }).toArray();
  assert.deepEqual(existingMongo, [], 'ASSIGNED_WORKFLOW_REQUIRES_NEW_MONGO_DATABASE');
  ownsFreshMongo = true;
  for (const model of Object.values(db.models)) {
    await model.createCollection();
    await model.createIndexes();
  }
  await outbox.bootstrap();
  initializedCleanupRelations.add('leaf_whatsapp.action_outbox');
  // Capture lifecycle registration only; every actual shutdown callback is executed below.
  mock.method(
    shutdown,
    'registerShutdownTask',
    (_name: string, run: () => void | Promise<void>, options: ShutdownTaskOptions = {}) => {
      registered.push({
        run,
        phase: options.phase ?? 'post-drain',
        priority: options.priority ?? 0,
      });
    },
  );
});

after(async () => {
  const cleanupFailures: unknown[] = [];
  const attempt = async (run: () => void | Promise<void>) => {
    try {
      await run();
    } catch (error) {
      cleanupFailures.push(error);
    }
  };
  for (const phase of ['pre-drain', 'post-drain'] as const)
    for (const task of registered
      .filter((entry) => entry.phase === phase)
      .sort((a, b) => b.priority - a.priority))
      await attempt(task.run);
  await attempt(async () => nativeManager?.destroy());
  for (const server of servers)
    await attempt(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    });
  // Never leave a recoverable engine binding pointing at a removed store. Other synthetic
  // SQL rows belong to this fresh tmpfs container and must be destroyed by harness teardown.
  if (cleanupFailures.length === 0 && ownedTenantId)
    await attempt(async () => {
      assert.ok(ownedTenantId!.startsWith('synthetic-assigned-'));
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const initialized = await client.query<{
          connections: string | null;
          outbox: string | null;
        }>(
          `SELECT to_regclass('leaf_whatsapp.connections')::text AS connections,
           to_regclass('leaf_whatsapp.action_outbox')::text AS outbox`,
        );
        assert.equal(initialized.rows.length, 1);
        const observations: Array<{
          relation: string;
          state: 'absent_not_initialized' | 'owned_rows_removed';
          remainingRows?: string;
        }> = [];
        for (const [key, relation] of [
          ['connections', 'leaf_whatsapp.connections'],
          ['outbox', 'leaf_whatsapp.action_outbox'],
        ] as const) {
          const existing = initialized.rows[0][key];
          if (existing === null) {
            assert.equal(
              initializedCleanupRelations.has(relation),
              false,
              'INITIALIZED_CLEANUP_RELATION_MISSING',
            );
            observations.push({ relation, state: 'absent_not_initialized' });
            continue;
          }
          assert.equal(existing, relation, 'UNEXPECTED_CLEANUP_RELATION');
          // Relation names come only from the fixed list above; tenant ownership stays parameterized.
          await client.query(`DELETE FROM ${relation} WHERE tenant_id=$1`, [ownedTenantId]);
          const remaining = await client.query<{ remaining: string }>(
            `SELECT count(*)::text AS remaining FROM ${relation} WHERE tenant_id=$1`,
            [ownedTenantId],
          );
          assert.deepEqual(remaining.rows, [{ remaining: '0' }]);
          observations.push({
            relation,
            state: 'owned_rows_removed',
            remainingRows: remaining.rows[0].remaining,
          });
        }
        await client.query('COMMIT');
        console.info(
          'ASSIGNED_WORKFLOW_SQL_CLEANUP',
          JSON.stringify({ ownedTenantId, observations }),
        );
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            'ASSIGNED_WORKFLOW_SQL_CLEANUP_ROLLBACK_FAILED',
          );
        }
        throw error;
      } finally {
        client.release();
      }
    });
  await attempt(async () => {
    if (ownsFreshMongo && db.connection.readyState === 1) {
      assert.ok(db.connection.db);
      await db.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
      if (cleanupFailures.length === 0) await db.connection.dropDatabase();
    }
  });
  await attempt(async () => {
    await db.disconnect();
  });
  await attempt(async () => pool.end());
  if (scratch && cleanupFailures.length === 0)
    await attempt(async () => {
      const ownedScratch = resolve(scratch!);
      assert.equal(dirname(ownedScratch), resolve(tmpdir()));
      assert.ok(basename(ownedScratch).startsWith('wa-assigned-workflow-'));
      await rm(ownedScratch, { recursive: true });
    });
  mock.restoreAll();
  if (cleanupFailures.length)
    throw new AggregateError(cleanupFailures, 'ASSIGNED_WORKFLOW_CLEANUP_FAILED');
});

test(
  'real assigned runtime checks fresh ACL, sends the approved edit once and retries its Action Log report',
  { timeout: 55000 },
  async (t) => {
    const tenantId = `synthetic-assigned-${randomUUID()}`;
    ownedTenantId = tenantId;
    const groupId = '764';
    const failures: string[] = [];
    const unexpectedSourcePaths: string[] = [];
    const dispatched: WhatsAppSendRequest[] = [];
    let providerCalls = 0;
    let nativeReads = 0;
    let issuedUserId: string | undefined;
    let currentConversationId: string | undefined;

    const roleName = 'SYNTHETIC_WHATSAPP_OPERATOR';
    const whatsappGrants = { USE: true, READ: true, CREATE: false, UPDATE: true, DELETE: false };
    const rolePermissions = {
      ...structuredClone(roleDefaults[SystemRoles.USER].permissions),
      [PermissionTypes.LEAF_WHATSAPP]: whatsappGrants,
    };
    const provider: WhatsAppSendProvider = {
      prepare: async () => {},
      send: async (binding, input, beforeDispatch) => {
        providerCalls++;
        await beforeDispatch();
        assert.equal(binding.riverUserId, 'synthetic-original-engine-owner');
        assert.notEqual(binding.riverUserId, issuedUserId);
        assert.equal(binding.storePath, engine.storePath);

        const result = await pool.query<{ payload: string }>(
          'SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 ORDER BY id',
          [tenantId, issuedUserId],
        );
        const events = result.rows
          .map((row) => actionLogItemSchema.parse(JSON.parse(row.payload)))
          .filter((event) => event.conversationId === currentConversationId);
        const approval = events.find(
          (event) => event.eventType === 'approval_recorded' && event.content === input.text,
        );
        const fence = events.find(
          (event) => event.eventType === 'action_started' && event.actionId === approval?.actionId,
        );
        assert.ok(approval && fence);
        assert.equal(approval.content, input.text);
        assert.equal(approval.actorId, issuedUserId);
        assert.equal(approval.approvalStatus, 'approved');
        assert.equal(approval.actionId, fence.actionId);
        assert.ok(events.indexOf(approval) < events.indexOf(fence));
        dispatched.push(input);
        return {
          id: 'synthetic-workflow-provider-acceptance',
          to: input.chatId,
          providerHistory: 'stored',
        };
      },
    };
    const upstream = createServer((req, res) => {
      const allowed = ['/api/user/login', '/api/user/view', '/api/user/group', '/api/mcp'];
      if (req.method !== 'POST' || !allowed.includes(req.url ?? '')) {
        unexpectedSourcePaths.push(`${req.method} ${req.url}`);
        req.resume();
        res.writeHead(400).end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/mcp') {
          const input = JSON.parse(body);
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: input.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      user_id: '61',
                      group_id: groupId,
                      return_mode: 'disabled_only',
                      packages: [
                        {
                          package_id: 'synthetic-package',
                          package_code: 'synthetic-package',
                          package_name: 'Synthetic package',
                          modules: [],
                          roles: [
                            { id: 'synthetic-role', role_code: 'reader', role_name: 'Reader' },
                          ],
                        },
                      ],
                    }),
                  },
                ],
              },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify(
            req.url === '/api/user/group'
              ? { status_code: 1, group: [{ id_group: groupId, group_name: 'Synthetic Project' }] }
              : {
                  status_code: 1,
                  id_user: '61',
                  user_email: 'assigned@example.org',
                  user_name: 'Synthetic holder',
                  user_fullname: 'Synthetic holder',
                  user_role_codes: [],
                  session_token: 'synthetic-session-token',
                },
          ),
        );
      });
    });
    servers.push(upstream);
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const source = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const allowedFetchOrigins = new Set([source]);
    const unexpectedExternalFetches: string[] = [];
    const nativeFetch = globalThis.fetch;
    const localOnlyFetch: typeof fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        let requestUrl: string;
        if (typeof input === 'string') {
          requestUrl = input;
        } else if (input instanceof URL) {
          requestUrl = input.href;
        } else {
          requestUrl = input.url;
        }
        const url = new URL(requestUrl);
        if (!allowedFetchOrigins.has(url.origin)) {
          unexpectedExternalFetches.push(url.origin + url.pathname);
          throw new Error('ASSIGNED_WORKFLOW_NONLOCAL_FETCH_FORBIDDEN');
        }
        return nativeFetch(input, init);
      },
      {
        preconnect: () => {
          throw new Error('ASSIGNED_WORKFLOW_PRECONNECT_FORBIDDEN');
        },
      },
    );
    mock.method(globalThis, 'fetch', localOnlyFetch);
    scratch = await mkdtemp(join(tmpdir(), 'wa-assigned-workflow-'));
    const storeRoot = join(scratch, 'stores');
    await mkdir(storeRoot);
    const uploadRoot = join(scratch, 'uploads');
    // Production requires a pre-existing private root; startup must not create or relax it.
    await mkdir(uploadRoot, { mode: 0o700 });
    const accountId = randomUUID();
    const engine: WhatsAppBinding = {
      tenantId,
      riverUserId: 'synthetic-original-engine-owner',
      accountId,
      label: 'Synthetic original engine',
      storePath: join(storeRoot, accountId),
      timeZone: 'UTC',
    };
    await mkdir(engine.storePath);
    const manager = new GenerationJobManagerClass({
      jobStore: new InMemoryJobStore({ ttlAfterComplete: 60000 }),
      eventTransport: new InMemoryEventTransport(),
      cleanupOnComplete: false,
    });
    nativeManager = manager;
    manager.initialize();
    const configured = actionGovernanceConfigSchema.parse({
      whatsAppActions: {
        enabled: true,
        outboxFlushIntervalMs: 3600000,
        outboxRecoveryIntervalMs: 3600000,
        outboxRetryDelayMs: 100,
      },
    });
    const findNativeUser: LeafRuntimeOptions['findNativeUser'] = async (id) => {
      nativeReads++;
      return runAsSystem(async () => methods.findUser({ _id: id }));
    };
    const requireAuth: RequestHandler = (req, res, next) => {
      void (async () => {
        if (!issuedUserId) {
          res.sendStatus(401);
          return;
        }
        const native = await runAsSystem(async () => methods.findUser({ _id: issuedUserId }));
        if (!native) {
          res.sendStatus(401);
          return;
        }
        const authenticated = req as ContextRequest;
        // Match JWT admission: a plain persisted principal with an explicit string id.
        authenticated.user = { ...native, id: native._id.toString() };
        authenticated.tenantId = tenantId;
        bindNativeDataScope(authenticated, { kind: 'absent' });
        await tenantStorage.run(
          { tenantId, userId: issuedUserId, nativeDataScope: { kind: 'absent' } },
          async () => next(),
        );
      })().catch(next);
    };
    const runtime = createLeafRuntime({
      env: {
        LEAF_LOGIN_ENABLED: 'true',
        LEAF_PUBLIC_ORIGIN: 'http://127.0.0.1',
        LEAF_DATABASE_URL: sqlURL.toString(),
        LEAF_TENANT_ID: tenantId,
        LEAF_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
        LEAF_SESSION_TTL_MS: '3600000',
        LEAF_ACCESS_MCP_URL: `${source}/api/mcp`,
        LEAF_ACCESS_MCP_KEY: 'synthetic-access-key',
        LEAF_LOGIN_API_BASE: `${source}/api/`,
        LEAF_LOGIN_APP_SECRET: 'synthetic-app-secret',
        LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
        LEAF_WHATSAPP_MAX_RECEIVERS: '2',
        LEAF_WHATSAPP_STORE_ROOT: storeRoot,
        LEAF_WHATSAPP_UPLOAD_ROOT: uploadRoot,
        // Native execution is not part of this case; the caller supplies the external send transport.
        LEAF_WHATSAPP_EXECUTABLE_PATH: join(scratch, 'not-an-executable'),
        LEAF_WHATSAPP_EXECUTABLE_SHA256: 'a'.repeat(64),
        // Constructor validates HTTPS/path even with no Wiki token; sync remains disabled.
        LEAF_SOP_MCP_URL: 'https://synthetic-wiki.invalid/api/ai/sop/mcp',
      },
      isLeafUser: (req) => (req as ServerRequest).user?.provider === 'leaf',
      requireAuth,
      loginLimiter: (_req, _res, next) => next(),
      checkBan: (_req, _res, next) => next(),
      getNativeUserId: (req) => {
        const native = (req as ServerRequest).user;
        assert.ok(native?.id);
        return native.id;
      },
      findNativeUser,
      runAsSystem,
      tenantStorage,
      getNativeTenantId: resolveNativeRequestTenantId,
      createNativeUser: async (id, identity, trustedTenantId) => {
        await User.create({
          _id: new mongoose.Types.ObjectId(id),
          tenantId: trustedTenantId,
          provider: 'leaf',
          idOnTheSource: identity.leafUserId,
          email: identity.email,
          name: identity.name,
          role: roleName,
        });
      },
      updateNativeUser: async (id, identity) => {
        await runAsSystem(async () => {
          await User.updateOne({ _id: id }, { $set: { name: identity.name } });
        });
      },
      // The fixture has no native auth-document cache or JWT issuer; bridge/session authorization remains real.
      invalidateNativeUser: async () => {},
      issueNativeSession: async (_req, res, id) => {
        issuedUserId = id;
        res.json({ user: { id } });
      },
      getRoleByName: methods.getRoleByName,
      whatsappCompanyLineAdmin: {
        ...createWhatsAppCompanyLineAdminAccess({
          tenantId,
          hasCapability: async (request, capability) => {
            const user = (request as ServerRequest).user;
            assert.ok(user?.id && user.role);
            return capabilities.hasCapability(
              {
                id: user.id,
                role: user.role,
                tenantId: user.tenantId,
                idOnTheSource: user.idOnTheSource,
              },
              capability,
            );
          },
        }),
        ...createWhatsAppCompanyLineAdminUserResolvers(methods.listVerifiedLeafTenantUsers),
      },
      detectWhatsAppUploadType: async () => undefined,
      whatsappSendProvider: provider,
      reportFailure: (code) => failures.push(code),
      actionGovernance: {
        store: logs,
        sources,
        generation: manager,
        loadConfig: async () => ({ config: { actionGovernance: configured } }),
      },
    });
    assert.ok(runtime.whatsAppActionTerminalHandler);
    manager.setTerminalHostActionHandler(
      composeActionTerminalHandler(async () => {
        throw new Error('NON_WHATSAPP_HOST_NOT_PART_OF_THIS_CASE');
      }, runtime.whatsAppActionTerminalHandler),
    );
    const app = express();
    app.use(express.json(), cookieParser());
    app.use((_req, _res, next) => {
      void tenantStorage.run({ tenantId, nativeDataScope: { kind: 'absent' } }, async () => next());
    });
    app.use('/leaf', runtime.router);
    const contexts: Response[] = [];
    app.post('/case/context', requireAuth, async (req, res, next) => {
      try {
        assert.equal(
          await runtime.captureConversation(req, res, req.body.conversationId, req.body.isNew, 2),
          true,
        );
        assert.equal(
          await runtime.addConversationWorkContext(req, res, req.body.conversationId),
          true,
        );
        assert.equal(typeof res.locals.leafWhatsAppActionPort, 'function');
        contexts.push(res);
        res.json({ contextIndex: contexts.length - 1 });
      } catch (error) {
        next(error);
      }
    });
    const appServer = app.listen(0, '127.0.0.1');
    servers.push(appServer);
    await new Promise<void>((resolve) => appServer.once('listening', resolve));
    const base = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;
    allowedFetchOrigins.add(base);
    const login = await fetch(`${base}/leaf/login`, {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'assigned@example.org', password: 'synthetic-password' }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(login.status, 200);
    await login.json();
    assert.ok(issuedUserId);
    const userId = issuedUserId;
    const setCookie = login.headers.get('set-cookie');
    assert.ok(setCookie);
    const cookie = setCookie.split(';')[0];
    await tenantStorage.run({ tenantId }, async () => {
      await methods.createRoleByName({ name: roleName, permissions: rolePermissions });
    });
    // Login establishes membership; the real workspace sync obtains usable access snapshots.
    const refreshRequestId = randomUUID();
    const synchronized = await fetch(`${base}/leaf/sync`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: 'http://127.0.0.1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'open', requestId: refreshRequestId }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(synchronized.status, 200);
    const refreshResult: LeafRefreshResponse = await synchronized.json();
    assert.equal(refreshResult.success, true);
    assert.equal(refreshResult.requestId, refreshRequestId);
    assert.equal(refreshResult.reason, 'open');
    assert.equal(refreshResult.groups.length, 1);
    assert.equal(refreshResult.groups[0].groupId, groupId);
    assert.equal(refreshResult.groups[0].success, true);
    assert.ok(refreshResult.groups[0].version);
    const workspace = await fetch(`${base}/leaf/context`, {
      headers: { Cookie: cookie },
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(workspace.status, 200);
    const workspaceContext: LeafContext = await workspace.json();
    assert.equal(workspaceContext.accountId, userId);
    const synchronizedGroup = workspaceContext.groups.find((group) => group.groupId === groupId);
    assert.ok(synchronizedGroup);
    assert.ok(['FRESH', 'CACHED'].includes(synchronizedGroup.state));
    assert.ok(synchronizedGroup.snapshot);
    assert.equal(synchronizedGroup.snapshot.version, refreshResult.groups[0].version);
    assert.ok(synchronizedGroup.snapshot.payloadHash);
    // Await actual WhatsApp startup with no recoverable connections; do not stub worker/recovery.
    const started = await fetch(`${base}/leaf/whatsapp/accounts`, {
      headers: { Cookie: cookie },
      signal: AbortSignal.timeout(15000),
    });
    const startupResponse: unknown = await started.json();
    const startupCode =
      typeof startupResponse === 'object' &&
      startupResponse !== null &&
      'error_code' in startupResponse &&
      typeof startupResponse.error_code === 'string' &&
      /^[A-Z_]+$/.test(startupResponse.error_code)
        ? startupResponse.error_code
        : 'RESPONSE_WITHOUT_SAFE_CODE';
    assert.equal(
      started.status,
      200,
      JSON.stringify({
        phase: 'whatsapp_accounts_startup',
        code: startupCode,
        reportedStages: failures.filter((code) => /^[A-Z_]+$/.test(code)).slice(0, 20),
      }),
    );
    initializedCleanupRelations.add('leaf_whatsapp.connections');
    // Initialize the actual ledger even when the first flow is denied before sender admission.
    await new WhatsAppManualSend(pool, provider).bootstrap();
    const lines = new WhatsAppCompanyLineStore(pool);
    const lineId = randomUUID();
    await lines.createLine({
      tenantId,
      lineId,
      displayName: 'Synthetic number',
      createdByUserId: 'synthetic-admin',
    });
    const observedAt = new Date().toISOString();
    await lines.verifyIdentity(
      { tenantId, lineId },
      {
        verificationStatus: 'verified',
        tenantId,
        lineId,
        identityGeneration: 1,
        providerAccountReference: accountId,
        observedPhoneNumber: '+12025551001',
        observedAt,
        sourceKind: 'synthetic-provider-observation',
        sourceReference: `synthetic:${lineId}`,
        verifiedAt: observedAt,
        verifiedByUserId: 'synthetic-admin',
        verificationReference: `synthetic:${lineId}`,
      },
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.project_lines (tenant_id,group_id,line_id,enabled,is_default,revision) VALUES ($1,$2,$3,true,false,1)`,
      [tenantId, groupId, lineId],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.number_user_assignments (tenant_id,line_id,user_id,revision) VALUES ($1,$2,$3,1)`,
      [tenantId, lineId, userId],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.line_policies (tenant_id,line_id,receiving_enabled,daily_summary_enabled,time_zone,revision,changed_by_user_id,changed_at) VALUES ($1,$2,true,false,'UTC',1,'synthetic-admin',clock_timestamp())`,
      [tenantId, lineId],
    );
    const archive = new WhatsAppStore(pool);
    await archive.ensureAccount(engine, 'off');
    await archive.capture(engine, accountId, {
      sourceCursor: 1,
      removals: [],
      messages: [
        {
          id: 'synthetic-contact-proof',
          chatId: '60123456789@s.whatsapp.net',
          timestamp: observedAt,
          fromMe: false,
          text: 'Synthetic source contact',
        },
      ],
    });
    // A foreign active lease models an already-connected engine; no test receiver process is started.
    await pool.query(
      `INSERT INTO leaf_whatsapp.connections (account_id,tenant_id,river_user_id,label,store_path,time_zone,registered,authenticated,desired_running,phase,lease_token,lease_until) VALUES ($1,$2,$3,$4,$5,'UTC',true,true,true,'connected',$6,clock_timestamp()+interval '1 hour')`,
      [accountId, tenantId, engine.riverUserId, engine.label, engine.storePath, randomUUID()],
    );

    await tenantStorage.run({ tenantId, userId, nativeDataScope: { kind: 'absent' } }, async () => {
      const batch = async (allRejected: boolean) => {
        const conversationId = randomUUID(),
          assistantMessageId = randomUUID(),
          instructionMessageId = randomUUID();
        currentConversationId = conversationId;
        const agentId = 'synthetic-workflow-agent';
        const toolName = 'leaf_company_whatsapp_send';
        const originalText = allRejected
          ? 'Reject all three synthetic greetings.'
          : 'Approve the first two synthetic greetings; reject the third.';
        const texts = [
          'Synthetic approved first',
          'Synthetic draft second',
          'Synthetic rejected third',
        ];

        const calls = texts.map((text, index) => ({
          name: toolName,
          id: `batch-call-${index + 1}`,
          type: 'tool_call' as const,
          args: { groupId, accountId, chatId: '60123456789@s.whatsapp.net', text },
        }));
        for (const call of calls)
          assert.equal(Object.prototype.hasOwnProperty.call(call.args, 'policyVersion'), false);
        const produced = await manager.createJob(conversationId, userId, conversationId, {
          initialMetadata: { responseMessageId: assistantMessageId },
        });
        const epoch = produced.createdAt;
        const scope = {
          userId,
          conversationId,
          assistantMessageId,
          runEpoch: epoch,
          generationTenantId: tenantId,
        };
        await conversations.create({
          user: userId,
          conversationId,
          endpoint: EModelEndpoint.agents,
          agent_id: agentId,
        });
        const saved = messages.create({
          user: userId,
          conversationId,
          messageId: instructionMessageId,
          text: originalText,
          isCreatedByUser: true,
          unfinished: false,
          error: false,
          isTemporary: false,
          createdAt: new Date(epoch - 1000),
        });
        const contextResponse = async (isNew: boolean) => {
          const response = await fetch(`${base}/case/context`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(15000),
            body: JSON.stringify({
              conversationId,
              isNew,
              text: originalText,
              leafRoom: { type: 'single', groupIds: [groupId] },
            }),
          });
          assert.equal(response.status, 200);
          const value: { contextIndex: number } = await response.json();
          assert.ok(Number.isInteger(value.contextIndex));
          const context = contexts[value.contextIndex];
          assert.ok(context);
          return context;
        };
        const initialResponse = await contextResponse(true),
          resumedResponse = await contextResponse(false);
        const saver = new MemorySaver();
        const runConfig = {
          configurable: {
            thread_id: conversationId,
            user_id: userId,
            ...buildToolApprovalExecutionConfig(assistantMessageId, epoch),
          },
          streamMode: 'values' as const,
          version: 'v2' as const,
        };
        const build = async (response: Response) => {
          const discovery = assignedToolDiscovery(response, agentId);
          const wiring = buildHITLRunWiring(
            { enabled: true, mode: 'bypass', allow: [toolName], ask: [], deny: [] },
            {},
            [],
            mergeActionApprovalHooks(response, [], scope),
          );
          assert.ok(wiring);
          const llmConfig = {
            provider: Providers.OPENAI,
            model: 'synthetic-no-network',
            apiKey: 'synthetic-no-network',
            streaming: true,
            streamUsage: false,
          };
          const run = await Run.create({
            runId: 'synthetic-batch-run',
            graphConfig: {
              type: 'standard',
              llmConfig,
              agents: [
                {
                  agentId,
                  provider: Providers.OPENAI,
                  endpoint: Providers.OPENAI,
                  clientOptions: llmConfig,
                  instructions: 'Execute only the isolated scripted three-call batch.',
                  ...discovery.agent,
                },
              ],
              compileOptions: { checkpointer: saver },
            },
            returnContent: true,
            customHandlers: discovery.handlers,
            tokenCounter: (value) => String(value).length,
            indexTokenCountMap: {},
            humanInTheLoop: { enabled: true },
            hooks: wiring.hooks,
          });
          assert.ok(run.Graph);
          run.Graph.overrideModel = new FakeChatModel({
            responses: ['Synthetic done'],
            toolCalls: calls,
          });
          return run;
        };
        assert.equal(bindActionTurn(initialResponse, { ...scope, instructionMessageId }).ok, true);
        bindActionPersistence(
          initialResponse,
          saved.then((message) => ({ message: message.toObject() })),
        );
        const sentBefore = dispatched.length,
          providerBefore = providerCalls;
        const first = await build(initialResponse);
        await first.processStream({ messages: [new HumanMessage(originalText)] }, runConfig);
        const interrupt = first.getInterrupt();
        assert.equal(interrupt?.payload.type, 'tool_approval');
        const payload = interrupt!.payload as Agents.ToolApprovalInterruptPayload;
        assert.equal(payload.action_requests.length, 3);
        assert.deepEqual(
          new Set(payload.action_requests.map((request) => request.tool_call_id)),
          new Set(calls.map((call) => call.id)),
        );
        const second = payload.action_requests.find(
          (request) => request.tool_call_id === 'batch-call-2',
        );
        assert.ok(second);
        assert.ok(
          second.arguments &&
            typeof second.arguments === 'object' &&
            !Array.isArray(second.arguments),
        );
        for (const request of payload.action_requests) {
          assert.ok(request.arguments && typeof request.arguments === 'object');
          assert.equal(
            Object.prototype.hasOwnProperty.call(request.arguments, 'policyVersion'),
            false,
          );
          assert.equal(Reflect.get(request.arguments, 'chatId'), calls[0].args.chatId);
        }
        for (const review of payload.review_configs)
          assert.deepEqual(review.allowed_decisions, ['approve', 'reject', 'edit']);
        assert.equal(dispatched.length, sentBefore);
        const decisions = {
          'batch-call-1': { type: allRejected ? ('reject' as const) : ('approve' as const) },
          'batch-call-2': { type: allRejected ? ('reject' as const) : ('approve' as const) },
          'batch-call-3': { type: 'reject' as const },
        };
        const pendingAction = buildPendingAction(payload, {
          streamId: conversationId,
          conversationId,
          responseMessageId: assistantMessageId,
        });
        assert.equal(
          await manager.approvals.pause(conversationId, pendingAction, {
            expectedCreatedAt: epoch,
          }),
          true,
        );
        const claimWon = await manager.approvals.resolve(
          conversationId,
          pendingAction.actionId,
          { providerExecutionId: 'synthetic-batch-segment' },
          epoch,
        );
        assert.equal(claimWon, true);
        await bindConsumedActionApprovals(
          resumedResponse,
          {
            ...scope,
            claimWon,
            providerExecutionId: 'synthetic-batch-segment',
            pendingAction,
            decisions,
          },
          () => manager.getJobStore().getJob(conversationId),
        );
        const resumed = await build(resumedResponse);
        const result = await resumed.resume(decisions, runConfig);
        assert.doesNotMatch(JSON.stringify(result), /Reviewed tool proposal changed before resume/);
        const expectedSends = allRejected ? 0 : 2;
        assert.equal(dispatched.length, sentBefore + expectedSends, JSON.stringify(result));
        assert.equal(providerCalls, providerBefore + expectedSends);
        const sent = dispatched.slice(sentBefore);
        assert.deepEqual(
          new Set(sent.map((request) => request.text)),
          new Set(allRejected ? [] : texts.slice(0, 2)),
        );
        assert.equal(new Set(sent.map((request) => request.clientRequestId)).size, expectedSends);
        for (const request of sent) {
          assert.equal(request.chatId, calls[0].args.chatId);
          const fence = await pool.query<{ state: string; client_request_id: string }>(
            'SELECT state,client_request_id FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4',
            [tenantId, engine.riverUserId, accountId, request.clientRequestId],
          );
          assert.equal(fence.rowCount, 1);
          assert.equal(fence.rows[0].state, 'sent');
        }
        const total = await pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
          [tenantId, engine.riverUserId, accountId],
        );
        assert.equal(Number(total.rows[0].count), sentBefore + expectedSends);
        await manager.completeJob(conversationId, undefined, epoch);
        const queued = await pool.query<{ payload: string }>(
          'SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 ORDER BY id',
          [tenantId, userId],
        );
        const queuedEvents = queued.rows
          .map((row) => actionLogItemSchema.parse(JSON.parse(row.payload)))
          .filter((event) => event.conversationId === conversationId);
        assert.ok(queuedEvents.length > 0);
        // Each claim exposes only the first undelivered event in a source stream.
        // Advance the real worker until all ordered events reach Mongo before comparing them.
        const delivery = new ActionDelivery({
          outbox,
          append: logs.appendActionLogEvent,
          options: async () => ({ batchSize: 50, leaseMs: 30000, retryDelayMs: 100 }),
          reportFailure: (code) => failures.push(code),
        });
        try {
          let exhausted = false;
          for (let index = 0; index <= queued.rows.length; index++) {
            const result = await delivery.drain();
            assert.equal(result.pending, 0);
            if (result.claimed === 0) {
              exhausted = true;
              break;
            }
          }
          assert.equal(
            exhausted,
            true,
            'ordered Action Log delivery must finish within its row bound',
          );
        } finally {
          await delivery.close();
        }
        const undelivered = await pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 AND event_id=ANY($3::text[]) AND delivered_at IS NULL',
          [tenantId, userId, queuedEvents.map((event) => event.eventId)],
        );
        assert.equal(Number(undelivered.rows[0].count), 0);
        const stored = await logs.listActionLogEvents({
          tenantId,
          userId,
          projectId: groupId,
          authorizedProjectIds: [groupId],
          limit: 100,
        });
        assert.equal(stored.nextCursor, undefined, 'fixture audit query must include all events');
        const events = stored.items.filter((event) => event.conversationId === conversationId);
        assert.deepEqual(
          events.map((event) => event.eventId).sort(),
          queuedEvents.map((event) => event.eventId).sort(),
          'every durable SQL event must be present in Mongo',
        );
        for (const [index, call] of calls.entries()) {
          const plan = events.find(
            (event) =>
              event.eventType === 'action_planned' &&
              JSON.parse(event.executionEvidence!).toolCallId === call.id,
          );
          assert.ok(plan);
          assert.equal(
            Object.prototype.hasOwnProperty.call(JSON.parse(plan.content!), 'policyVersion'),
            false,
          );
          assert.equal(JSON.parse(plan.content!).text, texts[index]);
          const decision = events.find(
            (event) => event.eventType === 'approval_recorded' && event.actionId === plan.actionId,
          );
          assert.ok(decision);
          assert.equal(decision.actorId, userId);
          assert.equal(
            decision.approvalStatus,
            allRejected || index === 2 ? 'rejected' : 'approved',
          );
          assert.equal(
            events.filter(
              (event) =>
                event.actionId === plan.actionId && event.eventType === 'approval_recorded',
            ).length,
            1,
          );
          assert.equal(
            events.some(
              (event) => event.actionId === plan.actionId && event.eventType === 'action_blocked',
            ),
            false,
          );
          assert.equal(
            events.filter(
              (event) => event.actionId === plan.actionId && event.eventType === 'report_recorded',
            ).length,
            1,
          );
          if (allRejected || index === 2) {
            const cancelled = events.filter(
              (event) => event.actionId === plan.actionId && event.eventType === 'action_cancelled',
            );
            assert.equal(cancelled.length, 1);
            assert.equal(cancelled[0].approvalStatus, 'rejected');
            assert.equal(
              events.some(
                (event) => event.actionId === plan.actionId && event.eventType === 'action_started',
              ),
              false,
            );
            assert.equal(
              events.some(
                (event) =>
                  event.actionId === plan.actionId && event.eventType === 'action_completed',
              ),
              false,
            );
          } else {
            const expectedText = texts[index];
            assert.equal(decision.content, expectedText);
            const terminal = events.find(
              (event) => event.actionId === plan.actionId && event.eventType === 'action_completed',
            );
            assert.ok(terminal);
            const acceptedRequest = sent.find((request) => request.text === expectedText);
            assert.ok(acceptedRequest);
            assert.equal(
              JSON.parse(terminal.executionEvidence!).clientRequestId,
              acceptedRequest.clientRequestId,
            );
          }
        }
        await manager.completeJob(conversationId, undefined, epoch);
        assert.equal(
          dispatched.length,
          sentBefore + expectedSends,
          'terminal/report retry must not resend',
        );
        const afterReplay = await logs.listActionLogEvents({
          tenantId,
          userId,
          projectId: groupId,
          authorizedProjectIds: [groupId],
          limit: 100,
        });
        assert.deepEqual(
          afterReplay.items
            .filter((event) => event.conversationId === conversationId)
            .map((event) => event.eventId)
            .sort(),
          events.map((event) => event.eventId).sort(),
        );
        for (const call of calls) {
          const plan = events.find(
            (event) =>
              event.eventType === 'action_planned' &&
              JSON.parse(event.executionEvidence!).toolCallId === call.id,
          );
          assert.ok(plan);
          const terminal = events.find(
            (event) =>
              event.actionId === plan.actionId &&
              ['action_completed', 'action_cancelled'].includes(event.eventType),
          );
          assert.ok(terminal);
          const report = events.find(
            (event) => event.actionId === plan.actionId && event.eventType === 'report_recorded',
          );
          assert.ok(report);
          assert.equal(JSON.parse(report.content!).terminalEventId, terminal.eventId);
        }
      };
      const flow = async (revokeBeforeResume: boolean) => {
        const conversationId = randomUUID(),
          assistantMessageId = randomUUID(),
          instructionMessageId = randomUUID();
        currentConversationId = conversationId;
        const toolName = 'leaf_company_whatsapp_send',
          agentId = 'synthetic-workflow-agent';
        const originalText =
          '  Send a birthday greeting to this synthetic contact.\nKeep this instruction.  ';
        const finalText = '  人類確認的最終文字：生日快樂。\nPreserve my exact whitespace.  ';

        const binding = engine;
        const proposed = {
          groupId,
          accountId,
          chatId: '60123456789@s.whatsapp.net',
          text: 'Synthetic AI draft before human editing',
        };
        const produced = await manager.createJob(conversationId, userId, conversationId, {
          initialMetadata: { responseMessageId: assistantMessageId },
        });
        const epoch = produced.createdAt;
        const scope = {
          userId,
          conversationId,
          assistantMessageId,
          runEpoch: epoch,
          generationTenantId: tenantId,
        };
        const rawJob = await manager.getJobStore().getJob(conversationId);
        assert.equal(rawJob?.tenantId, tenantId);
        await conversations.create({
          user: userId,
          conversationId,
          endpoint: EModelEndpoint.agents,
          agent_id: agentId,
        });
        const saved = messages.create({
          user: userId,
          conversationId,
          messageId: instructionMessageId,
          text: originalText,
          isCreatedByUser: true,
          unfinished: false,
          error: false,
          isTemporary: false,
          createdAt: new Date(epoch - 1000),
        });
        const contextResponse = async (isNew: boolean) => {
          const response = await fetch(`${base}/case/context`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(15000),
            body: JSON.stringify({
              conversationId,
              isNew,
              text: originalText,
              leafRoom: { type: 'single', groupIds: [groupId] },
            }),
          });
          assert.equal(response.status, 200);
          const value: { contextIndex: number } = await response.json();
          assert.ok(Number.isInteger(value.contextIndex));
          const context = contexts[value.contextIndex];
          assert.ok(context);
          return context;
        };
        const runEvents = async () => {
          const result = await pool.query<{ payload: string }>(
            'SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 ORDER BY id',
            [tenantId, userId],
          );
          return result.rows
            .map((row) => actionLogItemSchema.parse(JSON.parse(row.payload)))
            .filter((event) => event.conversationId === conversationId);
        };
        const saver = new MemorySaver();
        const initialResponse = await contextResponse(true),
          resumedResponse = await contextResponse(false);
        const runConfig = {
          configurable: {
            thread_id: conversationId,
            user_id: userId,
            ...buildToolApprovalExecutionConfig(assistantMessageId, epoch),
          },
          streamMode: 'values' as const,
          version: 'v2' as const,
        };
        const build = async (response: Response) => {
          const discovery = assignedToolDiscovery(response, agentId);
          // Prime the real request-memoized grant before the revocation probe.
          await getLeafFeatureAuthorizer(response)(PermissionTypes.LEAF_WHATSAPP, 'UPDATE');
          const wiring = buildHITLRunWiring(
            { enabled: true, mode: 'bypass', allow: [toolName], ask: [], deny: [] },
            {},
            [],
            mergeActionApprovalHooks(response, [], scope),
          );
          assert.ok(wiring);
          const llmConfig = {
            provider: Providers.OPENAI,
            model: 'synthetic-no-network',
            apiKey: 'synthetic-no-network',
            streaming: true,
            streamUsage: false,
          };
          const run = await Run.create({
            runId: 'synthetic-workflow-run',
            graphConfig: {
              type: 'standard',
              llmConfig,
              agents: [
                {
                  agentId,
                  provider: Providers.OPENAI,
                  endpoint: Providers.OPENAI,
                  clientOptions: llmConfig,
                  instructions: 'Execute the isolated scripted test only.',
                  ...discovery.agent,
                },
              ],
              compileOptions: { checkpointer: saver },
            },
            returnContent: true,
            customHandlers: discovery.handlers,
            tokenCounter: (value) => String(value).length,
            indexTokenCountMap: {},
            humanInTheLoop: { enabled: true },
            hooks: wiring.hooks,
          });
          assert.ok(run.Graph);
          run.Graph.overrideModel = new FakeChatModel({
            responses: ['Synthetic done'],
            toolCalls: [{ name: toolName, args: proposed, id: 'workflow-call', type: 'tool_call' }],
          });
          return run;
        };
        assert.equal(bindActionTurn(initialResponse, { ...scope, instructionMessageId }).ok, true);
        bindActionPersistence(
          initialResponse,
          saved.then((message) => ({ message: message.toObject() })),
        );
        const first = await build(initialResponse);
        await first.processStream({ messages: [new HumanMessage(originalText)] }, runConfig);
        const interrupt = first.getInterrupt();
        assert.equal(interrupt?.payload.type, 'tool_approval');
        assert.equal(dispatched.length, 0);
        const payload = interrupt!.payload as Agents.ToolApprovalInterruptPayload;
        assert.deepEqual(payload.review_configs[0].allowed_decisions, [
          'approve',
          'reject',
          'edit',
        ]);
        const originalArguments = payload.action_requests[0].arguments;
        assert.ok(originalArguments && typeof originalArguments === 'object');
        assert.equal(Array.isArray(originalArguments), false);
        const approvedInput = { ...originalArguments, text: finalText };
        const decision = { type: 'edit' as const, updatedInput: approvedInput };
        const resumed = await build(resumedResponse);
        const pendingAction = buildPendingAction(payload, {
          streamId: conversationId,
          conversationId,
          responseMessageId: assistantMessageId,
        });
        assert.equal(
          await manager.approvals.pause(conversationId, pendingAction, {
            expectedCreatedAt: epoch,
          }),
          true,
        );
        const claimWon = await manager.approvals.resolve(
          conversationId,
          pendingAction.actionId,
          {
            providerExecutionId: 'synthetic-claimed-segment',
          },
          epoch,
        );
        assert.equal(claimWon, true);
        const nativeReadsAtApproval = nativeReads;
        await bindConsumedActionApprovals(
          resumedResponse,
          {
            ...scope,
            claimWon,
            providerExecutionId: 'synthetic-claimed-segment',
            pendingAction,
            decisions: { 'workflow-call': decision },
          },
          () => manager.getJobStore().getJob(conversationId),
        );
        if (revokeBeforeResume) {
          const changed = await methods.updateRoleByName(roleName, {
            permissions: {
              ...rolePermissions,
              [PermissionTypes.LEAF_WHATSAPP]: { ...whatsappGrants, UPDATE: false },
            },
          });
          assert.ok(changed);
          const current = await methods.getRoleByName(roleName);
          const currentWhatsApp = current?.permissions?.[PermissionTypes.LEAF_WHATSAPP];
          assert.ok(currentWhatsApp);
          assert.equal(currentWhatsApp.UPDATE, false);
        }
        const resumedContent = await resumed.resume({ 'workflow-call': decision }, runConfig);
        const events = await runEvents();
        const sendRows = await pool.query<{
          state: string;
          error_code: string | null;
          client_request_id: string;
        }>(
          'SELECT state,error_code,client_request_id FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
          [tenantId, binding.riverUserId, binding.accountId],
        );
        if (revokeBeforeResume) {
          assert.equal(dispatched.length, 0);
          assert.equal(providerCalls, 0, 'fresh Mongo denial must precede the external provider');
          assert.equal(sendRows.rowCount, 0, 'revoked approval must not create a send fence');
          assert.match(JSON.stringify(resumedContent), /WHATSAPP_ACTION_FORBIDDEN/);
          assert.ok(nativeReads > nativeReadsAtApproval);
          await manager.completeJob(conversationId, undefined, epoch);
          const restored = await methods.updateRoleByName(roleName, {
            permissions: rolePermissions,
          });
          assert.ok(restored);
          return;
        }
        assert.equal(
          dispatched.length,
          1,
          JSON.stringify({
            stage: 'after_native_edit_resume',
            providerCalls,
            resumedContentType: typeof resumedContent,
            resumedContent,
            interrupt: resumed.getInterrupt(),
            events: events.map((event) => ({
              eventType: event.eventType,
              actionId: event.actionId,
              status: event.status,
              approvalStatus: event.approvalStatus,
              executionEvidence: event.executionEvidence,
            })),
            sends: sendRows.rows,
            failures,
          }),
        );
        assert.equal(dispatched[0].text, finalText);
        const plan = events.find((event) => event.eventType === 'action_planned');
        const approval = events.find((event) => event.eventType === 'approval_recorded');
        const terminal = events.find((event) => event.eventType === 'action_completed');
        assert.ok(plan && approval && terminal);
        assert.equal(JSON.parse(plan.content!).text, proposed.text);
        assert.equal(approval.contentOrigin, 'human_edited_ai_draft');
        assert.equal(approval.content, finalText);
        assert.equal(approval.actionId, terminal.actionId);
        assert.equal(terminal.actionId, plan.actionId);
        assert.equal(terminal.attempt, 1);
        assert.equal(JSON.parse(terminal.executionEvidence!).delivery, 'not_confirmed');
        assert.equal(JSON.parse(terminal.executionEvidence!).read, 'not_confirmed');
        assert.equal(
          JSON.parse(terminal.executionEvidence!).providerMessageId,
          'synthetic-workflow-provider-acceptance',
        );
        assert.equal(
          JSON.parse(terminal.executionEvidence!).clientRequestId,
          dispatched[0].clientRequestId,
        );

        // Real Mongo command failure, not a mocked append/outbox. A separate worker retries the durable row.
        assert.ok(db.connection.db);
        assert.deepEqual([...failures], []);
        await db.connection.db.admin().command({
          configureFailPoint: 'failCommand',
          mode: { times: 1 },
          data: { failCommands: ['find'], errorCode: 2 },
        });
        await manager.completeJob(conversationId, undefined, epoch);
        const completed = await manager.getJobStore().getJob(conversationId);
        assert.ok(completed);
        assert.notEqual(completed.terminalHostActionPending, true);
        assert.deepEqual([...failures], ['ACTION_LOG_DELIVERY_FAILED']);
        await pool.query(
          'UPDATE leaf_whatsapp.action_outbox SET available_at=clock_timestamp() WHERE tenant_id=$1 AND user_id=$2 AND delivered_at IS NULL',
          [tenantId, userId],
        );
        const delivery = new ActionDelivery({
          outbox,
          append: logs.appendActionLogEvent,
          options: async () => ({ batchSize: 50, leaseMs: 30000, retryDelayMs: 100 }),
          reportFailure: (code) => failures.push(code),
        });
        try {
          for (let index = 0; index < events.length + 2; index++) {
            const result = await delivery.drain();
            assert.equal(result.pending, 0);
            if (result.claimed === 0) break;
          }
        } finally {
          await delivery.close();
        }
        const stored = await logs.listActionLogEvents({
          tenantId,
          userId,
          projectId: groupId,
          authorizedProjectIds: [groupId],
          limit: 100,
        });
        const persisted = {
          ...stored,
          items: stored.items.filter((event) => event.conversationId === conversationId),
        };
        const instruction = persisted.items.find((event) => event.eventType === 'instruction');
        const report = persisted.items.find((event) => event.eventType === 'report_recorded');
        assert.equal(
          persisted.items.filter((event) => event.eventType === 'report_recorded').length,
          1,
        );
        assert.equal(instruction?.content, originalText);
        assert.equal(report?.reportedOutcome, 'completed');
        assert.equal(JSON.parse(report!.content!).externalNotification, 'not_sent');
        assert.deepEqual(JSON.parse(report!.content!).recipientUserIds, [userId]);
        assert.equal(JSON.parse(report!.content!).terminalEventId, terminal.eventId);
        assert.equal(
          persisted.items.filter((event) => event.eventType === 'action_completed').length,
          1,
        );
        assert.equal(
          new Set(persisted.items.map((event) => event.eventId)).size,
          persisted.items.length,
        );
        const currentEvents = await runEvents();
        assert.equal(persisted.items.length, currentEvents.length);
        assert.equal((await outbox.claim({ batchSize: 50, leaseMs: 30000 })).length, 0);
        await manager.completeJob(conversationId, undefined, epoch);
        const finalDrain = new ActionDelivery({
          outbox,
          append: logs.appendActionLogEvent,
          options: async () => ({ batchSize: 50, leaseMs: 30000, retryDelayMs: 100 }),
          reportFailure: (code) => failures.push(code),
        });
        try {
          await finalDrain.drain();
        } finally {
          await finalDrain.close();
        }
        assert.equal(dispatched.length, 1, 'report/terminal retry cannot resend');
        assert.equal(providerCalls, 1);
        assert.equal(sendRows.rows[0].state, 'sent');
        assert.equal((await outbox.claim({ batchSize: 50, leaseMs: 30000 })).length, 0);
        const afterRetry = await logs.listActionLogEvents({
          tenantId,
          userId,
          projectId: groupId,
          authorizedProjectIds: [groupId],
          limit: 100,
        });
        assert.deepEqual(
          afterRetry.items
            .filter((event) => event.conversationId === conversationId)
            .map((event) => event.eventId)
            .sort(),
          persisted.items.map((event) => event.eventId).sort(),
        );
      };
      await t.test(
        'human-approved action is denied by fresh Mongo permission before provider invocation',
        async () => flow(true),
      );
      await t.test(
        'edited approval reaches actual assigned sender and retried Mongo Action Log once',
        async () => flow(false),
      );
      await t.test(
        'one SDK batch resumes two approvals and one rejection without blocking approved siblings',
        async () => batch(false),
      );
      await t.test(
        'one SDK batch replays all rejections without dispatch or duplicate terminal events',
        async () => batch(true),
      );
    });
    assert.deepEqual(unexpectedSourcePaths, []);
    assert.deepEqual(unexpectedExternalFetches, []);
    assert.deepEqual(
      failures.filter((code) => code !== 'ACTION_LOG_DELIVERY_FAILED'),
      [],
    );
  },
);
