import { StrictMode } from 'react';
import { webcrypto } from 'node:crypto';
import i18next from 'i18next';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WhatsAppMessage } from 'librechat-data-provider';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { groupPhotoMessages } from './photoGroups';
import PhotoAlbum from './PhotoAlbum';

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

const owner = { userId: 'album-user', accountId: 'personal/a' };
const accountUrl = '/api/auth/leaf/whatsapp/accounts/personal%2Fa';
const connectionUrl = `${accountUrl}/connection`;
const messages: WhatsAppMessage[] = Array.from({ length: 6 }, (_, index) => ({
  id: `photo/${index + 1}`,
  chatId: 'room/a@g.us',
  senderId: 'sender/a',
  fromMe: false,
  timestamp: `2026-10-06T01:00:0${index}Z`,
  text: `<script>source ${index + 1}</script>\n  original text`,
  media: { type: 'image', caption: `<b>caption ${index + 1}</b>\n  original caption` },
}));
const sourceSnapshot = JSON.stringify(messages);
const mediaUrls = messages.map(
  (message) =>
    `${accountUrl}/chats/room%2Fa%40g.us/messages/${encodeURIComponent(message.id)}/media`,
);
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

  show(visibleMessageIds?: ReadonlySet<string>) {
    this.callback(
      Array.from(this.targets, (target) => {
        const isIntersecting =
          visibleMessageIds === undefined ||
          visibleMessageIds.has(
            target.closest('[data-message-id]')?.getAttribute('data-message-id') ?? '',
          );
        return {
          target,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0,
          time: performance.now(),
          boundingClientRect: target.getBoundingClientRect(),
          intersectionRect: target.getBoundingClientRect(),
          rootBounds: null,
        };
      }),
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
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_ALBUM_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_ALBUM_POST'));
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: VisibilityObserver,
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((blob: Blob) => {
      if (!(blob instanceof Blob)) throw new Error('OBJECT_URL_REQUIRES_BLOB');
      const url = `blob:http://localhost:3080/album-${++serial}`;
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
  if (activeUrls.size) throw new Error(`ALBUM_OBJECT_URL_LEAK:${activeUrls.size}`);
  if (observers.size) throw new Error(`ALBUM_OBSERVER_LEAK:${observers.size}`);
  if (JSON.stringify(messages) !== sourceSnapshot) throw new Error('ALBUM_SOURCE_MUTATED');
});

function restore(target: object, key: string, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (props = owner) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <StrictMode>
          <PhotoAlbum messages={messages} {...props} />
        </StrictMode>
      </QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(tree());
  return { ...view, client, changeOwner: (props: typeof owner) => view.rerender(tree(props)) };
}

function showVisibleMedia(messageIds?: string[]) {
  const visibleMessageIds = messageIds === undefined ? undefined : new Set(messageIds);
  act(() => {
    for (const observer of observers) observer.show(visibleMessageIds);
  });
}

function provider() {
  const available = new Set<string>();
  const blobs = new Map(
    mediaUrls.map((url, index) => [
      url,
      new Blob([new Uint8Array([137, 80, 78, 71, index])], { type: 'image/png' }),
    ]),
  );
  const get = jest.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url === connectionUrl)
      return {
        data: {
          connection: {
            accountId: owner.accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    const blob = blobs.get(url);
    if (!blob) throw new Error(`UNEXPECTED_ALBUM_GET:${url}`);
    if (available.has(url)) return { data: blob };
    const config = { headers: new AxiosHeaders(), url, responseType: 'blob' as const };
    throw new AxiosError<Blob>('Not downloaded', 'ERR_BAD_RESPONSE', config, undefined, {
      data: new Blob(
        [
          JSON.stringify({
            success: false,
            error_code: 'WHATSAPP_MEDIA_NOT_DOWNLOADED',
            write_allowed: false,
          }),
        ],
        { type: 'application/json' },
      ),
      status: 503,
      statusText: 'Service Unavailable',
      headers: new AxiosHeaders(),
      config,
    });
  });
  const post = jest.mocked(axios.post).mockImplementation(async (url: string) => {
    if (!blobs.has(url)) throw new Error(`UNEXPECTED_ALBUM_POST:${url}`);
    available.add(url);
    return { data: { available: true } };
  });
  return { get, post, blobs };
}

async function thumbnails() {
  const group = screen.getByRole('group', { name: 'Photo album' });
  showVisibleMedia();
  await waitFor(() => expect(within(group).getAllByRole('img')).toHaveLength(4));
  return group;
}

test('six photos mount only four offscreen media and retrieve only those four when visible', async () => {
  const { get, post, blobs } = provider();
  const groups = groupPhotoMessages(messages);
  expect(groups).toHaveLength(1);
  expect(groups[0]).toEqual(messages);
  mount();
  expect(observers.size).toBe(4);
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  const group = screen.getByRole('group', { name: 'Photo album' });
  showVisibleMedia([messages[0].id]);
  await waitFor(() => expect(within(group).getAllByRole('img')).toHaveLength(1));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(mediaUrls[0], '{}', {
    headers: { 'Content-Type': 'application/json' },
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  expect(get.mock.calls.some(([url]) => mediaUrls.slice(1).includes(url))).toBe(false);
  showVisibleMedia();
  await waitFor(() => expect(within(group).getAllByRole('img')).toHaveLength(4));
  expect(group.querySelectorAll('[data-message-id]')).toHaveLength(4);
  expect(within(group).getByRole('button', { name: 'View 6 photos' })).toHaveTextContent('+2');
  expect(post.mock.calls.map(([url]) => url).sort()).toEqual(mediaUrls.slice(0, 4).sort());
  for (const url of mediaUrls.slice(0, 4)) {
    expect(get.mock.calls.filter(([requested]) => requested === url)).toHaveLength(2);
    expect(post).toHaveBeenCalledWith(url, '{}', {
      headers: { 'Content-Type': 'application/json' },
      timeout: 50_000,
      signal: expect.any(AbortSignal),
    });
  }
  expect(get.mock.calls.filter(([url]) => url === connectionUrl)).toHaveLength(4);
  expect(get.mock.calls.some(([url]) => mediaUrls.slice(4).includes(url))).toBe(false);
  for (const image of within(group).getAllByRole('img')) {
    expect(Array.from(blobs.values())).toContain(activeUrls.get(image.getAttribute('src')!));
  }
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test('+N opens the fourth source photo and next retrieves the fifth only after visibility', async () => {
  const { get, post, blobs } = provider();
  mount();
  const group = await thumbnails();
  await userEvent.click(within(group).getByRole('button', { name: 'View 6 photos' }));
  let dialog = await screen.findByRole('dialog', { name: 'Photo album' });
  expect(dialog).toHaveAttribute('data-message-id', messages[3].id);
  expect(
    Array.from(dialog.querySelectorAll('p.whitespace-pre-wrap'), (item) => item.textContent),
  ).toEqual([messages[3].text, messages[3].media!.caption]);
  expect(dialog.querySelector('time')).toHaveAttribute('dateTime', messages[3].timestamp);
  expect(within(dialog).getByText('4 / 6')).toBeInTheDocument();
  expect(get.mock.calls.some(([url]) => url === mediaUrls[4])).toBe(false);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Next image' }));
  dialog = screen.getByRole('dialog', { name: 'Photo album' });
  expect(dialog).toHaveAttribute('data-message-id', messages[4].id);
  expect(get.mock.calls.some(([url]) => url === mediaUrls[4])).toBe(false);
  expect(post).toHaveBeenCalledTimes(4);
  showVisibleMedia();
  const image = await within(dialog).findByRole('img', { name: 'WhatsApp image' });
  expect(activeUrls.get(image.getAttribute('src')!)).toBe(blobs.get(mediaUrls[4]));
  expect(within(dialog).getByText('5 / 6')).toBeInTheDocument();
  expect(post.mock.calls.filter(([url]) => url === mediaUrls[4])).toHaveLength(1);
  expect(get.mock.calls.some(([url]) => url === mediaUrls[5])).toBe(false);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Previous image' }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-message-id', messages[3].id);
  expect(within(screen.getByRole('dialog')).getByText('4 / 6')).toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(5);
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test('collapsed captions and viewer navigation preserve literal text, captions and source time', async () => {
  provider();
  const { container } = mount();
  const summary = screen.getByText('Photo captions');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  for (const message of messages.slice(1)) {
    const item = container.querySelector(`li:nth-child(${messages.indexOf(message)})`)!;
    expect(item.querySelectorAll('p')[0].textContent).toBe(message.text);
    expect(item.querySelectorAll('p')[1].textContent).toBe(message.media!.caption);
    expect(item).not.toBeVisible();
  }
  await userEvent.click(summary);
  expect(summary.closest('details')).toHaveAttribute('open');
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  const group = await thumbnails();
  await userEvent.click(within(group).getAllByRole('img')[0]);
  for (let index = 0; index < messages.length; index++) {
    const dialog = screen.getByRole('dialog', { name: 'Photo album' });
    const paragraphs = dialog.querySelectorAll('p.whitespace-pre-wrap');
    expect(Array.from(paragraphs, (paragraph) => paragraph.textContent)).toEqual([
      messages[index].text,
      messages[index].media!.caption,
    ]);
    expect(dialog).toHaveAttribute('data-message-id', messages[index].id);
    expect(dialog.querySelector('time')).toHaveAttribute('dateTime', messages[index].timestamp);
    expect(dialog.querySelector('script, b')).toBeNull();
    expect(
      within(dialog).getByRole('button', { name: 'Previous image' }).hasAttribute('disabled'),
    ).toBe(index === 0);
    expect(
      within(dialog).getByRole('button', { name: 'Next image' }).hasAttribute('disabled'),
    ).toBe(index === messages.length - 1);
    if (index < messages.length - 1)
      await userEvent.click(within(dialog).getByRole('button', { name: 'Next image' }));
  }
  await userEvent.click(screen.getByRole('button', { name: 'Previous image' }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-message-id', messages[4].id);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(JSON.stringify(messages)).toBe(sourceSnapshot);
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

test.each(['account', 'user', 'session'])(
  '%s retirement closes the selected viewer and removes old Blob URLs',
  async (retirement) => {
    const { get, post } = provider();
    const view = mount();
    const group = await thumbnails();
    await userEvent.click(within(group).getByRole('button', { name: 'View 6 photos' }));
    const dialog = await screen.findByRole('dialog', { name: 'Photo album' });
    const image = await within(dialog).findByRole('img', { name: 'WhatsApp image' });
    const oldUrl = image.getAttribute('src');
    if (retirement === 'user') {
      act(() => beginLeafSession('other-user'));
      view.changeOwner({ ...owner, userId: 'other-user' });
    } else if (retirement === 'session') act(() => beginLeafSession(owner.userId));
    else view.changeOwner({ ...owner, accountId: 'personal/b' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(activeUrls.has(oldUrl!)).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(oldUrl);
    await waitFor(() => expect(view.client.isFetching()).toBe(0));
    expect(post).toHaveBeenCalledTimes(4);
    expect(get.mock.calls.some(([url]) => mediaUrls.slice(4).includes(url))).toBe(false);
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  },
);
