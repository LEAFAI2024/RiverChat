import { StrictMode } from 'react';
import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Media from './Media';

jest.unmock('react-i18next');
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/OriginalDialog'),
}));

const owner = {
  userId: 'user-A',
  accountId: 'personal/a +名',
  chatId: 'room/a@chat?x=1&y=2',
  messageId: 'message/+?#名',
};
const url =
  '/api/auth/leaf/whatsapp/accounts/personal%2Fa%20%2B%E5%90%8D/chats/room%2Fa%40chat%3Fx%3D1%26y%3D2/messages/message%2F%2B%3F%23%E5%90%8D/media';
const clients = new Set<QueryClient>();
const activeUrls = new Map<string, Blob>();
const i18n = i18next.createInstance();
const descriptors = {
  crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto'),
  create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
  revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
};
let serial = 0;

beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

afterAll(() => {
  restore(globalThis, 'crypto', descriptors.crypto);
  restore(URL, 'createObjectURL', descriptors.create);
  restore(URL, 'revokeObjectURL', descriptors.revoke);
});

beforeEach(() => {
  serial = 0;
  beginLeafSession(owner.userId);
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_MEDIA_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_MEDIA_POST'));
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((blob: Blob) => {
      const objectUrl = `blob:http://localhost:3080/audio-media-${++serial}`;
      activeUrls.set(objectUrl, blob);
      return objectUrl;
    }),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: jest.fn((objectUrl: string) => activeUrls.delete(objectUrl)),
  });
});

afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  if (activeUrls.size) throw new Error(`MEDIA_OBJECT_URL_LEAK:${activeUrls.size}`);
});

function restore(target: object, key: string, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}

function binary(type = 'audio/ogg; codecs=opus') {
  return new Blob([new Uint8Array([79, 103, 103, 83])], { type });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function mount(cached?: Blob, shared = false, transcriptionEnabled = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  if (cached)
    client.setQueryData(
      [
        'leaf-whatsapp',
        owner.userId,
        captureLeafSession(owner.userId).generation,
        owner.accountId,
        'media',
        owner.chatId,
        owner.messageId,
        0,
      ],
      cached,
    );
  const tree = (props = owner, shown: [boolean, boolean] = [true, true]) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <StrictMode>
          {(!shared || shown[0]) && (
            <Media
              key="first"
              {...props}
              mediaType="audio"
              transcriptionEnabled={transcriptionEnabled}
            />
          )}
          {shared && shown[1] && (
            <Media
              key="last"
              {...props}
              mediaType="audio"
              transcriptionEnabled={transcriptionEnabled}
            />
          )}
        </StrictMode>
      </QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(tree());
  return {
    ...view,
    client,
    changeOwner: (props: typeof owner) => view.rerender(tree(props)),
    removeView: (index: 0 | 1) =>
      view.rerender(tree(owner, index === 0 ? [false, true] : [true, false])),
  };
}

function provider(blob = binary()) {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: blob });
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { available: true } });
  return { get, post, blob };
}

test('audio displays a compact semantic Play before any binary read or download in StrictMode', async () => {
  const view = mount();
  const play = screen.getByRole('button', { name: 'Play voice message' });
  expect(play).toBeEnabled();
  expect(play).toHaveAttribute('type', 'button');
  expect(play).toHaveClass('size-theme-button-xs', 'shrink-0', 'hover:bg-surface-hover');
  expect(play).not.toHaveClass('border', 'h-9', 'px-3');
  expect(play).toHaveAttribute('title', translation.com_ui_whatsapp_media_play);
  expect(play).not.toHaveTextContent(translation.com_ui_whatsapp_media_play);
  const transcribe = screen.getByRole('button', { name: translation.com_ui_whatsapp_transcribe });
  const row = play.parentElement;
  expect(row).toHaveClass('flex', 'flex-wrap', 'min-w-0', 'items-start', 'gap-1');
  expect(row).toContainElement(transcribe);
  expect(transcribe.parentElement?.parentElement).toHaveClass(
    'min-w-0',
    'max-w-full',
    'flex-1',
    'basis-24',
  );
  expect(play.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  await act(async () => undefined);
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  expect(view.container.querySelector('audio, video, img')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('WhatsApp transcription is hidden unless the selected account opted in', () => {
  mount(undefined, false, false);
  expect(screen.queryByRole('button', { name: translation.com_ui_whatsapp_transcribe })).toBeNull();
});

test.each(['audio/ogg; codecs=opus', 'audio/mpeg', 'audio/mp4', 'audio/wav'])(
  'one Play downloads exact scoped bytes once then plays %s once',
  async (type) => {
    const { get, post, blob } = provider(binary(type));
    const pending = deferred<{ data: { available: true } }>();
    post.mockImplementationOnce(() => pending.promise);
    mount();
    const play = screen.getByRole('button', { name: 'Play voice message' });
    fireEvent.click(play);
    fireEvent.click(play);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(play).toBeDisabled();
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(translation.com_ui_loading);
    expect(post).toHaveBeenCalledWith(url, '{}', {
      headers: { 'Content-Type': 'application/json' },
      signal: expect.any(AbortSignal),
      timeout: 50000,
    });
    await act(async () => pending.resolve({ data: { available: true } }));
    const audio = await screen.findByLabelText('WhatsApp voice message');
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(url, {
      responseType: 'blob',
      signal: expect.any(AbortSignal),
      timeout: 50000,
    });
    expect(get.mock.invocationCallOrder[0]).toBeGreaterThan(post.mock.invocationCallOrder[0]);
    expect(activeUrls.get(audio.getAttribute('src')!)).toBe(blob);
    expect(audio).toHaveAttribute('controls');
    expect(audio).toHaveAttribute('preload', 'none');
    expect(audio).toHaveClass('h-8', 'w-64', 'max-w-full');
    expect(audio).toHaveClass('shrink-0');
    expect(audio.parentElement).toHaveClass('flex', 'flex-wrap', 'min-w-0');
    expect(audio.parentElement).toContainElement(
      screen.getByRole('button', { name: translation.com_ui_whatsapp_transcribe }),
    );
    expect(post.mock.calls.every((call) => call[0] === url)).toBe(true);
    expect(audio).not.toHaveAttribute('autoplay');
    expect(audio).not.toHaveAttribute('loop');
    expect(audio.querySelector('track')).toBeNull();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  },
);

test('already cached scoped audio displays controls without fetching or autoplaying', async () => {
  const blob = binary();
  mount(blob);
  const audio = await screen.findByLabelText('WhatsApp voice message');
  expect(activeUrls.get(audio.getAttribute('src')!)).toBe(blob);
  expect(audio).toHaveAttribute('controls');
  expect(audio).not.toHaveAttribute('autoplay');
  expect(audio).toHaveClass('h-8', 'w-64', 'max-w-full');
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
});

test('explicit transcription shares the scoped download without initiating playback', async () => {
  const { get, post } = provider();
  post.mockImplementation(async (requestUrl: string) => {
    if (requestUrl === url) return { data: { available: true } };
    if (requestUrl.includes('/api/files/speech/whatsapp/') && requestUrl.endsWith('/stt'))
      return { data: { text: 'Verified test text' } };
    throw new Error('UNEXPECTED_TRANSCRIPTION_POST');
  });
  mount();
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  const transcribe = screen.getByRole('button', { name: translation.com_ui_whatsapp_transcribe });
  expect(transcribe).toHaveClass('h-theme-button-xs', 'text-xs');
  await userEvent.click(transcribe);
  const audio = await screen.findByLabelText('WhatsApp voice message');
  await screen.findByText('Verified test text');
  expect(audio.parentElement).toContainElement(screen.getByText('Verified test text'));
  expect(screen.getByText('Verified test text')).toHaveClass('whitespace-pre-wrap', 'break-words');
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(2);
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  expect(audio).toHaveClass('h-8', 'w-64', 'max-w-full');
  expect(audio).toHaveAttribute('controls');
  expect(audio).not.toHaveAttribute('autoplay');
});

test('ordinary parent rerenders preserve active playback without another play or download', async () => {
  const { get, post } = provider();
  const view = mount();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  const audio = await screen.findByLabelText('WhatsApp voice message');
  await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
  const objectUrl = audio.getAttribute('src');
  view.changeOwner({ ...owner });
  view.changeOwner({ ...owner });
  await act(async () => undefined);
  expect(screen.getByLabelText('WhatsApp voice message')).toBe(audio);
  expect(audio).toHaveAttribute('src', objectUrl);
  expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.load).not.toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
});

test.each(['resolved playback', 'pending playback'])(
  'loading state changes preserve %s for the same resource and owner',
  async (playback) => {
    const { get, post, blob } = provider();
    const pendingPlay = deferred<void>();
    if (playback === 'pending playback')
      jest
        .spyOn(HTMLMediaElement.prototype, 'play')
        .mockImplementationOnce(() => pendingPlay.promise);
    const view = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
    const audio = await screen.findByLabelText('WhatsApp voice message');
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
    const objectUrl = audio.getAttribute('src');
    const pendingRead = deferred<{ data: Blob }>();
    get.mockImplementationOnce(() => pendingRead.promise);
    const query = view.client
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey[4] === 'media')!;
    let refreshed!: ReturnType<typeof query.fetch>;
    act(() => {
      refreshed = query.fetch();
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await screen.findByRole('status');
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    await act(async () => {
      pendingRead.resolve({ data: blob });
      await refreshed;
      if (playback === 'pending playback') pendingPlay.resolve();
    });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByLabelText('WhatsApp voice message')).toBe(audio);
    expect(audio).toHaveAttribute('src', objectUrl);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.load).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  },
);

test('rejected playback reports failure and retains explicit native play controls without another download', async () => {
  const { get, post } = provider();
  const play = jest
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockRejectedValueOnce(new DOMException('User gesture required', 'NotAllowedError'));
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  const audio = await screen.findByLabelText('WhatsApp voice message');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_playback_failed,
  );
  expect(audio).toHaveAttribute('controls');
  expect(audio).toHaveAttribute('src');
  expect(play).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
});

test('native controls clear failed playback only after actual playing of the current resource', async () => {
  const { get, post } = provider();
  jest
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockRejectedValueOnce(new DOMException('User gesture required', 'NotAllowedError'));
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  const audio = await screen.findByLabelText('WhatsApp voice message');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_playback_failed,
  );
  fireEvent.play(audio);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  const objectUrl = audio.getAttribute('src')!;
  audio.setAttribute('src', 'blob:http://localhost:3080/retired-resource');
  fireEvent.playing(audio);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  audio.setAttribute('src', objectUrl);
  fireEvent.playing(audio);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(audio).toHaveAttribute('controls');
  expect(audio).toHaveAttribute('src', objectUrl);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
});

test.each(
  ([0, 1] as const).flatMap((initiator) =>
    ['late response', 'transport cancellation'].map((completion) => ({ initiator, completion })),
  ),
)(
  'removing explicit Play initiator $initiator aborts its shared-key GET: $completion',
  async ({ initiator, completion }) => {
    const { get, post } = provider();
    const pendingDownload = deferred<{ data: { available: true } }>();
    post.mockImplementationOnce(() => pendingDownload.promise);
    const pending = deferred<{ data: Blob }>();
    get.mockImplementationOnce(() => pending.promise);
    const view = mount(undefined, true);
    expect(screen.getAllByRole('button', { name: 'Play voice message' })).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button', { name: 'Play voice message' })[initiator]);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(get).not.toHaveBeenCalled();
    view.changeOwner({ ...owner });
    await act(async () => pendingDownload.resolve({ data: { available: true } }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const query = view.client.getQueryCache().getAll()[0];
    expect(query.getObserversCount()).toBe(2);
    const signal = get.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.removeView(initiator);
    expect(query.getObserversCount()).toBe(1);
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      if (completion === 'late response') pending.resolve({ data: binary() });
      else pending.reject(new CanceledError('Initiating view unmounted'));
    });
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('WhatsApp voice message')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByLabelText('WhatsApp voice message');
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(2);
  },
);

test('failed download reports its real code and Retry initiates a fresh download and playback', async () => {
  const { get, post } = provider();
  post.mockRejectedValueOnce(
    new AxiosError('Provider failed', 'ERR_BAD_RESPONSE', undefined, undefined, {
      data: { success: false, error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED', write_allowed: false },
      status: 503,
      statusText: 'Unavailable',
      headers: new AxiosHeaders(),
      config: { headers: new AxiosHeaders(), url },
    }),
  );
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(retry).toHaveAttribute('title', translation.com_ui_whatsapp_retry);
  expect(retry).toHaveClass('size-theme-button-xs');
  expect(screen.getByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expect(screen.getByText('WHATSAPP_MEDIA_PROVIDER_FAILED')).toBeInTheDocument();
  expect(get).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  await userEvent.click(retry);
  await screen.findByLabelText('WhatsApp voice message');
  await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each(['read failure', 'empty bytes', 'wrong media type', 'invalid download response'])(
  '%s fails closed and permits an explicit fresh retry',
  async (failure) => {
    const { get, post } = provider();
    if (failure === 'read failure') get.mockRejectedValueOnce(new Error('MEDIA_READ_FAILED'));
    if (failure === 'empty bytes')
      get.mockResolvedValueOnce({ data: new Blob([], { type: 'audio/ogg' }) });
    if (failure === 'wrong media type') get.mockResolvedValueOnce({ data: binary('image/png') });
    if (failure === 'invalid download response')
      post.mockResolvedValueOnce({ data: { available: false } });
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      translation.com_ui_whatsapp_media_unavailable,
    );
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    await userEvent.click(retry);
    await screen.findByLabelText('WhatsApp voice message');
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledTimes(2);
  },
);

const retirements = ['user', 'account', 'chat', 'message', 'session', 'logout', 'unmount'] as const;
type Retirement = (typeof retirements)[number];

function retire(view: ReturnType<typeof mount>, retirement: Retirement) {
  if (retirement === 'unmount') view.unmount();
  else if (retirement === 'logout') act(() => lockActiveLeafSession());
  else if (retirement === 'session') act(() => beginLeafSession(owner.userId));
  else if (retirement === 'user') {
    act(() => beginLeafSession('user-B'));
    view.changeOwner({ ...owner, userId: 'user-B' });
  } else {
    const key = `${retirement}Id` as 'accountId' | 'chatId' | 'messageId';
    view.changeOwner({ ...owner, [key]: `different-${retirement}` });
  }
}

test.each(retirements)(
  '%s cancels a pending POST and ignores its late response',
  async (retirement) => {
    const { get, post } = provider();
    const pending = deferred<{ data: { available: true } }>();
    post.mockImplementationOnce(() => pending.promise);
    const view = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const signal = post.mock.calls[0][2]?.signal;
    expect(signal?.aborted).toBe(false);
    retire(view, retirement);
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: { available: true } }));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(get).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('WhatsApp voice message')).toBeNull();
  },
);

test.each(retirements)(
  '%s cancels a pending GET and never plays late bytes',
  async (retirement) => {
    const { get, post } = provider();
    const pending = deferred<{ data: Blob }>();
    get.mockImplementationOnce(() => pending.promise);
    const view = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const signal = get.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    retire(view, retirement);
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: binary() }));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('WhatsApp voice message')).toBeNull();
  },
);

test.each(retirements)('%s pauses loaded audio and releases its object URL', async (retirement) => {
  provider();
  const view = mount();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  const audio = await screen.findByLabelText('WhatsApp voice message');
  await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
  const objectUrl = audio.getAttribute('src');
  retire(view, retirement);
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
  expect(audio).not.toHaveAttribute('src');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(objectUrl);
  expect(activeUrls.size).toBe(0);
  expect(screen.queryByLabelText('WhatsApp voice message')).toBeNull();
});

test.each(['resolve', 'reject'])(
  'a retired play promise that later %ss cannot restart audio or report into another owner',
  async (completion) => {
    provider();
    const pending = deferred<void>();
    const play = jest
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementationOnce(() => pending.promise);
    const view = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
    await screen.findByLabelText('WhatsApp voice message');
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    view.changeOwner({ ...owner, messageId: 'different-message' });
    const pauses = jest.mocked(HTMLMediaElement.prototype.pause).mock.calls.length;
    await act(async () => {
      if (completion === 'resolve') pending.resolve();
      else pending.reject(new Error('PLAY_RETIRED'));
    });
    expect(jest.mocked(HTMLMediaElement.prototype.pause).mock.calls.length).toBeGreaterThan(pauses);
    expect(play).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Play voice message' })).toBeEnabled();
  },
);

test('switch away and back retires the old click even when its POST finishes last', async () => {
  const { get, post } = provider();
  const pending = deferred<{ data: { available: true } }>();
  post.mockImplementationOnce(() => pending.promise);
  const view = mount();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  view.changeOwner({ ...owner, chatId: 'different-chat' });
  view.changeOwner(owner);
  await act(async () => pending.resolve({ data: { available: true } }));
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  expect(get).not.toHaveBeenCalled();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Play voice message' }));
  await screen.findByLabelText('WhatsApp voice message');
  await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(1);
});
