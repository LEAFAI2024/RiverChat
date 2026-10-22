import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeafEligibleRecipients } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useReassignSentHandoff, useSentRecipients } from './sentRecipients';

let mockSessionCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockSessionCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafEligibleRecipients: 'leafEligibleRecipients',
    leafSentHandoffs: 'leafSentHandoffs',
    leafSentHandoffDetail: 'leafSentHandoffDetail',
    leafContext: 'leafContext',
  },
  dataService: { getLeafEligibleRecipients: jest.fn(), reassignLeafSentHandoff: jest.fn() },
}));

const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const owner = '507f1f77bcf86cd799439011';
const riverRecipient = '507f191e810c19729de860ea';
const page: LeafEligibleRecipients = {
  groupId: '764',
  workOrderId: '1164',
  recipientAgentId: 'agent-b',
  completeness: 'source_limited',
  limit: 200,
  recipients: [{ userId: riverRecipient, leafUserId: '22', name: 'Colleague' }],
};
const get = jest.mocked(dataService.getLeafEligibleRecipients);
const reassign = jest.mocked(dataService.reassignLeafSentHandoff);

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
  mockSessionCurrent = true;
  get.mockReset();
  reassign.mockReset();
});

it('accepts only verified River and LEAF identifier fields from the same scope', async () => {
  get.mockResolvedValueOnce({ ...page, recipients: [{ ...page.recipients[0], userId: '22' }] });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentRecipients(owner, '764', '1164', id, true),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('rejects a stale session after recipient lookup', async () => {
  get.mockImplementation(async () => {
    mockSessionCurrent = false;
    return page;
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSentRecipients(owner, '764', '1164', id, true),
    options,
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  unmount();
  options.client.clear();
});

it('never treats an unconfirmed reassignment as success or retries it', async () => {
  reassign.mockRejectedValue(new Error('network failed'));
  const options = setup();
  const { result, unmount } = renderHook(() => useReassignSentHandoff(owner, '764'), options);
  act(() =>
    result.current.mutate({
      id,
      revision: 0,
      workOrderId: '1164',
      recipientUserId: riverRecipient,
    }),
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(reassign).toHaveBeenCalledTimes(1);
  unmount();
  options.client.clear();
});
