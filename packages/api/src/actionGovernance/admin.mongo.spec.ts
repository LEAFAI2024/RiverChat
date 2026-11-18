import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { actionGovernanceConfigSchema } from 'librechat-data-provider';
import { createActionGovernanceMethods, tenantStorage, runAsSystem } from '@librechat/data-schemas';
import type { ActionLogItem, ActionPolicyInput } from 'librechat-data-provider';
import type { CrsFactors } from './crs';
import { createActionGovernanceRuntime } from './runtime';

const db = new mongoose.Mongoose();
db.set('bufferCommands', false);
db.set('autoIndex', false);
db.set('autoCreate', false);
const store = createActionGovernanceMethods(db);
const owner = new mongoose.Types.ObjectId().toString(),
  otherOwner = new mongoose.Types.ObjectId().toString();
const tenantA = 'synthetic-http-tenant-A',
  tenantB = 'synthetic-http-tenant-B';
const configured = actionGovernanceConfigSchema.parse({});
const state = {
  tenantId: tenantA,
  userId: owner,
  authenticated: true,
  adminRead: true,
  adminManage: true,
  canReadLog: true,
  allowed: ['764'] as string[],
};
const boundaryError = (code: string) =>
  Object.assign(new Error('synthetic private boundary diagnostic'), { code });
const actor = jest.fn(async () => {
  if (![tenantA, tenantB].includes(state.tenantId)) throw boundaryError('SESSION_INVALID');
  return {
    tenantId: state.tenantId,
    riverUserId: state.userId,
    leafUserId: 'synthetic-leaf-user',
    sessionId: 'synthetic-session',
  };
});
const loadConfig = jest.fn(async (_options: { baseOnly: true }) => {
  return { config: { actionGovernance: configured } };
});
const authorizeRead = jest.fn(async () => {
  if (!state.canReadLog) throw boundaryError('ACTION_LOG_FORBIDDEN');
});
const allowedProjects = jest.fn(async () => [...state.allowed]);
const runtime = createActionGovernanceRuntime({
  dependencies: { store, loadConfig },
  actor,
  authorizeRead,
  allowedProjects,
  requireAuth: (_req, res, next) => {
    if (!state.authenticated) {
      res.status(401).json({ error_code: 'SESSION_INVALID' });
      return;
    }
    next();
  },
  admin: async (_req, operation) => {
    if (![tenantA, tenantB].includes(state.tenantId)) throw boundaryError('SESSION_INVALID');
    if (operation === 'read' ? !state.adminRead : !state.adminManage)
      throw boundaryError('ACTION_GOVERNANCE_FORBIDDEN');
    return { tenantId: state.tenantId, actorUserId: state.userId };
  },
  projects: async (tenantId) => {
    if (tenantId === tenantA) {
      return [
        { id: '764', name: 'Synthetic Hillcrest' },
        { id: '765', name: 'Synthetic second Project' },
      ];
    }
    if (tenantId === tenantB) {
      return [
        { id: '764', name: 'Other tenant Project' },
        { id: '999', name: 'Other tenant second Project' },
      ];
    }
    return [];
  },
});
const app = express();
app.use(express.json());
app.use((_req, _res, next) =>
  tenantStorage.run({ tenantId: state.tenantId, userId: state.userId }, async () => next()),
);
app.use('/api/admin/action-governance', runtime.adminRouter);
app.use('/api/notebook/actions', runtime.router);
const admin = '/api/admin/action-governance',
  log = '/api/notebook/actions';
const policy = (scopeId = '764'): ActionPolicyInput => ({
  ...configured.policyDefaults,
  scopeType: 'project',
  scopeId,
});
const save = (input = policy(), expectedVersion = 0) =>
  request(app)
    .put(`${admin}/policies/${input.scopeId}`)
    .send({ ...input, expectedVersion });
const simulate = (factors: CrsFactors, expectedVersion = 1, scopeId = '764') =>
  request(app).post(`${admin}/policies/${scopeId}/simulate`).send({ factors, expectedVersion });
const instruction = (id: string, projectId?: string): ActionLogItem => ({
  eventId: `event-${id}`,
  actionId: `instruction-${id}`,
  instructionId: id,
  sourceKind: 'message',
  contentOrigin: 'persisted_user_message',
  conversationId: `conversation-${id}`,
  instructionMessageId: id,
  attempt: 0,
  eventType: 'instruction',
  actor: 'human',
  actorId: owner,
  content: `Exact instruction ${id}`,
  sourceReference: `message:${id}`,
  projectId,
  groupId: projectId,
  status: 'received',
  createdAt: '2026-10-24T00:00:00.000Z',
});
const seed = (event: ActionLogItem, userId = owner, tenantId = tenantA) =>
  tenantStorage.run({ tenantId, userId }, async () =>
    store.appendActionLogEvent({ tenantId, userId, event: { ...event, actorId: userId } }),
  );
let mongo: MongoMemoryServer;
let ownerReads = 0;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    instance: { dbName: 'synthetic_action_governance_http' },
  });
  await db.connect(mongo.getUri(), { monitorCommands: true });
  await Promise.all(Object.values(db.models).map((model) => model.createCollection()));
  db.connection.getClient().on('commandStarted', (event) => {
    if (event.commandName === 'find' && event.command.find === 'actionlogs') ownerReads++;
  });
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await runAsSystem(async () => {
    await Promise.all(Object.values(db.models).map((model) => model.deleteMany({})));
  });
  Object.assign(state, {
    tenantId: tenantA,
    userId: owner,
    authenticated: true,
    adminRead: true,
    adminManage: true,
    canReadLog: true,
    allowed: ['764'],
  });
  configured.logPageSize = 50;
  jest.clearAllMocks();
  ownerReads = 0;
});

const officialCases: Array<{ name: string; score: number; factors: CrsFactors }> = [
  {
    name: 'uncollected rubbish',
    score: 6,
    factors: {
      risk: 1,
      urgency: 2,
      importance: 1,
      sensitivity: 1,
      financialLevel: 0,
      exposure: 1,
      contact: 0,
      amount: 'A0',
      delayImpact: 0,
      legalReputation: 0,
    },
  },
  {
    name: 'price inquiry',
    score: 10,
    factors: {
      risk: 1,
      urgency: 1,
      importance: 1,
      sensitivity: 1,
      financialLevel: 1,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 0,
      legalReputation: 0,
    },
  },
  {
    name: 'negotiation',
    score: 17,
    factors: {
      risk: 1,
      urgency: 1,
      importance: 1,
      sensitivity: 2,
      financialLevel: 3,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 0,
      legalReputation: 0,
    },
  },
  {
    name: 'equipment fault',
    score: 18,
    factors: {
      risk: 2,
      urgency: 2,
      importance: 2,
      sensitivity: 2,
      financialLevel: 1,
      exposure: 1,
      contact: 0,
      amount: 'A2',
      delayImpact: 2,
      legalReputation: 0,
    },
  },
  {
    name: 'price decision',
    score: 20,
    factors: {
      risk: 1,
      urgency: 1,
      importance: 1,
      sensitivity: 2,
      financialLevel: 4,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 0,
      legalReputation: 0,
    },
  },
  {
    name: 'car damages railing',
    score: 26,
    factors: {
      risk: 3,
      urgency: 3,
      importance: 3,
      sensitivity: 3,
      financialLevel: 2,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 2,
      legalReputation: 3,
    },
  },
];

test('runtime settings, defaults and Project list are real parsed drafts with no policy-save side effect', async () => {
  expect(await runtime.settings()).toEqual(configured);
  expect(await runtime.settings()).toEqual(configured);
  const defaults = await request(app).get(`${admin}/defaults`).expect(200);
  expect(defaults.body).toEqual({ defaults: configured.policyDefaults, saved: false });
  const projects = await request(app).get(`${admin}/projects`).expect(200);
  expect(projects.body.projects.map((p: { id: string }) => p.id)).toEqual(['764', '765']);
  expect((await request(app).get(`${admin}/policies`).expect(200)).body).toEqual({ policies: [] });
  const result = await simulate(officialCases[0].factors, 0).expect(200);
  expect(result.body.assessment).toMatchObject({
    decision: 'unscorable',
    reasonCode: 'CRS_POLICY_REQUIRED',
  });
  expect(result.body.assessment.score).toBeUndefined();
  expect((await request(app).get(`${admin}/policies`).expect(200)).body.policies).toEqual([]);
  expect(loadConfig).toHaveBeenCalledWith({ baseOnly: true });
});
test('administrator create/update uses real Mongo CAS and retains exact old/new actor/time history', async () => {
  const first = await save().expect(200);
  expect(first.body.policy).toMatchObject({ version: 1, updatedBy: owner, scopeId: '764' });
  const changed = { ...policy(), humanReviewThreshold: 10 };
  const second = await save(changed, 1).expect(200);
  expect(second.body.policy.version).toBe(2);
  const history = await request(app).get(`${admin}/policies/764/history`).expect(200);
  expect(history.body.versions).toEqual([
    { previous: null, current: first.body.policy },
    { previous: policy(), current: second.body.policy },
  ]);
  await save(policy(), 1).expect(409, { error_code: 'ACTION_POLICY_VERSION_CONFLICT' });
  expect((await request(app).get(`${admin}/policies/764/history`)).body.versions).toHaveLength(2);
});
test('concurrent HTTP policy updates have exactly one real CAS winner', async () => {
  await save().expect(200);
  const results = await Promise.all([
    save({ ...policy(), humanReviewThreshold: 10 }, 1),
    save({ ...policy(), humanReviewThreshold: 20 }, 1),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  expect((await request(app).get(`${admin}/policies/764/history`)).body.versions).toHaveLength(2);
});
test('Project policies and identical Project IDs in separate tenants do not overwrite each other', async () => {
  await save().expect(200);
  await save({ ...policy('765'), humanReviewThreshold: 5 }).expect(200);
  expect((await simulate(officialCases[0].factors, 1, '764')).body.assessment.decision).toBe(
    'auto_execute',
  );
  expect((await simulate(officialCases[0].factors, 1, '765')).body.assessment.decision).toBe(
    'requires_approval',
  );
  state.tenantId = tenantB;
  expect((await request(app).get(`${admin}/policies`)).body.policies).toEqual([]);
  await save({ ...policy(), humanReviewThreshold: 3 }).expect(200);
  expect((await simulate(officialCases[0].factors)).body.assessment.decision).toBe(
    'requires_approval',
  );
  state.tenantId = tenantA;
  expect((await simulate(officialCases[0].factors)).body.assessment.decision).toBe('auto_execute');
});
test.each(officialCases)(
  'HTTP simulation uses persisted V1 values for official $name score $score',
  async ({ factors, score }) => {
    await save().expect(200);
    const result = await simulate(factors).expect(200);
    expect(result.body.simulation).toBe(true);
    expect(result.body.assessment.score).toBe(score);
    expect(result.body.assessment.policyVersions).toEqual([
      { scopeType: 'project', scopeId: '764', version: 1 },
    ]);
    expect(result.body.assessment.decision).toBe(
      score <= 16 ? 'auto_execute' : 'requires_approval',
    );
  },
);
test('stored adjustable amount points exercise exact 16/17 threshold without changing the official scenario', async () => {
  await save({ ...policy(), amountPoints: { A0: 0, A1: 1, A2: 4 } }).expect(200);
  expect((await simulate(officialCases[2].factors)).body.assessment).toMatchObject({
    score: 16,
    decision: 'auto_execute',
  });
  await save(policy(), 1).expect(200);
  expect((await simulate(officialCases[2].factors, 2)).body.assessment).toMatchObject({
    score: 17,
    decision: 'requires_approval',
  });
});
test('financial level has no independent approval gate outside the CRS threshold', async () => {
  await save({ ...policy(), humanReviewThreshold: 1000, financialWeight: 0 }).expect(200);
  expect((await simulate(officialCases[4].factors)).body.assessment).toMatchObject({
    decision: 'auto_execute',
    reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
    score: 8,
    threshold: 1000,
  });
});
test('retired approval controls are rejected and cannot be saved back into policies', async () => {
  await request(app)
    .put(`${admin}/policies/764`)
    .send({
      ...policy(),
      expectedVersion: 0,
      automaticExecutionEnabled: true,
      mandatoryApproval: true,
    })
    .expect(400, { error_code: 'ACTION_POLICY_INPUT_INVALID' });
  expect((await request(app).get(`${admin}/policies`)).body.policies).toEqual([]);
});
test('simulation rejects stale policy versions without execution or policy writes', async () => {
  await save().expect(200);
  await simulate(officialCases[0].factors, 0).expect(409, {
    error_code: 'ACTION_POLICY_VERSION_CONFLICT',
  });
  expect((await request(app).get(`${admin}/policies/764/history`)).body.versions).toHaveLength(1);
});
test('read/manage authority is checked independently at the runtime boundary', async () => {
  state.adminRead = false;
  await request(app)
    .get(`${admin}/policies`)
    .expect(403, { error_code: 'ACTION_GOVERNANCE_FORBIDDEN' });
  state.adminRead = true;
  state.adminManage = false;
  await save().expect(403, { error_code: 'ACTION_GOVERNANCE_FORBIDDEN' });
  await request(app).get(`${admin}/defaults`).expect(200);
  expect((await request(app).get(`${admin}/policies`)).body.policies).toEqual([]);
});
test('unauthenticated or invalid tenant contexts never read owner logs or mutate policies', async () => {
  await seed(instruction('allowed', '764'));
  const before = ownerReads;
  state.authenticated = false;
  await request(app).get(log).expect(401, { error_code: 'SESSION_INVALID' });
  await save().expect(401);
  state.authenticated = true;
  state.tenantId = 'unverified-tenant';
  await request(app).get(log).expect(401, { error_code: 'SESSION_INVALID' });
  await save().expect(401, { error_code: 'SESSION_INVALID' });
  expect(ownerReads).toBe(before);
});
test('missing/invalid Project, disabled reporting and client actor/tenant override payloads fail closed', async () => {
  await save(policy('999')).expect(404, { error_code: 'ACTION_PROJECT_NOT_FOUND' });
  await request(app)
    .put(`${admin}/policies/not-a-project`)
    .send({ ...policy(), expectedVersion: 0 })
    .expect(400, { error_code: 'ACTION_PROJECT_INVALID' });
  await request(app)
    .put(`${admin}/policies/764`)
    .send({ ...policy(), mandatoryReporting: false, expectedVersion: 0 })
    .expect(400, { error_code: 'ACTION_POLICY_INPUT_INVALID' });
  for (const override of [{ tenantId: tenantB }, { updatedBy: otherOwner }, { scopeId: '765' }])
    await request(app)
      .put(`${admin}/policies/764`)
      .send({ ...policy(), expectedVersion: 0, ...override })
      .expect(400, { error_code: 'ACTION_POLICY_INPUT_INVALID' });
  expect((await request(app).get(`${admin}/policies`)).body.policies).toEqual([]);
});
test('real owner log reads intersect currently authorized Projects and honor membership revocation', async () => {
  await seed(instruction('allowed', '764'));
  await seed(instruction('revocable', '765'));
  await seed(instruction('other-owner', '764'), otherOwner);
  await seed(instruction('other-tenant', '764'), owner, tenantB);
  const {
    conversationId: _conversationId,
    instructionMessageId: _instructionMessageId,
    projectId: _projectId,
    groupId: _groupId,
    ...baseManual
  } = instruction('unscoped-manual');
  await seed({
    ...baseManual,
    instructionId: 'durable-manual-request',
    sourceKind: 'whatsapp_request',
    contentOrigin: 'manual_request',
    accountId: 'synthetic-number-account',
    clientRequestId: 'durable-manual-request',
    content: 'Exact unscoped manual request',
  });

  const first = await request(app).get(log).expect(200);
  expect(first.body.items.map((e: ActionLogItem) => e.instructionId)).toEqual(['allowed']);
  expect(first.headers['cache-control']).toBe('no-store');
  state.allowed = ['765'];
  expect(
    (await request(app).get(log)).body.items.map((e: ActionLogItem) => e.instructionId),
  ).toEqual(['revocable']);
  state.allowed = [];
  expect((await request(app).get(log)).body.items).toEqual([]);
  state.allowed = ['764'];
  state.userId = otherOwner;
  expect(
    (await request(app).get(log)).body.items.map((e: ActionLogItem) => e.instructionId),
  ).toEqual(['other-owner']);
});
test('authorizeRead denial returns no owner data and performs no Mongo ActionLog find', async () => {
  await seed(instruction('private', '764'));
  const before = ownerReads;
  state.canReadLog = false;
  await request(app).get(log).expect(403, { error_code: 'ACTION_LOG_FORBIDDEN' });
  expect(ownerReads).toBe(before);
  expect(actor).not.toHaveBeenCalled();
  expect(allowedProjects).not.toHaveBeenCalled();
});
test.each(['tenantId', 'userId', 'projectId', 'authorizedProjectIds'])(
  'client %s override cannot bypass the log runtime scope',
  async (key) => {
    await seed(instruction('private', '764'));
    const before = ownerReads;
    await request(app)
      .get(log)
      .query({ [key]: 'other' })
      .expect(400, { error_code: 'ACTION_LOG_QUERY_INVALID' });
    expect(ownerReads).toBe(before);
  },
);
test('invalid real Mongo cursor is mapped to safe 400 rather than a database response', async () => {
  const result = await request(app)
    .get(log)
    .query({ cursor: 'not-an-object-id' })
    .expect(400, { error_code: 'ACTION_LOG_CURSOR_INVALID' });
  expect(result.status).toBe(400);
});
test('configured page size is applied by runtime to real owner-data pagination', async () => {
  await seed(instruction('page-A', '764'));
  await seed(instruction('page-B', '764'));
  await seed(instruction('page-C', '764'));
  configured.logPageSize = 2;
  const first = await request(app).get(log).expect(200);
  expect(first.body.items).toHaveLength(2);
  expect(first.body.nextCursor).toBeDefined();
  const second = await request(app).get(log).query({ cursor: first.body.nextCursor }).expect(200);
  expect(second.body.items).toHaveLength(1);
  expect(second.body.nextCursor).toBeUndefined();
  expect(
    new Set([...first.body.items, ...second.body.items].map((item: ActionLogItem) => item.eventId))
      .size,
  ).toBe(3);
});
test.each([0, 101, 1.5])(
  'invalid configured page size %s fails explicitly without owner-data access',
  async (logPageSize) => {
    configured.logPageSize = logPageSize;
    const before = ownerReads;
    await expect(runtime.settings()).rejects.toBeDefined();
    await request(app).get(log).expect(503, { error_code: 'ACTION_LOG_READ_FAILED' });
    expect(ownerReads).toBe(before);
  },
);
test('real database outage is a safe 503, never a successful empty policy/log page', async () => {
  await db.disconnect();
  const policies = await request(app).get(`${admin}/policies`).expect(503);
  expect(policies.body).toEqual({ error_code: 'ACTION_POLICY_REQUEST_FAILED' });
  const logs = await request(app).get(log).expect(503);
  expect(logs.body).toEqual({ error_code: 'ACTION_LOG_READ_FAILED' });
  expect(JSON.stringify([policies.body, logs.body])).not.toMatch(
    /MongoNotConnected|Client must|credential|stack|query/i,
  );
});
