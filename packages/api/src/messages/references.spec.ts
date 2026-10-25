import { workReferenceOutput } from './references';

const reference = {
  kind: 'subtask',
  groupId: '764',
  id: 9512,
  taskId: 2124,
  sourceId: 'system:subtask:2124:9512',
  label: 'Contact the contractor',
};
const result = (
  references: Array<Omit<typeof reference, 'taskId'> & { taskId?: number }> = [reference],
) => ({
  success: true,
  data: {
    scope: 'authorized_group_system_captures',
    groupId: '764',
    rows: [{ description: 'Long detail'.repeat(4000) }],
    selectableReferences: references,
  },
});

test('preserves exact source references but excludes large rows', () => {
  const output = workReferenceOutput('leaf_query_local_work_sql', JSON.stringify(result()));
  expect(JSON.parse(output!)).toEqual({
    success: true,
    data: {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      selectableReferences: [reference],
    },
  });
  expect(output).not.toContain('Long detail');
});

test.each([
  { ...reference, groupId: '765' },
  { ...reference, taskId: undefined },
  { ...reference, id: 0 },
  { ...reference, sourceId: 'unverified' },
  { ...reference, label: '' },
])('rejects invalid or cross-group metadata: %j', (invalid) => {
  expect(
    workReferenceOutput('leaf_query_local_work_sql', JSON.stringify(result([invalid]))),
  ).toBeUndefined();
});

test('rejects unknown tools, failed queries and excessive reference sets', () => {
  expect(workReferenceOutput('other_tool', JSON.stringify(result()))).toBeUndefined();
  expect(
    workReferenceOutput(
      'leaf_query_local_work_sql',
      JSON.stringify({ ...result(), success: false }),
    ),
  ).toBeUndefined();
  expect(
    workReferenceOutput(
      'leaf_query_local_work_sql',
      JSON.stringify(result(Array(101).fill(reference))),
    ),
  ).toBeUndefined();
  expect(workReferenceOutput('leaf_query_local_work_sql', '{broken')).toBeUndefined();
});

test('retains exact metadata from the historical clipping format without rebuilding rows', () => {
  const marker = '\n\n… [truncated: 4000 chars exceeded 2000 limit] …\n\n';
  let output = JSON.stringify(result()).replace(
    /"rows":\[.*\],"selectableReferences":/,
    `"rows":[{"description":"head${marker}tail"}],"selectableReferences":`,
  );
  output = output.replace('head', 'h'.repeat(2000 - output.length + 4));
  expect(output).toHaveLength(2000);
  expect(() => JSON.parse(output)).toThrow();
  expect(JSON.parse(workReferenceOutput('leaf_query_local_work_sql', output)!)).toMatchObject({
    data: { selectableReferences: [reference] },
  });
});
