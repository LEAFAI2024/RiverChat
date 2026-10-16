import { fireEvent, render, screen, within } from '@testing-library/react';
import type { LeafWorkTask } from 'librechat-data-provider';
import { MemoryRouter } from 'react-router-dom';
import TaskDetail from './TaskDetail';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, values?: Record<string, string | number>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
}));

const task: LeafWorkTask = {
  capture_id: 'capture-1',
  group_id: '764',
  task_id: 2061,
  name: 'Repair',
  status: 'Open',
  house_id: null,
  complaint_id: null,
  task_payload: {
    ai_tasks_id: 2061,
    id_group: 764,
    name: 'Repair',
    description: '<script>alert(1)</script>',
    status: 'pending',
    priority: 'medium',
    assigned_admin: null,
    expected_completion: null,
    rui_index: 156,
    sop_reference: ['SOP-2.3'],
    nested: { source_content: 'Original <b>text</b>' },
    unknown_task_extension: 'Preserve me',
  },
  source_payload: {
    assigned_admin: { id_user: 27, name: 'Admin' },
    ai_tasks: { description: 'Full source', source_only_extension: 'Nested source value' },
    ai_subtasks: [{ ai_subtasks_id: 12, id_work_order: 1142 }],
    unknown_source_extension: 'Original response value',
  },
  source_tool: 'get_ai_task_details',
  source_read_at: '2026-09-30T00:00:00Z',
  captured_at: '2026-09-30T00:00:01Z',
  completeness: 'bounded_exact_id',
  payload_integrity: 'verified',
  subtask_count: 1,
  subtasks_may_be_truncated: false,
  subtasks: [
    {
      subtask_id: 12,
      work_order_id: 1142,
      source_order: 0,
      payload: { action: 'Inspect', remarks: 'Roof' },
    },
  ],
};

function renderTaskDetail(taskToRender: LeafWorkTask = task, canReadWorkOrders = true) {
  return render(
    <MemoryRouter>
      <TaskDetail task={taskToRender} canReadWorkOrders={canReadWorkOrders} />
    </MemoryRouter>,
  );
}

test('groups only source-present fields and displays their exact provenance paths', () => {
  renderTaskDetail();

  const core = screen.getByRole('region', { name: 'com_ui_leaf_tasks_overview_core' });
  const assignment = screen.getByRole('region', {
    name: 'com_ui_leaf_tasks_overview_assignment',
  });
  const workflow = screen.getByRole('region', {
    name: 'com_ui_leaf_tasks_overview_workflow',
  });

  expect(within(core).getByText('name')).toBeTruthy();
  expect(within(core).getByText('Repair')).toBeTruthy();
  expect(within(core).getByText('status')).toBeTruthy();
  expect(within(core).getByText('pending')).toBeTruthy();
  expect(within(core).getByText('com_ui_leaf_tasks_source_path:task_payload.status')).toBeTruthy();
  expect(within(assignment).getAllByText('assigned_admin')).toHaveLength(2);
  expect(within(assignment).getAllByText('com_ui_leaf_tasks_source_null')).toHaveLength(2);
  expect(
    within(assignment).getByText('com_ui_leaf_tasks_source_path:task_payload.assigned_admin'),
  ).toBeTruthy();
  expect(
    within(assignment).getByText('com_ui_leaf_tasks_source_path:source_payload.assigned_admin'),
  ).toBeTruthy();
  expect(within(workflow).getByText('rui_index')).toBeTruthy();
  expect(within(workflow).getByText('156')).toBeTruthy();
  expect(within(workflow).getByText('sop_reference')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_payload_integrity_verified')).toBeTruthy();
  expect(screen.queryByText('Open')).toBeNull();
});

test('does not invent values for missing fields and preserves explicit null source values', () => {
  renderTaskDetail({
    ...task,
    status: null,
    task_payload: { assigned_admin: null },
    source_payload: null,
    subtasks: [],
  });

  const assignment = screen.getByRole('region', {
    name: 'com_ui_leaf_tasks_overview_assignment',
  });
  expect(within(assignment).getByText('assigned_admin')).toBeTruthy();
  expect(within(assignment).getByText('com_ui_leaf_tasks_source_null')).toBeTruthy();
  expect(within(assignment).queryByText('end_date')).toBeNull();
  expect(within(assignment).queryByText('expected_completion')).toBeNull();
  expect(screen.queryByText('com_ui_leaf_tasks_overview_core')).toBeNull();
  expect(screen.queryByText('Open')).toBeNull();
});

test('shows source-only values without filling absent Task payload fields', () => {
  renderTaskDetail({
    ...task,
    task_payload: {},
    source_payload: {
      assigned_admin: { id_user: 27, name: 'Source-only assignee' },
      ai_tasks: { first_response_due_at: '2026-10-01 09:00:00' },
    },
    subtasks: [],
  });

  const assignment = screen.getByRole('region', {
    name: 'com_ui_leaf_tasks_overview_assignment',
  });
  expect(within(assignment).getByText('assigned_admin')).toBeTruthy();
  expect(within(assignment).getByText('Source-only assignee')).toBeTruthy();
  expect(
    within(assignment).getByText('com_ui_leaf_tasks_source_path:source_payload.assigned_admin'),
  ).toBeTruthy();
  expect(within(assignment).getByText('first_response_due_at')).toBeTruthy();
  expect(
    within(assignment).getByText(
      'com_ui_leaf_tasks_source_path:source_payload.ai_tasks.first_response_due_at',
    ),
  ).toBeTruthy();
  expect(screen.queryByText('pending')).toBeNull();
});

test('renders source strings as escaped text and preserves unknown and nested raw fields', () => {
  const { container } = renderTaskDetail();
  expect(screen.getAllByText('<script>alert(1)</script>')).toHaveLength(2);
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText('com_ui_leaf_tasks_source_path:task_payload.description')).toBeTruthy();

  fireEvent.click(screen.getByText('com_ui_leaf_tasks_full_source'));
  expect(screen.getByText('unknown_task_extension')).toBeTruthy();
  expect(screen.getByText('Preserve me')).toBeTruthy();
  expect(screen.getByText('unknown_source_extension')).toBeTruthy();
  expect(screen.getByText('Original response value')).toBeTruthy();
  expect(screen.getByText('source_only_extension')).toBeTruthy();
  expect(screen.getByText('Nested source value')).toBeTruthy();
  expect(screen.getByText('ai_subtasks_id')).toBeTruthy();
  expect(screen.getByText('id_work_order')).toBeTruthy();
});

test('preserves the available Task payload and provenance when a legacy source response is absent', () => {
  renderTaskDetail({
    ...task,
    completeness: 'legacy_incomplete_source',
    payload_integrity: 'unverified_legacy',
    source_payload: null,
    task_payload: { description: 'Captured Task payload remains available' },
    subtasks: [],
  });

  expect(screen.getByText('com_ui_leaf_work_legacy')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_payload_integrity_unverified_legacy')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_tasks_full_source')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_tasks_overview_core')).toBeTruthy();
  fireEvent.click(screen.getByText('com_ui_leaf_tasks_full_source'));
  expect(screen.getAllByText('Captured Task payload remains available')).toHaveLength(2);
  expect(screen.getByText('com_ui_leaf_tasks_source_payload_unavailable')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_tasks_no_captured_subtasks')).toBeTruthy();
});

test('shows an explicit empty state when captured Subtasks have no Work Order references', () => {
  renderTaskDetail({
    ...task,
    subtasks: [{ ...task.subtasks[0], work_order_id: null }],
  });

  expect(screen.getByRole('region', { name: 'com_ui_leaf_tasks_work_orders' })).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_order_references_only')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_order_no_references')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
});

test('links positive Work Order references with Group and originating Task scope', () => {
  renderTaskDetail({ ...task, group_id: '764 / Hillcrest' });

  const links = screen.getAllByRole('link', {
    name: 'com_ui_leaf_work_order_reference_link:1142',
  });
  expect(links).toHaveLength(2);
  expect(links[0].getAttribute('href')).toBe(
    '/tasks/764%20%2F%20Hillcrest/work-orders/1142?task=2061',
  );
  expect(links[1].getAttribute('href')).toBe(
    '/tasks/764%20%2F%20Hillcrest/work-orders/1142?task=2061',
  );
});

test('hides Work Order references when the user has no Work Order read access', () => {
  renderTaskDetail(task, false);
  expect(screen.queryByRole('region', { name: 'com_ui_leaf_tasks_work_orders' })).toBeNull();
  expect(
    screen.queryByRole('link', { name: 'com_ui_leaf_work_order_reference_link:1142' }),
  ).toBeNull();
  expect(screen.queryByText('id_work_order')).toBeNull();
  expect(screen.queryByText('1142')).toBeNull();
});

test('groups shared Work Order references and lists linked Subtask IDs and counts', () => {
  renderTaskDetail({
    ...task,
    subtasks: [
      { subtask_id: 12, work_order_id: 1142, source_order: 0, payload: {} },
      { subtask_id: 13, work_order_id: 1142, source_order: 1, payload: {} },
      { subtask_id: 14, work_order_id: 1190, source_order: 2, payload: {} },
    ],
  });

  expect(screen.getByText('com_ui_leaf_work_order_subtasks:2,#12, #13')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_order_subtasks:1,#14')).toBeTruthy();
  expect(screen.getAllByText('com_ui_leaf_work_order_references_only')).toHaveLength(1);
});

test('does not turn a zero Work Order source value into a link or confirmed reference', () => {
  renderTaskDetail({
    ...task,
    subtasks: [{ ...task.subtasks[0], work_order_id: 0 }],
  });

  expect(screen.getByText('com_ui_leaf_work_order_zero_unresolved:#12')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText('com_ui_leaf_work_order_reference_link:0')).toBeNull();
});

it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  'does not treat an invalid Work Order ID (%s) as a reference',
  (workOrderId) => {
    renderTaskDetail({
      ...task,
      subtasks: [{ ...task.subtasks[0], work_order_id: workOrderId }],
    });

    expect(screen.queryByRole('link')).toBeNull();
    expect(
      screen.getByText(`com_ui_leaf_work_order_invalid_reference:12,${workOrderId}`),
    ).toBeTruthy();
    expect(screen.queryByText('com_ui_leaf_work_order_no_references')).toBeNull();
  },
);

test('marks Work Order reference relationships partial when captured Subtasks may be truncated', () => {
  renderTaskDetail({ ...task, subtasks_may_be_truncated: true });

  expect(screen.getByText('com_ui_leaf_work_subtasks_partial')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_order_links_partial')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_order_subtasks:1,#12')).toBeTruthy();
});
