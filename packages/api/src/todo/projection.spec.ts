import mongoose from 'mongoose';
import { createModels } from '@librechat/data-schemas';
import { todoItemResponseSchema } from 'librechat-data-provider';
import { serializeTodo } from './handlers';

describe('serializeTodo', () => {
  const Todo = createModels(mongoose).Todo;
  const row = Todo.hydrate({
    id: 'todo-1',
    user: new mongoose.Types.ObjectId(),
    tenantId: 'tenant-1',
    title: 'Prepare report',
    purpose: 'Prepare the source report',
    status: 'pending',
    action: 'resume_work',
    source: { kind: 'work', reference: 'work-order:wo-1', instruction: 'Prepare the report' },
    work: { groupId: 'group-1', workOrderId: 'wo-1' },
    wakeMode: 'time',
    timezone: 'Asia/Singapore',
    nextWakeAt: new Date('2026-10-18T01:00:00.000Z'),
    deadlineAt: new Date('2026-10-19T01:00:00.000Z'),
    waitingFor: 'external event',
    contextRefs: ['private-context-1'],
    agentId: 'agent-1',
    lastResult: 'internal execution result',
    createdAt: new Date('2026-10-17T01:00:00.000Z'),
    updatedAt: new Date('2026-10-17T01:00:00.000Z'),
    __v: 4,
  });

  it('projects only the strict To-Do response fields', () => {
    const item = serializeTodo({ ...row.toObject(), revision: row.__v });

    expect(todoItemResponseSchema.parse(item)).toEqual(item);
    expect(Object.keys(item).sort()).toEqual([
      'id',
      'nextWakeAt',
      'purpose',
      'revision',
      'source',
      'status',
      'timezone',
      'title',
      'work',
    ]);
    expect(Object.keys(item.source).sort()).toEqual(['instruction', 'kind', 'reference']);
    expect(Object.keys(item.work ?? {}).sort()).toEqual(['groupId', 'workOrderId']);
    expect(item).not.toHaveProperty('user');
    expect(item).not.toHaveProperty('tenantId');
    expect(item).not.toHaveProperty('action');
    expect(item).not.toHaveProperty('lastResult');
    expect(item).not.toHaveProperty('contextRefs');
  });

  it('fails serialization when a persisted item violates the strict contract', () => {
    const invalidRow = Todo.hydrate({ ...row.toObject(), status: 'unknown' });

    expect(() => serializeTodo({ ...invalidRow.toObject(), revision: invalidRow.__v })).toThrow();
  });
});
