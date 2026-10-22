import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { useSubmitReceivedHandoffResult } from '../../../../data-provider/Leaf/receivedHandoffResult';
import { useReceivedHandoffDetail } from '../../../../data-provider/Leaf/handoffDetail';
import { useReceivedHandoffs } from '../../../../data-provider/Leaf/handoffs';
import Handoffs from '../Handoffs';

jest.mock('../../../../data-provider/Leaf/handoffs', () => ({ useReceivedHandoffs: jest.fn() }));
jest.mock('../../../../data-provider/Leaf/handoffDetail', () => ({
  useReceivedHandoffDetail: jest.fn(),
}));
jest.mock('../../../../data-provider/Leaf/receivedHandoffResult', () => ({
  useSubmitReceivedHandoffResult: jest.fn(),
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);

const query = jest.mocked(useReceivedHandoffs);
const detailQuery = jest.mocked(useReceivedHandoffDetail);
const submitResult = jest.mocked(useSubmitReceivedHandoffResult);
const page: NonNullable<ReturnType<typeof useReceivedHandoffs>['data']> = {
  records: [
    {
      id: '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39',
      revision: 1,
      groupId: '764',
      workOrderId: '1164',
      status: 'pending',
      updatedAt: '2026-10-22T01:00:00.000Z',
    },
    {
      id: '76f7a792-f728-49e9-a9f6-ae9ce09592f9',
      revision: 1,
      groupId: '765',
      workOrderId: '1165',
      status: 'pending',
      updatedAt: '2026-10-22T01:00:00.000Z',
    },
  ],
};

function show() {
  return render(
    <MemoryRouter>
      <Handoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  submitResult.mockReturnValue({
    mutate: jest.fn(),
    isLoading: false,
    isError: false,
    isSuccess: false,
  } as unknown as ReturnType<typeof useSubmitReceivedHandoffResult>);
});

it('loads only after expansion and displays the selected Group page', () => {
  query.mockReturnValue({
    data: { records: [page.records[0]] },
    dataUpdatedAt: Date.parse('2026-10-22T01:00:00.000Z'),
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  show();
  expect(query).toHaveBeenCalledWith('synthetic-owner', '764', false, undefined);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  expect(query).toHaveBeenCalledWith('synthetic-owner', '764', true, undefined);
  expect(screen.getByRole('link', { name: '1164' })).toHaveAttribute(
    'href',
    '/work-orders/764/1164',
  );
  expect(screen.queryByText('1165')).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_wo_handoff_status_pending')).toBeInTheDocument();
});

it('loads one instruction only after its detail is opened and unmounts it on close', () => {
  query.mockReturnValue({
    data: { records: [page.records[0]] },
    dataUpdatedAt: Date.parse('2026-10-22T01:00:00.000Z'),
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...page.records[0],
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Do not message residents.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  show();
  expect(detailQuery).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  expect(detailQuery).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(detailQuery).toHaveBeenCalledWith('synthetic-owner', '764', '1164', page.records[0].id);
  expect(screen.getByText('Do not message residents.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.queryByText('Do not message residents.')).not.toBeInTheDocument();
});

it.each([
  ['data', 'com_ui_wo_handoff_waiting_data'],
  ['approval', 'com_ui_wo_handoff_waiting_approval'],
  ['external_receipt', 'com_ui_wo_handoff_waiting_receipt'],
  [undefined, 'com_ui_wo_handoff_waiting_unknown'],
])('shows the waiting gate %s only after expansion', (waitingReason, expected) => {
  query.mockReturnValue({
    data: { records: [{ ...page.records[0], status: 'waiting' }] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...page.records[0],
      status: 'waiting',
      waitingReason,
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Wait for approval before sending.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  expect(screen.queryByText(expected)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.getByRole('status')).toHaveTextContent(expected);
  expect(
    screen.queryByRole('button', { name: 'com_ui_wo_handoff_submit_draft' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.queryByText(expected)).not.toBeInTheDocument();
});

it('shows a retryable error without presenting stale records', () => {
  const refetch = jest.fn();
  query.mockReturnValue({
    data: undefined,
    dataUpdatedAt: 0,
    error: new Error('read failed'),
    errorUpdatedAt: 0,
    failureCount: 1,
    failureReason: null,
    errorUpdateCount: 1,
    isError: true,
    isFetched: true,
    isFetchedAfterMount: true,
    isFetching: false,
    isLoading: false,
    isLoadingError: true,
    isInitialLoading: false,
    isPaused: false,
    isPlaceholderData: false,
    isPreviousData: false,
    isRefetchError: false,
    isRefetching: false,
    isStale: true,
    isSuccess: false,
    refetch,
    remove: jest.fn(),
    status: 'error',
    fetchStatus: 'idle',
  });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoffs_unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});

it('hides cached rows while refreshing access', () => {
  query.mockReturnValue({
    data: { records: [page.records[0]] },
    isError: false,
    isFetching: true,
  } as ReturnType<typeof useReceivedHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  expect(screen.queryByText(page.records[0].id)).not.toBeInTheDocument();
});

it('submits a pending handoff as a draft without claiming external delivery', () => {
  const mutate = jest.fn();
  submitResult.mockReturnValue({
    mutate,
    isLoading: false,
    isError: false,
    isSuccess: false,
  } as unknown as ReturnType<typeof useSubmitReceivedHandoffResult>);
  query.mockReturnValue({
    data: { records: [page.records[0]] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...page.records[0],
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Prepare a report.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_draft_label'), {
    target: { value: 'Report prepared.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_submit_draft' }));
  expect(mutate).toHaveBeenCalledWith({
    id: page.records[0].id,
    revision: 1,
    workOrderId: '1164',
    content: 'Report prepared.',
  });
  expect(screen.getByText('com_ui_wo_handoff_draft_only')).toBeInTheDocument();
});

it('keeps unsent report text during a list refresh and permits running-claim recovery', () => {
  const record = page.records[0];
  query.mockReturnValue({
    data: { records: [record] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...record,
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Prepare a report.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_draft_label'), {
    target: { value: 'Unsent report survives refresh.' },
  });
  query.mockReturnValue({
    data: { records: [record] },
    isError: false,
    isFetching: true,
  } as ReturnType<typeof useReceivedHandoffs>);
  view.rerender(
    <MemoryRouter>
      <Handoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.queryByLabelText('com_ui_wo_handoff_draft_label')).not.toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, revision: 2, status: 'running' }] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...record,
      revision: 2,
      status: 'running',
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Prepare a report.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  view.rerender(
    <MemoryRouter>
      <Handoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.getByLabelText('com_ui_wo_handoff_draft_label')).toHaveValue(
    'Unsent report survives refresh.',
  );
  expect(screen.getByText('com_ui_wo_handoff_running_recovery')).toBeInTheDocument();
  query.mockReturnValue({
    data: { records: [{ ...record, revision: 3, status: 'completed' }] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  view.rerender(
    <MemoryRouter>
      <Handoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.getByLabelText('com_ui_wo_handoff_draft_label')).toHaveValue('');
});

it('preserves an unsent draft when the handoff list is collapsed and reopened', () => {
  const record = page.records[0];
  query.mockReturnValue({
    data: { records: [record] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...record,
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Prepare a draft only.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  show();
  const toggle = screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_draft_label'), {
    target: { value: 'Unsent work must survive collapse.' },
  });
  fireEvent.click(toggle);
  expect(screen.queryByText('Prepare a draft only.')).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(screen.queryByLabelText('com_ui_wo_handoff_draft_label')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.getByLabelText('com_ui_wo_handoff_draft_label')).toHaveValue(
    'Unsent work must survive collapse.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.queryByLabelText('com_ui_wo_handoff_draft_label')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.getByLabelText('com_ui_wo_handoff_draft_label')).toHaveValue(
    'Unsent work must survive collapse.',
  );
});

it('discards the previous account draft before showing a different account scope', () => {
  const record = page.records[0];
  query.mockReturnValue({
    data: { records: [record] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...record,
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Prepare a draft only.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_draft_label'), {
    target: { value: 'Private unsent draft.' },
  });
  detailQuery.mockReturnValue({
    data: {
      ...record,
      senderUserId: 'sender-one',
      recipientUserId: 'another-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'A separate account instruction.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  view.rerender(
    <MemoryRouter>
      <Handoffs accountId="another-owner" groupId="764" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Private unsent draft.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.getByLabelText('com_ui_wo_handoff_draft_label')).toHaveValue('');
});

it('discards the previous Group draft before showing another Group scope', () => {
  const record = page.records[0];
  query.mockReturnValue({
    data: { records: [record] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...record,
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'Prepare a draft only.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_draft_label'), {
    target: { value: 'Old Group draft.' },
  });
  const newRecord = { ...record, groupId: '765', workOrderId: '1165' };
  query.mockReturnValue({
    data: { records: [newRecord] },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffs>);
  detailQuery.mockReturnValue({
    data: {
      ...newRecord,
      senderUserId: 'sender-one',
      recipientUserId: 'synthetic-owner',
      senderAgentId: 'maintenance-agent',
      recipientAgentId: 'service-agent',
      instruction: 'A separate Group instruction.',
      createdAt: '2026-10-22T01:00:00.000Z',
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useReceivedHandoffDetail>);
  view.rerender(
    <MemoryRouter>
      <Handoffs accountId="synthetic-owner" groupId="765" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Old Group draft.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_received_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_view_for' }));
  expect(screen.getByLabelText('com_ui_wo_handoff_draft_label')).toHaveValue('');
});
