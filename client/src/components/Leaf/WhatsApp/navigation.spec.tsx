import { getDefaultStore } from 'jotai';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { act, render, renderHook as renderTestHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  ActivePanelProvider,
  activePanelAtom,
  useActivePanel,
} from '~/Providers/ActivePanelContext';
import useUnifiedSidebarLinks from '~/hooks/Nav/useUnifiedSidebarLinks';
import { AuthContext } from '~/hooks/AuthContext';
import Navigation from './Navigation';

let mockPathname = '/whatsapp';
const mockAuthContext = jest.fn();
const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: mockPathname }),
  useNavigate: () => mockNavigate,
}));
jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useRecoilValue: () => undefined,
}));
jest.mock('librechat-data-provider/react-query', () => ({
  useUserKeyQuery: () => ({ data: { expiresAt: undefined } }),
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: {} }),
  useGetStartupConfig: () => ({ data: {} }),
  useGetUserQuery: () => ({ data: undefined }),
  useInsightsAccessQuery: () => ({ data: undefined }),
}));
jest.mock('~/components/UnifiedSidebar/ConversationsSection', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/Providers', () => ({ useAgentsMapContext: () => undefined }));
jest.mock('~/hooks/Agents/useSelectAgent', () => ({
  __esModule: true,
  default: () => ({ onSelect: jest.fn() }),
}));
jest.mock('~/hooks/Nav/useSideNavLinks', () => ({ __esModule: true, default: () => [] }));
jest.mock('~/hooks', () => ({ useAuthContext: () => mockAuthContext() }));
jest.mock('~/hooks/AuthContext', () => ({
  AuthContext: jest.requireActual('react').createContext(undefined),
  useAuthContext: () => mockAuthContext(),
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { conversationEndpointByIndex: jest.fn() },
}));

function PanelState() {
  const { active } = useActivePanel();
  return <output>{active}</output>;
}

const featureTypes = [
  PermissionTypes.LEAF_TASKS,
  PermissionTypes.LEAF_WORK_ORDERS,
  PermissionTypes.LEAF_TODOS,
  PermissionTypes.LEAF_NOTEBOOK,
  PermissionTypes.LEAF_WHATSAPP,
  PermissionTypes.LEAF_CONTACTS,
];

function authValue(provider = 'leaf', isAuthenticated = true) {
  return {
    isAuthenticated,
    user: { id: 'user-A', role: 'STAFF', provider },
    roles: {
      STAFF: {
        permissions: Object.fromEntries(
          featureTypes.map((type) => [type, { [Permissions.USE]: true, [Permissions.READ]: true }]),
        ),
      },
    },
  };
}

function AuthProvider({ children }: { children: ReactNode }) {
  return <AuthContext.Provider value={mockAuthContext()}>{children}</AuthContext.Provider>;
}

function renderHook<T>(callback: () => T) {
  return renderTestHook(callback, { wrapper: AuthProvider });
}

beforeEach(() => {
  localStorage.removeItem('side:active-panel');
  mockPathname = '/whatsapp';
  mockAuthContext.mockReturnValue(authValue());
  mockNavigate.mockClear();
});

test('adds WhatsApp and Contacts alongside Tasks only for authenticated Leaf native users', () => {
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map((link) => link.id)).toEqual([
    'conversations',
    'leaf-whatsapp',
    'leaf-contacts',
    'leaf-tasks',
    'leaf-work-orders',
    'leaf-todos',
    'leaf-notebook',
  ]);
  result.current.find((link) => link.id === 'leaf-whatsapp')?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/whatsapp');
  mockNavigate.mockClear();
  mockPathname = '/c/new';
  rerender();
  result.current.find((link) => link.id === 'leaf-whatsapp')?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/whatsapp');
  result.current.find((link) => link.id === 'leaf-contacts')?.onClick?.();
  expect(mockNavigate).toHaveBeenLastCalledWith('/contacts');
  mockPathname = '/contacts';
  rerender();
  mockNavigate.mockClear();
  result.current.find((link) => link.id === 'leaf-contacts')?.onClick?.();
  expect(mockNavigate).not.toHaveBeenCalled();
  mockAuthContext.mockReturnValue(authValue('local'));
  rerender();
  expect(result.current.some((link) => link.id === 'leaf-whatsapp')).toBe(false);
  expect(result.current.some((link) => link.id === 'leaf-contacts')).toBe(false);
  mockAuthContext.mockReturnValue(authValue('leaf', false));
  rerender();
  expect(result.current.some((link) => link.id === 'leaf-whatsapp')).toBe(false);
  expect(result.current.some((link) => link.id === 'leaf-contacts')).toBe(false);
});

test('sets the in-memory desktop selection before paint and clears it after leaving WhatsApp', () => {
  const { rerender } = render(
    <AuthProvider>
      <ActivePanelProvider>
        <Navigation />
        <PanelState />
      </ActivePanelProvider>
    </AuthProvider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('leaf-whatsapp');
  act(() => {
    mockPathname = '/c/new';
  });
  rerender(
    <AuthProvider>
      <ActivePanelProvider>
        <Navigation />
        <PanelState />
      </ActivePanelProvider>
    </AuthProvider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('conversations');
});

test('clears a stale WhatsApp selection on other routes', () => {
  getDefaultStore().set(activePanelAtom, 'leaf-whatsapp');
  mockPathname = '/tasks';
  render(
    <AuthProvider>
      <ActivePanelProvider>
        <Navigation />
        <PanelState />
      </ActivePanelProvider>
    </AuthProvider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('conversations');
});
