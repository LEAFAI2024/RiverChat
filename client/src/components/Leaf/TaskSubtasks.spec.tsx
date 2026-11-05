import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { LeafWorkTask } from 'librechat-data-provider';
import TaskSubtasks from './TaskSubtasks';

jest.mock('./TaskEditor', () => ({
  __esModule: true,
  default: ({ subtaskId }: { subtaskId?: number }) => (
    <button type="button" data-testid={`edit-entry-${subtaskId ?? 'task'}`} />
  ),
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, values?: Record<string, string | number>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
}));

const task: LeafWorkTask = {
  capture_id: 'fixture-capture',
  group_id: '764',
  task_id: 2061,
  name: 'Repair',
  status: 'pending',
  house_id: null,
  complaint_id: null,
  task_payload: { description: 'Inspect the leak' },
  source_payload: null,
  source_tool: 'get_ai_task_details',
  source_read_at: '2026-10-08T00:00:00Z',
  captured_at: '2026-10-08T00:00:01Z',
  completeness: 'bounded_exact_id',
  subtask_count: 2,
  subtasks_may_be_truncated: false,
  subtasks: [
    {
      subtask_id: 12,
      work_order_id: 1142,
      source_order: 0,
      payload: { action: 'Inspect', status: 'pending', remarks: 'Roof', id_work_order: 1142 },
    },
    {
      subtask_id: 13,
      work_order_id: null,
      source_order: 1,
      payload: { action: 'Repair', remarks: 'Second step' },
    },
  ],
};

function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  );
}

function setup(search = '', data = task, canReadWorkOrders = true) {
  return render(
    <MemoryRouter initialEntries={[`/tasks/764/2061${search}`]}>
      <TaskSubtasks task={data} canReadWorkOrders={canReadWorkOrders} />
      <Location />
    </MemoryRouter>,
  );
}

test('Task landing lists Subtasks without rendering their full payloads', () => {
  setup('?chat=source-chat');
  expect(screen.getByTestId('edit-entry-task')).toBeVisible();
  expect(screen.getByTestId('edit-entry-12')).toBeVisible();
  expect(screen.getByTestId('edit-entry-13')).toBeVisible();
  expect(screen.getByRole('heading', { level: 2 })).toHaveClass('break-words');
  expect(screen.getByRole('link', { name: 'com_ui_leaf_work_subtask_id:12' })).toHaveAttribute(
    'href',
    '/tasks/764/2061?chat=source-chat&subtask=12',
  );
  expect(screen.getByRole('link', { name: 'com_ui_leaf_work_subtask_id:12' })).toHaveClass(
    'text-link',
    'underline',
  );
  expect(screen.getByRole('link', { name: 'com_ui_leaf_tasks_open_details' })).toHaveAttribute(
    'href',
    '/tasks/764/2061?chat=source-chat&view=details',
  );
  expect(screen.getByText('Inspect the leak')).toBeVisible();
  expect(screen.queryByText('Roof')).toBeNull();
});

test('hides Work Order references when the user has no Work Order read access', () => {
  setup('?subtask=12', task, false);
  expect(
    screen.queryByRole('link', { name: 'com_ui_leaf_work_order_reference_link:1142' }),
  ).toBeNull();
  expect(screen.queryByText('id_work_order')).toBeNull();
  expect(screen.queryByText('1142')).toBeNull();
});

test('long Task title and status use wrapping styles', () => {
  setup('', {
    ...task,
    name: 'Repair'.repeat(40),
    status: 'pending'.repeat(40),
  });
  expect(screen.getByRole('heading', { level: 2 })).toHaveClass('break-words');
  expect(screen.getByText('pending'.repeat(40))).toHaveClass('break-words');
});

test('selects only the exact Subtask and returns to its parent list preserving chat', () => {
  setup('?chat=source-chat');
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_work_subtask_id:12' }));
  fireEvent.click(screen.getByText('com_ui_leaf_tasks_more_source_fields'));
  expect(screen.getByText('Roof')).toBeVisible();
  expect(screen.queryByText('Second step')).toBeNull();
  expect(
    screen.getByRole('link', { name: 'com_ui_leaf_work_order_reference_link:1142' }),
  ).toHaveAttribute('href', '/work-orders/764/1142?task=2061&subtask=12');
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_tasks_back_subtasks' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/tasks/764/2061?chat=source-chat');
  expect(screen.getByRole('link', { name: 'com_ui_leaf_work_subtask_id:13' })).toBeVisible();
});

test.each(['999', '012', 'bad'])('unknown or noncanonical Subtask %s is not substituted', (id) => {
  setup(`?subtask=${id}`);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_tasks_subtask_unavailable');
  expect(screen.queryByText('Roof')).toBeNull();
});

test('empty capture remains explicitly captured-data scoped, including truncation', () => {
  setup('', { ...task, subtasks: [], subtasks_may_be_truncated: true });
  expect(screen.getByText('com_ui_leaf_tasks_no_captured_subtasks')).toBeVisible();
  expect(screen.getByText('com_ui_leaf_work_subtasks_partial')).toHaveAttribute('role', 'status');
});

test('list labels and links the exact Work Order inside its owning Subtask row', () => {
  setup();
  const inspectRow = screen
    .getByRole('link', { name: 'com_ui_leaf_work_subtask_id:12' })
    .closest('li')!;
  const repairRow = screen
    .getByRole('link', { name: 'com_ui_leaf_work_subtask_id:13' })
    .closest('li')!;
  expect(
    within(inspectRow).getByRole('link', { name: 'com_ui_leaf_work_order_reference_link:1142' }),
  ).toHaveAttribute('href', '/work-orders/764/1142?task=2061&subtask=12');
  expect(within(repairRow).getByText('com_ui_leaf_tasks_subtask_no_work_order')).toBeVisible();
  expect(
    within(repairRow).queryByRole('link', { name: /com_ui_leaf_work_order_reference_link/ }),
  ).toBeNull();
});

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  'invalid Work Order reference %s is unresolved in list and detail',
  (workOrderId) => {
    const data = { ...task, subtasks: [{ ...task.subtasks[0], work_order_id: workOrderId }] };
    const view = setup('', data);
    expect(screen.getByText('com_ui_leaf_tasks_subtask_work_order_unresolved')).toBeVisible();
    expect(
      screen.queryByRole('link', { name: /com_ui_leaf_work_order_reference_link/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_work_subtask_id:12' }));
    expect(screen.getByText('com_ui_leaf_tasks_subtask_work_order_unresolved')).toBeVisible();
    expect(
      screen.queryByRole('link', { name: /com_ui_leaf_work_order_reference_link/ }),
    ).toBeNull();
    view.unmount();
  },
);

test('two Subtasks can display the same source Work Order without losing either relationship', () => {
  setup('', {
    ...task,
    subtasks: task.subtasks.map((entry) => ({ ...entry, work_order_id: 1142 })),
  });
  expect(
    screen.getAllByRole('link', { name: 'com_ui_leaf_work_order_reference_link:1142' }),
  ).toHaveLength(2);
});
