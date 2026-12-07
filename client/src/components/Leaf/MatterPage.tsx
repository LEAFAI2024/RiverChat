import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@librechat/client';
import { useAtom, useAtomValue } from 'jotai';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getMatterCaptureStatus,
  getMatterDetail,
  getMatterList,
  QueryKeys,
} from 'librechat-data-provider';
import type { MatterListQuery, MatterSelection } from 'librechat-data-provider';
import type { ReactElement } from 'react';
import type { MatterDetail, MatterLoad, MatterListItem } from './Matter';
import {
  captureMatterTarget,
  matterCaptureTargetAtom,
  matterCaptureStatusAtom,
} from './Matter/target';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { currentContext } from '~/data-provider/Leaf/context';
import { showPersonalMatterAtom } from './Matter/preferences';
import { useChatContext } from '~/Providers/ChatContext';
import { useAuthContext, useLocalize } from '~/hooks';
import { requestChatFocus } from '~/utils/focus';
import MatterWorkspace from './Matter';

const captureStatusLabelKeys = {
  pending: 'com_ui_matter_capture_pending',
  signal_invalid: 'com_ui_matter_capture_signal_invalid',
  unavailable: 'com_ui_matter_capture_unavailable',
  failed: 'com_ui_matter_capture_failed',
} as const;

export default function MatterPage({ onClose }: { onClose?: () => void }): ReactElement {
  const [selection, setSelection] = useAtom(matterCaptureTargetAtom);
  const [detailBack, setDetailBack] = useState<(() => void) | null>(null);
  const setDetailNavigation = useCallback(
    (back: (() => void) | null) => setDetailBack(() => back),
    [],
  );
  const { user } = useAuthContext();
  const { conversation } = useChatContext();
  const showPersonal = useAtomValue(showPersonalMatterAtom(user?.id ?? ''));
  const lifecycle = useOptionalLeafLifecycle();
  const activeRoom = lifecycle?.context.data
    ? currentContext(lifecycle.context.data)?.room
    : undefined;
  const projectId =
    activeRoom?.type === 'single' &&
    activeRoom.state === 'READY' &&
    activeRoom.groupIds.length === 1
      ? activeRoom.groupIds[0]
      : null;
  const [captureStatus, setCaptureStatus] = useAtom(matterCaptureStatusAtom);
  const queryClient = useQueryClient();
  const session = user?.id ? captureLeafSession(user.id) : null;
  const mode = session
    ? captureMatterTarget(selection, session.accountId, session.generation)
    : 'project';
  const captureId =
    captureStatus &&
    captureStatus.accountId === user?.id &&
    captureStatus.generation === session?.generation &&
    captureStatus.status === 'pending' &&
    captureStatus.conversationId === conversation?.conversationId &&
    captureStatus.target === mode &&
    (mode === 'personal' || captureStatus.projectId === projectId)
      ? captureStatus.captureId
      : undefined;
  const captureQuery = useQuery(
    [
      QueryKeys.leafMatterCapture,
      user?.id,
      session?.generation,
      conversation?.conversationId,
      mode,
      projectId,
      captureId,
    ],
    async ({ signal }) => {
      if (!session || !captureId || !isLeafSessionCurrent(session))
        throw new Error('LEAF_CACHE_LOCKED');
      const result = await getMatterCaptureStatus(captureId, signal);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        result.conversationId !== conversation?.conversationId ||
        result.target !== mode ||
        result.projectId !== (mode === 'project' ? projectId : null)
      )
        throw new Error('MATTER_SCOPE_CHANGED');
      return result;
    },
    {
      enabled: !!session && !!captureId,
      retry: false,
      cacheTime: 0,
      refetchInterval: (data) => (data?.status === 'pending' ? 3000 : false),
    },
  );
  useEffect(() => {
    if (!captureId || !user?.id || !session || !isLeafSessionCurrent(session)) return;
    const status = captureQuery.data?.status;
    if (status !== 'complete' && status !== 'signal_invalid' && status !== 'failed') return;
    setCaptureStatus((current) => {
      if (current?.accountId !== user.id || current.captureId !== captureId) return current;
      return status === 'complete' ? null : { ...current, status };
    });
    if (status === 'complete')
      void queryClient.invalidateQueries([QueryKeys.leafMatters, user.id, session.generation]);
  }, [captureId, captureQuery.data?.status, user?.id, session, queryClient, setCaptureStatus]);
  let captureStatusLabel:
    | (typeof captureStatusLabelKeys)[keyof typeof captureStatusLabelKeys]
    | 'com_ui_matter_capture_unknown'
    | null = null;
  if (captureStatus) {
    const captureUnknown =
      captureStatus.status === 'pending' && (!captureId || captureQuery.isError);
    captureStatusLabel = captureUnknown
      ? 'com_ui_matter_capture_unknown'
      : captureStatusLabelKeys[captureStatus.status];
  }
  const setMode = (target: 'project' | 'personal') => {
    if (session && isLeafSessionCurrent(session)) setSelection({ ...session, target });
  };
  const localize = useLocalize();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav
        className="flex flex-wrap items-center gap-2 px-4 pt-2"
        aria-label={localize('com_ui_matter_scope')}
      >
        {detailBack && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={localize('com_ui_matter_back')}
            onClick={detailBack}
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          </Button>
        )}
        <h2 className="mr-3 text-lg font-semibold">{localize('com_ui_matter_title')}</h2>
        <Button
          type="button"
          variant={mode === 'project' ? undefined : 'outline'}
          aria-pressed={mode === 'project'}
          onClick={() => setMode('project')}
        >
          {localize('com_ui_matter_current_project')}
        </Button>
        {showPersonal && (
          <Button
            type="button"
            variant={mode === 'personal' ? undefined : 'outline'}
            aria-pressed={mode === 'personal'}
            onClick={() => setMode('personal')}
          >
            {localize('com_ui_matter_personal')}
          </Button>
        )}
        {onClose && (
          <Button type="button" variant="outline" className="ml-auto" onClick={onClose}>
            {localize('com_ui_close')}
          </Button>
        )}
      </nav>
      {captureStatus &&
        captureStatus.accountId === user?.id &&
        captureStatus.generation === session?.generation &&
        captureStatus.conversationId === conversation?.conversationId &&
        captureStatus.target === mode &&
        (mode === 'personal' || captureStatus.projectId === projectId) && (
          <p role="status" className="text-text-secondary px-4 pt-1 text-sm">
            {captureStatusLabel && localize(captureStatusLabel)}
          </p>
        )}
      {!showPersonal && mode === 'personal' ? (
        <p role="status" className="px-4 pt-2">
          {localize('com_ui_matter_personal_hidden_target')}
        </p>
      ) : (
        <MatterContextPage
          mode={mode}
          setDetailNavigation={setDetailNavigation}
          onClose={onClose}
          currentConversationId={conversation?.conversationId ?? undefined}
        />
      )}
    </div>
  );
}

function MatterContextPage({
  mode,
  setDetailNavigation,
  onClose,
  currentConversationId,
}: {
  mode: 'project' | 'personal';
  setDetailNavigation: (back: (() => void) | null) => void;
  onClose?: () => void;
  currentConversationId?: string;
}) {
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
      key={`${user.id}:${captureLeafSession(user.id).generation}:${selection.mode}:${scopeId}`}
      accountId={user.id}
      setDetailNavigation={setDetailNavigation}
      onClose={onClose}
      currentConversationId={currentConversationId}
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
  setDetailNavigation,
  onClose,
  currentConversationId,
  selection,
  scopeId,
  scopeDisplay,
}: {
  accountId: string;
  setDetailNavigation: (back: (() => void) | null) => void;
  onClose?: () => void;
  currentConversationId?: string;
  selection: MatterSelection;
  scopeId: string;
  scopeDisplay: string;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    setDetailNavigation(selectedId ? () => setSelectedId(null) : null);
    return () => setDetailNavigation(null);
  }, [selectedId, setDetailNavigation]);
  const [listQuery, setListQuery] = useState<MatterListQuery>({
    searchBy: 'name',
    search: '',
    sortBy: 'date',
  });
  const [accessLost, setAccessLost] = useState(false);
  const queryClient = useQueryClient();
  const session = captureLeafSession(accountId);
  const scopeQueryKey = [
    QueryKeys.leafMatters,
    accountId,
    session.generation,
    selection.mode,
    scopeId,
  ];
  const listQueryKey = [...scopeQueryKey, 'list', listQuery];
  const list = useInfiniteQuery(
    listQueryKey,
    async ({ pageParam, signal }) => {
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await getMatterList(selection, pageParam, signal, listQuery);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return result;
    },
    {
      enabled: !accessLost,
      retry: false,
      staleTime: 5000,
      cacheTime: 30000,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    },
  );
  const detail = useQuery(
    [...scopeQueryKey, selectedId],
    async ({ signal }) => {
      if (!selectedId || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await getMatterDetail(selection, selectedId, signal);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return result;
    },
    { enabled: !!selectedId && !accessLost, retry: false, staleTime: 10000, cacheTime: 30000 },
  );
  const prefetchMatter = (matterId: string) => {
    if (!isLeafSessionCurrent(session) || accessLost) return;
    void queryClient.prefetchQuery(
      [...scopeQueryKey, matterId],
      async ({ signal }) => {
        if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
        const result = await getMatterDetail(selection, matterId, signal);
        if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
        return result;
      },
      { staleTime: 10000, cacheTime: 30000 },
    );
  };
  const accessDenied = (error: unknown) => {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    return status === 401 || status === 403 || status === 404 || status === 409;
  };
  // A failed fresh detail read cannot confirm access to its cached original sources.
  const blocked = (list.isError && accessDenied(list.error)) || detail.isError;
  useEffect(() => {
    if (!blocked) return;
    setAccessLost(true);
    queryClient.removeQueries({
      queryKey: [QueryKeys.leafMatters, accountId, session.generation, selection.mode, scopeId],
    });
  }, [blocked, queryClient, accountId, session.generation, selection.mode, scopeId]);
  const retryAfterDenial = () => {
    setAccessLost(false);
    void list.refetch();
  };
  let listState: MatterLoad<MatterListItem[]> = { status: 'loading' };
  if (accessLost || blocked) listState = { status: 'error', retry: retryAfterDenial };
  else if (list.isError && !list.data)
    listState = { status: 'error', retry: () => void list.refetch() };
  else if (list.data) {
    listState = {
      status: 'ready',
      scopeId,
      data: list.data.pages.flatMap((page) => page.items),
      ...(list.isError ? { stale: true, retry: () => void list.refetch() } : {}),
    };
  }
  const item = detail.data?.item;
  let detailState: MatterLoad<MatterDetail> = { status: 'loading' };
  if (accessLost || blocked) {
    detailState = {
      status: 'error',
      retry: retryAfterDenial,
    };
  } else if (item) {
    const sourceIntent: Pick<
      MatterDetail,
      'aiIntent' | 'aiSource' | 'manualIntent' | 'manualSourceRef' | 'genericIntent'
    > = {};
    if (item.origin === 'ai') {
      sourceIntent.aiIntent = item.intentSummary;
      sourceIntent.aiSource = true;
    } else if (item.origin === 'manual') {
      sourceIntent.manualIntent = item.intentSummary;
      sourceIntent.manualSourceRef = item.sourceRef;
    } else {
      sourceIntent.genericIntent = item.intentSummary;
    }
    detailState = {
      status: 'ready',
      scopeId,
      data: {
        id: item.id,
        displayNumber: item.displayNumber,
        title: item.title,
        status: item.status,
        summary: item.summary,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        ...sourceIntent,
        timeline: item.timeline,
      },
    };
  }
  return (
    <MatterWorkspace
      scopes={[]}
      backInNavigation
      selectedScopeId={scopeId}
      scopeDisplay={scopeDisplay}
      selectScope={() => {}}
      statistics={
        list.data && !accessLost && !blocked
          ? { scopeId, total: list.data.pages[0].total, open: list.data.pages[0].open }
          : null
      }
      list={listState}
      listQuery={listQuery}
      onListQueryChange={setListQuery}
      selectedId={selectedId}
      detail={selectedId ? detailState : null}
      selectMatter={(id) => setSelectedId(id || null)}
      onOpenConversation={(conversationId) => {
        onClose?.();
        if (conversationId !== currentConversationId) requestChatFocus();
      }}
      prefetchMatter={prefetchMatter}
      loadPage={async (page) => {
        let pages = list.data?.pages ?? [];
        const targetItems = page * 20;
        let loadedItems = pages.reduce((count, result) => count + result.items.length, 0);
        while (loadedItems < targetItems && pages[pages.length - 1]?.nextCursor) {
          const result = await list.fetchNextPage();
          if (result.isError) throw result.error;
          pages = result.data?.pages ?? pages;
          const nextLoadedItems = pages.reduce((count, current) => count + current.items.length, 0);
          if (nextLoadedItems <= loadedItems) throw new Error('MATTER_PAGE_DID_NOT_ADVANCE');
          loadedItems = nextLoadedItems;
        }
        if (loadedItems < Math.min(targetItems, list.data?.pages[0]?.total ?? 0)) {
          throw new Error('MATTER_PAGE_INCOMPLETE');
        }
      }}
    />
  );
}
