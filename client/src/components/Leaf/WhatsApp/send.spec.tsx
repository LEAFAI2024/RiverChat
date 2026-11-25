import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Conversation, { Composer } from './Conversation';

jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('~/components/Chat/Input/Composer/CameraCaptureDialog', () => () => null);
jest.mock('@ariakit/react', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const actual = jest.requireActual('@ariakit/react');
  return {
    ...actual,
    MenuButton: ({
      render,
      children,
      ...props
    }: ComponentProps<'button'> & {
      render: ReactElement;
      children?: ReactNode;
    }) => React.cloneElement(render, props, children),
  };
});
const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../../packages/client/src/svgs'),
  DropdownPopup: ({
    trigger,
    items,
  }: {
    trigger: ReactElement;
    items: { id: string; label: string; onClick: () => void }[];
  }) => {
    const React = jest.requireActual<typeof import('react')>('react');
    const [open, setOpen] = React.useState(false);
    return React.createElement(
      React.Fragment,
      null,
      React.cloneElement(trigger, { onClick: () => setOpen((value) => !value) }),
      open &&
        React.createElement(
          'div',
          { role: 'menu' },
          ...items.map((item) =>
            React.createElement(
              'button',
              { key: item.id, role: 'menuitem', onClick: item.onClick },
              item.label,
            ),
          ),
        ),
    );
  },
  useToastContext: () => ({ showToast: mockShowToast }),
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const userId = 'synthetic-send-owner';
const accountId = 'aec4d58a-e3f6-4de6-a46a-b54d2873e9fe';
const chatId = '60123456789@s.whatsapp.net';
const base = `/api/auth/leaf/whatsapp/accounts/${accountId}`;
const features = { connections: true, dailySummary: false, manualSend: true };
const connected = { accountId, phase: 'connected', desiredRunning: true, verifiedConnected: true };
const i18n = i18next.createInstance();
const clients: QueryClient[] = [];

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  jest.restoreAllMocks();
  mockShowToast.mockClear();
  beginLeafSession(userId);
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features')) return { data: features };
    if (url.endsWith('/connection')) return { data: { connection: connected } };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
});
afterEach(() => {
  act(() => lockActiveLeafSession());
  clients.forEach((client) => client.clear());
  clients.length = 0;
  const ledgerPrefix = `leaf:whatsapp:send-ledger:v1:${[userId, accountId, chatId]
    .map(encodeURIComponent)
    .join(':')}`;
  for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith(ledgerPrefix)) window.localStorage.removeItem(key);
  }
  jest.restoreAllMocks();
});

function mount(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  }),
  children: ReactNode = <Composer userId={userId} accountId={accountId} chatId={chatId} />,
) {
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </I18nextProvider>
  );
  return {
    ...render(children, { wrapper }),
    client,
  };
}
function ack(input: WhatsAppSendRequest, providerHistory: 'stored' | 'failed' = 'stored') {
  return {
    ...input,
    text: undefined,
    accountId,
    status: 'sent',
    providerMessageId: 'actual-provider-id',
    acknowledgedAt: '2026-10-06T02:00:00Z',
    providerHistory,
  };
}
function sent(input: WhatsAppSendRequest, providerHistory: 'stored' | 'failed' = 'stored') {
  const { text: _omitted, ...result } = ack(input, providerHistory);
  return result;
}
async function expectToast(message: string) {
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ message })),
  );
}
async function typeAndSend(text = 'Hello\nMultiline message') {
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    if (lines[index]) await userEvent.type(input, lines[index]);
  }
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function denied(data: object, status = 400) {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError('Synthetic HTTP denial', 'ERR_BAD_REQUEST', config, undefined, {
    data,
    status,
    statusText: 'Denied',
    headers: new AxiosHeaders(),
    config,
  });
}

test.each(['features', 'connection'])(
  '%s recovers from one transient read failure without losing the draft or showing Retry',
  async (endpoint) => {
    const get = jest.mocked(axios.get);
    const serve = get.getMockImplementation()!;
    let failNext = false;
    get.mockImplementation(async (url, config) => {
      if (failNext && url.endsWith(`/${endpoint}`)) {
        failNext = false;
        throw denied({ error: 'PRIVATE_QUERY_DETAIL' }, 503);
      }
      return serve(url, config);
    });
    const post = jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_SEND'));
    const { client } = mount();
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await waitFor(() => expect(input).toBeEnabled());
    await userEvent.type(input, 'Keep this unsent draft');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    failNext = true;
    await act(async () => {
      await client.refetchQueries({ predicate: (query) => query.queryKey.includes(endpoint) });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(input).toHaveValue('Keep this unsent draft');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(
      screen.queryByText(translation.com_ui_whatsapp_send_service_unavailable),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Synthetic HTTP denial|PRIVATE_QUERY_DETAIL/),
    ).not.toBeInTheDocument();
    fireEvent.submit(input.closest('form')!);
    expect(post).not.toHaveBeenCalled();
  },
);

test('a connection session failure is not hidden by a separate feature query error', async () => {
  const get = jest.mocked(axios.get);
  const serve = get.getMockImplementation()!;
  let failFeatures = false;
  let invalidateConnection = false;
  get.mockImplementation(async (url, config) => {
    if (failFeatures && url.endsWith('/features'))
      throw denied({ error_code: 'WHATSAPP_SOURCE_UNAVAILABLE' }, 503);
    if (invalidateConnection && url.endsWith('/connection'))
      throw denied({ error_code: 'SESSION_INVALID' }, 401);
    return serve(url, config);
  });
  const post = jest.spyOn(axios, 'post');
  const { client } = mount();
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, 'Keep this draft until sign-in is restored');

  failFeatures = true;
  invalidateConnection = true;
  await act(async () => {
    await Promise.all([
      client.refetchQueries({ predicate: (query) => query.queryKey.includes('features') }),
      client.refetchQueries({ predicate: (query) => query.queryKey.includes('connection') }),
    ]);
  });

  await expectToast(translation.com_ui_whatsapp_session_required);
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: translation.com_ui_whatsapp_send })).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(post).not.toHaveBeenCalled();
});

test.each(['features', 'connection'])(
  '%s SESSION_INVALID shows sign-in guidance without retrying or sending',
  async (endpoint) => {
    const get = jest.mocked(axios.get);
    const sessionError = denied({ error_code: 'SESSION_INVALID' }, 401);
    sessionError.message = 'PRIVATE_SESSION_DIAGNOSTIC';
    get.mockImplementation(async (url) => {
      if (endpoint === 'features' && url.endsWith('/features')) throw sessionError;
      if (endpoint === 'connection' && url.endsWith('/connection')) throw sessionError;
      if (url.endsWith('/features')) return { data: features };
      if (url.endsWith('/connection')) return { data: { connection: connected } };
      throw new Error(`UNEXPECTED_GET:${url}`);
    });
    const post = jest.spyOn(axios, 'post');
    mount();

    const input = await screen.findByRole('textbox', { name: 'Message' });
    await waitFor(() => expect(input).toBeEnabled());
    await userEvent.type(input, 'Keep this draft until sign-in is restored');
    await expectToast(translation.com_ui_whatsapp_session_required);
    expect(JSON.stringify(mockShowToast.mock.calls)).not.toContain('PRIVATE_SESSION_DIAGNOSTIC');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    fireEvent.submit(input.closest('form')!);
    expect(input).toHaveValue('Keep this draft until sign-in is restored');
    expect(post).not.toHaveBeenCalled();
  },
);

test.each(['send request', 'status check'])(
  '%s SESSION_INVALID keeps the attempt unresolved and explains how to continue safely',
  async (failurePoint) => {
    const get = jest.mocked(axios.get);
    const serve = get.getMockImplementation()!;
    const sessionError = denied({ error_code: 'SESSION_INVALID' }, 401);
    sessionError.message = 'PRIVATE_SESSION_DIAGNOSTIC';
    const sendUrl = `${base}/send?sendRecovery=prior-request-id-v1`;
    get.mockImplementation(async (url, config) => {
      if (failurePoint === 'status check' && String(url).includes('/sends/')) throw sessionError;
      return serve(url, config);
    });
    const post = jest.spyOn(axios, 'post').mockImplementation(async (url) => {
      if (url === sendUrl)
        throw failurePoint === 'send request' ? sessionError : new Error('UNKNOWN_SEND_RESULT');
      throw new Error(`UNEXPECTED_POST:${url}`);
    });
    mount();
    await typeAndSend('Keep this message until its status is confirmed');

    const check = screen.queryByRole('button', { name: 'Check send status' });
    if (failurePoint === 'status check' && check) await userEvent.click(check);
    await expectToast(translation.com_ui_whatsapp_send_uncertain_session);
    expect(JSON.stringify(mockShowToast.mock.calls)).not.toContain('PRIVATE_SESSION_DIAGNOSTIC');
    expect(screen.getByRole('textbox')).toHaveValue(
      'Keep this message until its status is confirmed',
    );
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(sendUrl, expect.any(String), expect.any(Object));
  },
);

test.each(['ORIGIN_REJECTED', 'WHATSAPP_SEND_INPUT_INVALID', 'WHATSAPP_CHAT_NOT_FOUND'])(
  'explicit pre-dispatch proof for %s preserves text and permits only a manual new attempt',
  async (code) => {
    const attempts: WhatsAppSendRequest[] = [];
    const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
      if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
      attempts.push(JSON.parse(body) as WhatsAppSendRequest);
      throw denied({
        success: false,
        write_allowed: false,
        retry_allowed: true,
        error_code: code,
        manual_review_required: false,
      });
    });
    const { client } = mount();
    await typeAndSend('Preserved rejected text');
    await expectToast(translation.com_ui_whatsapp_send_error);
    expect(screen.getByRole('textbox')).toHaveValue('Preserved rejected text');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
    expect(
      client
        .getQueriesData(['leaf-whatsapp', userId])
        .filter(([key]) => key.includes('manual-send')),
    ).toHaveLength(0);
    expect(post).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(attempts[1].text).toBe(attempts[0].text);
    expect(attempts[1].clientRequestId).not.toBe(attempts[0].clientRequestId);
  },
);

test.each([
  {
    name: 'missing retry flag',
    status: 404,
    data: { success: false, write_allowed: false, error_code: 'WHATSAPP_CHAT_NOT_FOUND' },
  },
  {
    name: 'retry false',
    status: 404,
    data: {
      success: false,
      write_allowed: false,
      retry_allowed: false,
      error_code: 'WHATSAPP_CHAT_NOT_FOUND',
    },
  },
  {
    name: 'string retry',
    status: 404,
    data: {
      success: false,
      write_allowed: false,
      retry_allowed: 'true',
      error_code: 'WHATSAPP_CHAT_NOT_FOUND',
    },
  },
  {
    name: 'success true',
    status: 400,
    data: {
      success: true,
      write_allowed: false,
      retry_allowed: true,
      error_code: 'WHATSAPP_SEND_INPUT_INVALID',
    },
  },
  {
    name: 'write allowed',
    status: 400,
    data: {
      success: false,
      write_allowed: true,
      retry_allowed: true,
      error_code: 'WHATSAPP_SEND_INPUT_INVALID',
    },
  },
  {
    name: 'generic server error',
    status: 500,
    data: {
      success: false,
      write_allowed: false,
      retry_allowed: true,
      error_code: 'WHATSAPP_SEND_REQUEST_FAILED',
    },
  },
  {
    name: 'ambiguous account missing',
    status: 404,
    data: {
      success: false,
      write_allowed: false,
      retry_allowed: true,
      error_code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
    },
  },
  {
    name: 'status not found',
    status: 404,
    data: {
      success: false,
      write_allowed: false,
      retry_allowed: true,
      error_code: 'WHATSAPP_SEND_NOT_FOUND',
    },
  },
])(
  'ambiguous denial $name keeps the same attempt locked without automatic resend',
  async ({ status, data }) => {
    const post = jest.spyOn(axios, 'post').mockRejectedValue(denied(data, status));
    mount();
    await typeAndSend('Do not duplicate');
    expect(await screen.findByRole('button', { name: 'Check send status' })).toBeEnabled();
    expect(screen.getByRole('textbox')).toHaveValue('Do not duplicate');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(post).toHaveBeenCalledTimes(1);
  },
);

test('a safe-shaped denial on status GET cannot release an ambiguous original send', async () => {
  const post = jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNKNOWN_NETWORK_RESULT'));
  mount();
  await typeAndSend('Unconfirmed original');
  const check = await screen.findByRole('button', { name: 'Check send status' });
  jest.spyOn(axios, 'get').mockRejectedValue(
    denied(
      {
        success: false,
        write_allowed: false,
        retry_allowed: true,
        error_code: 'WHATSAPP_CHAT_NOT_FOUND',
      },
      404,
    ),
  );
  await userEvent.click(check);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled(),
  );
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(post).toHaveBeenCalledTimes(1);
});

test('actual Conversation waits for history before showing empty and keeps the composer compact', async () => {
  const pendingHistory = deferred<{ data: { items: []; nextCursor: null } }>();
  const emptyHistory = translation.com_ui_whatsapp_no_messages;
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features')) return { data: features };
    if (url.endsWith('/connection')) return { data: { connection: connected } };
    if (url.includes('/messages')) return pendingHistory.promise;
    return { data: { items: [], nextCursor: null } };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mount(
    client,
    <Conversation
      userId={userId}
      accountId={accountId}
      chat={{
        id: chatId,
        title: 'Synthetic chat',
        lastMessageAt: '2026-10-06T01:00:00Z',
        mode: null,
      }}
      back={jest.fn()}
    />,
  );
  expect(await screen.findByText(translation.com_ui_loading)).toBeInTheDocument();
  expect(screen.queryByText(emptyHistory)).not.toBeInTheDocument();
  pendingHistory.resolve({ data: { items: [], nextCursor: null } });
  expect(await screen.findByText(emptyHistory)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled());
  expect(screen.getByRole('textbox')).toHaveAttribute('rows', '1');
});

test('compact one-row input sends exact multiline content and captures only after real acknowledgement', async () => {
  const pending = deferred<{ data: ReturnType<typeof sent> }>();
  let request!: WhatsAppSendRequest;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    if (url.includes('/send?sendRecovery=')) {
      request = JSON.parse(body) as WhatsAppSendRequest;
      return pending.promise;
    }
    return { data: { captured: 1, reconciled: 0, sourceCursor: 5, source: 'local_wacli_store' } };
  });
  const { client } = mount();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  await typeAndSend();
  expect(screen.getByRole('textbox')).toHaveAttribute('rows', '1');
  expect(request.chatId).toBe(chatId);
  expect(request.text).toBe('Hello\nMultiline message');
  expect(request.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(post).toHaveBeenCalledTimes(1);
  const sendButton = screen.getByRole('button', { name: 'Send' });
  expect(sendButton).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
  await userEvent.click(sendButton);
  expect(post).toHaveBeenCalledTimes(1);
  expect(invalidate).not.toHaveBeenCalled();
  expect(screen.queryByText('Sent. Delivery has not been confirmed.')).not.toBeInTheDocument();
  await act(async () => pending.resolve({ data: sent(request) }));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  expect(screen.queryByRole('button', { name: 'Refresh chat' })).not.toBeInTheDocument();
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(post.mock.calls[1]).toEqual([`${base}/sync`, '{}', expect.any(Object)]);
  expect(invalidate).toHaveBeenCalled();
});

test('Enter sends the draft and Shift+Enter inserts a newline', async () => {
  let request!: WhatsAppSendRequest;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    if (url.includes('/send?sendRecovery=')) {
      request = JSON.parse(body) as WhatsAppSendRequest;
      return { data: sent(request) };
    }
    if (url.endsWith('/sync'))
      return { data: { captured: 0, reconciled: 0, sourceCursor: 5, source: 'local_wacli_store' } };
    throw new Error(`UNEXPECTED_POST:${url}`);
  });
  mount();
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, 'First line');
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
  await userEvent.type(input, 'Second line');
  expect(input).toHaveValue('First line\nSecond line');
  expect(post).not.toHaveBeenCalled();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(input).toHaveValue(''));
  expect(request.text).toBe('First line\nSecond line');
  expect(post.mock.calls[0][0]).toBe(`${base}/send?sendRecovery=prior-request-id-v1`);
});

test('Enter used to confirm Chinese IME composition does not send the draft', async () => {
  const post = jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_SEND'));
  mount();
  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: '中文草稿' } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 });
  expect(input).toHaveValue('中文草稿');
  expect(post).not.toHaveBeenCalled();
});

test('uncertain response is checked using GET and same UUID without resending, including remount', async () => {
  let request!: WhatsAppSendRequest;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    request = JSON.parse(body) as WhatsAppSendRequest;
    throw new Error('WHATSAPP_SEND_UNCERTAIN');
  });
  const first = mount();
  await typeAndSend('One attempt');
  await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
  first.unmount();
  mount(first.client);
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features')) return { data: features };
    if (url.endsWith('/connection')) return { data: { connection: connected } };
    return {
      data: { accountId, chatId, clientRequestId: request.clientRequestId, status: 'uncertain' },
    };
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Check send status' }));
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith(
      `${base}/sends/${request.clientRequestId}`,
      expect.any(Object),
    ),
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Sent. Delivery has not been confirmed.')).not.toBeInTheDocument();
});

test.each(['account', 'chat', 'request', 'shape'])(
  'rejects mismatched %s acknowledgement without archive capture',
  async (kind) => {
    const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
      if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
      const result = sent(JSON.parse(body) as WhatsAppSendRequest);
      if (kind === 'account') return { data: { ...result, accountId: 'other' } };
      if (kind === 'chat') return { data: { ...result, chatId: 'other' } };
      if (kind === 'request') return { data: { ...result, clientRequestId: crypto.randomUUID() } };
      return { data: { ...result, status: 'delivered' } };
    });
    mount();
    await typeAndSend();
    await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
    expect(post).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Sent. Delivery has not been confirmed.')).not.toBeInTheDocument();
  },
);

test.each(['history', 'capture'])(
  'real acknowledgement with failed %s stays acknowledged, not uncertain',
  async (failure) => {
    const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
      if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
      if (url.includes('/send?sendRecovery='))
        return {
          data: sent(
            JSON.parse(body) as WhatsAppSendRequest,
            failure === 'history' ? 'failed' : 'stored',
          ),
        };
      throw new Error('CAPTURE_FAILED');
    });
    mount();
    await typeAndSend();
    const status =
      failure === 'history'
        ? translation.com_ui_whatsapp_send_history_failed
        : translation.com_ui_whatsapp_send_capture_failed;
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    expect(screen.queryByRole('button', { name: 'Refresh chat' })).not.toBeInTheDocument();
    expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(screen.queryByText(status)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(failure === 'history' ? 1 : 2);
  },
);

test('transient features read failure retries silently once without sending', async () => {
  const get = jest.mocked(axios.get);
  const serve = get.getMockImplementation()!;
  let failFeatures = true;
  get.mockImplementation(async (url, config) => {
    if (failFeatures && url.endsWith('/features')) {
      failFeatures = false;
      throw denied({ error_code: 'WHATSAPP_SOURCE_UNAVAILABLE' }, 503);
    }
    return serve(url, config);
  });
  const post = jest.spyOn(axios, 'post');
  mount();
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, 'Ready after feature retry');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  expect(get.mock.calls.filter(([url]) => String(url).endsWith('/features'))).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_service_unavailable),
  ).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
});

test('a send readiness conflict does not report a reconnecting account as disconnected', async () => {
  const { client } = mount();
  const post = jest.spyOn(axios, 'post').mockImplementationOnce(async () => {
    const connectionKey = client
      .getQueriesData(['leaf-whatsapp', userId])
      .find(([key]) => key.includes('connection'))![0];
    client.setQueryData(connectionKey, {
      ...connected,
      phase: 'reconnecting',
      verifiedConnected: false,
    });
    throw denied({ error_code: 'WHATSAPP_CONNECTION_NOT_READY' }, 409);
  });

  await typeAndSend('Wait for the receiver');
  await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
  expect(post).toHaveBeenCalledTimes(1);
  expect(mockShowToast).not.toHaveBeenCalledWith(
    expect.objectContaining({ message: translation.com_ui_whatsapp_send_connection_required }),
  );
});

test('inactive connection disables sending without asking the user to open Connections settings', async () => {
  jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: url.endsWith('/features')
      ? features
      : {
          connection: {
            ...connected,
            phase: 'stopped',
            desiredRunning: false,
            verifiedConnected: false,
          },
        },
  }));
  const post = jest.spyOn(axios, 'post');
  const view = mount();
  await expectToast(translation.com_ui_whatsapp_send_connection_required);
  expect(
    screen.queryByRole('button', { name: 'Open Connections settings' }),
  ).not.toBeInTheDocument();
  const input = screen.getByRole('textbox');
  expect(input).toBeEnabled();
  await userEvent.type(input, 'Keep this draft until connected');
  expect(input).toHaveValue('Keep this draft until connected');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(post).not.toHaveBeenCalled();
  act(() => {
    const connectionKey = view.client
      .getQueriesData(['leaf-whatsapp', userId])
      .find(([key]) => key.includes('connection'))![0];
    view.client.setQueryData(connectionKey, connected);
  });
  expect(input).toHaveValue('Keep this draft until connected');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  expect(post).not.toHaveBeenCalled();
});

test('attachment picker stays available when connection status is unavailable while send remains blocked', async () => {
  const get = jest.mocked(axios.get);
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (String(url).endsWith('/connection'))
      throw denied({ error_code: 'WHATSAPP_CONNECTION_FAILED' }, 503);
    return serve(url, config);
  });
  const post = jest.spyOn(axios, 'post');
  mount();

  const picker = await screen.findByRole('button', { name: 'Add or search' });
  await waitFor(() => expect(picker).toBeEnabled());
  await userEvent.click(picker);
  expect(await screen.findByRole('menuitem', { name: 'Attach file' })).toBeInTheDocument();

  const fileInput = screen.getByLabelText('Attach file');
  await userEvent.upload(
    fileInput,
    new File(['draft contents'], 'draft.txt', { type: 'text/plain' }),
  );
  expect(await screen.findByText('draft.txt')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(post).not.toHaveBeenCalled();
});

test.each(['connecting', 'reconnecting'])(
  'Composer preserves the draft and blocks sending while %s is not verified',
  async (phase) => {
    jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
      data: url.endsWith('/features')
        ? features
        : { connection: { accountId, phase, desiredRunning: true } },
    }));
    const post = jest.spyOn(axios, 'post');
    const view = mount();
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await userEvent.type(input, 'Keep this draft while connecting');

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(post).not.toHaveBeenCalled();
    expect(input).toHaveValue('Keep this draft while connecting');

    act(() => {
      const connectionKey = view.client
        .getQueriesData(['leaf-whatsapp', userId])
        .find(([key]) => key.includes('connection'))![0];
      view.client.setQueryData(connectionKey, connected);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(input).toHaveValue('Keep this draft while connecting');
    expect(post).not.toHaveBeenCalled();
  },
);

test('logout clears private draft and ignores late send acknowledgement without sync', async () => {
  const pending = deferred<{ data: ReturnType<typeof sent> }>();
  let request!: WhatsAppSendRequest;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    request = JSON.parse(body) as WhatsAppSendRequest;
    return pending.promise;
  });
  const { client } = mount();
  await typeAndSend('Private synthetic draft');
  act(() => lockActiveLeafSession());
  expect(screen.getByRole('textbox')).toHaveValue('');
  await act(async () => pending.resolve({ data: sent(request) }));
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Sent. Delivery has not been confirmed.')).not.toBeInTheDocument();
  expect(
    client.getQueriesData(['leaf-whatsapp', userId]).every(([, value]) => value === undefined),
  ).toBe(true);
});

function statusReads(input: WhatsAppSendRequest, result: object) {
  return jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features')) return { data: features };
    if (url.endsWith('/connection')) return { data: { connection: connected } };
    if (url === `${base}/sends/${input.clientRequestId}`) return { data: result };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
}

test('Composer blocks an older uncertain body after a different second attempt also becomes uncertain', async () => {
  const attempts: WhatsAppSendRequest[] = [];
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    attempts.push(JSON.parse(body) as WhatsAppSendRequest);
    throw new Error('ACK_UNKNOWN');
  });
  mount();
  await typeAndSend('OK\n');
  statusReads(attempts[0], {
    accountId,
    chatId,
    clientRequestId: attempts[0].clientRequestId,
    status: 'uncertain',
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Check send status' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Second different message' } });
  await userEvent.click(await screen.findByRole('button', { name: 'Send new message' }));
  await screen.findByRole('button', { name: 'Check send status' });
  statusReads(attempts[1], {
    accountId,
    chatId,
    clientRequestId: attempts[1].clientRequestId,
    status: 'uncertain',
  });
  await userEvent.click(screen.getByRole('button', { name: 'Check send status' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled(),
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' OK\n\n ' } });
  expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain_summary),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled();
  expect(post).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Third different message' } });
  expect(await screen.findByRole('button', { name: 'Send new message' })).toBeEnabled();
  expect(post).toHaveBeenCalledTimes(2);
});

test('fresh Composer mount requires explicit GET proof and click for one different new message, keeping the old warning after ACK/remount', async () => {
  const attempts: WhatsAppSendRequest[] = [];
  const next = deferred<{ data: ReturnType<typeof sent> }>();
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    attempts.push(JSON.parse(body) as WhatsAppSendRequest);
    if (attempts.length === 1) throw new Error('ACK_UNKNOWN');
    return next.promise;
  });
  const first = mount();
  await typeAndSend('OK\n');
  const check = await screen.findByRole('button', { name: 'Check send status' });
  first.unmount();
  const fresh = mount(first.client);
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, 'New human message');
  expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(1);
  const original = attempts[0];
  const proof = {
    accountId,
    chatId,
    clientRequestId: original.clientRequestId,
    status: 'uncertain',
    errorCode: 'ACK_UNKNOWN',
  };
  const get = statusReads(original, proof);
  expect(check).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Check send status' }));
  const sendNew = await screen.findByRole('button', { name: 'Send new message' });
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain),
  ).not.toBeInTheDocument();
  expect(screen.queryByText('ACK_UNKNOWN')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith(`${base}/sends/${original.clientRequestId}`, expect.any(Object));
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.submit(input.closest('form')!);
  expect(post).toHaveBeenCalledTimes(1);
  await userEvent.click(sendNew);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(attempts[1].text).toBe('New human message');
  expect(attempts[1].clientRequestId).not.toBe(original.clientRequestId);
  expect(attempts[1].clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
  expect(
    first.client
      .getQueriesData(['leaf-whatsapp', userId])
      .filter(([key]) => key.includes('uncertain-history'))
      .map(([, data]) => data),
  ).toEqual([[{ input: original, result: proof }]]);
  const noticesBeforeAck = mockShowToast.mock.calls.length;
  await act(async () => next.resolve({ data: sent(attempts[1], 'failed') }));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  expect(mockShowToast.mock.calls.slice(noticesBeforeAck)).toEqual([]);
  expect(input).toHaveValue('');
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain_summary),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain),
  ).not.toBeInTheDocument();
  fresh.unmount();
  mount(first.client);
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain_summary),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_previous_uncertain),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(2);
});

test.each(['OK', 'OK\n', ' OK\n\n ', '', ' \n '])(
  'Composer prevents trim-equivalent/empty content %j after GET uncertain',
  async (text) => {
    let original!: WhatsAppSendRequest;
    const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
      if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
      original = JSON.parse(body) as WhatsAppSendRequest;
      throw new Error('ACK_UNKNOWN');
    });
    mount();
    await typeAndSend('OK\n');
    statusReads(original, {
      accountId,
      chatId,
      clientRequestId: original.clientRequestId,
      status: 'uncertain',
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Check send status' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled(),
    );
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: text } });
    expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
    if (text.trim()) expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    else expect(screen.getByRole('button', { name: 'Record voice message' })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(input).toHaveValue(text);
    expect(post).toHaveBeenCalledTimes(1);
  },
);

test.each(['no-GET', 'dispatching', 'network', 'not-found', 'account', 'chat', 'request'])(
  'Composer does not unlock on %s even with a different draft',
  async (failure) => {
    let original!: WhatsAppSendRequest;
    const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
      if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
      original = JSON.parse(body) as WhatsAppSendRequest;
      throw new Error('ACK_UNKNOWN');
    });
    mount();
    await typeAndSend('Old message');
    await screen.findByRole('button', { name: 'Check send status' });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Different draft' } });
    if (failure !== 'no-GET') {
      if (failure === 'network' || failure === 'not-found') {
        jest.spyOn(axios, 'get').mockRejectedValue(
          failure === 'network'
            ? new Error('STATUS_NETWORK_FAILURE')
            : denied(
                {
                  success: false,
                  write_allowed: false,
                  retry_allowed: true,
                  error_code: 'WHATSAPP_SEND_NOT_FOUND',
                },
                404,
              ),
        );
      } else {
        statusReads(original, {
          accountId: failure === 'account' ? 'other' : accountId,
          chatId: failure === 'chat' ? 'other' : chatId,
          clientRequestId: failure === 'request' ? crypto.randomUUID() : original.clientRequestId,
          status: failure === 'dispatching' ? 'dispatching' : 'uncertain',
        });
      }
      await userEvent.click(screen.getByRole('button', { name: 'Check send status' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled(),
      );
    }
    expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('textbox')).toHaveValue('Different draft');
    expect(post).toHaveBeenCalledTimes(1);
  },
);

test.each(['manualSend', 'unlinked', 'locked'])(
  'Composer removes the proven new-message action when %s availability changes',
  async (condition) => {
    let original!: WhatsAppSendRequest;
    const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
      if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
      original = JSON.parse(body) as WhatsAppSendRequest;
      throw new Error('ACK_UNKNOWN');
    });
    const view = mount();
    await typeAndSend('Original message');
    statusReads(original, {
      accountId,
      chatId,
      clientRequestId: original.clientRequestId,
      status: 'uncertain',
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Check send status' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Different message' } });
    expect(await screen.findByRole('button', { name: 'Send new message' })).toBeEnabled();
    act(() => {
      if (condition === 'locked') {
        lockActiveLeafSession();
        return;
      }
      const key = view.client
        .getQueriesData(['leaf-whatsapp', userId])
        .find(([key]) => key.includes(condition === 'manualSend' ? 'features' : 'connection'))![0];
      view.client.setQueryData(
        key,
        condition === 'manualSend'
          ? { ...features, manualSend: false }
          : { ...connected, verifiedConnected: false, phase: 'stopped', desiredRunning: false },
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument(),
    );
    expect(post).toHaveBeenCalledTimes(1);
  },
);

test('Composer scope change clears draft and proof; returning to the original chat requires another explicit status check', async () => {
  let original!: WhatsAppSendRequest;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    original = JSON.parse(body) as WhatsAppSendRequest;
    throw new Error('ACK_UNKNOWN');
  });
  const view = mount();
  await typeAndSend('Original message');
  statusReads(original, {
    accountId,
    chatId,
    clientRequestId: original.clientRequestId,
    status: 'uncertain',
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Check send status' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Different message' } });
  expect(await screen.findByRole('button', { name: 'Send new message' })).toBeEnabled();
  view.rerender(<Composer userId={userId} accountId={accountId} chatId="other-chat" />);
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
  view.rerender(<Composer userId={userId} accountId={accountId} chatId={chatId} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Different message' } });
  expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check send status' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(post).toHaveBeenCalledTimes(1);
});
