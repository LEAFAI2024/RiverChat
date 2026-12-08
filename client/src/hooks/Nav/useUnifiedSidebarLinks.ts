import { createElement, useEffect, useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import { useToastContext } from '@librechat/client';
import { dataService } from 'librechat-data-provider';
import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUserKeyQuery } from 'librechat-data-provider/react-query';
import {
  getConfigDefaults,
  getEndpointField,
  PermissionTypes,
  Permissions,
  roundcubeUrlSchema,
} from 'librechat-data-provider';
import {
  AlarmClock,
  BarChart3,
  BookOpen,
  CalendarDays,
  ClipboardList,
  ContactRound,
  Folder,
  Globe,
  ListTodo,
  Mail,
  MessageCircle,
  MessagesSquare,
} from 'lucide-react';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { LucideProps } from 'lucide-react';
import type { NavLink } from '~/common';
import {
  type BrowserViewerIndicatorStatus,
  browserViewerConversationAtom,
  browserViewerOpenRevisionAtom,
  browserViewerStateAtom,
} from '~/components/Chat/browser/state';
import {
  createBrowserRunStatusQueryKey,
  hasTrustedBrowserIdentity,
  useBrowserIdentityScope,
} from '~/components/Chat/browser/scope';
import {
  useGetEndpointsQuery,
  useGetStartupConfig,
  useGetUserQuery,
  useInsightsAccessQuery,
} from '~/data-provider';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import { MATTER_DEFAULT_AGENT_MASTER } from '~/components/Leaf/Matter/preferences';
import { getBrowserIndicatorDotClass } from '~/components/Chat/browser/indicator';
import { getActiveRouteLinkId } from '~/components/UnifiedSidebar/route';
import { matterPanelOpenAtom } from '~/components/Leaf/matterPanel';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import useSelectAgent from '~/hooks/Agents/useSelectAgent';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import MatterIcon from '~/components/Leaf/Matter/Icon';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAgentsMapContext } from '~/Providers';
import useLocalize from '~/hooks/useLocalize';
import { useAuthContext } from '~/hooks';
import store from '~/store';

const defaultInterface = getConfigDefaults().interface;
const hiddenSidebarIds = new Set(['skills', 'memories', 'bookmarks', 'mcp-builder']);

function BrowserStatusIcon(props: LucideProps) {
  const browserState = useAtomValue(browserViewerStateAtom);
  const location = useLocation();
  const { user } = useAuthContext();
  const identityScope = useBrowserIdentityScope(user?.id, user?.provider);
  const identityIsTrusted = hasTrustedBrowserIdentity(identityScope);
  const routeConversation = location.pathname.match(/^\/c\/([^/]+)/)?.[1];
  let conversationId = routeConversation;
  if (conversationId) {
    try {
      conversationId = decodeURIComponent(conversationId);
    } catch {
      conversationId = undefined;
    }
  } else if (browserState?.conversationId && browserState.conversationId !== 'new') {
    conversationId = browserState.conversationId;
  }
  const localStateIsVisible =
    !!conversationId &&
    browserState?.conversationId === conversationId &&
    browserState.identityScopeKey === identityScope.key &&
    identityIsTrusted;
  const serverStatus = useQuery({
    queryKey: useMemo(
      () => createBrowserRunStatusQueryKey(user?.id, identityScope.key, conversationId),
      [conversationId, identityScope.key, user?.id],
    ),
    queryFn: ({ signal }) => dataService.getBrowserRunStatus(conversationId!, signal),
    enabled: identityIsTrusted && !!conversationId && conversationId !== 'new',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    staleTime: 0,
  });
  const localStatus = localStateIsVisible
    ? (browserState?.indicatorStatus ?? (browserState?.startOnOpen ? 'loading' : 'idle'))
    : undefined;
  let status: BrowserViewerIndicatorStatus = 'idle';
  if (conversationId === 'new' || !conversationId) {
    status = localStatus ?? 'idle';
  } else if (!identityIsTrusted) {
    status = 'error';
  } else if (serverStatus.isError) {
    status = 'error';
  } else if (serverStatus.data) {
    if (!identityIsTrusted) {
      status = 'error';
    } else {
      const serverStatusToIndicator: Record<
        (typeof serverStatus.data)['status'],
        BrowserViewerIndicatorStatus
      > = {
        idle: 'idle',
        connecting: 'connecting',
        'session-open': 'session-open',
        ending: 'ending',
        error: 'error',
        ended: 'ended',
      };
      status = serverStatusToIndicator[serverStatus.data.status];
      const serverIsTerminal = status === 'ending' || status === 'error' || status === 'ended';
      if (localStateIsVisible && localStatus && localStatus !== 'idle' && !serverIsTerminal) {
        const serverConfirmsOpen = status === 'session-open';
        const localConfirmsOpen = localStatus === 'connected' || localStatus === 'working';
        const localReportsTerminalState =
          localStatus === 'ending' || localStatus === 'error' || localStatus === 'ended';
        if (!serverConfirmsOpen || localConfirmsOpen || localReportsTerminalState) {
          // Viewer setup can lag behind an already-open Engine session. Keep the
          // confirmed session state, but surface local errors and close progress.
          status = localStatus;
        }
      }
    }
  } else if (serverStatus.isLoading && conversationId && conversationId !== 'new') {
    status = localStatus ?? 'connecting';
  } else {
    status = localStatus ?? 'error';
  }
  const dotClass = getBrowserIndicatorDotClass(status);

  return createElement(
    'span',
    {
      className: `relative inline-flex ${props.className ?? ''}`,
      'aria-hidden': 'true',
    },
    createElement(Globe, { className: 'h-full w-full' }),
    createElement('span', {
      className: `border-surface-primary absolute right-0 bottom-0 size-3 rounded-full border ring-1 ring-surface-primary ${dotClass}`,
    }),
  );
}

export default function useUnifiedSidebarLinks(
  returnToChat?: (
    onReturned?: (route?: string) => void,
    options?: { requireExistingChat?: boolean },
  ) => void | Promise<void>,
) {
  const navigate = useNavigate();
  const location = useLocation();
  const setBrowserViewerConversation = useSetAtom(browserViewerConversationAtom);
  const setBrowserViewerState = useSetAtom(browserViewerStateAtom);
  const setMatterPanelOpen = useSetAtom(matterPanelOpenAtom);
  const { data: userPreferences } = useGetUserQuery();
  const { onSelect: selectAgent } = useSelectAgent();
  const agentsMap = useAgentsMapContext();
  const { showToast } = useToastContext();
  const localize = useLocalize();
  const browserStore = useStore();
  const { isAuthenticated, user } = useAuthContext();
  const routeConversation = location.pathname.match(/^\/c\/([^/]+)/)?.[1];
  let routeConversationId = routeConversation;
  if (routeConversationId) {
    try {
      routeConversationId = decodeURIComponent(routeConversationId);
    } catch {
      routeConversationId = undefined;
    }
  }
  const routeSnapshot = useMemo(
    () => ({
      pathname: location.pathname,
      browser: browserStore.get(browserViewerStateAtom),
      revision: browserStore.get(browserViewerOpenRevisionAtom),
    }),
    [browserStore, location.pathname],
  );
  useEffect(() => {
    const browserAtRouteChange = routeSnapshot.browser;
    if (!browserAtRouteChange || browserAtRouteChange.hidden) return;
    const chat = routeSnapshot.pathname.match(/^\/c\/([^/]+)/);
    const isDraft = browserAtRouteChange.conversationId === 'new';
    if (chat && (chat[1] === encodeURIComponent(browserAtRouteChange.conversationId) || isDraft))
      return;
    if (browserStore.get(browserViewerOpenRevisionAtom) !== routeSnapshot.revision) return;
    setBrowserViewerState((current) =>
      current?.conversationId === browserAtRouteChange.conversationId && !current.hidden
        ? { ...current, hidden: true }
        : current,
    );
  }, [browserStore, routeSnapshot, setBrowserViewerState]);
  const hasTasksAccess = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
  const hasMatterAccess = useFeatureAccess(PermissionTypes.LEAF_MATTER, true);
  const hasWorkOrdersAccess = useFeatureAccess(PermissionTypes.LEAF_WORK_ORDERS, true);
  const hasTodosAccess = useFeatureAccess(PermissionTypes.LEAF_TODOS);
  const hasNotebookAccess = useFeatureAccess(PermissionTypes.LEAF_NOTEBOOK);
  const hasWhatsAppAccess = useFeatureAccess(PermissionTypes.LEAF_WHATSAPP, true);
  const hasContactsAccess = useFeatureAccess(PermissionTypes.LEAF_CONTACTS, true);
  const hasCalendarAccess = useFeatureAccess(PermissionTypes.LEAF_CALENDAR);
  const hasEmailAccess = useHasAccess({
    permissionType: PermissionTypes.LEAF_EMAIL,
    permission: Permissions.USE,
  });
  const canReadEmail = useHasAccess({
    permissionType: PermissionTypes.LEAF_EMAIL,
    permission: Permissions.READ,
  });
  const hasFilexAccess = useHasAccess({
    permissionType: PermissionTypes.FILEX_FILES,
    permission: Permissions.USE,
  });
  const canReadFilex = useHasAccess({
    permissionType: PermissionTypes.FILEX_FILES,
    permission: Permissions.READ,
  });
  const canUseBrowser = useHasAccess({
    permissionType: PermissionTypes.BROWSER,
    permission: Permissions.USE,
  });
  /** Selector instead of the full conversation atom: the links only depend on
   * the endpoint, so parameter edits and other conversation writes stay out. */
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0)) ?? undefined;
  const { data: startupConfig } = useGetStartupConfig();
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );
  const emailPreviewEnabled =
    isAuthenticated &&
    typeof interfaceConfig.roundcubeUrl === 'string' &&
    roundcubeUrlSchema.safeParse(interfaceConfig.roundcubeUrl).success &&
    new URL(interfaceConfig.roundcubeUrl).origin !== window.location.origin;
  const insightsFeatureEnabled = startupConfig?.insightsEnabled === true;
  const routeActiveId = getActiveRouteLinkId(location.pathname);
  const isInsightsRoute = routeActiveId === 'insights';
  const { data: insightsAccess, isLoading: isInsightsAccessLoading } = useInsightsAccessQuery(
    user?.id,
    {
      enabled: !!user && insightsFeatureEnabled && !isInsightsRoute,
    },
  );

  const endpointType = useMemo(
    () => getEndpointField(endpointsConfig, endpoint, 'type'),
    [endpoint, endpointsConfig],
  );

  const userProvidesKey = useMemo(
    () => !!(endpointsConfig?.[endpoint ?? '']?.userProvide ?? false),
    [endpointsConfig, endpoint],
  );

  const { data: keyExpiry = { expiresAt: undefined } } = useUserKeyQuery(endpoint ?? '');

  const keyProvided = useMemo(
    () => (userProvidesKey ? !!(keyExpiry.expiresAt ?? '') : true),
    [keyExpiry.expiresAt, userProvidesKey],
  );

  const sideNavLinks = useSideNavLinks({
    keyProvided,
    endpoint,
    endpointType,
    interfaceConfig,
    endpointsConfig,
    includeHidePanel: false,
  });

  const links = useMemo(() => {
    const isLeafNativeUser = isAuthenticated && user?.provider === 'leaf';
    const visibleSideNavLinks = sideNavLinks.filter(
      (link) => !link.id || !hiddenSidebarIds.has(link.id),
    );
    const conversationLink: NavLink = {
      title: 'com_ui_chat_history',
      label: '',
      icon: MessagesSquare,
      id: 'conversations',
      Component: ConversationsSection,
    };

    const browserLink: NavLink | undefined = canUseBrowser
      ? {
          title: 'com_ui_browser_viewer_title',
          label: '',
          icon: BrowserStatusIcon,
          id: 'browser-viewer',
          onClick: () => {
            if (routeConversationId && routeConversationId !== 'new') {
              setBrowserViewerConversation(routeConversationId);
              return;
            }
            void returnToChat?.(
              (route) => {
                if (!route) return;
                const match = route.match(/^\/c\/([^/?#]+)/);
                if (!match?.[1]) return;
                try {
                  setBrowserViewerConversation(decodeURIComponent(match[1]));
                } catch {
                  // The return resolver only supplies validated routes.
                }
              },
              { requireExistingChat: true },
            );
          },
        }
      : undefined;

    const featureLinks: NavLink[] = [
      ...((hasEmailAccess && canReadEmail) || emailPreviewEnabled
        ? [
            {
              title: 'com_ui_email_title',
              label: '',
              icon: Mail,
              id: 'leaf-email',
              onClick: () => {
                const chatRoute = /^\/c\/([^/]+)\/?$/.test(location.pathname)
                  ? `${location.pathname}${location.search}${location.hash}`
                  : undefined;
                const chatId = chatRoute?.match(/^\/c\/([^/?#]+)/)?.[1];
                navigate('/email', {
                  state: chatId && chatId !== 'new' ? { returnTo: chatRoute } : undefined,
                });
              },
            } satisfies NavLink,
          ]
        : []),
      ...(isLeafNativeUser && hasWhatsAppAccess
        ? [
            {
              title: 'com_ui_whatsapp_title',
              label: '',
              icon: MessageCircle,
              id: 'leaf-whatsapp',
              onClick: () => navigate('/whatsapp'),
            } satisfies NavLink,
          ]
        : []),
      ...(isLeafNativeUser && hasContactsAccess
        ? [
            {
              title: 'com_ui_contacts_title',
              label: '',
              icon: ContactRound,
              id: 'leaf-contacts',
              onClick: () => {
                if (routeActiveId !== 'leaf-contacts') navigate('/contacts');
              },
            } satisfies NavLink,
          ]
        : []),
      ...(hasFilexAccess && canReadFilex
        ? [
            {
              title: 'com_ui_filex_files',
              label: '',
              icon: Folder,
              id: 'filex-files',
              onClick: () => navigate('/files'),
            } satisfies NavLink,
          ]
        : []),
      ...(isLeafNativeUser && hasTasksAccess
        ? [
            {
              title: 'com_ui_leaf_tasks_title',
              label: '',
              icon: ListTodo,
              id: 'leaf-tasks',
              onClick: () => {
                if (routeActiveId !== 'leaf-tasks') navigate('/tasks');
              },
            } satisfies NavLink,
          ]
        : []),
      ...(isLeafNativeUser && hasWorkOrdersAccess
        ? [
            {
              title: 'com_ui_wo_title',
              label: '',
              icon: ClipboardList,
              id: 'leaf-work-orders',
              onClick: () => {
                if (routeActiveId !== 'leaf-work-orders') navigate('/work-orders');
              },
            } satisfies NavLink,
          ]
        : []),
      ...(hasTodosAccess
        ? [
            {
              title: 'com_ui_todo_title',
              label: '',
              icon: AlarmClock,
              id: 'leaf-todos',
              onClick: () => navigate('/todos'),
            } satisfies NavLink,
          ]
        : []),
      ...(hasCalendarAccess
        ? [
            {
              title: 'com_ui_calendar_title',
              label: '',
              icon: CalendarDays,
              id: 'leaf-calendar',
              onClick: () => navigate('/calendar'),
            } satisfies NavLink,
          ]
        : []),
      ...(hasNotebookAccess
        ? [
            {
              title: 'com_ui_notebook_title',
              label: '',
              icon: BookOpen,
              id: 'leaf-notebook',
              onClick: () => navigate('/notebook'),
            } satisfies NavLink,
          ]
        : []),
    ];
    const browserLinks = browserLink ? [browserLink] : [];
    const matterLinks: NavLink[] =
      isLeafNativeUser && hasMatterAccess
        ? [
            {
              title: 'com_ui_matter_title',
              label: '',
              icon: MatterIcon,
              id: 'leaf-matter',
              onClick: () => {
                const openMatter = async () => {
                  setBrowserViewerConversation(null);
                  setMatterPanelOpen(true);
                  const defaultAgentId =
                    userPreferences?.personalization?.matterDefaultAgentId ??
                    MATTER_DEFAULT_AGENT_MASTER;
                  if (defaultAgentId === MATTER_DEFAULT_AGENT_MASTER) {
                    window.dispatchEvent(new Event('leaf:open-master'));
                  } else {
                    if (!agentsMap?.[defaultAgentId]) {
                      showToast({
                        message: localize('com_ui_matter_default_agent_unavailable'),
                        status: 'error',
                      });
                      return;
                    }
                    await selectAgent(defaultAgentId);
                  }
                };
                if (location.pathname.startsWith('/c/') && location.pathname !== '/c/new') {
                  void openMatter();
                } else if (returnToChat) {
                  void returnToChat(() => void openMatter());
                } else {
                  void openMatter();
                }
              },
            },
          ]
        : [];
    const baseLinks = [
      conversationLink,
      ...matterLinks,
      ...featureLinks,
      ...visibleSideNavLinks,
      ...browserLinks,
    ];

    if (
      !insightsFeatureEnabled ||
      (!isInsightsRoute && !isInsightsAccessLoading && insightsAccess?.access !== true)
    ) {
      return baseLinks;
    }

    const insightsLink: NavLink = {
      title: 'com_insights_navigation',
      label: '',
      icon: BarChart3,
      id: 'insights',
      disabled: !isInsightsRoute && isInsightsAccessLoading,
      onClick: () => {
        if (!isInsightsRoute) {
          navigate('/insights');
        }
      },
    };
    const nextLinks = [...visibleSideNavLinks, insightsLink];

    return [conversationLink, ...matterLinks, ...featureLinks, ...nextLinks, ...browserLinks];
  }, [
    hasTasksAccess,
    hasMatterAccess,
    returnToChat,
    setMatterPanelOpen,
    hasWorkOrdersAccess,
    hasTodosAccess,
    hasNotebookAccess,
    hasWhatsAppAccess,
    hasContactsAccess,
    hasCalendarAccess,
    hasEmailAccess,
    emailPreviewEnabled,
    canUseBrowser,
    location.pathname,
    location.search,
    location.hash,
    navigate,
    setBrowserViewerConversation,
    hasFilexAccess,
    canReadEmail,
    canReadFilex,
    isAuthenticated,
    insightsAccess?.access,
    insightsFeatureEnabled,
    isInsightsAccessLoading,
    isInsightsRoute,
    routeActiveId,
    routeConversationId,
    sideNavLinks,
    user?.provider,
    userPreferences?.personalization?.matterDefaultAgentId,
    agentsMap,
    selectAgent,
    showToast,
    localize,
  ]);

  return links;
}
