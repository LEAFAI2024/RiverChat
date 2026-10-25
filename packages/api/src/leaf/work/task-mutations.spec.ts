import { hasPermission } from '../foundation/permissions';
import { harness, owner } from './task-mutations.helper';

test('real remote Task update follows fresh actor/Group validation and exact ownership preflight', async () => {
  const h = harness();
  expect(hasPermission(h.access, { moduleCode: 'MODULE__PMS', capability: 'execute' })).toBe(false);
  await expect(h.service.updateTask(owner, '764', '17', { status: 'inprogress' })).resolves.toEqual(
    { submitted: true, sourceTool: 'update_ai_task', snapshotRefreshed: true },
  );
  expect(h.createScope.mock.calls[0][1].permission.capability).toBe('read');
  expect(h.refresh).toHaveBeenCalledWith(owner, 'high-risk', expect.any(String));
  expect(h.sent.map((item) => item.name)).toEqual(['get_ai_task_details', 'update_ai_task']);
  expect(h.refreshSnapshot).toHaveBeenCalledWith(owner, '764', '17');
});

test('Subtask update verifies the parent relationship and refreshes only that parent Task', async () => {
  const h = harness();
  await expect(
    h.service.updateSubtask(owner, '764', '17', '21', { status: 'completed' }),
  ).resolves.toMatchObject({
    submitted: true,
    sourceTool: 'update_ai_subtask',
    snapshotRefreshed: true,
  });
  expect(h.sent[0].arguments).toMatchObject({ ai_tasks_id: '17', id_group: 764 });
  expect(h.sent[1].arguments).toMatchObject({ ai_subtasks_id: '21', status: 'completed' });
  expect(h.sent[1].arguments).not.toHaveProperty('parent_ai_tasks_id');
  expect(h.refreshSnapshot).toHaveBeenCalledWith(owner, '764', '17');
});

test.each(['CACHED', 'REVOKED', 'STALE'] as const)(
  'refuses %s Group state without a source mutation',
  async (state) => {
    const h = harness();
    h.group.state = state;
    await expect(
      h.service.updateTask(owner, '764', '17', { status: 'completed' }),
    ).rejects.toMatchObject({ code: 'LEAF_TASK_AUTH_REFRESH_FAILED' });
    expect(h.sent).toEqual([]);
  },
);

test('refuses changed actor and changed permission version', async () => {
  const h = harness();
  h.context.mockResolvedValue({ ...owner, leafUserId: '43' });
  await expect(
    h.service.updateTask(owner, '764', '17', { status: 'completed' }),
  ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  h.context.mockResolvedValue(owner);
  h.group.snapshot!.version = 'v2';
  await expect(
    h.service.updateTask(owner, '764', '17', { status: 'completed' }),
  ).rejects.toMatchObject({ code: 'LEAF_TASK_AUTH_REFRESH_FAILED' });
  expect(h.sent).toEqual([]);
});

test('refuses online submit denial, wrong Group ownership and wrong Subtask parent', async () => {
  const h = harness();
  h.access.packages[0].modules[0].actions.disabled = 'submit';
  await expect(
    h.service.updateTask(owner, '764', '17', { status: 'completed' }),
  ).rejects.toMatchObject({ code: 'LEAF_AUTHORIZATION_FAILED' });
  expect(h.sent).toEqual([]);
  h.access.packages[0].modules[0].actions.disabled = '';
  h.setSourceGroup(765);
  await expect(
    h.service.updateTask(owner, '764', '17', { status: 'completed' }),
  ).rejects.toMatchObject({ code: 'MCP_RESOURCE_SCOPE_NOT_VERIFIED' });
  h.setSourceGroup(764);
  await expect(
    h.service.updateSubtask(owner, '764', '17', '22', { status: 'completed' }),
  ).rejects.toMatchObject({ code: 'MCP_RESOURCE_SCOPE_NOT_VERIFIED' });
  expect(h.sent.every((item) => item.name === 'get_ai_task_details')).toBe(true);
});

test.each(['task', 'subtask'] as const)(
  'refuses %s write when the refreshed snapshot removes PMS access',
  async (kind) => {
    const h = harness();
    // Initial read authorization sees PMS; revocation arrives during the refresh.
    h.refresh.mockImplementationOnce(async () => {
      h.access.packages[0].modules = [];
      return {
        success: true,
        requestId: 'revocation-fixture',
        reason: 'high-risk',
        groups: [{ groupId: '764', success: true, version: 'v1' }],
      };
    });
    const operation =
      kind === 'task'
        ? h.service.updateTask(owner, '764', '17', { status: 'completed' })
        : h.service.updateSubtask(owner, '764', '17', '21', { status: 'completed' });
    await expect(operation).rejects.toMatchObject({ code: 'LEAF_AUTHORIZATION_FAILED' });
    expect(h.createScope).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
    expect(h.refreshSnapshot).not.toHaveBeenCalled();
  },
);

test.each(['{"ok":true,"updated_rows":0}', '{"ok":false,"updated_rows":1}', '{broken'])(
  'does not invent write success for %s',
  async (source) => {
    const h = harness();
    h.setResult(source);
    await expect(
      h.service.updateTask(owner, '764', '17', { status: 'completed' }),
    ).rejects.toMatchObject({ code: 'LEAF_TASK_WRITE_OUTCOME_UNKNOWN' });
    expect(h.refreshSnapshot).not.toHaveBeenCalled();
  },
);

test('reports a snapshot refresh failure separately from a confirmed PMS write without resending', async () => {
  const h = harness();
  h.refreshSnapshot.mockRejectedValue(new Error('synthetic database failure'));
  await expect(h.service.updateTask(owner, '764', '17', { status: 'completed' })).resolves.toEqual({
    submitted: true,
    sourceTool: 'update_ai_task',
    snapshotRefreshed: false,
    snapshotRefreshError: 'TASK_SNAPSHOT_REFRESH_FAILED',
  });
  expect(h.sent.filter((item) => item.name === 'update_ai_task')).toHaveLength(1);
});

test('rejects invalid fields and IDs before refreshing or accessing PMS', async () => {
  const h = harness();
  await expect(
    h.service.updateTask(owner, '764', '17', { photo_url: 'https://invalid.example/photo' }),
  ).rejects.toMatchObject({ code: 'INVALID_TASK_UPDATE' });
  await expect(
    h.service.updateSubtask(owner, '764', '17', '0', { status: 'completed' }),
  ).rejects.toMatchObject({ code: 'INVALID_WORK_ID' });
  expect(h.refresh).not.toHaveBeenCalled();
  expect(h.sent).toEqual([]);
});
