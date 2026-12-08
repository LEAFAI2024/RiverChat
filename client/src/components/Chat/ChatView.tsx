import { memo, useMemo, useEffect, useRef, useState, useCallback } from 'react';
import { useRecoilValue } from 'recoil';
import { useForm } from 'react-hook-form';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { Button, Spinner, useMediaQuery } from '@librechat/client';
import { Constants, PermissionTypes, buildTree, dataService } from 'librechat-data-provider';
import {
  activeGenerationCreatedAtByConvoId,
  useIsSubmitting,
  submissionByIndex,
} from '@librechat/chat/react';
import type { TChatProject, TMessage } from 'librechat-data-provider';
import type { QueryObserverResult } from '@tanstack/react-query';
import type { WhatsAppChatReference, WorkReference } from './Selection/work';
import type { ChatFormValues } from '~/common';
import {
  browserViewerOpenRevisionAtom,
  browserViewerConversationAtom,
  browserViewerStateAtom,
  browserWorkspaceOpenAtom,
  type BrowserViewerIndicatorStatus,
} from './browser/state';
import {
  useScrollbarGutterSeed,
  useAddedResponse,
  useResumeOnLoad,
  useAdaptiveSSE,
  useChatHelpers,
  useQueueDrain,
  useQueuedTurnReveal,
  useLocalize,
} from '~/hooks';
import {
  ChatContext,
  AddedChatContext,
  ChatFormProvider,
  useFileMapContext,
  ComposerRestoreProvider,
} from '~/Providers';
import { WorkSelectionProvider, useWorkSelection } from './Selection/context';
import { masterConversationKey } from '~/data-provider/Leaf/masterBootstrap';
import Footer, { useLandingFooter, useConfiguredFooter } from './Footer';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { QueuedTurnPortalProvider } from './Steering/QueuedTurnPortal';
import { matterPanelOpenAtom } from '~/components/Leaf/matterPanel';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import { useChatSettings } from '~/Providers/ChatSettingsContext';
import ApprovalProvider from './Messages/Content/ApprovalContext';
import ConversationStarters from './Input/ConversationStarters';
import { InteractionHost } from '~/components/InteractionHost';
import { pendingApprovalActionFamily } from './approval/state';
import ProjectBadge from '~/components/Projects/ProjectBadge';
import { composerLiftFamily } from './Input/Composer/state';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { OwnerTextProvider } from './Messages/PrivateText';
import GroupSwitch from '~/components/Leaf/GroupSwitch';
import MatterPage from '~/components/Leaf/MatterPage';
import { useAuthContext } from '~/hooks/AuthContext';
import { BrowserViewerPanel } from './browser/Panel';
import { useLatestMessage } from '~/hooks/Messages';
import { AskAnswerHostProvider } from './ask/state';
import MessagesView from './Messages/MessagesView';
import MobileAssistant from './Assistant/Mobile';
import ReplySheet from './Selection/ReplySheet';
import { cn, getAllContentText } from '~/utils';
import Presentation from './Presentation';
import ChatForm from './Input/ChatForm';
import { TraceSurface } from './Trace';
import Lia from '~/components/Lia';
import Landing from './Landing';
import Header from './Header';
import store from '~/store';

function browserSessionScope(token?: string) {
  if (!token) return 0;
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < token.length; index += 1) {
    const char = token.charCodeAt(index);
    first = Math.imul(first ^ char, 0x01000193);
    second = Math.imul(second ^ char, 0x85ebca6b);
  }
  // Keep a stable UI scope without retaining the bearer token in Browser state.
  return ((first >>> 0) & 0x1fffff) * 0x100000000 + (second >>> 0);
}

function LoadingSpinner() {
  return (
    <div className="relative flex-1 overflow-hidden overflow-y-auto">
      <div className="relative flex h-full items-center justify-center">
        <Spinner />
      </div>
    </div>
  );
}

function ReplySheetHost({ userId, conversationId }: { userId: string; conversationId: string }) {
  const selection = useWorkSelection();
  const draft = selection?.replyDraft;
  if (!selection || !draft) return null;
  const chats = draft.references.filter(
    (reference): reference is WhatsAppChatReference => reference.kind === 'whatsapp_chat',
  );
  const references = draft.references.filter(
    (reference): reference is WorkReference => reference.kind !== 'whatsapp_chat',
  );
  if (!chats.length) return null;
  return (
    <ReplySheet
      key={draft.messageId}
      userId={userId}
      conversationId={conversationId}
      messageId={draft.messageId}
      draft={draft.text}
      recoveredFromStorage={draft.recoveredFromStorage}
      chats={chats}
      references={references}
      onDismiss={selection.dismissReplyDraft}
    />
  );
}

function ChatView({
  index = 0,
  project,
  messagesQuery,
  olderMessages,
  routePending = false,
}: {
  index?: number;
  project?: TChatProject;
  messagesQuery: Pick<QueryObserverResult<TMessage[]>, 'data' | 'isLoading' | 'isFetching'> &
    Partial<Pick<QueryObserverResult<TMessage[]>, 'isError' | 'refetch'>>;
  olderMessages?: {
    hasOlder: boolean;
    hasLoadedOlder?: boolean;
    canLoadLatest?: boolean;
    isLoadingOlder: boolean;
    loadOlderError: boolean;
    loadOlder: () => boolean;
    isLoadingLatest?: boolean;
    loadLatestError?: boolean;
    loadLatest?: (canReplace?: () => boolean) => boolean;
    ensureLatest?: () => Promise<boolean>;
  };
  /** The route is loading another conversation, or failed to. */
  routePending?: boolean;
}) {
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const { conversationId } = useParams();
  const { user, token } = useAuthContext();
  const browserAuthSessionScope = useMemo(() => browserSessionScope(token), [token]);
  const activeBrowserConversationId = conversationId ?? Constants.NEW_CONVO;
  const browserRequestScope = useMemo(
    () => JSON.stringify([user?.id, browserAuthSessionScope, activeBrowserConversationId]),
    [user?.id, browserAuthSessionScope, activeBrowserConversationId],
  );
  const currentBrowserRequestScope = useRef(browserRequestScope);
  currentBrowserRequestScope.current = browserRequestScope;
  const browserPendingKey = useCallback(
    (scopeConversationId: string) =>
      JSON.stringify([user?.id, browserAuthSessionScope, scopeConversationId]),
    [user?.id, browserAuthSessionScope],
  );
  const lifecycle = useOptionalLeafLifecycle();
  const masterRoom = lifecycle?.context.data?.room;
  const masterScope =
    masterRoom?.state === 'READY'
      ? { type: masterRoom.type, groupIds: masterRoom.groupIds }
      : undefined;
  const masterQuery = useQuery(
    lifecycle && masterScope
      ? masterConversationKey(lifecycle.accountId, masterScope)
      : ['leafMasterDisabled'],
    () => dataService.resolveLeafMasterConversation(masterScope!),
    { enabled: !!lifecycle && !!masterScope && !!user, staleTime: 30000, retry: false },
  );
  const isWideBrowserLayout = useMediaQuery('(min-width: 1024px)');
  const openBrowserConversation = useAtomValue(browserViewerConversationAtom);
  const browserViewerState = useAtomValue(browserViewerStateAtom);
  const matterPanelOpen = useAtomValue(matterPanelOpenAtom);
  const setMatterPanelOpen = useSetAtom(matterPanelOpenAtom);
  const hasMatterAccess = useFeatureAccess(PermissionTypes.LEAF_MATTER, true);
  const browserStore = useStore();
  const sidebarExpanded = useRecoilValue(store.sidebarExpanded);
  const { setSidebarOpen } = useSidebarToggle();
  const sidebarBeforeBrowserOpen = useRef<boolean | null>(null);
  const matterSidebar = useRef<{
    accountId: string | undefined;
    initial: boolean;
    waitingForClose: boolean;
    manual: boolean;
  } | null>(null);
  const setBrowserViewerConversation = useSetAtom(browserViewerConversationAtom);
  const setBrowserViewerState = useSetAtom(browserViewerStateAtom);
  const setBrowserWorkspaceOpen = useSetAtom(browserWorkspaceOpenAtom);
  const browserNavigation = useRef<AbortController>();
  const browserCancellationRevision = useRef(0);
  const pendingBrowserOpens = useRef(
    new Map<
      string,
      Promise<
        | Pick<
            Awaited<ReturnType<typeof dataService.beginBrowserRun>>,
            'runId' | 'initialNavigationFailed'
          >
        | { runId: string; initialNavigationFailed: true; openFailed: true }
      >
    >(),
  );
  useEffect(() => () => browserNavigation.current?.abort(), [conversationId]);
  const closeBrowserViewer = useCallback(() => {
    browserCancellationRevision.current += 1;
    browserNavigation.current?.abort();
    setBrowserViewerState((current) =>
      current?.startOnOpen ? { ...current, startOnOpen: false } : current,
    );
    setBrowserViewerConversation(null);
    setBrowserWorkspaceOpen(false);
  }, [setBrowserViewerConversation, setBrowserViewerState, setBrowserWorkspaceOpen]);
  const consumeBrowserStartIntent = useCallback(() => {
    setBrowserViewerState((current) =>
      current?.startOnOpen ? { ...current, startOnOpen: false } : current,
    );
  }, [setBrowserViewerState]);
  const reportBrowserStatus = useCallback(
    (indicatorStatus: BrowserViewerIndicatorStatus) => {
      const activeConversation = conversationId ?? Constants.NEW_CONVO;
      setBrowserViewerState((current) =>
        current?.conversationId === activeConversation ? { ...current, indicatorStatus } : current,
      );
    },
    [conversationId, setBrowserViewerState],
  );
  const endBrowserSession = useCallback(async () => {
    browserCancellationRevision.current += 1;
    browserNavigation.current?.abort();
    const activeConversation = conversationId ?? Constants.NEW_CONVO;
    setBrowserViewerState((current) =>
      current?.conversationId === activeConversation ? { ...current, startOnOpen: false } : current,
    );
    const closeOpenRevision = browserStore.get(browserViewerOpenRevisionAtom);
    const opening = pendingBrowserOpens.current.get(browserPendingKey(activeConversation));
    const scope =
      activeConversation === Constants.NEW_CONVO ? {} : { conversationId: activeConversation };
    let runId =
      browserViewerState?.conversationId === activeConversation
        ? browserViewerState.browserRunId
        : undefined;
    if (!runId) {
      try {
        runId = (await dataService.lookupBrowserRun(scope)).runId;
      } catch (error) {
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status !== 404) {
          // Lookup may fail while the same conversation's open is still allocating its
          // server-owned run. Keep the close intent attached to that exact open result.
          if (!opening) throw error;
          runId = (await opening).runId;
        }
      }
      if (!runId && opening) runId = (await opening).runId;
    }
    if (!runId) throw new Error('BROWSER_RUN_UNAVAILABLE');
    const closingRunId = runId;
    setBrowserViewerState((current) =>
      current?.conversationId === activeConversation &&
      (!current.browserRunId || current.browserRunId === closingRunId)
        ? { ...current, browserRunId: closingRunId, closingRunId }
        : current,
    );
    await dataService.closeBrowserRun(runId, activeConversation);
    const current = browserStore.get(browserViewerStateAtom);
    if (
      current?.conversationId === activeConversation &&
      (!current.browserRunId || current.browserRunId === runId)
    ) {
      if (
        !current.hidden &&
        browserStore.get(browserViewerOpenRevisionAtom) !== closeOpenRevision
      ) {
        setBrowserViewerState({
          ...current,
          browserRunId: undefined,
          closingRunId: undefined,
          initialNavigationFailed: undefined,
          openFailed: undefined,
          startOnOpen: true,
          hidden: false,
        });
        setBrowserWorkspaceOpen(true);
        return;
      }
      if (current.previousUnconfirmedRun) {
        setBrowserViewerState({
          conversationId: activeConversation,
          previousUnconfirmedRun: current.previousUnconfirmedRun,
          hidden: true,
        });
      } else {
        setBrowserViewerState(null);
      }
      setBrowserWorkspaceOpen(false);
    }
  }, [
    browserViewerState?.browserRunId,
    browserViewerState?.conversationId,
    browserStore,
    browserAuthSessionScope,
    browserPendingKey,
    conversationId,
    setBrowserViewerState,
    user?.id,
    setBrowserWorkspaceOpen,
  ]);
  const browserMessageSender = useRef<((text: string, browserRunId?: string) => boolean) | null>(
    null,
  );
  const registerBrowserMessageSender = useCallback(
    (sender: ((text: string, browserRunId?: string) => boolean) | null) => {
      browserMessageSender.current = sender;
    },
    [],
  );
  const sendBrowserMessage = useCallback(
    (text: string, browserRunId?: string) =>
      browserMessageSender.current?.(text, browserRunId) ?? false,
    [],
  );
  const startNewBrowserRun = useCallback(
    async (url: string, previousUnconfirmedRunId?: string) => {
      const cancellationRevision = browserCancellationRevision.current;
      const activeConversation = conversationId ?? Constants.NEW_CONVO;
      const requestScope = browserRequestScope;
      const conversation =
        activeConversation === Constants.NEW_CONVO ? {} : { conversationId: activeConversation };
      const current = browserStore.get(browserViewerStateAtom);
      if (currentBrowserRequestScope.current !== requestScope) return false;
      if (current?.conversationId === activeConversation && current.hidden) return false;
      if (
        current?.conversationId === activeConversation &&
        current.browserRunId &&
        current.closingRunId === current.browserRunId
      )
        return false;
      const pending = pendingBrowserOpens.current;
      const pendingKey = browserPendingKey(activeConversation);
      let opening = pending.get(pendingKey);
      if (!opening) {
        opening = dataService.beginBrowserRun({ ...conversation, url }).catch((error: unknown) => {
          const response = (
            error as {
              response?: { status?: number; data?: { code?: string; browserRunId?: unknown } };
            }
          )?.response;
          const runId = response?.data?.browserRunId;
          if (
            response?.status !== 503 ||
            response.data?.code !== 'BROWSER_RUN_UNAVAILABLE' ||
            typeof runId !== 'string' ||
            !runId.trim()
          )
            throw error;
          return { runId, initialNavigationFailed: true as const, openFailed: true as const };
        });
        pending.set(pendingKey, opening);
      }
      try {
        const run = await opening;
        const scopeIsCurrent = currentBrowserRequestScope.current === requestScope;
        if (scopeIsCurrent) {
          setBrowserViewerState((current) => {
            if (current?.conversationId !== activeConversation) return current;
            const existingPrevious = current.previousUnconfirmedRun;
            const preservePrevious =
              !!existingPrevious &&
              existingPrevious?.userId === user?.id &&
              existingPrevious.authSessionScope === browserAuthSessionScope &&
              existingPrevious.conversationId === activeConversation;
            return {
              ...current,
              browserRunId: run.runId,
              closingRunId: current.closingRunId === run.runId ? current.closingRunId : undefined,
              initialNavigationFailed: run.initialNavigationFailed,
              openFailed: 'openFailed' in run ? run.openFailed : undefined,
              ...(browserCancellationRevision.current !== cancellationRevision && {
                startOnOpen: false,
              }),
              ...(previousUnconfirmedRunId && user?.id
                ? {
                    previousUnconfirmedRun: {
                      runId: previousUnconfirmedRunId,
                      userId: user.id,
                      authSessionScope: browserAuthSessionScope,
                      conversationId: activeConversation,
                    },
                  }
                : preservePrevious
                  ? { previousUnconfirmedRun: existingPrevious }
                  : { previousUnconfirmedRun: undefined }),
            };
          });
        }
        return (
          scopeIsCurrent &&
          browserCancellationRevision.current === cancellationRevision &&
          !('openFailed' in run && run.openFailed)
        );
      } catch {
        setBrowserViewerState((current) =>
          currentBrowserRequestScope.current === requestScope &&
          current?.conversationId === activeConversation &&
          browserCancellationRevision.current === cancellationRevision
            ? { ...current, startOnOpen: false, openFailed: true, indicatorStatus: 'error' }
            : current,
        );
        return false;
      } finally {
        if (pending.get(pendingKey) === opening) pending.delete(pendingKey);
      }
    },
    [
      browserStore,
      browserAuthSessionScope,
      browserPendingKey,
      browserRequestScope,
      conversationId,
      setBrowserViewerState,
      user?.id,
    ],
  );
  const startBrowser = useCallback(
    async (url: string) => {
      const cancellationRevision = browserCancellationRevision.current;
      const activeConversation = conversationId ?? Constants.NEW_CONVO;
      const requestScope = browserRequestScope;
      const conversation =
        activeConversation === Constants.NEW_CONVO ? {} : { conversationId: activeConversation };
      const current = browserStore.get(browserViewerStateAtom);
      if (currentBrowserRequestScope.current !== requestScope) return false;
      if (current?.conversationId === activeConversation && current.hidden) return false;
      if (
        current?.conversationId === activeConversation &&
        current.browserRunId &&
        current.closingRunId === current.browserRunId
      )
        return false;
      if (current?.conversationId === activeConversation && current.browserRunId) {
        if (browserNavigation.current) return false;
        const controller = new AbortController();
        browserNavigation.current = controller;
        try {
          await dataService.navigateBrowserRun(
            current.browserRunId,
            { ...conversation, url },
            controller.signal,
          );
          setBrowserViewerState((latest) =>
            currentBrowserRequestScope.current === requestScope &&
            browserCancellationRevision.current === cancellationRevision &&
            latest?.conversationId === activeConversation &&
            latest.browserRunId === current.browserRunId
              ? { ...latest, initialNavigationFailed: undefined, openFailed: undefined }
              : latest,
          );
          return !controller.signal.aborted && currentBrowserRequestScope.current === requestScope;
        } catch {
          return false;
        } finally {
          browserNavigation.current = undefined;
        }
      }
      return startNewBrowserRun(url);
    },
    [browserStore, browserRequestScope, conversationId, setBrowserViewerState, startNewBrowserRun],
  );
  const startNewBrowser = useCallback(
    (url: string) => startNewBrowserRun(url),
    [startNewBrowserRun],
  );
  const startNewBrowserForUnconfirmedRun = useCallback(
    (url: string, previousRunId: string) => {
      const activeConversation = conversationId ?? Constants.NEW_CONVO;
      const current = browserStore.get(browserViewerStateAtom);
      if (
        current?.conversationId !== activeConversation ||
        current.browserRunId !== previousRunId ||
        current.closingRunId === previousRunId
      )
        return false;
      return startNewBrowserRun(url, previousRunId);
    },
    [browserStore, conversationId, startNewBrowserRun],
  );
  const reconnectBrowserSession = useCallback((url: string) => startBrowser(url), [startBrowser]);
  const browserViewerOpen =
    index === 0 && openBrowserConversation === (conversationId ?? Constants.NEW_CONVO);
  const matterOpen = index === 0 && matterPanelOpen && hasMatterAccess && !browserViewerOpen;
  useEffect(() => {
    const state = matterSidebar.current;
    if (matterOpen) {
      if (!state || state.accountId !== user?.id) {
        matterSidebar.current = {
          accountId: user?.id,
          initial: sidebarExpanded,
          waitingForClose: sidebarExpanded,
          manual: false,
        };
        if (sidebarExpanded) setSidebarOpen(false);
      } else if (state.waitingForClose) {
        if (!sidebarExpanded) state.waitingForClose = false;
      } else if (sidebarExpanded) {
        state.manual = true;
      }
      return;
    }
    matterSidebar.current = null;
    if (
      state &&
      state.accountId === user?.id &&
      state.initial &&
      !state.manual &&
      !sidebarExpanded &&
      !browserViewerOpen
    ) {
      setSidebarOpen(true);
    }
  }, [matterOpen, sidebarExpanded, user?.id, browserViewerOpen, setSidebarOpen]);
  useEffect(() => {
    if (browserViewerOpen) setMatterPanelOpen(false);
  }, [browserViewerOpen, setMatterPanelOpen]);
  useEffect(() => {
    if (browserViewerOpen) {
      if (!isWideBrowserLayout || sidebarBeforeBrowserOpen.current !== null) return;
      sidebarBeforeBrowserOpen.current = sidebarExpanded;
      if (sidebarExpanded) setSidebarOpen(false);
      return;
    }

    const restoreSidebar = sidebarBeforeBrowserOpen.current;
    sidebarBeforeBrowserOpen.current = null;
    if (isWideBrowserLayout && restoreSidebar && !sidebarExpanded) setSidebarOpen(true);
  }, [browserViewerOpen, isWideBrowserLayout, setSidebarOpen, sidebarExpanded]);
  useEffect(() => {
    // Do not promote a draft Browser run while its current navigation is being cancelled by a chat switch.
    if (browserNavigation.current) return;

    const activeConversation = conversationId ?? Constants.NEW_CONVO;
    const explicitlyOpenedForConversation = openBrowserConversation === activeConversation;
    const attachingDraftViewer =
      openBrowserConversation === Constants.NEW_CONVO &&
      !!conversationId &&
      conversationId !== Constants.NEW_CONVO;
    // A chat mount must not create viewer state; its selector would make the
    // Browser panel appear even though the user never opened it.
    if (!explicitlyOpenedForConversation && !attachingDraftViewer) return;

    if (
      index !== 0 ||
      openBrowserConversation !== Constants.NEW_CONVO ||
      !conversationId ||
      conversationId === Constants.NEW_CONVO
    ) {
      return;
    }
    const draftOpen = pendingBrowserOpens.current.get(browserPendingKey(Constants.NEW_CONVO));
    const draftRun =
      browserViewerState?.conversationId === Constants.NEW_CONVO
        ? browserViewerState.browserRunId
        : undefined;
    // A pending or failed close still owns this run; route navigation cannot promote it.
    if (draftRun && draftRun === browserViewerState?.closingRunId) return;
    if (draftOpen || draftRun) {
      const existing =
        draftOpen ??
        Promise.resolve({
          runId: draftRun!,
          initialNavigationFailed: browserViewerState?.initialNavigationFailed,
        });
      const attaching = existing.then(async (run) => {
        await dataService.attachBrowserRun(run.runId, conversationId);
        return run;
      });
      const attachedKey = browserPendingKey(conversationId);
      pendingBrowserOpens.current.set(attachedKey, attaching);
      const pending = pendingBrowserOpens.current;
      void attaching
        .then(
          (run) =>
            setBrowserViewerState((current) =>
              current?.conversationId === conversationId
                ? {
                    ...current,
                    browserRunId: run.runId,
                    initialNavigationFailed: run.initialNavigationFailed,
                  }
                : current,
            ),
          () => undefined,
        )
        .finally(() => {
          if (pending.get(attachedKey) === attaching) pending.delete(attachedKey);
        });
    }
    setBrowserViewerState((current) => {
      const preserveCurrent = current?.conversationId === activeConversation;
      const preserveDraft = attachingDraftViewer && current?.conversationId === Constants.NEW_CONVO;
      const previous = preserveCurrent || preserveDraft ? current : undefined;
      return {
        ...(previous ?? {}),
        conversationId: activeConversation,
        hidden: previous?.hidden,
        startOnOpen: previous?.startOnOpen,
        openFailed: previous?.openFailed,
      };
    });
  }, [
    browserViewerState?.browserRunId,
    browserViewerState?.closingRunId,
    browserViewerState?.conversationId,
    browserViewerState?.hidden,
    browserViewerState?.initialNavigationFailed,
    browserViewerState?.openFailed,
    browserStore,
    browserPendingKey,
    conversationId,
    index,
    openBrowserConversation,
    setBrowserViewerState,
  ]);
  const browserCreatedAt = useAtomValue(activeGenerationCreatedAtByConvoId(conversationId ?? ''));
  useEffect(() => setIsComposerFocused(false), [conversationId]);
  const localize = useLocalize();
  const rootSubmission = useAtomValue(submissionByIndex(index));
  const isSubmitting = useIsSubmitting(index);
  const { saveDrafts } = useChatSettings();
  const enterToSend = useRecoilValue(store.enterToSend);
  const autoSendText = useRecoilValue(store.autoSendText);
  const speechSettingsInitialized = useRecoilValue(store.speechSettingsInitialized);
  const centerFormOnLanding = useRecoilValue(store.centerFormOnLanding);
  const pendingAction = useAtomValue(
    pendingApprovalActionFamily(conversationId ?? Constants.NEW_CONVO),
  );

  /** The welcome screen reserves the message column's scrollbar band before any
   *  column exists to measure it (see the column's class list below). */
  useScrollbarGutterSeed();

  /** A conversation carries a footer only for configured content, and the
   *  composer's clearance has to account for the bar when it does — including
   *  before the config answers, so a cold load does not jump. */
  const configuredFooter = useConfiguredFooter();
  const landingFooter = useLandingFooter();

  /** Room an open composer popover needs below the composer; see the atom. */
  const composerLift = useAtomValue(composerLiftFamily(index));

  /** Lia, the welcome screen mascot, stands on the composer band's top edge. */
  const composerBandRef = useRef<HTMLDivElement>(null);

  const methods = useForm<ChatFormValues>({
    defaultValues: { text: '' },
  });

  const fileMap = useFileMapContext();

  const { data: messages, isLoading, isFetching, isError, refetch } = messagesQuery;
  const latestMessage = useLatestMessage(index, conversationId);
  useEffect(() => {
    const replyText = getAllContentText(latestMessage);
    if (
      index !== 0 ||
      isSubmitting ||
      !conversationId ||
      conversationId === Constants.NEW_CONVO ||
      latestMessage?.isCreatedByUser !== false ||
      !replyText ||
      typeof latestMessage.parentMessageId !== 'string' ||
      typeof BroadcastChannel === 'undefined'
    ) {
      return;
    }
    const channel = new BroadcastChannel('leaf-office-assistant-v1');
    channel.postMessage({
      type: 'assistant-reply',
      conversationId,
      messageId: latestMessage.messageId,
      parentMessageId: latestMessage.parentMessageId,
      text: replyText.slice(0, 60_000),
    });
    channel.close();
  }, [conversationId, index, isSubmitting, latestMessage]);
  const messagesTree = useMemo(() => {
    if (messages == null) return null;
    const dataTree = buildTree({ messages, fileMap });
    return dataTree?.length === 0 ? null : (dataTree ?? null);
  }, [messages, fileMap]);

  const chatHelpers = useChatHelpers(index, conversationId, olderMessages?.ensureLatest);
  const addedChatHelpers = useAddedResponse();

  const activeConversation =
    chatHelpers.conversation?.conversationId === conversationId
      ? chatHelpers.conversation
      : undefined;
  const activeSubagentThread = activeConversation?.subagentThread;
  const chatProjectId = activeConversation?.chatProjectId || undefined;

  useAdaptiveSSE(rootSubmission, chatHelpers, false, index);

  // Auto-resume if navigating back to conversation with active job.
  // Wait for messages to load AND the warm-cache background revalidation to
  // settle: a stale invalidated cache mounts with isLoading false while the
  // refetch is in flight, and resume must not build from (or race) it.
  useResumeOnLoad(conversationId, chatHelpers.getMessages, index, !isLoading && !isFetching);

  // Show a server-owned queued follow-up as the next user turn as soon as its
  // predecessor completes, ahead of the receipt and active-job polls.
  const revealQueuedTurn = useQueuedTurnReveal(conversationId, index);

  // Auto-send queued follow-up messages once a run finishes cleanly.
  useQueueDrain(index, conversationId, chatHelpers.ask, revealQueuedTurn);

  let content: JSX.Element | null | undefined;
  const isNewConversation = conversationId === Constants.NEW_CONVO || !conversationId;
  const isLoadedEmptyConversation =
    Array.isArray(messages) &&
    messages.length === 0 &&
    !isLoading &&
    !isFetching &&
    !isError &&
    !routePending &&
    !isSubmitting &&
    !olderMessages?.hasOlder &&
    activeSubagentThread == null;
  const isLandingPage = !messagesTree && (isNewConversation || isLoadedEmptyConversation);
  /** The welcome screen carries the full footer unless the deployment turned it
   *  off; otherwise a footer bar renders only for configured content. */
  const fullFooter = isLandingPage && landingFooter;
  const footerBelow = fullFooter || configuredFooter;
  const isProjectLandingPage = isLandingPage && project != null;
  const messageReadError = (
    <>
      <p>{localize('com_agents_error_generic')}</p>
      {refetch && (
        <Button variant="outline" onClick={() => void refetch()}>
          {localize('com_ui_leaf_retry')}
        </Button>
      )}
    </>
  );

  if (!isLandingPage) {
    if (isError && messages == null) {
      content = (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4" role="alert">
          {messageReadError}
        </div>
      );
    } else if (isLoading && messages == null && conversationId !== Constants.NEW_CONVO) {
      content = <LoadingSpinner />;
    } else {
      content = (
        <>
          {isError && (
            <div
              className="flex shrink-0 flex-wrap items-center justify-center gap-3 p-4"
              role="alert"
            >
              {messageReadError}
            </div>
          )}
          <MessagesView
            key={conversationId}
            messagesTree={messagesTree}
            messages={messages}
            olderMessages={olderMessages}
            initialMessagesReady={!isLoading && !isFetching && !isError}
          />
        </>
      );
    }
  } else {
    content = <Landing centerFormOnLanding={centerFormOnLanding} />;
  }

  const chatFormPlaceholder =
    isProjectLandingPage && project
      ? localize('com_ui_new_chat_in_project', { name: project.name })
      : undefined;

  // Recoil conversation can lag the route during navigation; only announce a
  // title that belongs to the conversation currently in the URL.
  const conversationTitle =
    chatHelpers.conversation?.conversationId === conversationId
      ? chatHelpers.conversation?.title?.trim()
      : undefined;
  const isMaster = !!conversationId && masterQuery.data?.conversationId === conversationId;
  let pageHeading = conversationTitle || localize('com_ui_new_chat');
  if (isLandingPage) pageHeading = localize('com_ui_new_chat');
  if (isMaster) pageHeading = localize('com_ui_leaf_assistant');
  const parentConversationId = activeSubagentThread?.parentConversationId;
  /** Durable child threads are an execution record owned by their parent agent.
   * Human continuation is a separate future fork/promotion flow, never an
   * in-place mutation of this canonical child transcript. */
  const isSubagentThreadReadOnly = activeSubagentThread != null;
  let browserPanelCreatedAt = browserCreatedAt ?? null;
  if (
    browserViewerState?.conversationId === activeBrowserConversationId &&
    browserViewerState.autoOpenedGenerationAt != null
  ) {
    browserPanelCreatedAt = browserViewerState.autoOpenedGenerationAt;
  }
  if (pendingBrowserOpens.current.has(browserPendingKey(activeBrowserConversationId))) {
    browserPanelCreatedAt = null;
  }
  const previousUnconfirmedRun = browserViewerState?.previousUnconfirmedRun;
  let previousUnconfirmedRunId: string | undefined;
  if (
    previousUnconfirmedRun &&
    user?.id === previousUnconfirmedRun.userId &&
    previousUnconfirmedRun.authSessionScope === browserAuthSessionScope &&
    previousUnconfirmedRun.conversationId === activeBrowserConversationId
  ) {
    previousUnconfirmedRunId = previousUnconfirmedRun.runId;
  }

  const browserPanel = browserViewerOpen ? (
    <BrowserViewerPanel
      key="browser"
      conversationId={activeBrowserConversationId}
      createdAt={browserPanelCreatedAt}
      onClose={closeBrowserViewer}
      onEndSession={endBrowserSession}
      onStartBrowser={startBrowser}
      onStartNewBrowser={startNewBrowser}
      onStartNewBrowserForUnconfirmedRun={startNewBrowserForUnconfirmedRun}
      onReconnectBrowserSession={reconnectBrowserSession}
      startOnOpen={browserViewerState?.startOnOpen === true}
      onStartIntentConsumed={consumeBrowserStartIntent}
      onStatusChange={reportBrowserStatus}
      browserRunId={browserViewerState?.browserRunId}
      authSessionScope={browserAuthSessionScope}
      previousUnconfirmedRunId={previousUnconfirmedRunId}
      initialNavigationFailed={browserViewerState?.initialNavigationFailed}
      openFailed={browserViewerState?.openFailed}
      userId={user?.id}
      onReplyToAssistant={(text) => sendBrowserMessage(text, browserViewerState?.browserRunId)}
    />
  ) : null;
  const matterPanel = matterOpen ? (
    <section
      key="matter"
      className="bg-surface-primary border-border-light flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l"
    >
      <MatterPage onClose={() => setMatterPanelOpen(false)} />
    </section>
  ) : null;

  return (
    <InteractionHost key={`${user?.id ?? ''}:${conversationId ?? 'new'}`}>
      <WorkSelectionProvider
        key={`${user?.id ?? ''}:${conversationId ?? 'new'}`}
        userId={user?.id ?? ''}
        messages={messages}
        draftMessageId={latestMessage?.messageId}
      >
        <ReplySheetHost userId={user?.id ?? ''} conversationId={conversationId ?? ''} />
        <AskAnswerHostProvider saveDrafts={saveDrafts}>
          <ChatFormProvider {...methods}>
            <ComposerRestoreProvider>
              <QueuedTurnPortalProvider>
                <ChatContext.Provider value={chatHelpers}>
                  <AddedChatContext.Provider value={addedChatHelpers}>
                    <ApprovalProvider pendingAction={pendingAction}>
                      <Presentation routePending={routePending}>
                        <TraceSurface conversationId={conversationId}>
                          <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-clip">
                            <h1 className="sr-only">{pageHeading}</h1>
                            {/* Marks the header's controls as this pane's, so a pane-scoped
                        shortcut pressed from them acts here, not on the first pane. */}
                            <div data-chat-pane-portal={index} className="contents">
                              <Header
                                parentConversationId={parentConversationId}
                                readOnly={isSubagentThreadReadOnly}
                              />
                            </div>
                            {index === 0 && (
                              <GroupSwitch
                                headerAction={
                                  <MobileAssistant
                                    index={index}
                                    latestMessage={latestMessage}
                                    isComposerFocused={isComposerFocused}
                                  />
                                }
                              />
                            )}
                            {!isLandingPage && chatProjectId && (
                              <ProjectBadge projectId={chatProjectId} />
                            )}
                            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
                              {[
                                !isWideBrowserLayout && (browserPanel || matterPanel),
                                <div
                                  key="chat"
                                  data-chat-pane={index}
                                  style={
                                    isLandingPage && composerLift > 0
                                      ? { transform: `translateY(-${composerLift}px)` }
                                      : undefined
                                  }
                                  className={cn(
                                    'flex min-h-0 min-w-0 flex-1 flex-col',
                                    (browserViewerOpen || matterOpen) && 'lg:flex-[0_0_43%]',
                                    isLandingPage && 'relative',
                                    isLandingPage
                                      ? /* The gutter is reserved once per state, wherever the
                               centring happens. A conversation centres the composer
                               inside the band below, against a message column that
                               holds the scrollbar band back; the landing page centres
                               this whole column instead, greeting and composer
                               together, so it holds the same band back here. Without
                               it the composer lands 4px right of where a conversation
                               puts it and slides sideways on the way in. */
                                        'scrollbar-gutter-spacer flex-1 items-center justify-end sm:justify-center'
                                      : 'overflow-hidden',
                                    !isLandingPage && chatProjectId && 'pt-9',
                                  )}
                                >
                                  <OwnerTextProvider
                                    messages={messages ?? null}
                                    conversationId={conversationId}
                                    isSubmitting={isSubmitting}
                                  >
                                    {content}
                                  </OwnerTextProvider>
                                  {/* Named + opaque so a view transition (the ask_user_question
                        popover ⇄ chat-card morph) paints the whole composer band
                        over the travelling card instead of letting it show
                        through below the composer. The background matches the
                        page, so normal rendering is unchanged. The named surface
                        is a stacking context; keep it above positioned tool glyphs
                        so they cannot paint through the approval preview. */}
                                  <div
                                    ref={composerBandRef}
                                    data-chat-composer-band={index}
                                    className={cn(
                                      'bg-surface-canvas relative z-10 w-full min-w-0 shrink-0 [view-transition-name:chat-form]',
                                      !isLandingPage && 'scrollbar-gutter-spacer',
                                      isLandingPage &&
                                        'max-w-3xl transition-all duration-200 xl:max-w-4xl',
                                    )}
                                  >
                                    {isLandingPage && <ConversationStarters />}
                                    {isSubagentThreadReadOnly ? (
                                      <div
                                        className="text-text-secondary mx-auto w-full max-w-3xl px-4 py-3 text-center text-sm xl:max-w-4xl"
                                        role="note"
                                      >
                                        {localize('com_ui_subagent_thread_read_only')}
                                      </div>
                                    ) : (
                                      <ChatForm
                                        index={index}
                                        routePending={routePending}
                                        placeholder={chatFormPlaceholder}
                                        project={isProjectLandingPage ? project : undefined}
                                        isLandingPage={isLandingPage}
                                        enterToSend={enterToSend}
                                        autoSendText={autoSendText}
                                        speechSettingsInitialized={speechSettingsInitialized}
                                        footerBelow={footerBelow}
                                        centerFormOnLanding={centerFormOnLanding}
                                        onComposerFocusChange={setIsComposerFocused}
                                        onBrowserMessageSenderChange={registerBrowserMessageSender}
                                        browserRunId={
                                          browserViewerState?.conversationId ===
                                          (conversationId ?? Constants.NEW_CONVO)
                                            ? browserViewerState.browserRunId
                                            : undefined
                                        }
                                      />
                                    )}
                                    {/* The generic disclaimer and the policy links are the
                              welcome screen's; a deployment's own footer stays
                              with the conversation that always showed it. */}
                                    {!fullFooter && configuredFooter && <Footer configuredOnly />}
                                  </div>
                                  <Lia
                                    bandRef={composerBandRef}
                                    landing={isLandingPage}
                                    submission={rootSubmission}
                                  />
                                  {fullFooter && <Footer />}
                                </div>,
                                isWideBrowserLayout && (browserPanel || matterPanel),
                              ]}
                            </div>
                          </div>
                        </TraceSurface>
                      </Presentation>
                    </ApprovalProvider>
                  </AddedChatContext.Provider>
                </ChatContext.Provider>
              </QueuedTurnPortalProvider>
            </ComposerRestoreProvider>
          </ChatFormProvider>
        </AskAnswerHostProvider>
      </WorkSelectionProvider>
    </InteractionHost>
  );
}

export default memo(ChatView);
