import { renderHook, waitFor } from '@testing-library/react';
import { dataService, request } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  useAdministrativeHandoffAccess,
  useAdministrativeHandoffDetail,
  useAdministrativeHandoffs,
} from './adminHandoffs';

let mockCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafAdministrativeHandoffAccess: 'leafAdministrativeHandoffAccess',
    leafAdministrativeHandoffs: 'leafAdministrativeHandoffs',
    leafAdministrativeHandoffDetail: 'leafAdministrativeHandoffDetail',
  },
  dataService: {
    getLeafAdministrativeHandoffAccess: jest.fn(),
    getLeafAdministrativeHandoffs: jest.fn(),
    getLeafAdministrativeHandoffDetail: jest.fn(),
  },
  apiBaseUrl: () => '',
  request: { get: jest.fn() },
}));

const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const summary = {
  id,
  revision: 2,
  senderUserId: '507f191e810c19729de860ea',
  recipientUserId: '507f1f77bcf86cd799439088',
  groupId: '764',
  workOrderId: '1164',
  status: 'waiting',
  createdAt: '2026-10-22T01:00:00.000Z',
  updatedAt: '2026-10-22T01:00:00.000Z',
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => {
  mockCurrent = true;
  jest.mocked(dataService.getLeafAdministrativeHandoffAccess).mockReset();
  jest.mocked(dataService.getLeafAdministrativeHandoffs).mockReset();
  jest.mocked(dataService.getLeafAdministrativeHandoffDetail).mockReset();
  jest.mocked(request.get).mockReset();
});

it('does not infer manager access from a malformed response', async () => {
  jest.mocked(dataService.getLeafAdministrativeHandoffAccess).mockResolvedValue({} as never);
  const { client, wrapper } = setup();
  const { result, unmount } = renderHook(() => useAdministrativeHandoffAccess('owner-one'), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  client.clear();
});

it('reads tenant-wide pages without a Group parameter and accepts records from different Groups', async () => {
  jest.mocked(request.get).mockResolvedValue({
    records: [summary, { ...summary, id: '46fe7a43-d8ad-4ed6-a1a4-85be945a6d39', groupId: '765' }],
    nextCursor: '507f191e810c19729de860ea',
  });
  const { client, wrapper } = setup();
  const { result, unmount } = renderHook(
    () => useAdministrativeHandoffs('owner-one', true, '507f191e810c19729de860ea'),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.records.map((record) => record.groupId)).toEqual(['764', '765']);
  expect(request.get).toHaveBeenCalledWith(
    '/api/auth/leaf/handoffs/admin?cursor=507f191e810c19729de860ea',
  );
  expect(dataService.getLeafAdministrativeHandoffs).not.toHaveBeenCalled();
  unmount();
  client.clear();
});

it('rejects a malformed Group from the tenant-wide response', async () => {
  jest.mocked(request.get).mockResolvedValue({ records: [{ ...summary, groupId: '' }] });
  const { client, wrapper } = setup();
  const { result, unmount } = renderHook(() => useAdministrativeHandoffs('owner-one', true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  client.clear();
});

it('does not fetch a page while the session is locked', () => {
  mockCurrent = false;
  const { client, wrapper } = setup();
  const { unmount } = renderHook(() => useAdministrativeHandoffs('owner-one', true), { wrapper });
  expect(request.get).not.toHaveBeenCalled();
  unmount();
  client.clear();
});

it('accepts a newer verified revision after the list read, but rejects an older one', async () => {
  const get = jest.mocked(dataService.getLeafAdministrativeHandoffDetail);
  get.mockResolvedValueOnce({
    ...summary,
    revision: 3,
    senderAgentId: 'a',
    recipientAgentId: 'b',
    instruction: 'Current',
  });
  const { client, wrapper } = setup();
  const selection = { id, workOrderId: '1164', revision: 2 };
  const first = renderHook(() => useAdministrativeHandoffDetail('owner-one', '764', selection), {
    wrapper,
  });
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  expect(first.result.current.data?.revision).toBe(3);
  expect(get).toHaveBeenCalledWith(id, '764', '1164');
  first.unmount();
  client.clear();
  get.mockResolvedValueOnce({
    ...summary,
    revision: 1,
    senderAgentId: 'a',
    recipientAgentId: 'b',
    instruction: 'Old',
  });
  const second = renderHook(() => useAdministrativeHandoffDetail('owner-one', '764', selection), {
    wrapper,
  });
  await waitFor(() => expect(second.result.current.isError).toBe(true));
  expect(second.result.current.data).toBeUndefined();
  second.unmount();
  client.clear();
});
