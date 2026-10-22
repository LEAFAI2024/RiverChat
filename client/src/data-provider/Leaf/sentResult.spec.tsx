import { dataService } from 'librechat-data-provider';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useSentHandoffResult } from './sentResult';

let mockCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafSentHandoffResult: 'leafSentHandoffResult',
    leafContext: 'leafContext',
  },
  dataService: { getLeafSentHandoffResult: jest.fn() },
}));

const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const saved = {
  handoffId: id,
  groupId: '764',
  workOrderId: '1164',
  draftId: 'e2ef7357-5452-4011-8e9b-975905cc3224',
  content: 'Saved supervisor draft',
  createdAt: '2026-10-22T01:00:00.000Z',
  deliveryState: 'unverified' as const,
};
const get = jest.mocked(dataService.getLeafSentHandoffResult);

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

it('loads the exact authorized work result without treating it as sent', async () => {
  get.mockResolvedValue(saved);
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentHandoffResult('owner-one', '764', '1164', id),
    options,
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.deliveryState).toBe('unverified');
  expect(get).toHaveBeenCalledWith(id);
  unmount();
  options.client.clear();
});

it('rejects a result from another Work Order or without verified identity', async () => {
  get.mockResolvedValue({ ...saved, workOrderId: '1165' });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentHandoffResult('owner-one', '764', '1164', id),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects a result if its session changes during the read', async () => {
  get.mockImplementation(async () => {
    mockCurrent = false;
    return saved;
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentHandoffResult('owner-one', '764', '1164', id),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});
