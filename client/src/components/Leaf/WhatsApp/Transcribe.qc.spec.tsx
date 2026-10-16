import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { setTokenHeader } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InternalAxiosRequestConfig } from 'axios';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import translation from '~/locales/en/translation.json';
import Transcribe from './Transcribe';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const isWhatsAppStt = (url: unknown) => /\/speech\/whatsapp\/[^/]+\/stt$/.test(String(url));
const originalAdapter = axios.defaults.adapter;
const originalAuthorization = axios.defaults.headers.common.Authorization;
type TransportData = Blob | { available: true } | { text: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function installTransport(run: (config: InternalAxiosRequestConfig) => Promise<TransportData>) {
  const calls: InternalAxiosRequestConfig[] = [];
  axios.defaults.adapter = async (config) => {
    calls.push(config);
    if (!String(config.url).endsWith('/media') && !isWhatsAppStt(config.url)) {
      throw new Error(`QC_UNEXPECTED_HTTP: ${config.method} ${config.url}`);
    }
    return { data: await run(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  return calls;
}

function sttCalls(calls: InternalAxiosRequestConfig[]) {
  return calls.filter((call) => isWhatsAppStt(call.url));
}

function submittedAudio(call: InternalAxiosRequestConfig): File {
  expect(call.headers.get('Authorization')).toBe('Bearer qc.transcribe.jwt');
  expect(call.signal).toBeInstanceOf(AbortSignal);
  expect(call.data).toBeInstanceOf(FormData);
  const body: FormData = call.data;
  const audio = body.get('audio');
  if (!(audio instanceof File)) throw new Error('QC_AUDIO_FILE_MISSING');
  return audio;
}

function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') reject(new Error('QC_AUDIO_READ_INVALID'));
      else resolve(reader.result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function Harness({ messageId }: { messageId: string }) {
  const media = useWhatsAppMedia('qc-user', 'qc-account', 'qc-source@g.us', messageId, {
    lazy: true,
  });
  return (
    <section aria-label={messageId}>
      <Transcribe key={media.owner} media={media} accountId="account-A" />
    </section>
  );
}

function mount(messageIds = ['voice-A']) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        {messageIds.map((messageId) => (
          <Harness key={messageId} messageId={messageId} />
        ))}
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  beginLeafSession('qc-user');
  setTokenHeader('qc.transcribe.jwt');
  axios.defaults.adapter = async () => {
    throw new Error('QC_UNEXPECTED_HTTP');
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
  jest.restoreAllMocks();
});

test('simultaneous same-user audio messages use distinct multipart filenames and source bytes', async () => {
  const pending = [deferred<TransportData>(), deferred<TransportData>()];
  let submissions = 0;
  const calls = installTransport(async (config) => {
    if (isWhatsAppStt(config.url)) return pending[submissions++].promise;
    if (config.method === 'post') return { available: true };
    const source = String(config.url).includes('/voice-A/') ? 'SOURCE_AUDIO_A' : 'SOURCE_AUDIO_B';
    return new Blob([source], { type: 'audio/ogg;codecs=opus' });
  });
  mount(['voice-A', 'voice-B']);
  expect(calls).toHaveLength(0);
  act(() => {
    fireEvent.click(within(screen.getByRole('region', { name: 'voice-A' })).getByRole('button'));
    fireEvent.click(within(screen.getByRole('region', { name: 'voice-B' })).getByRole('button'));
  });
  await waitFor(() => expect(sttCalls(calls)).toHaveLength(2));
  const files = sttCalls(calls).map(submittedAudio);
  expect(files[0].name).not.toBe(files[1].name);
  for (const file of files) {
    expect(file.name).toMatch(/^voice-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.ogg$/i);
    expect(file.type).toBe('audio/ogg;codecs=opus');
  }
  expect((await Promise.all(files.map(readText))).sort()).toEqual([
    'SOURCE_AUDIO_A',
    'SOURCE_AUDIO_B',
  ]);
  expect(
    calls
      .filter((call) => call.method === 'get')
      .map((call) => call.url)
      .sort(),
  ).toEqual([
    '/api/auth/leaf/whatsapp/accounts/qc-account/chats/qc-source%40g.us/messages/voice-A/media',
    '/api/auth/leaf/whatsapp/accounts/qc-account/chats/qc-source%40g.us/messages/voice-B/media',
  ]);
  await act(async () => {
    pending[0].resolve({ text: 'TRANSCRIPT_A' });
    pending[1].resolve({ text: 'TRANSCRIPT_B' });
  });
  await screen.findByText('TRANSCRIPT_A');
  await screen.findByText('TRANSCRIPT_B');
  expect(calls.some((call) => String(call.url).includes('/send'))).toBe(false);
});

test.each(['download', 'binary'] as const)(
  'first retry click after failed %s awaits fresh retrieval and transcribes once',
  async (stage) => {
    let failed = false;
    const calls = installTransport(async (config) => {
      if (isWhatsAppStt(config.url)) {
        expect(await readText(submittedAudio(config))).toBe('CURRENT_RETRY_AUDIO');
        return { text: 'RETRIED_TRANSCRIPT' };
      }
      if (!failed && config.method === (stage === 'download' ? 'post' : 'get')) {
        failed = true;
        throw new Error('FIRST_RETRIEVAL_FAILED');
      }
      if (config.method === 'post') return { available: true };
      return new Blob(['CURRENT_RETRY_AUDIO'], { type: 'audio/ogg' });
    });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await screen.findByRole('alert');
    expect(sttCalls(calls)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await screen.findByText('RETRIED_TRANSCRIPT');
    expect(sttCalls(calls)).toHaveLength(1);
    expect(
      calls.filter((call) => call.method === 'post' && String(call.url).endsWith('/media')),
    ).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('FIRST_RETRIEVAL_FAILED')).not.toBeInTheDocument();
  },
);

test.each([false, true])(
  'same-batch double activation dispatches one STT request with cached audio=%s',
  async (cached) => {
    const pending = deferred<TransportData>();
    let initialCompleted = !cached;
    const calls = installTransport(async (config) => {
      if (isWhatsAppStt(config.url)) {
        if (!initialCompleted) {
          initialCompleted = true;
          return { text: 'FIRST_TRANSCRIPT' };
        }
        return pending.promise;
      }
      if (config.method === 'post') return { available: true };
      return new Blob(['SOURCE_AUDIO'], { type: 'audio/ogg' });
    });
    mount();
    if (cached) {
      fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
      await screen.findByText('FIRST_TRANSCRIPT');
    }
    const previousCount = sttCalls(calls).length;
    const button = screen.getByRole('button', { name: 'Transcribe' });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await waitFor(() => expect(sttCalls(calls)).toHaveLength(previousCount + 1));
    expect(calls.filter((call) => call.method === 'get')).toHaveLength(1);
    await act(async () => pending.resolve({ text: 'ONE_TRANSCRIPT' }));
    await screen.findByText('ONE_TRANSCRIPT');
    expect(sttCalls(calls)).toHaveLength(previousCount + 1);
  },
);

test.each([
  { label: 'empty audio', blob: () => new Blob([], { type: 'audio/ogg' }) },
  { label: 'non-audio media', blob: () => new Blob(['IMAGE_BYTES'], { type: 'image/png' }) },
  { label: 'untyped bytes', blob: () => new Blob(['UNTYPED_BYTES']) },
])('retrieval of $label cannot submit STT or fabricate a transcript', async ({ blob }) => {
  const calls = installTransport(async (config) => {
    if (isWhatsAppStt(config.url)) throw new Error('QC_INVALID_AUDIO_SUBMITTED');
    if (config.method === 'post') return { available: true };
    return blob();
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
  await screen.findByRole('alert');
  expect(sttCalls(calls)).toHaveLength(0);
  expect(
    screen.queryByText('AI transcript — check against the original audio'),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Transcribe' })).toBeEnabled();
});

test.each(['download', 'binary', 'stt'] as const)(
  'logout aborts the actual %s request signal and cannot transcribe or display late data',
  async (stage) => {
    const pending = deferred<TransportData>();
    let blocked: InternalAxiosRequestConfig | undefined;
    let aborted = false;
    const calls = installTransport(async (config) => {
      const isSTT = isWhatsAppStt(config.url);
      let currentStage = 'binary';
      if (isSTT) currentStage = 'stt';
      else if (config.method === 'post') currentStage = 'download';
      if (currentStage === stage) {
        blocked = config;
        config.signal?.addEventListener?.('abort', () => {
          aborted = true;
        });
        return pending.promise;
      }
      if (isSTT) throw new Error('QC_STT_AFTER_RETIREMENT');
      if (config.method === 'post') return { available: true };
      return new Blob(['SOURCE_AUDIO'], { type: 'audio/ogg' });
    });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await waitFor(() => expect(blocked).toBeDefined());
    expect(blocked?.signal?.aborted).toBe(false);
    act(() => lockActiveLeafSession());
    expect(blocked?.signal?.aborted).toBe(true);
    expect(aborted).toBe(true);
    let retiredResponse: TransportData = new Blob(['RETIRED_AUDIO'], { type: 'audio/ogg' });
    if (stage === 'stt') retiredResponse = { text: 'RETIRED_PRIVATE_TRANSCRIPT' };
    else if (stage === 'download') retiredResponse = { available: true };
    await act(async () => pending.resolve(retiredResponse));
    expect(screen.queryByText('RETIRED_PRIVATE_TRANSCRIPT')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(sttCalls(calls)).toHaveLength(stage === 'stt' ? 1 : 0);
    expect(calls.some((call) => String(call.url).includes('/send'))).toBe(false);
    for (const client of clients) {
      expect(
        client
          .getQueryCache()
          .getAll()
          .some((query) => query.state.data instanceof Blob),
      ).toBe(false);
    }
  },
);
