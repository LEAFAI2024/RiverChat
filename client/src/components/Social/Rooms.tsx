import { useRef, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { Navigate, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, DynamicQueryKeys, MutationKeys } from 'librechat-data-provider';
import type { SocialRoomsResponse } from 'librechat-data-provider';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useAuthContext, useLocalize } from '~/hooks';

export default function Rooms() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  const [title, setTitle] = useState('');
  const [groupId, setGroupId] = useState('');
  const [idempotencyError, setIdempotencyError] = useState(false);
  const idempotencyKey = useRef<string | null>(null);
  const roomsKey = DynamicQueryKeys.socialRooms(user?.id ?? '');
  const roomsQuery = useQuery(roomsKey, () => dataService.listSocialRooms(), {
    enabled: user?.provider === 'leaf' && !!user.id,
    retry: false,
  });
  if (user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  const groups = (lifecycle?.context.data?.groups ?? []).filter((group) =>
    ['FRESH', 'CACHED'].includes(group.state),
  );
  const hasSelectedGroup = groups.some((group) => group.groupId === groupId);
  const createRoom = useMutation(
    (input: { title: string; groupId: string; idempotencyKey: string }) =>
      dataService.createSocialRoom({
        idempotencyKey: input.idempotencyKey,
        title: input.title,
        scopeKind: 'leaf_group',
        groupId: input.groupId,
      }),
    {
      mutationKey: [MutationKeys.socialRoomCreate],
      onSuccess: async (room, variables) => {
        idempotencyKey.current = null;
        const currentRooms = queryClient.getQueryData<SocialRoomsResponse>(roomsKey);
        const roomSummary = { ...room, groupId: variables.groupId };
        queryClient.setQueryData<SocialRoomsResponse>(roomsKey, {
          ...(currentRooms ?? { rooms: [] }),
          rooms: [
            roomSummary,
            ...(currentRooms?.rooms.filter((entry) => entry.roomId !== roomSummary.roomId) ?? []),
          ],
        });
        await queryClient.invalidateQueries(roomsKey);
        navigate(`/social/rooms/${encodeURIComponent(room.roomId)}`);
      },
    },
  );

  const submit = () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || !hasSelectedGroup || createRoom.isLoading) return;
    let key = idempotencyKey.current;
    if (key === null) {
      try {
        key = window.crypto.randomUUID();
        idempotencyKey.current = key;
      } catch {
        setIdempotencyError(true);
        return;
      }
    }
    createRoom.mutate({ title: cleanTitle, groupId, idempotencyKey: key });
  };

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-text-primary text-3xl font-semibold">
          {localize('com_social_rooms_title')}
        </h1>
        <p className="text-text-secondary">{localize('com_social_rooms_description')}</p>
        <p className="text-text-secondary text-sm">{localize('com_social_rooms_readiness')}</p>
      </header>

      <form
        className="border-border-light bg-surface-secondary flex flex-col gap-4 rounded-2xl border p-4 md:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <h2 className="text-text-primary text-xl font-semibold">
          {localize('com_social_rooms_create_title')}
        </h2>
        <label className="flex flex-col gap-2">
          <span className="text-text-primary">{localize('com_social_rooms_title_label')}</span>
          <input
            aria-label={localize('com_social_rooms_title_label')}
            autoComplete="off"
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
            disabled={createRoom.isLoading}
            maxLength={100}
            required
            value={title}
            onChange={(event) => {
              idempotencyKey.current = null;
              setIdempotencyError(false);
              createRoom.reset();
              setTitle(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-text-primary">{localize('com_social_rooms_project_label')}</span>
          <select
            aria-label={localize('com_social_rooms_project_label')}
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
            disabled={createRoom.isLoading || !groups.length}
            required
            value={groupId}
            onChange={(event) => {
              idempotencyKey.current = null;
              setIdempotencyError(false);
              createRoom.reset();
              setGroupId(event.target.value);
            }}
          >
            <option value="">{localize('com_social_rooms_choose_project')}</option>
            {groups.map((group) => (
              <option key={group.groupId} value={group.groupId}>
                {group.name}
              </option>
            ))}
          </select>
        </label>
        {lifecycle && !lifecycle.context.data && !lifecycle.context.isError ? (
          <p role="status" className="text-text-secondary">
            {localize('com_social_rooms_projects_loading')}
          </p>
        ) : null}
        {lifecycle?.context.isError ? (
          <div role="alert" className="text-text-primary flex flex-wrap items-center gap-3">
            <span>{localize('com_social_rooms_projects_error')}</span>
            <Button variant="outline" onClick={() => void lifecycle.context.refetch()}>
              {localize('com_ui_leaf_retry')}
            </Button>
          </div>
        ) : null}
        {(!lifecycle || (lifecycle.context.data && groups.length === 0)) && (
          <p role="status" className="text-text-secondary">
            {localize('com_social_rooms_no_projects')}
          </p>
        )}
        {createRoom.isError ? (
          <p role="alert" className="text-text-primary">
            {localize('com_social_rooms_create_error')}
          </p>
        ) : null}
        {idempotencyError ? (
          <p role="alert" className="text-text-primary">
            {localize('com_social_rooms_create_unavailable')}
          </p>
        ) : null}
        <div>
          <Button
            type="submit"
            disabled={!title.trim() || !hasSelectedGroup || createRoom.isLoading}
          >
            {createRoom.isLoading ? <Spinner className="size-4" /> : null}
            {localize('com_social_rooms_create_button')}
          </Button>
        </div>
      </form>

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
                className="text-text-primary hover:bg-surface-hover focus-visible:ring-ring w-full rounded-lg p-3 text-left focus-visible:ring-2"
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
