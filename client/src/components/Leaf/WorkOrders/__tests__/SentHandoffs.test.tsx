import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  useCancelSentHandoff,
  useSentHandoffs,
  useSetSentHandoffPaused,
} from '../../../../data-provider/Leaf/sentHandoffs';
import {
  useReviseSentHandoff,
  useSentHandoffDetail,
} from '../../../../data-provider/Leaf/sentInstruction';
import { useSentHandoffResult } from '../../../../data-provider/Leaf/sentResult';
import SentHandoffs from '../SentHandoffs';

jest.mock('../../../../data-provider/Leaf/sentHandoffs', () => ({
  useSentHandoffs: jest.fn(),
  useCancelSentHandoff: jest.fn(),
  useSetSentHandoffPaused: jest.fn(),
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);
jest.mock('../../../../data-provider/Leaf/sentInstruction', () => ({
  useSentHandoffDetail: jest.fn(),
  useReviseSentHandoff: jest.fn(),
}));
jest.mock('../../../../data-provider/Leaf/sentResult', () => ({
  useSentHandoffResult: jest.fn(),
}));

const query = jest.mocked(useSentHandoffs);
const cancel = jest.mocked(useCancelSentHandoff);
const pause = jest.mocked(useSetSentHandoffPaused);
const detail = jest.mocked(useSentHandoffDetail);
const revise = jest.mocked(useReviseSentHandoff);
const savedResult = jest.mocked(useSentHandoffResult);
const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const record = {
  id,
  revision: 2,
  groupId: '764',
  workOrderId: '1164',
  status: 'running',
  updatedAt: '2026-10-22T01:00:00.000Z',
};

beforeEach(() => {
  savedResult.mockReturnValue({
    data: {
      handoffId: id,
      groupId: '764',
      workOrderId: '1164',
      draftId: 'e2ef7357-5452-4011-8e9b-975905cc3224',
      content: 'Saved supervisor draft',
      createdAt: '2026-10-22T01:00:00.000Z',
      deliveryState: 'unverified',
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffResult>);
  detail.mockReturnValue({
    data: {
      ...record,
      senderUserId: 'synthetic-owner',
      status: 'pending',
      instruction: 'Original',
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  revise.mockReturnValue({
    isLoading: false,
    isError: false,
    isSuccess: false,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useReviseSentHandoff>);
  cancel.mockReturnValue({
    isLoading: false,
    isError: false,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useCancelSentHandoff>);
  pause.mockReturnValue({
    isLoading: false,
    isError: false,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useSetSentHandoffPaused>);
  query.mockReturnValue({
    data: { records: [record] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
});

it('offers pause only for unclaimed work and resume only after confirmed pause', () => {
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'pending' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_pause_for' }));
  expect(pause.mock.results[0].value.mutate).toHaveBeenCalledWith({
    id,
    revision: 2,
    workOrderId: '1164',
    action: 'pause',
  });
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'paused', revision: 3 }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_resume_for' }));
  expect(pause.mock.results[0].value.mutate).toHaveBeenCalledWith({
    id,
    revision: 3,
    workOrderId: '1164',
    action: 'resume',
  });
});

it('hides pause retry after an unconfirmed response until a fresh list read', async () => {
  pause.mockReturnValue({
    isLoading: false,
    isError: true,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useSetSentHandoffPaused>);
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'pending' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(async () => ({ isSuccess: true })),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_pause_unconfirmed');
  expect(
    screen.queryByRole('button', { name: 'com_ui_wo_handoff_pause_for' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(pause.mock.results[0].value.reset).toHaveBeenCalled());
});

it('shows a completed result only after an explicit click and labels delivery unverified', () => {
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'completed' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  expect(screen.queryByText('Saved supervisor draft')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_result_for' }));
  expect(screen.getByText('Saved supervisor draft')).toBeInTheDocument();
  expect(screen.getByText('com_ui_wo_handoff_result_delivery_unverified')).toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'completed' }] },
    isFetching: true,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Saved supervisor draft')).not.toBeInTheDocument();
});

it.each([
  ['data', 'com_ui_wo_handoff_waiting_data'],
  ['approval', 'com_ui_wo_handoff_waiting_approval'],
  ['external_receipt', 'com_ui_wo_handoff_waiting_receipt'],
  [undefined, 'com_ui_wo_handoff_waiting_unknown'],
])('shows the sent handoff waiting reason %s only after expansion', (waitingReason, key) => {
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'waiting' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  detail.mockReturnValue({
    data: {
      ...record,
      status: 'waiting',
      senderUserId: 'synthetic-owner',
      instruction: 'Supervisor only',
      waitingReason,
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  expect(screen.queryByText(key)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_waiting_for' }));
  expect(screen.getByRole('status')).toHaveTextContent(key);
  expect(screen.getByText('Supervisor only')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'com_ui_save' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_waiting_for' }));
  expect(screen.queryByText(key)).not.toBeInTheDocument();
});

it('removes a waiting panel when a confirmed list refresh changes its status', () => {
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'waiting' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  detail.mockReturnValue({
    data: {
      ...record,
      status: 'waiting',
      senderUserId: 'synthetic-owner',
      instruction: 'Old instruction',
      waitingReason: 'approval',
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_waiting_for' }));
  expect(screen.getByText('com_ui_wo_handoff_waiting_approval')).toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'running', revision: 3 }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('com_ui_wo_handoff_waiting_approval')).not.toBeInTheDocument();
  expect(screen.queryByText('Old instruction')).not.toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'waiting', revision: 4 }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  detail.mockReturnValue({
    data: {
      ...record,
      status: 'waiting',
      revision: 4,
      senderUserId: 'synthetic-owner',
      instruction: 'Current instruction',
      waitingReason: 'approval',
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_waiting_for' }));
  expect(screen.getByText('com_ui_wo_handoff_waiting_approval')).toBeInTheDocument();
  expect(screen.getByText('Current instruction')).toBeInTheDocument();
});

it('offers retry and close when a waiting detail read fails', () => {
  const refetch = jest.fn();
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'waiting' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  detail.mockReturnValue({
    data: undefined,
    isFetching: false,
    isError: true,
    refetch,
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_waiting_for' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_detail_unavailable');
  fireEvent.click(
    within(screen.getByRole('region', { name: 'com_ui_wo_handoff_view_waiting_for' })).getByRole(
      'button',
      { name: 'com_ui_wo_handoffs_refresh' },
    ),
  );
  expect(refetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('removes a saved result when the sent list refresh fails with stale records', () => {
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'completed' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_result_for' }));
  expect(screen.getByText('Saved supervisor draft')).toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'completed' }] },
    isFetching: false,
    isError: true,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Saved supervisor draft')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoffs_unavailable');
});

it('keeps an edited instruction mounted while the sent list revalidates', () => {
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'pending' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_edit_for' }));
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_edit_instruction'), {
    target: { value: 'New supervisor note' },
  });
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'pending' }] },
    isFetching: true,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.queryByDisplayValue('New supervisor note')).not.toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, status: 'pending' }] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  view.rerender(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.getByDisplayValue('New supervisor note')).toBeInTheDocument();
});

it('resets the draft when selecting another pending handoff', () => {
  const otherId = 'a5766583-2149-4014-8f1a-a32d107d486a';
  query.mockReturnValue({
    data: {
      records: [
        { ...record, status: 'pending' },
        { ...record, id: otherId, status: 'pending' },
      ],
    },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  detail.mockImplementation(
    (_accountId, _groupId, _workOrderId, handoffId) =>
      ({
        data: {
          ...record,
          id: handoffId,
          status: 'pending',
          senderUserId: 'synthetic-owner',
          instruction: handoffId === otherId ? 'Second handoff' : 'First handoff',
        },
        isFetching: false,
        isError: false,
        refetch: jest.fn(),
      }) as unknown as ReturnType<typeof useSentHandoffDetail>,
  );
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  const editors = screen.getAllByRole('button', { name: 'com_ui_wo_handoff_edit_for' });
  fireEvent.click(editors[0]);
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_edit_instruction'), {
    target: { value: 'Unsaved first draft' },
  });
  fireEvent.click(editors[1]);
  expect(screen.queryByDisplayValue('Unsaved first draft')).not.toBeInTheDocument();
  expect(screen.getByDisplayValue('Second handoff')).toBeInTheDocument();
});

function show() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
}

it('loads only when expanded and confirms before requesting cancellation', () => {
  show();
  expect(query).toHaveBeenCalledWith('synthetic-owner', '764', false, undefined);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  expect(query).toHaveBeenCalledWith('synthetic-owner', '764', true, undefined);
  expect(screen.getByRole('link', { name: '1164' })).toHaveAttribute(
    'href',
    '/work-orders/764/1164',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_cancel_for' }));
  expect(cancel.mock.results[0].value.mutate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_confirm_for' }));
  expect(cancel.mock.results[0].value.mutate).toHaveBeenCalledWith({
    id,
    revision: 2,
    workOrderId: '1164',
  });
});

it('shows failure without claiming cancellation and hides stale data during revalidation', () => {
  query.mockReturnValue({
    data: { records: [record] },
    isFetching: true,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
  cancel.mockReturnValue({
    isLoading: false,
    isError: true,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useCancelSentHandoff>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_cancel_unconfirmed');
  expect(screen.queryByText(id)).not.toBeInTheDocument();
});

it('blocks retry on an unconfirmed cancellation until a fresh list read succeeds', async () => {
  const reset = jest.fn();
  const refetch = jest.fn().mockResolvedValue({ isSuccess: true });
  cancel.mockReturnValue({
    isLoading: false,
    isError: true,
    isSuccess: false,
    reset,
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useCancelSentHandoff>);
  query.mockReturnValue({
    data: { records: [record] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch,
  } as unknown as ReturnType<typeof useSentHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_cancel_unconfirmed');
  expect(
    screen.queryByRole('button', { name: 'com_ui_wo_handoff_cancel_for' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
});

it('keeps retry locked if the refresh itself fails', async () => {
  const reset = jest.fn();
  const refetch = jest.fn().mockResolvedValue({ isSuccess: false });
  cancel.mockReturnValue({
    isLoading: false,
    isError: true,
    isSuccess: false,
    reset,
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useCancelSentHandoff>);
  query.mockReturnValue({
    data: { records: [record] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch,
  } as unknown as ReturnType<typeof useSentHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_sent_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  expect(reset).not.toHaveBeenCalled();
  expect(
    screen.queryByRole('button', { name: 'com_ui_wo_handoff_cancel_for' }),
  ).not.toBeInTheDocument();
});
