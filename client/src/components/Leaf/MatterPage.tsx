import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@librechat/client';
import {
  createMatter,
  getMatterDetail,
  getMatterList,
  PermissionTypes,
  Permissions,
  QueryKeys,
} from 'librechat-data-provider';
import type { MatterSelection } from 'librechat-data-provider';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { currentContext } from '~/data-provider/Leaf/context';
import { useAuthContext, useLocalize } from '~/hooks';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import MatterWorkspace from './Matter';
import type { MatterLoad, MatterListItem } from './Matter';

export default function MatterPage() {
  const [mode, setMode] = useState<'project' | 'personal'>('project');
  const localize = useLocalize();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-2 px-4 pt-2" aria-label={localize('com_ui_matter_scope')}>
        <Button
          type="button"
          variant={mode === 'project' ? undefined : 'outline'}
          aria-pressed={mode === 'project'}
          onClick={() => setMode('project')}
        >
          {localize('com_ui_matter_current_project')}
        </Button>
        <Button
          type="button"
          variant={mode === 'personal' ? undefined : 'outline'}
          aria-pressed={mode === 'personal'}
          onClick={() => setMode('personal')}
        >
          {localize('com_ui_matter_personal')}
        </Button>
      </div>
      <MatterContextPage mode={mode} />
    </div>
  );
}

function MatterContextPage({ mode }: { mode: 'project' | 'personal' }) {
  const localize = useLocalize();
  const lifecycle = useOptionalLeafLifecycle();
  const { user } = useAuthContext();
  const context = lifecycle?.context.data ? currentContext(lifecycle.context.data) : undefined;
  const room = context?.room;
  const group =
    room?.type === 'single' && room.state === 'READY' && room.groupIds.length === 1
      ? context?.groups.find((entry) => entry.groupId === room.groupIds[0])
      : undefined;
  if (!user?.id || !lifecycle || lifecycle.context.locked) {
    return <p role="status">{localize('com_ui_loading')}</p>;
  }
  if (mode === 'project' && !group) {
    return <p role="alert">{localize('com_ui_matter_project_unavailable')}</p>;
  }
  const selection: MatterSelection =
    mode === 'project' && group
      ? { mode: 'project', expectedProject: group.groupId }
      : { mode: 'personal' };
  const scopeId = selection.mode === 'project' ? selection.expectedProject : 'personal';
  return (
    <MatterPageScope
      key={`${user.id}:${selection.mode}:${scopeId}`}
      accountId={user.id}
      selection={selection}
      scopeId={scopeId}
      scopeDisplay={
        selection.mode === 'personal' ? localize('com_ui_matter_personal') : group?.name || scopeId
      }
    />
  );
}

function MatterPageScope({
  accountId,
  selection,
  scopeId,
  scopeDisplay,
}: {
  accountId: string;
  selection: MatterSelection;
  scopeId: string;
  scopeDisplay: string;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_MATTER,
    permission: Permissions.CREATE,
  });
  const session = captureLeafSession(accountId);
  const queryKey = [QueryKeys.leafMatters, accountId, session.generation, selection.mode, scopeId];
  const list = useInfiniteQuery(
    queryKey,
    async ({ pageParam, signal }) => {
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await getMatterList(selection, pageParam, signal);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return result;
    },
    { retry: false, cacheTime: 0, getNextPageParam: (page) => page.nextCursor ?? undefined },
  );
  const detail = useQuery(
    [...queryKey, selectedId],
    async ({ signal }) => {
      if (!selectedId || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await getMatterDetail(selection, selectedId, signal);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return result;
    },
    { enabled: !!selectedId, retry: false, cacheTime: 0 },
  );
  const mutation = useMutation({
    mutationFn: async ({
      input,
      requestId,
    }: {
      input: Parameters<typeof createMatter>[1];
      requestId: string;
    }) => {
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await createMatter(selection, input, requestId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return result;
    },
    onSuccess: () => void queryClient.invalidateQueries(queryKey),
  });
  let listState: MatterLoad<MatterListItem[]> = { status: 'loading' };
  if (list.isError) listState = { status: 'error', retry: () => void list.refetch() };
  else if (list.data && !list.isFetching) {
    listState = { status: 'ready', scopeId, data: list.data.pages.flatMap((page) => page.items) };
  }
  const item = detail.isFetching ? undefined : detail.data?.item;
  const detailState = detail.isError
    ? { status: 'error' as const, retry: () => void detail.refetch() }
    : item
      ? {
          status: 'ready' as const,
          scopeId,
          data: {
            id: item.id,
            title: item.title,
            status: item.status,
            summary: item.summary,
            manualIntent: item.intentSummary,
            manualSourceRef: item.sourceRef,
            timeline: item.timeline,
          },
        }
      : { status: 'loading' as const };
  return (
    <MatterWorkspace
      scopes={[]}
      selectedScopeId={scopeId}
      scopeDisplay={scopeDisplay}
      selectScope={() => {}}
      statistics={
        list.data && !list.isFetching && !list.isError
          ? { scopeId, total: list.data.pages[0].total, open: list.data.pages[0].open }
          : null
      }
      list={listState}
      selectedId={selectedId}
      detail={selectedId ? detailState : null}
      selectMatter={setSelectedId}
      loadMore={list.hasNextPage ? () => void list.fetchNextPage() : undefined}
      loadingMore={list.isFetchingNextPage}
      createMatter={
        canCreate
          ? async (_scopeId, input, requestId) => {
              await mutation.mutateAsync({ input, requestId });
            }
          : undefined
      }
      openEvidence={() => {}}
    />
  );
}
