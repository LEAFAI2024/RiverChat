import { fireEvent, render, screen } from '@testing-library/react';
import { useCreateHandoff, usePrecreateRecipients } from '../../../../data-provider/Leaf/precreate';
import { useListAgentsQuery } from '../../../../data-provider/Agents/queries';
import CreateHandoff from '../CreateHandoff';

jest.mock('../../../../data-provider/Agents/queries', () => ({ useListAgentsQuery: jest.fn() }));
jest.mock('../../../../data-provider/Leaf/precreate', () => ({
  useCreateHandoff: jest.fn(),
  usePrecreateRecipients: jest.fn(),
}));
jest.mock('../../../../data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => true,
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);

const agents = jest.mocked(useListAgentsQuery);
const recipients = jest.mocked(usePrecreateRecipients);
const create = jest.mocked(useCreateHandoff);
const mutate = jest.fn();
const recipient = '507f191e810c19729de860ea';

beforeEach(() => {
  sessionStorage.clear();
  mutate.mockReset();
  agents.mockReturnValue({
    data: {
      data: [
        { id: 'agent-a', name: 'Agent A' },
        { id: 'agent-b', name: 'Agent B' },
        { id: 'agent-c', name: 'Agent C' },
      ],
    },
    isError: false,
    isFetching: false,
  } as ReturnType<typeof useListAgentsQuery>);
  recipients.mockImplementation(
    (accountId, groupId, workOrderId, recipientAgentId) =>
      ({
        data:
          recipientAgentId === 'agent-b'
            ? {
                groupId,
                workOrderId,
                recipientAgentId,
                completeness: 'source_limited',
                limit: 200,
                recipients: [{ userId: recipient, leafUserId: '22', name: 'Colleague' }],
              }
            : undefined,
        isError: false,
        isFetching: false,
        refetch: jest.fn(),
      }) as unknown as ReturnType<typeof usePrecreateRecipients>,
  );
  create.mockReturnValue({
    mutate,
    isLoading: false,
    isError: false,
    isSuccess: false,
  } as unknown as ReturnType<typeof useCreateHandoff>);
});

function show() {
  return render(
    <CreateHandoff accountId="507f1f77bcf86cd799439011" groupId="764" workOrderId="1164" />,
  );
}

it('requires explicit agent and authorized recipient choices before creating', () => {
  show();
  const button = screen.getByRole('button', { name: 'com_ui_wo_handoff_create' });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_sender_agent'), {
    target: { value: 'agent-a' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_recipient_agent'), {
    target: { value: 'agent-b' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_choose_recipient'), {
    target: { value: recipient },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_instruction'), {
    target: { value: 'Inspect the order' },
  });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  expect(mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      groupId: '764',
      workOrderId: '1164',
      senderAgentId: 'agent-a',
      recipientAgentId: 'agent-b',
      recipientUserId: recipient,
      instruction: 'Inspect the order',
      id: expect.any(String),
    }),
    expect.any(Object),
  );
});

it('shows no candidates or create action when discovery fails', () => {
  recipients.mockReturnValue({
    data: undefined,
    isError: true,
    isFetching: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof usePrecreateRecipients>);
  show();
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_recipient_agent'), {
    target: { value: 'agent-b' },
  });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_recipients_unavailable');
  expect(screen.queryByLabelText('com_ui_wo_handoff_choose_recipient')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeDisabled();
});

it('blocks a new UUID after an unresolved reload', () => {
  sessionStorage.setItem(
    'leaf:handoff:create-pending:v1:507f1f77bcf86cd799439011:764:1164',
    '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39',
  );
  show();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_handoff_reconcile');
  expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeDisabled();
  expect(screen.getByText('com_ui_wo_handoff_reconcile_id')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_reconcile_start' }));
  expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_handoff_reconcile_confirm' }));
  expect(
    sessionStorage.getItem('leaf:handoff:create-pending:v1:507f1f77bcf86cd799439011:764:1164'),
  ).toBeNull();
  expect(screen.queryByText('com_ui_wo_handoff_reconcile')).not.toBeInTheDocument();
});

it('clears the selected recipient when the recipient agent changes', () => {
  show();
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_sender_agent'), {
    target: { value: 'agent-a' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_recipient_agent'), {
    target: { value: 'agent-b' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_choose_recipient'), {
    target: { value: recipient },
  });
  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_instruction'), {
    target: { value: 'Inspect the order' },
  });
  expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeEnabled();

  fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_recipient_agent'), {
    target: { value: 'agent-c' },
  });
  expect(recipients).toHaveBeenLastCalledWith('507f1f77bcf86cd799439011', '764', '1164', 'agent-c');
  expect(screen.queryByLabelText('com_ui_wo_handoff_choose_recipient')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeDisabled();
  expect(mutate).not.toHaveBeenCalled();
});

it('starts with no prior choices when the account, Group or Work Order changes', () => {
  const account = '507f1f77bcf86cd799439011';
  const view = (owner: string, group: string, order: string) => (
    <CreateHandoff accountId={owner} groupId={group} workOrderId={order} />
  );
  const { rerender } = render(view(account, '764', '1164'));
  const populate = () => {
    fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_sender_agent'), {
      target: { value: 'agent-a' },
    });
    fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_recipient_agent'), {
      target: { value: 'agent-b' },
    });
    fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_choose_recipient'), {
      target: { value: recipient },
    });
    fireEvent.change(screen.getByLabelText('com_ui_wo_handoff_instruction'), {
      target: { value: 'Inspect the order' },
    });
    expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeEnabled();
  };
  for (const [owner, group, order] of [
    ['507f191e810c19729de860eb', '764', '1164'],
    ['507f191e810c19729de860eb', '772', '1164'],
    ['507f191e810c19729de860eb', '772', '1165'],
  ]) {
    populate();
    rerender(view(owner, group, order));
    expect(screen.getByLabelText('com_ui_wo_handoff_sender_agent')).toHaveValue('');
    expect(screen.getByLabelText('com_ui_wo_handoff_recipient_agent')).toHaveValue('');
    expect(screen.getByLabelText('com_ui_wo_handoff_instruction')).toHaveValue('');
    expect(screen.queryByLabelText('com_ui_wo_handoff_choose_recipient')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_wo_handoff_create' })).toBeDisabled();
    expect(recipients).toHaveBeenLastCalledWith(owner, group, order, '');
  }
  expect(mutate).not.toHaveBeenCalled();
});
