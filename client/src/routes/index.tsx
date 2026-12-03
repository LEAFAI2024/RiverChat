import { Suspense } from 'react';
import { PermissionTypes } from 'librechat-data-provider';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import type { ComponentType } from 'react';
import {
  Login,
  VerifyEmail,
  Registration,
  ResetPassword,
  TwoFactorScreen,
  TwoFactorSetupScreen,
  RequestPasswordReset,
} from '~/components/Auth';
import { importWithRecovery, lazyWithRecovery } from '~/lib/assets/lazy';
import { OAuthSuccess, OAuthError } from '~/components/OAuth';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import RouteErrorBoundary from './RouteErrorBoundary';
import MasterNewChatRoute from './MasterNewChatRoute';
import AdminUsage from '~/components/Admin/Usage';
import useLocalize from '~/hooks/useLocalize';
import StartupLayout from './Layouts/Startup';
import LoginLayout from './Layouts/Login';
import dashboardRoutes from './Dashboard';
import AuthLayout from './Layouts/Auth';
import ShareRoute from './ShareRoute';
import FilexOpen from './FilexOpen';
import Assistant from './Assistant';
import Root from './Root';
import LeafWorkspaceGate from './LeafWorkspaceGate';
import WorkspaceSetup from '~/components/Leaf/WorkspaceSetup';
import Onboarding from '~/components/Leaf/Onboarding';

const loadInlinePromptsView = () =>
  importWithRecovery(() => import('~/components/Prompts/layouts/InlinePromptsView')).then((m) => ({
    Component: m.default,
  }));

const CalendarWorkspace = lazyWithRecovery(() => import('~/components/Leaf/Calendar/Workspace'));

const AdminErrorLogs = lazyWithRecovery(() => import('~/components/Admin/ErrorLogs'));
const Contacts = lazyWithRecovery(() => import('~/components/Leaf/Contacts'));
const EmailPage = lazyWithRecovery(() => import('~/components/Leaf/Email/Workspace'));
const FilesPage = lazyWithRecovery(() => import('~/components/Leaf/Filex/Page'));
const MarketplaceRoutePage = lazyWithRecovery(() => import('./Marketplace'));
const Notebook = lazyWithRecovery(() => import('~/components/Leaf/Notebook'));
const OnlyOfficeWorkspace = lazyWithRecovery(() => import('./OnlyOfficeWorkspace'));
const SearchPage = lazyWithRecovery(() => import('./Search'));
const TasksWorkspace = lazyWithRecovery(() => import('~/components/Leaf/TasksWorkspace'));
const Todos = lazyWithRecovery(() => import('~/components/Leaf/Todos'));
const WhatsAppWorkspace = lazyWithRecovery(() => import('~/components/Leaf/WhatsApp/Workspace'));
const WorkOrders = lazyWithRecovery(() => import('~/components/Leaf/WorkOrders'));
const Workspace = lazyWithRecovery(() => import('~/components/Workspace'));
const LegacyWorkOrderRedirect = lazyWithRecovery(() =>
  import('~/components/Leaf/WorkOrders').then((module) => ({
    default: module.LegacyWorkOrderRedirect,
  })),
);

function RouteLoading() {
  const localize = useLocalize();
  return (
    <p role="status" className="p-4">
      {localize('com_ui_loading')}
    </p>
  );
}

function renderLazyRoute(Component: ComponentType) {
  return (
    <Suspense fallback={<RouteLoading />}>
      <Component />
    </Suspense>
  );
}

function renderLeafFeature(
  Component: ComponentType,
  permissionType: Parameters<typeof FeatureAccess>[0]['permissionType'],
  leafOnly = false,
) {
  return (
    <FeatureAccess permissionType={permissionType} leafOnly={leafOnly}>
      {renderLazyRoute(Component)}
    </FeatureAccess>
  );
}

function LegacyTaskWorkOrderRoute() {
  return (
    <FeatureAccess permissionType={PermissionTypes.LEAF_TASKS} leafOnly>
      <FeatureAccess permissionType={PermissionTypes.LEAF_WORK_ORDERS} leafOnly>
        {renderLazyRoute(LegacyWorkOrderRedirect)}
      </FeatureAccess>
    </FeatureAccess>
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
          path: 'onboarding',
          element: <Onboarding />,
          errorElement: <RouteErrorBoundary />,
        },
        {
          path: 'setup',
          element: <WorkspaceSetup />,
          errorElement: <RouteErrorBoundary />,
        },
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
              element: renderLazyRoute(OnlyOfficeWorkspace),
              errorElement: <RouteErrorBoundary />,
            },
            {
              path: 'files/open',
              element: <FilexOpen />,
              errorElement: <RouteErrorBoundary />,
            },
            {
              path: '/',
              element: (
                <LeafWorkspaceGate>
                  <Root />
                </LeafWorkspaceGate>
              ),
              children: [
                {
                  path: 'admin/errors',
                  element: renderLazyRoute(AdminErrorLogs),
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
                  element: renderLazyRoute(Workspace),
                },
                {
                  path: 'c/:conversationId',
                  element: <MasterNewChatRoute />,
                },
                {
                  path: 'email',
                  element: renderLazyRoute(EmailPage),
                },
                { path: 'files', element: renderLazyRoute(FilesPage) },
                {
                  path: 'tasks',
                  element: renderLeafFeature(TasksWorkspace, PermissionTypes.LEAF_TASKS, true),
                },
                {
                  path: 'work-orders',
                  element: renderLeafFeature(WorkOrders, PermissionTypes.LEAF_WORK_ORDERS, true),
                },
                {
                  path: 'work-orders/:groupId/:workOrderId',
                  element: renderLeafFeature(WorkOrders, PermissionTypes.LEAF_WORK_ORDERS, true),
                },
                {
                  path: 'todos',
                  element: renderLeafFeature(Todos, PermissionTypes.LEAF_TODOS),
                },
                {
                  path: 'notebook',
                  element: renderLeafFeature(Notebook, PermissionTypes.LEAF_NOTEBOOK),
                },
                {
                  path: 'whatsapp',
                  element: renderLeafFeature(
                    WhatsAppWorkspace,
                    PermissionTypes.LEAF_WHATSAPP,
                    true,
                  ),
                },
                {
                  path: 'contacts',
                  element: renderLeafFeature(Contacts, PermissionTypes.LEAF_CONTACTS, true),
                },
                {
                  path: 'tasks/:groupId/work-orders/:workOrderId',
                  element: <LegacyTaskWorkOrderRoute />,
                },
                {
                  path: 'tasks/:groupId/:taskId',
                  element: renderLeafFeature(TasksWorkspace, PermissionTypes.LEAF_TASKS, true),
                },
                {
                  path: 'calendar',
                  element: (
                    <FeatureAccess permissionType={PermissionTypes.LEAF_CALENDAR}>
                      <Suspense fallback={<RouteLoading />}>
                        <CalendarWorkspace />
                      </Suspense>
                    </FeatureAccess>
                  ),
                },
                {
                  path: 'search',
                  element: renderLazyRoute(SearchPage),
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
                  element: renderLazyRoute(MarketplaceRoutePage),
                },
                {
                  path: 'agents/:category',
                  element: renderLazyRoute(MarketplaceRoutePage),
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
