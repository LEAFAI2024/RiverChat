import { useEffect, useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { useSetAtom, useStore } from 'jotai';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { dataService, QueryKeys } from 'librechat-data-provider';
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
  Files,
  Globe,
  ListTodo,
  Mail,
  MessageCircle,
  MessagesSquare,
} from 'lucide-react';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { NavLink } from '~/common';
import {
  browserViewerConversationAtom,
  browserViewerOpenRevisionAtom,
  browserViewerStateAtom,
} from '~/components/Chat/browser/state';
import { useGetEndpointsQuery, useGetStartupConfig, useInsightsAccessQuery } from '~/data-provider';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import { getActiveRouteLinkId } from '~/components/UnifiedSidebar/route';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks';
import store from '~/store';

const defaultInterface = getConfigDefaults().interface;
const hiddenSidebarIds = new Set(['skills', 'memories', 'bookmarks', 'mcp-builder']);

export default function useUnifiedSidebarLinks() {
  const navigate = useNavigate();
  const location = useLocation();
  const setBrowserViewerConversation = useSetAtom(browserViewerConversationAtom);
  const setBrowserViewerState = useSetAtom(browserViewerStateAtom);
  const browserStore = useStore();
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
  const browserViewerConfig = useQuery({
    queryKey: [QueryKeys.browserViewer],
    queryFn: ({ signal }) => dataService.getBrowserViewerConfig(signal),
    retry: false,
  });
  const { isAuthenticated, user } = useAuthContext();
  const hasTasksAccess = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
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
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.USE,
  });
  const canReadFilex = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.READ,
  });
  const hasNextcloudCalendarAccess = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_CALENDAR,
    permission: Permissions.USE,
  });
  const canReadNextcloudCalendar = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_CALENDAR,
    permission: Permissions.READ,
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

    const browserLink: NavLink | undefined = browserViewerConfig.data?.viewerUrl
      ? {
          title: 'com_ui_browser_viewer_title',
          label: '',
          icon: Globe,
          id: 'browser-viewer',
          onClick: () => {
            const match = location.pathname.match(/^\/c\/([^/]+)/);
            if (match?.[1]) {
              setBrowserViewerConversation(decodeURIComponent(match[1]));
              return;
            }
            setBrowserViewerConversation('new');
            navigate('/c/new');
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
              onClick: () => navigate('/email'),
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
              icon: Files,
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
      ...(!hasCalendarAccess && hasNextcloudCalendarAccess && canReadNextcloudCalendar
        ? [
            {
              title: 'com_ui_nextcloud_calendar',
              label: '',
              icon: CalendarDays,
              id: 'nextcloud-calendar',
              onClick: () => navigate('/nextcloud/calendar'),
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
    const baseLinks = [conversationLink, ...featureLinks, ...visibleSideNavLinks, ...browserLinks];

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

    return [conversationLink, ...featureLinks, ...nextLinks, ...browserLinks];
  }, [
    hasTasksAccess,
    hasWorkOrdersAccess,
    hasTodosAccess,
    hasNotebookAccess,
    hasWhatsAppAccess,
    hasContactsAccess,
    hasCalendarAccess,
    hasEmailAccess,
    emailPreviewEnabled,
    browserViewerConfig.data?.viewerUrl,
    location.pathname,
    navigate,
    setBrowserViewerConversation,
    hasFilexAccess,
    canReadEmail,
    canReadFilex,
    hasNextcloudCalendarAccess,
    canReadNextcloudCalendar,
    isAuthenticated,
    insightsAccess?.access,
    insightsFeatureEnabled,
    isInsightsAccessLoading,
    isInsightsRoute,
    routeActiveId,
    sideNavLinks,
    user?.provider,
  ]);

  return links;
}
