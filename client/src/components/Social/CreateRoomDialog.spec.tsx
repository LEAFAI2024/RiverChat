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
      createSocialRoom: jest.fn(),
      inviteSocialRoomMembers: jest.fn(),
      searchSocialRoomInvitees: jest.fn(),
    },
  };
});

jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({
    context: {
      data: { groups: mockGroups },
      isError: false,
      refetch: jest.fn(),
    },
  }),
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: mockUser }),
  useLocalize: () => (key: string) => key,
}));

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

async function chooseProjectAndTitle(title = 'Hillcrest maintenance') {
  fireEvent.change(screen.getByLabelText('com_social_rooms_title_label'), {
    target: { value: title },
  });
  fireEvent.click(screen.getByRole('combobox', { name: 'com_social_rooms_project_label' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Hillcrest' }));
}

beforeEach(() => {
  jest.mocked(dataService.createSocialRoom).mockReset();
  jest.mocked(dataService.inviteSocialRoomMembers).mockReset();
  jest.mocked(dataService.searchSocialRoomInvitees).mockReset();
  jest.mocked(dataService.searchSocialRoomInvitees).mockResolvedValue({
    items: [{ userId: 'colleague-1', displayName: 'Elaine Tan', email: 'elaine@example.com' }],
    coverage: 'complete',
    hasMore: false,
    nextCursor: null,
  });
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

it('creates a titled project group, invites selected colleagues, and opens the room', async () => {
  const create = jest.mocked(dataService.createSocialRoom).mockResolvedValue(createdRoom);
  const invite = jest.mocked(dataService.inviteSocialRoomMembers).mockResolvedValue({
    status: 'complete',
    invitedUserIds: ['colleague-1'],
    alreadyMemberUserIds: [],
    pendingUserIds: [],
  });
  renderDialog();

  await chooseProjectAndTitle();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Elaine Tan/ }));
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
  expect(invite).toHaveBeenCalledWith('room-1', ['colleague-1']);
  expect(
    await screen.findByRole('heading', { name: 'com_social_rooms_create_title' }),
  ).toBeInTheDocument();
});

it('retries an unconfirmed room creation with the same idempotency key', async () => {
  const create = jest
    .mocked(dataService.createSocialRoom)
    .mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValueOnce(createdRoom);
  renderDialog();

  await chooseProjectAndTitle();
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

it('retries a failed invitation without creating a duplicate room', async () => {
  const create = jest.mocked(dataService.createSocialRoom).mockResolvedValue(createdRoom);
  const invite = jest
    .mocked(dataService.inviteSocialRoomMembers)
    .mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValueOnce({
      status: 'complete',
      invitedUserIds: ['colleague-1'],
      alreadyMemberUserIds: [],
      pendingUserIds: [],
    });
  renderDialog();

  await chooseProjectAndTitle();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Elaine Tan/ }));
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_rooms_invite_error');
  expect(screen.getByTestId('location')).toHaveTextContent('/c/new');

  fireEvent.click(screen.getByRole('button', { name: 'com_social_room_members_invite_retry' }));
  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/social/rooms/room-1'),
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(invite).toHaveBeenCalledTimes(2);
  expect(invite).toHaveBeenNthCalledWith(2, 'room-1', ['colleague-1']);
});

it('keeps pending invitations visible and lets the owner open the created room', async () => {
  jest.mocked(dataService.createSocialRoom).mockResolvedValue(createdRoom);
  jest.mocked(dataService.inviteSocialRoomMembers).mockResolvedValue({
    status: 'pending',
    invitedUserIds: [],
    alreadyMemberUserIds: [],
    pendingUserIds: ['colleague-1'],
  });
  renderDialog();

  await chooseProjectAndTitle();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Elaine Tan/ }));
  fireEvent.click(screen.getByRole('button', { name: 'com_social_rooms_create_button' }));

  expect(await screen.findByRole('status')).toHaveTextContent(
    'com_social_room_members_invite_pending',
  );
  fireEvent.click(await screen.findByRole('button', { name: 'com_social_rooms_open' }));
  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/social/rooms/room-1'),
  );
  expect(dataService.createSocialRoom).toHaveBeenCalledTimes(1);
});

it('shows invitee loading failures with a retry action', async () => {
  jest
    .mocked(dataService.searchSocialRoomInvitees)
    .mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValueOnce({
      items: [],
      coverage: 'complete',
      hasMore: false,
      nextCursor: null,
    });
  renderDialog();

  fireEvent.click(screen.getByRole('combobox', { name: 'com_social_rooms_project_label' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Hillcrest' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_room_members_load_error');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('status')).toHaveTextContent('com_social_room_members_empty');
  await waitFor(() => expect(dataService.searchSocialRoomInvitees).toHaveBeenCalledTimes(2));
});
