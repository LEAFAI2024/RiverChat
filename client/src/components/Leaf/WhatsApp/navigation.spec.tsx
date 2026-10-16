import { act, render, renderHook as renderTestHook, screen } from '@testing-library/react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { ActivePanelProvider, useActivePanel } from '~/Providers/ActivePanelContext';
import { AuthContext } from '~/hooks/AuthContext';
import useUnifiedSidebarLinks from '~/hooks/Nav/useUnifiedSidebarLinks';
import Navigation from './Navigation';

let mockPathname = '/whatsapp';
const mockAuthContext = jest.fn();
const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: mockPathname }),
  useNavigate: () => mockNavigate,
}));
jest.mock('recoil', () => ({ useRecoilValue: () => undefined }));
jest.mock('librechat-data-provider/react-query', () => ({
  useUserKeyQuery: () => ({ data: { expiresAt: undefined } }),
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: {} }),
  useGetStartupConfig: () => ({ data: {} }),
  useInsightsAccessQuery: () => ({ data: undefined }),
}));
jest.mock('~/components/UnifiedSidebar/ConversationsSection', () => ({
  __esModule: true,
  default: () => null,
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
    'leaf-tasks',
    'leaf-work-orders',
    'leaf-todos',
    'leaf-notebook',
    'leaf-whatsapp',
    'leaf-contacts',
  ]);
  result.current.find((link) => link.id === 'leaf-whatsapp')?.onClick?.();
  expect(mockNavigate).not.toHaveBeenCalled();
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

test('sets the shared desktop selection before paint and clears it after leaving WhatsApp', () => {
  const { rerender } = render(
    <AuthProvider>
      <ActivePanelProvider>
        <Navigation />
        <PanelState />
      </ActivePanelProvider>
    </AuthProvider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('leaf-whatsapp');
  expect(localStorage.getItem('side:active-panel')).toBe('leaf-whatsapp');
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
  expect(localStorage.getItem('side:active-panel')).toBe('conversations');
});

test('clears a persisted WhatsApp selection on other routes', () => {
  localStorage.setItem('side:active-panel', 'leaf-whatsapp');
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
