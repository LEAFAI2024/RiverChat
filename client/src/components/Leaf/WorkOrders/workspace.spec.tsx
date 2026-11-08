import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { dataService, PermissionTypes, Permissions, QueryKeys } from 'librechat-data-provider';
import type { WorkOrderRecord, TMessage } from 'librechat-data-provider';
import WorkOrders, {
  OrdersList,
  WorkOrderForm,
  OrderDetail,
  LegacyWorkOrderRedirect,
} from './index';
import { WorkSelectionProvider } from '~/components/Chat/Selection/context';
import { workDraftMessage } from '../../../../test/workDraft';
jest.mock('./CreateHandoff', () => () => null);

function RouteLocation() {
  const location = useLocation();
  return <output data-testid="route-location">{`${location.pathname}${location.search}`}</output>;
}

test.each([
  ['/tasks/764/work-orders/1326?task=2184', '/work-orders/764/1326?task=2184'],
  [
    '/tasks/764/work-orders/1326?task=2184&subtask=9646',
    '/work-orders/764/1326?task=2184&subtask=9646',
  ],
  ['/tasks/764/work-orders/1326?task=0', '/work-orders/764/1326'],
  ['/tasks/764/work-orders/not-an-id?task=2184', '/tasks'],
])('redirects legacy Work Order route %s to %s', (initialPath, expectedPath) => {
  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route
          path="/tasks/:groupId/work-orders/:workOrderId"
          element={<LegacyWorkOrderRedirect />}
        />
        <Route path="*" element={<RouteLocation />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByTestId('route-location')).toHaveTextContent(expectedPath);
});

let mockActionPermissions: Partial<Record<Permissions, boolean>>;
let mockTaskPermissions: Partial<Record<Permissions, boolean>>;
const mockAccess = jest.fn(
  ({ permission, permissionType }: { permission: Permissions; permissionType: PermissionTypes }) =>
    (permissionType === PermissionTypes.LEAF_TASKS ? mockTaskPermissions : mockActionPermissions)[
      permission
    ] === true,
);
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: (input: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockAccess(input),
}));

jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/OriginalDialog'),
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  ...jest.requireActual('../../../../../packages/client/src/components/Table'),
  ...jest.requireActual('../../../../../packages/client/src/components/Checkbox'),
}));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ isAuthenticated: true, user: { id: 'owner', provider: 'leaf' } }),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, options?: { name?: string }) =>
    key === 'com_ui_wo_status_actor' && options?.name ? `${key}:${options.name}` : key,
}));
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: (accountId: string) => {
    if (accountId !== 'owner') throw new Error('LEAF_LIFECYCLE_OWNER_MISSING');
    return { accountId, context: { data: undefined, locked: false, isLoading: true } };
  },
}));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => true,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('../../../../../packages/data-provider/src/workdraft'),
  ContentTypes: { TEXT: 'text', TOOL_CALL: 'tool_call' },
  ...jest.requireActual('../../../../../packages/data-provider/src/permissions'),
  ...jest.requireActual('../../../../../packages/data-provider/src/workorders'),
  MutationKeys: { submitWorkOrder: 'submitWorkOrder' },
  QueryKeys: {
    workOrders: 'workOrders',
    leafWorkOrder: 'leafWorkOrder',
    leafWorkTasks: 'leafWorkTasks',
    leafWorkOrderReferences: 'leafWorkOrderReferences',
    leafSystemWorkOrderTasks: 'leafSystemWorkOrderTasks',
  },
  dataService: {
    createWorkOrder: jest.fn(),
    updateWorkOrder: jest.fn(),
    getWorkOrders: jest.fn(),
    searchWorkOrders: jest.fn(),
    getWorkOrderCategories: jest.fn(),
    getWorkOrderUsers: jest.fn(),
    getWorkOrderAssignees: jest.fn(),
    assignWorkOrderAssignees: jest.fn(),
    getWorkOrderDetail: jest.fn(),
    getLeafWorkOrderReferences: jest.fn(),
    getLeafSystemWorkOrderTasks: jest.fn(),
  },
}));

const order: WorkOrderRecord = {
  id: 1164,
  groupId: '764',
  title: 'Site inspection',
  status: 'pending',
  priority: 'medium',
  createdBy: 'System',
};

it('shows source-backed asset, location, and area values in the shared edit form', () => {
  setup({ ...order, assetId: 24, locationId: 51, scope: 'Block A' });

  const section = screen.getByRole('region', { name: 'com_ui_wo_location_section' });
  expect(within(section).getByLabelText('com_ui_wo_asset_id')).toHaveValue('24');
  expect(within(section).getByLabelText('com_ui_wo_location_id')).toHaveValue('51');
  expect(within(section).getByLabelText('com_ui_wo_area_scope')).toHaveValue('Block A');
  expect(within(section).getByText('com_ui_wo_location_draft_only')).toBeVisible();
});

it('keeps missing asset, location, and area values blank instead of inventing source data', () => {
  setup(order);

  const section = screen.getByRole('region', { name: 'com_ui_wo_location_section' });
  expect(within(section).getByLabelText('com_ui_wo_asset_id')).toHaveValue('');
  expect(within(section).getByLabelText('com_ui_wo_location_id')).toHaveValue('');
  expect(within(section).getByLabelText('com_ui_wo_area_scope')).toHaveValue('');
  expect(within(section).getByText('com_ui_wo_location_draft_only')).toBeVisible();
});
const create = jest.mocked(dataService.createWorkOrder);
const update = jest.mocked(dataService.updateWorkOrder);
const list = jest.mocked(dataService.getWorkOrders);
const searchOrders = jest.mocked(dataService.searchWorkOrders);
const categories = jest.mocked(dataService.getWorkOrderCategories);
const users = jest.mocked(dataService.getWorkOrderUsers);
const assignees = jest.mocked(dataService.getWorkOrderAssignees);
const assign = jest.mocked(dataService.assignWorkOrderAssignees);
const detail = jest.mocked(dataService.getWorkOrderDetail);
const references = jest.mocked(dataService.getLeafWorkOrderReferences);
const systemOrderTasks = jest.mocked(dataService.getLeafSystemWorkOrderTasks);
const source = { groupId: '764', sourceReadAt: '2026-10-07T09:00:00Z' };
const categoryOptions = [
  {
    id: 12,
    groupId: '764',
    name: 'Maintenance',
    subcategories: [{ id: 31, mainCategoryId: 12, groupId: '764', name: 'Lighting' }],
  },
  { id: 15, groupId: '0', name: 'Administration', subcategories: [] },
];
const userOptions = [
  { id: 7, name: 'Alice', email: 'alice@example.invalid', roles: [{ id: 1, name: 'Technician' }] },
  { id: 9, name: 'Bob', email: 'bob@example.invalid', roles: [] },
];

async function choose(label: string, name: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name }));
}

function setup(
  record?: WorkOrderRecord,
  showList = false,
  showDetail = false,
  readOnly = false,
  permitWriteAttempt = false,
  messages: TMessage[] = [],
  queryClient?: QueryClient,
) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      logger: { log: console.log, warn: console.warn, error: jest.fn() },
    });
  let content = (
    <WorkOrderForm
      accountId="owner"
      groupId="764"
      order={record}
      readOnly={readOnly}
      permitWriteAttempt={permitWriteAttempt}
    />
  );
  if (showList) content = <OrdersList accountId="owner" groupId="764" />;
  if (showDetail) content = <OrderDetail accountId="owner" groupId="764" id={1164} />;
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WorkSelectionProvider messages={messages} draftMessageId={messages.at(-1)?.messageId}>
          {content}
        </WorkSelectionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    ...view,
    client,
    rerenderForm: () =>
      view.rerender(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <WorkSelectionProvider messages={messages} draftMessageId={messages.at(-1)?.messageId}>
              <WorkOrderForm accountId="owner" groupId="764" order={record} />
            </WorkSelectionProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      ),
  };
}

beforeEach(() => {
  mockActionPermissions = { CREATE: true, UPDATE: true };
  mockTaskPermissions = { USE: true, READ: true };
  create.mockReset();
  update.mockReset();
  list.mockReset();
  searchOrders.mockReset().mockResolvedValue({
    groupId: '764',
    query: '',
    assignment: 'mine',
    status: '',
    priority: '',
    direction: 'descending',
    assignmentCompleteness: 'complete',
    scope: 'authorized_group_system_captures',
    completeness: 'captured_work_orders',
    sourceCompleteness: 'complete',
    syncStatus: { lastAttemptStatus: 'completed', lastAttemptAt: null, lastCompletedAt: null },
    orders: [{ ...order, kind: 'work_order', sourceReadAt: source.sourceReadAt }],
    page: { limit: 25, offset: 0, total: 1, hasMore: false, snapshotToken: 'a'.repeat(64) },
  });
  categories.mockReset().mockResolvedValue({ ...source, categories: categoryOptions });
  users.mockReset().mockResolvedValue({
    ...source,
    users: userOptions,
    completeness: 'source_limited',
    limit: 200,
  });
  assignees
    .mockReset()
    .mockImplementation(async (_group, id) => ({ ...source, workOrderId: id, assignees: [] }));
  assign.mockReset();
  detail.mockReset();
  references
    .mockReset()
    .mockImplementation(async (groupId, workOrderId, offset = 0, limit = 25) => ({
      completeness: 'bounded_captured_references',
      linkedContent: { workOrders: 'references_only', houses: 'id_only', complaints: 'id_only' },
      groupId,
      workOrderId,
      page: { unit: 'tasks', offset, limit, total: 0, hasMore: false },
      tasks: [],
    }));
  systemOrderTasks.mockImplementation(async (groupId, workOrderId, limit, offset) => ({
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'complete',
    groupId,
    workOrderId,
    page: { unit: 'tasks', offset, limit, total: 0, hasMore: false },
    tasks: [],
  }));
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.hasPointerCapture = jest.fn();
  Element.prototype.releasePointerCapture = jest.fn();
});

it('keeps Task-linked Work Orders on the shared page and restores the source Subtask selection', () => {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          logger: { log: console.log, warn: console.warn, error: jest.fn() },
        })
      }
    >
      <MemoryRouter initialEntries={['/work-orders/764/1326?task=2184&subtask=9646']}>
        <WorkSelectionProvider messages={[]}>
          <Routes>
            <Route path="/work-orders/:groupId/:workOrderId" element={<WorkOrders />} />
          </Routes>
        </WorkSelectionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByRole('heading', { name: 'com_ui_wo_edit' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'com_ui_wo_back' })).toHaveAttribute(
    'href',
    '/tasks/764/2184?subtask=9646',
  );
});

it('applies a reviewed AI Work Order proposal through the real editor and existing mutation', async () => {
  const target = { kind: 'work_order' as const, groupId: '764', id: 1164 };
  const fields = { content: 'Reader repaired and tested' };
  const messages: TMessage[] = [
    {
      messageId: 'request',
      conversationId: 'chat',
      parentMessageId: null,
      isCreatedByUser: true,
      text: 'Record reader repair',
    },
    workDraftMessage(target, fields),
  ];
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: 1164,
    snapshotRefreshed: true,
  });
  setup(order, false, false, false, false, messages);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
  expect(screen.getByLabelText('com_ui_wo_description')).toHaveValue(fields.content);
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('764', 1164, fields));
});

it('applies an AI progress remark to the PMS Remark field without claiming it was submitted', () => {
  const comment = 'Inspected the lift lobby; replacement part is required.';
  const messages = [
    workDraftMessage({ kind: 'work_order', groupId: '764', id: order.id }, { comment }),
  ];
  setup(order, false, false, false, false, messages);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));

  expect(screen.getByLabelText('com_ui_wo_comment')).toHaveValue(comment);
  expect(screen.getByText('com_ui_wo_remark_not_submitted')).toBeVisible();
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeDisabled();
  expect(update).not.toHaveBeenCalled();
});

it('applies an AI Remark to the remaining Finding after the original first Finding is removed', () => {
  const comment = 'Checked the access panel; follow-up is required.';
  const messages = [
    workDraftMessage({ kind: 'work_order', groupId: '764', id: order.id }, { comment }),
  ];
  setup(order, false, false, false, false, messages);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_add_finding' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'com_ui_wo_remove_finding' })[0]);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));

  expect(screen.getByLabelText('com_ui_wo_comment')).toHaveValue(comment);
  expect(screen.getByText('com_ui_wo_remark_not_submitted')).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});

it('groups work order fields into a details column and a classification sidebar', () => {
  setup(order);

  expect(screen.getByRole('region', { name: 'com_ui_wo_details' })).toHaveClass(
    'lg:col-start-1',
    'lg:row-start-2',
  );
  expect(screen.getByRole('region', { name: 'com_ui_wo_classification' })).toHaveClass(
    'lg:col-start-2',
    'lg:row-start-2',
  );
  expect(screen.getByRole('region', { name: 'com_ui_wo_assignees' })).toHaveClass(
    'lg:col-start-2',
    'lg:row-start-3',
  );
});

it('identifies assignment candidates by name and email instead of numeric user ID', async () => {
  setup(order);
  const checkbox = await screen.findByRole('checkbox', { name: 'Alice' });

  const assigneePanel = screen.getByRole('region', { name: 'com_ui_wo_assignees' });
  expect(assigneePanel).toHaveClass('min-w-0');
  expect(assigneePanel.querySelector('fieldset')).toHaveClass('min-w-0');
  const assigneeTable = assigneePanel.querySelector('table');
  expect(assigneeTable).toHaveClass('table-fixed');
  expect(assigneeTable?.closest('.max-h-64')).toHaveClass('min-w-0', 'max-w-full', 'overflow-auto');

  expect(checkbox).toBeVisible();
  expect(screen.getByText('alice@example.invalid')).toBeVisible();
  expect(screen.queryByRole('columnheader', { name: 'com_ui_wo_id' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_wo_assignee_search'), {
    target: { value: 'bob@example.invalid' },
  });
  expect(screen.getByRole('checkbox', { name: 'Bob' })).toBeVisible();
  expect(screen.queryByRole('checkbox', { name: 'Alice' })).not.toBeInTheDocument();
});

it('renders source-provided operational details read-only', () => {
  setup(
    {
      ...order,
      assetId: 42,
      locationId: 73,
      scope: 'North wing, level 2',
      arrivalTime: '2026-11-04T09:30:00Z',
      deploymentDate: '2026-11-05',
    },
    false,
    false,
    true,
  );

  expect(screen.getByText('com_ui_wo_asset_id').parentElement).toHaveTextContent('42');
  expect(screen.getByText('com_ui_wo_location_id').parentElement).toHaveTextContent('73');
  expect(screen.getByText('com_ui_wo_scope').parentElement).toHaveTextContent(
    'North wing, level 2',
  );
  expect(screen.getByText('com_ui_wo_arrival_time').parentElement).toHaveTextContent(
    '2026-11-04T09:30:00Z',
  );
  expect(screen.getByText('com_ui_wo_deployment_date').parentElement).toHaveTextContent(
    '2026-11-05',
  );
});

it('shows PMS remarks, operational metadata, and returned milestones in the edit page', () => {
  setup({
    ...order,
    assetId: 42,
    locationId: 73,
    scope: 'North wing, level 2',
    comment: 'Technician inspected the ceiling.',
    summary: 'Awaiting contractor follow-up.',
    acknowledgedAt: '2026-11-04T09:30:00Z',
  });

  expect(screen.getByRole('region', { name: 'com_ui_wo_source_details' })).toBeVisible();
  expect(screen.getByLabelText('com_ui_wo_asset_id')).toHaveValue('42');
  expect(screen.getByLabelText('com_ui_wo_location_id')).toHaveValue('73');
  expect(screen.getByLabelText('com_ui_wo_area_scope')).toHaveValue('North wing, level 2');
  expect(screen.getByRole('region', { name: 'com_ui_wo_findings_summary' })).toHaveTextContent(
    'Technician inspected the ceiling.',
  );
  expect(screen.getByRole('region', { name: 'com_ui_wo_findings_summary' })).toHaveTextContent(
    'Awaiting contractor follow-up.',
  );
  expect(screen.getByRole('region', { name: 'com_ui_wo_status_history' })).toHaveTextContent(
    '2026-11-04T09:30:00Z',
  );
});

it('applies an AI schedule to an order with unreturned dates without submitting other fields', async () => {
  const fields = { date: '2026-10-27', due_date: '2026-10-28' };
  const messages = [workDraftMessage({ kind: 'work_order', groupId: '764', id: order.id }, fields)];
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: order.id,
    snapshotRefreshed: true,
  });
  setup(order, false, false, false, false, messages);
  expect(screen.queryByLabelText('com_ui_wo_start')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
  expect(screen.getByLabelText('com_ui_wo_start')).toHaveValue(fields.date);
  expect(screen.getByLabelText('com_ui_wo_due')).toHaveValue(fields.due_date);
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('764', order.id, fields));
});

it('applies only the requested due date and preserves the existing start and description', async () => {
  const messages = [
    workDraftMessage({ kind: 'work_order', groupId: '764', id: order.id }, { due_date: '' }),
  ];
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: order.id,
    snapshotRefreshed: true,
  });
  setup(
    { ...order, date: '2026-10-27', dueDate: '2026-10-28', content: 'Keep this description' },
    false,
    false,
    false,
    false,
    messages,
  );
  expect(screen.queryByText('com_ui_wo_missing_details')).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_leaf_work_draft_clear')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
  expect(screen.getByLabelText('com_ui_wo_start')).toHaveValue('2026-10-27');
  expect(screen.getByLabelText('com_ui_wo_due')).toHaveValue('');
  expect(screen.getByLabelText('com_ui_wo_description')).toHaveValue('Keep this description');
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('764', order.id, { due_date: null }));
});

it('blocks an AI due date earlier than the source start date at submission', async () => {
  const messages = [
    workDraftMessage(
      { kind: 'work_order', groupId: '764', id: order.id },
      { due_date: '2026-10-26' },
    ),
  ];
  setup({ ...order, date: '2026-10-27' }, false, false, false, false, messages);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_wo_validation');
  expect(update).not.toHaveBeenCalled();
});

it.each(['2026-10-27 10:15:00', '2026-10-27T23:15:00-05:00'])(
  'accepts an AI same-day due date against a source timestamp %s without rewriting the start',
  async (date) => {
    const messages = [
      workDraftMessage(
        { kind: 'work_order', groupId: '764', id: order.id },
        { due_date: '2026-10-27' },
      ),
    ];
    update.mockResolvedValue({
      submitted: true,
      sourceMessage: 'Updated',
      workOrderId: order.id,
      snapshotRefreshed: true,
    });
    setup({ ...order, date }, false, false, false, false, messages);
    expect(screen.getByLabelText('com_ui_wo_start')).toHaveValue('2026-10-27');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith('764', order.id, { due_date: '2026-10-27' }),
    );
  },
);

it.each([{}, { CREATE: false, UPDATE: false }])(
  'blocks Work Order creation but allows group-scoped assignment after a Work Order exists %j',
  async (permissions) => {
    mockActionPermissions = permissions;
    setup();
    const title = screen.getByLabelText('com_ui_wo_name');
    expect(title).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_wo_submit' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'com_ui_wo_status' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'com_ui_wo_priority' })).toBeDisabled();
    expect(await screen.findByRole('checkbox', { name: 'Alice' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'com_ui_wo_assignee_mode' })).toBeEnabled();
    fireEvent.submit(title.closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  },
);

it('keeps the Work Order source visible and permits group-scoped assignment for read-only roles', async () => {
  mockActionPermissions = {};
  setup({ ...order, content: 'Recorded inspection', date: '2026-10-07', dueDate: '2026-10-08' });
  const title = screen.getByLabelText('com_ui_wo_name');
  expect(title).toHaveValue(order.title);
  expect(title).toBeDisabled();
  expect(screen.getByLabelText('com_ui_wo_description')).toHaveValue('Recorded inspection');
  expect(screen.getByLabelText('com_ui_wo_start')).toHaveValue('2026-10-07');
  expect(screen.getByLabelText('com_ui_wo_due')).toHaveValue('2026-10-08');
  expect(await screen.findByRole('checkbox', { name: 'Alice' })).toBeEnabled();
  fireEvent.submit(title.closest('form')!);
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  await waitFor(() =>
    expect(assign).toHaveBeenCalledWith('764', order.id, { user_ids: [7], mode: 'append' }),
  );
  expect(mockAccess).toHaveBeenCalledWith({
    permissionType: PermissionTypes.LEAF_WORK_ORDERS,
    permission: Permissions.UPDATE,
  });
});

it('renders source category names read-only without exposing numeric IDs', async () => {
  mockActionPermissions = {};
  const readonlyOrder = {
    ...order,
    content: 'Recorded inspection evidence',
    categoryId: 12,
    subcategoryId: 31,
    date: '2026-10-07',
    dueDate: '2026-10-08',
    entryDate: '2026-10-06',
    comment: 'Technician checked the ceiling; moisture remains.',
    summary: 'Awaiting contractor follow-up.',
    subStatus: 'awaiting_contractor',
    statusLastUpdatedAt: '2026-10-07 09:15:00',
    inProgressAt: '2026-10-06 11:30:00',
    acknowledgedAt: '2026-10-06 10:30:00',
    inProgressByUserId: 7,
    completedAt: '2026-10-08 14:00:00',
    resolvedAt: '2026-10-09 08:00:00',
  };
  setup(readonlyOrder, false, false, true);

  expect(screen.getByRole('article')).toHaveClass('rounded-lg');
  expect(screen.getByText('com_ui_wo_id: 1164')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Site inspection' })).toBeVisible();
  expect(screen.getByText('Recorded inspection evidence')).toBeInTheDocument();
  expect(screen.getByText('2026-10-07')).toBeInTheDocument();
  expect(screen.getByText('2026-10-08')).toBeInTheDocument();
  expect(screen.getAllByText('2026-10-06')).toHaveLength(2);
  expect(screen.getByText('Technician checked the ceiling; moisture remains.')).toBeVisible();
  expect(screen.getByText('Awaiting contractor follow-up.')).toBeVisible();
  expect(screen.getByText('awaiting_contractor')).toBeVisible();
  expect(screen.getAllByText('2026-10-07 09:15:00')).toHaveLength(2);
  const timeline = screen.getByRole('region', { name: 'com_ui_wo_status_history' });
  expect(timeline).toBeVisible();
  const milestones = within(timeline).getAllByRole('listitem');
  expect(milestones).toHaveLength(6);
  expect(milestones.map((item) => item.textContent)).toEqual([
    expect.stringContaining('2026-10-06'),
    expect.stringContaining('2026-10-06 10:30:00'),
    expect.stringContaining('2026-10-06 11:30:00'),
    expect.stringContaining('2026-10-07 09:15:00'),
    expect.stringContaining('2026-10-08 14:00:00'),
    expect.stringContaining('2026-10-09 08:00:00'),
  ]);
  expect(within(timeline).getByText('com_ui_wo_status_timeline_note')).toBeVisible();
  expect(await within(timeline).findByText('com_ui_wo_status_actor:Alice')).toBeVisible();
  expect(await screen.findByText('Maintenance')).toBeInTheDocument();
  expect(screen.getByText('Lighting')).toBeInTheDocument();
  expect(screen.queryByText('12')).not.toBeInTheDocument();
  expect(screen.queryByText('31')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'com_ui_wo_update' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(categories).toHaveBeenCalledWith('764');
  expect(users).toHaveBeenCalledWith('764');
  expect(update).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

it('shows loading and failure states for unresolved Work Order category names', async () => {
  const record = { ...order, categoryId: 12, subcategoryId: 31 };
  categories.mockImplementation(() => new Promise(() => {}));
  setup(record, false, false, true);
  expect(screen.getByText('com_ui_wo_category_loading')).toBeVisible();
  expect(screen.getByText('com_ui_wo_subcategory_loading')).toBeVisible();

  categories.mockRejectedValueOnce(new Error('catalog unavailable'));
  setup(record, false, false, true);
  expect(await screen.findByText('com_ui_wo_category_load_error')).toBeVisible();
  expect(screen.getByText('com_ui_wo_subcategory_load_error')).toBeVisible();
  expect(screen.queryByText('catalog unavailable')).not.toBeInTheDocument();
});

it('does not show cached Work Order category names as current during refresh or after refresh failure', async () => {
  const record = { ...order, categoryId: 12, subcategoryId: 31 };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  client.setQueryData(
    [QueryKeys.workOrders, 'owner', '764', 'categories', 1],
    { ...source, categories: categoryOptions },
    { updatedAt: 0 },
  );
  let rejectRefresh!: (error: Error) => void;
  categories.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        rejectRefresh = reject;
      }),
  );

  setup(record, false, false, true, false, [], client);

  expect(await screen.findByText('com_ui_wo_category_loading')).toBeVisible();
  expect(screen.queryByText('Maintenance')).not.toBeInTheDocument();
  expect(screen.queryByText('Lighting')).not.toBeInTheDocument();

  rejectRefresh(new Error('catalog unavailable'));

  expect(await screen.findByText('com_ui_wo_category_load_error')).toBeVisible();
  expect(screen.getByText('com_ui_wo_subcategory_load_error')).toBeVisible();
  expect(screen.queryByText('Maintenance')).not.toBeInTheDocument();
  expect(screen.queryByText('Lighting')).not.toBeInTheDocument();
});

it('sorts valid status timestamps chronologically and marks invalid values', () => {
  const record = {
    ...order,
    acknowledgedAt: 'not-a-date',
    inProgressAt: '2026-10-06T11:30:00Z',
    completedAt: '2026-10-05T14:00:00Z',
  };
  setup(record, false, false, true);

  const timeline = screen.getByRole('region', { name: 'com_ui_wo_status_history' });
  const milestones = within(timeline).getAllByRole('listitem');
  expect(milestones.map((item) => item.textContent)).toEqual([
    expect.stringContaining('2026-10-05T14:00:00Z'),
    expect.stringContaining('2026-10-06T11:30:00Z'),
    expect.stringContaining('com_ui_work_date_invalid'),
  ]);
  expect(within(timeline).queryByText('not-a-date')).not.toBeInTheDocument();
});

it('keeps Status History visible and explains when PMS returns no events', () => {
  setup(order, false, false, true);

  const timeline = screen.getByRole('region', { name: 'com_ui_wo_status_history' });
  expect(timeline).toBeVisible();
  expect(within(timeline).getByText('com_ui_wo_status_history_empty')).toBeVisible();
  expect(within(timeline).queryByRole('listitem')).not.toBeInTheDocument();
});

it('groups editable Work Order fields into readable detail, description, and schedule sections', () => {
  setup(order);

  expect(screen.getByRole('region', { name: 'com_ui_wo_details' })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'com_ui_wo_description_section' })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'com_ui_wo_schedule' })).toBeInTheDocument();
});

it('allows group-scoped assignments without requiring Work Order UPDATE', async () => {
  mockActionPermissions = { CREATE: true };
  setup(order);
  expect(screen.getByLabelText('com_ui_wo_name')).toBeDisabled();
  expect(await screen.findByRole('checkbox', { name: 'Alice' })).toBeEnabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
});

it('allows UPDATE without requiring CREATE for existing Work Orders', async () => {
  mockActionPermissions = { UPDATE: true };
  setup(order);
  const title = screen.getByLabelText('com_ui_wo_name');
  expect(title).toBeEnabled();
  fireEvent.change(title, { target: { value: 'Updated inspection' } });
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeEnabled();
  expect(await screen.findByRole('checkbox', { name: 'Alice' })).toBeEnabled();
});

it('keeps the chat reference editor available without a client permission gate', () => {
  mockActionPermissions = {};
  setup(order, false, false, false, true);

  const title = screen.getByLabelText('com_ui_wo_name');
  expect(title).toBeEnabled();
  fireEvent.change(title, { target: { value: 'Updated from chat reference panel' } });
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeEnabled();
});

it.each([undefined, order])(
  'blocks submitting an open Work Order after its action permission is revoked %j',
  (record) => {
    const { rerenderForm } = setup(record);
    const title = screen.getByLabelText('com_ui_wo_name');
    fireEvent.change(title, { target: { value: 'Unsaved inspection' } });
    mockActionPermissions = {};
    rerenderForm();
    expect(title).toHaveValue('Unsaved inspection');
    expect(title).toBeDisabled();
    fireEvent.submit(title.closest('form')!);
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  },
);

it('keeps group-scoped assignment available when Work Order UPDATE is absent', async () => {
  const { rerenderForm } = setup(order);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
  mockActionPermissions = { CREATE: true };
  rerenderForm();
  const action = screen.getByRole('button', { name: 'com_ui_wo_assign' });
  expect(action).toBeEnabled();
  fireEvent.click(action);
  await waitFor(() =>
    expect(assign).toHaveBeenCalledWith('764', order.id, { user_ids: [7], mode: 'append' }),
  );
});

it('hides the Work Order create link while preserving read-only list navigation', async () => {
  mockActionPermissions = {};
  list.mockResolvedValue({ ...source, completeness: 'source_limited', limit: 50, orders: [order] });
  setup(undefined, true);
  await screen.findByText(order.title);
  expect(screen.queryByRole('link', { name: 'com_ui_wo_create' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'com_ui_edit' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: order.title })).toHaveClass('text-link', 'underline');
  expect(screen.getByRole('button', { name: 'com_ui_refresh' })).toBeEnabled();
});

it.each([
  [true, {}],
  [false, {}],
  [true, { USE: true, READ: false }],
  [false, { USE: true, READ: false }],
  [true, { USE: false, READ: true }],
  [false, { USE: false, READ: true }],
] as const)(
  'keeps Work Orders readable without mounting TaskLinks (list=%s, permissions=%j)',
  async (showList, permissions) => {
    mockTaskPermissions = permissions;
    list.mockResolvedValue({
      ...source,
      completeness: 'source_limited',
      limit: 50,
      orders: [order],
    });
    searchOrders.mockResolvedValue({
      groupId: '764',
      query: '',
      assignment: 'mine',
      status: '',
      priority: '',
      direction: 'descending',
      assignmentCompleteness: 'complete',
      scope: 'authorized_group_system_captures',
      completeness: 'captured_work_orders',
      sourceCompleteness: 'complete',
      syncStatus: { lastAttemptStatus: 'completed', lastAttemptAt: null, lastCompletedAt: null },
      orders: [{ ...order, kind: 'work_order', sourceReadAt: source.sourceReadAt }],
      page: { limit: 25, offset: 0, total: 1, hasMore: false, snapshotToken: 'a'.repeat(64) },
    });
    detail.mockResolvedValue({ ...source, order });
    setup(order, showList, !showList);
    if (showList) {
      expect(await screen.findByRole('link', { name: order.title })).toBeVisible();
    } else {
      expect(await screen.findByLabelText('com_ui_wo_name')).toHaveValue(order.title);
    }
    expect(references).not.toHaveBeenCalled();
    expect(screen.queryByText('com_ui_wo_task_links_empty')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_wo_task_links_error')).not.toBeInTheDocument();
  },
);

it('submits a new work order without an extra approval screen', async () => {
  create.mockResolvedValue({
    submitted: true,
    sourceMessage: '{"success":true,"id_work_order":1200}',
    workOrderId: 1200,
    snapshotRefreshed: true,
  });
  setup();
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), {
    target: { value: 'Site inspection' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_description'), {
    target: { value: 'Inspect the roof' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('764', {
      title: 'Site inspection',
      content: 'Inspect the roof',
    }),
  );
  expect(await screen.findByText('com_ui_wo_submitted')).toBeVisible();
  expect(screen.queryByText('{"success":true,"id_work_order":1200}')).not.toBeInTheDocument();
  expect(screen.queryByText('Approve')).not.toBeInTheDocument();
});

it('submits the PMS-supported pre-uploaded photo URL and photo remark when creating a work order', async () => {
  create.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Created',
    workOrderId: 1200,
    snapshotRefreshed: true,
  });
  setup();
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), {
    target: { value: 'Photo evidence' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_photo_url'), {
    target: { value: 'https://pms.example.test/evidence/photo.jpg' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_comment'), {
    target: { value: 'Before repair' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('764', {
      title: 'Photo evidence',
      photo_url: 'https://pms.example.test/evidence/photo.jpg',
      photo_remark: 'Before repair',
    }),
  );
});

it('keeps local photo drafts from being mistaken for an uploaded create attachment', async () => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:evidence-preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup();
  const picker = screen.getByLabelText('com_ui_wo_choose_photos');
  Object.defineProperty(picker, 'files', {
    configurable: true,
    value: [new File(['evidence'], 'evidence.jpg', { type: 'image/jpeg' })],
  });
  fireEvent.change(picker);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_wo_evidence_not_supported');
  expect(create).not.toHaveBeenCalled();
});

it('previews and removes an existing-order photo draft without submitting it', async () => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:evidence-preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup(order);
  const picker = screen.getByLabelText('com_ui_wo_choose_photos');
  Object.defineProperty(picker, 'files', {
    configurable: true,
    value: [new File(['evidence'], 'evidence.jpg', { type: 'image/jpeg' })],
  });
  fireEvent.change(picker);

  expect(await screen.findByRole('img', { name: 'evidence.jpg' })).toHaveAttribute(
    'src',
    'blob:evidence-preview',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_remove_photo' }));
  expect(screen.queryByRole('img', { name: 'evidence.jpg' })).not.toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
});

it('blocks an existing Work Order update when its Remark is only a local draft', async () => {
  setup(order);
  fireEvent.change(screen.getByLabelText('com_ui_wo_comment'), {
    target: { value: 'Inspection started' },
  });
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeDisabled();
  expect(screen.getByText('com_ui_wo_remark_not_submitted')).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});

it('does not claim local sync when a legacy API omits the snapshot result', async () => {
  create.mockResolvedValue({ submitted: true, sourceMessage: 'Created', workOrderId: 1200 });
  setup();
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), {
    target: { value: 'Site inspection' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));

  expect(await screen.findByText('com_ui_wo_sync_status_unknown')).toBeVisible();
  expect(screen.queryByText('com_ui_wo_submitted')).not.toBeInTheDocument();
});

it.each(['', '   '])(
  'shows localized validation for an empty or whitespace-only title without submitting (%j)',
  async (title) => {
    setup();
    const input = screen.getByLabelText('com_ui_wo_name');
    expect(input).toHaveAttribute('required');
    expect(input.closest('form')).toHaveAttribute('novalidate');
    fireEvent.change(input, { target: { value: title } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_wo_validation');
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(screen.queryByText('com_ui_wo_submitted')).not.toBeInTheDocument();
  },
);

it('edits the title without sending missing original description or dates', async () => {
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Work order updated successfully.',
    workOrderId: 1164,
    snapshotRefreshed: true,
  });
  setup(order);
  expect(screen.queryByLabelText('com_ui_wo_description')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), {
    target: { value: 'Roof inspection' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith('764', 1164, { title: 'Roof inspection' }),
  );
});

it.each([undefined, 0, 12, 999])(
  'shows a readable category label without rendering an ID or pretending an unknown value is saved (%s)',
  async (categoryId) => {
    setup({ ...order, ...(categoryId === undefined ? {} : { categoryId }) });
    await screen.findByRole('checkbox', { name: 'Alice' });
    expect(categories).toHaveBeenCalledWith('764');
    const category = screen.getByRole('combobox', { name: 'com_ui_wo_category' });
    const subcategory = screen.getByRole('combobox', { name: 'com_ui_wo_subcategory' });
    await waitFor(() =>
      expect(category).toHaveTextContent(
        categoryId === 12 ? 'Maintenance' : 'com_ui_wo_category_unreturned',
      ),
    );
    expect(subcategory).toHaveTextContent('com_ui_wo_select_optional');
    expect(category).not.toHaveTextContent('Administration');
    expect(screen.getByText('com_ui_wo_category_draft_only')).toBeVisible();
    expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeDisabled();
    expect(update).not.toHaveBeenCalled();
  },
);

it('shows the existing Work Order subcategory by name when the source ID matches the Group catalog', async () => {
  setup({ ...order, categoryId: 12, subcategoryId: 31 });
  await screen.findByRole('checkbox', { name: 'Alice' });
  const subcategory = screen.getByRole('combobox', { name: 'com_ui_wo_subcategory' });
  await waitFor(() => expect(subcategory).toHaveTextContent('Lighting'));
  expect(subcategory).not.toHaveTextContent('31');
});

it('keeps edit-only metadata local and submits only a supported Work Order field', async () => {
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: 1164,
    snapshotRefreshed: true,
  });
  setup({ ...order, categoryId: 12, subcategoryId: 31, assetId: 24, locationId: 51 });
  await screen.findByRole('checkbox', { name: 'Alice' });

  await choose('com_ui_wo_category', 'Administration');
  fireEvent.change(screen.getByLabelText('com_ui_wo_asset_id'), { target: { value: '25' } });
  fireEvent.change(screen.getByLabelText('com_ui_wo_location_id'), { target: { value: '52' } });
  fireEvent.change(screen.getByLabelText('com_ui_wo_area_scope'), {
    target: { value: 'Block B' },
  });
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeDisabled();

  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Updated title' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('764', 1164, { title: 'Updated title' }));
  expect(screen.getByText('com_ui_wo_category_draft_only')).toBeVisible();
  expect(screen.getByText('com_ui_wo_location_draft_only')).toBeVisible();
});

it('retains the form and surfaces failed submission without retrying', async () => {
  update.mockRejectedValue(new Error('MCP_WRITE_OUTCOME_UNKNOWN'));
  setup(order);
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), {
    target: { value: 'Retained title' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  expect(await screen.findByText('com_ui_wo_submit_unknown')).toBeVisible();
  expect(screen.getByLabelText('com_ui_wo_name')).toHaveValue('Retained title');
  expect(update).toHaveBeenCalledTimes(1);
});

it('cannot submit twice or change values while an operation is pending', async () => {
  update.mockImplementation(() => new Promise(() => {}));
  setup(order);
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'New title' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await waitFor(() => expect(screen.getByLabelText('com_ui_wo_name')).toBeDisabled());
  expect(screen.getByRole('button', { name: 'com_ui_wo_submitting' })).toBeDisabled();
  expect(update).toHaveBeenCalledTimes(1);
});

it('renders a compact table and searches across all returned pages', async () => {
  list.mockResolvedValue({
    groupId: '764',
    sourceReadAt: '2026-10-07T09:00:00Z',
    completeness: 'source_limited',
    limit: 5000,
    orders: Array.from({ length: 30 }, (_, index) => ({
      ...order,
      id: index + 1,
      title: index === 0 ? 'Roof inspection' : `Work order ${index + 1}`,
    })),
  });
  setup(undefined, true);
  const table = await screen.findByRole('table');
  const scrollGroup = table.closest('[role="group"]');
  expect(scrollGroup).toHaveAttribute('tabindex', '0');
  expect(scrollGroup).toHaveClass('overflow-x-auto');
  expect(screen.getAllByRole('row')).toHaveLength(26);
  expect(screen.queryByText('Roof inspection')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_wo_search'), { target: { value: 'Roof' } });
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.getByRole('link', { name: 'Roof inspection' })).toHaveAttribute(
    'href',
    '/work-orders/764/1',
  );
  expect(screen.getByRole('link', { name: 'com_ui_wo_create' })).toHaveAttribute(
    'href',
    '/work-orders/764/new',
  );
});

it('shows source start and due date/time without using read time for missing dates', async () => {
  list.mockResolvedValue({
    ...source,
    completeness: 'source_limited',
    limit: 50,
    orders: [
      { ...order, date: '2026-10-08 09:30:00', dueDate: '2026-10-09' },
      { ...order, id: 1165 },
    ],
  });
  setup(undefined, true);
  const table = await screen.findByRole('table');
  expect(within(table).getByText('2026-10-08 09:30:00')).toBeVisible();
  expect(within(table).getByText('2026-10-09')).toBeVisible();
  expect(within(table).getByText('com_ui_work_time_missing')).toBeVisible();
  expect(within(table).getAllByText('com_ui_work_date_missing')).toHaveLength(2);
  expect(table).not.toHaveTextContent(source.sourceReadAt);
});

it.each([false, true])(
  'links exact Task and matching Subtasks in list/detail (%s)',
  async (showDetail) => {
    list.mockResolvedValue({
      ...source,
      completeness: 'source_limited',
      limit: 50,
      orders: [order],
    });
    detail.mockResolvedValue({ ...source, order });
    systemOrderTasks.mockResolvedValue({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'not_established',
      groupId: '764',
      workOrderId: 1164,
      page: { unit: 'tasks', offset: 0, limit: 25, total: 1, hasMore: false },
      tasks: [
        {
          scope: 'authorized_group_system_captures',
          sourceCompleteness: 'not_established',
          groupId: '764',
          taskId: 2061,
          sourceReadAt: '2026-10-08T00:00:00Z',
          sourcePayload: {
            ai_tasks: { ai_tasks_id: 2061, name: 'Repair' },
            ai_subtasks: [
              { ai_tasks_id: 2061, ai_subtasks_id: 12, id_work_order: 1164 },
              { ai_tasks_id: 2061, ai_subtasks_id: 13, id_work_order: 1164 },
              { ai_tasks_id: 2061, ai_subtasks_id: 14, id_work_order: 999 },
            ],
          },
        },
      ],
    });
    setup(undefined, !showDetail, showDetail);
    expect(
      await screen.findByRole('link', { name: 'com_ui_leaf_work_task_id: Repair' }),
    ).toHaveAttribute('href', '/tasks/764/2061');
    const links = screen.getAllByRole('link', { name: 'com_ui_leaf_work_subtask_id' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/tasks/764/2061?subtask=12',
      '/tasks/764/2061?subtask=13',
    ]);
    expect(screen.getByText('com_ui_wo_task_links_incomplete')).toBeVisible();
    if (!showDetail)
      expect(
        within(screen.getAllByRole('row')[1]).getAllByRole('link', {
          name: 'com_ui_leaf_work_subtask_id',
        }),
      ).toHaveLength(2);
  },
);

it('keeps orders usable when relation reads fail without claiming no links', async () => {
  list.mockResolvedValue({ ...source, completeness: 'source_limited', limit: 50, orders: [order] });
  systemOrderTasks.mockRejectedValue(new Error('RELATION_READ_FAILED'));
  setup(undefined, true);
  expect(await screen.findByText('com_ui_wo_task_links_error')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Site inspection' })).toBeVisible();
  expect(screen.queryByText('com_ui_wo_task_links_empty_complete')).not.toBeInTheDocument();
});

it('does not present an incomplete Group snapshot as a confirmed empty relationship result', async () => {
  list.mockResolvedValue({ ...source, completeness: 'source_limited', limit: 50, orders: [order] });
  systemOrderTasks.mockResolvedValue({
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'not_established',
    groupId: '764',
    workOrderId: 1164,
    page: { unit: 'tasks', offset: 0, limit: 25, total: 0, hasMore: false },
    tasks: [],
  });
  setup(undefined, true);
  expect(await screen.findByText('com_ui_wo_task_links_incomplete')).toBeVisible();
  expect(screen.queryByText('com_ui_wo_task_links_empty_complete')).not.toBeInTheDocument();
});

it('rejects a relation response for another Group instead of linking it', async () => {
  list.mockResolvedValue({ ...source, completeness: 'source_limited', limit: 50, orders: [order] });
  systemOrderTasks.mockResolvedValue({
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'complete',
    groupId: '9',
    workOrderId: 1164,
    page: { unit: 'tasks', offset: 0, limit: 25, total: 1, hasMore: false },
    tasks: [
      {
        scope: 'authorized_group_system_captures',
        sourceCompleteness: 'complete',
        groupId: '9',
        taskId: 2061,
        sourceReadAt: '2026-10-08T00:00:00Z',
        sourcePayload: {
          ai_tasks: { ai_tasks_id: 2061, name: 'Repair' },
          ai_subtasks: [{ ai_tasks_id: 2061, ai_subtasks_id: 12, id_work_order: 1164 }],
        },
      },
    ],
  });
  setup(undefined, true);
  expect(await screen.findByText('com_ui_wo_task_links_error')).toBeVisible();
  expect(
    screen.queryByRole('link', { name: 'com_ui_leaf_work_task_id: Repair' }),
  ).not.toBeInTheDocument();
});

it('shows a read failure instead of a misleading empty work order count', async () => {
  list.mockRejectedValue(new Error('MCP_FAILURE'));
  setup(undefined, true);
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_wo_read_error');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_wo_empty')).not.toBeInTheDocument();
  expect(list).toHaveBeenCalledTimes(1);
});

it('returns to a valid page when a refresh shrinks the returned dataset', async () => {
  const response = (count: number) => ({
    groupId: '764',
    sourceReadAt: '2026-10-07T09:00:00Z',
    completeness: 'source_limited' as const,
    limit: 5000,
    orders: Array.from({ length: count }, (_, index) => ({
      ...order,
      id: index + 1,
      title: `Work order ${index + 1}`,
    })),
  });
  list.mockResolvedValueOnce(response(30)).mockResolvedValueOnce(response(2));
  setup(undefined, true);
  await screen.findByRole('table');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));
  expect(screen.getAllByRole('row')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_refresh' }));
  await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3));
  expect(screen.getByRole('link', { name: 'Work order 2' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_prev' })).toBeDisabled();
});

it('creates with explicit source classification and clears the child when the parent changes', async () => {
  create.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Created',
    workOrderId: 1200,
    snapshotRefreshed: true,
  });
  setup();
  await waitFor(() =>
    expect(screen.getByRole('combobox', { name: 'com_ui_wo_category' })).toBeEnabled(),
  );
  await choose('com_ui_wo_category', 'Maintenance');
  await choose('com_ui_wo_subcategory', 'Lighting');
  await choose('com_ui_wo_category', 'Administration');
  expect(screen.getByRole('combobox', { name: 'com_ui_wo_subcategory' })).toHaveTextContent(
    'com_ui_wo_select_optional',
  );
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Office' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('764', { title: 'Office', id_category: 15 }),
  );
});

it('submits selected parent and child IDs, then independently assigns the confirmed new ID', async () => {
  create.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Created',
    workOrderId: 1200,
    snapshotRefreshed: true,
  });
  assign.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Assigned',
    workOrderId: 1200,
    snapshotRefreshed: true,
  });
  setup();
  await waitFor(() =>
    expect(screen.getByRole('combobox', { name: 'com_ui_wo_category' })).toBeEnabled(),
  );
  await choose('com_ui_wo_category', 'Maintenance');
  await choose('com_ui_wo_subcategory', 'Lighting');
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Lights' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));
  await screen.findByText('com_ui_wo_submitted');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  await screen.findByText('com_ui_wo_assignment_confirmed');
  expect(create).toHaveBeenCalledWith('764', {
    title: 'Lights',
    id_category: 12,
    sub_id_category: 31,
  });
  expect(assign).toHaveBeenCalledWith('764', 1200, { user_ids: [7], mode: 'append' });
  expect(create).toHaveBeenCalledTimes(1);
});

it('does not claim local sync when a legacy API omits the assignment snapshot result', async () => {
  assign.mockResolvedValue({ submitted: true, sourceMessage: 'Assigned', workOrderId: order.id });
  setup(order);
  await screen.findByRole('checkbox', { name: 'Alice' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));

  expect(await screen.findByText('com_ui_wo_sync_status_unknown')).toBeVisible();
  expect(screen.queryByText('com_ui_wo_assignment_confirmed')).not.toBeInTheDocument();
});

it('searches eligible users immediately without guessing current assignment fields', async () => {
  assignees.mockResolvedValue({
    ...source,
    workOrderId: 1164,
    assignees: [{ id_user: 999, name: 'Unverified person' }],
  });
  setup(order);
  await screen.findByRole('checkbox', { name: 'Alice' });
  expect(await screen.findByText('com_ui_wo_assignees_unmapped')).toBeVisible();
  expect(screen.queryByText('Unverified person')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_wo_assignee_search'), {
    target: { value: 'Technician' },
  });
  expect(screen.getByRole('checkbox', { name: 'Alice' })).not.toBeChecked();
  expect(screen.queryByRole('checkbox', { name: 'Bob' })).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_wo_assignee_scope')).toBeVisible();
  expect(users).toHaveBeenCalledTimes(1);
});

it('keeps a confirmed update separate from a rejected assignment and sends no missing source fields', async () => {
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: 1164,
    snapshotRefreshed: true,
  });
  assign.mockRejectedValue({
    response: { data: { success: false, write_allowed: false, error_code: 'NOT_ALLOWED' } },
  });
  setup(order);
  await screen.findByRole('checkbox', { name: 'Alice' });
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Revised' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_replace');
  expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await screen.findByText('com_ui_wo_submitted');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  await screen.findByText('com_ui_wo_assignment_error');
  expect(screen.getByText('com_ui_wo_submitted')).toBeVisible();
  expect(screen.queryByText('com_ui_wo_assignment_confirmed')).not.toBeInTheDocument();
  expect(update).toHaveBeenCalledWith('764', 1164, { title: 'Revised' });
  expect(assign).toHaveBeenCalledTimes(1);
});

it('locks an unknown assignment outcome without retrying or erasing the draft', async () => {
  assign.mockRejectedValue({
    response: {
      data: {
        success: false,
        write_allowed: false,
        error_code: 'MCP_WRITE_OUTCOME_UNKNOWN',
        writeOutcome: 'unknown',
        retryAllowed: false,
      },
    },
  });
  setup(order);
  await screen.findByRole('checkbox', { name: 'Alice' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  await screen.findByText('com_ui_wo_assignment_unknown');
  expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Alice' })).toBeChecked();
  expect(assign).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});

it('disables assignment while pending and ignores duplicate clicks', async () => {
  assign.mockImplementation(() => new Promise(() => {}));
  setup(order);
  await screen.findByRole('checkbox', { name: 'Alice' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Alice' })).toBeDisabled());
  expect(assign).toHaveBeenCalledTimes(1);
});

it('does not turn failed assignment reads into an empty list or permit replacing it', async () => {
  assignees.mockRejectedValue(new Error('MCP_READ_FAILED'));
  setup(order);
  await screen.findByText('com_ui_wo_assignees_error');
  expect(screen.queryByText('com_ui_wo_assignees_empty')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_replace');
  expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeDisabled();
  expect(assign).not.toHaveBeenCalled();
});

it('allows title-only creation when categories fail but never supplies an invented category', async () => {
  categories.mockRejectedValue(new Error('CATEGORY_READ_FAILED'));
  create.mockResolvedValue({ submitted: true, sourceMessage: 'Created', snapshotRefreshed: false });
  setup();
  await screen.findByText('com_ui_wo_metadata_error');
  expect(await screen.findByRole('checkbox', { name: 'Alice' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Unclassified' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));
  await screen.findByText('com_ui_wo_submitted_sync_pending');
  expect(create).toHaveBeenCalledWith('764', { title: 'Unclassified' });
  expect(screen.getByText('com_ui_wo_assignment_id_required')).toBeVisible();
  expect(screen.getByRole('button', { name: 'com_ui_wo_submit' })).toBeDisabled();
});

it('preserves assignment selection and the update receipt across a detail source refresh', async () => {
  detail.mockResolvedValueOnce({ ...source, order }).mockResolvedValue({
    ...source,
    sourceReadAt: '2026-10-07T09:01:00Z',
    order: { ...order, title: 'Changed title' },
  });
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: 1164,
    snapshotRefreshed: true,
  });
  setup(undefined, false, true);
  await screen.findByRole('checkbox', { name: 'Alice' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Changed title' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));
  await screen.findByText('com_ui_wo_submitted');
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('checkbox', { name: 'Alice' })).toBeChecked();
  expect(screen.getByText('com_ui_wo_submitted')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
});

it('hides cached editable Work Order details after a failed refresh', async () => {
  detail.mockResolvedValueOnce({ ...source, order });
  const { client } = setup(undefined, false, true);
  expect(await screen.findByLabelText('com_ui_wo_name')).toHaveValue(order.title);

  detail.mockRejectedValueOnce(new Error('MCP_READ_FAILED'));
  await client.refetchQueries({ queryKey: ['workOrders', 'owner', '764', 1164] });

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_wo_read_error');
  expect(screen.queryByLabelText('com_ui_wo_name')).not.toBeInTheDocument();
  expect(screen.queryByText(order.title)).not.toBeInTheDocument();
});

it('allows choosing and previewing evidence photos without claiming they were uploaded', async () => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:evidence-preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup(order);

  const picker = screen.getByLabelText('com_ui_wo_choose_photos');
  const files = [
    new File(['evidence'], 'evidence.jpg', { type: 'image/jpeg' }),
    new File(['follow-up'], 'follow-up.png', { type: 'image/png' }),
  ];
  expect(picker).toHaveAttribute('multiple');
  expect(screen.getByLabelText('com_ui_wo_take_photo')).toHaveAttribute('capture', 'environment');
  Object.defineProperty(picker, 'files', { configurable: true, value: files });
  fireEvent.change(picker);

  expect(await screen.findByRole('img', { name: 'evidence.jpg' })).toHaveAttribute(
    'src',
    'blob:evidence-preview',
  );
  expect(screen.getByRole('img', { name: 'follow-up.png' })).toBeVisible();
  expect(screen.getByText('com_ui_wo_photo_draft_only')).toBeVisible();
  const removeButtons = screen.getAllByRole('button', { name: 'com_ui_wo_remove_photo' });
  expect(removeButtons).toHaveLength(2);
  fireEvent.click(removeButtons[0]);
  expect(screen.queryByRole('img', { name: 'evidence.jpg' })).not.toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'follow-up.png' })).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});

it('rejects unsupported and oversized Work Order evidence photos', async () => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((file: File) => `blob:${file.name}`),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup(order);

  const oversized = new File(['small fixture'], 'large.png', { type: 'image/png' });
  Object.defineProperty(oversized, 'size', { configurable: true, value: 15 * 1024 * 1024 + 1 });
  const picker = screen.getByLabelText('com_ui_wo_choose_photos');
  expect(picker).toHaveAttribute('accept', 'image/jpeg,image/png,.jpg,.jpeg,.png');
  Object.defineProperty(picker, 'files', {
    configurable: true,
    value: [
      new File(['valid'], 'valid.jpg', { type: 'image/jpeg' }),
      new File(['invalid'], 'unsupported.gif', { type: 'image/gif' }),
      oversized,
    ],
  });
  fireEvent.change(picker);

  expect(await screen.findByRole('img', { name: 'valid.jpg' })).toBeVisible();
  expect(screen.queryByRole('img', { name: 'unsupported.gif' })).not.toBeInTheDocument();
  expect(screen.queryByRole('img', { name: 'large.png' })).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_photo_invalid');
  expect(update).not.toHaveBeenCalled();
});

it('keeps an unsupported Remark draft from triggering an empty Work Order update', async () => {
  setup(order);
  fireEvent.change(screen.getByLabelText('com_ui_wo_comment'), {
    target: { value: 'Inspection started' },
  });
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeDisabled();
  expect(update).not.toHaveBeenCalled();
});

it('submits supported fields while retaining an unsupported Remark draft', async () => {
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: order.id,
    snapshotRefreshed: true,
  });
  setup(order);
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'New title' } });
  fireEvent.change(screen.getByLabelText('com_ui_wo_comment'), {
    target: { value: 'Inspection started' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));

  await waitFor(() => expect(update).toHaveBeenCalledWith('764', order.id, { title: 'New title' }));
  expect(screen.getByLabelText('com_ui_wo_comment')).toHaveValue('Inspection started');
  expect(await screen.findByText('com_ui_wo_submitted')).toBeVisible();
  expect(screen.getByText('com_ui_wo_remark_not_submitted')).toBeVisible();
  expect(screen.getByRole('button', { name: 'com_ui_wo_update' })).toBeDisabled();
});

it('allows multiple Findings / Summary drafts while submitting supported fields only', async () => {
  update.mockResolvedValue({
    submitted: true,
    sourceMessage: 'Updated',
    workOrderId: order.id,
    snapshotRefreshed: true,
  });
  setup(order);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_add_finding' }));

  const summaries = screen.getAllByLabelText('com_ui_wo_summary');
  expect(summaries).toHaveLength(2);
  fireEvent.change(summaries[1], { target: { value: 'Inspected the ceiling light' } });
  fireEvent.change(screen.getByLabelText('com_ui_wo_name'), { target: { value: 'Updated title' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_update' }));

  await waitFor(() =>
    expect(update).toHaveBeenCalledWith('764', order.id, { title: 'Updated title' }),
  );
  expect(summaries[1]).toHaveValue('Inspected the ceiling light');
  expect(await screen.findByText('com_ui_wo_submitted')).toBeVisible();
  expect(screen.getByText('com_ui_wo_remark_not_submitted')).toBeVisible();
});

it('shows multiple Findings / Summary entries when creating a Work Order', async () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_add_finding' }));

  expect(screen.getAllByLabelText('com_ui_wo_summary')).toHaveLength(2);
  expect(screen.getAllByLabelText('com_ui_wo_comment')).toHaveLength(2);
});

it('blocks a new Work Order submission with an unsupported Findings / Summary draft', async () => {
  setup();
  fireEvent.change(screen.getByLabelText('com_ui_wo_summary'), {
    target: { value: 'Inspection findings' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_submit' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_wo_evidence_not_supported');
  expect(create).not.toHaveBeenCalled();
});

it('keeps category selection available when eligible-user retrieval fails', async () => {
  users.mockRejectedValue(new Error('USER_READ_FAILED'));
  setup();
  await screen.findByText('com_ui_wo_metadata_error');
  await choose('com_ui_wo_category', 'Maintenance');
  expect(screen.getByRole('combobox', { name: 'com_ui_wo_category' })).toHaveTextContent(
    'Maintenance',
  );
  expect(screen.getByLabelText('com_ui_wo_assignee_search')).toBeDisabled();
  expect(screen.queryByText('com_ui_wo_assignee_empty')).not.toBeInTheDocument();
});

it('blocks malformed mutation confirmation rather than claiming an assignment was successful', async () => {
  assign.mockResolvedValue({ submitted: true, sourceMessage: 'Assigned', workOrderId: 9000 });
  setup(order);
  await screen.findByRole('checkbox', { name: 'Alice' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
  await choose('com_ui_wo_assignee_mode', 'com_ui_wo_assignee_append');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_wo_assign' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_assign' }));
  await screen.findByText('com_ui_wo_assignment_unknown');
  expect(screen.queryByText('com_ui_wo_assignment_confirmed')).not.toBeInTheDocument();
  expect(assign).toHaveBeenCalledTimes(1);
});
