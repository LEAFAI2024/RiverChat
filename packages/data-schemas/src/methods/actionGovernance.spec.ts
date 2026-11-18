import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { ActionLogItem, ActionPolicyInput } from 'librechat-data-provider';
import { createActionLogModel, createActionIdentityModel } from '../models/actionLog';
import { tenantStorage, runAsSystem } from '../config/tenantContext';
import { createActionGovernanceMethods } from './actionGovernance';
import { createActionPolicyModel } from '../models/actionPolicy';

const db = new mongoose.Mongoose();
db.set('bufferCommands', false);
db.set('autoCreate', false);
db.set('autoIndex', false);
const methods = createActionGovernanceMethods(db),
  logs = createActionLogModel(db),
  policies = createActionPolicyModel(db),
  identities = createActionIdentityModel(db);
const tenantId = 'synthetic-action-tenant',
  userId = new mongoose.Types.ObjectId().toString(),
  otherUser = new mongoose.Types.ObjectId().toString();
const scoped = <T>(fn: () => Promise<T>, tenant = tenantId) =>
  tenantStorage.run({ tenantId: tenant, userId }, fn);
let mongo: MongoMemoryServer;
const instruction = (eventId = 'instruction-event'): ActionLogItem => ({
  eventId,
  actionId: 'human-action',
  instructionId: 'human-message',
  sourceKind: 'message',
  contentOrigin: 'persisted_user_message',
  conversationId: 'conversation-a',
  instructionMessageId: 'human-message',
  attempt: 0,
  eventType: 'instruction',
  actor: 'human',
  actorId: userId,
  content: 'Actual original human instruction',
  sourceReference: 'message:human-message',
  projectId: '764',
  groupId: '764',
  status: 'received',
  createdAt: '2026-10-24T00:00:00.000Z',
});
const action = (eventId = 'action-event', changes: Partial<ActionLogItem> = {}): ActionLogItem => ({
  ...instruction(eventId),
  actionId: 'ai-action',
  eventType: 'action_blocked',
  actor: 'ai',
  actorId: 'synthetic-tool',
  contentOrigin: 'ai_draft',
  content: 'Blocked planned action',
  attempt: 1,
  status: 'blocked',
  ...changes,
});
const append = (event: ActionLogItem, user = userId, tenant = tenantId) =>
  scoped(() => methods.appendActionLogEvent({ tenantId: tenant, userId: user, event }), tenant);
const policy: ActionPolicyInput = {
  scopeType: 'project',
  scopeId: '764',
  humanReviewThreshold: 16,
  financialWeight: 3,
  factorWeights: {
    risk: 1,
    urgency: 1,
    importance: 1,
    sensitivity: 1,
    exposure: 1,
    contact: 1,
    delayImpact: 1,
    legalReputation: 1,
  },
  amountPoints: { A0: 0, A1: 2, A2: 4 },
  mandatoryReporting: true,
};
const save = (expectedVersion: number, input = policy) =>
  scoped(() => methods.saveActionPolicy({ tenantId, input, expectedVersion, updatedBy: userId }));
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: 'synthetic_action_governance' } });
  await db.connect(mongo.getUri());
  await Promise.all([
    logs.createCollection(),
    policies.createCollection(),
    identities.createCollection(),
  ]);
  await Promise.all([logs.init(), policies.init(), identities.init()]);
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await runAsSystem(async () => {
    await Promise.all([logs.deleteMany({}), policies.deleteMany({}), identities.deleteMany({})]);
  });
});

test('persists full human original, source refs and distinct terminal/reporting events', async () => {
  const original = { ...instruction(), content: 'Full original '.repeat(3000) };
  await append(original);
  await append(action());
  await append(
    action('report', {
      eventType: 'report_recorded',
      status: 'reported',
      reportedOutcome: 'blocked',
      reportingStatus: 'reported',
    }),
  );
  const page = await scoped(() => methods.listActionLogEvents({ tenantId, userId }));
  expect(page.items).toHaveLength(3);
  expect(page.items.find((e) => e.eventType === 'instruction')?.content).toBe(original.content);
});
test('exact idempotent concurrent append creates once, changed payload conflicts', async () => {
  const original = instruction();
  await Promise.all([append(original), append(original)]);
  expect(await runAsSystem(() => logs.countDocuments({}))).toBe(1);
  await expect(append({ ...original, content: 'Changed content' })).rejects.toMatchObject({
    code: 'ACTION_LOG_EVENT_CONFLICT',
  });
});
test('one persisted instruction cannot be overwritten through a second event identity', async () => {
  await append(instruction());
  await expect(
    append({ ...instruction('another-event'), content: 'Changed human text' }),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_EVENT_CONFLICT' });
});
test('instruction missing and mismatched action source are rejected', async () => {
  await expect(append(action())).rejects.toMatchObject({ code: 'ACTION_LOG_INSTRUCTION_MISSING' });
  await append(instruction());
  await expect(
    append(action('wrong-source', { projectId: 'other-project' })),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_SOURCE_CONFLICT' });
});
test('tenant and owner never leak records and missing tenant cannot query', async () => {
  await append(instruction());
  expect(
    (await scoped(() => methods.listActionLogEvents({ tenantId, userId: otherUser }))).items,
  ).toEqual([]);
  expect(
    (
      await scoped(
        () => methods.listActionLogEvents({ tenantId: 'other-tenant', userId }),
        'other-tenant',
      )
    ).items,
  ).toEqual([]);
  await expect(
    scoped(() => methods.listActionLogEvents({ tenantId: '', userId })),
  ).rejects.toMatchObject({ code: 'ACTION_GOVERNANCE_SCOPE_INVALID' });
  await expect(
    scoped(() => methods.listActionLogEvents({ tenantId: 'other-tenant', userId })),
  ).rejects.toMatchObject({ code: 'ACTION_GOVERNANCE_SCOPE_INVALID' });
});
test.each(['completed', 'failed', 'blocked', 'cancelled', 'unconfirmed'] as const)(
  'independently reports the actual %s terminal outcome',
  async (outcome) => {
    await append(instruction());
    const eventType = {
      completed: 'action_completed',
      failed: 'action_failed',
      blocked: 'action_blocked',
      cancelled: 'action_cancelled',
      unconfirmed: 'action_unconfirmed',
    } as const;
    await append(
      action('terminal', {
        eventType: eventType[outcome],
        status: outcome,
        executionEvidence:
          outcome === 'completed' ? 'Actual synthetic completion receipt' : undefined,
      }),
    );
    await append(
      action('report', {
        eventType: 'report_recorded',
        status: 'reported',
        reportedOutcome: outcome,
        reportingStatus: 'reported',
      }),
    );
    expect(
      (await scoped(() => methods.listActionLogEvents({ tenantId, userId }))).items[0]
        .reportedOutcome,
    ).toBe(outcome);
  },
);
test('reports require an existing matching terminal event for the actual attempt', async () => {
  await append(instruction());
  await expect(
    append(
      action('report', {
        eventType: 'report_recorded',
        status: 'reported',
        reportedOutcome: 'completed',
        reportingStatus: 'reported',
      }),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_REPORT_OUTCOME_INVALID' });
  await append(action('failed', { eventType: 'action_failed', status: 'failed' }));
  await append(action('retry', { eventType: 'action_retry', status: 'retrying', attempt: 2 }));
  await append(action('failed-2', { eventType: 'action_failed', status: 'failed', attempt: 2 }));
  await expect(
    append(
      action('report-2', {
        eventType: 'report_recorded',
        status: 'reported',
        reportedOutcome: 'failed',
        reportingStatus: 'reported',
        attempt: 2,
      }),
    ),
  ).resolves.toMatchObject({ attempt: 2 });
});
test('manual requests preserve durable account/request scope without inventing conversation IDs', async () => {
  const {
    conversationId: _conversationId,
    instructionMessageId: _instructionMessageId,
    ...rest
  } = instruction();
  const manual: ActionLogItem = {
    ...rest,
    instructionId: 'durable-request',
    sourceKind: 'whatsapp_request',
    contentOrigin: 'manual_request',
    accountId: 'account-a',
    clientRequestId: 'durable-request',
    content: 'Exact submitted request',
  };
  await append(manual);
  expect((await scoped(() => methods.listActionLogEvents({ tenantId, userId }))).items).toEqual([
    manual,
  ]);
});
test('policy CAS stores exact old/new values, actor/time and immutable version history', async () => {
  const first = await save(0);
  expect(first.version).toBe(1);
  const input = { ...policy, humanReviewThreshold: 10 };
  const second = await save(1, input);
  expect(second.version).toBe(2);
  const history = await scoped(() =>
    methods.listActionPolicyVersions({ tenantId, scopeType: 'project', scopeId: '764' }),
  );
  expect(history).toEqual([
    { previous: null, current: first },
    { previous: policy, current: second },
  ]);
  expect(
    await scoped(() =>
      methods.getActionPoliciesForScopes({
        tenantId,
        scopes: [{ scopeType: 'project', scopeId: '764' }],
      }),
    ),
  ).toEqual([second]);
  expect(await scoped(() => methods.listActionPolicies({ tenantId }))).toEqual([second]);
  expect(second.updatedBy).toBe(userId);
  expect(new Date(second.updatedAt).toISOString()).toBe(second.updatedAt);
});
test('legacy policy payload fields are ignored when reading and cannot return as active controls', async () => {
  const saved = await save(0);
  await policies.collection.updateOne(
    { tenantId, scopeType: 'project', scopeId: '764', version: saved.version },
    {
      $set: {
        payload: JSON.stringify({
          ...saved,
          automaticExecutionEnabled: false,
          mandatoryApproval: true,
        }),
      },
    },
  );
  const listed = await scoped(() => methods.listActionPolicies({ tenantId }));
  expect(listed).toEqual([saved]);
  const history = await scoped(() =>
    methods.listActionPolicyVersions({ tenantId, scopeType: 'project', scopeId: '764' }),
  );
  expect(history).toEqual([{ previous: null, current: saved }]);
});
test('concurrent policy CAS allows one update and rejects stale writes without overwriting', async () => {
  await save(0);
  const results = await Promise.allSettled([
    save(1, { ...policy, humanReviewThreshold: 10 }),
    save(1, { ...policy, humanReviewThreshold: 20 }),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { code: 'ACTION_POLICY_VERSION_CONFLICT' },
  });
  await expect(save(1)).rejects.toMatchObject({ code: 'ACTION_POLICY_VERSION_CONFLICT' });
});
test('unconfigured or other-tenant policies remain genuinely absent; mandatory reporting cannot be disabled', async () => {
  expect(
    await scoped(() =>
      methods.getActionPoliciesForScopes({
        tenantId,
        scopes: [{ scopeType: 'project', scopeId: '764' }],
      }),
    ),
  ).toEqual([]);
  await save(0);
  expect(
    await scoped(() => methods.listActionPolicies({ tenantId: 'other-tenant' }), 'other-tenant'),
  ).toEqual([]);
  await expect(save(1, { ...policy, mandatoryReporting: false as true })).rejects.toMatchObject({
    code: 'ACTION_POLICY_INVALID',
  });
});

test('policy first-create CAS is also exclusive under concurrent requests', async () => {
  const results = await Promise.allSettled([save(0), save(0)]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((result) => result.status === 'rejected')).toMatchObject({
    reason: { code: 'ACTION_POLICY_VERSION_CONFLICT' },
  });
  expect(
    await scoped(() =>
      methods.listActionPolicyVersions({ tenantId, scopeType: 'project', scopeId: '764' }),
    ),
  ).toHaveLength(1);
});
test('owner and explicit filters must be present and valid rather than silently broadening a query', async () => {
  await expect(
    scoped(() => methods.listActionLogEvents({ tenantId, userId: undefined as never })),
  ).rejects.toMatchObject({ code: 'ACTION_GOVERNANCE_SCOPE_INVALID' });
  await expect(
    scoped(() => methods.listActionLogEvents({ tenantId, userId, projectId: '' })),
  ).rejects.toMatchObject({ code: 'ACTION_GOVERNANCE_SCOPE_INVALID' });
});
test('log pagination remains scoped and does not repeat events across pages', async () => {
  await append(instruction());
  await append(action());
  const first = await scoped(() => methods.listActionLogEvents({ tenantId, userId, limit: 1 }));
  expect(first.items).toHaveLength(1);
  expect(first.nextCursor).toBeDefined();
  const second = await scoped(() =>
    methods.listActionLogEvents({ tenantId, userId, limit: 1, cursor: first.nextCursor }),
  );
  expect(second.items).toHaveLength(1);
  expect(first.items[0].eventId).not.toBe(second.items[0].eventId);
  expect(second.nextCursor).toBeUndefined();
});

test('concurrent nonidentical append payloads cannot reuse one event ID', async () => {
  const value = instruction();
  const results = await Promise.allSettled([
    append(value),
    append({ ...value, content: 'Different original' }),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((result) => result.status === 'rejected')).toMatchObject({
    reason: { code: 'ACTION_LOG_EVENT_CONFLICT' },
  });
});
test('corrupt saved JSON is an explicit record failure, never an empty history or absence', async () => {
  await append(instruction());
  await save(0);
  await logs.collection.updateOne(
    { tenantId, user: userId },
    { $set: { payload: 'not valid JSON' } },
  );
  await expect(
    scoped(() => methods.listActionLogEvents({ tenantId, userId })),
  ).rejects.toMatchObject({ code: 'ACTION_GOVERNANCE_RECORD_INVALID' });
  await policies.collection.updateOne({ tenantId }, { $set: { payload: 'not valid JSON' } });
  await expect(scoped(() => methods.listActionPolicies({ tenantId }))).rejects.toMatchObject({
    code: 'ACTION_GOVERNANCE_RECORD_INVALID',
  });
});

test('atomic action identity binding rejects concurrent different source reservations behind a shared start barrier', async () => {
  await append(instruction());
  const other = {
    ...instruction('other-instruction'),
    actionId: 'human-other',
    instructionId: 'human-B',
    instructionMessageId: 'human-B',
  };
  await append(other);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes = [
    action('contender-A'),
    action('contender-B', { instructionId: 'human-B', instructionMessageId: 'human-B' }),
  ].map(async (value) => {
    await barrier;
    return append(value);
  });
  release();
  const results = await Promise.allSettled(writes);
  expect(results.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((value) => value.status === 'rejected')).toMatchObject({
    reason: { code: 'ACTION_LOG_SOURCE_CONFLICT' },
  });
  expect(
    await runAsSystem(() =>
      identities.countDocuments({ tenantId, user: userId, actionId: 'ai-action' }),
    ),
  ).toBe(1);
  expect(
    await runAsSystem(() => logs.countDocuments({ tenantId, user: userId, actionId: 'ai-action' })),
  ).toBe(1);
});
test('a report cannot borrow a terminal outcome from a different source even in preexisting mixed records', async () => {
  await append(instruction());
  const wrong = action('foreign-terminal', {
    eventType: 'action_failed',
    status: 'failed',
    instructionId: 'human-B',
    instructionMessageId: 'human-B',
  });
  await logs.collection.insertOne({
    tenantId,
    user: userId,
    eventId: wrong.eventId,
    actionId: wrong.actionId,
    instructionId: wrong.instructionId,
    eventType: wrong.eventType,
    sourceKey: JSON.stringify(['message', wrong.conversationId, wrong.instructionMessageId]),
    attempt: 1,
    projectId: wrong.projectId,
    groupId: wrong.groupId,
    payload: JSON.stringify(wrong),
    createdAt: new Date(wrong.createdAt),
  });
  await expect(
    append(
      action('borrowed-report', {
        eventType: 'report_recorded',
        status: 'reported',
        reportedOutcome: 'failed',
        reportingStatus: 'reported',
      }),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_REPORT_OUTCOME_INVALID' });
});
test('authorized Projects are an intersection and an empty membership list never broadens access', async () => {
  await append(instruction());
  await append({
    ...instruction('other-project'),
    actionId: 'other-project-human',
    instructionId: 'human-project-B',
    instructionMessageId: 'human-project-B',
    projectId: '765',
    groupId: '765',
  });
  const list = (
    authorizedProjectIds: readonly string[],
    extra: Partial<Parameters<typeof methods.listActionLogEvents>[0]> = {},
  ) =>
    scoped(() => methods.listActionLogEvents({ tenantId, userId, authorizedProjectIds, ...extra }));
  expect((await list(['764'])).items.map((value) => value.projectId)).toEqual(['764']);
  expect((await list([])).items).toEqual([]);
  expect((await list(['764'], { projectId: '765' })).items).toEqual([]);
  expect((await list(['764'], { groupId: '765' })).items).toEqual([]);
});

test('writes explicitly build unique indexes even when connection autoIndex is disabled', async () => {
  expect(db.get('autoIndex')).toBe(false);
  await append(instruction());
  await save(0);
  const logIndexes = await logs.collection.indexes(),
    identityIndexes = await identities.collection.indexes(),
    policyIndexes = await policies.collection.indexes();
  expect(logIndexes.some((index) => index.unique === true && index.key?.eventId === 1)).toBe(true);
  expect(identityIndexes.some((index) => index.unique === true && index.key?.actionId === 1)).toBe(
    true,
  );
  expect(policyIndexes.some((index) => index.unique === true && index.key?.version === 1)).toBe(
    true,
  );
});
test('first reservation cannot replace existing legacy action history with another source', async () => {
  await append(instruction());
  await append({
    ...instruction('other-instruction'),
    actionId: 'human-other',
    instructionId: 'human-B',
    instructionMessageId: 'human-B',
  });
  const legacy = action('legacy-action', { eventType: 'action_planned', status: 'planned' });
  await logs.collection.insertOne({
    tenantId,
    user: userId,
    eventId: legacy.eventId,
    actionId: legacy.actionId,
    instructionId: legacy.instructionId,
    eventType: legacy.eventType,
    sourceKey: JSON.stringify(['message', legacy.conversationId, legacy.instructionMessageId]),
    attempt: legacy.attempt,
    projectId: legacy.projectId,
    groupId: legacy.groupId,
    payload: JSON.stringify(legacy),
    createdAt: new Date(legacy.createdAt),
  });
  expect(
    await runAsSystem(() =>
      identities.countDocuments({ tenantId, user: userId, actionId: 'ai-action' }),
    ),
  ).toBe(0);
  await expect(
    append(
      action('new-wrong-source', { instructionId: 'human-B', instructionMessageId: 'human-B' }),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_SOURCE_CONFLICT' });
  expect(
    await runAsSystem(() =>
      identities.countDocuments({ tenantId, user: userId, actionId: 'ai-action' }),
    ),
  ).toBe(0);
  await expect(append(action('new-same-source'))).resolves.toMatchObject({
    instructionId: 'human-message',
  });
});
test('mixed legacy action sources fail closed before a reservation or new event is written', async () => {
  await append(instruction());
  await append({
    ...instruction('other-instruction'),
    actionId: 'human-other',
    instructionId: 'human-B',
    instructionMessageId: 'human-B',
  });
  for (const value of [
    action('legacy-A'),
    action('legacy-B', { instructionId: 'human-B', instructionMessageId: 'human-B' }),
  ])
    await logs.collection.insertOne({
      tenantId,
      user: userId,
      eventId: value.eventId,
      actionId: value.actionId,
      instructionId: value.instructionId,
      eventType: value.eventType,
      sourceKey: JSON.stringify(['message', value.conversationId, value.instructionMessageId]),
      attempt: value.attempt,
      projectId: value.projectId,
      groupId: value.groupId,
      payload: JSON.stringify(value),
      createdAt: new Date(value.createdAt),
    });
  await expect(append(action('new-after-mixed'))).rejects.toMatchObject({
    code: 'ACTION_LOG_SOURCE_CONFLICT',
  });
  expect(
    await runAsSystem(() =>
      identities.countDocuments({ tenantId, user: userId, actionId: 'ai-action' }),
    ),
  ).toBe(0);
});

test('terminal outcome is immutable under same-attempt concurrent success and failure', async () => {
  await append(instruction());
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes = [
    action('completed', {
      eventType: 'action_completed',
      status: 'completed',
      executionEvidence: 'Synthetic completion evidence',
    }),
    action('failed', { eventType: 'action_failed', status: 'failed' }),
  ].map(async (value) => {
    await gate;
    return append(value);
  });
  release();
  const results = await Promise.allSettled(writes);
  expect(results.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((value) => value.status === 'rejected')).toMatchObject({
    reason: { code: 'ACTION_LOG_OUTCOME_CONFLICT' },
  });
  expect(
    await runAsSystem(() => logs.countDocuments({ tenantId, user: userId, actionId: 'ai-action' })),
  ).toBe(1);
});
test('unconfirmed may resolve with evidence, but a definitive cancelled action cannot turn into success', async () => {
  await append(instruction());
  await append(action('uncertain', { eventType: 'action_unconfirmed', status: 'unconfirmed' }));
  await append(
    action('confirmed', {
      eventType: 'action_completed',
      status: 'completed',
      executionEvidence: 'Synthetic confirmed receipt',
    }),
  );
  await expect(
    append(action('contradictory-failure', { eventType: 'action_failed', status: 'failed' })),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_OUTCOME_CONFLICT' });
  await append(
    action('cancelled', {
      actionId: 'cancelled-action',
      eventType: 'action_cancelled',
      status: 'cancelled',
    }),
  );
  await expect(
    append(
      action('after-cancel', {
        actionId: 'cancelled-action',
        eventType: 'action_completed',
        status: 'completed',
        executionEvidence: 'Must not overwrite cancellation',
      }),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_LOG_OUTCOME_CONFLICT' });
});
test('a new retry attempt can complete after the previous definitive failure', async () => {
  await append(instruction());
  await append(action('failed', { eventType: 'action_failed', status: 'failed' }));
  await append(action('retry', { eventType: 'action_retry', status: 'retrying', attempt: 2 }));
  await expect(
    append(
      action('completed-2', {
        eventType: 'action_completed',
        status: 'completed',
        attempt: 2,
        executionEvidence: 'Actual retry receipt',
      }),
    ),
  ).resolves.toMatchObject({ attempt: 2, status: 'completed' });
});
test('payloads cannot spoof their tenant or attribute a human instruction to another owner', async () => {
  const extra = { ...instruction(), tenantId: 'spoofed-tenant' };
  await expect(append(extra)).rejects.toMatchObject({ code: 'ACTION_LOG_EVENT_INVALID' });
  await expect(append(instruction(), otherUser)).rejects.toMatchObject({
    code: 'ACTION_LOG_SOURCE_CONFLICT',
  });
});
test('a conflicting nonunique database index prevents writes instead of bypassing uniqueness', async () => {
  const isolated = new mongoose.Mongoose();
  isolated.set('bufferCommands', false);
  isolated.set('autoIndex', false);
  isolated.set('autoCreate', false);
  await isolated.connect(mongo.getUri('synthetic_conflicting_index'));
  try {
    const localMethods = createActionGovernanceMethods(isolated),
      localLogs = createActionLogModel(isolated);
    await localLogs.createCollection();
    await localLogs.collection.createIndex({ tenantId: 1, user: 1, eventId: 1 }, { unique: false });
    await expect(
      scoped(() => localMethods.appendActionLogEvent({ tenantId, userId, event: instruction() })),
    ).rejects.toBeDefined();
    expect(await localLogs.collection.countDocuments({})).toBe(0);
  } finally {
    await isolated.disconnect();
  }
});

test.each(['new', 'legacy'] as const)(
  'awaiting approval cannot be reported as definitive blocked in %s records',
  async (format) => {
    await append(instruction());
    const awaiting = action('pending-approval', {
      eventType: 'action_blocked',
      status: 'awaiting_approval',
      approvalStatus: 'awaiting',
    });
    if (format === 'new') await append(awaiting);
    else
      await logs.collection.insertOne({
        tenantId,
        user: userId,
        eventId: awaiting.eventId,
        actionId: awaiting.actionId,
        instructionId: awaiting.instructionId,
        eventType: awaiting.eventType,
        sourceKey: JSON.stringify([
          'message',
          awaiting.conversationId,
          awaiting.instructionMessageId,
        ]),
        attempt: awaiting.attempt,
        projectId: awaiting.projectId,
        groupId: awaiting.groupId,
        payload: JSON.stringify(awaiting),
        createdAt: new Date(awaiting.createdAt),
      });
    await expect(
      append(
        action('false-block-report', {
          eventType: 'report_recorded',
          status: 'reported',
          reportedOutcome: 'blocked',
          reportingStatus: 'reported',
        }),
      ),
    ).rejects.toMatchObject({ code: 'ACTION_LOG_REPORT_OUTCOME_INVALID' });
    await append(action('definitive-blocked', { eventType: 'action_blocked', status: 'blocked' }));
    await expect(
      append(
        action('actual-block-report', {
          eventType: 'report_recorded',
          status: 'reported',
          reportedOutcome: 'blocked',
          reportingStatus: 'reported',
        }),
      ),
    ).resolves.toMatchObject({ reportedOutcome: 'blocked' });
  },
);
test('database failures reject instead of returning empty logs or absent policies', async () => {
  await db.disconnect();
  await expect(
    scoped(() => methods.listActionLogEvents({ tenantId, userId })),
  ).rejects.toBeDefined();
  await expect(scoped(() => methods.listActionPolicies({ tenantId }))).rejects.toBeDefined();
});
