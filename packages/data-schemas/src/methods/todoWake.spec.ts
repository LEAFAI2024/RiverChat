import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Model } from 'mongoose';
import type { ITodoDocument } from '~/types/todo';
import { createTodoWakeMethods, createTodoWakeAgentLookup } from './todoWake';
import { createAgentQueuedTurnModel } from '~/models/queuedTurn';
import { tenantStorage } from '~/config/tenantContext';
import { createTodoModel } from '~/models/todo';
import { createTodoMethods } from './todo';

let server: MongoMemoryServer;
let Todo: Model<ITodoDocument>;
const scope = { userId: new mongoose.Types.ObjectId().toString(), tenantId: 'tenant-wake' };
const dueAt = new Date('2026-10-08T07:00:00Z');
const now = new Date('2026-10-08T08:00:00Z');
const destination = {
  conversationId: '9ca07e2b-c043-4217-b399-8aa91e717209',
  agentId: 'agent-work',
  descriptionRevision: 3,
  parentMessageId: 'last-response',
};
const methods = createTodoWakeMethods(mongoose);
const todos = createTodoMethods(mongoose);
const scoped = <T>(fn: () => Promise<T>): Promise<T> => tenantStorage.run(scope, fn);

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  Todo = createTodoModel(mongoose);
  await scoped(() => Todo.init());
}, 60000);

beforeEach(async () => {
  await scoped(async () => {
    await Todo.create({
      id: 'todo-1',
      user: scope.userId,
      tenantId: scope.tenantId,
      title: 'Review agenda',
      purpose: 'Read meeting agenda',
      source: { kind: 'instruction', reference: 'todo:todo-1', instruction: 'Read meeting agenda' },
      status: 'pending',
      action: 'prepare_content',
      wakeMode: 'time',
      nextWakeAt: dueAt,
      timezone: 'Asia/Singapore',
      execution: { channel: 'chat' },
    });
  });
});
afterEach(async () => {
  await scoped(() => Todo.deleteMany({}));
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const reserve = (revision = 0) =>
  methods.reserveTodoWake({
    scope,
    id: 'todo-1',
    revision,
    dueAt,
    now,
    destination,
  });

it('returns only the Agent resource ID in the current identity tenant', async () => {
  const lookup = createTodoWakeAgentLookup(mongoose);
  const mine = new mongoose.Types.ObjectId();
  const other = new mongoose.Types.ObjectId();
  await mongoose.models.Agent.collection.insertMany([
    { _id: mine, id: 'agent_lookup', tenantId: 'identity-one' },
    { _id: other, id: 'agent_lookup', tenantId: 'identity-two' },
  ]);
  try {
    await tenantStorage.run({ tenantId: 'identity-one' }, async () => {
      expect(await lookup('agent_lookup')).toBe(mine.toString());
      expect(await lookup('agent_missing')).toBeNull();
    });
  } finally {
    await mongoose.models.Agent.collection.deleteMany({ _id: { $in: [mine, other] } });
  }
});

it('reserves one durable occurrence across competing workers', async () => {
  const results = await scoped(() => Promise.all([reserve(), reserve()]));
  expect(results.filter(Boolean)).toHaveLength(1);
  const row = await scoped(() => Todo.findOne({ id: 'todo-1' }).orFail());
  expect(row.status).toBe('running');
  expect(row.__v).toBe(1);
  expect(row.wakeOccurrence).toMatchObject({
    sourceRevision: 0,
    phase: 'reserved',
    ...destination,
  });
});

it('leaves a recoverable outbox when a worker stops before queue publication', async () => {
  const claimed = await scoped(() => reserve());
  const restarted = createTodoWakeMethods(mongoose);
  const records = await scoped(() => restarted.listDueTodoWakes(now, 10));
  expect(records[0].occurrence?.id).toBe(claimed?.occurrence?.id);
  expect(records[0].occurrence?.clientRequestId).toBe(claimed?.occurrence?.clientRequestId);
  expect(await scoped(() => reserve())).toBeNull();
});

it('moves a legacy unbound Agent wake to attention once instead of retrying every poll', async () => {
  await scoped(() =>
    Todo.updateOne(
      { id: 'todo-1' },
      {
        $set: {
          'execution.assignment': {
            conversationId: destination.conversationId,
            descriptionRevision: 3,
          },
        },
      },
    ),
  );
  const [due] = await scoped(() => methods.listDueTodoWakes(now, 10));
  expect(due).toBeDefined();
  if (!due) throw new Error('Missing due reminder');
  expect(
    await scoped(() => methods.recordTodoWakeFailure(due, 'TODO_SPECIAL_AGENT_BINDING_REQUIRED')),
  ).toBe(true);

  const attention = await scoped(() => Todo.findOne({ id: 'todo-1' }).orFail());
  expect(attention).toMatchObject({
    status: 'needs_attention',
    wakeFailureCode: 'TODO_SPECIAL_AGENT_BINDING_REQUIRED',
  });
  expect(await scoped(() => methods.listDueTodoWakes(now, 10))).toEqual([]);
  expect(
    await scoped(() => methods.recordTodoWakeFailure(due, 'TODO_SPECIAL_AGENT_BINDING_REQUIRED')),
  ).toBe(false);
});

it('moves deferred Task and Work Order wakes to attention instead of retrying every poll', async () => {
  await scoped(async () => {
    const row = await Todo.findOne({ id: 'todo-1' }).orFail();
    row.action = 'resume_work';
    row.source.kind = 'work';
    row.work = { groupId: 'group-1', taskId: 'task-1' };
    await row.save();
  });
  const [due] = await scoped(() => methods.listDueTodoWakes(now, 10));
  expect(due?.requiresWorkAuthority).toBe(true);
  if (!due) throw new Error('Missing due work reminder');
  expect(
    await scoped(() => methods.recordTodoWakeFailure(due, 'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE')),
  ).toBe(true);

  const attention = await scoped(() => Todo.findOne({ id: 'todo-1' }).orFail());
  expect(attention).toMatchObject({
    status: 'needs_attention',
    wakeFailureCode: 'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE',
  });
  expect(await scoped(() => methods.listDueTodoWakes(now, 10))).toEqual([]);
  expect(
    await scoped(() => methods.recordTodoWakeFailure(due, 'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE')),
  ).toBe(false);
});

it('blocks an old worker when cancellation wins first', async () => {
  expect(
    await scoped(() =>
      todos.updateTodo({
        scope,
        id: 'todo-1',
        input: {
          revision: 0,
          status: 'cancelled',
        },
      }),
    ),
  ).toMatchObject({ status: 'updated' });
  expect(await scoped(() => reserve())).toBeNull();
});

it('rejects a stale HTTP save when occurrence reservation wins first', async () => {
  const stale = await scoped(() => Todo.findOne({ id: 'todo-1' }).orFail());
  await scoped(() => reserve());
  stale.status = 'cancelled';
  await expect(scoped(() => stale.save())).rejects.toBeInstanceOf(mongoose.Error.VersionError);
});

it('returns a running conflict rather than editing a reserved occurrence', async () => {
  await scoped(() => reserve());
  expect(
    await scoped(() =>
      todos.updateTodo({
        scope,
        id: 'todo-1',
        input: {
          revision: 1,
          status: 'cancelled',
        },
      }),
    ),
  ).toEqual({ status: 'running' });
});

it('does not publish the superseded due time after a reschedule', async () => {
  await scoped(() =>
    todos.updateTodo({
      scope,
      id: 'todo-1',
      input: {
        revision: 0,
        nextWakeAt: '2026-10-09T07:00:00Z',
      },
    }),
  );
  expect(await scoped(() => reserve())).toBeNull();
});

it('records an idempotent exact queue receipt and rejects a different receipt', async () => {
  const claim = await scoped(() => reserve());
  if (!claim?.occurrence) throw new Error('Test reservation missing');
  const input = { scope, id: claim.id, occurrenceId: claim.occurrence.id, queuedTurnId: 'queue-1' };
  expect(await scoped(() => methods.recordTodoWakeQueue(input))).toBe(true);
  expect(await scoped(() => methods.recordTodoWakeQueue(input))).toBe(true);
  expect(
    await scoped(() => methods.recordTodoWakeQueue({ ...input, queuedTurnId: 'queue-2' })),
  ).toBe(false);
  expect((await scoped(() => methods.listDueTodoWakes(now, 10)))[0].occurrence?.phase).toBe(
    'queued',
  );
});

it('keeps approval waiting attached to the same occurrence and requires exact completion receipt', async () => {
  const claimed = await scoped(() => reserve());
  if (!claimed?.occurrence) throw new Error('Missing occurrence');
  const receipt = {
    scope,
    id: claimed.id,
    occurrenceId: claimed.occurrence.id,
    queuedTurnId: 'queue-1',
  };
  await scoped(() => methods.recordTodoWakeQueue(receipt));
  expect(
    await scoped(() =>
      methods.recordTodoWakeProgress({
        ...receipt,
        phase: 'waiting',
        now,
      }),
    ),
  ).toBe(true);
  expect((await scoped(() => methods.listDueTodoWakes(now, 10)))[0].occurrence?.phase).toBe(
    'waiting',
  );
  expect(
    await scoped(() =>
      methods.recordTodoWakeProgress({
        ...receipt,
        queuedTurnId: 'unrelated-turn',
        phase: 'completed',
        now,
      }),
    ),
  ).toBe(false);
  expect(
    await scoped(() =>
      methods.recordTodoWakeProgress({
        ...receipt,
        phase: 'completed',
        now,
      }),
    ),
  ).toBe(true);
  const row = await scoped(() => Todo.findOne({ id: claimed.id }).orFail());
  expect(row.status).toBe('completed');
  expect(row.completedAt).toEqual(now);
  expect(await scoped(() => methods.listDueTodoWakes(now, 10))).toEqual([]);
});

it('never turns a legacy notify-only reminder into an Agent occurrence', async () => {
  await scoped(() => Todo.updateOne({ id: 'todo-1' }, { $set: { action: 'notify_user' } }));
  expect(await scoped(() => reserve())).toBeNull();
  expect(await scoped(() => methods.listDueTodoWakes(now, 10))).toEqual([]);
});

it('does not claim another owner or tenant', async () => {
  expect(
    await scoped(() =>
      methods.reserveTodoWake({
        scope: { ...scope, userId: new mongoose.Types.ObjectId().toString() },
        id: 'todo-1',
        revision: 0,
        dueAt,
        now,
        destination,
      }),
    ),
  ).toBeNull();
  expect(
    await scoped(() =>
      methods.reserveTodoWake({
        scope: { ...scope, tenantId: 'other-tenant' },
        id: 'todo-1',
        revision: 0,
        dueAt,
        now,
        destination,
      }),
    ),
  ).toBeNull();
});

it('does not reserve future work', async () => {
  expect(
    await scoped(() =>
      methods.reserveTodoWake({
        scope,
        id: 'todo-1',
        revision: 0,
        dueAt,
        now: new Date(dueAt.getTime() - 1),
        destination,
      }),
    ),
  ).toBeNull();
});

it('settles from the persisted admission receipt after its transient lease fields are removed', async () => {
  const Queue = createAgentQueuedTurnModel(mongoose);
  const claimed = await scoped(() => reserve());
  if (!claimed?.occurrence) throw new Error('Missing occurrence');
  const occurrence = claimed.occurrence;
  const queueId = new mongoose.Types.ObjectId();
  await scoped(async () => {
    await Todo.updateOne(
      { id: claimed.id },
      { $set: { 'execution.identityTenantId': scope.tenantId } },
    );
    await Queue.create({
      _id: queueId,
      user: scope.userId,
      tenantId: scope.tenantId,
      ...destination,
      clientRequestId: occurrence.clientRequestId,
      fingerprint: 'a'.repeat(43),
      laneId: 'todo-test-lane',
      status: 'admitted',
      text: 'test instruction',
      availableAt: now,
      workspaceHandoff: {
        sourceConversationId: destination.conversationId,
        sourceAgentId: destination.agentId,
        descriptionRevision: destination.descriptionRevision,
        todo: { id: claimed.id, occurrenceId: occurrence.id },
      },
      terminalReceipt: {
        outcome: 'admitted',
        settledAt: now,
        admissionId: 'trigger-todo-test',
        generationId: destination.conversationId,
        generationCreatedAt: 1234,
      },
    });
    await methods.recordTodoWakeQueue({
      scope,
      id: claimed.id,
      occurrenceId: occurrence.id,
      queuedTurnId: queueId.toString(),
    });
  });
  const terminal = {
    streamId: destination.conversationId,
    userId: scope.userId,
    identityTenantId: scope.tenantId,
    conversationId: destination.conversationId,
    generationCreatedAt: 1234,
    deliveryKey: 'trigger-todo-test',
    status: 'complete' as const,
    now,
  };
  try {
    await expect(
      scoped(() => methods.recordTodoWakeTerminal({ ...terminal, generationCreatedAt: 9999 })),
    ).rejects.toThrow('TODO_WAKE_TERMINAL_RECEIPT_MISMATCH');
    expect((await scoped(() => Todo.findOne({ id: claimed.id }).orFail())).status).toBe('running');
    await scoped(() => methods.recordTodoWakeTerminal(terminal));
    await scoped(() => methods.recordTodoWakeTerminal(terminal));
    const row = await scoped(() => Todo.findOne({ id: claimed.id }).orFail());
    expect(row.status).toBe('completed');
    expect(row.wakeOccurrence?.phase).toBe('completed');
    expect(row.completedAt).toEqual(now);
  } finally {
    await scoped(() => Queue.deleteMany({ _id: queueId }));
  }
});

it.each(['event', 'manual'] as const)(
  'does not time-dispatch a %s source with an old due date',
  async (wakeMode) => {
    await scoped(() =>
      Todo.updateOne({ id: 'todo-1' }, { $set: { wakeMode, waitingFor: 'explicit event' } }),
    );
    expect(await scoped(() => methods.listDueTodoWakes(now, 10))).toEqual([]);
    expect(await scoped(() => reserve())).toBeNull();
  },
);
