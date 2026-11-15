import type { WorkSqlRow } from './system-sync';
import { selectableWorkSqlReferences } from './sql-references';

const snapshot: WorkSqlRow[] = [
  {
    source: 'tasks',
    id: 2032,
    groupId: '764',
    entryDate: '2026-10-01',
    title: 'Work Permit Application - A-4-2',
    status: 'pending',
    sourceReadAt: '2026-10-16T00:00:00Z',
    sourceJson: JSON.stringify({
      ai_tasks: { ai_tasks_id: 2032 },
      ai_subtasks: [{ ai_subtasks_id: 9344, ai_tasks_id: 2032, action: 'Check details' }],
    }),
  },
  {
    source: 'work_orders',
    id: 1110,
    groupId: '764',
    entryDate: '2026-10-01',
    title: 'Site inspection at Unit A-4-2',
    status: 'pending',
    sourceReadAt: '2026-10-16T00:00:00Z',
    sourceJson: JSON.stringify({ item: { id_work_order: 1110 } }),
  },
];

test('only offers explicit IDs present in the authorized Group snapshot', () => {
  expect(
    selectableWorkSqlReferences(
      [
        { leaf_ref_kind: 'task', leaf_ref_id: 2032 },
        { leaf_ref_kind: 'subtask', leaf_ref_id: 9344, leaf_ref_task_id: 2032 },
        { leaf_ref_kind: 'work_order', leaf_ref_id: 1110 },
        { leaf_ref_kind: 'task', leaf_ref_id: 2032 },
        { leaf_ref_kind: 'task', leaf_ref_id: 9999 },
        { leaf_ref_kind: 'subtask', leaf_ref_id: 9344, leaf_ref_task_id: 9999 },
        { leaf_ref_kind: 'task', leaf_ref_id: '2032' },
        { id: 2032, title: 'Unannotated row' },
      ],
      snapshot,
      '764',
    ),
  ).toMatchObject([
    { kind: 'task', id: 2032, groupId: '764' },
    { kind: 'subtask', id: 9344, taskId: 2032, groupId: '764' },
    { kind: 'work_order', id: 1110, groupId: '764' },
  ]);
  expect(
    selectableWorkSqlReferences([{ leaf_ref_kind: 'task', leaf_ref_id: 2032 }], snapshot, '765'),
  ).toEqual([]);
});

test('keeps same-numbered subtasks distinct by their parent Task identity', () => {
  const duplicateSubtaskId: WorkSqlRow = {
    source: 'tasks',
    id: 2033,
    groupId: '764',
    entryDate: '2026-10-02',
    title: 'Another task',
    status: 'pending',
    sourceReadAt: '2026-10-16T00:00:00Z',
    sourceJson: JSON.stringify({
      ai_tasks: { ai_tasks_id: 2033 },
      ai_subtasks: [{ ai_subtasks_id: 9344, ai_tasks_id: 2033, action: 'Review details' }],
    }),
  };

  expect(
    selectableWorkSqlReferences(
      [
        { leaf_ref_kind: 'subtask', leaf_ref_id: 9344, leaf_ref_task_id: 2032 },
        { leaf_ref_kind: 'subtask', leaf_ref_id: 9344, leaf_ref_task_id: 2033 },
      ],
      [...snapshot, duplicateSubtaskId],
      '764',
    ),
  ).toMatchObject([
    { kind: 'subtask', id: 9344, taskId: 2032, sourceId: 'system:subtask:2032:9344' },
    { kind: 'subtask', id: 9344, taskId: 2033, sourceId: 'system:subtask:2033:9344' },
  ]);
});

test('includes a returned Work Order only when both records confirm the relationship', () => {
  const linkedTask: WorkSqlRow = {
    ...snapshot[0],
    sourceJson: JSON.stringify({
      ai_tasks: { ai_tasks_id: 2032 },
      ai_subtasks: [{ ai_subtasks_id: 9344, ai_tasks_id: 2032, id_work_order: 1110 }],
    }),
  };
  const linkedOrder: WorkSqlRow = {
    ...snapshot[1],
    sourceJson: JSON.stringify({ item: { id_work_order: 1110, ai_subtasks_id: 9344 } }),
  };
  const row = {
    leaf_ref_kind: 'subtask',
    leaf_ref_id: 9344,
    leaf_ref_task_id: 2032,
    work_order_id: 1110,
  };
  expect(selectableWorkSqlReferences([row], [linkedTask, linkedOrder], '764')).toMatchObject([
    { kind: 'subtask', id: 9344 },
    { kind: 'work_order', id: 1110 },
  ]);
  expect(selectableWorkSqlReferences([row], [linkedTask, snapshot[1]], '764')).toHaveLength(1);
  expect(
    selectableWorkSqlReferences(
      [{ ...row, work_order_id: 1111 }],
      [linkedTask, linkedOrder],
      '764',
    ),
  ).toHaveLength(1);
  expect(
    selectableWorkSqlReferences([row], [linkedTask, { ...linkedOrder, groupId: '765' }], '764'),
  ).toHaveLength(1);
});

test('rejects ambiguous and malformed source records for related links', () => {
  const child = { ai_subtasks_id: 9344, ai_tasks_id: 2032, id_work_order: 1110 };
  const taskRow = { ...snapshot[0], sourceJson: JSON.stringify({ ai_subtasks: [child] }) };
  const orderRow = {
    ...snapshot[1],
    sourceJson: JSON.stringify({ item: { id_work_order: 1110, ai_subtasks_id: 9344 } }),
  };
  const row = {
    leaf_ref_kind: 'subtask',
    leaf_ref_id: 9344,
    leaf_ref_task_id: 2032,
    work_order_id: 1110,
  };
  expect(selectableWorkSqlReferences([row], [taskRow, orderRow, orderRow], '764')).toHaveLength(1);
  expect(selectableWorkSqlReferences([row], [taskRow, taskRow, orderRow], '764')).toEqual([]);
  expect(
    selectableWorkSqlReferences([row], [{ ...taskRow, sourceJson: '{' }, orderRow], '764'),
  ).toEqual([]);
  expect(
    selectableWorkSqlReferences(
      [row],
      [{ ...taskRow, sourceJson: JSON.stringify({ ai_subtasks: [child, child] }) }, orderRow],
      '764',
    ),
  ).toEqual([]);
  expect(
    selectableWorkSqlReferences([row], [taskRow, { ...orderRow, sourceJson: '{' }], '764'),
  ).toHaveLength(1);
  expect(
    selectableWorkSqlReferences(
      [row],
      [
        taskRow,
        {
          ...orderRow,
          sourceJson: JSON.stringify({ item: { id_work_order: 1111, ai_subtasks_id: 9344 } }),
        },
      ],
      '764',
    ),
  ).toHaveLength(1);
});

test('does not exceed the reference limit when adding related orders', () => {
  const subtasks = Array.from({ length: 100 }, (_, index) => ({
    ai_subtasks_id: 1000 + index,
    ai_tasks_id: 2032,
    id_work_order: index === 0 ? 1110 : null,
  }));
  const taskRow = {
    ...snapshot[0],
    sourceJson: JSON.stringify({ ai_tasks: { ai_tasks_id: 2032 }, ai_subtasks: subtasks }),
  };
  const orderRow = {
    ...snapshot[1],
    sourceJson: JSON.stringify({ item: { id_work_order: 1110, ai_subtasks_id: 1000 } }),
  };
  const rows = subtasks.map((subtask) => ({
    leaf_ref_kind: 'subtask',
    leaf_ref_id: subtask.ai_subtasks_id,
    leaf_ref_task_id: 2032,
    work_order_id: subtask.id_work_order,
  }));
  const references = selectableWorkSqlReferences(rows, [taskRow, orderRow], '764');
  expect(references).toHaveLength(100);
  expect(references.every((reference) => reference.kind === 'subtask')).toBe(true);
});
