import { dataService } from 'librechat-data-provider';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RoomMembers, { type RoomMemberDirectory } from './RoomMembers';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      inviteSocialRoomMembers: jest.fn(),
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock(
  '@librechat/client',
  () => {
    const React = jest.requireActual('react');
    return {
      Button: ({ children, variant: _variant, size: _size, ...props }) =>
        React.createElement('button', props, children),
      Input: (props) => React.createElement('input', props),
      Label: ({ children, ...props }) => React.createElement('label', props, children),
    };
  },
  { virtual: true },
);

function directory(page: { items: Array<{ userId: string; displayName: string; email?: string }>; coverage: 'complete' | 'partial'; nextCursor: string | null }) {
  return {
    queryKey: (_userId: string, groupId: string, search: string) => ['invitees', groupId, search],
    queryPrefix: (_userId: string, groupId: string) => ['invitees', groupId],
    search: jest.fn(async () => page),
  } satisfies RoomMemberDirectory;
}

function renderMembers(memberDirectory: RoomMemberDirectory) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RoomMembers roomId="room-1" groupId="764" userId="owner-1" directory={memberDirectory} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.mocked(dataService.inviteSocialRoomMembers).mockReset();
});

it('lets the owner add an eligible Project member after creating the room', async () => {
  const memberDirectory = directory({
    items: [{ userId: 'member-1', displayName: 'Teow', email: 'teow@example.test' }],
    coverage: 'complete',
    nextCursor: null,
  });
  jest.mocked(dataService.inviteSocialRoomMembers).mockResolvedValue({
    status: 'complete',
    invitedUserIds: ['member-1'],
    alreadyMemberUserIds: [],
    pendingUserIds: [],
  });
  renderMembers(memberDirectory);

  expect(await screen.findByText('Teow')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: /Teow/ }));
  fireEvent.click(screen.getByRole('button', { name: 'com_social_room_members_invite' }));

  await waitFor(() =>
    expect(dataService.inviteSocialRoomMembers).toHaveBeenCalledWith('room-1', ['member-1']),
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    'com_social_room_members_invite_success',
  );
});

it('fails closed with a repair action when the Project invitee directory is incomplete', async () => {
  const memberDirectory = {
    ...directory({ items: [], coverage: 'complete', nextCursor: null }),
    search: jest.fn(async () => {
      throw Object.assign(new Error('directory incomplete'), {
        response: { data: { error_code: 'CONTACTS_DIRECTORY_INCOMPLETE' } },
      });
    }),
  } satisfies RoomMemberDirectory;
  renderMembers(memberDirectory);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_social_room_members_incomplete',
  );
  expect(screen.queryByRole('checkbox', { name: /Teow/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'com_social_room_members_invite' })).toBeDisabled();
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
});

it('does not expose a partial page even if an upstream returns one', async () => {
  const memberDirectory = directory({
    items: [{ userId: 'member-1', displayName: 'Teow', email: 'teow@example.test' }],
    coverage: 'partial',
    nextCursor: null,
  });
  renderMembers(memberDirectory);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_social_room_members_incomplete',
  );
  expect(screen.queryByRole('checkbox', { name: /Teow/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'com_social_room_members_invite' })).toBeDisabled();
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
});

it('clears earlier selections if a later directory page cannot be verified', async () => {
  const search = jest.fn<
    ReturnType<RoomMemberDirectory['search']>,
    Parameters<RoomMemberDirectory['search']>
  >();
  search
    .mockResolvedValueOnce({
      items: [{ userId: 'member-1', displayName: 'Teow', email: 'teow@example.test' }],
      coverage: 'complete',
      nextCursor: 'next-page',
    })
    .mockRejectedValueOnce(
      Object.assign(new Error('directory incomplete'), {
        response: { data: { error_code: 'CONTACTS_DIRECTORY_INCOMPLETE' } },
      }),
    );
  const memberDirectory = {
    queryKey: (_userId: string, groupId: string, search: string) => ['invitees', groupId, search],
    queryPrefix: (_userId: string, groupId: string) => ['invitees', groupId],
    search,
  } satisfies RoomMemberDirectory;
  renderMembers(memberDirectory);

  expect(await screen.findByText('Teow')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: /Teow/ }));
  expect(screen.getByText('Teow ×')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_social_room_members_load_more' }));

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_social_room_members_incomplete',
  );
  await waitFor(() => expect(screen.queryByText('Teow ×')).toBeNull());
  expect(screen.getByRole('button', { name: 'com_social_room_members_invite' })).toBeDisabled();
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
});
