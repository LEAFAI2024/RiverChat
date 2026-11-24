import { Suspense } from 'react';
import { PermissionTypes } from 'librechat-data-provider';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import {
  Login,
  VerifyEmail,
  Registration,
  ResetPassword,
  TwoFactorScreen,
  TwoFactorSetupScreen,
  RequestPasswordReset,
} from '~/components/Auth';
import WorkOrders, { LegacyWorkOrderRedirect } from '~/components/Leaf/WorkOrders';
import { importWithRecovery, lazyWithRecovery } from '~/lib/assets/lazy';
import WhatsAppWorkspace from '~/components/Leaf/WhatsApp/Workspace';
import { OAuthSuccess, OAuthError } from '~/components/OAuth';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import EmailPage from '~/components/Leaf/Email/Workspace';
import AdminErrorLogs from '~/components/Admin/ErrorLogs';
import OnlyOfficeWorkspace from './OnlyOfficeWorkspace';
import RouteErrorBoundary from './RouteErrorBoundary';
import MasterNewChatRoute from './MasterNewChatRoute';
import FilesPage from '~/components/Leaf/Filex/Page';
import { TasksWorkspace } from '~/components/Leaf';
import AdminUsage from '~/components/Admin/Usage';
import Notebook from '~/components/Leaf/Notebook';
import Contacts from '~/components/Leaf/Contacts';
import Workspace from '~/components/Workspace';
import useLocalize from '~/hooks/useLocalize';
import StartupLayout from './Layouts/Startup';
import MarketplaceRoute from './Marketplace';
import Todos from '~/components/Leaf/Todos';
import LoginLayout from './Layouts/Login';
import dashboardRoutes from './Dashboard';
import AuthLayout from './Layouts/Auth';
import ShareRoute from './ShareRoute';
import FilexOpen from './FilexOpen';
import Assistant from './Assistant';
import Search from './Search';
import Root from './Root';

const loadInlinePromptsView = () =>
  importWithRecovery(() => import('~/components/Prompts/layouts/InlinePromptsView')).then((m) => ({
    Component: m.default,
  }));

const CalendarWorkspace = lazyWithRecovery(() => import('~/components/Leaf/Calendar/Workspace'));
function CalendarLoading() {
  const localize = useLocalize();
  return (
    <p role="status" className="p-4">
      {localize('com_ui_loading')}
    </p>
  );
}

const loadSkillsView = () =>
  importWithRecovery(() => import('~/components/Skills/layouts/SkillsView')).then((m) => ({
    Component: m.default,
  }));

const loadInsightsView = () =>
  importWithRecovery(() => import('~/components/Insights')).then((m) => ({
    Component: m.default,
  }));

const loadProjectsView = () =>
  importWithRecovery(() => import('~/components/Projects')).then((m) => ({
    Component: m.ProjectsView,
  }));

const loadSocialAgentInbox = () =>
  importWithRecovery(() => import('~/components/Social/AgentInbox')).then((m) => ({
    Component: m.default,
  }));

const loadSocialRooms = () =>
  importWithRecovery(() => import('~/components/Social/Rooms')).then((m) => ({
    Component: m.default,
  }));

const loadSocialRoom = () =>
  importWithRecovery(() => import('~/components/Social/Room')).then((m) => ({
    Component: m.default,
  }));

const loadProjectWorkspace = () =>
  importWithRecovery(() => import('~/components/Projects')).then((m) => ({
    Component: m.ProjectWorkspace,
  }));

const baseEl = document.querySelector('base');
const baseHref = baseEl?.getAttribute('href') || '/';

export const router = createBrowserRouter(
  [
    {
      path: 'share/:shareId',
      element: <ShareRoute />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'oauth',
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'success',
          element: <OAuthSuccess />,
        },
        {
          path: 'error',
          element: <OAuthError />,
        },
      ],
    },
    {
      path: '/',
      element: <StartupLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'register',
          element: <Registration />,
        },
        {
          path: 'forgot-password',
          element: <RequestPasswordReset />,
        },
        {
          path: 'reset-password',
          element: <ResetPassword />,
        },
      ],
    },
    {
      path: 'verify',
      element: <VerifyEmail />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      element: <AuthLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          errorElement: <RouteErrorBoundary />,
          children: [
            {
              path: '/',
              element: <LoginLayout />,
              children: [
                {
                  path: 'login',
                  element: <Login />,
                },
                {
                  path: 'login/2fa',
                  element: <TwoFactorScreen />,
                },
                {
                  path: 'login/2fa/setup',
                  element: <TwoFactorSetupScreen />,
                },
              ],
            },
            dashboardRoutes,
            {
              path: 'office-preview',
              element: <OnlyOfficeWorkspace />,
              errorElement: <RouteErrorBoundary />,
            },
            {
              path: 'files/open',
              element: <FilexOpen />,
              errorElement: <RouteErrorBoundary />,
            },
            {
              path: '/',
              element: <Root />,
              children: [
                {
                  path: 'admin/errors',
                  element: <AdminErrorLogs />,
                },
                {
                  path: 'admin/usage',
                  element: <AdminUsage />,
                },
                {
                  index: true,
                  element: <Navigate to="/c/new" replace={true} />,
                },
                {
                  path: 'c',
                  element: <Navigate to="/c/new" replace={true} />,
                },
                { path: 'assistant', element: <Assistant /> },
                {
                  path: 'social/agent-inbox',
                  lazy: loadSocialAgentInbox,
                },
                {
                  path: 'social/rooms',
                  lazy: loadSocialRooms,
                  errorElement: <RouteErrorBoundary />,
                },
                {
                  path: 'social/rooms/:roomId',
                  lazy: loadSocialRoom,
                  errorElement: <RouteErrorBoundary />,
                },
                {
                  path: 'workspace',
                  element: <Workspace />,
                },
                {
                  path: 'c/:conversationId',
                  element: <MasterNewChatRoute />,
                },
                {
                  path: 'email',
                  element: <EmailPage />,
                },
                { path: 'files', element: <FilesPage /> },
                {
                  path: 'tasks',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_TASKS} leafOnly>
                      <TasksWorkspace />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'work-orders',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_WORK_ORDERS} leafOnly>
                      <WorkOrders />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'work-orders/:groupId/:workOrderId',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_WORK_ORDERS} leafOnly>
                      <WorkOrders />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'todos',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_TODOS}>
                      <Todos />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'notebook',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_NOTEBOOK}>
                      <Notebook />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'whatsapp',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_WHATSAPP} leafOnly>
                      <WhatsAppWorkspace />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'contacts',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_CONTACTS} leafOnly>
                      <Contacts />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'tasks/:groupId/work-orders/:workOrderId',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_TASKS} leafOnly>
                      <FeatureAccess permissionType={PermissionTypes.LEAF_WORK_ORDERS} leafOnly>
                        <LegacyWorkOrderRedirect />
                      </FeatureAccess>
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'tasks/:groupId/:taskId',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_TASKS} leafOnly>
                      <TasksWorkspace />
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'calendar',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_CALENDAR}>
                      <Suspense fallback={<CalendarLoading />}>
                        <CalendarWorkspace />
                      </Suspense>
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'search',
                  element: <Search />,
                },
                {
                  path: 'prompts',
                  element: <Navigate to="/c/new" replace={true} />,
                },
                {
                  /** Prompts are created from a dialog, so there is no "new" page to land on */
                  path: 'prompts/new',
                  element: <Navigate to="/c/new" replace={true} />,
                },
                {
                  path: 'prompts/:promptId',
                  lazy: loadInlinePromptsView,
                },
                {
                  path: 'skills',
                  lazy: loadSkillsView,
                },
                {
                  path: 'insights',
                  lazy: loadInsightsView,
                },
                {
                  path: 'skills/new',
                  lazy: loadSkillsView,
                },
                {
                  path: 'skills/:skillId',
                  lazy: loadSkillsView,
                },
                {
                  path: 'skills/:skillId/edit',
                  lazy: loadSkillsView,
                },
                {
                  path: 'projects',
                  lazy: loadProjectsView,
                },
                {
                  path: 'projects/:projectId',
                  lazy: loadProjectWorkspace,
                },
                {
                  path: 'agents',
                  element: <MarketplaceRoute />,
                },
                {
                  path: 'agents/:category',
                  element: <MarketplaceRoute />,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  { basename: baseHref },
);
