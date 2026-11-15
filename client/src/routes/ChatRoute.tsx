import { useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useIsSubmitting } from '@librechat/chat/react';
import { useRecoilCallback, useRecoilValue } from 'recoil';
import { Button, Spinner, useToastContext } from '@librechat/client';
import { useGetModelsQuery } from 'librechat-data-provider/react-query';
import {
  UNSAFE_DataRouterContext,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  Constants,
  EModelEndpoint,
  PermissionBits,
  isForcedTemporaryRetention,
} from 'librechat-data-provider';
import type { TPreset, TAgentsMap } from 'librechat-data-provider';
import {
  defaultSpecAwaitsAgents,
  mergeQuerySettingsWithSpec,
  processValidSettings,
  getDefaultModelSpec,
  getModelSpecPreset,
  hasModelSelection,
  isNotFoundError,
  isTemporaryConversation,
  logger,
  clearMessagesCache,
} from '~/utils';
import {
  useGetConvoIdQuery,
  useGetStartupConfig,
  useGetEndpointsQuery,
  useListAgentsQuery,
  useProjectQuery,
  useGetMessagesByConvoId,
  useOlderMessages,
} from '~/data-provider';
import {
  useAssistantListMap,
  useIdChangeEffect,
  useAppStartup,
  useNewConvo,
  useLocalize,
} from '~/hooks';
import { ToolCallsMapProvider, useAgentsMapContext } from '~/Providers';
import { AuthPending, useAuthContext } from '~/hooks/AuthContext';
import ChatView from '~/components/Chat/ChatView';
import { NotificationSeverity } from '~/common';
import useAuthRedirect from './useAuthRedirect';
import temporaryStore from '~/store/temporary';
import store from '~/store';

const isValidChatProjectId = (projectId: string | null): projectId is string =>
  projectId != null && /^[a-f\d]{24}$/i.test(projectId);

export default function ChatRoute({ defaultAgentId }: { defaultAgentId?: string } = {}) {
  const dataRouter = useContext(UNSAFE_DataRouterContext)?.router;
  const location = useLocation();
  const routeIsCurrent = !dataRouter || dataRouter.state.location.pathname === location.pathname;
  const startupQuery = useGetStartupConfig({ retry: false });
  const startupConfig = startupQuery.data;
  const { roleLoadFailed, retryRoles } = useAuthContext();
  const { isAuthenticated, user, roles } = useAuthRedirect();
  const queryClient = useQueryClient();

  const defaultTemporaryChat = useRecoilValue(temporaryStore.defaultTemporaryChat);
  const setIsTemporary = useRecoilCallback(
    ({ set }) =>
      (value: boolean) => {
        set(temporaryStore.isTemporary, value);
      },
    [],
  );
  const index = 0;
  const [searchParams, setSearchParams] = useSearchParams();
  const { conversationId = '' } = useParams();
  const isSubmitting = useIsSubmitting(index);
  const messagesQuery = useGetMessagesByConvoId(
    conversationId,
    {
      enabled: isAuthenticated && Boolean(conversationId) && conversationId !== Constants.SEARCH,
      refetchOnMount: true,
    },
    { isStreaming: isSubmitting },
  );
  const olderMessages = useOlderMessages(conversationId, { isStreaming: isSubmitting });
  const projectIdParam = searchParams.get('projectId');
  const chatProjectId = isValidChatProjectId(projectIdParam) ? projectIdParam : null;
  useIdChangeEffect(conversationId);
  const { hasSetConversation, conversation } = store.useCreateConversationAtom(index);
  const conversationMatchesRoute = conversation?.conversationId === conversationId;
  const existingConvoNeedsInit =
    Boolean(conversationId) &&
    conversationId !== Constants.NEW_CONVO &&
    conversationId !== Constants.SEARCH &&
    !conversationMatchesRoute;
  const [routeState, setRouteState] = useState({
    conversationId,
    pending: conversation != null && conversation.conversationId !== conversationId,
  });
  /** History navigation changes the route without running the sidebar's conversation setter.
   * Only a route change may request reconciliation: a newly submitted conversation can acquire
   * its server id before the URL catches up, and must not be reset to a new chat. */
  if (routeState.conversationId !== conversationId) {
    setRouteState({ conversationId, pending: conversation?.conversationId !== conversationId });
  } else if (routeState.pending && conversation?.conversationId === conversationId) {
    setRouteState({ conversationId, pending: false });
  }
  useAppStartup({ startupConfig, user });
  const { newConversation } = useNewConvo();
  const { showToast } = useToastContext();
  const localize = useLocalize();
  const projectQuery = useProjectQuery(chatProjectId, {
    enabled: isAuthenticated && Boolean(chatProjectId),
    retry: false,
    staleTime: 30000,
    cacheTime: 300000,
  });
  /**
   * The scoped project is *confirmed gone* — a not-found/not-owned (404) response,
   * or a success that resolved to a different/empty project. Transient failures
   * (500, network, auth refresh race) are deliberately excluded: this query runs with
   * `retry: false`, so treating any error as "gone" would unscope a valid project on
   * a single blip.
   */
  const projectNotFound = projectQuery.isError && isNotFoundError(projectQuery.error);
  const projectFailed =
    conversationId === Constants.NEW_CONVO &&
    Boolean(chatProjectId) &&
    projectQuery.isError &&
    !projectNotFound;
  /**
   * Trust the scope when the project resolves to itself, and keep showing it through
   * transient errors via React Query's retained data — but never for a project that
   * is confirmed gone (otherwise the deleted project's chip lingers).
   */
  const verifiedChatProjectId =
    !projectNotFound && projectQuery.data?._id === chatProjectId ? chatProjectId : null;
  const projectTemplate = useMemo(
    () => (verifiedChatProjectId ? { chatProjectId: verifiedChatProjectId } : {}),
    [verifiedChatProjectId],
  );

  /**
   * The scoped project is gone even though the URL still carries `?projectId`. Drop
   * the param so the new-chat landing reverts to an unscoped chat — otherwise the
   * stale chip lingers and sends target a dead project.
   */
  const projectScopeMissing =
    Boolean(chatProjectId) &&
    conversationId === Constants.NEW_CONVO &&
    (projectNotFound || (projectQuery.isSuccess && projectQuery.data?._id !== chatProjectId));

  useEffect(() => {
    if (!projectScopeMissing) {
      return;
    }
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        next.delete('projectId');
        return next;
      },
      { replace: true },
    );
  }, [projectScopeMissing, setSearchParams]);

  const modelsQuery = useGetModelsQuery({
    retry: false,
    enabled: isAuthenticated,
    refetchOnMount: 'always',
  });
  const initialConvoQuery = useGetConvoIdQuery(conversationId, {
    retry: false,
    enabled:
      routeIsCurrent &&
      isAuthenticated &&
      Boolean(conversationId) &&
      conversationId !== Constants.NEW_CONVO &&
      conversationId !== Constants.SEARCH &&
      (!hasSetConversation.current || existingConvoNeedsInit || routeState.pending),
  });
  const endpointsQuery = useGetEndpointsQuery({ enabled: isAuthenticated, retry: false });
  const assistantListMap = useAssistantListMap();
  /** The map comes from Root's shared context (one mapping pass app-wide); the
   * select-less observer only tracks settle state. Only a loaded list may
   * invalidate a stored agent pick: on a transient catalog failure after retries,
   * the map stays unknown, the pick stays trusted, and the gate below
   * releases so the landing never hangs on the error. */
  const agentsMap: TAgentsMap | undefined = useAgentsMapContext();
  const agentsQuery = useListAgentsQuery(
    { requiredPermission: PermissionBits.VIEW },
    { enabled: isAuthenticated, retry: false },
  );

  const isTemporaryChat = isTemporaryConversation(conversation);
  const forceTemporaryChat = isForcedTemporaryRetention(startupConfig?.interface?.retentionMode);

  useEffect(() => {
    if (conversationId === Constants.NEW_CONVO) {
      setIsTemporary(forceTemporaryChat || defaultTemporaryChat);
    } else if (forceTemporaryChat || isTemporaryChat) {
      setIsTemporary(true);
    } else {
      setIsTemporary(false);
    }
  }, [conversationId, isTemporaryChat, setIsTemporary, defaultTemporaryChat, forceTemporaryChat]);

  /** This effect is mainly for the first conversation state change on first load of the page.
   *  Adjusting this may have unintended consequences on the conversation state.
   */
  useEffect(() => {
    // Recoil can commit the selected conversation before the router render catches up.
    // Never let a passive initializer for the departed route navigate back to it.
    if (dataRouter && dataRouter.state.location.pathname !== location.pathname) return;
    // Wait for roles to load so hasAgentAccess has a definitive value in useNewConvo
    if (
      !isAuthenticated ||
      roleLoadFailed ||
      projectFailed ||
      startupQuery.isError ||
      endpointsQuery.isError ||
      modelsQuery.isError
    )
      return;
    if (initialConvoQuery.isError && !isNotFoundError(initialConvoQuery.error)) return;
    const rolesLoaded = roles?.USER != null;
    const isNewConvo = conversationId === Constants.NEW_CONVO;
    const initialConvoMatchesRoute = initialConvoQuery.data?.conversationId === conversationId;
    const isDraftNewConvo = conversation?.conversationId === Constants.NEW_CONVO;
    const draftProjectMismatch = verifiedChatProjectId
      ? conversation?.chatProjectId !== verifiedChatProjectId
      : conversation?.chatProjectId != null;
    const draftMasterMismatch =
      isNewConvo &&
      Boolean(defaultAgentId) &&
      (conversation?.endpoint !== EModelEndpoint.agents ||
        conversation?.agent_id !== defaultAgentId);
    const newConvoNeedsInit =
      isNewConvo &&
      (!conversation || (isDraftNewConvo && draftProjectMismatch) || draftMasterMismatch);
    const shouldSetConvo =
      (startupConfig &&
        rolesLoaded &&
        (!hasSetConversation.current ||
          newConvoNeedsInit ||
          existingConvoNeedsInit ||
          routeState.pending) &&
        !modelsQuery.data?.initial) ??
      false;
    /* Early exit if startupConfig is not loaded and conversation is already set and only initial models have loaded */
    if (!shouldSetConvo) {
      return;
    }

    if (isNewConvo && chatProjectId && projectQuery.isLoading) {
      return;
    }

    const queryParams: Record<string, string> = {};
    const masterAgentId = isNewConvo ? defaultAgentId?.trim() : undefined;
    searchParams.forEach((value, key) => {
      if (
        !masterAgentId &&
        key !== 'prompt' &&
        key !== 'q' &&
        key !== 'submit' &&
        key !== 'projectId'
      ) {
        queryParams[key] = value;
      }
    });
    if (masterAgentId) {
      queryParams.endpoint = EModelEndpoint.agents;
      queryParams.agent_id = masterAgentId;
    }
    const querySettings = processValidSettings(queryParams);

    const notFoundConvo =
      Boolean(conversationId) &&
      !isNewConvo &&
      initialConvoQuery.isError &&
      isNotFoundError(initialConvoQuery.error);

    /** A stored agent pick can only be validated against the loaded agent list
     * (it may name an agent since deleted, or one from another org sharing this
     * browser storage). Defer the first conversation until the list settles.
     * A URL naming its own selection skips the wait only on the new-chat branch,
     * where it takes precedence over the stored pick; the 404 fallback never
     * applies query settings, so it always waits. */
    const awaitsAgentList =
      agentsMap == null &&
      !agentsQuery.isError &&
      defaultSpecAwaitsAgents(startupConfig, endpointsQuery.data);
    if (awaitsAgentList && (notFoundConvo || (isNewConvo && !hasModelSelection(querySettings)))) {
      return;
    }

    const getNewConvoPreset = () => {
      /** A spec named in the URL is an explicit selection: it must resolve to its own
       * full preset, or stale last-selection state (endpoint/agent) fills the gaps.
       * Names absent from the client config (e.g. `showInMenu: false`) stay in the
       * query settings untouched, since they remain resolvable server-side by name. */
      const urlSpec = querySettings.spec
        ? startupConfig?.modelSpecs?.list?.find((spec) => spec.name === querySettings.spec)
        : undefined;

      const result = urlSpec
        ? undefined
        : getDefaultModelSpec(startupConfig, endpointsQuery.data, agentsMap);
      const spec = urlSpec ?? result?.default ?? result?.last ?? result?.softDefault;
      const specPreset = spec ? getModelSpecPreset(spec) : undefined;

      if (Object.keys(querySettings).length > 0) {
        return mergeQuerySettingsWithSpec(specPreset, querySettings);
      }
      return specPreset;
    };

    if (isNewConvo && endpointsQuery.data && modelsQuery.data) {
      const preset = getNewConvoPreset();

      logger.log('conversation', 'ChatRoute, new convo effect', conversation);
      clearMessagesCache(queryClient, conversation?.conversationId);
      newConversation({
        modelsData: modelsQuery.data,
        template: projectTemplate,
        ...(preset ? { preset } : {}),
      });

      hasSetConversation.current = true;
    } else if (
      initialConvoMatchesRoute &&
      initialConvoQuery.data &&
      endpointsQuery.data &&
      modelsQuery.data
    ) {
      logger.log('conversation', 'ChatRoute initialConvoQuery', initialConvoQuery.data);
      newConversation({
        template: initialConvoQuery.data,
        /* this is necessary to load all existing settings */
        preset: initialConvoQuery.data as TPreset,
        modelsData: modelsQuery.data,
      });
      hasSetConversation.current = true;
    } else if (
      conversationId &&
      endpointsQuery.data &&
      modelsQuery.data &&
      initialConvoQuery.isError &&
      isNotFoundError(initialConvoQuery.error)
    ) {
      const result = getDefaultModelSpec(startupConfig, endpointsQuery.data, agentsMap);
      const spec = result?.default ?? result?.last ?? result?.softDefault;
      showToast({
        message: localize('com_ui_conversation_not_found'),
        severity: NotificationSeverity.WARNING,
      });
      logger.log(
        'conversation',
        'ChatRoute initialConvoQuery isNotFoundError',
        initialConvoQuery.error,
      );
      newConversation({
        modelsData: modelsQuery.data,
        ...(spec ? { preset: getModelSpecPreset(spec) } : {}),
      });
      hasSetConversation.current = true;
    } else if (
      isNewConvo &&
      assistantListMap[EModelEndpoint.assistants] &&
      assistantListMap[EModelEndpoint.azureAssistants]
    ) {
      const preset = getNewConvoPreset();

      logger.log('conversation', 'ChatRoute new convo, assistants effect', conversation);
      clearMessagesCache(queryClient, conversation?.conversationId);
      newConversation({
        modelsData: modelsQuery.data,
        template: projectTemplate,
        ...(preset ? { preset } : {}),
      });
      hasSetConversation.current = true;
    } else if (
      initialConvoMatchesRoute &&
      assistantListMap[EModelEndpoint.assistants] &&
      assistantListMap[EModelEndpoint.azureAssistants]
    ) {
      logger.log('conversation', 'ChatRoute convo, assistants effect', initialConvoQuery.data);
      newConversation({
        template: initialConvoQuery.data,
        preset: initialConvoQuery.data as TPreset,
        modelsData: modelsQuery.data,
      });
      hasSetConversation.current = true;
    }
    /* Creates infinite render if all dependencies included due to newConversation invocations exceeding call stack before hasSetConversation.current becomes truthy */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dataRouter,
    location.pathname,
    isAuthenticated,
    existingConvoNeedsInit,
    routeState.pending,
    roleLoadFailed,
    projectFailed,
    startupQuery.isError,
    endpointsQuery.isError,
    modelsQuery.isError,
    roles,
    agentsMap,
    agentsQuery.isError,
    startupConfig,
    initialConvoQuery.data,
    initialConvoQuery.isError,
    initialConvoQuery.error,
    endpointsQuery.data,
    modelsQuery.data,
    assistantListMap,
    chatProjectId,
    projectQuery.data?._id,
    projectQuery.isLoading,
    projectTemplate,
    queryClient,
    conversation?.chatProjectId,
    conversation?.conversationId,
    conversationId,
    defaultAgentId,
  ]);

  const conversationFailed = initialConvoQuery.isError && !isNotFoundError(initialConvoQuery.error);
  const readFailed =
    projectFailed ||
    roleLoadFailed ||
    startupQuery.isError ||
    endpointsQuery.isError ||
    modelsQuery.isError ||
    conversationFailed;
  const retryReads = () => {
    if (projectFailed) void projectQuery.refetch();
    if (roleLoadFailed) retryRoles();
    if (startupQuery.isError) void startupQuery.refetch();
    if (endpointsQuery.isError) void endpointsQuery.refetch();
    if (modelsQuery.isError) void modelsQuery.refetch();
    if (conversationFailed) void initialConvoQuery.refetch();
  };

  if (!isAuthenticated) return <AuthPending />;

  const readFailure = readFailed ? (
    <div
      className="text-text-primary flex flex-1 flex-col items-center justify-center gap-3 p-4"
      role="alert"
    >
      <p>{localize('com_agents_error_generic')}</p>
      <Button variant="outline" onClick={retryReads}>
        {localize('com_ui_leaf_retry')}
      </Button>
    </div>
  ) : null;
  const hasUsableConversation =
    conversation &&
    !existingConvoNeedsInit &&
    conversation.conversationId !== Constants.SEARCH &&
    conversationId &&
    startupConfig &&
    roles?.USER &&
    endpointsQuery.data &&
    modelsQuery.data &&
    !modelsQuery.data.initial;
  if (
    readFailed &&
    (roleLoadFailed || projectFailed || !hasUsableConversation || conversationFailed)
  )
    return readFailure;

  if (
    endpointsQuery.isLoading ||
    modelsQuery.isLoading ||
    !startupConfig ||
    !roles?.USER ||
    modelsQuery.data?.initial ||
    !conversation ||
    (existingConvoNeedsInit && !routeState.pending) ||
    !conversationId ||
    conversation.conversationId === Constants.SEARCH
  ) {
    return (
      <div className="flex h-screen items-center justify-center" aria-live="polite" role="status">
        <Spinner tone="primary" />
        <span className="sr-only">{localize('com_ui_loading')}</span>
      </div>
    );
  }

  return (
    <>
      {readFailure}
      <ToolCallsMapProvider conversationId={conversation.conversationId ?? ''}>
        {routeState.pending && (
          <div
            className="flex h-screen items-center justify-center"
            aria-live="polite"
            role="status"
          >
            {initialConvoQuery.isError && !initialConvoQuery.isFetching ? (
              <div className="flex flex-col items-center gap-3" role="alert">
                <p>{localize('com_ui_conversation_load_error')}</p>
                <Button onClick={() => initialConvoQuery.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            ) : (
              <Spinner tone="primary" />
            )}
          </div>
        )}
        <div hidden={routeState.pending} className={routeState.pending ? 'hidden' : 'contents'}>
          <ChatView
            index={index}
            messagesQuery={messagesQuery}
            olderMessages={olderMessages}
            project={verifiedChatProjectId ? projectQuery.data : undefined}
            routePending={routeState.pending}
          />
        </div>
      </ToolCallsMapProvider>
    </>
  );
}
