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
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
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
