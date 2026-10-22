import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  useReviseSentHandoff,
  useSentHandoffDetail,
} from '../../../../data-provider/Leaf/sentInstruction';
import {
  useReassignSentHandoff,
  useSentRecipients,
} from '../../../../data-provider/Leaf/sentRecipients';
import SentInstruction from '../SentInstruction';

jest.mock('../../../../data-provider/Leaf/sentInstruction', () => ({
  useSentHandoffDetail: jest.fn(),
  useReviseSentHandoff: jest.fn(),
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);
jest.mock('../../../../data-provider/Leaf/sentRecipients', () => ({
  useSentRecipients: jest.fn(),
  useReassignSentHandoff: jest.fn(),
}));

const detail = jest.mocked(useSentHandoffDetail);
const revise = jest.mocked(useReviseSentHandoff);
const recipients = jest.mocked(useSentRecipients);
const reassign = jest.mocked(useReassignSentHandoff);
const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const record = {
  id,
  revision: 0,
  senderUserId: 'synthetic-owner',
  groupId: '764',
  workOrderId: '1164',
  status: 'pending',
  instruction: 'No resident contact',
};

beforeEach(() => {
  detail.mockReturnValue({
    data: record,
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
  recipients.mockReturnValue({
    data: {
      groupId: '764',
      workOrderId: '1164',
      recipientAgentId: 'agent-b',
      completeness: 'source_limited',
      limit: 200,
      recipients: [{ userId: '507f191e810c19729de860ea', leafUserId: '22', name: 'Colleague' }],
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentRecipients>);
  reassign.mockReturnValue({
    isLoading: false,
    isError: false,
    isSuccess: false,
    reset: jest.fn(),
    mutate: jest.fn(),
  } as unknown as ReturnType<typeof useReassignSentHandoff>);
});

function show() {
  return render(
    <SentInstruction
      accountId="synthetic-owner"
      groupId="764"
      workOrderId="1164"
      handoffId={id}
      onClose={jest.fn()}
    />,
  );
}

it('requires an explicit changed instruction before saving with the current revision', () => {
  show();
  const save = screen.getByRole('button', { name: 'com_ui_save' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_edit_instruction'), {
    target: { value: 'Supervisor only' },
  });
  fireEvent.click(save);
  expect(revise.mock.results[0].value.mutate).toHaveBeenCalledWith({
    id,
    revision: 0,
    workOrderId: '1164',
    instruction: 'Supervisor only',
  });
});

it('does not offer save after claim and locks retry after an unconfirmed result', () => {
  detail.mockReturnValue({
    data: { ...record, status: 'running' },
    isFetching: false,
    isError: false,
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  show();
  expect(screen.queryByRole('button', { name: 'com_ui_save' })).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_wo_handoff_revision_too_late')).toBeInTheDocument();
  detail.mockReturnValue({
    data: record,
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  revise.mockReturnValue({
    isError: true,
    isLoading: false,
    isSuccess: false,
    reset: jest.fn(),
  } as unknown as ReturnType<typeof useReviseSentHandoff>);
  show();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_revision_unconfirmed');
  expect(screen.queryByRole('button', { name: 'com_ui_save' })).not.toBeInTheDocument();
});

it('requires a server-verified choice before reassigning the pending record', () => {
  show();
  const button = screen.getByRole('button', { name: 'com_ui_wo_handoff_reassign' });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_choose_recipient'), {
    target: { value: '507f191e810c19729de860ea' },
  });
  fireEvent.click(button);
  expect(reassign.mock.results[0].value.mutate).toHaveBeenCalledWith({
    id,
    revision: 0,
    workOrderId: '1164',
    recipientUserId: '507f191e810c19729de860ea',
  });
});

it('locks an unconfirmed reassignment until a successful fresh detail read', async () => {
  const latest = jest
    .fn()
    .mockResolvedValueOnce({ isSuccess: false })
    .mockResolvedValueOnce({ isSuccess: true, data: { ...record, revision: 1 } })
    .mockResolvedValueOnce({
      isSuccess: true,
      data: { ...record, revision: 1, recipientUserId: '507f191e810c19729de860eb' },
    })
    .mockResolvedValueOnce({
      isSuccess: true,
      data: { ...record, revision: 1, recipientUserId: '507f191e810c19729de860ea' },
    });
  detail.mockReturnValue({
    data: record,
    isFetching: false,
    isError: false,
    refetch: latest,
  } as unknown as ReturnType<typeof useSentHandoffDetail>);
  const reset = jest.fn();
  const mutation = {
    isLoading: false,
    isError: false,
    isSuccess: false,
    reset,
    mutate: jest.fn(),
  };
  reassign.mockReturnValue(mutation as unknown as ReturnType<typeof useReassignSentHandoff>);
  const view = show();
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_choose_recipient'), {
    target: { value: '507f191e810c19729de860ea' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_reassign' }));
  expect(mutation.mutate).toHaveBeenCalledTimes(1);
  reassign.mockReturnValue({
    ...mutation,
    isError: true,
  } as unknown as ReturnType<typeof useReassignSentHandoff>);
  view.rerender(
    <SentInstruction
      accountId="synthetic-owner"
      groupId="764"
      workOrderId="1164"
      handoffId={id}
      onClose={jest.fn()}
    />,
  );
  const choice = screen.getByLabelText('com_ui_wo_handoff_choose_recipient');
  expect(choice).toBeDisabled();
  expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_reassign' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
  expect(reset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(latest).toHaveBeenCalledTimes(2));
  expect(reset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(latest).toHaveBeenCalledTimes(3));
  expect(reset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoffs_refresh' }));
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
});
