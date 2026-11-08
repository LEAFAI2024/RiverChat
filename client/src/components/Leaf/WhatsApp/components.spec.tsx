import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import type {
  WhatsAppAccountsResponse,
  WhatsAppAccount,
  WhatsAppMessage,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { Message } from './Conversation';
import Workspace from './Workspace';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const mockAuth = { isAuthenticated: true, user: { id: 'user-A', provider: 'leaf' } };
const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/AuthContext', () => ({
  ...jest.requireActual('~/hooks/AuthContext'),
  useAuthContext: () => mockAuth,
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('../../../../../packages/client/src/components/Tooltip.css', () => ({}));
jest.mock('librechat-data-provider/react-query', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../../packages/client/src/svgs'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  ...jest.requireActual('../../../../../packages/client/src/components/Switch'),
  ...jest.requireActual('../../../../../packages/client/src/components/Tooltip'),
}));

const account: WhatsAppAccount = {
  id: 'personal',
  label: 'Personal account',
  kind: 'personal',
  revision: 7,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'Asia/Singapore',
  },
};
const capabilities: WhatsAppAccountsResponse['capabilities'] = {
  autoReply: false,
  dailySummary: false,
  mediaRetrieval: false,
  manualSend: false,
};
const message: WhatsAppMessage = {
  id: 'm1',
  chatId: 'room',
  timestamp: '2026-10-06T01:00:00Z',
  fromMe: false,
  text: '<img src=x onerror=alert(1)>\n  original text',
};
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const mediaVisibility = new Map<Element, () => void>();
const intersectionObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      readonly targets = new Set<Element>();

      constructor(private readonly callback: IntersectionObserverCallback) {}

      observe(target: Element) {
        this.targets.add(target);
        mediaVisibility.set(target, () => {
          this.callback(
            [
              {
                target,
                isIntersecting: true,
                intersectionRatio: 1,
                time: performance.now(),
                boundingClientRect: target.getBoundingClientRect(),
                intersectionRect: target.getBoundingClientRect(),
                rootBounds: null,
              },
            ],
            this,
          );
        });
      }

      unobserve(target: Element) {
        this.targets.delete(target);
        mediaVisibility.delete(target);
      }

      disconnect() {
        for (const target of this.targets) this.unobserve(target);
      }

      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => undefined,
  });
});
afterAll(() => {
  if (intersectionObserver)
    Object.defineProperty(globalThis, 'IntersectionObserver', intersectionObserver);
  else Reflect.deleteProperty(globalThis, 'IntersectionObserver');
});
beforeEach(() => {
  jest.restoreAllMocks();
  sessionStorage.clear();
  mockSetSidebarOpen.mockClear();
  mockAuth.isAuthenticated = true;
  mockAuth.user = { id: 'user-A', provider: 'leaf' };
  beginLeafSession('user-A');
  jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    throw new Error(`UNEXPECTED_WORKSPACE_POST:${url}`);
  });
});
afterEach(() => {
  cleanup();
  mediaVisibility.clear();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function mount(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return {
    ...render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter>{children}</MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    ),
    client,
  };
}

function mockWorkspaceAccounts(
  owned = [account, { ...account, id: 'second', label: 'Second account' }],
) {
  return jest.spyOn(axios, 'get').mockImplementation(async (url) => workspaceResponse(url, owned));
}

function workspaceResponse(url: string, owned: WhatsAppAccount[]) {
  if (url === '/api/auth/leaf/whatsapp/accounts')
    return { data: { accounts: owned, capabilities } };
  if (url === '/api/auth/leaf/whatsapp/features')
    return { data: { connections: false, dailySummary: false, manualSend: false } };
  for (const selected of owned) {
    const root = `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(selected.id)}`;
    if (url === `${root}/chats/preferred`) return { data: { items: [], nextCursor: null } };
    if (url === `${root}/connection`)
      return {
        data: {
          connection: {
            accountId: selected.id,
            phase: 'stopped',
            desiredRunning: false,
            verifiedConnected: false,
          },
        },
      };
  }
  throw new Error(`UNEXPECTED_WORKSPACE_GET:${url}`);
}

const companyAccount: WhatsAppAccount = {
  id: '12345678-1234-1234-1234-123456789abc',
  kind: 'company',
  label: 'Company number',
  revision: 1,
  phoneNumber: '+12025550123',
  assignedToCurrentUser: true,
  receivingEnabled: true,
  settings: { ...account.settings },
};

test('one assigned company number opens directly without account or policy controls', async () => {
  mockWorkspaceAccounts([companyAccount, account]);
  const post = jest.spyOn(axios, 'post');
  const patch = jest.spyOn(axios, 'patch');
  mount(<Workspace />);
  expect(
    await screen.findByText('No chats have been captured for this account.'),
  ).toBeInTheDocument();
  expect(screen.getByText(companyAccount.phoneNumber!)).toBeInTheDocument();
  expect(
    within(screen.getByRole('main').querySelector('header')!).queryByRole('combobox'),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(screen.queryByText(account.label)).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
});

test('several assigned company numbers require administrator resolution instead of a personal picker', async () => {
  mockWorkspaceAccounts([
    companyAccount,
    { ...companyAccount, id: '12345678-1234-1234-1234-123456789abe', phoneNumber: '+12025550124' },
  ]);
  mount(<Workspace />);
  expect(
    await screen.findByText(translation.com_ui_whatsapp_company_setup_ambiguous),
  ).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
});

test('old personal archives do not become a default company connection', async () => {
  mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  expect(
    await screen.findByText(translation.com_ui_whatsapp_company_setup_ambiguous),
  ).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
});

test('failed account loading shows a safe retry state', async () => {
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('PRIVATE_DATABASE_DIAGNOSTIC'));
  mount(<Workspace />);
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  expect(screen.queryByText('PRIVATE_DATABASE_DIAGNOSTIC')).not.toBeInTheDocument();
});

test('renders original source text safely and attachment metadata without preview media', () => {
  const { container } = mount(
    <Message
      message={{
        ...message,
        media: {
          type: 'image',
          filename: 'source.jpg',
          caption: '<b>original caption</b>',
          mimeType: 'image/jpeg',
        },
      }}
    />,
  );
  const text = screen.getByText(/original text/);
  expect(text.textContent).toBe(message.text);
  expect(screen.getByText('<b>original caption</b>')).toBeInTheDocument();
  expect(screen.getByRole('article', { name: 'Incoming' })).toHaveClass('mr-auto');
  expect(screen.queryByText('Incoming')).not.toBeInTheDocument();
  expect(screen.getByText('source.jpg')).toBeInTheDocument();
  expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
  expect(container.querySelector('img, audio, video, iframe, script')).toBeNull();
});

test('only outgoing messages expose the delete action', async () => {
  const remove = jest.fn();
  const outgoing = { ...message, fromMe: true };
  const view = mount(<Message message={outgoing} onDelete={remove} />);
  await userEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(remove).toHaveBeenCalledWith(outgoing);
  view.unmount();
  mount(<Message message={message} onDelete={remove} />);
  expect(screen.queryByRole('button', { name: 'Message actions' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
});

test('renders outbound audio metadata explicitly without fake playback', () => {
  const { container } = mount(
    <Message
      message={{
        ...message,
        fromMe: true,
        text: undefined,
        media: { type: 'audio', mimeType: 'audio/ogg' },
      }}
    />,
  );
  expect(screen.getByRole('article', { name: 'Outgoing' })).toHaveClass('ml-auto');
  expect(screen.queryByText('Outgoing')).not.toBeInTheDocument();
  expect(screen.getByText('Attachment: audio')).toBeInTheDocument();
  expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
  expect(container.querySelector('audio, source')).toBeNull();
});

test.each([
  { type: 'image', playable: true },
  { type: 'audio', playable: true },
  { type: 'video', playable: true },
  { type: 'gif', playable: true },
  { type: 'sticker', playable: true },
  { type: 'document', playable: true },
])(
  'owned $type preserves source metadata and suppresses only playable attachment labels',
  async ({ type, playable }) => {
    const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('OWNED_MEDIA_SOURCE_FAILED'));
    const post = jest.spyOn(axios, 'post');
    const { container } = mount(
      <Message
        mediaOwner={{ userId: 'user-A', accountId: 'personal' }}
        message={{
          ...message,
          media: { type, filename: 'original.bin', caption: '<b>original caption</b>' },
        }}
      />,
    );
    expect(screen.getByText(/original text/).textContent).toBe(message.text);
    expect(screen.getByText('<b>original caption</b>')).toBeInTheDocument();
    expect(screen.getByText('original.bin')).toBeInTheDocument();
    if (type === 'document') expect(screen.queryByText('Attachment details')).toBeNull();
    else
      expect(screen.getByText('Attachment details').closest('details')).not.toHaveAttribute('open');
    if (type === 'audio') {
      expect(
        screen.getByRole('button', { name: translation.com_ui_whatsapp_media_play }),
      ).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Transcribe' })).toBeNull();
      expect(get).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } else if (playable) {
      act(() => {
        for (const show of mediaVisibility.values()) show();
      });
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
      expect(screen.queryByText(`Attachment: ${type}`)).not.toBeInTheDocument();
      expect(screen.queryByText('Attachment processing is not connected')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(
        translation.com_ui_whatsapp_media_unavailable,
      );
      expect(screen.queryByText('OWNED_MEDIA_SOURCE_FAILED')).not.toBeInTheDocument();
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith(
        '/api/auth/leaf/whatsapp/accounts/personal/chats/room/messages/m1/media',
        {
          responseType: 'blob',
          timeout: 50_000,
          signal: expect.any(AbortSignal),
        },
      );
    } else {
      expect(screen.getByText('Attachment: document')).toBeInTheDocument();
      expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(get).not.toHaveBeenCalled();
    }
    expect(
      container.querySelector('img, audio, video, source, iframe, object, embed, [src]'),
    ).toBeNull();
    expect(post).not.toHaveBeenCalled();
  },
);

test.each([
  { caption: 'Original https://example.com/caption', duplicate: true },
  { caption: 'Original https://example.com/caption ', duplicate: false },
  { caption: 'Original https://example.com/caption\n', duplicate: false },
  { caption: 'Different caption https://example.com/other', duplicate: false },
])(
  'deduplicates only an exactly identical caption and preserves other caption text %#',
  ({ caption, duplicate }) => {
    const text = 'Original https://example.com/caption';
    mount(<Message message={{ ...message, text, media: { type: 'image', caption } }} />);
    const article = screen.getByRole('article', { name: 'Incoming' });
    expect(
      Array.from(article.querySelectorAll('p.whitespace-pre-wrap')).map((item) => item.textContent),
    ).toEqual(duplicate ? [text] : [text, caption]);
    expect(within(article).getAllByRole('link')).toHaveLength(duplicate ? 2 : 3);
    expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
    expect(article.querySelector('img, video, audio, source, iframe, object, embed')).toBeNull();
  },
);

test.each([
  { text: 'Photo', count: 2 },
  { text: 'https://user:secret@example.com/private', count: 2 },
  { text: 'Body https://example.com/body', count: 3 },
])('caption creates one URL card only when the body has no safe URL %#', ({ text, count }) => {
  const { container } = mount(
    <Message
      message={{
        ...message,
        text,
        media: { type: 'image', caption: 'https://example.com/caption' },
      }}
    />,
  );
  expect(screen.getAllByRole('link')).toHaveLength(count);
  expect(container.querySelectorAll('p.whitespace-pre-wrap')[0].textContent).toBe(text);
  expect(
    screen.getByRole('link', { name: count === 2 ? 'example.com /caption' : 'example.com /body' }),
  ).toBeInTheDocument();
  expect(container.querySelector('img, iframe, [src]')).toBeNull();
});

test('attachment details start collapsed and reveal literal filename and MIME without requesting media', async () => {
  const filename = '<img src=https://example.com/private.jpg> original.jpg';
  const mimeType = 'image/jpeg';
  const get = jest.spyOn(axios, 'get');
  const post = jest.spyOn(axios, 'post');
  const { container } = mount(
    <Message
      message={{
        ...message,
        text: undefined,
        media: {
          type: 'image',
          filename,
          mimeType,
          caption: 'Original caption https://example.com/source.jpg',
        },
      }}
    />,
  );
  const summary = screen.getByText('Attachment details');
  const details = summary.closest('details');
  expect(details).not.toHaveAttribute('open');
  expect(screen.getByText(filename).textContent).toBe(filename);
  expect(screen.getByText(filename)).not.toBeVisible();
  expect(screen.getByText(mimeType)).not.toBeVisible();
  expect(screen.getByRole('link', { name: 'https://example.com/source.jpg' })).toHaveAttribute(
    'href',
    'https://example.com/source.jpg',
  );
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.getByText('Attachment processing is not connected')).toBeVisible();
  await userEvent.click(summary);
  expect(details).toHaveAttribute('open');
  expect(screen.getByText(filename)).toBeVisible();
  expect(screen.getByText(mimeType)).toBeVisible();
  expect(
    container.querySelector('img, video, audio, source, iframe, object, embed, [src]'),
  ).toBeNull();
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('compact bubbles hide direct-chat IDs, preserve group senders and never fabricate delivery', () => {
  const { rerender, container } = mount(
    <Message message={{ ...message, senderId: 'sender@s.whatsapp.net' }} />,
  );
  const received = screen.getByRole('article', { name: 'Incoming' });
  expect(received).toHaveClass('mr-auto', 'text-sm', 'py-2', 'bg-surface-primary');
  expect(screen.queryByText('sender@s.whatsapp.net')).not.toBeInTheDocument();
  expect(received.querySelector('time')).toHaveAttribute('dateTime', message.timestamp);
  expect(received.querySelector('time')).toHaveAttribute('title');
  expect(container.querySelector('input, textarea')).toBeNull();
  rerender(
    <I18nextProvider i18n={i18n}>
      <Message message={{ ...message, chatId: 'group@g.us', senderId: 'sender@s.whatsapp.net' }} />
    </I18nextProvider>,
  );
  expect(screen.getByText('sender@s.whatsapp.net')).toBeInTheDocument();
  expect(container.querySelector('img, svg[data-delivery], audio')).toBeNull();
});
