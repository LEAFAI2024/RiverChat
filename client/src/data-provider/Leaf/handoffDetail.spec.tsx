import { dataService } from 'librechat-data-provider';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useReceivedHandoffDetail } from './handoffDetail';

let mockCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafReceivedHandoffs: 'leafReceivedHandoffs',
    leafReceivedHandoffDetail: 'leafReceivedHandoffDetail',
    leafContext: 'leafContext',
  },
  dataService: { getLeafReceivedHandoffDetail: jest.fn() },
}));

const handoffId = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const detail = {
  id: handoffId,
  revision: 1,
  senderUserId: 'sender-one',
  recipientUserId: 'owner-one',
  senderAgentId: 'maintenance-agent',
  recipientAgentId: 'service-agent',
  groupId: '764',
  workOrderId: '1164',
  instruction: 'Prepare a supervisor update. Do not message residents.',
  status: 'pending',
  createdAt: '2026-10-22T01:00:00.000Z',
  updatedAt: '2026-10-22T01:00:00.000Z',
};
const get = jest.mocked(dataService.getLeafReceivedHandoffDetail);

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
  get.mockReset();
});

it('reads the selected handoff and removes its instruction when the detail closes', async () => {
  get.mockResolvedValue(detail);
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffDetail('owner-one', '764', '1164', handoffId),
    options,
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(get).toHaveBeenCalledWith(handoffId);
  expect(result.current.data?.instruction).toBe(detail.instruction);
  unmount();
  expect(
    options.client.getQueryData([
      'leafReceivedHandoffDetail',
      'owner-one',
      '764',
      '1164',
      handoffId,
    ]),
  ).toBeUndefined();
  options.client.clear();
});

it('rejects a response for another recipient or Work Order', async () => {
  get.mockResolvedValue({ ...detail, recipientUserId: 'other-owner' });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffDetail('owner-one', '764', '1164', handoffId),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();

  get.mockResolvedValue({ ...detail, workOrderId: '1165' });
  const next = setup();
  const second = renderHook(
    () => useReceivedHandoffDetail('owner-one', '764', '1164', handoffId),
    next,
  );
  await waitFor(() => expect(second.result.current.isError).toBe(true));
  expect(second.result.current.data).toBeUndefined();
  second.unmount();
  next.client.clear();
});

it('rejects a detail missing its sender identity', async () => {
  get.mockResolvedValue({ ...detail, senderUserId: '' });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffDetail('owner-one', '764', '1164', handoffId),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects a response received after logout', async () => {
  get.mockImplementation(async () => {
    mockCurrent = false;
    return detail;
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffDetail('owner-one', '764', '1164', handoffId),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});
