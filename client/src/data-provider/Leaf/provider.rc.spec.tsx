import { fireEvent, render, screen } from '@testing-library/react';
import { LeafLifecycleProvider } from './provider';

const mockContext = jest.fn();
const testContent = 'content';
const mockAuth = jest.fn();
const mockLogout = jest.fn();
const mockSetup = jest.fn();
const mockSessionState = jest.fn();
const mockPathname = jest.fn(() => '/assistant');
jest.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: mockPathname() }) }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({
  Button: ({ children, onClick, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button onClick={onClick} {...props}>
      {children}
    </button>
  ),
}));
jest.mock('./hooks', () => ({ useLeafContext: () => mockContext(), useLeafRefresh: () => ({}) }));
jest.mock('./session', () => ({
  canRecheckRemoteLeafLogin: () => false,
  getLeafSessionState: () => mockSessionState(),
}));
jest.mock('./composer-provider', () => ({
  LeafComposerProvider: ({ children }: React.PropsWithChildren) => <>{children}</>,
  NativeComposerBoundary: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));
jest.mock('~/components/Leaf/RcAutoSetup', () => ({
  __esModule: true,
  default: (props: object) => {
    mockSetup(props);
    return null;
  },
}));
// The separate provider.rc-flow suite exercises the real selection bootstrap.
jest.mock('./RcSelectionBootstrap', () => ({ __esModule: true, default: () => null }));

afterEach(() => { mockPathname.mockReturnValue('/assistant'); mockSessionState.mockReset(); });

it('mounts one RC setup for the authenticated LEAF context and follows the selected site', () => {
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['one'], state: 'READY' } },
  });
  const view = render(
    <LeafLifecycleProvider>
      <div>{testContent}</div>
    </LeafLifecycleProvider>,
  );
  expect(screen.getByText('content')).toBeTruthy();
  expect(mockSetup).toHaveBeenLastCalledWith({
    accountId: 'B',
    room: { type: 'single', groupIds: ['one'], state: 'READY' },
  });
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['two'], state: 'READY' } },
  });
  view.rerender(
    <LeafLifecycleProvider>
      <div>{testContent}</div>
    </LeafLifecycleProvider>,
  );
  expect(mockSetup).toHaveBeenLastCalledWith({
    accountId: 'B',
    room: { type: 'single', groupIds: ['two'], state: 'READY' },
  });
});

it('does not start RC setup when the LEAF session is locked or for a native account', () => {
  mockSetup.mockClear();
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({ locked: true });
  const view = render(
    <LeafLifecycleProvider>
      <div>{testContent}</div>
    </LeafLifecycleProvider>,
  );
  expect(mockSetup).not.toHaveBeenCalled();
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'local', id: 'B' } });
  view.rerender(
    <LeafLifecycleProvider>
      <div>{testContent}</div>
    </LeafLifecycleProvider>,
  );
  expect(mockSetup).not.toHaveBeenCalled();
});

it('shows progress instead of a lock while the LEAF session is restoring', () => {
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockSessionState.mockReturnValue('uninitialized');
  mockContext.mockReturnValue({ locked: true });

  render(
    <LeafLifecycleProvider>
      <div>{testContent}</div>
    </LeafLifecycleProvider>,
  );

  expect(screen.getByRole('progressbar', { name: 'com_ui_loading' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('com_ui_leaf_session_locked')).toBeNull();
});

it('shows the lock message only after the LEAF session is explicitly locked', () => {
  mockLogout.mockClear();
  mockAuth.mockReturnValue({
    isAuthenticated: true,
    user: { provider: 'leaf', id: 'B' },
    logout: mockLogout,
  });
  mockSessionState.mockReturnValue('locked');
  mockContext.mockReturnValue({ locked: true });

  render(
    <LeafLifecycleProvider>
      <div>{testContent}</div>
    </LeafLifecycleProvider>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_session_locked');
  expect(screen.getByText('com_ui_leaf_reauth_draft_warning')).toBeTruthy();
  const signInAgain = screen.getByRole('button', { name: 'com_ui_leaf_reauth_action' });
  fireEvent.click(signInAgain);
  expect(mockLogout).toHaveBeenCalledWith('/login');
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('shows the LEAF context failure with a working retry and does not mount the workspace', () => {
  const refetch = jest.fn();
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({ locked: false, data: undefined, isError: true, refetch });

  render(
    <LeafLifecycleProvider>
      <div data-testid="workspace" />
    </LeafLifecycleProvider>,
  );

  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_context_failed');
  expect(screen.queryByTestId('workspace')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});

it('allows onboarding when context is unavailable while still blocking a locked session', () => {
  mockPathname.mockReturnValue('/onboarding');
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' }, logout: mockLogout });
  mockSessionState.mockReturnValue('ready');
  mockContext.mockReturnValue({ locked: false, data: undefined, isError: true });
  const view = render(<LeafLifecycleProvider><div>onboarding</div></LeafLifecycleProvider>);
  expect(screen.getByText('onboarding')).toBeTruthy();
  mockSessionState.mockReturnValue('locked');
  mockContext.mockReturnValue({ locked: true, data: undefined });
  view.rerender(<LeafLifecycleProvider><div>onboarding</div></LeafLifecycleProvider>);
  expect(screen.queryByText('onboarding')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_session_locked');
});
