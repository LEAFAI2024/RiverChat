import { useEffect, useMemo, useState } from 'react';
import { Button, Input, Label } from '@librechat/client';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, DynamicQueryKeys, MutationKeys } from 'librechat-data-provider';
import type { InviteSocialRoomMembersResponse } from 'librechat-data-provider';
import type { QueryKey } from '@tanstack/react-query';
import { useLocalize } from '~/hooks';

type DirectoryCursor = string;
const INVITE_REQUEST_SIZE = 50;

export type RoomMemberCandidate = {
  userId: string;
  displayName: string;
  email?: string;
};

export type RoomMemberDirectoryPage = {
  items: RoomMemberCandidate[];
  nextCursor?: DirectoryCursor | null;
  coverage?: 'complete' | 'partial';
};

export type RoomMemberDirectory = {
  queryKey: (userId: string, groupId: string, search: string) => QueryKey;
  queryPrefix: (userId: string, groupId: string) => QueryKey;
  search: (input: {
    groupId: string;
    search: string;
    cursor?: DirectoryCursor;
  }) => Promise<RoomMemberDirectoryPage>;
};

type Props = {
  roomId: string;
  groupId: string;
  userId: string;
  directory: RoomMemberDirectory;
};

function parseDirectoryCursor(value: unknown): DirectoryCursor | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIncompleteDirectoryError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const response = error.response;
  if (!isRecord(response) || !isRecord(response.data)) return false;
  return response.data.error_code === 'CONTACTS_DIRECTORY_INCOMPLETE';
}

export default function RoomMembers({ roomId, groupId, userId, directory }: Props) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Map<string, string>>(() => new Map());
  const [inviteNotice, setInviteNotice] = useState('');
  const normalizedSearch = search.trim();

  const membersQuery = useInfiniteQuery(
    directory.queryKey(userId, groupId, normalizedSearch),
    ({ pageParam }: { pageParam?: unknown }) =>
      directory.search({
        groupId,
        search: normalizedSearch,
        cursor: parseDirectoryCursor(pageParam),
      }),
    {
      enabled: Boolean(userId && groupId),
      retry: false,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    },
  );

  const candidates = useMemo(() => {
    const entries = membersQuery.data?.pages.flatMap((page) => page.items) ?? [];
    return [...new Map(entries.map((entry) => [entry.userId, entry])).values()];
  }, [membersQuery.data]);
  const hasCompleteCoverage =
    (membersQuery.data?.pages.length ?? 0) > 0 &&
    membersQuery.data?.pages.every((page) => page.coverage === 'complete');
  const incompleteDirectory =
    membersQuery.data?.pages.some((page) => page.coverage === 'partial') === true ||
    isIncompleteDirectoryError(membersQuery.error);
  const rosterUnavailable =
    membersQuery.isError || (membersQuery.data !== undefined && !hasCompleteCoverage);
  useEffect(() => {
    if (!rosterUnavailable) return;
    setSelected(new Map());
    setInviteNotice('');
  }, [rosterUnavailable]);
  const rosterErrorMessage = localize(
    incompleteDirectory
      ? 'com_social_room_members_incomplete'
      : 'com_social_room_members_load_error',
  );
  const loadMoreButton = membersQuery.hasNextPage && !rosterUnavailable ? (
    <Button
      variant="outline"
      className="self-start"
      disabled={membersQuery.isFetchingNextPage}
      onClick={() => void membersQuery.fetchNextPage()}
    >
      {membersQuery.isFetchingNextPage
        ? localize('com_social_room_members_loading_more')
        : localize('com_social_room_members_load_more')}
    </Button>
  ) : null;

  const invite = useMutation<InviteSocialRoomMembersResponse, Error, string[]>(
    async (userIds) => {
      const invitedUserIds: string[] = [];
      const alreadyMemberUserIds: string[] = [];
      const pendingUserIds: string[] = [];
      for (let index = 0; index < userIds.length; index += INVITE_REQUEST_SIZE) {
        const result = await dataService.inviteSocialRoomMembers(
          roomId,
          userIds.slice(index, index + INVITE_REQUEST_SIZE),
        );
        invitedUserIds.push(...result.invitedUserIds);
        alreadyMemberUserIds.push(...result.alreadyMemberUserIds);
        pendingUserIds.push(...result.pendingUserIds);
      }
      return {
        status: pendingUserIds.length ? 'pending' : 'complete',
        invitedUserIds: [...new Set(invitedUserIds)],
        alreadyMemberUserIds: [...new Set(alreadyMemberUserIds)],
        pendingUserIds: [...new Set(pendingUserIds)],
      };
    },
    {
      mutationKey: [MutationKeys.socialRoomInvite, userId, roomId],
      onSuccess: async (result) => {
        setSelected((current) => {
          const remaining = new Map(current);
          [...result.invitedUserIds, ...result.alreadyMemberUserIds].forEach((id) =>
            remaining.delete(id),
          );
          return remaining;
        });
        setInviteNotice(
          result.status === 'pending'
            ? localize('com_social_room_members_invite_pending', {
                invited: result.invitedUserIds.length,
                pending: result.pendingUserIds.length,
              })
            : localize('com_social_room_members_invite_success', {
                invited: result.invitedUserIds.length,
                already: result.alreadyMemberUserIds.length,
              }),
        );
        await Promise.all([
          queryClient.invalidateQueries(DynamicQueryKeys.socialRooms(userId)),
          queryClient.invalidateQueries(directory.queryPrefix(userId, groupId)),
        ]);
      },
      onError: () => setInviteNotice(''),
    },
  );

  const toggleCandidate = (candidate: RoomMemberCandidate, checked: boolean) => {
    setInviteNotice('');
    setSelected((current) => {
      const next = new Map(current);
      if (checked) next.set(candidate.userId, candidate.displayName);
      else next.delete(candidate.userId);
      return next;
    });
  };

  const inviteSelected = () => {
    if (selected.size === 0 || invite.isLoading) return;
    invite.mutate([...selected.keys()]);
  };

  return (
    <section className="border-border-light bg-surface-primary flex flex-col gap-4 rounded-xl border p-4">
      <div>
        <h2 className="text-text-primary text-lg font-semibold">
          {localize('com_social_room_members_title')}
        </h2>
        <p className="text-text-secondary mt-1 text-sm">
          {localize('com_social_room_members_description')}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`room-members-search-${roomId}`}>
          {localize('com_social_room_members_search_label')}
        </Label>
        <Input
          id={`room-members-search-${roomId}`}
          type="search"
          maxLength={100}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setInviteNotice('');
          }}
          placeholder={localize('com_social_room_members_search_placeholder')}
          autoComplete="off"
        />
      </div>

      {membersQuery.isLoading ? (
        <p className="text-text-secondary text-sm" role="status">
          {localize('com_social_room_members_loading')}
        </p>
      ) : membersQuery.isError && !membersQuery.data ? (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="text-text-secondary text-sm">{rosterErrorMessage}</p>
          <Button variant="outline" onClick={() => void membersQuery.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      ) : rosterUnavailable ? (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="text-text-secondary text-sm">{rosterErrorMessage}</p>
          <Button variant="outline" onClick={() => void membersQuery.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      ) : candidates.length === 0 ? (
        <>
          <p className="text-text-secondary text-sm" role="status">
            {localize(
              membersQuery.hasNextPage
                ? 'com_social_room_members_page_empty'
                : 'com_social_room_members_empty',
            )}
          </p>
          {loadMoreButton}
        </>
      ) : (
        <>
          <ul className="border-border-light divide-border-light divide-y rounded-md border">
            {candidates.map((candidate) => {
              const checked = selected.has(candidate.userId);
              return (
                <li key={candidate.userId}>
                  <label className="text-text-primary flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => toggleCandidate(candidate, event.target.checked)}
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

          {loadMoreButton}
        </>
      )}

      {selected.size > 0 ? (
        <div className="flex flex-col gap-2" aria-live="polite">
          <p className="text-text-secondary text-sm">
            {localize('com_social_room_members_selected', { count: selected.size })}
          </p>
          <ul className="flex flex-wrap gap-2">
            {[...selected.entries()].map(([id, name]) => (
              <li key={id}>
                <button
                  type="button"
                  className="border-border-medium text-text-primary hover:bg-surface-hover rounded-full border px-3 py-1 text-sm"
                  aria-label={localize('com_social_room_members_remove', { name })}
                  onClick={() => {
                    setSelected((current) => {
                      const next = new Map(current);
                      next.delete(id);
                      return next;
                    });
                    setInviteNotice('');
                  }}
                >
                  {name} ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {inviteNotice ? (
        <p className="text-text-secondary text-sm" role="status" aria-live="polite">
          {inviteNotice}
        </p>
      ) : null}

      {invite.isError ? (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="text-text-secondary text-sm">
            {localize('com_social_room_members_invite_error')}
          </p>
        </div>
      ) : null}

      <Button
        className="self-start"
        disabled={selected.size === 0 || invite.isLoading || rosterUnavailable}
        onClick={inviteSelected}
      >
        {invite.isLoading
          ? localize('com_social_room_members_inviting')
          : localize(
              invite.isError || invite.data?.status === 'pending'
                ? 'com_social_room_members_invite_retry'
                : 'com_social_room_members_invite',
            )}
      </Button>
    </section>
  );
}
