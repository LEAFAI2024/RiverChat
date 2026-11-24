import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, DynamicQueryKeys, MutationKeys } from 'librechat-data-provider';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogFooter,
  OGDialogHeader,
  OGDialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '@librechat/client';
import type {
  CreateSocialRoomResponse,
  InviteSocialRoomMembersResponse,
  SocialRoomInviteesPage,
  SocialRoomsResponse,
  SocialRoomSummary,
} from 'librechat-data-provider';
import type { FormEvent, ReactNode } from 'react';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useAuthContext, useLocalize } from '~/hooks';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const INVITE_REQUEST_SIZE = 50;

export default function CreateRoomDialog({ open, onOpenChange }: Props) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const lifecycle = useOptionalLeafLifecycle();
  const { user } = useAuthContext();
  const [title, setTitle] = useState('');
  const [groupId, setGroupId] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Map<string, string>>(() => new Map());
  const [creationAttempted, setCreationAttempted] = useState(false);
  const [idempotencyError, setIdempotencyError] = useState(false);
  const [createdRoom, setCreatedRoom] = useState<CreateSocialRoomResponse | null>(null);
  const idempotencyKey = useRef<string | null>(null);
  const roomsKey = DynamicQueryKeys.socialRooms(user?.id ?? '');
  const groups = (lifecycle?.context.data?.groups ?? []).filter((group) =>
    ['FRESH', 'CACHED'].includes(group.state),
  );
  const hasSelectedGroup = groups.some((group) => group.groupId === groupId);
  const normalizedSearch = search.trim();
  const inviteesQuery = useInfiniteQuery<SocialRoomInviteesPage>(
    DynamicQueryKeys.socialRoomInvitees(user?.id ?? '', groupId, normalizedSearch),
    ({ pageParam }: { pageParam?: unknown }) =>
      dataService.searchSocialRoomInvitees({
        groupId,
        search: normalizedSearch,
        cursor: typeof pageParam === 'string' ? pageParam : undefined,
      }),
    {
      enabled: open && user?.provider === 'leaf' && !!user.id && !!groupId,
      retry: false,
      getNextPageParam: (page) => (page.hasMore ? page.nextCursor : undefined),
    },
  );
  const invitees = useMemo(() => {
    const entries = inviteesQuery.data?.pages.flatMap((page) => page.items) ?? [];
    return [...new Map(entries.map((entry) => [entry.userId, entry])).values()];
  }, [inviteesQuery.data]);
  const hasPartialCoverage =
    inviteesQuery.data?.pages.some((page) => page.coverage === 'partial') ?? false;
  const createRoom = useMutation<
    CreateSocialRoomResponse,
    Error,
    { title: string; groupId: string; idempotencyKey: string }
  >(
    (input) =>
      dataService.createSocialRoom({
        idempotencyKey: input.idempotencyKey,
        title: input.title,
        scopeKind: 'leaf_group',
        groupId: input.groupId,
      }),
    { mutationKey: [MutationKeys.socialRoomCreate] },
  );
  const inviteMembers = useMutation<
    InviteSocialRoomMembersResponse,
    Error,
    { roomId: string; userIds: string[] }
  >(
    async ({ roomId, userIds }) => {
      const invitedUserIds: string[] = [];
      const alreadyMemberUserIds: string[] = [];
      const pendingUserIds: string[] = [];
      for (let index = 0; index < userIds.length; index += INVITE_REQUEST_SIZE) {
        const response = await dataService.inviteSocialRoomMembers(
          roomId,
          userIds.slice(index, index + INVITE_REQUEST_SIZE),
        );
        invitedUserIds.push(...response.invitedUserIds);
        alreadyMemberUserIds.push(...response.alreadyMemberUserIds);
        pendingUserIds.push(...response.pendingUserIds);
      }
      return {
        status: pendingUserIds.length ? 'pending' : 'complete',
        invitedUserIds: [...new Set(invitedUserIds)],
        alreadyMemberUserIds: [...new Set(alreadyMemberUserIds)],
        pendingUserIds: [...new Set(pendingUserIds)],
      };
    },
    { mutationKey: [MutationKeys.socialRoomInvite, user?.id ?? ''] },
  );

  const reset = () => {
    setTitle('');
    setGroupId('');
    setSearch('');
    setSelected(new Map());
    setCreationAttempted(false);
    setIdempotencyError(false);
    idempotencyKey.current = null;
    setCreatedRoom(null);
    createRoom.reset();
    inviteMembers.reset();
  };

  const openCreatedRoom = (room: CreateSocialRoomResponse) => {
    const roomPath = `/social/rooms/${encodeURIComponent(room.roomId)}`;
    reset();
    onOpenChange(false);
    navigate(roomPath);
  };

  const closeDialog = (nextOpen: boolean) => {
    if (!nextOpen && (createRoom.isLoading || inviteMembers.isLoading)) return;
    if (!nextOpen && !creationAttempted) reset();
    onOpenChange(nextOpen);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!hasSelectedGroup || createRoom.isLoading || inviteMembers.isLoading) return;

    let room = createdRoom;
    if (!room) {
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
      setCreationAttempted(true);
      try {
        room = await createRoom.mutateAsync({ title: title.trim(), groupId, idempotencyKey: key });
      } catch {
        return;
      }
      setCreatedRoom(room);
      const currentRooms = queryClient.getQueryData<SocialRoomsResponse>(roomsKey);
      const roomSummary: SocialRoomSummary = { ...room, groupId };
      queryClient.setQueryData<SocialRoomsResponse>(roomsKey, {
        ...(currentRooms ?? { rooms: [] }),
        rooms: [
          roomSummary,
          ...(currentRooms?.rooms.filter((entry) => entry.roomId !== roomSummary.roomId) ?? []),
        ],
      });
      void queryClient.invalidateQueries(roomsKey);
    }

    const userIds = [...selected.keys()];
    if (userIds.length === 0) {
      openCreatedRoom(room);
      return;
    }

    try {
      const result = await inviteMembers.mutateAsync({ roomId: room.roomId, userIds });
      await Promise.all([
        queryClient.invalidateQueries(roomsKey),
        queryClient.invalidateQueries(
          DynamicQueryKeys.socialRoomInviteesPrefix(user?.id ?? '', groupId),
        ),
      ]);
      const pendingIds = new Set(result.pendingUserIds);
      if (result.status === 'pending') {
        setSelected((current) => new Map([...current].filter(([id]) => pendingIds.has(id))));
        return;
      }
      openCreatedRoom(room);
    } catch {
      // The group is already created. Keep its id and the same invite selection so retrying
      // checks the existing room instead of creating a second one.
    }
  };

  const busy = createRoom.isLoading || inviteMembers.isLoading;
  const locked = creationAttempted || createdRoom !== null;
  const pendingInvites = inviteMembers.data?.pendingUserIds.length ?? 0;
  let createButtonLabel = localize('com_social_rooms_create_button');
  if (createRoom.isLoading) {
    createButtonLabel = localize('com_social_rooms_creating');
  } else if (inviteMembers.isLoading) {
    createButtonLabel = localize('com_social_room_members_inviting');
  } else if (createdRoom && selected.size > 0) {
    createButtonLabel = localize('com_social_room_members_invite_retry');
  } else if (createdRoom) {
    createButtonLabel = localize('com_social_rooms_open');
  } else if (creationAttempted && createRoom.isError) {
    createButtonLabel = localize('com_social_rooms_create_retry');
  }

  let inviteesContent: ReactNode = null;
  if (inviteesQuery.isLoading) {
    inviteesContent = (
      <p className="text-text-secondary text-sm" role="status">
        {localize('com_social_room_members_loading')}
      </p>
    );
  } else if (inviteesQuery.isError) {
    inviteesContent = (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <p className="text-text-secondary text-sm">
          {localize('com_social_room_members_load_error')}
        </p>
        <Button type="button" variant="outline" onClick={() => void inviteesQuery.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  } else if (groupId && invitees.length === 0) {
    inviteesContent = (
      <p className="text-text-secondary text-sm" role="status">
        {localize('com_social_room_members_empty')}
      </p>
    );
  } else if (invitees.length > 0) {
    inviteesContent = (
      <ul className="border-border-light divide-border-light max-h-52 divide-y overflow-y-auto rounded-md border">
        {invitees.map((candidate) => {
          const checked = selected.has(candidate.userId);
          return (
            <li key={candidate.userId}>
              <label className="text-text-primary flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={locked}
                  onChange={(event) => {
                    setSelected((current) => {
                      const next = new Map(current);
                      if (event.target.checked) {
                        next.set(candidate.userId, candidate.displayName);
                      } else {
                        next.delete(candidate.userId);
                      }
                      return next;
                    });
                  }}
                  className="accent-text-primary h-4 w-4 shrink-0"
                />
                <span className="flex min-w-0 flex-col">
                  <span>
                    {candidate.displayName || localize('com_social_room_members_unknown')}
                  </span>
                  {candidate.email ? (
                    <span className="text-text-secondary text-xs">{candidate.email}</span>
                  ) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <OGDialog open={open} onOpenChange={closeDialog}>
      <OGDialogContent className="max-h-[90dvh] w-11/12 max-w-xl overflow-y-auto">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_social_rooms_create_title')}</OGDialogTitle>
          <OGDialogDescription>
            {localize('com_social_rooms_dialog_description')}
          </OGDialogDescription>
        </OGDialogHeader>

        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="social-room-title">{localize('com_social_rooms_title_label')}</Label>
            <Input
              id="social-room-title"
              autoComplete="off"
              maxLength={100}
              required
              value={title}
              disabled={locked}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="social-room-project">
              {localize('com_social_rooms_project_label')}
            </Label>
            <Select
              value={groupId}
              disabled={locked || groups.length === 0}
              onValueChange={(value) => {
                setGroupId(value);
                setSearch('');
                setSelected(new Map());
              }}
            >
              <SelectTrigger
                id="social-room-project"
                aria-label={localize('com_social_rooms_project_label')}
              >
                <SelectValue placeholder={localize('com_social_rooms_choose_project')} />
              </SelectTrigger>
              <SelectContent>
                {groups.map((group) => (
                  <SelectItem key={group.groupId} value={group.groupId}>
                    {group.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {lifecycle && !lifecycle.context.data && !lifecycle.context.isError ? (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_social_rooms_projects_loading')}
            </p>
          ) : null}
          {lifecycle?.context.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <p className="text-text-secondary text-sm">
                {localize('com_social_rooms_projects_error')}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void lifecycle.context.refetch()}
              >
                {localize('com_ui_leaf_retry')}
              </Button>
            </div>
          ) : null}
          {(!lifecycle || (lifecycle.context.data && groups.length === 0)) && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_social_rooms_no_projects')}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="social-room-members-search">
              {localize('com_social_room_members_search_label')}
            </Label>
            <Input
              id="social-room-members-search"
              type="search"
              maxLength={100}
              autoComplete="off"
              disabled={!groupId || locked}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={localize('com_social_room_members_search_placeholder')}
            />
          </div>

          {hasPartialCoverage ? (
            <p className="text-text-secondary text-sm" role="status">
              {localize('com_social_room_members_partial_coverage')}
            </p>
          ) : null}
          {inviteesContent}

          {inviteesQuery.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={inviteesQuery.isFetchingNextPage || locked}
              onClick={() => void inviteesQuery.fetchNextPage()}
            >
              {inviteesQuery.isFetchingNextPage
                ? localize('com_social_room_members_loading_more')
                : localize('com_social_room_members_load_more')}
            </Button>
          ) : null}

          {selected.size > 0 ? (
            <p className="text-text-secondary text-sm" aria-live="polite">
              {localize('com_social_room_members_selected', { count: selected.size })}
            </p>
          ) : null}
          {createRoom.isError ? (
            <p role="alert" className="text-text-secondary text-sm">
              {localize('com_social_rooms_create_error')}
            </p>
          ) : null}
          {idempotencyError ? (
            <p role="alert" className="text-text-secondary text-sm">
              {localize('com_social_rooms_create_unavailable')}
            </p>
          ) : null}
          {inviteMembers.isError ? (
            <p role="alert" className="text-text-secondary text-sm">
              {localize('com_social_rooms_invite_error')}
            </p>
          ) : null}
          {pendingInvites > 0 ? (
            <p role="status" className="text-text-secondary text-sm" aria-live="polite">
              {localize('com_social_room_members_invite_pending', {
                invited: inviteMembers.data?.invitedUserIds.length ?? 0,
                pending: pendingInvites,
              })}
            </p>
          ) : null}

          <OGDialogFooter>
            {createdRoom ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => openCreatedRoom(createdRoom)}
              >
                {localize('com_social_rooms_open')}
              </Button>
            ) : null}
            <Button
              type="submit"
              disabled={
                busy ||
                (!createdRoom && (!title.trim() || !hasSelectedGroup)) ||
                (createdRoom !== null && selected.size === 0)
              }
            >
              {busy ? <Spinner className="size-4" /> : null}
              {createButtonLabel}
            </Button>
          </OGDialogFooter>
        </form>
      </OGDialogContent>
    </OGDialog>
  );
}
