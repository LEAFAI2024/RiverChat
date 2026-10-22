import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useReceivedHandoffs } from './handoffs';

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
  QueryKeys: { leafReceivedHandoffs: 'leafReceivedHandoffs', leafContext: 'leafContext' },
  dataService: { getLeafReceivedHandoffs: jest.fn() },
}));

const get = jest.mocked(dataService.getLeafReceivedHandoffs);
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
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
  get.mockReset();
});

it('does not fetch until opened and rejects a response received after logout', async () => {
  get.mockImplementation(async () => {
    mockCurrent = false;
    return { records: [] };
  });
  const options = setup();
  const { result, rerender, unmount } = renderHook(
    ({ open }) => useReceivedHandoffs('owner-one', '764', open),
    { initialProps: { open: false }, wrapper: options.wrapper },
  );
  expect(get).not.toHaveBeenCalled();
  rerender({ open: true });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('clears cached data on session retirement', async () => {
  get.mockResolvedValue({ records: [] });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffs('owner-one', '764', true),
    options,
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(
    options.client.getQueryData(['leafReceivedHandoffs', 'owner-one', '764', undefined]),
  ).toEqual({
    records: [],
  });
  act(() => {
    mockCurrent = false;
    for (const listener of mockListeners) listener();
  });
  expect(
    options.client.getQueryData(['leafReceivedHandoffs', 'owner-one', '764', undefined]),
  ).toBeUndefined();
  unmount();
  options.client.clear();
});

it('hides cached metadata when LEAF access context changes', async () => {
  get.mockResolvedValueOnce({ records: [] });
  get.mockImplementation(() => new Promise(() => {}));
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffs('owner-one', '764', true),
    options,
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  act(() => {
    options.client.setQueryData(['leafContext', 'owner-one'], { revision: 2 });
  });
  await waitFor(() => expect(result.current.data).toBeUndefined());
  expect(
    options.client.getQueryData(['leafReceivedHandoffs', 'owner-one', '764', undefined]),
  ).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects an oversized response rather than caching it', async () => {
  get.mockResolvedValue({
    records: Array.from({ length: 51 }, () => ({
      id: 'synthetic-id',
      groupId: '764',
      workOrderId: '1164',
      status: 'pending',
      updatedAt: '2026-10-22T01:00:00.000Z',
      revision: 1,
    })),
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffs('owner-one', '764', true),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects a handoff from another Group', async () => {
  get.mockResolvedValue({
    records: [
      {
        id: 'synthetic-id',
        groupId: '765',
        workOrderId: '1164',
        status: 'pending',
        updatedAt: '2026-10-22T01:00:00.000Z',
        revision: 1,
      },
    ],
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffs('owner-one', '764', true),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects an unrecognized status rather than displaying it as verified work', async () => {
  get.mockResolvedValue({
    records: [
      {
        id: 'synthetic-id',
        groupId: '764',
        workOrderId: '1164',
        status: 'not-a-status',
        updatedAt: '2026-10-22T01:00:00.000Z',
        revision: 1,
      },
    ],
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useReceivedHandoffs('owner-one', '764', true),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});
