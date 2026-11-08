import { StrictMode } from 'react';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Media from './Media';

jest.unmock('react-i18next');
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('~/hooks', () => ({
  useMediaQuery: jest.requireActual('../../../../../packages/client/src/hooks/useMediaQuery')
    .default,
}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Dialog'),
}));

const owner = {
  userId: 'user-A',
  accountId: 'personal/a',
  chatId: 'room/a@chat',
  messageId: 'message/a',
};
const accountUrl = '/api/auth/leaf/whatsapp/accounts/personal%2Fa';
const connectionUrl = `${accountUrl}/connection`;
const mediaUrl = `${accountUrl}/chats/room%2Fa%40chat/messages/message%2Fa/media`;
const secondUrl = `${accountUrl}/chats/room%2Fa%40chat/messages/message%2Fb/media`;
const connected = {
  connection: {
    accountId: 'personal/a',
    phase: 'connected',
    desiredRunning: true,
    verifiedConnected: true,
  },
};
const clients = new Set<QueryClient>();
const observers = new Set<VisibilityObserver>();
const activeUrls = new Map<string, Blob>();
const i18n = i18next.createInstance();
const descriptors = {
  crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto'),
  observer: Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver'),
  text: Object.getOwnPropertyDescriptor(Blob.prototype, 'text'),
  create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
  revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
};
let serial = 0;

class VisibilityObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '0px';
  readonly thresholds = [0];
  readonly targets = new Set<Element>();

  constructor(private readonly callback: IntersectionObserverCallback) {
    observers.add(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }

  unobserve(target: Element) {
    this.targets.delete(target);
  }

  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  visibility(isIntersecting: boolean) {
    this.callback(
      Array.from(this.targets, (target) => ({
        target,
        isIntersecting,
        intersectionRatio: isIntersecting ? 1 : 0,
        time: performance.now(),
        boundingClientRect: target.getBoundingClientRect(),
        intersectionRect: target.getBoundingClientRect(),
        rootBounds: null,
      })),
      this,
    );
  }
}

beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  if (!descriptors.text) {
    Object.defineProperty(Blob.prototype, 'text', {
      configurable: true,
      value: function (this: Blob): Promise<string> {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result !== 'string') reject(new Error('BLOB_TEXT_READ_FAILED'));
            else resolve(reader.result);
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsText(this);
        });
      },
    });
  }
});

afterAll(() => {
  restore(globalThis, 'crypto', descriptors.crypto);
  restore(globalThis, 'IntersectionObserver', descriptors.observer);
  restore(Blob.prototype, 'text', descriptors.text);
  restore(URL, 'createObjectURL', descriptors.create);
  restore(URL, 'revokeObjectURL', descriptors.revoke);
});

beforeEach(() => {
  serial = 0;
  beginLeafSession(owner.userId);
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_MEDIA_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_MEDIA_POST'));
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: VisibilityObserver,
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((blob: Blob) => {
      if (!(blob instanceof Blob)) throw new Error('OBJECT_URL_REQUIRES_BLOB');
      const url = `blob:http://localhost:3080/auto-media-${++serial}`;
      activeUrls.set(url, blob);
      return url;
    }),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: jest.fn((url: string) => activeUrls.delete(url)),
  });
});

afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
  if (activeUrls.size) throw new Error(`MEDIA_OBJECT_URL_LEAK:${activeUrls.size}`);
  if (observers.size) throw new Error(`MEDIA_OBSERVER_LEAK:${observers.size}`);
});

function restore(target: object, key: string, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}

function mount(props: Partial<ComponentProps<typeof Media>> = {}, strict = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (second = false) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <StrictMode>
          <Media {...owner} mediaType="image" {...props} />
          {second && <Media {...owner} messageId="message/b" mediaType="image" />}
        </StrictMode>
      </QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(
    strict ? (
      tree()
    ) : (
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <Media {...owner} mediaType="image" {...props} />
        </QueryClientProvider>
      </I18nextProvider>
    ),
  );
  return { ...view, client, showSecond: (show: boolean) => view.rerender(tree(show)) };
}

function visibility(visible: boolean, index?: number) {
  act(() => {
    if (index !== undefined) {
      const observer = Array.from(observers)[index];
      if (!observer) throw new Error('MEDIA_OBSERVER_MISSING');
      observer.visibility(visible);
      return;
    }
    for (const observer of observers) observer.visibility(visible);
  });
}

function missing(url = mediaUrl, code = 'WHATSAPP_MEDIA_NOT_DOWNLOADED', status = 503) {
  const config = { headers: new AxiosHeaders(), url, responseType: 'blob' as const };
  return new AxiosError<Blob>('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
    data: new Blob(
      [
        JSON.stringify({
          success: false,
          error_code: code,
          write_allowed: false,
        }),
      ],
      { type: 'application/json' },
    ),
    status,
    statusText: 'Service Unavailable',
    headers: new AxiosHeaders(),
    config,
  });
}

function binary(type = 'image/png') {
  return new Blob([new Uint8Array([0, 137, 80, 78, 71, 255])], { type });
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

function provider(blob: Blob) {
  const available = new Set<string>();
  const get = jest.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url === connectionUrl) return { data: connected };
    if (![mediaUrl, secondUrl].includes(url)) throw new Error(`UNEXPECTED_GET:${url}`);
    if (!available.has(url)) throw missing(url);
    return { data: blob };
  });
  const post = jest.mocked(axios.post).mockImplementation(async (url: string) => {
    if (![mediaUrl, secondUrl].includes(url)) throw new Error(`UNEXPECTED_POST:${url}`);
    available.add(url);
    return { data: { available: true } };
  });
  return { get, post, available };
}

async function settle() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
  });
}

test.each(['image', 'video'])(
  '%s stays offscreen without any GET, POST or browser save',
  async (mediaType) => {
    mount({ mediaType }, true);
    expect(observers.size).toBe(1);
    visibility(false);
    await settle();
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  },
);

test('visible missing image automatically retrieves real bytes exactly once in StrictMode', async () => {
  const blob = binary();
  const { get, post } = provider(blob);
  const { unmount } = mount({}, true);
  visibility(true);
  const image = await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(activeUrls.get(image.getAttribute('src')!)).toBe(blob);
  expect(image).toHaveAttribute('loading', 'lazy');
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl, mediaUrl]);
  expect(get).toHaveBeenNthCalledWith(1, mediaUrl, {
    responseType: 'blob',
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(mediaUrl, '{}', {
    headers: { 'Content-Type': 'application/json' },
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  visibility(false);
  visibility(true);
  await settle();
  expect(post).toHaveBeenCalledTimes(1);
  expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(1);
  expect(get.mock.calls.slice(3).every(([url]) => url === mediaUrl)).toBe(true);
  expect(screen.queryByRole('button', { name: 'Download attachment' })).toBeNull();
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(image.getAttribute('src'));
});

test('an image already in the viewport previews without waiting for an observer callback', async () => {
  const blob = binary();
  const { get, post } = provider(blob);
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 10,
    top: 10,
    left: 10,
    right: 320,
    bottom: 210,
    width: 310,
    height: 200,
    toJSON: () => ({}),
  });
  mount({}, true);
  const image = await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(activeUrls.get(image.getAttribute('src')!)).toBe(blob);
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl, mediaUrl]);
  expect(post).toHaveBeenCalledTimes(1);
});

test('visible cached image displays its GET Blob without a connection check or POST', async () => {
  const blob = binary();
  const { get, post, available } = provider(blob);
  available.add(mediaUrl);
  mount({}, true);
  visibility(true);
  const image = await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(activeUrls.get(image.getAttribute('src')!)).toBe(blob);
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl]);
  expect(post).not.toHaveBeenCalled();
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test('clicking an automatically displayed thumbnail opens the real dialog without saving', async () => {
  const blob = binary();
  const { get, post } = provider(blob);
  mount({}, true);
  visibility(true);
  const thumbnail = await screen.findByRole('img', { name: 'WhatsApp image' });
  const src = thumbnail.getAttribute('src');
  await userEvent.click(thumbnail);
  const dialog = await screen.findByRole('dialog', { name: 'WhatsApp image' });
  const enlarged = within(dialog).getByRole('img', { name: 'WhatsApp image' });
  expect(enlarged).toHaveAttribute('src', src);
  expect(activeUrls.get(enlarged.getAttribute('src')!)).toBe(blob);
  expect(within(dialog).getByRole('link', { name: 'Download attachment' })).toBeInTheDocument();
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(1);
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl, mediaUrl]);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test('visible missing video automatically displays metadata with controls and no autoplay', async () => {
  const blob = binary('video/mp4');
  const { get, post } = provider(blob);
  mount({ mediaType: 'video' }, true);
  visibility(true);
  const video = await screen.findByLabelText('WhatsApp video');
  expect(video.tagName).toBe('VIDEO');
  expect(video).toHaveAttribute('controls');
  expect(video).toHaveAttribute('preload', 'metadata');
  expect(video).not.toHaveAttribute('autoplay');
  expect((video as HTMLVideoElement).autoplay).toBe(false);
  expect(activeUrls.get(video.getAttribute('src')!)).toBe(blob);
  expect(post).toHaveBeenCalledTimes(1);
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl, mediaUrl]);
  expect(screen.queryByRole('button', { name: 'Download attachment' })).toBeNull();
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test('visible missing PDF automatically previews, then offers a compact explicit download', async () => {
  const blob = binary('application/pdf');
  const { get, post } = provider(blob);
  mount(
    { document: { type: 'document', filename: 'Quotation.pdf', mimeType: 'application/pdf' } },
    true,
  );
  expect(observers.size).toBe(1);
  expect(get).not.toHaveBeenCalled();
  visibility(true);
  const preview = await screen.findByRole('button', { name: 'Open PDF' });
  const thumbnail = document.querySelector('iframe[title="PDF preview"]');
  expect(thumbnail).toHaveClass('h-full', 'w-full');
  expect(thumbnail?.parentElement).toHaveClass('h-32', 'w-64');
  expect(screen.queryByRole('button', { name: 'Preview attachment' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Download attachment' })).toHaveAttribute(
    'download',
    'Quotation.pdf',
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl, mediaUrl]);
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  await userEvent.click(preview);
  const dialog = await screen.findByRole('dialog', { name: 'Quotation.pdf' });
  expect(dialog.querySelector('iframe[title="PDF preview"]')).toBeInTheDocument();
  expect(within(dialog).getByRole('link', { name: 'Download attachment' })).toHaveAttribute(
    'download',
    'Quotation.pdf',
  );
});

test('visible cached PDF preview does not post or automatically save', async () => {
  const { get, post, available } = provider(binary('application/pdf'));
  available.add(mediaUrl);
  mount(
    { document: { type: 'document', filename: 'Quotation.pdf', mimeType: 'application/pdf' } },
    true,
  );
  visibility(true);
  await screen.findByRole('button', { name: 'Open PDF' });
  await settle();
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl]);
  expect(post).not.toHaveBeenCalled();
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test.each([
  {
    mimeType: 'application/octet-stream',
    filename: 'Leaf_IM.pem',
    text: '## PEM attachment\n\nThis text is **previewed** in the conversation.',
    heading: 'PEM attachment',
  },
  {
    mimeType: 'application/x-putty-private-key',
    filename: 'Leaf_IM.ppk',
    text: '## PuTTY attachment\n\nThis text is **previewed** in the conversation.',
    heading: 'PuTTY attachment',
  },
  {
    mimeType: 'text/markdown',
    filename: 'Readme.md',
    text: '## Markdown attachment\n\nThis text is **previewed** in the conversation.',
    heading: 'Markdown attachment',
  },
])(
  'visible $filename text attachment opens only after clicking its filename',
  async ({ mimeType, filename, text, heading }) => {
    const blob = new Blob([text], { type: mimeType });
    const { get, post } = provider(blob);
    const { container } = mount({ document: { type: 'document', filename, mimeType } }, true);
    expect(get).not.toHaveBeenCalled();
    expect(screen.queryByText(text)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: filename }));
    if (filename.endsWith('.md')) {
      expect(await screen.findByRole('heading', { name: heading })).toBeVisible();
    } else {
      await waitFor(() => expect(container.querySelector('pre')?.textContent).toBe(text));
    }
    expect(screen.getByRole('button', { name: 'Open text attachment' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download attachment' })).toHaveAttribute(
      'download',
      filename,
    );
    expect(get.mock.calls.map(([url]) => url)).toEqual(
      expect.arrayContaining([mediaUrl, connectionUrl]),
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  },
);

test('visible image sent as a document automatically displays a thumbnail', async () => {
  const blob = binary();
  const { get, post } = provider(blob);
  mount(
    { document: { type: 'document', filename: 'Site-photo.jpg', mimeType: 'image/jpeg' } },
    true,
  );
  visibility(true);
  const thumbnail = await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(thumbnail).toBeVisible();
  expect(screen.getByText('Site-photo.jpg')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Preview attachment' })).toBeNull();
  expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl, mediaUrl]);
  expect(post).toHaveBeenCalledTimes(1);
  await userEvent.click(thumbnail);
  const dialog = await screen.findByRole('dialog', { name: 'WhatsApp image' });
  expect(within(dialog).getByRole('link', { name: 'Download attachment' })).toHaveAttribute(
    'download',
    'Site-photo.jpg',
  );
});

test.each([
  { filename: 'picture.png', blobType: 'image/png', role: 'img', name: 'WhatsApp image' },
  { filename: 'report.pdf', blobType: 'application/pdf', role: 'button', name: 'Open PDF' },
])(
  '$filename still previews when the declared MIME is text/plain',
  async ({ filename, blobType, role, name }) => {
    provider(binary(blobType));
    mount({ document: { type: 'document', filename, mimeType: 'text/plain' } }, true);
    visibility(true);
    expect(await screen.findByRole(role, { name })).toBeVisible();
    expect(screen.queryByRole('button', { name: filename })).not.toBeInTheDocument();
  },
);

test('automatic POST failure reconciles cached reads finitely without repeating POST', async () => {
  jest.useFakeTimers();
  const { get, post } = provider(binary());
  const config = { headers: new AxiosHeaders(), url: mediaUrl };
  post.mockRejectedValue(
    new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
      data: { success: false, error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED', write_allowed: false },
      status: 503,
      statusText: 'Service Unavailable',
      headers: new AxiosHeaders(),
      config,
    }),
  );
  mount({}, true);
  visibility(true);
  await screen.findByText(translation.com_ui_whatsapp_media_unavailable);
  expect(screen.queryByText('WHATSAPP_MEDIA_PROVIDER_FAILED')).toBeNull();
  expect(screen.getByRole('alert')).toBeVisible();
  visibility(false);
  visibility(true);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  const requests = get.mock.calls.length;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(30000);
  });
  expect(screen.getByText(translation.com_ui_whatsapp_media_unavailable)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toBeVisible();
  expect(post).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(requests + 3);
  expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(1);
  expect(screen.queryByRole('img')).toBeNull();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test('a later completed cache download restores the image without another provider POST', async () => {
  jest.useFakeTimers();
  const blob = binary();
  const { post, available } = provider(blob);
  const config = { headers: new AxiosHeaders(), url: mediaUrl };
  post.mockRejectedValue(
    new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
      data: { success: false, error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED', write_allowed: false },
      status: 503,
      statusText: 'Service Unavailable',
      headers: new AxiosHeaders(),
      config,
    }),
  );
  mount({}, true);
  visibility(true);
  await screen.findByText(translation.com_ui_whatsapp_media_unavailable);
  available.add(mediaUrl);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1100);
  });
  const image = await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(activeUrls.get(image.getAttribute('src')!)).toBe(blob);
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each(['removed', 'unmounted'])(
  'cache reconciliation stops when the message is %s',
  async (state) => {
    jest.useFakeTimers();
    const { get, post } = provider(binary());
    const config = { headers: new AxiosHeaders(), url: mediaUrl };
    post.mockRejectedValue(
      new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
        data: {
          success: false,
          error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED',
          write_allowed: false,
        },
        status: 503,
        statusText: 'Service Unavailable',
        headers: new AxiosHeaders(),
        config,
      }),
    );
    const { unmount } = mount({}, true);
    visibility(true);
    await screen.findByText(translation.com_ui_whatsapp_media_unavailable);
    const reads = get.mock.calls.length;
    if (state === 'unmounted') unmount();
    else get.mockRejectedValue(missing(mediaUrl, 'WHATSAPP_MESSAGE_NOT_FOUND', 404));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30000);
    });
    expect(get).toHaveBeenCalledTimes(reads + (state === 'removed' ? 1 : 0));
    expect(post).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  },
);

test('timed-out media GET has a finite deadline and exposes retry instead of loading forever', async () => {
  const { get, post } = provider(binary());
  const config = { headers: new AxiosHeaders(), url: mediaUrl, responseType: 'blob' as const };
  get.mockRejectedValueOnce(
    new AxiosError<Blob>('timeout of 50000ms exceeded', 'ECONNABORTED', config),
  );
  mount({}, true);
  visibility(true);
  await screen.findByRole('button', { name: 'Retry' });
  expect(get).toHaveBeenNthCalledWith(1, mediaUrl, {
    responseType: 'blob',
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  expect(screen.queryByText(translation.com_ui_loading)).toBeNull();
  expect(screen.getByRole('alert')).toBeVisible();
  expect(post).not.toHaveBeenCalled();
});

test('timed-out automatic media POST has a finite deadline and exposes retry', async () => {
  const { get, post } = provider(binary());
  const config = { headers: new AxiosHeaders(), url: mediaUrl };
  post.mockRejectedValueOnce(new AxiosError('timeout of 50000ms exceeded', 'ECONNABORTED', config));
  mount({}, true);
  visibility(true);
  await screen.findByText(translation.com_ui_whatsapp_media_unavailable);
  expect(screen.queryByText('timeout of 50000ms exceeded')).toBeNull();
  await screen.findByRole('button', { name: 'Download attachment' });
  expect(post).toHaveBeenCalledWith(mediaUrl, '{}', {
    headers: { 'Content-Type': 'application/json' },
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  expect(screen.queryByText(translation.com_ui_loading)).toBeNull();
  expect(screen.getByRole('alert')).toBeVisible();
  expect(get.mock.calls[0][1]).toMatchObject({ timeout: 50_000 });
});

test('same-account visible images serialize retrieval through the verified Blob refresh', async () => {
  const blob = binary();
  const { get, post, available } = provider(blob);
  const pending = deferred<{ data: { available: true } }>();
  post.mockImplementationOnce(() => pending.promise);
  const view = mount({}, true);
  visibility(true);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  view.showSecond(true);
  visibility(true);
  await waitFor(() => expect(view.client.isMutating()).toBe(2));
  expect(post.mock.calls.map(([url]) => url)).toEqual([mediaUrl]);
  expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(1);
  available.add(mediaUrl);
  await act(async () => pending.resolve({ data: { available: true } }));
  await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
  expect(post.mock.calls.map(([url]) => url)).toEqual([mediaUrl, secondUrl]);
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    mediaUrl,
    connectionUrl,
    secondUrl,
    mediaUrl,
    connectionUrl,
    secondUrl,
  ]);
  expect(Array.from(activeUrls.values())).toEqual([blob, blob]);
});

test.each(['logout', 'unmount'])(
  '%s retires a queued image before its connection GET or POST',
  async (retirement) => {
    const { get, post, available } = provider(binary());
    const pending = deferred<{ data: { available: true } }>();
    post.mockImplementationOnce(() => pending.promise);
    const view = mount({}, true);
    visibility(true);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    view.showSecond(true);
    visibility(true);
    await waitFor(() => expect(view.client.isMutating()).toBe(2));
    if (retirement === 'logout') act(() => lockActiveLeafSession());
    else view.showSecond(false);
    available.add(mediaUrl);
    await act(async () => pending.resolve({ data: { available: true } }));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(post.mock.calls.map(([url]) => url)).toEqual([mediaUrl]);
    expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(1);
    expect(get.mock.calls.filter(([url]) => url === secondUrl)).toHaveLength(1);
    if (retirement === 'logout') {
      expect(screen.queryByRole('img')).toBeNull();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(get.mock.calls.filter(([url]) => url === mediaUrl)).toHaveLength(1);
    } else {
      await screen.findByRole('img', { name: 'WhatsApp image' });
      expect(screen.getAllByRole('img')).toHaveLength(1);
    }
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  },
);

test('queued offscreen image skips dispatch and resumes automatically when it reenters', async () => {
  const { get, post, available } = provider(binary());
  const pending = deferred<{ data: { available: true } }>();
  post.mockImplementationOnce(() => pending.promise);
  const view = mount({}, true);
  visibility(true);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  view.showSecond(true);
  visibility(true, 1);
  await waitFor(() => expect(view.client.isMutating()).toBe(2));
  visibility(false, 1);
  available.add(mediaUrl);
  await act(async () => pending.resolve({ data: { available: true } }));
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  expect(post.mock.calls.map(([url]) => url)).toEqual([mediaUrl]);
  expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(1);
  expect(get.mock.calls.filter(([url]) => url === secondUrl)).toHaveLength(1);
  visibility(true, 1);
  await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
  expect(post.mock.calls.map(([url]) => url)).toEqual([mediaUrl, secondUrl]);
  expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(2);
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test.each(['offscreen', 'unmount'])(
  '%s aborts a pending connection GET and a late connected response cannot POST',
  async (retirement) => {
    const { get, post } = provider(binary());
    const ready = deferred<{ data: typeof connected }>();
    const mediaGet = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, options) => {
      if (url === connectionUrl) return ready.promise;
      return mediaGet(url, options);
    });
    const view = mount({}, true);
    visibility(true);
    await waitFor(() =>
      expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(1),
    );
    const options = get.mock.calls.find(([url]) => url === connectionUrl)?.[1];
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.timeout).toBeGreaterThan(0);
    expect(options?.timeout).toBeLessThanOrEqual(15000);
    expect(options?.signal?.aborted).toBe(false);
    if (retirement === 'offscreen') visibility(false);
    else view.unmount();
    expect(options?.signal?.aborted).toBe(true);
    await act(async () => ready.resolve({ data: connected }));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(post).not.toHaveBeenCalled();
    expect(get.mock.calls.map(([url]) => url)).toEqual([mediaUrl, connectionUrl]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
  },
);

test.each(['response', 'cancellation'])(
  'offscreen then reentry reschedules a retired connection %s before any POST',
  async (completion) => {
    const { get, post } = provider(binary());
    const retired = deferred<{ data: typeof connected }>();
    const fresh = deferred<{ data: typeof connected }>();
    const mediaGet = get.getMockImplementation()!;
    let checks = 0;
    get.mockImplementation(async (url: string, options) => {
      if (url !== connectionUrl) return mediaGet(url, options);
      checks += 1;
      return checks === 1 ? retired.promise : fresh.promise;
    });
    mount({}, true);
    visibility(true);
    await waitFor(() => expect(checks).toBe(1));
    const signal = get.mock.calls.find(([url]) => url === connectionUrl)?.[1]?.signal;
    visibility(false);
    expect(signal?.aborted).toBe(true);
    visibility(true);
    await act(async () => {
      if (completion === 'response') retired.resolve({ data: connected });
      else retired.reject(new CanceledError('Retired connection read'));
    });
    await waitFor(() => expect(checks).toBe(2));
    expect(post).not.toHaveBeenCalled();
    const nextSignal = get.mock.calls.filter(([url]) => url === connectionUrl)[1][1]?.signal;
    expect(nextSignal).not.toBe(signal);
    expect(nextSignal?.aborted).toBe(false);
    await act(async () => fresh.resolve({ data: connected }));
    await screen.findByRole('img', { name: 'WhatsApp image' });
    expect(post).toHaveBeenCalledTimes(1);
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  },
);

test.each(['unmount', 'logout'])(
  'automatic media POST is aborted when its owner retires through %s',
  async (retirement) => {
    const { get, post } = provider(binary());
    const pending = deferred<{ data: { available: true } }>();
    post.mockImplementationOnce(() => pending.promise);
    const view = mount({}, true);
    visibility(true);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const signal = post.mock.calls[0][2]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    if (retirement === 'logout') act(() => lockActiveLeafSession());
    else view.unmount();

    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: { available: true } }));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(get.mock.calls.filter(([url]) => url === mediaUrl)).toHaveLength(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
  },
);

test('scrolling an automatic preview offscreen cancels its POST and reentry retries', async () => {
  const { post } = provider(binary());
  const retired = deferred<{ data: { available: true } }>();
  post.mockImplementationOnce(() => retired.promise);
  mount({}, true);
  visibility(true);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const retiredSignal = post.mock.calls[0][2]?.signal;
  expect(retiredSignal?.aborted).toBe(false);

  visibility(false);
  expect(retiredSignal?.aborted).toBe(true);
  await act(async () => retired.reject(new CanceledError('Retired preview')));
  visibility(true);

  await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][2]?.signal).not.toBe(retiredSignal);
  expect(post.mock.calls[1][2]?.signal?.aborted).toBe(false);
});

test.each(['reconnecting', 'pairing'])(
  '%s receiver waits until verified connected before automatic retrieval',
  async (phase) => {
    const { get, post } = provider(binary());
    const ready = deferred<{ data: typeof connected }>();
    let checks = 0;
    const mediaGet = get.getMockImplementation()!;
    get.mockImplementation(async (url: string) => {
      if (url !== connectionUrl) return mediaGet(url);
      checks += 1;
      if (checks === 1)
        return {
          data: {
            connection: {
              accountId: 'personal/a',
              phase,
              desiredRunning: true,
              verifiedConnected: false,
            },
          },
        };
      return ready.promise;
    });
    mount({}, true);
    visibility(true);
    await waitFor(() => expect(checks).toBe(2));
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
    await act(async () => ready.resolve({ data: connected }));
    await screen.findByRole('img', { name: 'WhatsApp image' });
    expect(post).toHaveBeenCalledTimes(1);
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      mediaUrl,
      connectionUrl,
      connectionUrl,
      mediaUrl,
    ]);
  },
);
