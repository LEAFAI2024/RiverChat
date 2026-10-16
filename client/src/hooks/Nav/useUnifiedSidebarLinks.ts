import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import {
  BarChart3,
  ListTodo,
  MessagesSquare,
  MessageCircle,
  AlarmClock,
  BookOpen,
  ClipboardList,
  ContactRound,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUserKeyQuery } from 'librechat-data-provider/react-query';
import {
  getConfigDefaults,
  getEndpointField,
  SystemRoles,
  PermissionTypes,
} from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { NavLink } from '~/common';
import { useGetEndpointsQuery, useGetStartupConfig, useInsightsAccessQuery } from '~/data-provider';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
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
  /** Selector instead of the full conversation atom: the links only depend on
   * the endpoint, so parameter edits and other conversation writes stay out. */
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0)) ?? undefined;
  const { data: startupConfig } = useGetStartupConfig();
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );
  const insightsFeatureEnabled = startupConfig?.insightsEnabled === true;
  const { data: insightsAccess } = useInsightsAccessQuery(user?.id, {
    enabled: user?.role === SystemRoles.ADMIN && insightsFeatureEnabled,
  });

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

    const tasksLink: NavLink = {
      title: 'com_ui_leaf_tasks_title',
      label: '',
      icon: ListTodo,
      id: 'leaf-tasks',
      onClick: () => {
        if (location.pathname !== '/tasks' && !location.pathname.startsWith('/tasks/')) {
          navigate('/tasks');
        }
      },
    };
    const todoLink: NavLink = {
      title: 'com_ui_todo_title',
      label: '',
      icon: AlarmClock,
      id: 'leaf-todos',
      onClick: () => {
        if (location.pathname !== '/todos') navigate('/todos');
      },
    };
    const workOrdersLink: NavLink = {
      title: 'com_ui_wo_title',
      label: '',
      icon: ClipboardList,
      id: 'leaf-work-orders',
      onClick: () => {
        if (
          location.pathname !== '/work-orders' &&
          !location.pathname.startsWith('/work-orders/')
        ) {
          navigate('/work-orders');
        }
      },
    };
    const notebookLink: NavLink = {
      title: 'com_ui_notebook_title',
      label: '',
      icon: BookOpen,
      id: 'leaf-notebook',
      onClick: () => {
        if (location.pathname !== '/notebook') navigate('/notebook');
      },
    };
    const whatsappLink: NavLink = {
      title: 'com_ui_whatsapp_title',
      label: '',
      icon: MessageCircle,
      id: 'leaf-whatsapp',
      onClick: () => {
        if (location.pathname !== '/whatsapp' && !location.pathname.startsWith('/whatsapp/')) {
          navigate('/whatsapp');
        }
      },
    };
    const contactsLink: NavLink = {
      title: 'com_ui_contacts_title',
      label: '',
      icon: ContactRound,
      id: 'leaf-contacts',
      onClick: () => {
        if (location.pathname !== '/contacts') navigate('/contacts');
      },
    };
    const featureLinks = [
      ...(isLeafNativeUser && hasTasksAccess ? [tasksLink] : []),
      ...(isLeafNativeUser && hasWorkOrdersAccess ? [workOrdersLink] : []),
      ...(hasTodosAccess ? [todoLink] : []),
      ...(hasNotebookAccess ? [notebookLink] : []),
      ...(isLeafNativeUser && hasWhatsAppAccess ? [whatsappLink] : []),
      ...(isLeafNativeUser && hasContactsAccess ? [contactsLink] : []),
    ];
    const baseLinks = [conversationLink, ...featureLinks, ...sideNavLinks];

    if (!insightsFeatureEnabled || insightsAccess?.access !== true) {
      return baseLinks;
    }

    const insightsLink: NavLink = {
      title: 'com_insights_navigation',
      label: '',
      icon: BarChart3,
      id: 'insights',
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
    isAuthenticated,
    insightsAccess?.access,
    insightsFeatureEnabled,
    location.pathname,
    navigate,
    sideNavLinks,
    user?.provider,
  ]);

  return links;
}
