import { useContext, useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilCallback, useRecoilValue } from 'recoil';
import { Button, Spinner, useToastContext } from '@librechat/client';
import {
  UNSAFE_DataRouterContext,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { useGetModelsQuery } from 'librechat-data-provider/react-query';
import { Constants, EModelEndpoint, PermissionBits } from 'librechat-data-provider';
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
} from '~/data-provider';
import {
  useAssistantListMap,
  useIdChangeEffect,
  useAppStartup,
  useNewConvo,
  useLocalize,
} from '~/hooks';
import { ToolCallsMapProvider, useAgentsMapContext } from '~/Providers';
import ChatView from '~/components/Chat/ChatView';
import { NotificationSeverity } from '~/common';
import useAuthRedirect from './useAuthRedirect';
import temporaryStore from '~/store/temporary';
import store from '~/store';
import { AuthPending, useAuthContext } from '~/hooks/AuthContext';

const isValidChatProjectId = (projectId: string | null): projectId is string =>
  projectId != null && /^[a-f\d]{24}$/i.test(projectId);

export default function ChatRoute() {
  const dataRouter = useContext(UNSAFE_DataRouterContext)?.router;
  const location = useLocation();
  const routeIsCurrent = !dataRouter || dataRouter.state.location.pathname === location.pathname;
  const startupQuery = useGetStartupConfig();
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
  useAppStartup({ startupConfig, user });

  const index = 0;
  const [searchParams, setSearchParams] = useSearchParams();
  const { conversationId = '' } = useParams();
  const isSubmitting = useRecoilValue(store.isSubmittingFamily(index));
  const messagesQuery = useGetMessagesByConvoId(
    conversationId,
    {
      enabled: isAuthenticated && Boolean(conversationId) && conversationId !== Constants.SEARCH,
      refetchOnMount: true,
    },
    { isStreaming: isSubmitting },
  );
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
    enabled: isAuthenticated,
    refetchOnMount: 'always',
  });
  const initialConvoQuery = useGetConvoIdQuery(conversationId, {
    enabled:
      routeIsCurrent &&
      isAuthenticated &&
      Boolean(conversationId) &&
      conversationId !== Constants.NEW_CONVO &&
      conversationId !== Constants.SEARCH &&
      (!hasSetConversation.current || existingConvoNeedsInit),
  });
  const endpointsQuery = useGetEndpointsQuery({ enabled: isAuthenticated });
  const assistantListMap = useAssistantListMap();
  /** The map comes from Root's shared context (one mapping pass app-wide); the
   * select-less observer only tracks settle state. Only a loaded list may
   * invalidate a stored agent pick: on a transient catalog failure (retries are
   * disabled) the map stays unknown, the pick stays trusted, and the gate below
   * releases so the landing never hangs on the error. */
  const agentsMap: TAgentsMap | undefined = useAgentsMapContext();
  const agentsQuery = useListAgentsQuery(
    { requiredPermission: PermissionBits.VIEW },
    { enabled: isAuthenticated },
  );

  const isTemporaryChat = isTemporaryConversation(conversation);

  useEffect(() => {
    if (conversationId === Constants.NEW_CONVO) {
      setIsTemporary(defaultTemporaryChat);
    } else if (isTemporaryChat) {
      setIsTemporary(isTemporaryChat);
    } else {
      setIsTemporary(false);
    }
  }, [conversationId, isTemporaryChat, setIsTemporary, defaultTemporaryChat]);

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
    const newConvoNeedsInit =
      isNewConvo && (!conversation || (isDraftNewConvo && draftProjectMismatch));
    const shouldSetConvo =
      (startupConfig &&
        rolesLoaded &&
        (!hasSetConversation.current || newConvoNeedsInit || existingConvoNeedsInit) &&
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
    searchParams.forEach((value, key) => {
      if (key !== 'prompt' && key !== 'q' && key !== 'submit' && key !== 'projectId') {
        queryParams[key] = value;
      }
    });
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
    roleLoadFailed,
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
  ]);

  const conversationFailed = initialConvoQuery.isError && !isNotFoundError(initialConvoQuery.error);
  const readFailed =
    roleLoadFailed ||
    startupQuery.isError ||
    endpointsQuery.isError ||
    modelsQuery.isError ||
    conversationFailed;
  const retryReads = () => {
    if (roleLoadFailed) retryRoles();
    if (startupQuery.isError) void startupQuery.refetch();
    if (endpointsQuery.isError) void endpointsQuery.refetch();
    if (modelsQuery.isError) void modelsQuery.refetch();
    if (conversationFailed) void initialConvoQuery.refetch();
  };

  if (!isAuthenticated) return <AuthPending />;

  const readFailure = readFailed ? (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-text-primary"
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
  if (readFailed && (roleLoadFailed || !hasUsableConversation || conversationFailed))
    return readFailure;

  if (
    endpointsQuery.isLoading ||
    modelsQuery.isLoading ||
    !startupConfig ||
    !roles?.USER ||
    modelsQuery.data?.initial ||
    !conversation ||
    existingConvoNeedsInit ||
    !conversationId ||
    conversation.conversationId === Constants.SEARCH
  ) {
    return (
      <div className="flex h-screen items-center justify-center" aria-live="polite" role="status">
        <Spinner className="text-text-primary" />
        <span className="sr-only">{localize('com_ui_loading')}</span>
      </div>
    );
  }

  return (
    <>
      {readFailure}
      <ToolCallsMapProvider conversationId={conversation.conversationId ?? ''}>
        <ChatView
          index={index}
          messagesQuery={messagesQuery}
          project={verifiedChatProjectId ? projectQuery.data : undefined}
        />
      </ToolCallsMapProvider>
    </>
  );
}
