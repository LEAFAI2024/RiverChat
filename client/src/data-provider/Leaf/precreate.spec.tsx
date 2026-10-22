import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeafCreateHandoffInput, LeafEligibleRecipients } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useCreateHandoff, usePrecreateRecipients } from './precreate';

let mockCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafPrecreateRecipients: 'leafPrecreateRecipients',
    leafSentHandoffs: 'leafSentHandoffs',
    leafContext: 'leafContext',
  },
  dataService: { getLeafPrecreateEligibleRecipients: jest.fn(), createLeafHandoff: jest.fn() },
}));

const account = '507f1f77bcf86cd799439011';
const recipient = '507f191e810c19729de860ea';
const page: LeafEligibleRecipients = {
  groupId: '764',
  workOrderId: '1164',
  recipientAgentId: 'agent-b',
  completeness: 'source_limited',
  limit: 200,
  recipients: [{ userId: recipient, leafUserId: '22', name: 'Colleague' }],
};
const input: LeafCreateHandoffInput = {
  id: '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39',
  groupId: '764',
  workOrderId: '1164',
  senderAgentId: 'agent-a',
  recipientAgentId: 'agent-b',
  recipientUserId: recipient,
  instruction: 'Inspect the order',
};
const discover = jest.mocked(dataService.getLeafPrecreateEligibleRecipients);
const create = jest.mocked(dataService.createLeafHandoff);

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
  discover.mockReset();
  create.mockReset();
});

it('rejects a recipient list with the wrong agent scope or invalid candidate', async () => {
  discover.mockResolvedValueOnce({ ...page, recipientAgentId: 'agent-a' });
  const options = setup();
  const query = renderHook(
    () => usePrecreateRecipients(account, '764', '1164', 'agent-b'),
    options,
  );
  await waitFor(() => expect(query.result.current.isError).toBe(true));
  expect(query.result.current.data).toBeUndefined();
  query.unmount();
  options.client.clear();

  discover.mockResolvedValueOnce({
    ...page,
    recipients: [{ ...page.recipients[0], userId: '22' }],
  });
  const next = setup();
  const invalid = renderHook(() => usePrecreateRecipients(account, '764', '1164', 'agent-b'), next);
  await waitFor(() => expect(invalid.result.current.isError).toBe(true));
  expect(invalid.result.current.data).toBeUndefined();
  invalid.unmount();
  next.client.clear();
});

it('treats discovery denial and session retirement as errors with no candidates', async () => {
  discover.mockRejectedValueOnce(new Error('denied'));
  const options = setup();
  const query = renderHook(
    () => usePrecreateRecipients(account, '764', '1164', 'agent-b'),
    options,
  );
  await waitFor(() => expect(query.result.current.isError).toBe(true));
  expect(query.result.current.data).toBeUndefined();
  query.unmount();
  options.client.clear();

  discover.mockImplementationOnce(async () => {
    mockCurrent = false;
    return page;
  });
  const next = setup();
  const retired = renderHook(() => usePrecreateRecipients(account, '764', '1164', 'agent-b'), next);
  await waitFor(() => expect(retired.result.current.isError).toBe(true));
  expect(retired.result.current.data).toBeUndefined();
  retired.unmount();
  next.client.clear();
});

it('confirms the exact create scope and recipient and never retries an ambiguous write', async () => {
  create.mockResolvedValueOnce({
    ...input,
    senderUserId: account,
    revision: 0,
    status: 'pending',
    recipientUserId: '507f191e810c19729de860eb',
  });
  const options = setup();
  const mutation = renderHook(() => useCreateHandoff(account, '764', '1164'), options);
  act(() => mutation.result.current.mutate(input));
  await waitFor(() => expect(mutation.result.current.isError).toBe(true));
  expect(create).toHaveBeenCalledTimes(1);
  mutation.unmount();
  options.client.clear();

  create.mockReset().mockRejectedValueOnce(new Error('timeout'));
  const next = setup();
  const timeout = renderHook(() => useCreateHandoff(account, '764', '1164'), next);
  act(() => timeout.result.current.mutate(input));
  await waitFor(() => expect(timeout.result.current.isError).toBe(true));
  expect(create).toHaveBeenCalledTimes(1);
  timeout.unmount();
  next.client.clear();
});

it('rejects a create request after the session is retired without posting', async () => {
  mockCurrent = false;
  const options = setup();
  const mutation = renderHook(() => useCreateHandoff(account, '764', '1164'), options);
  act(() => mutation.result.current.mutate(input));
  await waitFor(() => expect(mutation.result.current.isError).toBe(true));
  expect(create).not.toHaveBeenCalled();
  mutation.unmount();
  options.client.clear();
});

it('confirms an idempotent replay even if the matching record already advanced', async () => {
  create.mockResolvedValueOnce({
    ...input,
    senderUserId: account,
    revision: 2,
    status: 'running',
  });
  const options = setup();
  const mutation = renderHook(() => useCreateHandoff(account, '764', '1164'), options);
  act(() => mutation.result.current.mutate(input));
  await waitFor(() => expect(mutation.result.current.isSuccess).toBe(true));
  expect(create).toHaveBeenCalledTimes(1);
  mutation.unmount();
  options.client.clear();
});

it('does not confirm a create response after the submitting LEAF session retires', async () => {
  create.mockImplementationOnce(async () => {
    mockCurrent = false;
    return { ...input, senderUserId: account, revision: 0, status: 'pending' };
  });
  const options = setup();
  const mutation = renderHook(() => useCreateHandoff(account, '764', '1164'), options);
  act(() => mutation.result.current.mutate(input));
  await waitFor(() => expect(mutation.result.current.isError).toBe(true));
  expect(create).toHaveBeenCalledTimes(1);
  mutation.unmount();
  options.client.clear();
});
