import axios from 'axios';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  WhatsAppMessage,
  WhatsAppPage,
  WhatsAppPreferenceInput,
  WhatsAppTimelineItem,
  WhatsAppCall,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import { whatsappAcknowledgedMessagesQueryKey } from '~/data-provider/Leaf/whatsapp';
import translation from '~/locales/en/translation.json';
import Conversation from './Conversation';

jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('~/hooks', () => ({
  useMediaQuery: jest.requireActual('../../../../../packages/client/src/hooks/useMediaQuery')
    .default,
  useLocalize: jest.requireActual('~/hooks/useLocalize').default,
}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: () => undefined }),
}));

const userId = 'synthetic-scroll-owner';
const accountId = 'synthetic-scroll-account';
const chatId = 'synthetic-chat@s.whatsapp.net';
const i18n = i18next.createInstance();
const clients: QueryClient[] = [];
let head: WhatsAppPage<WhatsAppMessage>;
let older: WhatsAppPage<WhatsAppMessage>;
let calls: WhatsAppCall[];
let olderCalls: WhatsAppCall[];
const asTimeline = (page: WhatsAppPage<WhatsAppMessage>): WhatsAppPage<WhatsAppTimelineItem> => ({
  ...page,
  items: [
    ...page.items.map((item): WhatsAppTimelineItem => ({ kind: 'message', message: item })),
    ...(page === older ? olderCalls : calls).map(
      (call): WhatsAppTimelineItem => ({ kind: 'call', call }),
    ),
  ],
});

function message(index: number, room = chatId): WhatsAppMessage {
  return {
    id: `synthetic-${room}-${index}`,
    chatId: room,
    timestamp: new Date(Date.UTC(2026, 9, 6, 0, index)).toISOString(),
    fromMe: false,
    text: `Synthetic ${room} message ${index}`,
  };
}
function rows(start: number, count: number, room = chatId) {
  return Array.from({ length: count }, (_, offset) => message(start + offset, room));
}
function isViewport(element: Element) {
  return element instanceof HTMLDivElement && element.classList.contains('[overflow-anchor:none]');
}
function rowHeight(element: Element) {
  return Array.from(element.querySelectorAll('p')).some(
    (paragraph) => (paragraph.textContent?.length ?? 0) > 601,
  )
    ? 900
    : 100;
}
function geometry(element: Element): DOMRect {
  let top = 0;
  if (element instanceof HTMLLIElement && element.dataset.timelineId) {
    const viewport = element.closest('div.overflow-y-auto');
    if (!viewport || !isViewport(viewport)) throw new Error('MISSING_SCROLL_VIEWPORT');
    const siblings = Array.from(viewport.querySelectorAll('li[data-timeline-id]'));
    top =
      siblings.slice(0, siblings.indexOf(element)).reduce((sum, row) => sum + rowHeight(row), 0) -
      viewport.scrollTop;
  }
  const height = isViewport(element) ? 400 : rowHeight(element);
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 320,
    width: 320,
    height,
    toJSON: () => ({}),
  };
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
  calls = [];
  olderCalls = [];
  head = { items: rows(10, 12), nextCursor: 'synthetic-older-cursor' };
  older = { items: rows(0, 10), nextCursor: null };
  jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return isViewport(this)
      ? Array.from(this.querySelectorAll('li[data-timeline-id]')).reduce(
          (sum, row) => sum + rowHeight(row),
          0,
        )
      : 0;
  });
  jest.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return isViewport(this) ? 400 : 0;
  });
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return geometry(this);
  });
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (url.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (url.includes('/timeline?cursor=')) return { data: asTimeline(older) };
    if (url.endsWith('/timeline')) return { data: asTimeline(head) };
    throw new Error(`UNEXPECTED_HTTP:${url}`);
  });
  jest.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
    if (
      !/^\/api\/auth\/leaf\/whatsapp\/accounts\/(synthetic-scroll-account|synthetic-second-account)\/chats\/[^/]+\/preferences$/.test(
        url,
      ) ||
      typeof body !== 'string'
    )
      throw new Error(`UNEXPECTED_PATCH:${url}`);
    const input: WhatsAppPreferenceInput = JSON.parse(body);
    if (!input || !('readPosition' in input) || Object.keys(input).length !== 1)
      throw new Error('UNEXPECTED_PREFERENCE_INPUT');
    const room = url.match(/\/chats\/([^/]+)\/preferences$/)?.[1];
    if (!room) throw new Error('MISSING_PREFERENCE_CHAT');
    if (![chatId, 'synthetic-second-chat@s.whatsapp.net'].includes(decodeURIComponent(room)))
      throw new Error('UNEXPECTED_PREFERENCE_CHAT');
    return {
      data: {
        chatId: decodeURIComponent(room),
        pinned: false,
        dailySummaryEnabled: false,
        readPosition: input.readPosition,
        unreadCount: 0,
        unreadScope: 'captured_history',
      },
    };
  });
});

test('shows unavailable call history without hiding messages', async () => {
  head = { items: rows(10, 1), nextCursor: null, callHistoryAvailable: false };
  mount();
  expect(await screen.findByText('Call history is unavailable.')).toBeInTheDocument();
  expect(screen.getByText(`Synthetic ${chatId} message 10`)).toBeInTheDocument();
});

test('distinguishes a call scan that has not completed', async () => {
  head = { items: rows(10, 1), nextCursor: null, callHistoryAvailable: null };
  mount();
  expect(await screen.findByText('Call history is not available yet.')).toBeInTheDocument();
  expect(screen.getByText(`Synthetic ${chatId} message 10`)).toBeInTheDocument();
});

test('shows a captured missed call without treating it as a message', async () => {
  head = { items: [], nextCursor: null };
  calls = [
    {
      chatId,
      callId: 'call-1',
      timestamp: 1791252000,
      eventType: 'call_log',
      outcome: 'missed',
      media: 'audio',
    },
  ];
  const view = mount();
  expect(await screen.findByText(translation.com_ui_whatsapp_call_missed)).toBeInTheDocument();
  expect(view.viewport().querySelectorAll('li[data-message-id]')).toHaveLength(0);
});

test('keeps the visible message in place when an older page contains only calls', async () => {
  older = { items: [], nextCursor: null };
  const timestamp = Date.UTC(2026, 9, 5, 23, 58) / 1000;
  olderCalls = [
    { chatId, callId: 'older-1', timestamp, eventType: 'call_log', outcome: 'missed' },
    {
      chatId,
      callId: 'older-2',
      timestamp: timestamp + 1,
      eventType: 'call_log',
      outcome: 'missed',
    },
  ];
  const view = mount();
  await ready(view);
  scroll(view, 70);
  await screen.findAllByText(translation.com_ui_whatsapp_call_missed);
  expect(view.viewport().scrollTop).toBe(270);
});
afterEach(() => {
  act(() => lockActiveLeafSession());
  clients.forEach((client) => client.clear());
  clients.length = 0;
  jest.restoreAllMocks();
});

function mount(room = chatId, account = accountId, live = true, mediaEnabled = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </I18nextProvider>
  );
  const content = (roomId: string, ownerAccount: string) => (
    <Conversation
      key={`${ownerAccount}:${roomId}`}
      userId={userId}
      accountId={ownerAccount}
      live={live}
      mediaEnabled={mediaEnabled}
      chat={{
        id: roomId,
        title: 'Synthetic scrolling chat',
        mode: null,
        lastMessageAt: '2026-10-06T02:00:00Z',
      }}
      back={() => undefined}
    />
  );
  const view = render(content(room, account), { wrapper });
  const viewport = () => {
    const element = view.container.querySelector<HTMLDivElement>('div.overflow-y-auto');
    if (!element) throw new Error('MISSING_SCROLL_VIEWPORT');
    return element;
  };
  return {
    client,
    viewport,
    switchTo: (nextRoom: string, nextAccount = account) =>
      view.rerender(content(nextRoom, nextAccount)),
  };
}
async function ready(view: ReturnType<typeof mount>) {
  await screen.findByText(message(21).text!);
  await waitFor(() => expect(view.viewport().scrollTop).toBe(800));
}
function scroll(view: ReturnType<typeof mount>, top: number) {
  view.viewport().scrollTop = top;
  fireEvent.scroll(view.viewport());
}
async function refresh(view: ReturnType<typeof mount>) {
  await act(async () => {
    await view.client.refetchQueries({
      predicate: (query) => query.queryKey.includes('messages'),
    });
  });
}

test('opening a chat waits for captured messages then starts at the newest message', async () => {
  const view = mount();
  await ready(view);
  expect(screen.queryByRole('button', { name: translation.com_ui_scroll_to_bottom })).toBeNull();
  expect(jest.mocked(axios.get).mock.calls.some(([url]) => url.includes('/timeline?cursor='))).toBe(
    false,
  );
  await refresh(view);
  expect(jest.mocked(axios.get).mock.calls.some(([url]) => url.includes('/timeline?cursor='))).toBe(
    false,
  );
});

test('upward scrolling near the top loads one older page and preserves the visible anchor', async () => {
  const view = mount();
  await ready(view);
  const anchor = screen.getByText(message(10).text!).closest('li')!;
  scroll(view, 50);
  const offset = anchor.getBoundingClientRect().top;
  await screen.findByText(message(0).text!);
  expect(view.viewport().scrollTop).toBe(1050);
  expect(anchor.getBoundingClientRect().top).toBe(offset);
  expect(
    jest.mocked(axios.get).mock.calls.filter(([url]) => url.includes('/timeline?cursor=')),
  ).toHaveLength(1);
  scroll(view, 0);
  await act(async () => {
    await Promise.resolve();
  });
  expect(
    jest.mocked(axios.get).mock.calls.filter(([url]) => url.includes('/timeline?cursor=')),
  ).toHaveLength(1);
});

test.each(['wheel', 'touch'])(
  'an upward %s gesture at the top loads older messages',
  async (kind) => {
    const view = mount();
    await ready(view);
    view.viewport().scrollTop = 0;
    if (kind === 'wheel') {
      fireEvent.wheel(view.viewport(), { deltaY: -20 });
    } else {
      fireEvent.touchStart(view.viewport(), { touches: [{ clientY: 100 }] });
      fireEvent.touchMove(view.viewport(), { touches: [{ clientY: 130 }] });
    }
    await screen.findByText(message(0).text!);
    expect(
      jest.mocked(axios.get).mock.calls.filter(([url]) => url.includes('/timeline?cursor=')),
    ).toHaveLength(1);
  },
);

test('one touch gesture cannot load multiple pages through scroll and touch events', async () => {
  older.nextCursor = 'synthetic-next-cursor';
  const view = mount();
  await ready(view);
  fireEvent.touchStart(view.viewport(), { touches: [{ clientY: 100 }] });
  scroll(view, 50);
  await screen.findByText(message(0).text!);
  view.viewport().scrollTop = 0;
  fireEvent.touchMove(view.viewport(), { touches: [{ clientY: 150 }] });
  await act(async () => {
    await Promise.resolve();
  });
  expect(
    jest.mocked(axios.get).mock.calls.filter(([url]) => url.includes('/timeline?cursor=')),
  ).toHaveLength(1);
});

test('switching chats discards an unfinished touch gesture', async () => {
  const view = mount();
  await ready(view);
  fireEvent.touchStart(view.viewport(), { touches: [{ clientY: 100 }] });
  const nextRoom = 'synthetic-second-chat@s.whatsapp.net';
  head = { items: rows(10, 12, nextRoom), nextCursor: 'synthetic-older-cursor' };
  view.switchTo(nextRoom);
  await screen.findByText(message(21, nextRoom).text!);
  view.viewport().scrollTop = 0;
  fireEvent.touchMove(view.viewport(), { touches: [{ clientY: 150 }] });
  await act(async () => {
    await Promise.resolve();
  });
  expect(
    jest.mocked(axios.get).mock.calls.filter(([url]) => url.includes('/timeline?cursor=')),
  ).toHaveLength(0);
});

test('repeated scroll events share one pending older-page request', async () => {
  const view = mount();
  await ready(view);
  let finish!: (response: { data: WhatsAppPage<WhatsAppTimelineItem> }) => void;
  const get = jest.mocked(axios.get);
  const serve = get.getMockImplementation()!;
  get.mockImplementation((url, config) =>
    url.includes('/timeline?cursor=')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : serve(url, config),
  );
  scroll(view, 70);
  scroll(view, 60);
  scroll(view, 50);
  await waitFor(() => expect(finish).toBeDefined());
  expect(get.mock.calls.filter(([url]) => url.includes('/timeline?cursor='))).toHaveLength(1);
  expect(screen.getByText(translation.com_ui_loading)).toHaveAttribute('role', 'status');
  await act(async () => {
    finish({ data: asTimeline(older) });
  });
  await screen.findByText(message(0).text!);
  expect(view.viewport().scrollTop).toBe(1050);
});

test('an older-page failure stops automatic retries and the explicit retry retries that cursor', async () => {
  const view = mount();
  await ready(view);
  const get = jest.mocked(axios.get);
  const serve = get.getMockImplementation()!;
  let attempts = 0;
  get.mockImplementation(async (url, config) => {
    if (url.includes('/timeline?cursor=')) {
      attempts++;
      if (attempts === 1) throw new Error('SYNTHETIC_OLDER_HTTP_FAILURE');
    }
    return serve(url, config);
  });
  scroll(view, 70);
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.getByRole('alert')).not.toHaveTextContent('SYNTHETIC_OLDER_HTTP_FAILURE');
  scroll(view, 60);
  scroll(view, 50);
  await act(async () => {
    await Promise.resolve();
  });
  expect(attempts).toBe(1);
  expect(view.viewport().scrollTop).toBe(50);
  await userEvent.click(screen.getByRole('button', { name: translation.com_ui_whatsapp_retry }));
  await screen.findByText(message(0).text!);
  expect(attempts).toBe(2);
  expect(view.viewport().scrollTop).toBe(1050);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a later refresh failure retries the refresh after an older-page failure was recovered', async () => {
  const view = mount();
  await ready(view);
  const get = jest.mocked(axios.get);
  const serve = get.getMockImplementation()!;
  let failOlder = true;
  let failHead = false;
  get.mockImplementation(async (url, config) => {
    if (url.includes('/timeline?cursor=') && failOlder) throw new Error('OLDER_FAILED');
    if (url.endsWith('/timeline') && failHead) throw new Error('REFRESH_FAILED');
    return serve(url, config);
  });
  scroll(view, 70);
  await screen.findByRole('alert');
  failOlder = false;
  await refresh(view);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  failHead = true;
  await refresh(view);
  await screen.findByRole('alert');
  failHead = false;
  get.mockClear();
  await userEvent.click(screen.getByRole('button', { name: translation.com_ui_whatsapp_retry }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(get.mock.calls.some(([url]) => url.endsWith('/timeline'))).toBe(true);
  expect(get.mock.calls.some(([url]) => url.includes('/timeline?cursor='))).toBe(false);
});

test.each(['chat', 'account'])(
  'retiring the %s cannot append a late older page into the new conversation',
  async (kind) => {
    const view = mount();
    await ready(view);
    let finish!: (response: { data: WhatsAppPage<WhatsAppTimelineItem> }) => void;
    const get = jest.mocked(axios.get);
    const serve = get.getMockImplementation()!;
    get.mockImplementation((url, config) =>
      url.includes('/timeline?cursor=')
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : serve(url, config),
    );
    const retiredPage = older;
    scroll(view, 50);
    await waitFor(() => expect(finish).toBeDefined());
    const room = kind === 'chat' ? 'synthetic-second-chat@s.whatsapp.net' : chatId;
    head = { items: rows(30, 12, room), nextCursor: null };
    view.switchTo(room, kind === 'account' ? 'synthetic-second-account' : accountId);
    await screen.findByText(message(41, room).text!);
    await act(async () => {
      finish({ data: asTimeline(retiredPage) });
    });
    expect(screen.queryByText(message(0).text!)).toBeNull();
    expect(view.viewport().scrollTop).toBe(800);
    scroll(view, 50);
    expect(get.mock.calls.filter(([url]) => url.includes('/timeline?cursor='))).toHaveLength(1);
  },
);

test('locking the owner session prevents scroll events from paging captured private history', async () => {
  const view = mount();
  await ready(view);
  act(() => lockActiveLeafSession());
  scroll(view, 50);
  await act(async () => {
    await Promise.resolve();
  });
  expect(jest.mocked(axios.get).mock.calls.some(([url]) => url.includes('/timeline?cursor='))).toBe(
    false,
  );
  expect(screen.queryByText(message(21).text!)).toBeNull();
});

function observeMessageResize() {
  let resize: () => void = () => {
    throw new Error('MESSAGE_LIST_NOT_OBSERVED');
  };
  jest.spyOn(window, 'ResizeObserver').mockImplementation((callback) => {
    const observer: ResizeObserver = {
      observe: (target) => {
        if (target instanceof HTMLOListElement) resize = () => callback([], observer);
      },
      unobserve: () => undefined,
      disconnect: () => undefined,
    };
    return observer;
  });
  return () => act(() => resize());
}

test('expanding and collapsing long text preserves the reading position across list resizes', async () => {
  const resize = observeMessageResize();
  const text = 'Synthetic long message '.repeat(40);
  head.items[10] = { ...head.items[10], text };
  const view = mount();
  await ready(view);
  const before = view.viewport().scrollTop;
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_read_more }),
  );
  expect(
    view.viewport().querySelector(`li[data-message-id="${head.items[10].id}"] p`)?.textContent,
  ).toBe(text);
  expect(view.viewport().scrollHeight).toBe(2000);
  resize();
  expect(view.viewport().scrollTop).toBe(before);
  scroll(view, 700);
  resize();
  expect(view.viewport().scrollTop).toBe(700);
  await userEvent.click(screen.getByRole('button', { name: translation.com_ui_show_less }));
  expect(view.viewport().scrollHeight).toBe(1200);
  resize();
  expect(view.viewport().scrollTop).toBe(700);
  const scrollToBottom = screen.getByRole('button', {
    name: translation.com_ui_scroll_to_bottom,
  });
  expect(scrollToBottom).toHaveTextContent('');
  expect(scrollToBottom.closest('footer')).not.toBeNull();
  expect(scrollToBottom.parentElement).toHaveClass('absolute', 'pointer-events-none');
  await userEvent.click(scrollToBottom);
  head = { ...head, items: [...head.items, message(22)] };
  await refresh(view);
  await screen.findByText(message(22).text!);
  expect(view.viewport().scrollTop).toBe(900);
});

test('list resize still follows arriving media at the bottom and respects manual history scrolling', async () => {
  const resize = observeMessageResize();
  const view = mount();
  await ready(view);
  jest.spyOn(view.viewport(), 'scrollHeight', 'get').mockReturnValue(1400);
  resize();
  expect(view.viewport().scrollTop).toBe(1000);
  scroll(view, 200);
  resize();
  expect(view.viewport().scrollTop).toBe(200);
});

test('collapsing back to the bottom resumes following new messages without an extra click', async () => {
  const resize = observeMessageResize();
  head.items[10] = { ...head.items[10], text: 'Synthetic long message '.repeat(40) };
  const view = mount();
  await ready(view);
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_read_more }),
  );
  resize();
  expect(view.viewport().scrollTop).toBe(800);
  await userEvent.click(screen.getByRole('button', { name: translation.com_ui_show_less }));
  resize();
  expect(screen.queryByRole('button', { name: translation.com_ui_scroll_to_bottom })).toBeNull();
  head = { ...head, items: [...head.items, message(22)] };
  await refresh(view);
  await screen.findByText(message(22).text!);
  expect(view.viewport().scrollTop).toBe(900);
});

test('receiving OFF keeps captured history readable and supports loading earlier messages', async () => {
  const view = mount(chatId, accountId, false);
  await ready(view);
  scroll(view, 200);
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_more_messages }),
  );
  await screen.findByText(message(0).text!);
  expect(view.viewport().querySelectorAll('li[data-message-id]')).toHaveLength(22);
  expect(view.viewport().scrollTop).toBe(1200);
});

test('an older photo merging into the first photo group preserves the saved reading anchor', async () => {
  head.items[0] = { ...head.items[0], senderId: 'synthetic-sender', media: { type: 'image' } };
  older.items[9] = { ...older.items[9], senderId: 'synthetic-sender', media: { type: 'image' } };
  const view = mount(chatId, accountId, false, true);
  await ready(view);
  scroll(view, 20);
  await screen.findByText(message(0).text!);
  const group = view
    .viewport()
    .querySelector<HTMLLIElement>(`li[data-message-id="${message(9).id}"]`);
  expect(JSON.parse(group!.dataset.messageIds!)).toEqual([message(9).id, message(10).id]);
  expect(view.viewport().querySelectorAll('li[data-message-id]')).toHaveLength(21);
  expect(view.viewport().scrollTop).toBe(920);
  expect(group!.getBoundingClientRect().top).toBe(-20);
});

test.each([50, 80])(
  'incoming captures follow when the reader is %ipx from the bottom',
  async (distance) => {
    const view = mount();
    await ready(view);
    scroll(view, 800 - distance);
    head = { ...head, items: [...head.items, message(22)] };
    await refresh(view);
    await screen.findByText(message(22).text!);
    expect(view.viewport().scrollTop).toBe(900);
    expect(screen.queryByRole('button', { name: translation.com_ui_scroll_to_bottom })).toBeNull();
  },
);

test('a reader beyond the near-bottom boundary stays in place on an incoming capture', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 719);
  head = { ...head, items: [...head.items, message(22)] };
  await refresh(view);
  await screen.findByText(message(22).text!);
  expect(view.viewport().scrollTop).toBe(719);
});

test.each([
  { top: 750, expected: 900, unread: false },
  { top: 200, expected: 200, unread: true },
])(
  'same-timestamp arrivals respect a reader at $top even when the final ID stays unchanged',
  async ({ top, expected, unread }) => {
    const view = mount();
    await ready(view);
    scroll(view, top);
    const arrival = {
      ...message(22),
      id: 'same-second-arrival-a',
      timestamp: message(21).timestamp,
    };
    head = { ...head, items: [arrival, ...head.items] };
    await refresh(view);
    await screen.findByText(arrival.text!);
    expect(view.viewport().querySelector('li[data-message-id]:last-child')).toHaveAttribute(
      'data-message-id',
      message(21).id,
    );
    expect(view.viewport().scrollTop).toBe(expected);
    const jump = screen.queryByRole('button', { name: translation.com_ui_whatsapp_new_messages });
    if (unread) expect(jump).toBeInTheDocument();
    else expect(jump).toBeNull();
  },
);

test('equal timestamps use stable binary ID order even when server head order changes', async () => {
  const first = { ...message(21), id: 'A', text: 'Synthetic tie A' };
  const second = { ...message(21), id: 'a', text: 'Synthetic tie a' };
  head = { ...head, items: [...head.items, second, first] };
  const view = mount();
  await screen.findByText(first.text);
  await waitFor(() => expect(view.viewport().scrollTop).toBe(1000));
  const equalTimestampIds = () =>
    Array.from(view.viewport().querySelectorAll<HTMLLIElement>('li[data-message-id]'))
      .slice(-3)
      .map((row) => row.dataset.messageId);
  expect(equalTimestampIds()).toEqual(['A', 'a', message(21).id]);
  scroll(view, 200);
  head = { ...head, items: [...head.items].reverse() };
  await refresh(view);
  await waitFor(() => expect(view.client.isFetching()).toBe(0));
  expect(equalTimestampIds()).toEqual(['A', 'a', message(21).id]);
  expect(view.viewport().scrollTop).toBe(200);
  expect(
    screen.queryByRole('button', { name: translation.com_ui_whatsapp_new_messages }),
  ).toBeNull();
});

test.each([200, 750])(
  'older-page messages sharing the latest timestamp do not signal arrivals at $top',
  async (top) => {
    const view = mount();
    await ready(view);
    scroll(view, top);
    const historical = {
      ...message(21),
      id: 'same-second-older-page',
      text: 'Synthetic historical tie',
    };
    older = { items: [historical, ...older.items], nextCursor: null };
    const anchor = screen.getByText(message(top === 200 ? 12 : 17).text!).closest('li')!;
    const offset = anchor.getBoundingClientRect().top;
    await userEvent.click(
      screen.getByRole('button', { name: translation.com_ui_whatsapp_more_messages }),
    );
    await screen.findByText(historical.text);
    expect(view.viewport().scrollTop).toBe(top + 1000);
    expect(anchor.getBoundingClientRect().top).toBe(offset);
    expect(
      screen.queryByRole('button', { name: translation.com_ui_whatsapp_new_messages }),
    ).toBeNull();
  },
);

test('typing does not append an optimistic message or move the history', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 200);
  const input = screen.getByRole('textbox', { name: translation.com_ui_whatsapp_message });
  await waitFor(() => expect(input).toBeEnabled());
  const post = jest.spyOn(axios, 'post');
  await userEvent.type(input, 'Synthetic unsent draft');
  expect(view.viewport().scrollTop).toBe(200);
  expect(view.viewport().querySelectorAll('li[data-message-id]')).toHaveLength(12);
  expect(post).not.toHaveBeenCalled();
});

test.each([800, 200])(
  'a newly acknowledged outgoing message scrolls fully into view from scrollTop %i',
  async (scrollTop) => {
    const view = mount();
    await ready(view);
    if (scrollTop !== 800) scroll(view, scrollTop);
    const sent = {
      ...message(22),
      id: 'provider-acknowledged-send',
      fromMe: true,
      text: 'Synthetic acknowledged send',
    };
    const { generation } = captureLeafSession(userId);
    act(() => {
      view.client.setQueryData(
        whatsappAcknowledgedMessagesQueryKey(userId, generation, accountId, chatId),
        [sent],
      );
    });

    const row = (await screen.findByText(sent.text!)).closest<HTMLLIElement>('li[data-message-id]');
    expect(row).toHaveAttribute('data-message-id', sent.id);
    expect(view.viewport().scrollTop).toBe(900);
    expect(row!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      view.viewport().getBoundingClientRect().bottom,
    );
  },
);

test('reading older messages preserves position and offers an explicit new-message jump', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 200);
  head = { ...head, items: [...head.items, message(22)] };
  await refresh(view);
  await screen.findByText(message(22).text!);
  expect(view.viewport().scrollTop).toBe(200);
  const jump = screen.getByRole('button', { name: 'New messages · Jump to latest' });
  await userEvent.click(jump);
  expect(view.viewport().scrollTop).toBe(900);
  expect(jump).not.toBeInTheDocument();
});

test('the ordinary jump control works without a new message', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 100);
  await userEvent.click(screen.getByRole('button', { name: translation.com_ui_scroll_to_bottom }));
  expect(view.viewport().scrollTop).toBe(800);
});

test('prepending an older cursor page preserves the visible message and its pixel offset', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 250);
  const anchor = screen.getByText(message(12).text!).closest('li')!;
  const offset = anchor.getBoundingClientRect().top;
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_more_messages }),
  );
  await screen.findByText(message(0).text!);
  expect(view.viewport().scrollTop).toBe(1250);
  expect(anchor.getBoundingClientRect().top).toBe(offset);
  expect(axios.get).toHaveBeenCalledWith(
    expect.stringContaining('cursor=synthetic-older-cursor'),
    expect.anything(),
  );
});

test('connection status refetch does not move history or fabricate a new message', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 200);
  await act(async () => {
    await view.client.refetchQueries({
      predicate: (query) => query.queryKey.includes('connection'),
    });
  });
  expect(view.viewport().scrollTop).toBe(200);
  expect(view.viewport().querySelectorAll('li[data-message-id]')).toHaveLength(12);
  expect(screen.queryByRole('button', { name: 'New messages · Jump to latest' })).toBeNull();
});

test('unchanged message refetch does not force a reader back to the bottom', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 200);
  await refresh(view);
  expect(view.viewport().scrollTop).toBe(200);
  expect(screen.queryByRole('button', { name: 'New messages · Jump to latest' })).toBeNull();
});

test('a pending background message poll does not insert a loading row or move the reader', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 200);
  let finish!: (response: { data: WhatsAppPage<WhatsAppTimelineItem> }) => void;
  const response = new Promise<{ data: WhatsAppPage<WhatsAppTimelineItem> }>((resolve) => {
    finish = resolve;
  });
  jest.mocked(axios.get).mockImplementationOnce(() => response);
  let pending: Promise<void> | undefined;
  act(() => {
    pending = view.client.refetchQueries({
      predicate: (query) => query.queryKey.includes('messages'),
    });
  });
  await waitFor(() =>
    expect(
      view.client
        .getQueriesData(['leaf-whatsapp', userId])
        .some(
          ([key]) =>
            key.includes('messages') && view.client.getQueryState(key)?.fetchStatus === 'fetching',
        ),
    ).toBe(true),
  );
  expect(view.viewport().querySelector('[role="status"]')).toBeNull();
  expect(view.viewport().scrollTop).toBe(200);
  await act(async () => {
    finish({ data: asTimeline(head) });
    await pending;
  });
  expect(view.viewport().scrollTop).toBe(200);
});

test('failed message refresh keeps the reader position and exposes the real failure', async () => {
  const view = mount();
  await ready(view);
  scroll(view, 200);
  const get = jest.mocked(axios.get);
  get.mockRejectedValueOnce(new Error('SYNTHETIC_MESSAGE_HTTP_FAILURE'));
  await refresh(view);
  expect(view.viewport().scrollTop).toBe(200);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_sync_error);
  expect(alert).not.toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(alert).not.toHaveTextContent('SYNTHETIC_MESSAGE_HTTP_FAILURE');
  expect(view.viewport().querySelectorAll('li[data-message-id]')).toHaveLength(12);
  fireEvent.click(screen.getByRole('button', { name: translation.com_ui_whatsapp_retry }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

test.each(['chat', 'account'])(
  'switching %s resets the scroll state at the newest capture',
  async (kind) => {
    const view = mount();
    await ready(view);
    scroll(view, 200);
    const room = kind === 'chat' ? 'synthetic-second-chat@s.whatsapp.net' : chatId;
    head = { items: rows(10, 12, room), nextCursor: null };
    view.switchTo(room, kind === 'account' ? 'synthetic-second-account' : accountId);
    await waitFor(() => expect(view.viewport().scrollTop).toBe(800));
    expect(screen.queryByRole('button', { name: translation.com_ui_scroll_to_bottom })).toBeNull();
  },
);
