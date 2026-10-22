import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCancelSentHandoff, useSentHandoffs } from '../../../../data-provider/Leaf/sentHandoffs';
import SentHandoffs from '../SentHandoffs';

jest.mock('../../../../data-provider/Leaf/sentHandoffs', () => ({
  useSentHandoffs: jest.fn(),
  useCancelSentHandoff: jest.fn(),
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);

const query = jest.mocked(useSentHandoffs);
const cancel = jest.mocked(useCancelSentHandoff);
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
  cancel.mockReturnValue({
    isLoading: false,
    isError: false,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useCancelSentHandoff>);
  query.mockReturnValue({
    data: { records: [record] },
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffs>);
});

function show() {
  return render(
    <MemoryRouter>
      <SentHandoffs accountId="synthetic-owner" groupId="764" />
    </MemoryRouter>,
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
