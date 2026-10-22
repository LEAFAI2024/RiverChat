import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useReviseSentHandoff, useSentHandoffDetail } from './sentInstruction';

let mockCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafSentHandoffs: 'leafSentHandoffs',
    leafSentHandoffDetail: 'leafSentHandoffDetail',
    leafContext: 'leafContext',
  },
  dataService: { getLeafSentHandoffDetail: jest.fn(), reviseLeafSentHandoff: jest.fn() },
}));

const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const record = {
  id,
  revision: 0,
  senderUserId: 'owner-one',
  groupId: '764',
  workOrderId: '1164',
  status: 'pending',
  instruction: 'Original instruction',
};
const get = jest.mocked(dataService.getLeafSentHandoffDetail);
const revise = jest.mocked(dataService.reviseLeafSentHandoff);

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
  revise.mockReset();
});

it('rejects a mismatched sender detail before showing its instruction', async () => {
  get.mockResolvedValue({ ...record, senderUserId: 'other-user' });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentHandoffDetail('owner-one', '764', '1164', id),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects an invalid current recipient before treating a refresh as confirmation', async () => {
  get.mockResolvedValue({ ...record, recipientUserId: 'not-a-river-user-id' });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentHandoffDetail('owner-one', '764', '1164', id),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('invalidates both views after an unknown outcome without auto-retrying', async () => {
  revise.mockRejectedValue(new Error('network failure'));
  const options = setup();
  const invalidate = jest.spyOn(options.client, 'invalidateQueries');
  const { result, unmount } = renderHook(() => useReviseSentHandoff('owner-one', '764'), options);
  act(() =>
    result.current.mutate({ id, revision: 0, workOrderId: '1164', instruction: 'Changed' }),
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(revise).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith(['leafSentHandoffs', 'owner-one', '764']);
  expect(invalidate).toHaveBeenCalledWith(['leafSentHandoffDetail', 'owner-one', '764']);
  unmount();
  options.client.clear();
});

it('does not claim success when the session changes during the mutation', async () => {
  revise.mockImplementation(async () => {
    mockCurrent = false;
    return { status: 'updated', record: { ...record, revision: 1, instruction: 'Changed' } };
  });
  const options = setup();
  const { result, unmount } = renderHook(() => useReviseSentHandoff('owner-one', '764'), options);
  act(() =>
    result.current.mutate({ id, revision: 0, workOrderId: '1164', instruction: 'Changed' }),
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.isSuccess).toBe(false);
  unmount();
  options.client.clear();
});
