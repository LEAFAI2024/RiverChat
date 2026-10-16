import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Model } from 'mongoose';
import type { ITodo, ITodoDocument } from '~/types/todo';
import { tenantStorage } from '~/config/tenantContext';
import { createTodoModel } from './todo';

let server: MongoMemoryServer;
let Todo: Model<ITodoDocument>;
const user = new mongoose.Types.ObjectId();

function reminder(overrides: Partial<ITodo> = {}): ITodo {
  return {
    id: 'reminder-1',
    user,
    title: 'Collect maintenance report',
    purpose: 'Prepare the meeting material',
    status: 'pending',
    action: 'notify_user',
    source: {
      kind: 'instruction',
      reference: 'conversation:test/message:test',
      instruction: 'Remind me tomorrow to collect the maintenance report',
    },
    wakeMode: 'time',
    timezone: 'Asia/Singapore',
    nextWakeAt: new Date('2026-10-08T07:00:00Z'),
    ...overrides,
  };
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  Todo = createTodoModel(mongoose);
  await Todo.init();
}, 60000);

afterEach(async () => {
  await Todo.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('persists a personal reminder without inventing work identifiers', async () => {
  await Todo.create(reminder());
  const stored = await Todo.findOne({ user, id: 'reminder-1' }).lean();
  expect(stored?.work).toBeUndefined();
  expect(stored?.source.instruction).toBe(reminder().source.instruction);
});

it('preserves official work and subtask references', async () => {
  const work = { groupId: '764', taskId: '1902', subtaskId: 'step-3', workOrderId: 'wo-1' };
  await Todo.create(reminder({ action: 'resume_work', work }));
  expect((await Todo.findOne({ user }).lean())?.work).toEqual(work);
});

it.each([
  ['user', { user: undefined }],
  ['source', { source: undefined }],
  ['purpose', { purpose: '   ' }],
  ['status', { status: undefined }],
  ['nextWakeAt', { nextWakeAt: undefined }],
  ['timezone', { timezone: 'Not/AZone' }],
  ['work', { action: 'resume_work' }],
  ['waitingFor', { wakeMode: 'event', nextWakeAt: undefined }],
  ['completedAt', { status: 'completed' }],
] as const)('rejects invalid %s without inserting a record', async (_field, overrides) => {
  await expect(Todo.create({ ...reminder(), ...overrides })).rejects.toThrow();
  expect(await Todo.countDocuments({ user })).toBe(0);
});

it('rejects a Subtask reference without a parent Task', async () => {
  await expect(
    Todo.create(reminder({ work: { groupId: '764', subtaskId: 'step-3', workOrderId: 'wo-1' } })),
  ).rejects.toThrow('parent Task');
});

it('accepts an event wait with a time-based follow-up', async () => {
  await Todo.create(
    reminder({ wakeMode: 'event', waitingFor: 'Purchase order po-5: parts received' }),
  );
  const stored = await Todo.findOne({ user }).lean();
  expect(stored?.nextWakeAt).toEqual(reminder().nextWakeAt);
  expect(stored?.waitingFor).toContain('po-5');
});

it('rejects duplicate identities for the same owner', async () => {
  await Todo.create(reminder());
  await expect(Todo.create(reminder())).rejects.toMatchObject({ code: 11000 });
});

it('permits separate owners to use the same local identity', async () => {
  await Todo.create(reminder());
  await Todo.create(reminder({ user: new mongoose.Types.ObjectId() }));
  expect(await Todo.countDocuments({})).toBe(2);
});

it('applies existing tenant isolation to reads', async () => {
  await tenantStorage.run({ tenantId: 'tenant-a' }, () => Todo.create(reminder()));
  const otherTenant = await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
    Todo.find({ user }).exec(),
  );
  expect(otherTenant).toHaveLength(0);
  const ownTenant = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
    Todo.find({ user }).exec(),
  );
  expect(ownTenant).toHaveLength(1);
});

it('persists rescheduling across a database client reconnect', async () => {
  const row = await Todo.create(reminder());
  row.status = 'waiting';
  row.waitingFor = 'Chairman asked to review two days later';
  row.nextWakeAt = new Date('2026-10-10T07:00:00Z');
  await row.save();
  await mongoose.disconnect();
  await mongoose.connect(server.getUri());
  const stored = await Todo.findOne({ user }).lean();
  expect(stored?.status).toBe('waiting');
  expect(stored?.nextWakeAt).toEqual(row.nextWakeAt);
});

it('rejects stale document saves rather than overwriting a newer arrangement', async () => {
  await Todo.create(reminder());
  const first = await Todo.findOne({ user }).orFail();
  const stale = await Todo.findOne({ user }).orFail();
  first.status = 'cancelled';
  await first.save();
  stale.nextWakeAt = new Date('2026-10-11T07:00:00Z');
  await expect(stale.save()).rejects.toThrow(mongoose.Error.VersionError);
});
