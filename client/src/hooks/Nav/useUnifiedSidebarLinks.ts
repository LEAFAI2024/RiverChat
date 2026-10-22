import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUserKeyQuery } from 'librechat-data-provider/react-query';
import {
  getConfigDefaults,
  getEndpointField,
  PermissionTypes,
  Permissions,
} from 'librechat-data-provider';
import {
  AlarmClock,
  BarChart3,
  BookOpen,
  ClipboardList,
  ContactRound,
  Files,
  ListTodo,
  Mail,
  MessageCircle,
  MessagesSquare,
} from 'lucide-react';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { NavLink } from '~/common';
import { useGetEndpointsQuery, useGetStartupConfig, useInsightsAccessQuery } from '~/data-provider';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks';
import store from '~/store';

const defaultInterface = getConfigDefaults().interface;

export default function useUnifiedSidebarLinks() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, user } = useAuthContext();
  const hasTasksAccess = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
  const hasWorkOrdersAccess = useFeatureAccess(PermissionTypes.LEAF_WORK_ORDERS, true);
  const hasTodosAccess = useFeatureAccess(PermissionTypes.LEAF_TODOS);
  const hasNotebookAccess = useFeatureAccess(PermissionTypes.LEAF_NOTEBOOK);
  const hasWhatsAppAccess = useFeatureAccess(PermissionTypes.LEAF_WHATSAPP, true);
  const hasContactsAccess = useFeatureAccess(PermissionTypes.LEAF_CONTACTS, true);
  const hasNextcloudEmailAccess = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_EMAIL,
    permission: Permissions.USE,
  });
  const canReadNextcloudEmail = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_EMAIL,
    permission: Permissions.READ,
  });
  const hasNextcloudFilesAccess = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.USE,
  });
  const canReadNextcloudFiles = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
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
  const nextcloudEmailUrl = interfaceConfig.nextcloud?.emailUrl;
  const nextcloudFilesUrl = interfaceConfig.nextcloud?.filesUrl;
  const insightsFeatureEnabled = startupConfig?.insightsEnabled === true;
  const isInsightsRoute = location.pathname.startsWith('/insights');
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
    const conversationLink: NavLink = {
      title: 'com_ui_chat_history',
      label: '',
      icon: MessagesSquare,
      id: 'conversations',
      Component: ConversationsSection,
    };

    const featureLinks: NavLink[] = [
      ...(hasNextcloudEmailAccess && canReadNextcloudEmail && nextcloudEmailUrl
        ? [
            {
              title: 'com_ui_nextcloud_email',
              label: '',
              icon: Mail,
              id: 'nextcloud-email',
              onClick: () => window.open(nextcloudEmailUrl, '_blank', 'noopener,noreferrer'),
            } satisfies NavLink,
          ]
        : []),
      ...(hasNextcloudFilesAccess && canReadNextcloudFiles && nextcloudFilesUrl
        ? [
            {
              title: 'com_ui_nextcloud_files',
              label: '',
              icon: Files,
              id: 'nextcloud-files',
              onClick: () => window.open(nextcloudFilesUrl, '_blank', 'noopener,noreferrer'),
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
              onClick: () => navigate('/tasks'),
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
              onClick: () => navigate('/work-orders'),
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
              onClick: () => navigate('/contacts'),
            } satisfies NavLink,
          ]
        : []),
    ];
    const baseLinks = [conversationLink, ...featureLinks, ...sideNavLinks];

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
        if (!location.pathname.startsWith('/insights')) {
          navigate('/insights');
        }
      },
    };
    const mcpIndex = sideNavLinks.findIndex((link) => link.id === 'mcp-builder');
    const nextLinks = [...sideNavLinks];
    nextLinks.splice(mcpIndex >= 0 ? mcpIndex + 1 : nextLinks.length, 0, insightsLink);

    return [conversationLink, ...featureLinks, ...nextLinks];
  }, [
    hasTasksAccess,
    hasWorkOrdersAccess,
    hasTodosAccess,
    hasNotebookAccess,
    hasWhatsAppAccess,
    hasContactsAccess,
    nextcloudEmailUrl,
    nextcloudFilesUrl,
    hasNextcloudEmailAccess,
    hasNextcloudFilesAccess,
    canReadNextcloudEmail,
    canReadNextcloudFiles,
    isAuthenticated,
    insightsAccess?.access,
    insightsFeatureEnabled,
    isInsightsAccessLoading,
    isInsightsRoute,
    location.pathname,
    navigate,
    sideNavLinks,
    user?.provider,
  ]);

  return links;
}
