import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Pool } from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createMethods, createModels, tenantStorage } from '@librechat/data-schemas';
import type { AuthContext } from '../foundation/types';
import type { SpecialConversationDependencies } from './special';
import { LeafFoundation } from '../foundation/service';
import { LeafNativeScopeStore } from '../foundation/nativeScope';
import { accessFixture } from '../foundation/fixtures';
import { LeafConversationStore, requireAgentBindingNativeScope } from './conversations';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';
import { createSpecialConversationHandler } from './special';

const enabled = process.env.LEAF_SPECIAL_NATIVE_TEST === '1';
const databaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const mongoURL = process.env.LEAF_SPECIAL_TEST_MONGO_URL;
if (enabled && (!databaseURL || mongoURL !== 'mongodb://127.0.0.1:27019/bb1_special_native_test'))
  throw new Error('ONLY_OWNED_SPECIAL_CHAT_DATABASES_ALLOWED');
const integration = enabled ? describe : describe.skip;

/** Real Mongo/PG persistence; the upstream identity, Agent ACL and bridge session are fixtures. */
integration('fixed agent conversation in the DB native scope', () => {
  const pool = new Pool({ connectionString: databaseURL });
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (u, g) => accessFixture(u, g) },
  });
  const scopes = new LeafNativeScopeStore(pool);
  const bindings = new LeafConversationStore(pool, foundation, (context) =>
    requireAgentBindingNativeScope(context, tenantStorage.getStore()),
  );
  const methods = createMethods(mongoose);
  const room = { type: 'single' as const, groupIds: ['1'] };
  let owner: AuthContext;
  let createdAt: Date;
  let deps: SpecialConversationDependencies;
  let app: express.Express;
  const nativeScope = () => ({ kind: 'tenant' as const, tenantId: owner.tenantId });
  const principal = () => ({
    businessTenantId: owner.tenantId,
    nativeUserId: owner.riverUserId,
    provider: 'leaf' as const,
    idOnTheSource: owner.leafUserId,
    tenantId: owner.tenantId,
    createdAt,
  });
  const runNative = <T>(operation: () => Promise<T>) =>
    tenantStorage.run(
      { tenantId: owner.tenantId, userId: owner.riverUserId, nativeDataScope: nativeScope() },
      operation,
    );

  beforeAll(async () => {
    mongoose.set('autoCreate', false);
    mongoose.set('autoIndex', false);
    createModels(mongoose);
    await mongoose.connect(mongoURL!);
    await mongoose.models.Conversation.createCollection();
    await mongoose.models.Conversation.createIndexes();
    await foundation.bootstrap();
    await bindings.bootstrap();
    await pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.login_bindings (
      tenant_id text NOT NULL, leaf_user_id text NOT NULL, river_user_id text NOT NULL,
      PRIMARY KEY (tenant_id,leaf_user_id), UNIQUE (tenant_id,river_user_id))`);
  });
  beforeEach(async () => {
    owner = {
      tenantId: `fixed-${randomUUID()}`,
      riverUserId: randomBytes(12).toString('hex'),
      leafUserId: '51',
      sessionId: randomUUID(),
    };
    createdAt = new Date('2026-01-01T00:00:00.000Z');
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [owner.tenantId, owner.leafUserId, owner.riverUserId],
    );
    await foundation.bindSession(
      owner,
      {
        leafUserId: owner.leafUserId,
        email: 'isolated@example.org',
        name: 'Test',
        memberships: [{ groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] }],
      },
      new Date(Date.now() + 86400000),
    );
    await foundation.refresh(owner, 'login', { requestId: randomUUID() });
    await scopes.registerVerifiedLoginScope({
      businessTenantId: owner.tenantId,
      identity: {
        identityTenantId: owner.tenantId,
        riverUserId: owner.riverUserId,
        leafUserId: owner.leafUserId,
      },
      principal: principal(),
      registration: 'existing-named',
    });
    deps = {
      publicOrigin: 'http://localhost',
      store: bindings,
      context: async () => owner,
      authorize: async () => true,
      isMaster: async () => false,
      modelSpecs: () => ({
        enforce: true,
        prioritize: true,
        list: [
          { name: 'managed', label: 'Managed', preset: { endpoint: 'openAI', model: 'managed' } },
        ],
      }),
      capture: async (req, _res, id) => {
        await bindings.capture(owner, id, true, req.body.leafRoom);
        return true;
      },
      save: (_req, conversation) =>
        methods.saveConvo(
          { userId: owner.riverUserId },
          { ...conversation, conversationId: z.string().uuid().parse(conversation.conversationId) },
        ),
      owns: async (userId, id) => (await methods.getConvo(userId, id)) !== null,
      readNew: async (_req, id) => methods.getConvo(owner.riverUserId, id),
      authorizeClaim: async (_req, _owner, _agent, connection) => {
        await scopes.lockRegisteredNamespace(principal(), nativeScope(), connection);
      },
      removeNew: async (_req, id) => {
        await methods.deleteConvos(owner.riverUserId, { conversationId: id });
      },
    };
    app = express();
    app.use(express.json());
    app.use((_req, _res, next) =>
      tenantStorage.run(
        { tenantId: owner.tenantId, userId: owner.riverUserId, nativeDataScope: nativeScope() },
        next,
      ),
    );
    app.post('/', createSpecialConversationHandler(deps));
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await pool.end();
  });
  const open = (agentId: string) =>
    request(app).post('/').set('Origin', 'http://localhost').send({ agentId, room });

  it('creates one persistent target per agent and reopens it after another verified session', async () => {
    const oldId = randomUUID();
    await bindings.capture(owner, oldId, true, room);
    await runNative(() =>
      methods.saveConvo(
        { userId: owner.riverUserId },
        {
          conversationId: oldId,
          agent_id: 'staff',
          endpoint: 'openAI',
          model: 'managed',
          spec: 'managed',
          title: 'Fixed Agent',
        },
      ),
    );
    const oldKey = createHash('sha256').update(JSON.stringify(room)).digest('hex');
    await pool.query(
      'INSERT INTO leaf_foundation.personal_agent_chats (tenant_id,river_user_id,agent_id,scope_key,conversation_id) VALUES ($1,$2,$3,$4,$5)',
      [owner.tenantId, owner.riverUserId, 'staff', oldKey, oldId],
    );
    const [staff, operating] = await Promise.all([open('staff'), open('operating')]);
    expect(staff.status).toBe(200);
    expect(operating.status).toBe(200);
    expect(staff.body.conversationId).toBe(oldId);
    expect(staff.body.conversationId).not.toBe(operating.body.conversationId);
    expect((await open('staff')).body).toEqual(staff.body);
    expect((await open('operating')).body).toEqual(operating.body);
    expect(
      await runNative(() => bindings.resolveAgentBinding(owner, staff.body.conversationId, room)),
    ).toBe('staff');
    expect(
      await runNative(() =>
        bindings.resolveAgentBinding(owner, operating.body.conversationId, room),
      ),
    ).toBe('operating');
    expect(await runNative(() => bindings.fixedConversationIds(owner))).toEqual(
      expect.arrayContaining([staff.body.conversationId, operating.body.conversationId]),
    );
    const rows = await pool.query(
      'SELECT conversation_id FROM leaf_foundation.personal_agent_chats WHERE tenant_id=$1 AND river_user_id=$2 AND scope_key=$3 AND agent_id=$4',
      [owner.tenantId, owner.riverUserId, oldKey, 'staff'],
    );
    expect(rows.rows).toEqual([{ conversation_id: oldId }]);
    owner = { ...owner, sessionId: randomUUID() };
    await foundation.bindSession(
      owner,
      {
        leafUserId: owner.leafUserId,
        email: 'isolated@example.org',
        name: 'Test',
        memberships: [{ groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] }],
      },
      new Date(Date.now() + 86400000),
    );
    expect((await open('staff')).body).toEqual(staff.body);
    expect((await open('operating')).body).toEqual(operating.body);
  });

  it('publishes only one target during simultaneous first opens', async () => {
    const responses = await Promise.all([open('staff'), open('staff')]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(responses[0].body.conversationId).toBe(responses[1].body.conversationId);
    const rows = await pool.query(
      'SELECT count(*) AS count FROM leaf_foundation.personal_agent_chats WHERE tenant_id=$1 AND river_user_id=$2 AND agent_id=$3 AND scope_key LIKE $4',
      [owner.tenantId, owner.riverUserId, 'staff', '%'],
    );
    expect(rows.rows[0].count).toBe('1');
  });

  it.each(['scope', 'session', 'agent'])(
    'does not publish when %s revalidation fails, and permits a clean retry',
    async (reason) => {
      deps.authorizeClaim = async (_req, _owner, _agent, connection) => {
        if (reason === 'scope')
          await scopes.lockRegisteredNamespace(principal(), { kind: 'absent' }, connection);
        throw new Error(reason === 'session' ? 'SESSION_INVALID' : 'SPECIAL_AGENT_ACCESS_DENIED');
      };
      expect((await open('staff')).status).toBe(503);
      const rows = await pool.query(
        'SELECT count(*) AS count FROM leaf_foundation.personal_agent_chats WHERE tenant_id=$1 AND river_user_id=$2 AND agent_id=$3',
        [owner.tenantId, owner.riverUserId, 'staff'],
      );
      expect(rows.rows[0].count).toBe('0');
      deps.authorizeClaim = async (_req, _owner, _agent, connection) => {
        await scopes.lockRegisteredNamespace(principal(), nativeScope(), connection);
      };
      const retry = await open('staff');
      expect(retry.status).toBe(200);
      expect((await open('staff')).body).toEqual(retry.body);
    },
  );

  it.each(['session', 'group'])(
    'does not publish when the real Foundation %s is revoked after saving',
    async (reason) => {
      const originalSave = deps.save;
      deps.save = async (req, conversation) => {
        const saved = await originalSave(req, conversation);
        if (reason === 'session') await foundation.logout(owner);
        else
          await pool.query(
            `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp()
             WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3`,
            [owner.tenantId, owner.riverUserId, '1'],
          );
        return saved;
      };
      expect((await open('staff')).status).toBe(503);
      const rows = await pool.query(
        'SELECT count(*) AS count FROM leaf_foundation.personal_agent_chats WHERE tenant_id=$1 AND river_user_id=$2 AND agent_id=$3',
        [owner.tenantId, owner.riverUserId, 'staff'],
      );
      expect(rows.rows[0].count).toBe('0');
    },
  );
});
