import { LeafWorkClient } from './client';

const live = process.env.LEAF_WORK_LIVE_TEST === '1' ? describe : describe.skip;

/** Read-only contract probe. No LEAF writes and no database writes. */
live('official LEAF exact-ID work detail', () => {
  test('Task 2061 returns the documented Group and linked Subtasks', async () => {
    const client = new LeafWorkClient('https://kpidashboard.leaf.com.my/pms/mcp/ai-tools');
    const result = await client.getTask('764', 2061);
    expect(result.task).toMatchObject({ ai_tasks_id: 2061, id_group: 764 });
    expect(result.sourcePayload).toHaveProperty('assigned_admin');
    expect(Array.isArray(result.subtasks)).toBe(true);
  });
});
