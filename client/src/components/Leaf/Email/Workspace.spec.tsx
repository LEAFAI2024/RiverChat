import { PermissionTypes } from 'librechat-data-provider';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import EmailWorkspace from './Workspace';

let mockIsAuthenticated = true;
let mockUserId: string | undefined = 'user-a';
let mockUserRole: string | undefined = 'USER';
let mockLocationState: unknown = null;
let mockMailboxesQuery: {
  data?: { mailboxes: Array<{ id: string; emailAddress: string }> };
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
};
const mockNavigate = jest.fn();
let mockEmailAccessAllowed = true;
const mockLocalize = (key: string) => key;
const mockFeatureAccess = jest.fn(({ children }: { children: ReactNode }) =>
  mockEmailAccessAllowed ? (
    children
  ) : (
    <p role="alert">{mockLocalize('com_ui_leaf_feature_denied')}</p>
  ),
);

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useLocation: () => ({ state: mockLocationState }),
  useNavigate: () => mockNavigate,
}));

jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: (props: { children: ReactNode }) => mockFeatureAccess(props),
}));

jest.mock('~/components/Nav/Settings/Dialog', () => ({
  __esModule: true,
  default: ({ open, initialTab }: { open: boolean; initialTab: string }) =>
    open ? <div data-testid="settings-dialog" data-initial-tab={initialTab} /> : null,
}));

jest.mock('~/components/Leaf/Email/PrivateInbox', () => ({
  __esModule: true,
  default: ({ mailboxes }: { mailboxes: Array<{ emailAddress: string }> }) => (
    <div data-testid="private-inbox">{mailboxes[0]?.emailAddress}</div>
  ),
}));

jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailMailboxes: () => mockMailboxesQuery,
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    isAuthenticated: mockIsAuthenticated,
    user: { id: mockUserId, role: mockUserRole },
  }),
  useLocalize: () => mockLocalize,
}));

beforeEach(() => {
  mockIsAuthenticated = true;
  mockUserId = 'user-a';
  mockUserRole = 'USER';
  mockLocationState = null;
  mockNavigate.mockReset();
  mockFeatureAccess.mockClear();
  mockEmailAccessAllowed = true;
  mockMailboxesQuery = {
    data: { mailboxes: [] },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  };
});

it('guides a new user to RiverChat Email settings without showing the Roundcube login page', () => {
  render(<EmailWorkspace />);

  expect(mockFeatureAccess).toHaveBeenCalledWith(
    expect.objectContaining({ permissionType: PermissionTypes.LEAF_EMAIL }),
  );
  expect(screen.getByText('com_ui_email_private_not_connected')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_configure' }));

  expect(screen.getByTestId('settings-dialog')).toHaveAttribute('data-initial-tab', 'email');
  expect(document.querySelector('iframe')).toBeNull();
});

it('does not render the private mailbox when its Email access wrapper denies access', () => {
  mockEmailAccessAllowed = false;
  mockMailboxesQuery.data = {
    mailboxes: [{ id: 'mailbox-a', emailAddress: 'owner@example.test' }],
  };
  render(<EmailWorkspace />);

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByTestId('private-inbox')).not.toBeInTheDocument();
});

it('renders only the signed-in owner mailbox through the private inbox', () => {
  mockMailboxesQuery.data = {
    mailboxes: [{ id: 'mailbox-a', emailAddress: 'owner@example.test' }],
  };
  render(<EmailWorkspace />);

  expect(screen.getByTestId('private-inbox')).toHaveTextContent('owner@example.test');
  expect(document.querySelector('iframe')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'com_ui_email_connection_configure' }),
  ).not.toBeInTheDocument();
});

it('shows mailbox loading and a retry action when the mailbox list fails', () => {
  mockMailboxesQuery.isLoading = true;
  const view = render(<EmailWorkspace />);
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');

  mockMailboxesQuery.isLoading = false;
  mockMailboxesQuery.isError = true;
  view.rerender(<EmailWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(mockMailboxesQuery.refetch).toHaveBeenCalledTimes(1);
});

it('rejects an unavailable RiverChat identity before showing mailbox settings', () => {
  mockIsAuthenticated = false;
  render(<EmailWorkspace />);

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_user_unavailable');
  expect(
    screen.queryByRole('button', { name: 'com_ui_email_connection_configure' }),
  ).not.toBeInTheDocument();
});

it('returns to the originating chat and rejects external return paths', () => {
  mockLocationState = { returnTo: '/c/conversation-42' };
  const view = render(<EmailWorkspace />);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_back_to_chat' }));
  expect(mockNavigate).toHaveBeenCalledWith('/c/conversation-42');

  mockNavigate.mockClear();
  mockLocationState = { returnTo: 'https://outside.example/c/other-user' };
  view.rerender(<EmailWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_back_to_chat' }));
  expect(mockNavigate).toHaveBeenCalledWith('/c/new');
});
