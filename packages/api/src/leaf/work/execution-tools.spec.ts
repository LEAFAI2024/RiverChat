import {
  bindLeafExecutionTools,
  createLeafExecutionUsageSources,
  resolveLeafExecutionTools,
  resolveLeafExecutionUsageSources,
} from './execution-tools';
import { createLeafWorkAssistantTools } from './assistant-tools';

it('executes only requested tools owned by the authenticated primary agent and request', async () => {
  const response = {};
  const invoke = jest.fn().mockResolvedValue({ rows: [{ task_id: 1902 }] });
  bindLeafExecutionTools(response, 'primary', createLeafWorkAssistantTools(invoke, 200_000));
  expect(resolveLeafExecutionTools({}, 'leaf', 'primary', ['leaf_query_local_work_sql'])).toEqual(
    [],
  );
  expect(
    resolveLeafExecutionTools(response, 'local', 'primary', ['leaf_query_local_work_sql']),
  ).toEqual([]);
  expect(
    resolveLeafExecutionTools(response, 'leaf', 'child', ['leaf_query_local_work_sql']),
  ).toEqual([]);
  expect(resolveLeafExecutionTools(response, 'leaf', 'primary', ['unknown'])).toEqual([]);
  const tools = resolveLeafExecutionTools(response, 'leaf', 'primary', [
    'leaf_query_local_work_sql',
  ]);
  expect(tools).toHaveLength(1);
  const request = { groupId: '764', sources: ['tasks'], sql: 'SELECT * FROM tasks' };
  await tools[0].invoke(request);
  expect(invoke).toHaveBeenCalledWith(request);
});

it('keeps usage sources request-owned and resolves them only for matching executed tools', () => {
  const response = {};
  const usageSources = createLeafExecutionUsageSources([
    ['leaf_query_local_work_sql', { moduleCode: 'tasks', actionCode: 'task_related_turn' }],
    ['leaf_sop_read_file', { moduleCode: 'wiki', actionCode: 'wiki_related_turn' }],
  ]);
  bindLeafExecutionTools(response, 'primary', [], usageSources);
  expect(
    resolveLeafExecutionUsageSources(response, 'leaf', 'primary', [
      'leaf_query_local_work_sql',
      'not_registered',
    ]),
  ).toEqual([
    {
      toolName: 'leaf_query_local_work_sql',
      moduleCode: 'tasks',
      actionCode: 'task_related_turn',
    },
  ]);
  expect(
    resolveLeafExecutionUsageSources(response, 'local', 'primary', ['leaf_query_local_work_sql']),
  ).toEqual([]);
  expect(
    resolveLeafExecutionUsageSources(response, 'leaf', 'other', ['leaf_query_local_work_sql']),
  ).toEqual([]);
});
