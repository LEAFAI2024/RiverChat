import { StrictMode } from 'react';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Media from './Media';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/OriginalDialog'),
  Dialog: ({ open, children }: { open: boolean; children: import('react').ReactNode }) => {
    const mockReact = jest.requireActual<typeof import('react')>('react');
    return open ? mockReact.createElement('div', { role: 'dialog' }, children) : null;
  },
  DialogContent: ({ children }: { children: import('react').ReactNode }) => {
    const mockReact = jest.requireActual<typeof import('react')>('react');
    return mockReact.createElement('div', null, children);
  },
  DialogTitle: ({ children }: { children: import('react').ReactNode }) => {
    const mockReact = jest.requireActual<typeof import('react')>('react');
    return mockReact.createElement('h2', null, children);
  },
}));

const owner = {
  userId: 'user-A',
  accountId: 'personal/a',
  chatId: 'room/a@chat',
  messageId: 'message/a',
};
const url =
  '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/room%2Fa%40chat/messages/message%2Fa/media';
const missing = {
  success: false,
  error_code: 'WHATSAPP_MEDIA_NOT_DOWNLOADED',
  write_allowed: false,
};
const clients = new Set<QueryClient>();
const i18n = i18next.createInstance();
const blobText = Object.getOwnPropertyDescriptor(Blob.prototype, 'text');
const createUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const revokeUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const activeUrls = new Map<string, Blob>();
let serial = 0;

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  if (!blobText) {
    Object.defineProperty(Blob.prototype, 'text', {
      configurable: true,
      writable: true,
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
  if (blobText) Object.defineProperty(Blob.prototype, 'text', blobText);
  else Reflect.deleteProperty(Blob.prototype, 'text');
  if (createUrl) Object.defineProperty(URL, 'createObjectURL', createUrl);
  else Reflect.deleteProperty(URL, 'createObjectURL');
  if (revokeUrl) Object.defineProperty(URL, 'revokeObjectURL', revokeUrl);
  else Reflect.deleteProperty(URL, 'revokeObjectURL');
});
beforeEach(() => {
  serial = 0;
  activeUrls.clear();
  beginLeafSession(owner.userId);
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_MEDIA_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_MEDIA_POST'));
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((blob: Blob) => {
      if (!(blob instanceof Blob)) throw new Error('OBJECT_URL_REQUIRES_BLOB');
      const objectUrl = `blob:http://localhost:3080/qc-media-${++serial}`;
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

function mount(strict = false, document?: { type: string; filename?: string; mimeType?: string }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (props = owner) => {
    const media = <Media {...props} document={document} />;
    return (
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          {strict ? <StrictMode>{media}</StrictMode> : media}
        </QueryClientProvider>
      </I18nextProvider>
    );
  };
  const view = render(tree());
  return { ...view, client, changeOwner: (props: typeof owner) => view.rerender(tree(props)) };
}

function binary(type = 'image/png') {
  return new Blob([new Uint8Array([0, 137, 80, 78, 71, 255])], { type });
}

test.each([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
])('document card exposes verified %s bytes as a download, previews only PDF', async (type) => {
  const filename = '<b>Vendor quotation</b>.file';
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary(type) });
  const { container } = mount(false, { type: 'document', filename, mimeType: type });
  expect(screen.getByText(filename)).toBeInTheDocument();
  expect(screen.getByText(type)).toBeInTheDocument();
  const download = await screen.findByRole('link', { name: 'Download attachment' });
  expect(download).toHaveAttribute('download', filename);
  expect(activeUrls.has(download.getAttribute('href')!)).toBe(true);
  if (type === 'application/pdf') {
    const thumbnail = container.querySelector('iframe[title="PDF preview"]');
    expect(thumbnail).toHaveAttribute('src', download.getAttribute('href'));
    const open = screen.getByRole('button', { name: 'Open PDF' });
    await userEvent.click(open);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('iframe[title="PDF preview"]')).toHaveAttribute(
      'src',
      download.getAttribute('href'),
    );
  } else {
    expect(screen.queryByRole('button', { name: 'Open PDF' })).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
  }
  expect(container.querySelector('img, audio, video, object, embed, b')).toBeNull();
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([
  {
    mimeType: 'text/plain',
    filename: 'Notes.txt',
    text: '## Plain text note\n\nReadable without downloading.',
    heading: 'Plain text note',
  },
  {
    mimeType: 'text/csv',
    filename: 'Report.csv',
    text: '## CSV report\n\nname,total\nEast,12',
    heading: 'CSV report',
  },
  {
    mimeType: 'text/markdown',
    filename: 'Readme.md',
    text: '## Markdown note\n\n**Formatted safely.**',
    heading: 'Markdown note',
  },
])(
  'renders $filename as safe Markdown with a compact full-view action',
  async ({ mimeType, filename, text, heading }) => {
    const blob = new Blob([text], { type: mimeType });
    jest.spyOn(axios, 'get').mockResolvedValue({ data: blob });
    const { container } = mount(false, { type: 'document', filename, mimeType });
    expect(axios.get).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: filename }));
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expect(container.querySelector('a[href^="https:"]')).toBeNull();
    expect(container.querySelector('script, iframe, object, embed')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open text attachment' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Download attachment' })).toHaveAttribute(
      'download',
      filename,
    );
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('keeps large text previews bounded and leaves the original download available', async () => {
  const fullText = `${'# Large notes\n\n'}${'safe text\n'.repeat(120_000)}`;
  const blob = new Blob([fullText], { type: 'text/markdown' });
  const originalText = Blob.prototype.text;
  const textRead = jest.spyOn(Blob.prototype, 'text').mockImplementation(function (this: Blob) {
    return originalText.call(this);
  });
  jest.spyOn(axios, 'get').mockResolvedValue({ data: blob });
  const { container } = mount(false, {
    type: 'document',
    filename: 'Large-notes.md',
    mimeType: 'text/markdown',
  });
  await userEvent.click(screen.getByRole('button', { name: 'Large-notes.md' }));
  expect(await screen.findByRole('heading', { name: 'Large notes' })).toBeInTheDocument();
  expect(textRead).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: 'Open text attachment' }));

  const dialog = await screen.findByRole('dialog');
  expect(
    within(dialog).getByText(
      'This file is too large to preview in full. Download it to read the complete file.',
    ),
  ).toBeInTheDocument();
  expect(within(dialog).getByRole('link', { name: 'Download attachment' })).toHaveAttribute(
    'download',
    'Large-notes.md',
  );
  expect(textRead).toHaveBeenCalledTimes(1);
  expect(container.querySelector('a[href^="https:"]')).toBeNull();
});

test('a text attachment must be reopened after switching accounts or sessions', async () => {
  const text = 'Synthetic private file contents';
  const get = jest.spyOn(axios, 'get').mockResolvedValue({
    data: new Blob([text], { type: 'application/octet-stream' }),
  });
  const { changeOwner } = mount(false, {
    type: 'document',
    filename: 'example.pem',
    mimeType: 'application/octet-stream',
  });
  await userEvent.click(screen.getByRole('button', { name: 'example.pem' }));
  expect(await screen.findByText(text)).toBeVisible();
  changeOwner({ ...owner, accountId: 'second' });
  expect(screen.queryByText(text)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'example.pem' })).toBeInTheDocument();
  changeOwner(owner);
  expect(screen.queryByText(text)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'example.pem' })).toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(1);
  act(() => beginLeafSession(owner.userId));
  changeOwner(owner);
  expect(screen.queryByText(text)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'example.pem' })).toBeInTheDocument();
});

test('changing owner while a PDF preview is open does not open the next attachment', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary('application/pdf') });
  const view = mount(false, {
    type: 'document',
    filename: 'First.pdf',
    mimeType: 'application/pdf',
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Open PDF' }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();

  view.changeOwner({ ...owner, messageId: 'next-message' });
  await screen.findByRole('button', { name: 'Open PDF' });

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('missing document keeps its filename visible and offers a compact download action', async () => {
  jest.spyOn(axios, 'get').mockRejectedValue(failure());
  mount(false, { type: 'document', filename: 'Quotation.pdf', mimeType: 'application/pdf' });
  expect(screen.getByText('Quotation.pdf')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Download attachment' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Preview attachment' })).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(axios.post).not.toHaveBeenCalled();
});

test('downloading a missing PDF retrieves it and starts a browser download', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockImplementation(async () => {
    get.mockResolvedValue({ data: binary('application/pdf') });
    return { data: { available: true } };
  });
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  const { container } = mount(false, {
    type: 'document',
    filename: 'Quotation.pdf',
    mimeType: 'application/pdf',
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  await screen.findByRole('button', { name: 'Open PDF' });
  expect(container.querySelector('iframe[title="PDF preview"]')).toHaveAttribute(
    'src',
    'blob:http://localhost:3080/qc-media-1',
  );
  expect(await screen.findByRole('link', { name: 'Download attachment' })).toHaveAttribute(
    'download',
    'Quotation.pdf',
  );
  expect(axios.post).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
});

test('unresolved receiver lock reports that download did not complete', async () => {
  jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockRejectedValue(
    new AxiosError('Request failed with status code 409', 'ERR_BAD_REQUEST', undefined, undefined, {
      data: { success: false, error_code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING', write_allowed: false },
      status: 409,
      statusText: 'Conflict',
      headers: new AxiosHeaders(),
      config: { headers: new AxiosHeaders(), url, method: 'post' },
    }),
  );
  mount(false, { type: 'document', filename: 'Quotation.pdf' });
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This WhatsApp connection is busy. The attachment was not downloaded. Please retry shortly.',
  );
  expect(screen.queryByRole('link')).toBeNull();
});

test('one explicit document retrieval click saves the verified Blob exactly once', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockImplementation(async () => {
    get.mockResolvedValue({ data: binary('application/pdf') });
    return { data: { available: true } };
  });
  const saved: { filename: string; href: string }[] = [];
  // Browser download boundary only; actual component/hook/request validation runs.
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ filename: this.download, href: this.href });
  });
  mount(true, { type: 'document', filename: 'Quotation.pdf' });
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  await screen.findByRole('button', { name: 'Open PDF' });
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  expect(saved).toEqual([
    { filename: 'Quotation.pdf', href: 'blob:http://localhost:3080/qc-media-1' },
  ]);
  expect(axios.post).toHaveBeenCalledTimes(1);
  act(() => lockActiveLeafSession());
  await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
  expect(click).toHaveBeenCalledTimes(1);
});

test('reading an already cached document never automatically saves it', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary('application/pdf') });
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  mount(true, { type: 'document', filename: 'Quotation.pdf' });
  await screen.findByRole('button', { name: 'Open PDF' });
  expect(click).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
});

test('logout during document retrieval cancels the pending browser save', async () => {
  jest.spyOn(axios, 'get').mockRejectedValue(failure());
  const pending = deferred<{ data: { available: true } }>();
  jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  mount(false, { type: 'document', filename: 'Quotation.pdf' });
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  act(() => lockActiveLeafSession());
  await act(async () => pending.resolve({ data: { available: true } }));
  expect(click).not.toHaveBeenCalled();
  expect(screen.queryByRole('link')).toBeNull();
});

test('changing conversation during document retrieval never saves the old file', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  const pending = deferred<{ data: { available: true } }>();
  jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  const view = mount(false, { type: 'document', filename: 'Quotation.pdf' });
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  get.mockResolvedValue({ data: binary('application/pdf') });
  view.changeOwner({ ...owner, messageId: 'different-message' });
  await screen.findByRole('button', { name: 'Open PDF' });
  await act(async () => pending.resolve({ data: { available: true } }));
  expect(click).not.toHaveBeenCalled();
});

test('verified GET failure retires browser-save intent before a later read Retry', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockImplementation(async () => {
    get.mockRejectedValue(
      failure(
        JSON.stringify({
          success: false,
          error_code: 'WHATSAPP_MEDIA_FILE_INVALID',
          write_allowed: false,
        }),
      ),
    );
    return { data: { available: true } };
  });
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  mount(false, { type: 'document', filename: 'Quotation.pdf' });
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('alert')).toHaveTextContent('Attachment is unavailable.');
  get.mockResolvedValue({ data: binary('application/pdf') });
  await userEvent.click(retry);
  await screen.findByRole('button', { name: 'Open PDF' });
  expect(click).not.toHaveBeenCalled();
});

test('document without a filename uses a generic label, never invents a source filename', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary('application/pdf') });
  mount(false, { type: 'document' });
  expect(screen.getByText('Document attachment')).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Download attachment' })).toHaveAttribute(
    'download',
    '',
  );
});

test('document links are removed when authorization locks', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary('application/pdf') });
  mount(false, { type: 'document', filename: 'Quotation.pdf' });
  await screen.findByRole('button', { name: 'Open PDF' });
  act(() => lockActiveLeafSession());
  await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
});

test('HTML document fails closed without an executable link or embedded preview', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary('text/html') });
  const { container } = mount(false, { type: 'document', filename: 'Quotation.html' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Attachment is unavailable.');
  expect(screen.queryByRole('link')).toBeNull();
  expect(container.querySelector('iframe, object, embed, video')).toBeNull();
});

function failure(raw = JSON.stringify(missing), status = 503, type = 'application/json') {
  const config = { headers: new AxiosHeaders(), url, responseType: 'blob' as const };
  return new AxiosError<Blob>('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
    data: new Blob([raw], { type }),
    status,
    statusText: 'Request failed',
    headers: new AxiosHeaders({ 'Content-Type': type }),
    config,
  });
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

function expectNoViewer(container: HTMLElement) {
  expect(container.querySelector('img, audio, video, iframe, embed, object')).toBeNull();
  expect(container.querySelector('[src], a[href]')).toBeNull();
}

test.each([
  { type: 'image/png', tag: 'img', name: 'WhatsApp image' },
  { type: 'image/gif', tag: 'img', name: 'WhatsApp image' },
  { type: 'image/webp', tag: 'img', name: 'WhatsApp image' },
  { type: 'audio/ogg; codecs=opus', tag: 'audio', name: 'WhatsApp voice message' },
  { type: 'audio/mpeg', tag: 'audio', name: 'WhatsApp voice message' },
  { type: 'video/mp4', tag: 'video', name: 'WhatsApp video' },
  { type: 'video/webm', tag: 'video', name: 'WhatsApp video' },
])(
  'genuine $type Blob produces a local $tag viewer with explicit playback controls',
  async ({ type, tag, name }) => {
    const blob = binary(type);
    const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: blob });
    const view = mount();
    const viewer =
      tag === 'img' ? await screen.findByRole('img', { name }) : await screen.findByLabelText(name);
    expect(viewer.tagName.toLowerCase()).toBe(tag);
    expect(viewer).toHaveAttribute('src', 'blob:http://localhost:3080/qc-media-1');
    expect(viewer).not.toHaveAttribute('autoplay');
    expect(viewer).not.toHaveAttribute('loop');
    if (tag === 'img') expect(viewer).toHaveAttribute('loading', 'lazy');
    else {
      expect(viewer).toHaveAttribute('controls');
      expect(viewer).toHaveAttribute('preload', tag === 'video' ? 'metadata' : 'none');
    }
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(view.container.querySelectorAll('[src]')).toHaveLength(1);
    expect(view.container.querySelector('a, iframe, embed, object')).toBeNull();
    expect(get).toHaveBeenCalledWith(url, {
      responseType: 'blob',
      timeout: 50_000,
      signal: expect.any(AbortSignal),
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Download attachment' })).not.toBeInTheDocument();
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost:3080/qc-media-1');
  },
);

test('pending GET is loading without a fabricated viewer or an automatic POST', async () => {
  const pending = deferred<{ data: Blob }>();
  const get = jest.spyOn(axios, 'get').mockImplementation(() => pending.promise);
  const { container, unmount } = mount();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('status')).toHaveTextContent(translation.com_ui_loading);
  expectNoViewer(container);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  unmount();
  await act(async () => pending.resolve({ data: binary() }));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test('expected missing cache renders only Download while pending and actual POST failures stay explicit', async () => {
  const blob = binary();
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure())
    .mockResolvedValue({ data: blob });
  const pending = deferred<{ data: { available: true } }>();
  const post = jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const { container } = mount();
  const button = await screen.findByRole('button', { name: 'Download attachment' });
  expect(button).toHaveAttribute('type', 'button');
  expect(button).toHaveClass('size-theme-button-xs');
  expect(button).toHaveAttribute('title', 'Download attachment');
  expect(button).not.toHaveTextContent('Download attachment');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_media_unavailable)).not.toBeInTheDocument();
  expect(screen.queryByText(missing.error_code)).not.toBeInTheDocument();
  expect(container.querySelector('details')).toBeNull();
  expectNoViewer(container);
  expect(post).not.toHaveBeenCalled();
  await userEvent.click(button);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenCalledWith(url, '{}', {
    headers: { 'Content-Type': 'application/json' },
    signal: expect.any(AbortSignal),
    timeout: 50_000,
  });
  expect(get).toHaveBeenCalledTimes(1);
  expectNoViewer(container);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByText(translation.com_ui_loading)).toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_media_unavailable)).not.toBeInTheDocument();
  expect(container.querySelector('details')).toBeNull();
  await act(async () => pending.resolve({ data: { available: true } }));
  expect(await screen.findByRole('img', { name: 'WhatsApp image' })).toHaveAttribute(
    'src',
    'blob:http://localhost:3080/qc-media-1',
  );
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each([
  'WHATSAPP_MEDIA_SOURCE_UNAVAILABLE',
  'WHATSAPP_MEDIA_FORBIDDEN',
  'WHATSAPP_MEDIA_TOO_LARGE',
  'WHATSAPP_MEDIA_NOT_DOWNLOADED_OTHER',
])('source error %s shows safe feedback and offers only an explicit GET retry', async (code) => {
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure(JSON.stringify({ ...missing, error_code: code })))
    .mockResolvedValue({ data: binary() });
  const { container } = mount();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('alert')).toHaveTextContent('Attachment is unavailable.');
  expect(screen.queryByText(code)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Download attachment' })).not.toBeInTheDocument();
  expectNoViewer(container);
  expect(get).toHaveBeenCalledTimes(1);
  expect(axios.post).not.toHaveBeenCalled();
  await userEvent.click(retry);
  await screen.findByRole('img', { name: 'WhatsApp image' });
  expect(get).toHaveBeenCalledTimes(2);
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([
  {
    label: 'wrong HTTP status',
    raw: JSON.stringify(missing),
    status: 403,
    type: 'application/json',
  },
  { label: 'HTML MIME', raw: JSON.stringify(missing), status: 503, type: 'text/html' },
  { label: 'malformed JSON', raw: '{broken', status: 503, type: 'application/json' },
  {
    label: 'non-strict error',
    raw: JSON.stringify({ ...missing, available: true }),
    status: 503,
    type: 'application/json',
  },
  {
    label: 'missing guards',
    raw: JSON.stringify({ error_code: missing.error_code }),
    status: 503,
    type: 'application/json',
  },
])('$label cannot expose the Download action', async ({ raw, status, type }) => {
  jest.spyOn(axios, 'get').mockRejectedValue(failure(raw, status, type));
  const { container } = mount();
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Download attachment' })).not.toBeInTheDocument();
  expectNoViewer(container);
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([
  { label: 'empty image', data: () => new Blob([], { type: 'image/png' }) },
  { label: 'SVG', data: () => binary('image/svg+xml') },
  { label: 'HTML', data: () => binary('text/html') },
  { label: 'untyped binary', data: () => binary('') },
  { label: 'external URL', data: () => 'https://untrusted.invalid/media.png' },
  { label: 'Blob-shaped object', data: () => ({ type: 'image/png', size: 6 }) },
])(
  '$label shows a binary-validation failure without a fake viewer or object URL',
  async ({ data }) => {
    jest.spyOn(axios, 'get').mockResolvedValue({ data: data() });
    const { container } = mount();
    await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('WHATSAPP_MEDIA_RESPONSE_INVALID')).not.toBeInTheDocument();
    expectNoViewer(container);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('network failure shows safe feedback and never claims the cache is missing', async () => {
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('MEDIA_NETWORK_FAILED'));
  const { container } = mount();
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expect(screen.queryByText('MEDIA_NETWORK_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Download attachment' })).not.toBeInTheDocument();
  expectNoViewer(container);
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([
  {},
  { available: false },
  { available: 'true' },
  { available: true, extra: true },
  null,
])('invalid POST response %# cannot create a viewer or claim availability', async (data) => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockResolvedValue({ data });
  const { container } = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expect(
    screen.queryByText(/invalid_literal|unrecognized_keys|invalid_type/),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Attachment is unavailable.');
  expectNoViewer(container);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(1);
  expect(axios.post).toHaveBeenCalledTimes(1);
});

test('POST failure shows safe feedback and retrying download requires another deliberate click', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  const post = jest.spyOn(axios, 'post').mockRejectedValue(new Error('DOWNLOAD_SOURCE_FAILED'));
  const { container } = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expect(screen.queryByText('DOWNLOAD_SOURCE_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByText(missing.error_code)).not.toBeInTheDocument();
  expectNoViewer(container);
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: 'Download attachment' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(get).toHaveBeenCalledTimes(1);
});

test.each([
  { type: 'image/png', name: 'WhatsApp image', tag: 'img' },
  { type: 'audio/ogg', name: 'WhatsApp voice message', tag: 'audio' },
  { type: 'video/mp4', name: 'WhatsApp video', tag: 'video' },
])(
  '$tag playback error exposes failure and GET retry without inventing successful playback',
  async ({ type, name, tag }) => {
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: binary(type) })
      .mockResolvedValue({ data: binary(type) });
    const { container } = mount();
    await waitFor(() => expect(container.querySelector(tag)).toBeInTheDocument());
    const viewer = container.querySelector(tag)!;
    fireEvent.error(viewer);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This attachment could not be displayed or played.',
    );
    expectNoViewer(container);
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Download attachment' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(container.querySelector(tag)).toBeInTheDocument());
    expect(container.querySelector(tag)).toHaveAttribute(
      'src',
      'blob:http://localhost:3080/qc-media-2',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost:3080/qc-media-1');
    expect(get).toHaveBeenCalledTimes(2);
    expect(axios.post).not.toHaveBeenCalled();
    if (tag === 'img') expect(screen.getByRole('img', { name })).toBeInTheDocument();
    else expect(screen.getByLabelText(name)).toBeInTheDocument();
  },
);

test.each(['accountId', 'chatId', 'messageId'] as const)(
  'changing %s immediately removes and revokes the old Blob URL',
  async (field) => {
    const old = binary();
    const current = binary('video/mp4');
    const pending = deferred<{ data: Blob }>();
    jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: old })
      .mockImplementation(() => pending.promise);
    const { container, changeOwner } = mount();
    await screen.findByRole('img', { name: 'WhatsApp image' });
    changeOwner({ ...owner, [field]: 'next/owner' });
    expectNoViewer(container);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost:3080/qc-media-1');
    expect(activeUrls.size).toBe(0);
    await act(async () => pending.resolve({ data: current }));
    expect(await screen.findByLabelText('WhatsApp video')).toHaveAttribute(
      'src',
      'blob:http://localhost:3080/qc-media-2',
    );
    expect(activeUrls.get('blob:http://localhost:3080/qc-media-2')).toBe(current);
  },
);

test('logout synchronously removes the viewer, revokes its URL and disables media actions', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary() });
  const { container } = mount();
  await screen.findByRole('img', { name: 'WhatsApp image' });
  act(() => lockActiveLeafSession());
  expectNoViewer(container);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost:3080/qc-media-1');
  expect(activeUrls.size).toBe(0);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(axios.post).not.toHaveBeenCalled();
});

test.each(['same user', 'different user'])(
  'a fresh %s session retires the previous generation URL',
  async (kind) => {
    const pending = deferred<{ data: Blob }>();
    jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: binary() })
      .mockImplementation(() => pending.promise);
    const { container, changeOwner } = mount();
    await screen.findByRole('img', { name: 'WhatsApp image' });
    const userId = kind === 'same user' ? owner.userId : 'user-B';
    act(() => beginLeafSession(userId));
    changeOwner({ ...owner, userId });
    expectNoViewer(container);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost:3080/qc-media-1');
    await act(async () => pending.resolve({ data: binary('audio/ogg') }));
    expect(await screen.findByLabelText('WhatsApp voice message')).toHaveAttribute(
      'src',
      'blob:http://localhost:3080/qc-media-2',
    );
  },
);

test.each(['account switch', 'logout', 'unmount'])(
  'delayed aborted GET after %s cannot create or leak a retired Blob URL',
  async (action) => {
    const old = binary('image/png');
    const current = binary('audio/ogg');
    const pending = deferred<{ data: Blob }>();
    const get = jest
      .spyOn(axios, 'get')
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue({ data: current });
    const { container, changeOwner, unmount, client } = mount();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const signal = get.mock.calls[0][1]?.signal;
    if (action === 'account switch') {
      changeOwner({ ...owner, accountId: 'second' });
      await screen.findByLabelText('WhatsApp voice message');
    } else if (action === 'logout') act(() => lockActiveLeafSession());
    else unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: old }));
    expect(jest.mocked(URL.createObjectURL).mock.calls.some(([blob]) => blob === old)).toBe(false);
    expect(
      client
        .getQueryCache()
        .getAll()
        .some((query) => query.state.data === old),
    ).toBe(false);
    if (action === 'account switch') {
      expect(screen.getByLabelText('WhatsApp voice message')).toHaveAttribute(
        'src',
        'blob:http://localhost:3080/qc-media-1',
      );
    } else expectNoViewer(container);
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('account switch retires an old download failure rather than replacing the new source error', async () => {
  const pending = deferred<{ data: { available: true } }>();
  jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure())
    .mockRejectedValue(new Error('CURRENT_ACCOUNT_SOURCE_FAILED'));
  const post = jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const { container, changeOwner } = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  changeOwner({ ...owner, accountId: 'second' });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expect(screen.queryByText('CURRENT_ACCOUNT_SOURCE_FAILED')).not.toBeInTheDocument();
  await act(async () => pending.reject(new Error('RETIRED_ACCOUNT_DOWNLOAD_FAILED')));
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(screen.queryByText('RETIRED_ACCOUNT_DOWNLOAD_FAILED')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expectNoViewer(container);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test('switching away and back cannot revive a delayed download error from the first account visit', async () => {
  const pending = deferred<{ data: { available: true } }>();
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure())
    .mockRejectedValue(new Error('CURRENT_ACCOUNT_SOURCE_FAILED'));
  const post = jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const { container, changeOwner } = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Download attachment' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  changeOwner({ ...owner, accountId: 'second' });
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
  changeOwner(owner);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expect(screen.queryByText('CURRENT_ACCOUNT_SOURCE_FAILED')).not.toBeInTheDocument();
  await act(async () => pending.reject(new Error('RETIRED_ACCOUNT_DOWNLOAD_FAILED')));
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(screen.queryByText('RETIRED_ACCOUNT_DOWNLOAD_FAILED')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_media_unavailable,
  );
  expectNoViewer(container);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenCalledTimes(1);
});

test('StrictMode and repeated owner rendering revoke every URL without duplicate POSTs', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: binary() });
  const { changeOwner, unmount } = mount(true);
  await screen.findByRole('img', { name: 'WhatsApp image' });
  const live = screen.getByRole('img', { name: 'WhatsApp image' }).getAttribute('src');
  expect(live).not.toBeNull();
  expect(activeUrls.size).toBe(1);
  changeOwner(owner);
  expect(screen.getByRole('img', { name: 'WhatsApp image' })).toHaveAttribute('src', live);
  unmount();
  expect(activeUrls.size).toBe(0);
  const created = jest.mocked(URL.createObjectURL).mock.results.map((result) => result.value);
  expect(
    jest
      .mocked(URL.revokeObjectURL)
      .mock.calls.map(([value]) => value)
      .sort(),
  ).toEqual(created.sort());
  expect(axios.post).not.toHaveBeenCalled();
});
