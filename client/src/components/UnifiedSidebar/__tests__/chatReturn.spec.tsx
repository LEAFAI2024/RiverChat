import { createContext } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import UnifiedSidebar from '../UnifiedSidebar';

const mockAuth = jest.fn();
const mockAuthContext = createContext({ user: { id: 'owner-A' }, isAuthenticated: true });
const mockSidebarState = jest.fn();
const mockSetSidebarOpen = jest.fn();

jest.mock('@librechat/client', () => ({
  pxToRem: (value: number) => `${value}px`,
  useRemScale: () => 1,
  useMediaQuery: () => false,
}));
jest.mock('~/hooks/AuthContext', () => {
  const { useContext } = jest.requireActual('react');
  return { useAuthContext: () => useContext(mockAuthContext) };
});
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useChatHelpers: () => ({}),
}));
jest.mock('~/hooks/Nav/useSidebarState', () => ({
  __esModule: true,
  default: () => mockSidebarState(),
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/hooks/Nav/useUnifiedSidebarLinks', () => ({
  __esModule: true,
  default: () => [],
}));
jest.mock('~/utils', () => ({ cn: (...values: string[]) => values.join(' ') }));
jest.mock('~/Providers', () => {
  const { createContext } = jest.requireActual('react');
  const Provider = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    ChatContext: createContext(null),
    ChatFormProvider: Provider,
    ActivePanelProvider: Provider,
  };
});
jest.mock('~/components/SidePanel/Nav', () => () => null);
jest.mock('~/components/Nav/AgentMarketplaceButton', () => () => null);
jest.mock('~/components/Chat/Input/Files/MyFilesModal', () => ({ MyFilesModal: () => null }));
jest.mock('~/components/Leaf/WhatsApp/Navigation', () => () => null);
jest.mock('../Sidebar', () => {
  const { Link } = jest.requireActual('react-router-dom');
  return {
    __esModule: true,
    default: ({
      onLeaveInsights,
      onExpand,
    }: {
      onLeaveInsights: () => void;
      onExpand: () => void;
    }) => (
      <>
        <button onClick={onLeaveInsights}>{'desktop history'}</button>
        <button onClick={onExpand}>{'desktop expand'}</button>
        <Link to="/c/new">{'New chat'}</Link>
      </>
    ),
  };
});
jest.mock('../mobile', () => {
  const { Link } = jest.requireActual('react-router-dom');
  return {
    MobileHeader: ({ onLeaveInsights }: { onLeaveInsights: () => void }) => (
      <button onClick={onLeaveInsights}>{'mobile history'}</button>
    ),
    MobileShortcutTargets: ({ onLeaveInsights }: { onLeaveInsights: () => void }) => (
      <button onClick={onLeaveInsights}>{'mobile shortcut'}</button>
    ),
    MobileBottomBar: () => <Link to="/c/new">{'New chat'}</Link>,
  };
});

function Harness() {
  const location = useLocation();
  return (
    <mockAuthContext.Provider value={mockAuth()}>
      <output data-testid="route">
        {location.pathname}
        {location.search}
        {location.hash}
      </output>
      <Link to="/c/A?view=chat#message-1">{'Chat A'}</Link>
      <Link to="/c/B">{'Chat B'}</Link>
      <Link to="/tasks/764/2061">{'Tasks'}</Link>
      <Link to="/todos">{'ToDo'}</Link>
      <Link to="/notebook?note=one">{'Notebook'}</Link>
      <UnifiedSidebar switchToHistory={false} />
    </mockAuthContext.Provider>
  );
}

const view = (route = '/c/A?view=chat#message-1') => (
  <MemoryRouter initialEntries={[route]}>
    <Harness />
  </MemoryRouter>
);
const click = (name: string) =>
  fireEvent.click(
    screen.getByRole(
      name === 'New chat' || ['Chat A', 'Chat B', 'Tasks', 'ToDo', 'Notebook'].includes(name)
        ? 'link'
        : 'button',
      { name },
    ),
  );

beforeEach(() => {
  mockAuth.mockReturnValue({ user: { id: 'owner-A' }, isAuthenticated: true });
  mockSidebarState.mockReturnValue({ isSmallScreen: false, expanded: true });
});

test.each(['desktop history', 'desktop expand', 'mobile history', 'mobile shortcut'])(
  '%s restores the latest exact chat route from Tasks, ToDo and Notebook',
  (handler) => {
    mockSidebarState.mockReturnValue({
      isSmallScreen: handler.startsWith('mobile'),
      expanded: true,
    });
    render(view());
    for (const feature of ['Tasks', 'ToDo', 'Notebook']) {
      click(feature);
      click(handler);
      expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
    }
    click('Chat B');
    click('Tasks');
    click(handler);
    expect(screen.getByTestId('route')).toHaveTextContent('/c/B');
  },
);

test.each([false, true])('no previous chat returns to new chat (mobile=%s)', (isSmallScreen) => {
  mockSidebarState.mockReturnValue({ isSmallScreen, expanded: true });
  render(view('/tasks'));
  click(isSmallScreen ? 'mobile history' : 'desktop history');
  expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
});

test.each([false, true])(
  'New chat stays new despite a remembered chat (mobile=%s)',
  (isSmallScreen) => {
    mockSidebarState.mockReturnValue({ isSmallScreen, expanded: true });
    render(view());
    click('Tasks');
    click('New chat');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    click('Notebook');
    click(isSmallScreen ? 'mobile history' : 'desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
  },
);

test.each(['switch', 'logout'])(
  '%s clears the prior owner route and does not reuse it after return',
  (action) => {
    const { rerender } = render(view());
    click('Tasks');
    mockAuth.mockReturnValue(
      action === 'switch'
        ? { user: { id: 'owner-B' }, isAuthenticated: true }
        : { user: { id: 'owner-A' }, isAuthenticated: false },
    );
    rerender(view());
    click('Tasks');
    click('desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    mockAuth.mockReturnValue({ user: { id: 'owner-A' }, isAuthenticated: true });
    rerender(view());
    click('ToDo');
    click('desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    click('Chat B');
    click('Notebook');
    click('desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/B');
  },
);

test('does not associate the previous owner chat route with a new owner during account switch', () => {
  const { rerender } = render(view());
  mockAuth.mockReturnValue({ user: { id: 'owner-B' }, isAuthenticated: true });
  rerender(view());
  click('Tasks');
  click('desktop history');
  expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
});

test.each([false, true])(
  'late authentication records the existing exact chat route without a route change (mobile=%s)',
  (isSmallScreen) => {
    mockSidebarState.mockReturnValue({ isSmallScreen, expanded: true });
    mockAuth.mockReturnValue({ user: undefined, isAuthenticated: false });
    const { rerender } = render(view());
    mockAuth.mockReturnValue({ user: { id: 'owner-A' }, isAuthenticated: true });
    rerender(view());
    expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
    click('Tasks');
    click(isSmallScreen ? 'mobile history' : 'desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
  },
);
