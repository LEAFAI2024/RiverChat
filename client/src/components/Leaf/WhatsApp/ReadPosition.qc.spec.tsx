import { useRef } from 'react';
import axios, { AxiosError } from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { setTokenHeader } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InternalAxiosRequestConfig } from 'axios';
import type {
  WhatsAppMessage,
  WhatsAppReadPosition,
  WhatsAppChatPreferences,
  WhatsAppPreferenceInput,
} from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { useWhatsAppOwnerScope } from '~/data-provider/Leaf/whatsappConnection';
import translation from '~/locales/en/translation.json';
import ReadPosition from './ReadPosition';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const originalAdapter = axios.defaults.adapter;
const originalAuthorization = axios.defaults.headers.common.Authorization;
const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
const frames = new Map<number, FrameRequestCallback>();
const boxes = new Map<string, { top: number; bottom: number }>();
const calls: Array<{ config: InternalAxiosRequestConfig; position: WhatsAppReadPosition }> = [];
let nextFrame = 0;
let height = 100;
let onPatch: (position: WhatsAppReadPosition) => Promise<WhatsAppChatPreferences>;
const userId = 'qc-read-owner';
const accountId = 'qc-read-account';
const chatId = 'qc-source@g.us';

function source(id: string, timestamp = '2026-10-07T10:00:00.123456Z'): WhatsAppMessage {
  return { id, chatId, timestamp, fromMe: false, text: `QC source ${id}` };
}

function response(position: WhatsAppReadPosition): WhatsAppChatPreferences {
  return {
    chatId,
    pinned: false,
    dailySummaryEnabled: false,
    readPosition: position,
    unreadCount: 0,
    unreadScope: 'captured_history',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function Harness({
  messages,
  rows,
  lastIds,
  archivedMessageIds,
}: {
  messages: WhatsAppMessage[];
  rows: string[];
  lastIds: Record<string, string>;
  archivedMessageIds: ReadonlySet<string>;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const scope = useWhatsAppOwnerScope(userId, accountId);
  return (
    <>
      <div ref={viewport} data-testid="viewport">
        {rows.map((id) => (
          <div key={id} data-message-id={id} data-message-last-id={lastIds[id]} />
        ))}
      </div>
      {scope.active && (
        <ReadPosition
          key={`${userId}:${scope.session.generation}:${accountId}:${chatId}`}
          userId={userId}
          accountId={accountId}
          chatId={chatId}
          viewport={viewport}
          messages={new Map(messages.map((message) => [message.id, message]))}
          archivedMessageIds={archivedMessageIds}
        />
      )}
    </>
  );
}

function mount(
  messages = [source('visible-A')],
  rows = ['visible-A'],
  lastIds: Record<string, string> = {},
  initialArchivedIds = messages.map((message) => message.id),
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (nextMessages: WhatsAppMessage[], nextRows: string[], nextArchivedIds: string[]) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Harness
          messages={nextMessages}
          rows={nextRows}
          lastIds={lastIds}
          archivedMessageIds={new Set(nextArchivedIds)}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(tree(messages, rows, initialArchivedIds));
  return {
    ...view,
    change: (
      nextMessages: WhatsAppMessage[],
      nextRows = rows,
      nextArchivedIds = nextMessages.map((message) => message.id),
    ) => view.rerender(tree(nextMessages, nextRows, nextArchivedIds)),
  };
}

function flushFrames() {
  act(() => {
    const scheduled = [...frames.values()];
    frames.clear();
    for (const callback of scheduled) callback(performance.now());
  });
}

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  beginLeafSession(userId);
  setTokenHeader('qc.read.jwt');
  calls.length = 0;
  frames.clear();
  boxes.clear();
  boxes.set('visible-A', { top: 110, bottom: 150 });
  height = 100;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const id = this.getAttribute('data-message-id');
    const box = id ? boxes.get(id) : { top: 100, bottom: 200 };
    const top = box?.top ?? 0;
    const bottom = box?.bottom ?? 0;
    return {
      x: 0,
      y: top,
      top,
      bottom,
      left: 0,
      right: 100,
      width: 100,
      height: bottom - top,
      toJSON: () => ({ top, bottom }),
    };
  });
  onPatch = async (position) => response(position);
  axios.defaults.adapter = async (config) => {
    if (
      config.method !== 'patch' ||
      config.url !==
        '/api/auth/leaf/whatsapp/accounts/qc-read-account/chats/qc-source%40g.us/preferences'
    ) {
      throw new Error(`QC_UNEXPECTED_HTTP: ${config.method} ${config.url}`);
    }
    const input: WhatsAppPreferenceInput = JSON.parse(String(config.data));
    if (!('readPosition' in input)) throw new Error('QC_READ_POSITION_MISSING');
    calls.push({ config, position: input.readPosition });
    return {
      data: await onPatch(input.readPosition),
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };
});

afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  axios.defaults.adapter = originalAdapter;
  if (originalAuthorization === undefined) delete axios.defaults.headers.common.Authorization;
  else axios.defaults.headers.common.Authorization = originalAuthorization;
  if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
  else Reflect.deleteProperty(document, 'visibilityState');
  jest.restoreAllMocks();
});

test('marks only exact rendered source whose bottom is visible, never the newest query-page item', async () => {
  const visible = source('visible-A');
  boxes.set('partial-bottom', { top: 170, bottom: 220 });
  boxes.set('above', { top: 20, bottom: 80 });
  boxes.set('wrong-chat', { top: 140, bottom: 180 });
  mount(
    [
      visible,
      source('partial-bottom', '2026-10-07T11:00:00Z'),
      source('above', '2026-10-07T12:00:00Z'),
      source('query-only-newest', '2026-10-07T13:00:00Z'),
      { ...source('wrong-chat', '2026-10-07T14:00:00Z'), chatId: 'other@g.us' },
    ],
    ['visible-A', 'partial-bottom', 'above', 'wrong-chat', 'missing-source'],
  );
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => undefined);
  expect(calls[0].position).toEqual({ messageId: visible.id, timestamp: visible.timestamp });
  expect(calls[0].config.headers.get('Authorization')).toBe('Bearer qc.read.jwt');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('does not persist a visible optimistic acknowledgement until its source is archived', async () => {
  const acknowledged = source('provider-acknowledged');
  boxes.set(acknowledged.id, { top: 110, bottom: 150 });
  const view = mount([acknowledged], [acknowledged.id], {}, []);
  flushFrames();
  await act(async () => undefined);
  expect(calls).toHaveLength(0);

  view.change([acknowledged], [acknowledged.id], [acknowledged.id]);
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].position).toEqual({
    messageId: acknowledged.id,
    timestamp: acknowledged.timestamp,
  });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each(['hidden', 'zero-height', 'query-only'])(
  '%s content does not mark read merely because messages were loaded',
  async (kind) => {
    if (kind === 'hidden')
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    if (kind === 'zero-height') height = 0;
    const view = mount([source('visible-A')], kind === 'query-only' ? [] : ['visible-A']);
    flushFrames();
    view.change([source('visible-A')]);
    flushFrames();
    await act(async () => undefined);
    expect(calls).toHaveLength(0);
  },
);

test('visible album row marks its exact last grouped source, not the first or newest query-page source', async () => {
  const first = source('visible-A');
  const last = source('album-last', '2026-10-07T10:01:00.654321Z');
  mount([first, last, source('query-only-newest', '2026-10-07T12:00:00Z')], [first.id], {
    [first.id]: last.id,
  });
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => undefined);
  expect(calls[0].position).toEqual({ messageId: last.id, timestamp: last.timestamp });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each(['missing', 'wrong-chat'])(
  'album last source %s fails closed without falling back to the first source',
  async (kind) => {
    const first = source('visible-A');
    const last = source('album-last', '2026-10-07T10:01:00.654321Z');
    mount(kind === 'missing' ? [first] : [first, { ...last, chatId: 'other@g.us' }], [first.id], {
      [first.id]: last.id,
    });
    flushFrames();
    await act(async () => undefined);
    expect(calls).toHaveLength(0);
  },
);

test('new messages Map identity and repeated observer events cannot duplicate an in-flight or acknowledged position', async () => {
  const pending = deferred<WhatsAppChatPreferences>();
  onPatch = () => pending.promise;
  const message = source('visible-A');
  const view = mount([message]);
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  view.change([{ ...message }]);
  fireEvent.scroll(screen.getByTestId('viewport'));
  fireEvent.focus(window);
  flushFrames();
  expect(calls).toHaveLength(1);
  await act(async () => pending.resolve(response(calls[0].position)));
  view.change([{ ...message }]);
  flushFrames();
  await act(async () => undefined);
  expect(calls).toHaveLength(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('transient read failure retries in the background without adding a composer control', async () => {
  let failed = false;
  onPatch = async (position) => {
    if (!failed) {
      failed = true;
      throw new AxiosError('QC_READ_NETWORK_FAILED', AxiosError.ERR_NETWORK);
    }
    return response(position);
  };
  const message = source('visible-A');
  const view = mount([message]);
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  view.change([{ ...message }]);
  fireEvent.scroll(screen.getByTestId('viewport'));
  flushFrames();
  await act(async () => undefined);
  expect(calls).toHaveLength(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  await waitFor(() => expect(frames.size).toBe(1), { timeout: 2500 });
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(calls[1].position).toEqual(calls[0].position);
});

test('queues only the latest actually viewed source while an older acknowledgement is pending', async () => {
  const first = deferred<WhatsAppChatPreferences>();
  onPatch = async (position) =>
    position.messageId === 'visible-A' ? first.promise : response(position);
  const a = source('visible-A');
  const b = source('visible-B', '2026-10-07T10:01:00.654321Z');
  const view = mount([a]);
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  boxes.set('visible-B', { top: 150, bottom: 190 });
  view.change([a, b], [a.id, b.id]);
  flushFrames();
  expect(calls).toHaveLength(1);
  await act(async () => first.resolve(response(calls[0].position)));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1].position).toEqual({ messageId: b.id, timestamp: b.timestamp });
  fireEvent.scroll(screen.getByTestId('viewport'));
  flushFrames();
  await act(async () => undefined);
  expect(calls).toHaveLength(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('retired session acknowledgement cannot release or fail the current session request', async () => {
  const pending = [deferred<WhatsAppChatPreferences>(), deferred<WhatsAppChatPreferences>()];
  let index = 0;
  onPatch = () => pending[index++].promise;
  mount();
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(1));
  act(() => beginLeafSession(userId));
  flushFrames();
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => pending[0].resolve(response(calls[0].position)));
  fireEvent.scroll(screen.getByTestId('viewport'));
  flushFrames();
  expect(calls).toHaveLength(2);
  await act(async () => pending[1].resolve(response(calls[1].position)));
  fireEvent.scroll(screen.getByTestId('viewport'));
  flushFrames();
  await act(async () => undefined);
  expect(calls).toHaveLength(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each(['hidden-tab', 'removed-row'])(
  'queued horizon cannot dispatch after %s while the first acknowledgement is pending; later visible source can',
  async (kind) => {
    const first = deferred<WhatsAppChatPreferences>();
    onPatch = async (position) =>
      position.messageId === 'visible-A' ? first.promise : response(position);
    const a = source('visible-A');
    const b = source('visible-B', '2026-10-07T10:01:00.654321Z');
    const queryOnly = source('query-only-newest', '2026-10-07T12:00:00Z');
    const view = mount([a]);
    flushFrames();
    await waitFor(() => expect(calls).toHaveLength(1));
    boxes.set(b.id, { top: 150, bottom: 190 });
    view.change([a, b, queryOnly], [a.id, b.id]);
    flushFrames();
    expect(calls).toHaveLength(1);
    if (kind === 'hidden-tab') {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    } else {
      view.change([a, b, queryOnly], [a.id]);
      flushFrames();
      expect(
        screen.getByTestId('viewport').querySelector(`[data-message-id="${b.id}"]`),
      ).toBeNull();
    }
    await act(async () => first.resolve(response(calls[0].position)));
    flushFrames();
    await act(async () => undefined);
    expect(calls).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    if (kind === 'hidden-tab') {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      fireEvent(document, new Event('visibilitychange'));
    } else {
      view.change([a, b, queryOnly], [a.id, b.id]);
    }
    flushFrames();
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].position).toEqual({ messageId: b.id, timestamp: b.timestamp });
    fireEvent.scroll(screen.getByTestId('viewport'));
    flushFrames();
    await act(async () => undefined);
    expect(calls).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  },
);

test('unmount cancels scheduled frame and removes viewport/document/window event listeners', async () => {
  const view = mount();
  const element = screen.getByTestId('viewport');
  expect(frames.size).toBe(1);
  view.unmount();
  expect(frames.size).toBe(0);
  fireEvent.scroll(element);
  fireEvent.focus(window);
  fireEvent(document, new Event('visibilitychange'));
  flushFrames();
  await act(async () => undefined);
  expect(calls).toHaveLength(0);
});
