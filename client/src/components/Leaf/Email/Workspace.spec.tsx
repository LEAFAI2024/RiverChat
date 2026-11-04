import { PermissionTypes } from 'librechat-data-provider';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import english from '~/locales/en/translation.json';
import EmailWorkspace from './Workspace';

const mockFeatureAccess = jest.fn(({ children }: { children: ReactNode }) => children);
let mockConfig: {
  data?: { interface?: { roundcubeUrl?: string } };
  isLoading: boolean;
  isError: boolean;
};
let mockIsAuthenticated = true;
let mockUserId = 'user-a';
let mockUserEmail = 'linsw@leaf.com.my';
let mockUserRole = 'USER';
const mockNavigate = jest.fn();
let mockLocationState: unknown = null;

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useLocation: () => ({ state: mockLocationState }),
  useNavigate: () => mockNavigate,
}));

jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutAriaKey: () => undefined,
  useShortcutHint: (_shortcut: string, label: string) => label,
}));

jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockConfig }));
jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: (props: { children: ReactNode }) => mockFeatureAccess(props),
}));
jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailMailboxes: () => ({ data: { mailboxes: [] } }),
  usePrivateEmailRead: () => ({ data: undefined, isLoading: false, isError: false }),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    isAuthenticated: mockIsAuthenticated,
    user: { id: mockUserId, email: mockUserEmail, role: mockUserRole },
  }),
  useLocalize: () => (key: string) => key,
}));

const emailUrl = 'https://mail.example.com/';
const emailOrigin = 'https://mail.example.com';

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

async function getEmailFrame(): Promise<HTMLIFrameElement> {
  const element = await screen.findByTitle('com_ui_email_title');
  if (!(element instanceof HTMLIFrameElement)) {
    throw new Error('Expected the Email workspace to render an iframe');
  }
  return element;
}

function dispatchRoundcubeMessage(
  frame: HTMLIFrameElement,
  data: { type: string; task?: string; nonce?: string; username?: string | null },
  origin = emailOrigin,
) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data,
        origin,
        source: frame.contentWindow,
      }),
    );
  });
}

async function mountLoggedOutRoundcube() {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  fireEvent.load(frame);
  window.sessionStorage.setItem(
    'riverchat-roundcube-session',
    JSON.stringify({ owner: `previous-user|${emailOrigin}`, username: 'old@example.com' }),
  );
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });
  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
  return frame;
}

async function mountAuthenticatedRoundcube(username = 'linsw@leaf.com.my') {
  const frame = await mountLoggedOutRoundcube();
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username,
  });
  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  return frame;
}

beforeEach(() => {
  jest.restoreAllMocks();
  mockIsAuthenticated = true;
  mockUserId = 'user-a';
  mockUserEmail = 'linsw@leaf.com.my';
  mockUserRole = 'USER';
  mockNavigate.mockReset();
  mockLocationState = null;
  mockFeatureAccess.mockClear();
  window.sessionStorage.clear();
  mockConfig = { data: { interface: {} }, isLoading: false, isError: false };
});

it('loads the configured Roundcube URL and waits for the trusted bridge', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);

  const frame = await getEmailFrame();
  expect(frame).toHaveAttribute('src', emailUrl);
  expect(frame).not.toHaveAttribute('sandbox');
  expect(frame).toHaveClass('invisible');
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });

  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
});

it('keeps the Roundcube login form hidden and does not bind an unauthenticated session', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });

  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
  expect(window.sessionStorage.getItem('riverchat-roundcube-session')).toBeNull();
  expect(english.com_ui_email_login_required).not.toMatch(
    /Roundcube is not signed in|RiverChat sign-in is not connected|Could not verify/i,
  );
  expect(screen.getByRole('button', { name: 'com_ui_email_sign_in' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_email_retry_session' })).toBeInTheDocument();
});

it('opens the email sign-in only after the user requests it', async () => {
  const frame = await mountLoggedOutRoundcube();
  const open = jest.spyOn(window, 'open').mockReturnValue(null);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_sign_in' }));

  expect(open).toHaveBeenCalledWith(emailUrl, '_blank', 'noopener,noreferrer');
  expect(frame).toHaveClass('invisible');
});

it('shows the mailbox in RiverChat after sign-in and checking the session again', async () => {
  await mountLoggedOutRoundcube();
  const open = jest.spyOn(window, 'open').mockReturnValue(null);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_sign_in' }));
  expect(open).toHaveBeenCalledWith(emailUrl, '_blank', 'noopener,noreferrer');

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_retry_session' }));
  const refreshedFrame = await getEmailFrame();
  fireEvent.load(refreshedFrame);
  dispatchRoundcubeMessage(refreshedFrame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'linsw@leaf.com.my',
  });

  await waitFor(() => expect(refreshedFrame).not.toHaveClass('invisible'));
  expect(screen.queryByRole('button', { name: 'com_ui_email_sign_in' })).not.toBeInTheDocument();
});

it('hides a previously visible mailbox when Roundcube returns to its login task', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'linsw@leaf.com.my',
  });

  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  expect(window.sessionStorage.getItem('riverchat-roundcube-session')).not.toBeNull();

  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });

  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
  expect(window.sessionStorage.getItem('riverchat-roundcube-session')).toBeNull();
});

it('keeps an unowned authenticated Roundcube session hidden after logout', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'mail' });

  expect(frame).toHaveClass('invisible');
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_email_logging_out');
  const logout = postMessage.mock.calls.find(
    ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
  );
  expect(logout).toBeDefined();
  const nonce = (logout?.[0] as { nonce: string }).nonce;

  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:logout-complete', nonce });
  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
  expect(window.sessionStorage.getItem('riverchat-roundcube-session')).toBeNull();
});

it('binds a matching authenticated mailbox on a fresh RiverChat session', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: '  LINSW@LEAF.COM.MY ',
  });

  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  expect(
    JSON.parse(window.sessionStorage.getItem('riverchat-roundcube-session') ?? 'null'),
  ).toEqual({ owner: `${mockUserId}|${emailOrigin}`, username: 'linsw@leaf.com.my' });
});

it('logs out an authenticated mailbox that does not match the RiverChat user', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'someone-else@example.com',
  });

  expect(frame).toHaveClass('invisible');
  expect(
    postMessage.mock.calls.some(
      ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
    ),
  ).toBe(true);
});

it('logs out rather than binding when the RiverChat user has no email identity', async () => {
  mockUserEmail = '';
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'linsw@leaf.com.my',
  });

  expect(frame).toHaveClass('invisible');
  expect(
    postMessage.mock.calls.some(
      ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
    ),
  ).toBe(true);
});

it('requires Roundcube confirmation before completing an account switch', async () => {
  const frame = await mountAuthenticatedRoundcube();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  jest.spyOn(window, 'confirm').mockReturnValue(true);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_switch_account' }));
  expect(frame).toHaveClass('invisible');
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:logout-confirmation-required',
    nonce: (postMessage.mock.calls[0]?.[0] as { nonce: string }).nonce,
  });
  expect(
    postMessage.mock.calls.some(
      ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout-confirm',
    ),
  ).toBe(true);
  const logout = postMessage.mock.calls.find(
    ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
  );
  expect(logout).toBeDefined();
  const nonce = (logout?.[0] as { nonce: string }).nonce;

  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:logout-complete', nonce });
  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
});

it('keeps the same user mailbox available when they cancel discarding a draft', async () => {
  const frame = await mountAuthenticatedRoundcube();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  jest.spyOn(window, 'confirm').mockReturnValue(false);

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_switch_account' }));
  const logout = postMessage.mock.calls.find(
    ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
  );
  expect(logout).toBeDefined();
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:logout-confirmation-required',
    nonce: (logout?.[0] as { nonce: string }).nonce,
  });

  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  expect(
    postMessage.mock.calls.some(
      ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout-confirm',
    ),
  ).toBe(false);
});

it('logs out the prior RiverChat owner when the authenticated user changes', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  const view = render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });
  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(frame).toHaveClass('invisible');
  window.sessionStorage.setItem(
    'riverchat-roundcube-session',
    JSON.stringify({ owner: `user-a|${emailOrigin}`, username: 'linsw@leaf.com.my' }),
  );
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'linsw@leaf.com.my',
  });
  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});

  mockUserId = 'user-b';
  view.rerender(<EmailWorkspace />);
  const nextFrame = screen.getByTitle('com_ui_email_title');
  if (!(nextFrame instanceof HTMLIFrameElement)) {
    throw new Error('Expected the Email workspace to retain its iframe');
  }
  expect(nextFrame).toBe(frame);
  dispatchRoundcubeMessage(nextFrame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'linsw@leaf.com.my',
  });

  expect(nextFrame).toHaveClass('invisible');
  const logout = postMessage.mock.calls.find(
    ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
  );
  expect(logout).toBeDefined();
  const nonce = (logout?.[0] as { nonce: string }).nonce;
  dispatchRoundcubeMessage(nextFrame, { type: 'riverchat:roundcube:logout-complete', nonce });
  await waitFor(() => expect(screen.getByText('com_ui_email_login_required')).toBeInTheDocument());
  expect(nextFrame).toHaveClass('invisible');
  expect(window.sessionStorage.getItem('riverchat-roundcube-session')).toBeNull();
  view.unmount();
});

it('logs out when the authenticated Roundcube username changes for the same RiverChat user', async () => {
  const frame = await mountAuthenticatedRoundcube();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  dispatchRoundcubeMessage(frame, {
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'different-mailbox@example.com',
  });

  expect(frame).toHaveClass('invisible');
  expect(
    postMessage.mock.calls.some(
      ([message]) => (message as { type?: string }).type === 'riverchat:roundcube:logout',
    ),
  ).toBe(true);
});

it('hides the mailbox and clears its owner marker when another tab changes Roundcube session', async () => {
  const frame = await mountAuthenticatedRoundcube();

  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:session-changed' });

  expect(frame).not.toBeInTheDocument();
  const replacementFrame = await getEmailFrame();
  expect(replacementFrame).not.toBe(frame);
  expect(replacementFrame).toHaveClass('invisible');
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_session_error');
  expect(window.sessionStorage.getItem('riverchat-roundcube-session')).toBeNull();
});

it('clears an in-flight logout when another tab changes the Roundcube session', async () => {
  const frame = await mountAuthenticatedRoundcube();
  const clearTimeout = jest.spyOn(window, 'clearTimeout');
  jest.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_switch_account' }));
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:session-changed' });

  expect(clearTimeout).toHaveBeenCalled();
  expect(frame).not.toBeInTheDocument();
  expect(await getEmailFrame()).toHaveClass('invisible');
});

it('ignores messages from a different origin or a different window', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  const frame = await getEmailFrame();
  fireEvent.load(frame);
  dispatchRoundcubeMessage(
    frame,
    { type: 'riverchat:roundcube:ready', task: 'login' },
    'https://attacker.example',
  );
  expect(frame).toHaveClass('invisible');

  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'riverchat:roundcube:ready', task: 'login' },
        origin: emailOrigin,
        source: window,
      }),
    );
  });
  expect(frame).toHaveClass('invisible');
});

it('mounts Roundcube inside the LEAF_EMAIL access gate', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  expect(mockFeatureAccess).toHaveBeenCalledWith(
    expect.objectContaining({ permissionType: PermissionTypes.LEAF_EMAIL, leafOnly: true }),
  );
  const frame = await getEmailFrame();
  expect(frame).toHaveAttribute('src', emailUrl);
  expect(frame).toHaveClass('invisible');
});

it('does not mount the mailbox for an unauthenticated account', () => {
  mockIsAuthenticated = false;
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_user_unavailable');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});

it('requires a RiverChat role before mounting the mailbox', () => {
  mockUserRole = '';
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_user_unavailable');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});

it('distinguishes an unconfigured URL from a configuration error', () => {
  const { rerender } = render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_not_configured');
  mockConfig = { isLoading: false, isError: true };
  rerender(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_config_failed');
});

it('rejects an unsafe configured URL', () => {
  mockConfig.data = { interface: { roundcubeUrl: 'http://mail.example.com/' } };
  render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_invalid_config');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});

it('rejects a same-origin Roundcube URL to preserve iframe isolation', () => {
  mockConfig.data = { interface: { roundcubeUrl: `${window.location.origin}/roundcube/` } };
  render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_origin_not_isolated');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});
