import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { isAxiosError } from 'axios';
import { Button, Spinner } from '@librechat/client';
import { Constants, dataService, QueryKeys } from 'librechat-data-provider';
import { useQueryClient, useMutation, useQuery } from '@tanstack/react-query';
import type { LeafRoom } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { LeafComposerTarget } from '../../../../packages/data-provider/src/leaf-composer';
import type { CachedLeafContext } from './cache';
import type { ComposerLease } from './composer';
import {
  bindNativeComposer,
  configureNativeComposer,
  nativeComposer,
  updateNativeComposerContext,
  composerTransport,
  captureNativeComposerLease,
  resolveNativeComposerPane,
} from './native-composer';
import {
  canonicalComposerTarget,
  composerSlotSchema,
  composerTargetSchema,
} from '../../../../packages/data-provider/src/leaf-composer';
import { getBrowserTabId, getNewConversationDraftId, getPendingDraftId } from '~/utils/drafts';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import useLocalize from '~/hooks/useLocalize';
import { currentContext } from './context';
import { leafCache } from './cache';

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
  const [preserved, setPreserved] = useState(false);
  const [preservedLookupFailed, setPreservedLookupFailed] = useState(false);
  useEffect(() => {
    const accountId = owner?.context.accountId;
    if (
      !owner?.ready ||
      !accountId ||
      !leafCache.isUnlocked(accountId) ||
      !isLeafSessionCurrent(captureLeafSession(accountId))
    ) {
      setPreserved(false);
      setPreservedLookupFailed(false);
      return;
    }

    let active = true;
    const session = captureLeafSession(accountId);
    const generation = leafCache.generation;
    const names = owner.context.composerTabId
      ? [`composer-v1:${owner.context.composerTabId}`, 'composer-v1']
      : ['composer-v1'];
    void Promise.all(names.map((name) => leafCache.hasPreserved(accountId, name)))
      .then((results) => {
        if (
          active &&
          leafCache.generation === generation &&
          leafCache.isUnlocked(accountId) &&
          isLeafSessionCurrent(session)
        ) {
          setPreserved(results.some(Boolean));
          setPreservedLookupFailed(false);
        }
      })
      .catch(() => {
        if (
          active &&
          leafCache.generation === generation &&
          leafCache.isUnlocked(accountId) &&
          isLeafSessionCurrent(session)
        ) {
          setPreserved(false);
          setPreservedLookupFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [owner?.ready, owner?.context.accountId, owner?.context.composerTabId, status]);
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
        className={`text-text-primary min-w-0 text-sm break-words ${className}`}
      >
        {!owner.error && !locked ? (
          <span className="inline-flex items-center gap-2">
            <Spinner tone="primary" className="size-4 shrink-0" />
            <span>{localize(preparationKey)}</span>
            <span aria-hidden="true" className="inline-flex items-center gap-1">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  className="bg-accent-primary size-1 rounded-full motion-safe:animate-bounce"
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
  const showStatus = !criticalOnly || status !== 'cloud-confirmed';
  if (!showStatus && !preserved && !preservedLookupFailed) return null;
  return (
    <div className={`text-text-secondary min-w-0 text-xs break-words ${className}`}>
      {preserved && <p role="alert">{localize('com_ui_leaf_composer_preserved')}</p>}
      {preservedLookupFailed && (
        <p role="alert">{localize('com_ui_leaf_composer_preserved_status_failed')}</p>
      )}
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
  const [composerTabId] = useState(() => getBrowserTabId());
  const scopedContext = useMemo(() => ({ ...context, composerTabId }), [context, composerTabId]);
  const save = useMutation(composerTransport.save, { networkMode: 'always' });
  const move = useMutation(composerTransport.move, { networkMode: 'always' });
  const [readyAccount, setReadyAccount] = useState<string | null>(null);
  const ready = readyAccount === context.accountId;
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let mounted = true;
    configureNativeComposer('leaf', scopedContext);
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
    setReadyAccount(null);
    setError(null);
    void nativeComposer.initialize(scopedContext).then(
      () => {
        if (mounted) setReadyAccount(context.accountId);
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
  }, [context.accountId, composerTabId]);
  useEffect(() => {
    if (nativeComposer.getStatus() !== 'locked') updateNativeComposerContext(scopedContext);
  }, [scopedContext, ready]);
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
    let room = currentContext(scopedContext).room;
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
    const view = currentContext({ ...scopedContext, room });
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
      clientId: composerTabId,
    };
    return bindNativeComposer(id, target);
  };
  const retry = () => {
    const session = captureLeafSession(context.accountId);
    if (!isLeafSessionCurrent(session)) return;
    setReadyAccount(null);
    setError(null);
    void nativeComposer.initialize(scopedContext).then(
      () => {
        if (isLeafSessionCurrent(session)) setReadyAccount(context.accountId);
      },
      (failure: Error) => {
        if (isLeafSessionCurrent(session)) setError(failure);
      },
    );
  };
  return (
    <OwnerContext.Provider value={{ context: scopedContext, resolve, ready, error, retry }}>
      {/* Descendants can read native drafts synchronously before their ready hooks run. */}
      {ready ? children : <LeafComposerStatus />}
    </OwnerContext.Provider>
  );
}

function AutomaticComposerConflictRecovery({
  conflictId,
  accountId,
}: {
  conflictId: string;
  accountId: string;
}) {
  const localize = useLocalize();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const attempted = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const recover = async () => {
    const session = captureLeafSession(accountId);
    if (!isLeafSessionCurrent(session)) return;
    setPending(true);
    setFailed(false);
    try {
      await nativeComposer.recoverConflict(conflictId, 'local');
    } catch {
      if (active.current && isLeafSessionCurrent(session)) setFailed(true);
    } finally {
      if (active.current && isLeafSessionCurrent(session)) setPending(false);
    }
  };
  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;
    void recover();
    // This automatic attempt belongs to one immutable conflict id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflictId]);
  if (pending) return <p role="status">{localize('com_ui_leaf_composer_restoring')}</p>;
  if (!failed) return null;
  return (
    <div>
      <p>{localize('com_ui_leaf_composer_recovery_failed')}</p>
      <Button variant="outline" size="sm" onClick={() => void recover()}>
        {localize('com_ui_leaf_retry')}
      </Button>
    </div>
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
  let id = conversationId;
  if (conversationId === Constants.NEW_CONVO) id = getNewConversationDraftId(index);
  if (isSubmitting) id = getPendingDraftId(index);
  if (draftId != null) id = draftId;
  const pane = resolveNativeComposerPane(id);
  const existing = pane || id.startsWith('ask-answer:') ? conversationId : id;
  const bindingKey = [QueryKeys.leafConversationRoom, owner?.context.accountId, existing];
  const bindingQuery = useQuery<LeafRoom | null>(bindingKey, { enabled: false });
  if (owner && !owner.ready && owner.error) return <LeafComposerStatus criticalOnly />;
  const needsBinding = !!existing && existing !== Constants.NEW_CONVO;
  const room = needsBinding ? bindingQuery.data : owner?.context.room;
  if (owner?.ready && needsBinding && (bindingQuery.isError || (bindingQuery.isSuccess && !room))) {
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
      <div role="alert" className="text-text-primary px-5 py-2 text-sm">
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
  const usableRoom =
    owner && room && currentContext({ ...owner.context, room }).room?.state === 'READY'
      ? room
      : null;
  const slot = composerSlotSchema.safeParse(
    pane ??
      (id.startsWith('ask-answer:')
        ? { kind: 'ask-answer', conversationId: existing, actionId: id.slice('ask-answer:'.length) }
        : { kind: 'conversation', id }),
  );
  const scope =
    usableRoom && slot.success
      ? canonicalComposerTarget({
          room: { type: usableRoom.type, groupIds: usableRoom.groupIds },
          slot: slot.data,
          ...(owner?.context.composerTabId ? { clientId: owner.context.composerTabId } : {}),
        })
      : null;
  const recoveryScopes = new Set(scope ? [JSON.stringify(scope)] : []);
  if (scope?.clientId) {
    const legacyScope = { room: scope.room, slot: scope.slot };
    recoveryScopes.add(JSON.stringify(canonicalComposerTarget(legacyScope)));
  }
  if (scope && pane?.kind === 'new' && existing === Constants.NEW_CONVO) {
    const pendingScope = {
      room: scope.room,
      slot: { kind: 'pending' as const, index: pane.index },
    };
    recoveryScopes.add(JSON.stringify(canonicalComposerTarget(pendingScope)));
    recoveryScopes.add(
      JSON.stringify(
        canonicalComposerTarget({
          ...pendingScope,
          ...(scope.clientId ? { clientId: scope.clientId } : {}),
        }),
      ),
    );
  }
  const selected = conflicts.filter((conflict) =>
    conflict.targets.some((target) =>
      recoveryScopes.has(JSON.stringify(canonicalComposerTarget(target))),
    ),
  );
  if (!owner || !selected.length) return null;
  return (
    <div role="alert" className="text-text-primary max-h-40 overflow-y-auto px-5 py-2 text-sm">
      <p>{localize('com_ui_leaf_composer_conflict')}</p>
      {selected.map((conflict) => (
        <div key={conflict.id} className="border-border-light mt-3 border-t pt-3">
          <AutomaticComposerConflictRecovery
            conflictId={conflict.id}
            accountId={owner.context.accountId}
          />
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
  const bindingInvalidated = useSyncExternalStore(
    useCallback((notify) => queryClient.getQueryCache().subscribe(notify), [queryClient]),
    () => queryClient.getQueryState(bindingKey)?.isInvalidated === true,
  );
  const needsBinding = !!existing && existing !== Constants.NEW_CONVO;
  const bindingReady =
    !needsBinding ||
    (bindingQuery.isSuccess &&
      !bindingQuery.isError &&
      !bindingQuery.isFetching &&
      !bindingInvalidated);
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
      ...(owner.context.composerTabId ? { clientId: owner.context.composerTabId } : {}),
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
    bindingInvalidated,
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
