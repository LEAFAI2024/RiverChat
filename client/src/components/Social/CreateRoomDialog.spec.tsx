import { dataService } from 'librechat-data-provider';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CreateRoomDialog from './CreateRoomDialog';

const mockUser = { id: 'owner-1', provider: 'leaf' };
const mockGroups = [
  { groupId: 'project-1', name: 'Hillcrest', state: 'FRESH' },
  { groupId: 'project-2', name: 'Archived project', state: 'EXPIRED' },
];
const randomUUIDDescriptor = Object.getOwnPropertyDescriptor(window.crypto, 'randomUUID');
const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'scrollIntoView',
);

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getSocialIMSession: jest.fn(),
      createSocialRoom: jest.fn(),
      inviteSocialRoomMembers: jest.fn(),
      searchSocialRoomInvitees: jest.fn(),
    },
  };
});

jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({
    context: {
      data: {
        room: { type: 'single', state: 'READY', groupIds: ['project-1'] },
        groups: mockGroups,
      },
      isError: false,
      refetch: jest.fn(),
    },
  }),
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: mockUser }),
  useLocalize: () => (key: string) => key,
}));

jest.mock(
  '@librechat/client',
  () => {
    const React = jest.requireActual('react');
    const Wrapper = ({ children }) => React.createElement('div', null, children);
    return {
      Button: ({ children, variant: _variant, size: _size, ...props }) =>
        React.createElement('button', props, children),
      Input: (props) => React.createElement('input', props),
      Label: ({ children, ...props }) => React.createElement('label', props, children),
      OGDialog: ({ open, children }) => (open ? React.createElement(Wrapper, null, children) : null),
      OGDialogContent: Wrapper,
      OGDialogDescription: ({ children }) => React.createElement('p', null, children),
      OGDialogFooter: Wrapper,
      OGDialogHeader: Wrapper,
      OGDialogTitle: ({ children }) => React.createElement('h2', null, children),
      Spinner: () => React.createElement('span'),
    };
  },
  { virtual: true },
);

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

function renderDialog() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/c/new']}>
        <CreateRoomDialog open onOpenChange={jest.fn()} />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function enterTitle(title = 'Hillcrest maintenance') {
  fireEvent.change(screen.getByLabelText('com_social_rooms_title_label'), {
    target: { value: title },
  });
}

beforeEach(() => {
  mockUser.id = 'owner-1';
  jest.mocked(dataService.getSocialIMSession).mockReset().mockResolvedValue({
    principalId: 'owner-1',
    hubAddress: 'person:owner-1',
    userID: 'owner-1',
    token: 'synthetic-openim-token',
    expiresInSeconds: 600,
    apiAddr: 'https://openim.invalid/api',
    wsAddr: 'wss://openim.invalid/message',
  });
  jest.mocked(dataService.createSocialRoom).mockReset();
  jest.mocked(dataService.inviteSocialRoomMembers).mockReset();
  jest.mocked(dataService.searchSocialRoomInvitees).mockReset();
  Object.defineProperty(window.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'idempotency-key-1',
  });
});

beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: jest.fn(),
  });
});

afterEach(() => {
  if (randomUUIDDescriptor) {
    Object.defineProperty(window.crypto, 'randomUUID', randomUUIDDescriptor);
  } else {
    Reflect.deleteProperty(window.crypto, 'randomUUID');
  }
});

afterAll(() => {
  if (scrollIntoViewDescriptor) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoViewDescriptor);
  } else {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});

const createdRoom = {
  roomId: 'room-1',
  title: 'Hillcrest maintenance',
  openIMGroupId: 'openim-room-1',
  createdBy: 'owner-1',
  state: 'active' as const,
  status: 'created' as const,
};

it('creates a titled room for the active Project without a Project or member picker', async () => {
  const session = jest.mocked(dataService.getSocialIMSession);
  const create = jest.mocked(dataService.createSocialRoom).mockResolvedValue(createdRoom);
  renderDialog();

  expect(screen.getByRole('button', { name: 'com_social_rooms_create_button' })).toBeDisabled();
  enterTitle();
  expect(screen.queryByRole('combobox', { name: 'com_social_rooms_project_label' })).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));

  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/social/rooms/room-1'),
  );
  expect(create).toHaveBeenCalledWith({
    idempotencyKey: 'idempotency-key-1',
    title: 'Hillcrest maintenance',
    scopeKind: 'leaf_group',
    groupId: 'project-1',
  });
  expect(session).toHaveBeenCalledTimes(1);
  expect(session.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]);
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
});

it('does not create a room when the social identity session cannot be initialized', async () => {
  jest
    .mocked(dataService.getSocialIMSession)
    .mockRejectedValueOnce(new Error('SOCIAL_SESSION_UNAVAILABLE'));
  renderDialog();

  enterTitle();
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_rooms_identity_error');
  expect(dataService.createSocialRoom).not.toHaveBeenCalled();
});

it('does not initialize a social session when the current user ID is missing', async () => {
  mockUser.id = '';
  const session = jest.mocked(dataService.getSocialIMSession);
  renderDialog();

  enterTitle();
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_rooms_identity_error');
  expect(session).not.toHaveBeenCalled();
  expect(dataService.createSocialRoom).not.toHaveBeenCalled();
});

it('does not create a room if the social session resolves to another principal', async () => {
  jest.mocked(dataService.getSocialIMSession).mockResolvedValueOnce({
    principalId: 'different-user',
    hubAddress: 'person:different-user',
    userID: 'different-user',
    token: 'synthetic-openim-token',
    expiresInSeconds: 600,
    apiAddr: 'https://openim.invalid/api',
    wsAddr: 'wss://openim.invalid/message',
  });
  renderDialog();

  enterTitle();
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_rooms_identity_error');
  expect(dataService.createSocialRoom).not.toHaveBeenCalled();
});

it('requires a chat title', () => {
  renderDialog();

  expect(screen.getByLabelText('com_social_rooms_title_label')).toBeRequired();
  expect(screen.getByRole('button', { name: 'com_social_rooms_create_button' })).toBeDisabled();
  expect(dataService.createSocialRoom).not.toHaveBeenCalled();
});

it('retries an unconfirmed room creation with the same idempotency key', async () => {
  const create = jest
    .mocked(dataService.createSocialRoom)
    .mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValueOnce(createdRoom);
  renderDialog();

  enterTitle();
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_rooms_create_error');

  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_retry' }));
  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/social/rooms/room-1'),
  );
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0][0].idempotencyKey).toBe('idempotency-key-1');
  expect(create.mock.calls[1][0].idempotencyKey).toBe('idempotency-key-1');
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
});
