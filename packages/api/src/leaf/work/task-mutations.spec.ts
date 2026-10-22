import type { AuthContext } from '../foundation/types';
import { LeafTaskMutationService } from './task-mutations';

const owner: AuthContext = {
  tenantId: 'tenant',
  riverUserId: 'river-user',
  leafUserId: '42',
  sessionId: 'session',
};
const success = (sourceTool: string) => ({
  sourceTool,
  groupId: '764',
  observedAt: new Date().toISOString(),
  result: { content: [{ type: 'text' as const, text: '{"ok":true,"updated_rows":1}' }] },
});

test('updates a task only after the Group permission scope is checked', async () => {
  const createScope = jest.fn().mockResolvedValue(undefined);
  const call = jest.fn().mockResolvedValue(success('update_ai_task'));
  const service = new LeafTaskMutationService({ call }, { createScope });

  await expect(
    service.updateTask(owner, '764', '17', { status: 'inprogress', description: 'Started' }),
  ).resolves.toEqual({ submitted: true, sourceTool: 'update_ai_task', snapshotRefreshed: false });
  expect(createScope).toHaveBeenCalledWith(owner, {
    type: 'single',
    groupIds: ['764'],
    permission: { moduleCode: 'MODULE__PMS', capability: 'execute' },
  });
  expect(call).toHaveBeenCalledWith(
    'leaf_pms_update_ai_task',
    {
      groupId: '764',
      arguments: { ai_tasks_id: '17', status: 'inprogress', description: 'Started' },
    },
    owner,
  );
});

test('passes the parent task context for the remote Subtask ownership preflight', async () => {
  const call = jest.fn().mockResolvedValue(success('update_ai_subtask'));
  const service = new LeafTaskMutationService({ call }, { createScope: jest.fn() });

  await expect(
    service.updateSubtask(owner, '764', '17', '21', { status: 'completed' }),
  ).resolves.toEqual({
    submitted: true,
    sourceTool: 'update_ai_subtask',
    snapshotRefreshed: false,
  });
  expect(call).toHaveBeenCalledWith(
    'leaf_pms_update_ai_subtask',
    {
      groupId: '764',
      arguments: { ai_subtasks_id: '21', parent_ai_tasks_id: '17', status: 'completed' },
    },
    owner,
  );
});

test('does not report success when PMS does not confirm a changed row', async () => {
  const call = jest.fn().mockResolvedValue({
    sourceTool: 'update_ai_task',
    groupId: '764',
    observedAt: new Date().toISOString(),
    result: { content: [{ type: 'text' as const, text: '{"ok":true,"updated_rows":0}' }] },
  });
  const service = new LeafTaskMutationService({ call }, { createScope: jest.fn() });

  await expect(
    service.updateTask(owner, '764', '17', { status: 'completed' }),
  ).rejects.toMatchObject({
    code: 'LEAF_TASK_WRITE_OUTCOME_UNKNOWN',
  });
});
