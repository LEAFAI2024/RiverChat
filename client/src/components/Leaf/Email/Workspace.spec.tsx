import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { dataService, privateEmailSourcePreviewUrl } from 'librechat-data-provider';
import type { PrivateEmailMailboxSummary } from 'librechat-data-provider';
import EmailWorkspace from './Workspace';

let mockIsAuthenticated = true;
let mockUserId: string | undefined = 'user-a';
let mockUserRole: string | undefined = 'USER';
let mockLocationHash = '';
let mockSessionCurrent = true;
let mockLocationState: unknown = null;
let mockMailboxesQuery: {
  data?: {
    mailboxes: Array<{ id: string; emailAddress: string; revision?: number }>;
  };
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  refetch: jest.Mock;
};
let mockStartupQuery: {
  data?: {
    interface?: { roundcubeUrl?: string };
  };
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
};
const mockNavigate = jest.fn();
const mockReturnToChat = jest.fn();
const mockSignInTicket = jest.fn();
jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
      React.createElement('button', props, children),
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement('input', props),
    Dialog: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    DialogContent: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', { role: 'dialog' }, children),
    DialogDescription: ({ children }: { children: React.ReactNode }) =>
      React.createElement('p', null, children),
    DialogHeader: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    DialogTitle: ({ children }: { children: React.ReactNode }) =>
      React.createElement('h2', null, children),
  };
});
const mockSubmittedForms: Array<{
  document: Document;
  referrerPolicy: string | null | undefined;
  action: string;
  method: string;
  target: string;
  ticket: FormDataEntryValue | null;
  sourceFolder?: FormDataEntryValue | null;
  sourceUid?: FormDataEntryValue | null;
  sourceValidity?: FormDataEntryValue | null;
}> = [];
const mockLocalize = (key: string) => key;
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useLocation: () => ({ state: mockLocationState, hash: mockLocationHash }),
  useNavigate: () => mockNavigate,
}));

jest.mock('~/components/UnifiedSidebar/useChatReturn', () => ({
  __esModule: true,
  default: (nativeReturn: () => string) => () => {
    mockReturnToChat();
    mockNavigate(nativeReturn());
  },
}));

jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: () => ({ generation: 1 }),
  subscribeLeafSession: () => () => {},
  isLeafSessionCurrent: () => mockSessionCurrent,
}));

jest.mock('~/components/Chat/Input/Composer/EmailPreview', () => ({
  __esModule: true,
  default: ({
    mailboxId,
    uid,
    uidValidity,
  }: {
    mailboxId: string;
    uid: string;
    uidValidity: string;
  }) => <p>{[mailboxId, uid, uidValidity].join('/')}</p>,
}));

jest.mock('./ShareWithAgentDialog', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('~/data-provider/Leaf/hooks', () => ({
  useLeafContext: () => ({
    data: {
      groups: [
        {
          groupId: '764',
          name: 'Hillcrest',
          state: 'FRESH',
          snapshot: { version: '1', payloadHash: 'a'.repeat(64), capturedAt: '', payload: '' },
        },
      ],
    },
    isLoading: false,
    isError: false,
    locked: false,
  }),
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockStartupQuery,
}));

jest.mock('~/utils', () => ({
  getResponseStatus: (error: unknown) =>
    error && typeof error === 'object' && 'response' in error
      ? (error.response as { status?: number } | undefined)?.status
      : undefined,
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
    user: { id: mockUserId, role: mockUserRole, provider: 'leaf' },
  }),
  useLocalize: () => mockLocalize,
}));

const roundcubeOrigin = 'https://mail.example.test';

const mailboxes: PrivateEmailMailboxSummary[] = [
  {
    id: 'mailbox-a',
    emailAddress: 'owner@example.test',
    authMode: 'password',
    active: true,
    revision: 1,
  },
];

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
      ...(new FormData(this).has('source_folder')
        ? {
            sourceFolder: new FormData(this).get('source_folder'),
            sourceUid: new FormData(this).get('source_uid'),
            sourceValidity: new FormData(this).get('source_validity'),
          }
        : {}),
    });
  });
}

function renderConnectedMailbox(connectedMailboxes = mailboxes) {
  mockMailboxesQuery.data = { mailboxes: connectedMailboxes };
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

async function sendRoundcubeMessage(message: Record<string, unknown>, origin = roundcubeOrigin) {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin,
        source: getFrame().contentWindow,
        data: message,
      }),
    );
  });
}

beforeEach(() => {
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
  mockLocationHash = '';
  mockSessionCurrent = true;
  mockNavigate.mockReset();
  mockReturnToChat.mockReset();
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

it('keeps Email as a mailbox surface and returns to the originating assistant chat', () => {
  mockLocationState = { returnTo: '/c/conversation-42?view=chat#latest' };
  renderConnectedMailbox();

  expect(screen.queryByRole('button', { name: /AI assistance/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_back_to_chat' }));
  expect(mockReturnToChat).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith('/c/conversation-42?view=chat#latest');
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

it('opens the same FileX picker on a verified compose session and posts the selected bytes back to Roundcube', async () => {
  if (!File.prototype.arrayBuffer) {
    Object.defineProperty(File.prototype, 'arrayBuffer', {
      configurable: true,
      value: function (this: File) {
        return new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (reader.result instanceof ArrayBuffer) resolve(reader.result);
            else reject(new Error('FileReader returned a non-binary result'));
          };
          reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
          reader.readAsArrayBuffer(this);
        });
      },
    });
  }
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    status: 'ready',
    groupId: '764',
    resourceId: 'resource:1',
    rootPath: 'Documents',
    displayName: 'Hillcrest documents',
  });
  jest.spyOn(dataService, 'listFilexFiles').mockResolvedValue({
    resource: { id: 'resource:1', projectId: '764', displayName: 'Hillcrest' },
    path: '',
    entries: [
      {
        name: 'Reports',
        path: 'Reports',
        directory: true,
        modified: null,
        size: null,
        contentType: null,
        unsupported: false,
      },
    ],
  });
  jest.spyOn(dataService, 'searchFilexFiles').mockResolvedValue({
    resource: { id: 'resource:1', projectId: '764', displayName: 'Hillcrest' },
    path: '',
    entries: [
      {
        name: 'report.pdf',
        path: 'Reports/report.pdf',
        directory: false,
        modified: null,
        size: 4,
        contentType: 'application/pdf',
        unsupported: false,
      },
    ],
    total: 1,
    truncated: false,
  });
  jest.spyOn(dataService, 'getFilexFileContent').mockResolvedValue({
    data: new Blob(['test'], { type: 'application/pdf' }),
  } as Awaited<ReturnType<typeof dataService.getFilexFileContent>>);
  renderConnectedMailbox();
  const frame = getFrame();
  const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'owner@example.test',
  });
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: roundcubeOrigin,
        source: frame.contentWindow,
        data: { type: 'riverchat:roundcube:compose-state', action: 'compose' },
      }),
    );
  });
  await sendRoundcubeMessage({ type: 'riverchat:roundcube:filex-picker' });
  expect(
    screen.getByRole('heading', { name: 'com_ui_email_filex_picker_title' }),
  ).toBeInTheDocument();
  // The shared picker first asks the user to choose an authorized project.
  // Only after that explicit selection does it open a FileX session/listing.
  fireEvent.click(screen.getByRole('button', { name: 'Hillcrest' }));
  await waitFor(() =>
    expect(dataService.listFilexFiles).toHaveBeenCalledWith('764', '', 'resource:1'),
  );
  expect(screen.getByRole('region', { name: 'com_ui_whatsapp_filex_folders' })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox', { name: 'com_ui_email_filex_search' }), {
    target: { value: 'report' },
  });
  await waitFor(() =>
    expect(dataService.searchFilexFiles).toHaveBeenCalledWith('764', 'report', '', 'resource:1'),
  );
  fireEvent.click(await screen.findByRole('button', { name: /report\.pdf/ }));
  await waitFor(() =>
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'riverchat:roundcube:attach-bytes',
        name: 'report.pdf',
        mimeType: 'application/pdf',
        bytes: expect.any(ArrayBuffer),
      }),
      roundcubeOrigin,
    ),
  );
});

it('does not open FileX from an unverified frame or outside a compose session', async () => {
  renderConnectedMailbox();
  const frame = getFrame();
  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'owner@example.test',
  });
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: roundcubeOrigin,
        source: frame.contentWindow,
        data: { type: 'riverchat:roundcube:compose-state', action: 'read' },
      }),
    );
  });
  await announceRoundcube({ type: 'riverchat:roundcube:filex-picker' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('opens the FileX picker for a verified reply compose session', async () => {
  renderConnectedMailbox();
  const frame = getFrame();
  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'mail',
    username: 'owner@example.test',
  });
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: roundcubeOrigin,
        source: frame.contentWindow,
        data: { type: 'riverchat:roundcube:compose-state', action: 'reply' },
      }),
    );
  });
  await announceRoundcube({ type: 'riverchat:roundcube:filex-picker' });
  expect(
    screen.getByRole('heading', { name: 'com_ui_email_filex_picker_title' }),
  ).toBeInTheDocument();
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

it('opens a source-email deep link only in the exact active mailbox revision', async () => {
  const mailboxId = 'a'.repeat(24);
  mockLocationHash = new URL(
    privateEmailSourcePreviewUrl({
      mailboxId,
      mailboxRevision: 2,
      folder: 'INBOX/Projects',
      uid: '42',
      uidValidity: '12',
    }),
    'https://app.example.test',
  ).hash;
  const { submit } = renderConnectedMailbox([{ ...mailboxes[0], id: mailboxId, revision: 2 }]);

  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(mockSignInTicket).toHaveBeenCalledWith({ mailboxId });
  expect(mockSubmittedForms[0]).toMatchObject({
    sourceFolder: 'INBOX/Projects',
    sourceUid: '42',
    sourceValidity: '12',
  });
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

  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'login',
    username: null,
  });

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

  await announceRoundcube({
    type: 'riverchat:roundcube:ready',
    task: 'login',
    username: null,
  });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_roundcube_session_missing');
  expect(frame).toHaveClass('invisible');
});

it.each(['addressbook', 'settings'])(
  'keeps the owner signed in when navigating to %s',
  async (task) => {
    renderConnectedMailbox();
    const frame = getFrame();
    const ready = {
      type: 'riverchat:roundcube:ready',
      username: 'owner@example.test',
    };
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
