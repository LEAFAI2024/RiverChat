import { createBrowserRouter, Navigate } from 'react-router-dom';
import { PermissionTypes } from 'librechat-data-provider';
import {
  Login,
  VerifyEmail,
  Registration,
  ResetPassword,
  TwoFactorScreen,
  RequestPasswordReset,
} from '~/components/Auth';
import { MarketplaceProvider } from '~/components/Agents/MarketplaceContext';
import AgentMarketplace from '~/components/Agents/Marketplace';
import { OAuthSuccess, OAuthError } from '~/components/OAuth';
import RouteErrorBoundary from './RouteErrorBoundary';
import StartupLayout from './Layouts/Startup';
import LoginLayout from './Layouts/Login';
import dashboardRoutes from './Dashboard';
import AuthLayout from './Layouts/Auth';
import ShareRoute from './ShareRoute';
import ChatRoute from './ChatRoute';
import { TasksWorkspace } from '~/components/Leaf';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import WhatsAppWorkspace from '~/components/Leaf/WhatsApp/Workspace';
import Todos from '~/components/Leaf/Todos';
import Notebook from '~/components/Leaf/Notebook';
import WorkOrders from '~/components/Leaf/WorkOrders';
import Contacts from '~/components/Leaf/Contacts';
import Search from './Search';
import Root from './Root';

const loadInlinePromptsView = () =>
  import('~/components/Prompts/layouts/InlinePromptsView').then((m) => ({
    Component: m.default,
  }));

const loadSkillsView = () =>
  import('~/components/Skills/layouts/SkillsView').then((m) => ({
    Component: m.default,
  }));

const loadInsightsView = () =>
  import('~/components/Insights').then((m) => ({
    Component: m.default,
  }));

const loadProjectsView = () =>
  import('~/components/Projects').then((m) => ({
    Component: m.ProjectsView,
  }));

const loadProjectWorkspace = () =>
  import('~/components/Projects').then((m) => ({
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
          ],
        },
        dashboardRoutes,
        {
          path: '/',
          element: <Root />,
          children: [
            {
              index: true,
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              path: 'c',
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              path: 'c/:conversationId',
              element: <ChatRoute />,
            },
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
                    <TasksWorkspace />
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
                <FeatureAccess permissionType={PermissionTypes.LEAF_CALENDAR}>{null}</FeatureAccess>
              ),
            },
            {
              path: 'email',
              element: (
                <FeatureAccess permissionType={PermissionTypes.LEAF_EMAIL}>{null}</FeatureAccess>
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
              element: (
                <MarketplaceProvider>
                  <AgentMarketplace />
                </MarketplaceProvider>
              ),
            },
            {
              path: 'agents/:category',
              element: (
                <MarketplaceProvider>
                  <AgentMarketplace />
                </MarketplaceProvider>
              ),
            },
          ],
        },
      ],
    },
  ],
  { basename: baseHref },
);
