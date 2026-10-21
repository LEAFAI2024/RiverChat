import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Chats from './Chats';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
}));
const preferenceEnglish = {
  com_ui_whatsapp_pin_chat: 'Pin chat',
  com_ui_whatsapp_unpin_chat: 'Unpin chat',
  com_ui_whatsapp_filter_unread: 'Unread',
  com_ui_whatsapp_unread_count: '{{count}} unread captured messages',
  com_ui_whatsapp_unread_unknown: 'Unread count unavailable until history is captured',
  com_ui_whatsapp_unread_scope:
    'Unread counts refer to captured messages in this app, not phone-side read receipts.',
  com_ui_whatsapp_no_filtered_chats: 'No chats match this filter.',
};
const at = '2026-10-07T10:00:00.123456Z';
const entry = (id: string, unreadCount: number | null = 7, pinned = false) => ({
  id,
  title: `Source ${id}`,
  lastMessageAt: at,
  mode: null,
  preferences: {
    chatId: id,
    pinned,
    dailySummaryEnabled: false,
    readPosition: null,
    unreadCount,
    unreadScope: 'captured_history',
  },
});
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation: { ...translation, ...preferenceEnglish } } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});
function setup(accountId = 'account/a', select = jest.fn(), filterChanged = jest.fn()) {
  const client = new QueryClient({
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const content = (id: string) => (
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <Chats
          userId="user-A"
          accountId={id}
          selectedId="first"
          select={select}
          filterChanged={filterChanged}
        />
      </I18nextProvider>
    </QueryClientProvider>
  );
  return {
    client,
    ...render(content(accountId)),
    changeAccount: (id: string) => content(id),
    select,
    filterChanged,
  };
}

test('uses real primitives, displays exact unread/unknown, preserves server sections and keeps pin separate from selection/read', async () => {
  const first = entry('first', 12001, true);
  const unknown = entry('unknown', null);
  jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [first, unknown], nextCursor: null } });
  const patch = jest.spyOn(axios, 'patch').mockImplementation(async (_url, body) => ({
    data: { ...first.preferences, ...JSON.parse(body as string) },
  }));
  const { select } = setup();
  await screen.findByText('Source first');
  expect(screen.getByText('12001')).toHaveAttribute('aria-label', '12001 unread captured messages');
  const unreadFilter = screen.getByRole('button', { name: 'Unread' });
  expect(unreadFilter).toHaveAttribute('title', preferenceEnglish.com_ui_whatsapp_unread_scope);
  expect(unreadFilter).toHaveAccessibleDescription(preferenceEnglish.com_ui_whatsapp_unread_scope);
  const scopeHint = screen.getByText(preferenceEnglish.com_ui_whatsapp_unread_scope);
  expect(scopeHint).toHaveClass('sr-only');
  expect(scopeHint.tagName).toBe('SPAN');
  expect(screen.getByText(preferenceEnglish.com_ui_whatsapp_unread_unknown)).toBeInTheDocument();
  const row = screen.getByRole('button', { name: /Source first/ });
  expect(row).toHaveAttribute('aria-pressed', 'true');
  expect(row.querySelector('button')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Unpin chat' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(JSON.parse(patch.mock.calls[0][1] as string)).toEqual({ pinned: false });
  await userEvent.click(
    within(screen.getByText('Source first').closest('li')!).getByRole('button', {
      name: 'Include this chat in daily summaries',
    }),
  );
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(JSON.parse(patch.mock.calls[1][1] as string)).toEqual({ dailySummaryEnabled: true });
  expect(await screen.findByRole('status')).toHaveTextContent('Included in daily summaries.');
  expect(select).not.toHaveBeenCalled();
  await userEvent.click(row);
  expect(select).toHaveBeenCalledWith(first);
  expect(patch).toHaveBeenCalledTimes(2);
});

test('unread filter starts server paging at head; unknown rows are never locally treated as read/unread', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: { items: [entry('first'), entry('unknown', null)], nextCursor: 'old-cursor' },
    })
    .mockResolvedValue({ data: { items: [entry('only-unread')], nextCursor: null } });
  const { filterChanged } = setup();
  await screen.findByText('Source first');
  await userEvent.click(screen.getByRole('button', { name: 'Unread' }));
  await screen.findByText('Source only-unread');
  expect(screen.queryByText('Source unknown')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Unread' })).toHaveAttribute('aria-pressed', 'true');
  const url = new URL(get.mock.calls[1][0] as string, 'http://synthetic.invalid');
  expect(url.searchParams.get('unread')).toBe('true');
  expect(url.searchParams.has('cursor')).toBe(false);
  expect(filterChanged).toHaveBeenCalledTimes(1);
});

test('empty unread filter describes a filtered result without claiming chat history is absent', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { items: [entry('first')], nextCursor: null } })
    .mockResolvedValue({ data: { items: [], nextCursor: null } });
  setup();
  await screen.findByText('Source first');
  await userEvent.click(screen.getByRole('button', { name: 'Unread' }));
  await screen.findByText(preferenceEnglish.com_ui_whatsapp_no_filtered_chats);
  expect(screen.queryByText(translation.com_ui_whatsapp_no_chats)).not.toBeInTheDocument();
});

test('pin provider failure is visible and retains unpinned state; explicit retry uses same action', async () => {
  const row = entry('first');
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [row], nextCursor: null } });
  const patch = jest
    .spyOn(axios, 'patch')
    .mockRejectedValueOnce(new Error('SYNTHETIC_PIN_FAILED'))
    .mockResolvedValue({ data: { ...row.preferences, pinned: true } });
  const { select } = setup();
  await screen.findByText('Source first');
  await userEvent.click(screen.getByRole('button', { name: 'Pin chat' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('SYNTHETIC_PIN_FAILED')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Pin chat' })).toHaveAttribute('aria-pressed', 'false');
  expect(select).not.toHaveBeenCalled();
  const get = jest.spyOn(axios, 'get').mockResolvedValue({
    data: {
      items: [{ ...row, preferences: { ...row.preferences, pinned: true } }],
      nextCursor: null,
    },
  });
  await userEvent.click(screen.getByRole('button', { name: 'Pin chat' }));
  await screen.findByRole('button', { name: 'Unpin chat' });
  expect(patch).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalled();
});

test('list failure retires prior rows, shows error/retry and recovers with actual server data', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(new Error('SYNTHETIC_LIST_FAILED'))
    .mockResolvedValue({ data: { items: [entry('recovered-source')], nextCursor: null } });
  setup();
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('SYNTHETIC_LIST_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByText('Source first')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: translation.com_ui_whatsapp_retry }));
  await screen.findByText('Source recovered-source');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(2);
});

test('loading account switch and logout never expose late old private UI', async () => {
  let finish: (response: {
    data: { items: ReturnType<typeof entry>[]; nextCursor: null };
  }) => void = () => {
    throw new Error('NOT_STARTED');
  };
  const get = jest
    .spyOn(axios, 'get')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ data: { items: [entry('second-account')], nextCursor: null } });
  const { rerender, changeAccount, client } = setup('first-account');
  expect(screen.getByText(translation.com_ui_loading)).toBeInTheDocument();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  rerender(changeAccount('second-account'));
  await screen.findByText('Source second-account');
  await act(async () => {
    finish({ data: { items: [entry('retired-private')], nextCursor: null } });
  });
  expect(screen.queryByText('Source retired-private')).not.toBeInTheDocument();
  act(() => lockActiveLeafSession());
  expect(screen.queryByText('Source second-account')).not.toBeInTheDocument();
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('retired-private');
});
