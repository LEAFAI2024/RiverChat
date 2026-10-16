import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { Button, Spinner } from '@librechat/client';
import { useQueryClient, useMutation, useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Constants, dataService, QueryKeys } from 'librechat-data-provider';
import type { LeafRoom } from 'librechat-data-provider';
import type { LeafComposerTarget } from '../../../../packages/data-provider/src/leaf-composer';
import {
  canonicalComposerTarget,
  composerSlotSchema,
  composerTargetSchema,
} from '../../../../packages/data-provider/src/leaf-composer';
import type { ComposerLease } from './composer';
import type { CachedLeafContext } from './cache';
import { leafCache } from './cache';
import { currentContext } from './context';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import useLocalize from '~/hooks/useLocalize';
import { getNewConversationDraftId, getPendingDraftId } from '~/utils/drafts';
import {
  bindNativeComposer,
  configureNativeComposer,
  nativeComposer,
  updateNativeComposerContext,
  composerTransport,
  captureNativeComposerLease,
  resolveNativeComposerPane,
} from './native-composer';

type Owner = {
  context: CachedLeafContext;
  ready: boolean;
  error: Error | null;
  retry(): void;
  resolve(id: string, conversationId?: string | null): Promise<ComposerLease>;
};
const OwnerContext = createContext<Owner | null>(null);
const statusKeys = {
  loading: 'com_ui_leaf_composer_loading',
  locked: 'com_ui_leaf_session_locked',
  pending: 'com_ui_leaf_composer_pending',
  local: 'com_ui_leaf_composer_local',
  'cloud-confirmed': 'com_ui_leaf_composer_saved',
  failed: 'com_ui_leaf_composer_failed',
  conflict: 'com_ui_leaf_composer_conflict',
} as const;

export function NativeComposerBoundary({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    configureNativeComposer('native');
    setReady(true);
  }, []);
  return ready ? <>{children}</> : null;
}

export function LeafComposerStatus({
  criticalOnly = false,
  className = '',
}: {
  criticalOnly?: boolean;
  className?: string;
}) {
  const localize = useLocalize();
  const owner = useContext(OwnerContext);
  const status = useSyncExternalStore(nativeComposer.subscribe, nativeComposer.getStatus);
  const locked = owner && status === 'locked' && !leafCache.isUnlocked(owner.context.accountId);
  let preparationKey:
    | keyof typeof statusKeys
    | 'com_ui_leaf_session_locked'
    | 'com_ui_leaf_composer_recovery_failed'
    | 'com_ui_leaf_composer_loading' = 'com_ui_leaf_composer_loading';
  if (owner?.error) preparationKey = 'com_ui_leaf_composer_recovery_failed';
  if (locked) preparationKey = 'com_ui_leaf_session_locked';
  if (owner && !owner.ready)
    return (
      <div
        role={owner.error ? 'alert' : 'status'}
        className={`min-w-0 break-words text-sm text-text-primary ${className}`}
      >
        {!owner.error && !locked ? (
          <span className="inline-flex items-center gap-2">
            <Spinner className="size-4 shrink-0 text-accent-primary motion-reduce:animate-none" />
            <span>{localize(preparationKey)}</span>
            <span aria-hidden="true" className="inline-flex items-center gap-1">
              {[0, 160, 320].map((delay) => (
                <span
                  key={delay}
                  className="size-1 rounded-full bg-accent-primary motion-safe:animate-bounce"
                  style={{ animationDelay: `${delay}ms` }}
                />
              ))}
            </span>
          </span>
        ) : (
          localize(preparationKey)
        )}
        {owner.error && !locked && (
          <Button variant="outline" size="sm" onClick={owner.retry}>
            {localize('com_ui_leaf_retry')}
          </Button>
        )}
      </div>
    );
  const failed = status === 'failed' || status === 'conflict';
  const preserved =
    owner?.ready &&
    leafCache.isUnlocked(owner.context.accountId) &&
    isLeafSessionCurrent(captureLeafSession(owner.context.accountId)) &&
    leafCache.hasPreserved(owner.context.accountId, 'composer-v1');
  const showStatus = !criticalOnly || status !== 'cloud-confirmed';
  if (!showStatus && !preserved) return null;
  return (
    <div className={`min-w-0 break-words text-xs text-text-secondary ${className}`}>
      {preserved && <p role="alert">{localize('com_ui_leaf_composer_preserved')}</p>}
      {showStatus && <p role={failed ? 'alert' : 'status'}>{localize(statusKeys[status])}</p>}
    </div>
  );
}

export function LeafComposerProvider({
  context,
  children,
}: {
  context: CachedLeafContext;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const save = useMutation(composerTransport.save, { networkMode: 'always' });
  const move = useMutation(composerTransport.move, { networkMode: 'always' });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let mounted = true;
    configureNativeComposer('leaf', context);
    nativeComposer.setTransport({
      list: () =>
        queryClient.fetchQuery(['leafComposer', context.accountId], composerTransport.list, {
          staleTime: 0,
          cacheTime: 0,
          retry: false,
          networkMode: 'always',
        }),
      save: save.mutateAsync,
      move: move.mutateAsync,
    });
    setReady(false);
    void nativeComposer.initialize(context).then(
      () => {
        if (mounted) setReady(true);
      },
      (failure: Error) => {
        if (mounted) setError(failure);
      },
    );
    return () => {
      mounted = false;
      nativeComposer.lock();
    };
    // Ordinary context rotations update the admitted scope without restarting hydration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context.accountId]);
  useEffect(() => {
    if (nativeComposer.getStatus() !== 'locked') updateNativeComposerContext(context);
  }, [context, ready]);
  useEffect(() => {
    const reconnect = () => {
      if (ready)
        void nativeComposer.replay().catch(() => {
          /* Status is exposed below. */
        });
    };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [ready]);
  const resolve = async (id: string, conversationId?: string | null): Promise<ComposerLease> => {
    if (!ready) throw new Error('LEAF_COMPOSER_NOT_HYDRATED');
    const session = captureLeafSession(context.accountId);
    const assertOwner = () => {
      if (!isLeafSessionCurrent(session) || !leafCache.isUnlocked(context.accountId))
        throw new Error('LEAF_COMPOSER_RETIRED');
    };
    assertOwner();
    let room = currentContext(context).room;
    const pane = resolveNativeComposerPane(id);
    const ask = id.startsWith('ask-answer:');
    const existing = pane || ask ? conversationId : id;
    if (existing && existing !== 'new') {
      room = await queryClient.fetchQuery<LeafRoom | null>(
        [QueryKeys.leafConversationRoom, context.accountId, existing],
        async () => {
          assertOwner();
          try {
            const binding = await dataService.getLeafConversationRoom(existing);
            assertOwner();
            await leafCache.write(context.accountId, `conversation:${existing}`, { room: binding });
            assertOwner();
            return binding;
          } catch (failure) {
            assertOwner();
            if (isAxiosError(failure) && !failure.response) {
              const cached = await leafCache.read<{ room: LeafRoom | null }>(
                context.accountId,
                `conversation:${existing}`,
              );
              assertOwner();
              if (cached) return cached.room;
            }
            throw failure;
          }
        },
        { staleTime: Infinity, retry: false, networkMode: 'always' },
      );
    }
    assertOwner();
    const view = currentContext({ ...context, room });
    if (!view.room || view.room.state !== 'READY') throw new Error('LEAF_COMPOSER_SCOPE_MISSING');
    let input: unknown = { kind: 'conversation', id };
    if (pane) input = pane;
    else if (ask)
      input = {
        kind: 'ask-answer',
        conversationId: existing,
        actionId: id.slice('ask-answer:'.length),
      };
    const slot = composerSlotSchema.parse(input);
    const target: LeafComposerTarget = {
      room: { type: view.room.type, groupIds: view.room.groupIds },
      slot,
    };
    return bindNativeComposer(id, target);
  };
  const retry = () => {
    const session = captureLeafSession(context.accountId);
    if (!isLeafSessionCurrent(session)) return;
    setReady(false);
    setError(null);
    void nativeComposer.initialize(context).then(
      () => {
        if (isLeafSessionCurrent(session)) setReady(true);
      },
      (failure: Error) => {
        if (isLeafSessionCurrent(session)) setError(failure);
      },
    );
  };
  return (
    <OwnerContext.Provider value={{ context, resolve, ready, error, retry }}>
      {children}
    </OwnerContext.Provider>
  );
}

export function LeafComposerScopeRecovery({
  conversationId,
  index,
  isSubmitting,
  draftId,
}: {
  conversationId: string;
  index: number;
  isSubmitting: boolean;
  draftId?: string | null;
}) {
  const owner = useContext(OwnerContext);
  const queryClient = useQueryClient();
  const localize = useLocalize();
  const conflicts = useSyncExternalStore(nativeComposer.subscribe, nativeComposer.getConflicts);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  let id = conversationId;
  if (conversationId === Constants.NEW_CONVO) id = getNewConversationDraftId(index);
  if (isSubmitting) id = getPendingDraftId(index);
  if (draftId != null) id = draftId;
  const pane = resolveNativeComposerPane(id);
  const existing = pane || id.startsWith('ask-answer:') ? conversationId : id;
  const bindingKey = [QueryKeys.leafConversationRoom, owner?.context.accountId, existing];
  const bindingQuery = useQuery<LeafRoom | null>(bindingKey, { enabled: false });
  if (!owner) return null;
  if (!owner.ready && owner.error) return <LeafComposerStatus criticalOnly />;
  const needsBinding = !!existing && existing !== Constants.NEW_CONVO;
  const room = needsBinding ? bindingQuery.data : owner.context.room;
  if (owner.ready && needsBinding && (bindingQuery.isError || (bindingQuery.isSuccess && !room))) {
    const session = captureLeafSession(owner.context.accountId);
    const current = isLeafSessionCurrent(session) && leafCache.isUnlocked(owner.context.accountId);
    const retryBinding = async () => {
      if (!current || !isLeafSessionCurrent(session)) return;
      setPending(existing);
      try {
        await queryClient.invalidateQueries({
          queryKey: bindingKey,
          exact: true,
          refetchType: 'none',
        });
        if (!isLeafSessionCurrent(session)) return;
        await owner.resolve(id, conversationId);
      } catch (failure) {
        if (isLeafSessionCurrent(session))
          console.error('LEAF_COMPOSER_SCOPE_RETRY_FAILED', {
            httpStatus: isAxiosError(failure) ? failure.response?.status : undefined,
          });
      } finally {
        if (isLeafSessionCurrent(session)) setPending(null);
      }
    };
    return (
      <div role="alert" className="px-5 py-2 text-sm text-text-primary">
        <p>{localize('com_ui_leaf_composer_recovery_failed')}</p>
        <Button
          variant="outline"
          size="sm"
          disabled={!current || pending === existing || bindingQuery.isFetching}
          onClick={() => void retryBinding()}
        >
          {localize('com_ui_leaf_retry')}
        </Button>
      </div>
    );
  }
  if (!room || currentContext({ ...owner.context, room }).room?.state !== 'READY') return null;
  const slot = composerSlotSchema.safeParse(
    pane ??
      (id.startsWith('ask-answer:')
        ? { kind: 'ask-answer', conversationId: existing, actionId: id.slice('ask-answer:'.length) }
        : { kind: 'conversation', id }),
  );
  if (!slot.success) return null;
  const scope = canonicalComposerTarget({
    room: { type: room.type, groupIds: room.groupIds },
    slot: slot.data,
  });
  const selected = conflicts.filter((conflict) =>
    conflict.targets.some(
      (target) => JSON.stringify(canonicalComposerTarget(target)) === JSON.stringify(scope),
    ),
  );
  if (!selected.length) return null;
  const recover = async (id: string, choice: 'cloud' | 'local') => {
    const session = captureLeafSession(owner.context.accountId);
    if (!isLeafSessionCurrent(session)) return;
    setPending(id);
    setFailed(false);
    try {
      await nativeComposer.recoverConflict(id, choice);
    } catch {
      if (isLeafSessionCurrent(session)) setFailed(true);
    } finally {
      if (isLeafSessionCurrent(session)) setPending(null);
    }
  };
  return (
    <div role="alert" className="max-h-40 overflow-y-auto px-5 py-2 text-sm text-text-primary">
      <p>{localize('com_ui_leaf_composer_conflict')}</p>
      <p>{localize('com_ui_leaf_composer_preserved')}</p>
      {failed && <p>{localize('com_ui_leaf_composer_recovery_failed')}</p>}
      {selected.map((conflict) => (
        <div key={conflict.id} className="mt-3 border-t border-border-light pt-3">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!owner.ready || pending !== null}
              title={localize('com_ui_leaf_composer_saved')}
              onClick={() => void recover(conflict.id, 'cloud')}
            >
              {localize('com_ui_agent_version_restore')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!owner.ready || pending !== null}
              title={localize('com_ui_leaf_composer_local')}
              onClick={() => void recover(conflict.id, 'local')}
            >
              {localize('com_nav_save_drafts')}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function useLeafComposerReady(): boolean {
  const owner = useContext(OwnerContext);
  return owner ? owner.ready : true;
}

export function useNativeComposerScope(
  id: string | null | undefined,
  conversationId?: string | null,
): ComposerLease | null | undefined {
  const owner = useContext(OwnerContext);
  const [resolved, setResolved] = useState<{
    id: string;
    conversationId?: string | null;
    lease: ComposerLease;
  } | null>(null);
  const version = useSyncExternalStore(nativeComposer.subscribe, nativeComposer.getLeaseVersion);
  const roomKey = JSON.stringify(owner?.context.room);
  const pane = id ? resolveNativeComposerPane(id) : null;
  const existing = pane || id?.startsWith('ask-answer:') ? conversationId : id;
  const bindingKey = [QueryKeys.leafConversationRoom, owner?.context.accountId, existing];
  const bindingQuery = useQuery<LeafRoom | null>(bindingKey, { enabled: false });
  const queryClient = useQueryClient();
  const needsBinding = !!existing && existing !== Constants.NEW_CONVO;
  const bindingReady =
    !needsBinding ||
    (bindingQuery.isSuccess &&
      !bindingQuery.isError &&
      !bindingQuery.isFetching &&
      !queryClient.getQueryState(bindingKey)?.isInvalidated);
  const warmLease = useMemo(() => {
    if (!owner?.ready || !id || !needsBinding || !bindingReady) return null;
    try {
      const lease = captureNativeComposerLease(id);
      return lease?.session.accountId === owner.context.accountId ? lease : null;
    } catch {
      return null;
    }
  }, [owner?.ready, owner?.context.accountId, id, needsBinding, bindingReady]);
  const matchesCurrentScope = (lease: ComposerLease): boolean => {
    if (
      !owner?.ready ||
      !id ||
      !bindingReady ||
      lease.session.accountId !== owner.context.accountId
    )
      return false;
    if (!isLeafSessionCurrent(lease.session) || !leafCache.isUnlocked(owner.context.accountId))
      return false;
    const room = needsBinding ? bindingQuery.data : owner.context.room;
    if (!room) return false;
    const admitted = currentContext({ ...owner.context, room }).room;
    if (!admitted || admitted.state !== 'READY') return false;
    const slot = composerSlotSchema.safeParse(
      pane ??
        (id.startsWith('ask-answer:')
          ? {
              kind: 'ask-answer',
              conversationId: existing,
              actionId: id.slice('ask-answer:'.length),
            }
          : { kind: 'conversation', id }),
    );
    if (!slot.success) return false;
    const target = composerTargetSchema.safeParse({
      room: { type: admitted.type, groupIds: admitted.groupIds },
      slot: slot.data,
    });
    if (!target.success) return false;
    return (
      JSON.stringify(canonicalComposerTarget(lease.target)) ===
        JSON.stringify(canonicalComposerTarget(target.data)) && nativeComposer.isCurrent(lease)
    );
  };
  useEffect(() => {
    let mounted = true;
    setResolved(null);
    if (owner?.ready && id)
      void owner.resolve(id, conversationId).then(
        (value) => {
          if (mounted) setResolved({ id, conversationId, lease: value });
        },
        (failure: Error) => {
          if (!mounted) return;
          console.error('LEAF_COMPOSER_SCOPE_BLOCKED', {
            httpStatus: isAxiosError(failure) ? failure.response?.status : undefined,
            code: [
              'LEAF_COMPOSER_SCOPE_MISSING',
              'LEAF_COMPOSER_REVISION_CONFLICT',
              'LEAF_COMPOSER_RETIRED',
            ].includes(failure.message)
              ? failure.message
              : 'LEAF_COMPOSER_SCOPE_RESOLUTION_FAILED',
          });
        },
      );
    return () => {
      mounted = false;
    };
    // resolve closes over the current view; group/snapshot changes must re-admit this scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    id,
    conversationId,
    owner?.context.accountId,
    owner?.context.groups,
    owner?.ready,
    roomKey,
    version,
    bindingQuery.dataUpdatedAt,
  ]);
  if (!owner) return undefined;
  if (warmLease && matchesCurrentScope(warmLease)) return warmLease;
  return owner.ready &&
    !bindingQuery.isError &&
    resolved &&
    resolved.id === id &&
    resolved.conversationId === conversationId &&
    matchesCurrentScope(resolved.lease)
    ? resolved.lease
    : null;
}
