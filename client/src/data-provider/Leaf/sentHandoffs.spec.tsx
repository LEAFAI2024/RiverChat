import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCancelSentHandoff, useSentHandoffs } from './sentHandoffs';

let mockCurrent = true;
const mockListeners = new Set<() => void>();
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { leafSentHandoffs: 'leafSentHandoffs', leafContext: 'leafContext' },
  dataService: { getLeafSentHandoffs: jest.fn(), cancelLeafSentHandoff: jest.fn() },
}));

const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const record = {
  id,
  revision: 2,
  groupId: '764',
  workOrderId: '1164',
  status: 'running',
  updatedAt: '2026-10-22T01:00:00.000Z',
};
const get = jest.mocked(dataService.getLeafSentHandoffs);
const cancel = jest.mocked(dataService.cancelLeafSentHandoff);

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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
  cancel.mockReset();
});

it('loads only when opened and rejects another Group response', async () => {
  get.mockResolvedValue({ records: [{ ...record, groupId: '765' }] });
  const options = setup();
  const { result, rerender, unmount } = renderHook(
    ({ open }) => useSentHandoffs('owner-one', '764', open),
    { initialProps: { open: false }, wrapper: options.wrapper },
  );
  expect(get).not.toHaveBeenCalled();
  rerender({ open: true });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('invalidates sent metadata after an unconfirmed cancellation and does not auto-retry', async () => {
  get.mockResolvedValue({ records: [record] });
  cancel.mockRejectedValue(new Error('network failure'));
  const options = setup();
  const { result, unmount } = renderHook(
    () => ({
      list: useSentHandoffs('owner-one', '764', true),
      mutation: useCancelSentHandoff('owner-one', '764'),
    }),
    options,
  );
  await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
  const invalidate = jest.spyOn(options.client, 'invalidateQueries');
  act(() => result.current.mutation.mutate({ id, revision: 2, workOrderId: '1164' }));
  await waitFor(() => expect(result.current.mutation.isError).toBe(true));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith(['leafSentHandoffs', 'owner-one', '764']);
  unmount();
  options.client.clear();
});

it('does not claim success when the session changes after the request was sent', async () => {
  cancel.mockImplementation(async () => {
    mockCurrent = false;
    return {
      status: 'updated',
      record: { ...record, revision: 3, senderUserId: 'owner-one', status: 'cancel_requested' },
    };
  });
  const options = setup();
  const { result, unmount } = renderHook(() => useCancelSentHandoff('owner-one', '764'), options);
  act(() => result.current.mutate({ id, revision: 2, workOrderId: '1164' }));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.isSuccess).toBe(false);
  unmount();
  options.client.clear();
});
