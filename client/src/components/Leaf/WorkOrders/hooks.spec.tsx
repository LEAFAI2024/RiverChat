import { dataService } from 'librechat-data-provider';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  useWorkOrderList,
  useWorkOrderDetail,
  useWorkOrderSubmit,
  useWorkOrderCategories,
  useWorkOrderUsers,
  useWorkOrderAssignees,
  useWorkOrderAssign,
} from '~/data-provider/Leaf/workorders';

let mockCurrent = true;
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('../../../../../packages/data-provider/src/workorders'),
  MutationKeys: { submitWorkOrder: 'submitWorkOrder' },
  QueryKeys: {
    workOrders: 'workOrders',
    leafWorkOrder: 'leafWorkOrder',
    leafWorkTasks: 'leafWorkTasks',
  },
  dataService: {
    getWorkOrders: jest.fn(),
    getWorkOrderDetail: jest.fn(),
    createWorkOrder: jest.fn(),
    updateWorkOrder: jest.fn(),
    getWorkOrderCategories: jest.fn(),
    getWorkOrderUsers: jest.fn(),
    getWorkOrderAssignees: jest.fn(),
    assignWorkOrderAssignees: jest.fn(),
  },
}));
const order = {
  id: 1164,
  groupId: '764',
  title: 'Inspection',
  status: 'pending',
  priority: 'medium',
  createdBy: 'System',
};
const response = {
  groupId: '764',
  sourceReadAt: '2026-10-07T09:00:00Z',
  completeness: 'source_limited' as const,
  limit: 5000,
  orders: [order],
};
const list = jest.mocked(dataService.getWorkOrders);
const detail = jest.mocked(dataService.getWorkOrderDetail);
const submit = jest.mocked(dataService.updateWorkOrder);

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}
beforeEach(() => {
  mockCurrent = true;
  jest.clearAllMocks();
});

it('rejects cross-Group records rather than leaking them into the list', async () => {
  list.mockResolvedValue({ ...response, orders: [{ ...order, groupId: '9' }] });
  const { result } = renderHook(() => useWorkOrderList('owner', '764'), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(list).toHaveBeenCalledTimes(1);
});
it('rejects duplicate IDs rather than inventing a returned count', async () => {
  list.mockResolvedValue({ ...response, orders: [order, order] });
  const { result } = renderHook(() => useWorkOrderList('owner', '764'), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
});
it('rejects a response that arrives after the session is retired', async () => {
  list.mockImplementation(async () => {
    mockCurrent = false;
    return response;
  });
  const { result } = renderHook(() => useWorkOrderList('owner', '764'), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});
it('requires the exact requested ID in the detail response', async () => {
  detail.mockResolvedValue({
    groupId: '764',
    sourceReadAt: response.sourceReadAt,
    order: { ...order, id: 1160 },
  });
  const { result } = renderHook(() => useWorkOrderDetail('owner', '764', 1164), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
});
it('rejects unconfirmed writes without retrying or invalidating successful-read caches', async () => {
  submit.mockResolvedValue({ submitted: true, sourceMessage: ' ' });
  const options = setup();
  const invalidate = jest.spyOn(options.client, 'invalidateQueries');
  const { result } = renderHook(() => useWorkOrderSubmit('owner', '764', 1164), options);
  await act(async () => {
    await expect(
      result.current.mutateAsync({ operation: 'update', input: { title: 'New' } }),
    ).rejects.toThrow('WORK_ORDER_SUBMISSION_UNCONFIRMED');
  });
  expect(submit).toHaveBeenCalledTimes(1);
  expect(invalidate).not.toHaveBeenCalled();
});
it('invalidates linked Task and Work Order data only after a confirmed write', async () => {
  submit.mockResolvedValue({ submitted: true, sourceMessage: 'Updated', workOrderId: 1164 });
  const options = setup();
  const invalidate = jest.spyOn(options.client, 'invalidateQueries');
  const { result } = renderHook(() => useWorkOrderSubmit('owner', '764', 1164), options);
  await act(async () => {
    await result.current.mutateAsync({ operation: 'update', input: { title: 'New' } });
  });
  expect(invalidate).toHaveBeenCalledWith(['workOrders', 'owner', '764']);
  expect(invalidate).toHaveBeenCalledWith(['leafWorkOrder', 'owner', '764']);
  expect(invalidate).toHaveBeenCalledWith(['leafWorkTasks', 'owner', '764']);
});

const metadata = {
  groupId: '764',
  sourceReadAt: response.sourceReadAt,
  categories: [
    {
      id: 12,
      groupId: '0',
      name: 'Maintenance',
      subcategories: [{ id: 21, mainCategoryId: 12, groupId: '764', name: 'Lighting' }],
    },
  ],
};

it('accepts verified global categories and scoped subcategories', async () => {
  jest.mocked(dataService.getWorkOrderCategories).mockResolvedValue(metadata);
  const { result } = renderHook(() => useWorkOrderCategories('owner', '764'), setup());
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.categories[0].subcategories[0].name).toBe('Lighting');
});

it.each([
  { ...metadata, groupId: '9' },
  { ...metadata, categories: [metadata.categories[0], metadata.categories[0]] },
  { ...metadata, categories: [{ ...metadata.categories[0], groupId: '9' }] },
  {
    ...metadata,
    categories: [
      {
        ...metadata.categories[0],
        subcategories: [{ ...metadata.categories[0].subcategories[0], mainCategoryId: 999 }],
      },
    ],
  },
])('rejects mismatched or duplicate options without retrying', async (value) => {
  jest.mocked(dataService.getWorkOrderCategories).mockResolvedValue(value);
  const { result } = renderHook(() => useWorkOrderCategories('owner', '764'), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(dataService.getWorkOrderCategories).toHaveBeenCalledTimes(1);
});

it('rejects duplicate user options independently of category permissions', async () => {
  const user = { id: 5, name: 'Technician', roles: [] };
  jest.mocked(dataService.getWorkOrderUsers).mockResolvedValue({
    groupId: '764',
    sourceReadAt: response.sourceReadAt,
    users: [user, user],
    completeness: 'source_limited',
    limit: 200,
  });
  const { result } = renderHook(() => useWorkOrderUsers('owner', '764'), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(dataService.getWorkOrderCategories).not.toHaveBeenCalled();
});

it('keeps source assignment rows unmapped and rejects the wrong Work Order ID', async () => {
  jest.mocked(dataService.getWorkOrderAssignees).mockResolvedValue({
    groupId: '764',
    workOrderId: 1160,
    sourceReadAt: response.sourceReadAt,
    assignees: [],
  });
  const { result } = renderHook(() => useWorkOrderAssignees('owner', '764', 1164), setup());
  await waitFor(() => expect(result.current.isError).toBe(true));
});

it('rejects duplicate assignee selections before sending a write', async () => {
  const { result } = renderHook(() => useWorkOrderAssign('owner', '764', 1164), setup());
  await act(async () => {
    await expect(result.current.mutateAsync({ user_ids: [5, 5], mode: 'append' })).rejects.toThrow(
      'WORK_ORDER_INVALID_INPUT',
    );
  });
  expect(dataService.assignWorkOrderAssignees).not.toHaveBeenCalled();
});

it('does not retry or invalidate when assignment acknowledgement is for a different order', async () => {
  jest.mocked(dataService.assignWorkOrderAssignees).mockResolvedValue({
    submitted: true,
    sourceMessage: 'Assigned',
    workOrderId: 1160,
  });
  const options = setup();
  const invalidate = jest.spyOn(options.client, 'invalidateQueries');
  const { result } = renderHook(() => useWorkOrderAssign('owner', '764', 1164), options);
  await act(async () => {
    await expect(result.current.mutateAsync({ user_ids: [5], mode: 'append' })).rejects.toThrow(
      'WORK_ORDER_SUBMISSION_UNCONFIRMED',
    );
  });
  expect(dataService.assignWorkOrderAssignees).toHaveBeenCalledTimes(1);
  expect(invalidate).not.toHaveBeenCalled();
});

it('rejects an assignment response arriving after account retirement', async () => {
  jest.mocked(dataService.assignWorkOrderAssignees).mockImplementation(async () => {
    mockCurrent = false;
    return { submitted: true, sourceMessage: 'Assigned', workOrderId: 1164 };
  });
  const { result } = renderHook(() => useWorkOrderAssign('owner', '764', 1164), setup());
  await act(async () => {
    await expect(result.current.mutateAsync({ user_ids: [5], mode: 'append' })).rejects.toThrow(
      'LEAF_CACHE_LOCKED',
    );
  });
});
