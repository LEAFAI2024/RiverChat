import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmailWorkspace from './Workspace';

let mockConfig: {
  data?: { interface?: { roundcubeUrl?: string } };
  isLoading: boolean;
  isError: boolean;
};
let mockAllowed = true;
let mockUserId = 'user-a';
let mockEmailRAndDEnabled = false;

jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: ({
    children,
    emailRAndDEnabled,
  }: {
    children: React.ReactNode;
    emailRAndDEnabled?: boolean;
  }) => {
    mockEmailRAndDEnabled = emailRAndDEnabled ?? false;
    return mockAllowed ? children : <p>{'Denied'}</p>;
  },
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockConfig }));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: mockUserId } }),
  useLocalize: () => (key: string) => key,
}));

const emailUrl = 'https://mail.example.com/';
const emailOrigin = 'https://mail.example.com';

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
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });
  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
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
  mockAllowed = true;
  mockUserId = 'user-a';
  mockEmailRAndDEnabled = false;
  window.sessionStorage.clear();
  mockConfig = { data: { interface: {} }, isLoading: false, isError: false };
});

it('loads the configured Roundcube URL and waits for the trusted bridge', async () => {
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);

  expect(mockEmailRAndDEnabled).toBe(true);
  const frame = await getEmailFrame();
  expect(frame).toHaveAttribute('src', emailUrl);
  expect(frame).not.toHaveAttribute('sandbox');
  expect(frame).toHaveClass('invisible');
  fireEvent.load(frame);
  dispatchRoundcubeMessage(frame, { type: 'riverchat:roundcube:ready', task: 'login' });

  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
});

it('logs out an unowned authenticated Roundcube session before revealing the mailbox', async () => {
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
  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  expect(
    JSON.parse(window.sessionStorage.getItem('riverchat-roundcube-session') ?? 'null'),
  ).toEqual({
    owner: `${mockUserId}|${emailOrigin}`,
    username: null,
  });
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
  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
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
  await waitFor(() => expect(frame).not.toHaveClass('invisible'));
  window.sessionStorage.setItem(
    'riverchat-roundcube-session',
    JSON.stringify({ owner: `user-a|${emailOrigin}`, username: 'linsw@leaf.com.my' }),
  );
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
  await waitFor(() => expect(nextFrame).not.toHaveClass('invisible'));
  expect(
    JSON.parse(window.sessionStorage.getItem('riverchat-roundcube-session') ?? 'null'),
  ).toEqual({
    owner: `user-b|${emailOrigin}`,
    username: null,
  });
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

it('does not embed mail without permission', () => {
  mockAllowed = false;
  mockConfig.data = { interface: { roundcubeUrl: emailUrl } };
  render(<EmailWorkspace />);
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
  expect(mockEmailRAndDEnabled).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_invalid_config');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});

it('rejects a same-origin Roundcube URL to preserve iframe isolation', () => {
  mockConfig.data = { interface: { roundcubeUrl: `${window.location.origin}/roundcube/` } };
  render(<EmailWorkspace />);
  expect(mockEmailRAndDEnabled).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_origin_not_isolated');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});
