import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import axios from 'axios';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { setTokenHeader } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InternalAxiosRequestConfig } from 'axios';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import MessageSearch from './MessageSearch';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('~/hooks', () => ({ useMediaQuery: () => false }));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Dialog'),
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const originalAdapter = axios.defaults.adapter;
const originalAuthorization = axios.defaults.headers.common.Authorization;
const newYorkDST =
  new Date(2026, 2, 8, 1, 30).getTimezoneOffset() === 300 &&
  new Date(2026, 2, 8, 3, 30).getTimezoneOffset() === 240;
const message = {
  id: 'qc-original',
  chatId: 'qc-source@g.us',
  timestamp: '2026-03-08T07:30:00Z',
  fromMe: false,
  text: 'QC source message',
};

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MessageSearch
          userId="qc-user"
          accountId="qc-account"
          chatId={message.chatId}
          open
          onOpenChange={jest.fn()}
          onSelect={jest.fn()}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function installTransport() {
  const calls: InternalAxiosRequestConfig[] = [];
  axios.defaults.adapter = async (config) => {
    calls.push(config);
    if (config.method !== 'get' || !String(config.url).includes('/messages?')) {
      throw new Error(`QC_UNEXPECTED_HTTP: ${config.method} ${config.url}`);
    }
    return {
      data: { items: [message], nextCursor: null },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };
  return calls;
}

if (!newYorkDST && process.env.LIBRECHAT_QC_DST_CHILD !== '1') {
  test('runs real local-Date QC probes in an isolated Node process with New York DST', () => {
    // The app augments ProcessEnv with required Vite fields; child processes receive
    // only the real string-valued OS environment, not fabricated Vite values.
    const childEnvironment = Object.fromEntries(
      Object.entries(process.env).filter(([, value]) => typeof value === 'string'),
    ) as NodeJS.ProcessEnv;
    childEnvironment.TZ = 'America/New_York';
    childEnvironment.LIBRECHAT_QC_DST_CHILD = '1';
    const output = execFileSync(
      process.execPath,
      [
        require.resolve('jest/bin/jest'),
        '--config',
        path.resolve(__dirname, '../jest.config.cjs'),
        '--runInBand',
        '--no-cache',
        '--coverage=false',
        '--runTestsByPath',
        __filename,
        '--json',
      ],
      {
        cwd: path.resolve(__dirname, '../../../..'),
        env: childEnvironment,
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      },
    );
    const result: { success: boolean; numPassedTests: number; numPendingTests: number } =
      JSON.parse(output);
    expect(result.success).toBe(true);
    expect(result.numPassedTests).toBe(3);
    expect(result.numPendingTests).toBe(0);
  }, 45000);
} else {
  beforeAll(async () => {
    if (!newYorkDST) throw new Error('QC_REQUIRES_REAL_NEW_YORK_DST');
    await i18n.init({
      lng: 'en',
      resources: { en: { translation } },
      interpolation: { escapeValue: false },
    });
  });

  beforeEach(() => {
    beginLeafSession('qc-user');
    setTokenHeader('qc.search.jwt');
  });

  afterEach(() => {
    cleanup();
    lockActiveLeafSession();
    for (const client of clients) client.clear();
    clients.clear();
    axios.defaults.adapter = originalAdapter;
    if (originalAuthorization === undefined) delete axios.defaults.headers.common.Authorization;
    else axios.defaults.headers.common.Authorization = originalAuthorization;
    jest.restoreAllMocks();
  });

  test.each(['After', 'Before'])(
    'nonexistent local DST %s is rejected without shifting the source time or sending a search',
    async (label) => {
      const calls = installTransport();
      mount();
      await screen.findByText(message.text);
      fireEvent.change(screen.getByLabelText(label), { target: { value: '2026-03-08T02:30' } });
      expect(screen.getByLabelText(label)).toHaveValue('2026-03-08T02:30');
      expect(new Date('2026-03-08T02:30').getHours()).toBe(3);
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      await act(async () => undefined);
      expect(screen.getByRole('alert')).toHaveTextContent('Choose valid dates');
      expect(screen.queryByText(message.text)).not.toBeInTheDocument();
      expect(calls).toHaveLength(1);
    },
  );

  test('valid dates across DST preserve source local fields and their different UTC offsets', async () => {
    const calls = installTransport();
    mount();
    await screen.findByText(message.text);
    fireEvent.change(screen.getByLabelText('After'), { target: { value: '2026-03-08T01:30' } });
    fireEvent.change(screen.getByLabelText('Before'), { target: { value: '2026-03-08T03:30' } });
    expect(calls).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    const params = new URL(String(calls[1].url), 'https://qc.invalid').searchParams;
    expect(params.get('after')).toBe('2026-03-08T06:30:00.000Z');
    expect(params.get('before')).toBe('2026-03-08T07:30:00.000Z');
    const after = new Date(params.get('after')!);
    const before = new Date(params.get('before')!);
    expect([
      after.getFullYear(),
      after.getMonth() + 1,
      after.getDate(),
      after.getHours(),
      after.getMinutes(),
    ]).toEqual([2026, 3, 8, 1, 30]);
    expect([
      before.getFullYear(),
      before.getMonth() + 1,
      before.getDate(),
      before.getHours(),
      before.getMinutes(),
    ]).toEqual([2026, 3, 8, 3, 30]);
    expect(calls[1].headers.get('Authorization')).toBe('Bearer qc.search.jwt');
    expect(calls.every((call) => call.method === 'get')).toBe(true);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
}
