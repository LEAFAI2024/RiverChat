import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import MasterSend from './MasterSend';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getSocialMasterRecipients: jest.fn(),
      sendSocialMasterTurn: jest.fn(),
    },
  };
});
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/data-provider', () => ({
  useListAgentsQuery: () => ({
    data: {
      data: [
        { id: 'staff', name: 'Staff' },
        { id: 'other', name: 'Other' },
      ],
    },
  }),
}));

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MasterSend userId="user" conversationId="chat" responseMessageId="reply" />
    </QueryClientProvider>,
  );
}

afterEach(() => jest.clearAllMocks());

it('only offers bound assistants and sends the selected saved reply after a click', async () => {
  jest
    .mocked(dataService.getSocialMasterRecipients)
    .mockResolvedValue({ agents: [{ agentId: 'staff' }] });
  const send = jest
    .mocked(dataService.sendSocialMasterTurn)
    .mockResolvedValue({ status: 'accepted', messageId: 'hub' });
  show();
  expect(await screen.findByRole('option', { name: 'Staff' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'Other' })).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('com_social_master_recipient'), {
    target: { value: 'staff' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_social_master_send' }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith({
      conversationId: 'chat',
      responseMessageId: 'reply',
      recipientAgentId: 'staff',
    }),
  );
  expect(await screen.findByText('com_social_master_accepted')).toBeInTheDocument();
});

it('displays a failure when authorized recipients cannot be loaded', async () => {
  jest.mocked(dataService.getSocialMasterRecipients).mockRejectedValue(new Error('unavailable'));
  show();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_master_recipients_error');
  expect(screen.queryByRole('button', { name: 'com_social_master_send' })).not.toBeInTheDocument();
});

it('shows an unconfirmed delivery rather than a success', async () => {
  jest
    .mocked(dataService.getSocialMasterRecipients)
    .mockResolvedValue({ agents: [{ agentId: 'staff' }] });
  jest.mocked(dataService.sendSocialMasterTurn).mockResolvedValue({ status: 'unknown_delivery' });
  show();
  await screen.findByRole('option', { name: 'Staff' });
  fireEvent.change(screen.getByLabelText('com_social_master_recipient'), {
    target: { value: 'staff' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_social_master_send' }));
  expect(await screen.findByText('com_social_master_unknown')).toBeInTheDocument();
  expect(screen.queryByText('com_social_master_accepted')).not.toBeInTheDocument();
});
