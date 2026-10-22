import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useSubmitReceivedHandoffResult } from './receivedHandoffResult';

let mockSessionCurrent = true;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockSessionCurrent,
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafReceivedHandoffs: 'leafReceivedHandoffs',
    leafReceivedHandoffDetail: 'leafReceivedHandoffDetail',
  },
  dataService: {
    claimLeafReceivedHandoff: jest.fn(),
    saveLeafReceivedHandoffDraft: jest.fn(),
    completeLeafReceivedHandoff: jest.fn(),
  },
}));

const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const token = '3650f9c6-cf15-438a-a599-e3b47dc56299';
const claim = jest.mocked(dataService.claimLeafReceivedHandoff);
const save = jest.mocked(dataService.saveLeafReceivedHandoffDraft);
const complete = jest.mocked(dataService.completeLeafReceivedHandoff);
const input = { id, revision: 1, workOrderId: '1164', content: 'Prepared report.' };
const baseRecord = {
  id,
  revision: 1,
  senderUserId: 'sender-one',
  recipientUserId: 'owner-one',
  senderAgentId: 'maintenance-agent',
  recipientAgentId: 'service-agent',
  groupId: '764',
  workOrderId: '1164',
  instruction: 'Prepare a report.',
  status: 'pending',
  createdAt: '2026-10-22T01:00:00.000Z',
  updatedAt: '2026-10-22T01:00:00.000Z',
};

function setup() {
  const client = new QueryClient({
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => {
  mockSessionCurrent = true;
  claim.mockReset();
  save.mockReset();
  complete.mockReset();
});

it('claims, persists a matching draft, then completes without any delivery call', async () => {
  const onConfirmed = jest.fn();
  claim.mockResolvedValue({
    status: 'updated',
    record: {
      ...baseRecord,
      recipientUserId: 'owner-one',
      groupId: '764',
      revision: 2,
      status: 'running',
    },
    claimToken: token,
  } as Awaited<ReturnType<typeof claim>>);
  save.mockImplementation(async (draft) => ({
    id: draft.id,
    handoffId: id,
    recipientUserId: 'owner-one',
    groupId: '764',
    workOrderId: '1164',
    content: draft.content,
    committed: true,
  }));
  complete.mockImplementation(
    async (_id, revision, _token, resultRef) =>
      ({
        status: 'updated',
        record: {
          ...baseRecord,
          recipientUserId: 'owner-one',
          groupId: '764',
          revision: revision + 1,
          status: 'completed',
          resultRef,
        },
      }) as Awaited<ReturnType<typeof complete>>,
  );
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSubmitReceivedHandoffResult('owner-one', '764', onConfirmed),
    options,
  );
  act(() => result.current.mutate(input));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(claim).toHaveBeenCalledWith(id, 1);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      handoffId: id,
      revision: 2,
      claimToken: token,
      content: input.content,
    }),
  );
  expect(complete).toHaveBeenCalledWith(id, 2, token, expect.stringMatching(/^draft:/));
  expect(onConfirmed).toHaveBeenCalledWith(id);
  unmount();
  options.client.clear();
});

it('fails closed for a mismatched claim and never saves or completes', async () => {
  claim.mockResolvedValue({
    status: 'updated',
    record: {
      ...baseRecord,
      recipientUserId: 'other-user',
      groupId: '764',
      revision: 2,
      status: 'running',
    },
    claimToken: token,
  } as Awaited<ReturnType<typeof claim>>);
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSubmitReceivedHandoffResult('owner-one', '764'),
    options,
  );
  act(() => result.current.mutate(input));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(save).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
  unmount();
  options.client.clear();
});

it('does not complete after session retirement or an unconfirmed draft', async () => {
  claim.mockResolvedValue({
    status: 'updated',
    record: {
      ...baseRecord,
      recipientUserId: 'owner-one',
      groupId: '764',
      revision: 2,
      status: 'running',
    },
    claimToken: token,
  } as Awaited<ReturnType<typeof claim>>);
  save.mockImplementation(async (draft) => {
    mockSessionCurrent = false;
    return {
      id: draft.id,
      handoffId: id,
      recipientUserId: 'owner-one',
      groupId: '764',
      workOrderId: '1164',
      content: draft.content,
      committed: true,
    };
  });
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSubmitReceivedHandoffResult('owner-one', '764'),
    options,
  );
  act(() => result.current.mutate(input));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(complete).not.toHaveBeenCalled();
  unmount();
  options.client.clear();
});

it('does not complete when draft persistence fails', async () => {
  claim.mockResolvedValue({
    status: 'updated',
    record: {
      ...baseRecord,
      recipientUserId: 'owner-one',
      groupId: '764',
      revision: 2,
      status: 'running',
    },
    claimToken: token,
  } as Awaited<ReturnType<typeof claim>>);
  save.mockRejectedValue(new Error('network lost'));
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSubmitReceivedHandoffResult('owner-one', '764'),
    options,
  );
  act(() => result.current.mutate(input));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(complete).not.toHaveBeenCalled();
  unmount();
  options.client.clear();
});

it('does not claim success when the completion response is lost', async () => {
  const onConfirmed = jest.fn();
  claim.mockResolvedValue({
    status: 'updated',
    record: {
      ...baseRecord,
      recipientUserId: 'owner-one',
      groupId: '764',
      revision: 2,
      status: 'running',
    },
    claimToken: token,
  } as Awaited<ReturnType<typeof claim>>);
  save.mockImplementation(async (draft) => ({
    id: draft.id,
    handoffId: id,
    recipientUserId: 'owner-one',
    groupId: '764',
    workOrderId: '1164',
    content: draft.content,
    committed: true,
  }));
  complete.mockRejectedValue(new Error('response lost'));
  const options = setup();
  const { result, unmount } = renderHook(
    () => useSubmitReceivedHandoffResult('owner-one', '764', onConfirmed),
    options,
  );
  act(() => result.current.mutate(input));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(complete).toHaveBeenCalledTimes(1);
  expect(onConfirmed).not.toHaveBeenCalled();
  unmount();
  options.client.clear();
});
