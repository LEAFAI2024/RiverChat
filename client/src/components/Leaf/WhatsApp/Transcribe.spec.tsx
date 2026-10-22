import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
function Harness() {
  const media = useWhatsAppMedia('user-A', 'account-A', 'source@g.us', 'voice-original', {
    lazy: true,
  });
  return <Transcribe key={media.owner} media={media} accountId="account-A" />;
}
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Harness />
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
  beginLeafSession('user-A');
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});
function provider(text = 'Actual provider transcript') {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: new Blob(['Opus source'], { type: 'audio/ogg;codecs=opus' }) });
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url) => ({
    data: isWhatsAppStt(url) ? { text } : { available: true },
  }));
  return { get, post };
}
test('explicit transcription retrieves scoped original then sends actual audio to existing speech service', async () => {
  const { get, post } = provider();
  mount();
  await act(async () => undefined);
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
  await screen.findByText('Actual provider transcript');
  expect(get.mock.calls[0][0]).toContain(
    '/accounts/account-A/chats/source%40g.us/messages/voice-original/media',
  );
  const stt = post.mock.calls.find(([url]) => isWhatsAppStt(url));
  expect(stt).toBeDefined();
  expect(stt![0]).toContain('/api/files/speech/whatsapp/account-A/stt');
  expect(stt![1]).toBeInstanceOf(FormData);
  expect((stt![1] as FormData).get('audio')).toBeInstanceOf(File);
  expect((stt![1] as FormData).get('audio')).toHaveProperty('type', 'audio/ogg;codecs=opus');
  expect(screen.getByText('AI transcript — check against the original audio')).toBeInTheDocument();
  expect(post.mock.calls.some(([url]) => String(url).includes('/send'))).toBe(false);
});
test('empty or fabricated-success response is a visible failure, not a transcript', async () => {
  provider('');
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
  await screen.findByRole('alert');
  expect(
    screen.queryByText('AI transcript — check against the original audio'),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Transcribe' })).toBeEnabled();
});
test('media retrieval failure never calls speech service and remains retryable', async () => {
  const { post } = provider();
  post.mockRejectedValue(new Error('WHATSAPP_SOURCE_UNAVAILABLE'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
  await screen.findByRole('alert');
  expect(post.mock.calls.some(([url]) => isWhatsAppStt(url))).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_transcribe_failed);
  expect(screen.queryByText('WHATSAPP_SOURCE_UNAVAILABLE')).not.toBeInTheDocument();
});
test('logout aborts transcription and prevents late transcript rendering', async () => {
  const { post } = provider();
  let resolve!: (value: { data: { text: string } }) => void;
  post.mockImplementation(async (url) => {
    if (!isWhatsAppStt(url)) return { data: { available: true } };
    return new Promise((complete) => {
      resolve = complete;
    });
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
  await waitFor(() => expect(resolve).toBeDefined());
  const stt = post.mock.calls.find(([url]) => isWhatsAppStt(url))!;
  const signal = stt[2]?.signal;
  act(() => lockActiveLeafSession());
  expect(signal?.aborted).toBe(true);
  await act(async () => resolve({ data: { text: 'Late private transcript' } }));
  expect(screen.queryByText('Late private transcript')).not.toBeInTheDocument();
});
