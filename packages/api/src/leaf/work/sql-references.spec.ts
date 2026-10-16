import { selectableWorkSqlReferences } from './sql-references';
import type { WorkSqlRow } from './system-sync';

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
