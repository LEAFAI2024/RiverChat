import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import DailySummary from './DailySummary';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Switch'),
}));

const initialSettings = {
  enabled: false,
  revision: 0,
  time: '22:00' as const,
  timeZone: 'Asia/Singapore',
  enabledAt: null,
  nextDate: null,
  lastError: null,
};
const savedSummary = {
  date: '2026-10-08',
  timeZone: 'Asia/Singapore',
  state: 'stale' as const,
  text: 'Prepare the vendor quotation and confirm the delivery date.',
  sourceHash: 'summary-hash',
  sourceRefs: [{ chatId: 'selected-chat', messageId: 'message-1', hash: 'message-hash' }],
  citedRefs: [{ chatId: 'selected-chat', messageId: 'message-1' }],
  generatedAt: '2026-10-08T14:00:00Z',
  provenance: {
    kind: 'ai_generated' as const,
    verified: false as const,
    model: 'gpt-4o' as const,
    promptVersion: 'whatsapp-day-v1' as const,
    calls: 1,
    chunks: 1,
    messageCount: 4,
    coverage: 'all_captured_messages_for_local_day' as const,
    mediaUnderstanding: false as const,
  },
};
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  beginLeafSession('user-A');
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/summary-settings')) return { data: initialSettings };
    if (String(url).endsWith('/summaries')) return { data: { items: [], nextCursor: null } };
    throw new Error(`UNEXPECTED_DAILY_SUMMARY_GET:${String(url)}`);
  });
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DailySummary userId="user-A" accountId="personal" />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function accountLocalToday() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: initialSettings.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) throw new Error('ACCOUNT_LOCAL_DATE_INVALID');
  return `${year}-${month}-${day}`;
}

test('summary schedule starts off and clearly scopes generation to opted-in chats', async () => {
  setup();
  const toggle = await screen.findByRole('switch', { name: 'Enable daily summaries' });
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(await screen.findByText('Generate daily at 22:00 (Asia/Singapore).')).toBeInTheDocument();
  expect(
    screen.getByText(
      /Only chats you explicitly include are summarized; each chat is excluded by default/,
    ),
  ).toBeInTheDocument();
});

test('enabling the schedule sends the account-scoped revision and remains opt-in', async () => {
  const patch = jest.spyOn(axios, 'patch').mockResolvedValue({
    data: {
      ...initialSettings,
      enabled: true,
      revision: 1,
      enabledAt: '2026-10-09T02:00:00Z',
      nextDate: '2026-10-09',
    },
  });
  setup();
  await userEvent.click(await screen.findByRole('switch', { name: 'Enable daily summaries' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(JSON.parse(patch.mock.calls[0][1] as string)).toEqual({
    enabled: true,
    expectedRevision: 0,
  });
  expect(await screen.findByRole('switch', { name: 'Enable daily summaries' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});

test('manual generation uses the selected account-local date and shows the empty-source result', async () => {
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
    const input = JSON.parse(body as string) as { date: string };
    return { data: { outcome: 'empty', date: input.date, messageCount: 0 } };
  });
  setup();
  const dateInput = (await screen.findByLabelText('Summary date')) as HTMLInputElement;
  fireEvent.change(dateInput, { target: { value: '2026-10-08' } });
  await userEvent.click(screen.getByRole('button', { name: 'Generate summary' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(JSON.parse(post.mock.calls[0][1] as string)).toEqual({ date: '2026-10-08' });
  expect(await screen.findByRole('status')).toHaveTextContent(
    'No captured messages were found for this date. No summary was generated.',
  );
});

test('invalid account time zone surfaces a settings error instead of silently disabling generation', async () => {
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/summary-settings'))
      return { data: { ...initialSettings, timeZone: 'Not/AZone' } };
    if (String(url).endsWith('/summaries')) return { data: { items: [], nextCursor: null } };
    throw new Error(`UNEXPECTED_DAILY_SUMMARY_GET:${String(url)}`);
  });
  setup();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByLabelText('Summary date')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Generate summary' })).toBeDisabled();
});

test('invalid time zone in a summary payload reports an error without rendering or generating it', async () => {
  const invalidSummary = {
    ...savedSummary,
    date: accountLocalToday(),
    timeZone: 'Not/AZone',
  };
  const post = jest.spyOn(axios, 'post');
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/summary-settings')) return { data: initialSettings };
    if (String(url).endsWith('/summaries'))
      return { data: { items: [invalidSummary], nextCursor: null } };
    throw new Error(`UNEXPECTED_DAILY_SUMMARY_GET:${String(url)}`);
  });
  setup();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText(invalidSummary.text)).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
});

test('invalid time zone in a generated summary reports an error without showing the summary', async () => {
  const invalidSummary = {
    ...savedSummary,
    date: accountLocalToday(),
    timeZone: 'Not/AZone',
  };
  const post = jest.spyOn(axios, 'post').mockResolvedValue({
    data: { outcome: 'generated', summary: invalidSummary },
  });
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/summary-settings')) return { data: initialSettings };
    if (String(url).endsWith('/summaries')) return { data: { items: [], nextCursor: null } };
    throw new Error(`UNEXPECTED_DAILY_SUMMARY_GET:${String(url)}`);
  });
  setup();
  await userEvent.click(await screen.findByRole('button', { name: 'Generate summary' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText(invalidSummary.text)).not.toBeInTheDocument();
});

test('saved summary shows its stale warning and content without presenting it as verified', async () => {
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/summary-settings')) return { data: initialSettings };
    if (String(url).endsWith('/summaries'))
      return { data: { items: [savedSummary], nextCursor: null } };
    throw new Error(`UNEXPECTED_DAILY_SUMMARY_GET:${String(url)}`);
  });
  setup();
  expect(await screen.findByText(savedSummary.text)).toBeInTheDocument();
  expect(
    screen.getByText(
      'Captured messages changed. Generate this summary again before relying on it.',
    ),
  ).toBeInTheDocument();
});
