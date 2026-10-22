import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { LeafReceivedHandoffsPage } from 'librechat-data-provider';
import { useReceivedHandoffs } from '../../../../data-provider/Leaf/handoffs';
import Handoffs from '../Handoffs';

jest.mock('../../../../data-provider/Leaf/handoffs', () => ({ useReceivedHandoffs: jest.fn() }));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);

const query = jest.mocked(useReceivedHandoffs);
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

it('shows a retryable error without presenting stale records', () => {
  const refetch = jest.fn();
  query.mockReturnValue({
    isError: true,
    isFetching: false,
    refetch,
  } as ReturnType<typeof useReceivedHandoffs>);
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
