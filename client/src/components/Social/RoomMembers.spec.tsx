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

it('does not offer or invite candidates when Project roster coverage is partial', async () => {
  const memberDirectory = directory({
    items: [{ userId: 'member-1', displayName: 'Teow', email: 'teow@example.test' }],
    coverage: 'partial',
    nextCursor: null,
  });
  renderMembers(memberDirectory);

  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_room_members_load_error');
  expect(screen.queryByRole('checkbox', { name: /Teow/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'com_social_room_members_invite' })).toBeDisabled();
  expect(dataService.inviteSocialRoomMembers).not.toHaveBeenCalled();
});
