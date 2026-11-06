import { PermissionTypes } from 'librechat-data-provider';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
let mockStartupQuery: {
  data?: { interface?: { roundcubeUrl?: string } };
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
};
const mockNavigate = jest.fn();
let mockEmailAccessAllowed = true;
const mockSignInTicket = jest.fn();
const mockSubmittedForms: Array<{ action: string; ticket: string }> = [];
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

jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockStartupQuery }));

jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: (props: { children: ReactNode }) => mockFeatureAccess(props),
}));

jest.mock('~/components/Nav/Settings/Dialog', () => ({
  __esModule: true,
  default: ({ open, initialTab }: { open: boolean; initialTab: string }) =>
    open ? <div data-testid="settings-dialog" data-initial-tab={initialTab} /> : null,
}));

jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailMailboxes: () => mockMailboxesQuery,
  usePrivateEmailSignInTicket: () => ({ mutateAsync: mockSignInTicket }),
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    isAuthenticated: mockIsAuthenticated,
    user: { id: mockUserId, role: mockUserRole },
  }),
  useLocalize: () => mockLocalize,
}));

const roundcubeOrigin = 'https://mail.example.test';
const mailboxes = [{ id: 'mailbox-a', emailAddress: 'owner@example.test' }];

function announceRoundcube(message: Record<string, unknown>, origin = roundcubeOrigin) {
  const frame = document.querySelector('iframe');
  if (!frame) throw new Error('Expected Roundcube iframe');
  act(() => {
    fireEvent.load(frame);
    window.dispatchEvent(
      new MessageEvent('message', {
        origin,
        source: frame.contentWindow,
        data: message,
      }),
    );
  });
}

beforeEach(() => {
  jest.restoreAllMocks();
  mockSubmittedForms.length = 0;
  jest.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
    this: HTMLFormElement,
  ) {
    mockSubmittedForms.push({
      action: this.action,
      ticket: (this.elements.namedItem('ticket') as HTMLInputElement | null)?.value ?? '',
    });
  });
  mockSignInTicket.mockResolvedValue({
    ticket: '0123456789abcdef01234567.' + 'a'.repeat(43),
    expiresInSeconds: 60,
  });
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
  mockStartupQuery = {
    data: { interface: { roundcubeUrl: `${roundcubeOrigin}/` } },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  };
});

it('guides a user without a mailbox to Email settings and does not show Roundcube login', () => {
  render(<EmailWorkspace />);

  expect(mockFeatureAccess).toHaveBeenCalledWith(
    expect.objectContaining({ permissionType: PermissionTypes.LEAF_EMAIL }),
  );
  expect(screen.getByText('com_ui_email_private_not_connected')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_configure' }));

  expect(screen.getByTestId('settings-dialog')).toHaveAttribute('data-initial-tab', 'email');
  expect(document.querySelector('iframe')).toBeNull();
});

it('does not render any mailbox when Email access is denied', () => {
  mockEmailAccessAllowed = false;
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(document.querySelector('iframe')).toBeNull();
});

it('shows Roundcube only after its exact-origin handshake confirms the owner mailbox', async () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  const frame = screen.getByTitle('com_ui_email_title');
  expect(frame).toHaveAttribute('src', 'about:blank');
  expect(frame).toHaveClass('invisible');
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_email_roundcube_loading');

  announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'OWNER@example.test',
  });

  await waitFor(() => expect(frame).toHaveClass('visible'));
  expect(screen.getByText('owner@example.test')).toBeInTheDocument();
});

it('never loads the Roundcube login page directly or places credentials in the browser DOM', async () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  await waitFor(() => expect(HTMLFormElement.prototype.submit).toHaveBeenCalled());
  const frame = screen.getByTitle('com_ui_email_title');
  expect(frame).toHaveAttribute('src', 'about:blank');
  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(document.body.innerHTML).not.toContain('synthetic-password');
  expect(mockSubmittedForms).toEqual([
    {
      action: `${roundcubeOrigin}/?_task=login&_action=plugin.riverchat_signin`,
      ticket: '0123456789abcdef01234567.' + 'a'.repeat(43),
    },
  ]);
});

it('hides Roundcube and gives a safe error instead of exposing its login form', () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  announceRoundcube({ type: 'riverchat:roundcube:ready', task: 'login', username: null });

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_session_missing');
  expect(screen.getByTitle('com_ui_email_title')).toHaveClass('invisible');
});

it('maps a trusted Roundcube origin-policy failure to safe Email copy', () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  announceRoundcube({
    type: 'riverchat:roundcube:signin-failed',
    code: 'origin_rejected',
  });

  expect(screen.getByRole('alert')).toHaveTextContent(/^com_ui_email_roundcube_origin_rejected$/);
});

it('shows a safe mail-service failure when Roundcube rejects the mailbox login', () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  announceRoundcube({
    type: 'riverchat:roundcube:signin-failed',
    code: 'mailbox_login_failed',
  });

  expect(screen.getByRole('alert')).toHaveTextContent(
    /^com_ui_email_roundcube_mailbox_login_failed$/,
  );
});

it('covers an established Roundcube frame again when it navigates for a new session check', async () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'owner@example.test',
  });
  const frame = screen.getByTitle('com_ui_email_title');
  await waitFor(() => expect(frame).toHaveClass('visible'));

  fireEvent.load(frame);
  expect(frame).toHaveClass('invisible');

  announceRoundcube({ type: 'riverchat:roundcube:ready', task: 'login', username: null });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_session_missing');
  expect(frame).toHaveClass('invisible');
});

it('keeps Roundcube hidden when its active identity does not belong to this user', () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'another-user@example.test',
  });

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_identity_mismatch');
  expect(screen.getByTitle('com_ui_email_title')).toHaveClass('invisible');
});

it('ignores an otherwise valid Roundcube handshake from another origin', () => {
  mockMailboxesQuery.data = { mailboxes };
  render(<EmailWorkspace />);

  announceRoundcube(
    {
      type: 'riverchat:roundcube:ready',
      task: 'mail',
      username: 'owner@example.test',
    },
    'https://attacker.example',
  );

  expect(screen.getByRole('status')).toHaveTextContent('com_ui_email_roundcube_loading');
  expect(screen.getByTitle('com_ui_email_title')).toHaveClass('invisible');
});

it('shows a setup error without embedding a URL that was not configured', () => {
  mockMailboxesQuery.data = { mailboxes };
  mockStartupQuery.data = { interface: {} };
  render(<EmailWorkspace />);

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_not_configured');
  expect(document.querySelector('iframe')).toBeNull();
});

it('shows mailbox loading and retries a failed mailbox request', () => {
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
