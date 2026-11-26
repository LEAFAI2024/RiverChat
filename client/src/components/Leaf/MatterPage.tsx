import { useState, type ReactElement } from 'react';
import { Button } from '@librechat/client';
import { useAtom, useAtomValue } from 'jotai';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getMatterDetail, getMatterList, QueryKeys } from 'librechat-data-provider';
import type { MatterSelection } from 'librechat-data-provider';
import type { MatterDetail, MatterLoad, MatterListItem } from './Matter';
import {
  captureMatterTarget,
  matterCaptureTargetAtom,
  matterCaptureStatusAtom,
} from './Matter/target';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { currentContext } from '~/data-provider/Leaf/context';
import { useAuthContext, useLocalize } from '~/hooks';
import MatterWorkspace from './Matter';

const captureStatusLabelKeys = {
  pending: 'com_ui_matter_capture_pending',
  signal_invalid: 'com_ui_matter_capture_signal_invalid',
  unavailable: 'com_ui_matter_capture_unavailable',
} as const;

export default function MatterPage(): ReactElement {
  const [selection, setSelection] = useAtom(matterCaptureTargetAtom);
  const { user } = useAuthContext();
  const captureStatus = useAtomValue(matterCaptureStatusAtom);
  const captureStatusLabel = captureStatus ? captureStatusLabelKeys[captureStatus.status] : null;
  const session = user?.id ? captureLeafSession(user.id) : null;
  const mode = session
    ? captureMatterTarget(selection, session.accountId, session.generation)
    : 'project';
  const setMode = (target: 'project' | 'personal') => {
    if (session && isLeafSessionCurrent(session)) setSelection({ ...session, target });
  };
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
      <p className="text-text-secondary px-4 pt-1 text-sm">
        {localize('com_ui_matter_capture_target')}
      </p>
      {captureStatus && captureStatus.accountId === user?.id && (
        <p role="status" className="text-text-secondary px-4 pt-1 text-sm">
          {captureStatusLabel && localize(captureStatusLabel)}
        </p>
      )}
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
  let listState: MatterLoad<MatterListItem[]> = { status: 'loading' };
  if (list.isError) listState = { status: 'error', retry: () => void list.refetch() };
  else if (list.data && !list.isFetching) {
    listState = { status: 'ready', scopeId, data: list.data.pages.flatMap((page) => page.items) };
  }
  const item = detail.isFetching ? undefined : detail.data?.item;
  let detailState: MatterLoad<MatterDetail> = { status: 'loading' };
  if (detail.isError) {
    detailState = { status: 'error', retry: () => void detail.refetch() };
  } else if (item) {
    detailState = {
      status: 'ready',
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
    };
  }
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
      openEvidence={() => {}}
    />
  );
}
