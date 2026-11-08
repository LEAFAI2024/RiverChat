import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TModelSpec } from 'librechat-data-provider';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import EmailWorkspace from './Workspace';

let mockIsAuthenticated = true;
let mockUserId: string | undefined = 'user-a';
let mockUserRole: string | undefined = 'USER';
let mockLocationState: unknown = null;
let mockMailboxesQuery: {
  data?: { mailboxes: Array<{ id: string; emailAddress: string }> };
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  refetch: jest.Mock;
};
let mockStartupQuery: {
  data?: {
    interface?: { roundcubeUrl?: string };
    modelSpecs?: { enforce?: boolean; list: TModelSpec[] };
  };
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
};
const mockNavigate = jest.fn();
const mockNewConversation = jest.fn();
let mockConversation = {
  endpoint: 'agents',
  model: undefined as string | undefined,
  agent_id: 'selected-agent',
  spec: undefined as string | undefined,
  chatProjectId: 'a'.repeat(24) as string | undefined,
};
jest.mock('~/hooks/useNewConvo', () => ({
  __esModule: true,
  default: () => ({ newConversation: mockNewConversation }),
}));
jest.mock('~/hooks/Conversations/useGetConversation', () => ({
  __esModule: true,
  default: () => () => mockConversation,
}));
jest.mock('./Projects', () => ({
  __esModule: true,
  default: ({ onSelect, onClose }: { onSelect: (id: string) => void; onClose: () => void }) => (
    <div role="dialog" aria-label="project-picker">
      <button onClick={() => onSelect('b'.repeat(24))}>{'Choose project'}</button>
      <button onClick={onClose}>{'Cancel project'}</button>
    </div>
  ),
}));
const mockSignInTicket = jest.fn();
const mockSubmittedForms: Array<{
  document: Document;
  referrerPolicy: string | null | undefined;
  action: string;
  method: string;
  target: string;
  ticket: FormDataEntryValue | null;
}> = [];
const mockLocalize = (key: string) => key;
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useLocation: () => ({ state: mockLocationState }),
  useNavigate: () => mockNavigate,
}));

jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockStartupQuery }));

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
    user: { id: mockUserId, role: mockUserRole, provider: 'leaf' },
  }),
  useLocalize: () => mockLocalize,
}));

const roundcubeOrigin = 'https://mail.example.test';
const mailboxes = [{ id: 'mailbox-a', emailAddress: 'owner@example.test' }];

function getFrame() {
  const frame = document.querySelector('iframe');
  if (!frame?.contentWindow) throw new Error('Expected Roundcube iframe');
  return frame;
}

function stubFrameForm() {
  const frameWindow = getFrame().contentWindow as Window & typeof globalThis;
  return jest.spyOn(frameWindow.HTMLFormElement.prototype, 'submit').mockImplementation(function (
    this: HTMLFormElement,
  ) {
    mockSubmittedForms.push({
      document: this.ownerDocument,
      referrerPolicy: this.ownerDocument
        .querySelector('meta[name="referrer"]')
        ?.getAttribute('content'),
      action: this.action,
      method: this.method,
      target: this.target,
      ticket: new FormData(this).get('ticket'),
    });
  });
}

function renderConnectedMailbox() {
  mockMailboxesQuery.data = { mailboxes };
  const view = render(<EmailWorkspace />);
  const submit = stubFrameForm();
  return { view, submit };
}

async function announceRoundcube(message: Record<string, unknown>, origin = roundcubeOrigin) {
  await waitFor(() => expect(mockSubmittedForms).not.toHaveLength(0));
  const frame = getFrame();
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
  beginLeafSession('user-a');
  mockNewConversation.mockReset();
  mockConversation = {
    endpoint: 'agents',
    model: undefined,
    agent_id: 'selected-agent',
    spec: undefined,
    chatProjectId: 'a'.repeat(24),
  };
  jest.restoreAllMocks();
  mockSubmittedForms.length = 0;
  mockSignInTicket.mockResolvedValue({
    ticket: '0123456789abcdef01234567.' + 'a'.repeat(43),
    expiresInSeconds: 60,
  });
  mockIsAuthenticated = true;
  mockUserId = 'user-a';
  mockUserRole = 'USER';
  mockLocationState = null;
  mockNavigate.mockReset();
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

it('starts a new Email AI chat with the current agent and project, without sending mail', () => {
  renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  expect(mockNewConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      privateEmailIntent: expect.objectContaining({ accountId: 'user-a' }),
      buildDefault: false,
      template: expect.objectContaining({
        conversationId: 'new',
        agent_id: 'selected-agent',
        chatProjectId: 'a'.repeat(24),
      }),
    }),
  );
  expect(mockNavigate).not.toHaveBeenCalled();
});

it('does not start Email AI chat for a retired session or non-agent selection', () => {
  renderConnectedMailbox();
  mockConversation.endpoint = 'openAI';
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_ai_chat_unavailable');
  mockConversation.endpoint = 'agents';
  act(() => lockActiveLeafSession());
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  expect(mockNewConversation).not.toHaveBeenCalled();
});

it('accepts the enforced OpenAI model spec without rejecting a saved server Agent ID', () => {
  mockStartupQuery.data!.modelSpecs = {
    enforce: true,
    list: [
      { name: 'leaf-assistant', label: 'LEAF', preset: { endpoint: 'openAI', model: 'model' } },
    ],
  };
  mockConversation = {
    ...mockConversation,
    endpoint: 'openAI',
    model: 'model',
    spec: 'leaf-assistant',
  };
  renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  expect(mockNewConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      privateEmailIntent: expect.objectContaining({ accountId: 'user-a' }),
      template: expect.objectContaining({
        endpoint: 'openAI',
        spec: 'leaf-assistant',
        model: 'model',
      }),
    }),
  );
});

it('guides a user without a mailbox to Email settings and does not show Roundcube login', () => {
  render(<EmailWorkspace />);

  expect(screen.getByText('com_ui_email_private_not_connected')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_configure' }));

  expect(screen.getByTestId('settings-dialog')).toHaveAttribute('data-initial-tab', 'email');
  expect(document.querySelector('iframe')).toBeNull();
});

it('does not render any mailbox when Email access is denied', () => {
  mockMailboxesQuery.data = { mailboxes };
  mockMailboxesQuery.isError = true;
  mockMailboxesQuery.error = { isAxiosError: true, response: { status: 403 } };
  render(<EmailWorkspace />);

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(document.querySelector('iframe')).toBeNull();
});

it('shows Roundcube only after its exact-origin handshake confirms the owner mailbox', async () => {
  renderConnectedMailbox();

  const frame = screen.getByTitle('com_ui_email_title');
  expect(frame).toHaveAttribute('src', 'about:blank');
  expect(frame).toHaveClass('invisible');
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_email_roundcube_loading');

  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'OWNER@example.test',
  });

  await waitFor(() => expect(frame).toHaveClass('visible'));
  expect(screen.queryByText('owner@example.test')).not.toBeInTheDocument();
});

it('posts the one-time ticket from a frame with its own origin policy, leaving the app document unchanged', async () => {
  const { submit } = renderConnectedMailbox();
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const frame = getFrame();
  expect(frame).toHaveAttribute('src', 'about:blank');
  expect(document.querySelector('meta[name="referrer"]')).toBeNull();
  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(frame.contentDocument?.querySelector('form')).toBeNull();
  expect(mockSignInTicket).toHaveBeenCalledWith({ mailboxId: 'mailbox-a' });
  expect(mockSubmittedForms).toEqual([
    {
      document: frame.contentDocument,
      referrerPolicy: 'strict-origin',
      action: `${roundcubeOrigin}/?_task=login&_action=plugin.riverchat_signin`,
      method: 'post',
      target: '_self',
      ticket: '0123456789abcdef01234567.' + 'a'.repeat(43),
    },
  ]);
});

it('starts a fresh frame and requests a new ticket on retry', async () => {
  mockSignInTicket.mockRejectedValueOnce(new Error('Ticket request failed'));
  const { submit } = renderConnectedMailbox();
  const oldFrame = getFrame();
  const error = await screen.findByRole('alert');
  expect(error).toHaveTextContent('com_ui_email_roundcube_signin_failed');
  expect(submit).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_roundcube_retry' }));
  expect(getFrame()).not.toBe(oldFrame);
  const retrySubmit = stubFrameForm();
  await waitFor(() => expect(retrySubmit).toHaveBeenCalledTimes(1));
  expect(mockSignInTicket).toHaveBeenCalledTimes(2);
});

it('hides Roundcube and gives a safe error instead of exposing its login form', async () => {
  renderConnectedMailbox();

  await announceRoundcube({ type: 'riverchat:roundcube:ready', task: 'login', username: null });

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_session_missing');
  expect(screen.getByTitle('com_ui_email_title')).toHaveClass('invisible');
});

it('maps a trusted Roundcube origin-policy failure to safe Email copy', async () => {
  renderConnectedMailbox();

  await announceRoundcube({
    type: 'riverchat:roundcube:signin-failed',
    code: 'origin_rejected',
  });

  expect(screen.getByRole('alert')).toHaveTextContent(/^com_ui_email_roundcube_origin_rejected$/);
});

it('shows a safe mail-service failure when Roundcube rejects the mailbox login', async () => {
  renderConnectedMailbox();

  await announceRoundcube({
    type: 'riverchat:roundcube:signin-failed',
    code: 'mailbox_login_failed',
  });

  expect(screen.getByRole('alert')).toHaveTextContent(
    /^com_ui_email_roundcube_mailbox_login_failed$/,
  );
});

it('covers an established Roundcube frame again when it navigates for a new session check', async () => {
  renderConnectedMailbox();

  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'owner@example.test',
  });
  const frame = screen.getByTitle('com_ui_email_title');
  await waitFor(() => expect(frame).toHaveClass('visible'));

  fireEvent.load(frame);
  expect(frame).toHaveClass('invisible');

  await announceRoundcube({ type: 'riverchat:roundcube:ready', task: 'login', username: null });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_session_missing');
  expect(frame).toHaveClass('invisible');
});

it.each(['addressbook', 'settings'])(
  'keeps the owner signed in when navigating to %s',
  async (task) => {
    renderConnectedMailbox();
    const frame = getFrame();
    const ready = { type: 'riverchat:roundcube:ready', username: 'owner@example.test' };
    await announceRoundcube({ ...ready, task: 'mail' });

    fireEvent.load(frame);
    expect(frame).toHaveClass('invisible');

    await announceRoundcube({ ...ready, task });
    expect(frame).toHaveClass('visible');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockSignInTicket).toHaveBeenCalledTimes(1);
  },
);

it.each(['addressbook', 'settings'])('rejects a different mailbox on %s', async (task) => {
  renderConnectedMailbox();
  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task,
    username: 'another-user@example.test',
  });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_identity_mismatch');
  expect(getFrame()).toHaveClass('invisible');
});

it('keeps Roundcube hidden when its active identity does not match the selected mailbox', async () => {
  renderConnectedMailbox();

  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'another-user@example.test',
  });

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_identity_mismatch');
  expect(screen.getByTitle('com_ui_email_title')).toHaveClass('invisible');
});

it('ignores an otherwise valid Roundcube handshake from another origin', async () => {
  renderConnectedMailbox();

  await announceRoundcube(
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

it('requires an explicit project choice when the originating chat has none', () => {
  mockConversation.chatProjectId = undefined;
  renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  expect(mockNewConversation).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog', { name: 'project-picker' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Choose project' }));
  expect(mockNewConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      template: expect.objectContaining({
        chatProjectId: 'b'.repeat(24),
        agent_id: 'selected-agent',
      }),
    }),
  );
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('cancels project selection without creating a chat or sending an intent', () => {
  mockConversation.chatProjectId = undefined;
  renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel project' }));
  expect(mockNewConversation).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('rejects a project choice after the initiating session retires', () => {
  mockConversation.chatProjectId = undefined;
  renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  act(() => lockActiveLeafSession());
  fireEvent.click(screen.getByRole('button', { name: 'Choose project' }));
  expect(mockNewConversation).not.toHaveBeenCalled();
});

it.each(['denied', 'empty', 'ambiguous'] as const)(
  'rejects a project selection if mailbox eligibility becomes %s',
  (state) => {
    mockConversation.chatProjectId = undefined;
    const { view } = renderConnectedMailbox();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
    if (state === 'denied') mockMailboxesQuery.isError = true;
    if (state === 'empty') mockMailboxesQuery.data = { mailboxes: [] };
    if (state === 'ambiguous')
      mockMailboxesQuery.data = {
        mailboxes: [...mailboxes, { id: 'mailbox-b', emailAddress: 'second@example.test' }],
      };
    view.rerender(<EmailWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose project' }));
    expect(mockNewConversation).not.toHaveBeenCalled();
  },
);

it('preserves a current project selected while the picker was open', () => {
  mockConversation.chatProjectId = undefined;
  renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  mockConversation.chatProjectId = 'c'.repeat(24);
  fireEvent.click(screen.getByRole('button', { name: 'Choose project' }));
  expect(mockNewConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      template: expect.objectContaining({ chatProjectId: 'c'.repeat(24) }),
    }),
  );
});

it('does not reuse an open picker after the rendered account changes', () => {
  mockConversation.chatProjectId = undefined;
  const { view } = renderConnectedMailbox();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_ai_chat' }));
  mockUserId = 'user-b';
  view.rerender(<EmailWorkspace />);
  expect(screen.queryByRole('dialog', { name: 'project-picker' })).not.toBeInTheDocument();
  expect(mockNewConversation).not.toHaveBeenCalled();
});
