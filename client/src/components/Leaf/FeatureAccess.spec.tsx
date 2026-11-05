import { useEffect } from 'react';
import { PermissionTypes } from 'librechat-data-provider';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { LeafFeaturePermissionType } from 'librechat-data-provider';
import { AuthContext } from '~/hooks/AuthContext';
import FeatureAccess from './FeatureAccess';
import { router } from '~/routes';

const mockAuth = jest.fn();
const mockMount = jest.fn();
const mockRetryRoles = jest.fn();

jest.mock('~/hooks/AuthContext', () => {
  const context = jest.requireActual('react').createContext(undefined);
  return { AuthContext: context, useAuthContext: () => mockAuth() };
});
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/components/Auth', () => ({}));
jest.mock('~/components/OAuth', () => ({}));
jest.mock('~/components/Agents/MarketplaceContext', () => ({ MarketplaceProvider: () => null }));
jest.mock('~/components/Agents/Marketplace', () => () => null);
jest.mock('~/routes/RouteErrorBoundary', () => () => null);
jest.mock('~/routes/Layouts/Startup', () => () => null);
jest.mock('~/routes/Layouts/Login', () => () => null);
jest.mock('~/routes/Dashboard', () => ({ path: 'dashboard', element: null }));
jest.mock('~/routes/Layouts/Auth', () => jest.requireActual('react-router-dom').Outlet);
jest.mock('~/routes/Root', () => jest.requireActual('react-router-dom').Outlet);
jest.mock('~/routes/ShareRoute', () => () => null);
jest.mock('~/routes/ChatRoute', () => () => null);
jest.mock('~/routes/Search', () => () => null);
jest.mock('~/components/Leaf', () => ({ TasksWorkspace: () => mockMount() }));
jest.mock('~/components/Leaf/WorkOrders', () => {
  const { Navigate } = jest.requireActual('react-router-dom');
  return {
    __esModule: true,
    default: () => mockMount(),
    LegacyWorkOrderRedirect: () => <Navigate to="/work-orders/764/1164" replace />,
  };
});
jest.mock('~/components/Leaf/Todos', () => () => mockMount());
jest.mock('~/components/Leaf/Notebook', () => () => mockMount());
jest.mock('~/components/Leaf/WhatsApp/Workspace', () => () => mockMount());
jest.mock('~/components/Leaf/Contacts', () => () => mockMount());

const featureTypes = [
  PermissionTypes.LEAF_TASKS,
  PermissionTypes.LEAF_WORK_ORDERS,
  PermissionTypes.LEAF_TODOS,
  PermissionTypes.LEAF_NOTEBOOK,
  PermissionTypes.LEAF_WHATSAPP,
  PermissionTypes.LEAF_CONTACTS,
] as const;

const routes = [
  ['/tasks', PermissionTypes.LEAF_TASKS],
  ['/tasks/764/2061', PermissionTypes.LEAF_TASKS],
  ['/tasks/764/work-orders/1164', PermissionTypes.LEAF_TASKS],
  ['/work-orders', PermissionTypes.LEAF_WORK_ORDERS],
  ['/work-orders/764/1164', PermissionTypes.LEAF_WORK_ORDERS],
  ['/todos', PermissionTypes.LEAF_TODOS],
  ['/notebook', PermissionTypes.LEAF_NOTEBOOK],
  ['/whatsapp', PermissionTypes.LEAF_WHATSAPP],
  ['/contacts', PermissionTypes.LEAF_CONTACTS],
] as const;

function authFor(
  permissionType: LeafFeaturePermissionType,
  bits?: { USE?: boolean; READ?: boolean },
  role = 'STAFF',
) {
  return {
    isAuthenticated: true,
    user: { role, provider: 'leaf' },
    retryRoles: mockRetryRoles,
    roles: { [role]: { permissions: bits ? { [permissionType]: bits } : {} } },
  };
}

function Child() {
  useEffect(() => {
    mockMount();
  }, []);
  return <div data-testid="feature-page" />;
}

function renderFeature(
  permissionType: LeafFeaturePermissionType,
  leafOnly = false,
  emailRAndDEnabled = false,
) {
  return render(
    <AuthContext.Provider value={mockAuth()}>
      <FeatureAccess {...{ permissionType, leafOnly, emailRAndDEnabled }}>
        <Child />
      </FeatureAccess>
    </AuthContext.Provider>,
  );
}

it('allows an authenticated R&D Email workspace without configured role bits', () => {
  mockAuth.mockReturnValue(authFor(PermissionTypes.LEAF_EMAIL, undefined, 'USER'));
  renderFeature(PermissionTypes.LEAF_EMAIL, false, true);
  expect(screen.getByTestId('feature-page')).toBeInTheDocument();
  expect(mockMount).toHaveBeenCalledTimes(1);
});

it('keeps the R&D Email workspace unavailable to unauthenticated users', () => {
  mockAuth.mockReturnValue({
    ...authFor(PermissionTypes.LEAF_EMAIL, undefined, 'USER'),
    isAuthenticated: false,
  });
  renderFeature(PermissionTypes.LEAF_EMAIL, false, true);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(mockMount).not.toHaveBeenCalled();
});

it.each([
  undefined,
  { USE: false, READ: true },
  { USE: true, READ: false },
  { USE: true },
  { READ: true },
])('requires LEAF_EMAIL USE and READ without the R&D override: %j', (bits) => {
  mockAuth.mockReturnValue(authFor(PermissionTypes.LEAF_EMAIL, bits, 'USER'));
  renderFeature(PermissionTypes.LEAF_EMAIL);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(mockMount).not.toHaveBeenCalled();
});

it('mounts Email only when the role has both USE and READ', () => {
  mockAuth.mockReturnValue(authFor(PermissionTypes.LEAF_EMAIL, { USE: true, READ: true }, 'USER'));
  renderFeature(PermissionTypes.LEAF_EMAIL);
  expect(screen.getByTestId('feature-page')).toBeInTheDocument();
  expect(mockMount).toHaveBeenCalledTimes(1);
});

beforeEach(() => {
  mockMount.mockReturnValue(null);
});

it.each(featureTypes)('mounts %s only with USE and READ', (type) => {
  mockAuth.mockReturnValue(authFor(type, { USE: true, READ: true }));
  renderFeature(type);
  expect(screen.getByTestId('feature-page')).toBeInTheDocument();
  expect(mockMount).toHaveBeenCalledTimes(1);
});

it.each([
  undefined,
  { USE: false, READ: true },
  { USE: true, READ: false },
  { USE: true },
  { READ: true },
])('does not mount children with denied or missing bits %j', (bits) => {
  mockAuth.mockReturnValue(authFor(PermissionTypes.LEAF_TASKS, bits));
  renderFeature(PermissionTypes.LEAF_TASKS);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(mockMount).not.toHaveBeenCalled();
});

it('does not mount while roles are loading', () => {
  mockAuth.mockReturnValue({ ...authFor(PermissionTypes.LEAF_TASKS), roles: undefined });
  renderFeature(PermissionTypes.LEAF_TASKS);
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(mockMount).not.toHaveBeenCalled();
});

it('shows an explicit denial when loading the role has failed', () => {
  mockRetryRoles.mockClear();
  mockAuth.mockReturnValue({
    ...authFor(PermissionTypes.LEAF_TASKS),
    roles: undefined,
    roleLoadFailed: true,
  });
  renderFeature(PermissionTypes.LEAF_TASKS);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_roles_load_failed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(mockRetryRoles).toHaveBeenCalledTimes(1);
  expect(mockMount).not.toHaveBeenCalled();
});

it('does not borrow another role permissions', () => {
  const auth = authFor(PermissionTypes.LEAF_TASKS, { USE: true, READ: true });
  mockAuth.mockReturnValue({ ...auth, user: { ...auth.user, role: 'USER' } });
  renderFeature(PermissionTypes.LEAF_TASKS);
  expect(mockMount).not.toHaveBeenCalled();
});

it('preserves LEAF-only restriction before child mounting', () => {
  const auth = authFor(PermissionTypes.LEAF_TASKS, { USE: true, READ: true });
  mockAuth.mockReturnValue({ ...auth, user: { ...auth.user, provider: 'local' } });
  renderFeature(PermissionTypes.LEAF_TASKS, true);
  expect(mockMount).not.toHaveBeenCalled();
});

it('denies unauthenticated users even with populated permissions', () => {
  mockAuth.mockReturnValue({
    ...authFor(PermissionTypes.LEAF_TASKS, { USE: true, READ: true }),
    isAuthenticated: false,
  });
  renderFeature(PermissionTypes.LEAF_TASKS);
  expect(mockMount).not.toHaveBeenCalled();
});

it.each(routes)('does not mount the actual direct route %s without permissions', (path, type) => {
  mockAuth.mockReturnValue(authFor(type));
  const memoryRouter = createMemoryRouter(router.routes, { initialEntries: [path] });
  const view = render(
    <AuthContext.Provider value={mockAuth()}>
      <RouterProvider router={memoryRouter} />
    </AuthContext.Provider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(mockMount).not.toHaveBeenCalled();
  view.unmount();
  memoryRouter.dispose();
});

it.each(routes)('mounts the actual direct route %s with both permissions', (path, type) => {
  const auth = authFor(type, { USE: true, READ: true });
  if (path === '/tasks/764/work-orders/1164') {
    auth.roles.STAFF.permissions[PermissionTypes.LEAF_WORK_ORDERS] = { USE: true, READ: true };
  }
  mockAuth.mockReturnValue(auth);
  const memoryRouter = createMemoryRouter(router.routes, { initialEntries: [path] });
  const view = render(
    <AuthContext.Provider value={mockAuth()}>
      <RouterProvider router={memoryRouter} />
    </AuthContext.Provider>,
  );
  expect(mockMount).toHaveBeenCalledTimes(1);
  view.unmount();
  memoryRouter.dispose();
});

it.each([['/calendar', PermissionTypes.LEAF_CALENDAR]] as const)(
  'explicitly denies the planned %s route even with both permissions',
  (path, type) => {
    mockAuth.mockReturnValue(authFor(type, { USE: true, READ: true }));
    const memoryRouter = createMemoryRouter(router.routes, { initialEntries: [path] });
    const view = render(
      <AuthContext.Provider value={mockAuth()}>
        <RouterProvider router={memoryRouter} />
      </AuthContext.Provider>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
    expect(mockMount).not.toHaveBeenCalled();
    view.unmount();
    memoryRouter.dispose();
  },
);

it.each([PermissionTypes.LEAF_CALENDAR] as const)(
  'never mounts planned %s children even with granted bits',
  (type) => {
    mockAuth.mockReturnValue(authFor(type, { USE: true, READ: true }));
    renderFeature(type);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
    expect(mockMount).not.toHaveBeenCalled();
  },
);

it.each([
  [undefined, { USE: true, READ: true }],
  [{ USE: true, READ: true }, undefined],
  [
    { USE: false, READ: true },
    { USE: true, READ: true },
  ],
  [
    { USE: true, READ: false },
    { USE: true, READ: true },
  ],
  [
    { USE: true, READ: true },
    { USE: false, READ: true },
  ],
  [
    { USE: true, READ: true },
    { USE: true, READ: false },
  ],
])('requires TASKS and WORK_ORDERS USE+READ for a Task Work Order URL %j %j', (tasks, orders) => {
  const auth = authFor(PermissionTypes.LEAF_TASKS, tasks);
  if (orders) auth.roles.STAFF.permissions[PermissionTypes.LEAF_WORK_ORDERS] = orders;
  mockAuth.mockReturnValue(auth);
  const memoryRouter = createMemoryRouter(router.routes, {
    initialEntries: ['/tasks/764/work-orders/1164'],
  });
  const view = render(
    <AuthContext.Provider value={mockAuth()}>
      <RouterProvider router={memoryRouter} />
    </AuthContext.Provider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(mockMount).not.toHaveBeenCalled();
  view.unmount();
  memoryRouter.dispose();
});
