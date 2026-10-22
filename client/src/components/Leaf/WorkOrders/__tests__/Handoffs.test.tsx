import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { LeafReceivedHandoffsPage } from 'librechat-data-provider';
import { useReceivedHandoffDetail } from '../../../../data-provider/Leaf/handoffDetail';
import { useReceivedHandoffs } from '../../../../data-provider/Leaf/handoffs';
import Handoffs from '../Handoffs';

jest.mock('../../../../data-provider/Leaf/handoffs', () => ({ useReceivedHandoffs: jest.fn() }));
jest.mock('../../../../data-provider/Leaf/handoffDetail', () => ({
  useReceivedHandoffDetail: jest.fn(),
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);

const query = jest.mocked(useReceivedHandoffs);
const detailQuery = jest.mocked(useReceivedHandoffDetail);
const page: LeafReceivedHandoffsPage = {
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
