import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import DailySummary from './DailySummary';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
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

test('company schedule is read-only and never sends a policy mutation', async () => {
  const patch = jest.spyOn(axios, 'patch');
  const post = jest.spyOn(axios, 'post');
  setup();
  expect(await screen.findByText('Generate daily at 22:00 (Asia/Singapore).')).toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Generate summary' })).not.toBeInTheDocument();
  expect(patch).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('invalid account time zone surfaces a settings error', async () => {
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/summary-settings'))
      return { data: { ...initialSettings, timeZone: 'Not/AZone' } };
    if (String(url).endsWith('/summaries')) return { data: { items: [], nextCursor: null } };
    throw new Error(`UNEXPECTED_DAILY_SUMMARY_GET:${String(url)}`);
  });
  setup();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
});

test('invalid time zone in a summary payload reports an error without rendering or generating it', async () => {
  const invalidSummary = {
    ...savedSummary,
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
      'Captured messages changed. Check the original messages before relying on this summary.',
    ),
  ).toBeInTheDocument();
});
