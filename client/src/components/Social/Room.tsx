import { Button } from '@librechat/client';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { dataService, DynamicQueryKeys } from 'librechat-data-provider';
import type { RoomMemberDirectory } from './RoomMembers';
import { useAuthContext, useLocalize } from '~/hooks';
import RoomMembers from './RoomMembers';
import RoomChat from './RoomChat';

const roomMemberDirectory: RoomMemberDirectory = {
  queryKey: DynamicQueryKeys.socialRoomInvitees,
  queryPrefix: DynamicQueryKeys.socialRoomInviteesPrefix,
  search: dataService.searchSocialRoomInvitees,
};

export default function Room() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { roomId = '' } = useParams();
  const roomsQuery = useQuery(
    DynamicQueryKeys.socialRooms(user?.id ?? ''),
    () => dataService.listSocialRooms(),
    { enabled: user?.provider === 'leaf' && !!user.id, retry: false },
  );

  if (user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;

  if (roomsQuery.isLoading)
    return (
      <p role="status" className="text-text-secondary p-6">
        {localize('com_social_rooms_loading')}
      </p>
    );
  if (roomsQuery.isError)
    return (
      <main className="text-text-primary flex flex-col gap-4 p-6" role="alert">
        <p>{localize('com_social_rooms_load_error')}</p>
        <Button variant="outline" onClick={() => void roomsQuery.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </main>
    );

  const room = roomsQuery.data?.rooms.find((entry) => entry.roomId === roomId);
  if (!room)
    return (
      <main className="text-text-primary flex flex-col gap-4 p-6" role="status">
        <p>{localize('com_social_rooms_not_found')}</p>
        <Button variant="outline" onClick={() => navigate('/social/rooms')}>
          {localize('com_social_rooms_back')}
        </Button>
      </main>
    );

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
      <Button
        variant="outline"
        className="self-start"
        onClick={() => navigate('/social/rooms')}
      >
        {localize('com_social_rooms_back')}
      </Button>
      <header className="flex flex-col gap-2">
        <h1 className="text-text-primary text-3xl font-semibold">
          {room.title || localize('com_social_rooms_untitled')}
        </h1>
        <p className="text-text-secondary">{localize('com_social_rooms_detail_description')}</p>
      </header>
      {room.openIMGroupId ? (
        <RoomChat roomId={room.roomId} openIMGroupId={room.openIMGroupId} />
      ) : (
        <p className="text-text-primary" role="alert">
          {localize('com_social_room_chat_group_unavailable')}
        </p>
      )}
      {room.groupId ? (
        <RoomMembers
          roomId={room.roomId}
          groupId={room.groupId}
          userId={user?.id ?? ''}
          directory={roomMemberDirectory}
        />
      ) : null}
    </main>
  );
}
