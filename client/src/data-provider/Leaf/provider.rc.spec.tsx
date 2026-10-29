import { render, screen } from '@testing-library/react';
import { LeafLifecycleProvider } from './provider';

const mockContext = jest.fn();
const mockAuth = jest.fn();
const mockSetup = jest.fn();
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({ Button: () => null }));
jest.mock('./hooks', () => ({ useLeafContext: () => mockContext(), useLeafRefresh: () => ({}) }));
jest.mock('./session', () => ({ canRecheckRemoteLeafLogin: () => false }));
jest.mock('./composer-provider', () => ({
  LeafComposerProvider: ({ children }: React.PropsWithChildren) => <>{children}</>,
  NativeComposerBoundary: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));
jest.mock('~/components/Leaf/RcAutoSetup', () => ({
  __esModule: true,
  default: (props: object) => { mockSetup(props); return null; },
}));
// The separate provider.rc-flow suite exercises the real selection bootstrap.
jest.mock('./RcSelectionBootstrap', () => ({ __esModule: true, default: () => null }));

it('mounts one RC setup for the authenticated LEAF context and follows the selected site', () => {
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({ locked: false, data: { room: { type: 'single', groupIds: ['one'], state: 'READY' } } });
  const view = render(<LeafLifecycleProvider><div>content</div></LeafLifecycleProvider>);
  expect(screen.getByText('content')).toBeTruthy();
  expect(mockSetup).toHaveBeenLastCalledWith({ accountId: 'B', room: { type: 'single', groupIds: ['one'], state: 'READY' } });
  mockContext.mockReturnValue({ locked: false, data: { room: { type: 'single', groupIds: ['two'], state: 'READY' } } });
  view.rerender(<LeafLifecycleProvider><div>content</div></LeafLifecycleProvider>);
  expect(mockSetup).toHaveBeenLastCalledWith({ accountId: 'B', room: { type: 'single', groupIds: ['two'], state: 'READY' } });
});

it('does not start RC setup when the LEAF session is locked or for a native account', () => {
  mockSetup.mockClear();
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({ locked: true });
  const view = render(<LeafLifecycleProvider><div>content</div></LeafLifecycleProvider>);
  expect(mockSetup).not.toHaveBeenCalled();
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'local', id: 'B' } });
  view.rerender(<LeafLifecycleProvider><div>content</div></LeafLifecycleProvider>);
  expect(mockSetup).not.toHaveBeenCalled();
});
