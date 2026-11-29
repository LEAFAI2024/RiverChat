import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { acquireSocialRoomConnection } from './openim';
import RoomChat from './RoomChat';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getSocialIMSession: jest.fn(),
    },
  };
});

jest.mock('@openim/wasm-client-sdk', () => ({
  MessageType: { TextMessage: 101, AtTextMessage: 106 },
  SessionType: { Group: 3 },
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'owner-1' } }),
  useLocalize: () => (key: string) => key,
}));

jest.mock(
  '@librechat/client',
  () => {
    const React = jest.requireActual('react');
    return {
      Button: ({ children, variant: _variant, ...props }) =>
        React.createElement('button', props, children),
      Spinner: () => React.createElement('span'),
    };
  },
  { virtual: true },
);

jest.mock('./openim', () => ({
  acquireSocialRoomConnection: jest.fn(),
}));

const session = {
  principalId: 'owner-1',
  hubAddress: 'https://hub.example.test',
  userID: 'openim-user-1',
  token: 'session-token',
  expiresInSeconds: 60,
  apiAddr: 'https://im.example.test',
  wsAddr: 'wss://im.example.test',
};

function createConnection() {
  let state = 'connected';
  const listeners = new Set<(nextState: string) => void>();
  return {
    getConnectionState: () => state,
    subscribeConnectionState: jest.fn((listener: (nextState: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    getHistory: jest.fn().mockResolvedValue({
      errCode: 0,
      data: { errCode: 0, isEnd: true, messageList: [] },
    }),
    sendText: jest.fn().mockResolvedValue({ clientMsgID: 'sent-1' }),
    release: jest.fn().mockResolvedValue(undefined),
    emitState: (nextState: string) => {
      state = nextState;
      listeners.forEach((listener) => listener(nextState));
    },
  };
}

function renderRoomChat() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RoomChat roomId="room-1" openIMGroupId="group-1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.mocked(dataService.getSocialIMSession).mockReset().mockResolvedValue(session);
  jest.mocked(acquireSocialRoomConnection).mockReset();
});

it('shows reconnect and disables room actions until the connection is ready again', async () => {
  const connection = createConnection();
  jest.mocked(acquireSocialRoomConnection).mockResolvedValue(connection as never);

  renderRoomChat();

  const emptyState = await screen.findByText('com_social_room_chat_empty');
  expect(emptyState).toBeInTheDocument();
  const input = screen.getByLabelText('com_social_room_chat_input_label');
  const send = screen.getByRole('button', { name: 'com_social_room_chat_send' });
  fireEvent.change(input, { target: { value: 'Hello group' } });
  expect(send).toBeEnabled();

  act(() => connection.emitState('reconnecting'));
  expect(screen.getByText('com_social_room_chat_reconnecting')).toBeInTheDocument();
  expect(input).toBeDisabled();
  expect(send).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(connection.sendText).not.toHaveBeenCalled();

  act(() => connection.emitState('disconnected'));
  expect(screen.getByRole('alert')).toHaveTextContent('com_social_room_chat_connection_error');
  expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeInTheDocument();

  act(() => connection.emitState('connected'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(input).toBeEnabled();
  expect(send).toBeEnabled();
});

it('releases a failed connection and acquires a fresh one on retry', async () => {
  const failedConnection = createConnection();
  const recoveredConnection = createConnection();
  jest
    .mocked(acquireSocialRoomConnection)
    .mockResolvedValueOnce(failedConnection as never)
    .mockResolvedValueOnce(recoveredConnection as never);

  renderRoomChat();
  await screen.findByText('com_social_room_chat_empty');

  act(() => failedConnection.emitState('disconnected'));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));

  await waitFor(() => expect(acquireSocialRoomConnection).toHaveBeenCalledTimes(2));
  expect(failedConnection.release).toHaveBeenCalledTimes(1);
  expect(recoveredConnection.getConnectionState()).toBe('connected');
});
