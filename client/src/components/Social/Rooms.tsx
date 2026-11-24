import { Button } from '@librechat/client';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useNavigate } from 'react-router-dom';
import { dataService, DynamicQueryKeys } from 'librechat-data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { openSocialRoomCreateDialog } from './events';

export default function Rooms() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const roomsQuery = useQuery(
    DynamicQueryKeys.socialRooms(user?.id ?? ''),
    () => dataService.listSocialRooms(),
    {
      enabled: user?.provider === 'leaf' && !!user.id,
      retry: false,
    },
  );

  if (user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h1 className="text-text-primary text-3xl font-semibold">
            {localize('com_social_rooms_title')}
          </h1>
          <p className="text-text-secondary">{localize('com_social_rooms_description')}</p>
          <p className="text-text-secondary">{localize('com_social_rooms_readiness')}</p>
        </div>
        <Button onClick={openSocialRoomCreateDialog}>
          {localize('com_social_rooms_new_chat')}
        </Button>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-text-primary text-xl font-semibold">
          {localize('com_social_rooms_list_title')}
        </h2>
        {roomsQuery.isLoading ? (
          <p role="status" className="text-text-secondary">
            {localize('com_social_rooms_loading')}
          </p>
        ) : null}
        {roomsQuery.isError ? (
          <div role="alert" className="text-text-primary flex flex-wrap items-center gap-3">
            <span>{localize('com_social_rooms_load_error')}</span>
            <Button variant="outline" onClick={() => void roomsQuery.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        ) : null}
        {roomsQuery.data?.unavailableRoomCount ? (
          <p role="status" className="text-text-secondary">
            {localize('com_social_rooms_unavailable_count', {
              count: roomsQuery.data.unavailableRoomCount,
            })}
          </p>
        ) : null}
        {roomsQuery.data && roomsQuery.data.rooms.length === 0 ? (
          <p className="text-text-secondary">{localize('com_social_rooms_empty')}</p>
        ) : null}
        <ul className="flex flex-col">
          {roomsQuery.data?.rooms.map((room) => (
            <li key={room.roomId} className="border-border-light border-b py-3 first:border-t">
              <button
                type="button"
                className="text-text-primary hover:bg-surface-hover focus-visible:ring-border-heavy w-full rounded-lg p-3 text-left focus-visible:ring-2"
                onClick={() => navigate(`/social/rooms/${encodeURIComponent(room.roomId)}`)}
              >
                <span className="block font-semibold">
                  {room.title || localize('com_social_rooms_untitled')}
                </span>
                <span className="text-text-secondary mt-1 block text-sm">
                  {localize('com_social_rooms_open')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
