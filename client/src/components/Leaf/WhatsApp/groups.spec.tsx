import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type {
  WhatsAppMessage,
  WhatsAppPreferredChat,
} from '../../../../../packages/data-provider/src/whatsapp';
import type { WhatsAppGroupInfo } from '../../../../../packages/data-provider/src/whatsappGroup';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import Conversation, { Message, QuotePreview } from './Conversation';
import translation from '~/locales/en/translation.json';
import GroupInfo from './GroupInfo';
import Chats from './Chats';

jest.mock('./PhotoAlbum', () => ({ __esModule: true, default: () => null }));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const accountId = 'personal/a';
const groupId = 'room/a@g.us';
const stamp = '2026-10-07T01:00:00Z';
const group: WhatsAppGroupInfo = {
  id: groupId,
  name: 'Source group',
  ownerId: 'second@s.whatsapp.net',
  updatedAt: stamp,
  source: 'local_wacli_store',
  participants: [
    { id: 'person@s.whatsapp.net', name: 'Source Alice', role: 'admin' },
    { id: 'second@s.whatsapp.net', name: 'Source Bob', role: 'superadmin' },
    { id: 'third@s.whatsapp.net', role: 'member' },
  ],
};
const message = (
  id: string,
  chatId = groupId,
  senderId = 'person@s.whatsapp.net',
): WhatsAppMessage => ({
  id,
  chatId,
  senderId,
  timestamp: stamp,
  fromMe: false,
  text: `Text ${id}`,
});
function mount(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </I18nextProvider>
  );
  return { client, ...render(children, { wrapper }) };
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
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_GROUP_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNAUTHORIZED_POST'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('same person in two groups and one direct chat stays three chats; server filters switch from head', async () => {
  const chats = [
    {
      id: groupId,
      title: 'Alice group one',
      lastMessageAt: stamp,
      mode: null,
      preferences: {
        chatId: groupId,
        pinned: false,
        dailySummaryEnabled: false,
        readPosition: null,
        unreadCount: null,
        unreadScope: 'captured_history',
      },
    },
    {
      id: 'room/b@g.us',
      title: 'Alice group two',
      lastMessageAt: stamp,
      mode: null,
      preferences: {
        chatId: 'room/b@g.us',
        pinned: false,
        dailySummaryEnabled: false,
        readPosition: null,
        unreadCount: null,
        unreadScope: 'captured_history',
      },
    },
    {
      id: 'person@s.whatsapp.net',
      title: 'Alice direct',
      lastMessageAt: stamp,
      mode: null,
      preferences: {
        chatId: 'person@s.whatsapp.net',
        pinned: false,
        dailySummaryEnabled: false,
        readPosition: null,
        unreadCount: null,
        unreadScope: 'captured_history',
      },
    },
  ] satisfies WhatsAppPreferredChat[];
  const get = jest.mocked(axios.get).mockImplementation(async (url) => {
    const endpoint = new URL(url, 'http://synthetic.invalid');
    if (endpoint.pathname !== '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred')
      throw new Error(`UNEXPECTED_PREFERRED_CHAT_GET:${url}`);
    if (url.endsWith('kind=group')) return { data: { items: chats.slice(0, 2), nextCursor: null } };
    if (url.endsWith('kind=direct')) return { data: { items: chats.slice(2), nextCursor: null } };
    return { data: { items: chats, nextCursor: null } };
  });
  const select = jest.fn();
  mount(<Chats userId="user-A" accountId={accountId} select={select} />);
  for (const chat of chats)
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(chat.title) }));
  expect(select.mock.calls.map(([chat]) => chat.id)).toEqual(chats.map((chat) => chat.id));
  fireEvent.click(screen.getByRole('button', { name: 'Groups' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /Alice direct/ })).not.toBeInTheDocument(),
  );
  expect(await screen.findByRole('button', { name: /Alice group two/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Individuals' }));
  expect(await screen.findByRole('button', { name: /Alice direct/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Alice group one/ })).not.toBeInTheDocument();
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?kind=group',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?kind=direct',
  ]);
});

test('group speakers use source names or stable IDs; direct chat never shows a group speaker label', () => {
  mount(
    <>
      <Message message={{ ...message('a'), senderName: 'Source Alice', forwarded: true }} />
      <Message message={message('b', 'room/b@g.us', 'second@s.whatsapp.net')} />
      <Message message={message('c', 'person@s.whatsapp.net')} />
      <Message message={message('d', groupId, groupId)} />
    </>,
  );
  const articles = screen.getAllByRole('article');
  expect(within(articles[0]).getByText('Source Alice')).toBeInTheDocument();
  expect(within(articles[0]).getByText('Forwarded')).toBeInTheDocument();
  expect(within(articles[1]).getByText('second@s.whatsapp.net')).toBeInTheDocument();
  expect(within(articles[2]).queryByText('person@s.whatsapp.net')).not.toBeInTheDocument();
  expect(within(articles[3]).getByText('Sender not recorded')).toBeInTheDocument();
  expect(within(articles[3]).queryByText(groupId)).not.toBeInTheDocument();
});

test('inspector shows source roles, timestamp and captured count, searching all members including unnamed IDs', async () => {
  jest.mocked(axios.get).mockResolvedValue({ data: group });
  mount(
    <GroupInfo
      userId="user-A"
      accountId={accountId}
      chatId={groupId}
      open
      onOpenChange={jest.fn()}
    />,
  );
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByText('Source group');
  expect(within(dialog).getByText('3 captured member records')).toBeInTheDocument();
  expect(within(dialog).getByText(/not a complete live member list/)).toBeInTheDocument();
  const owner = within(dialog).getByLabelText('Group owner (snapshot)');
  expect(within(owner).getByText('Source Bob')).toBeInTheDocument();
  expect(within(owner).getByText('second@s.whatsapp.net')).toBeInTheDocument();
  expect(dialog.querySelector('time')).toHaveAttribute('datetime', stamp);
  expect(within(dialog).getByText('Admin (snapshot)')).toBeInTheDocument();
  expect(within(dialog).getByText('Super admin (snapshot)')).toBeInTheDocument();
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'third@' } });
  expect(within(dialog).getByText('third@s.whatsapp.net')).toBeInTheDocument();
  expect(within(dialog).queryByText('Source Alice')).not.toBeInTheDocument();
  expect(jest.mocked(axios.post)).not.toHaveBeenCalled();
  act(() => lockActiveLeafSession());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('inspector shows the source owner ID when it is not present in the captured member snapshot', async () => {
  jest.mocked(axios.get).mockResolvedValue({
    data: { ...group, ownerId: 'unmatched-owner@s.whatsapp.net' },
  });
  mount(
    <GroupInfo
      userId="user-A"
      accountId={accountId}
      chatId={groupId}
      open
      onOpenChange={jest.fn()}
    />,
  );
  const owner = await within(await screen.findByRole('dialog')).findByLabelText(
    'Group owner (snapshot)',
  );
  expect(within(owner).getByText('unmatched-owner@s.whatsapp.net')).toBeInTheDocument();
  expect(within(owner).queryByText('Source Bob')).not.toBeInTheDocument();
});

test.each(['empty', 'failure'] as const)(
  'inspector %s does not invent a group name or members',
  async (state) => {
    if (state === 'empty')
      jest
        .mocked(axios.get)
        .mockResolvedValue({ data: { ...group, name: undefined, participants: [] } });
    else jest.mocked(axios.get).mockRejectedValue(new Error('WHATSAPP_GROUP_NOT_FOUND'));
    mount(
      <GroupInfo
        userId="user-A"
        accountId={accountId}
        chatId={groupId}
        open
        onOpenChange={jest.fn()}
      />,
    );
    if (state === 'empty') {
      expect(
        await screen.findByText('No member records are available in this snapshot.'),
      ).toBeInTheDocument();
      expect(screen.getAllByText(groupId).length).toBeGreaterThan(0);
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'WhatsApp is temporarily unavailable.',
      );
      expect(screen.queryByText(/captured member records/)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('Source group')).not.toBeInTheDocument();
  },
);

test('unloaded exact quote preview displays the original or an explicit retrieval failure', async () => {
  const get = jest
    .mocked(axios.get)
    .mockResolvedValueOnce({
      data: { ...message('quote/a'), text: 'Exact original', senderName: 'Source Alice' },
    })
    .mockRejectedValueOnce(new Error('WHATSAPP_MESSAGE_NOT_FOUND'));
  const { rerender } = mount(
    <QuotePreview
      userId="user-A"
      accountId={accountId}
      chatId={groupId}
      messageId="quote/a"
      close={jest.fn()}
    />,
  );
  expect(await screen.findByText('Exact original')).toBeInTheDocument();
  expect(get.mock.calls[0][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/room%2Fa%40g.us/messages/quote%2Fa',
  );
  rerender(
    <QuotePreview
      userId="user-A"
      accountId={accountId}
      chatId={groupId}
      messageId="missing"
      close={jest.fn()}
    />,
  );
  expect(screen.queryByText('Exact original')).not.toBeInTheDocument();
  expect(
    await screen.findByText(
      "The quoted message could not be retrieved from this chat's captured history.",
    ),
  ).toBeInTheDocument();
});

test('quote preview resolves the original sender and text when the message is itself a reply', async () => {
  const original = { ...message('original'), text: 'Original text', senderName: 'Source Alice' };
  const reply = {
    ...message('reply'),
    replyTo: { messageId: original.id },
    text: '> Original text\nReply text',
  };
  const get = jest.mocked(axios.get).mockImplementation(async (url) => {
    if (url.endsWith('/messages/reply')) return { data: reply };
    if (url.endsWith('/messages/original')) return { data: original };
    throw new Error('UNEXPECTED_GET');
  });
  mount(
    <QuotePreview
      userId="user-A"
      accountId={accountId}
      chatId={groupId}
      messageId="reply"
      close={jest.fn()}
    />,
  );
  expect(await screen.findByText('Source Alice')).toBeInTheDocument();
  expect(screen.getByText('Original text')).toBeInTheDocument();
  expect(screen.getByText('Reply text')).toBeInTheDocument();
  expect(screen.queryByText('> Original text')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(2);
});

test('group header opens inspector outside composer; loaded quotes scroll to exact DOM anchor without requesting history', async () => {
  const original = { ...message('original/a'), senderName: 'Source Alice' };
  const reply = { ...message('reply'), replyTo: { messageId: original.id }, text: 'Reply text' };
  const get = jest.mocked(axios.get).mockImplementation(async (url) => {
    if (url.endsWith('/timeline'))
      return {
        data: {
          items: [original, reply].map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    if (url.endsWith('/features'))
      return { data: { connections: false, dailySummary: false, manualSend: false } };
    if (url.endsWith('/group')) return { data: group };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  const scroll = jest.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scroll,
  });
  const { container } = mount(
    <Conversation
      userId="user-A"
      accountId={accountId}
      chat={{ id: groupId, title: 'Source group', lastMessageAt: stamp, mode: null }}
      back={jest.fn()}
    />,
  );
  await screen.findByText('Reply text');
  fireEvent.click(screen.getByRole('button', { name: 'View quoted message' }));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll.mock.contexts[0]).toBe(container.querySelector('li[data-message-id="original/a"]'));
  expect(get.mock.calls.some(([url]) => url.endsWith('/messages/original%2Fa'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Group info' }));
  await within(await screen.findByRole('dialog')).findByText('3 captured member records');
  expect(container.querySelector('footer [role="dialog"]')).toBeNull();
  expect(jest.mocked(axios.post)).not.toHaveBeenCalled();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

test('quote to a photo album member scrolls to its containing message row', async () => {
  const first = { ...message('photo-one'), media: { type: 'image' } };
  const second = { ...message('photo-two'), media: { type: 'image' } };
  const reply = {
    ...message('reply'),
    timestamp: '2026-10-07T01:00:02Z',
    text: 'Reply to the second photo',
    replyTo: { messageId: second.id },
  };
  const get = jest.mocked(axios.get).mockImplementation(async (url) => {
    if (url.endsWith('/timeline'))
      return {
        data: {
          items: [first, second, reply].map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    if (url.endsWith('/features'))
      return { data: { connections: false, dailySummary: false, manualSend: false } };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  const scroll = jest.fn();
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollIntoView',
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scroll,
  });
  try {
    const { container } = mount(
      <Conversation
        userId="user-A"
        accountId={accountId}
        chat={{ id: groupId, title: 'Source group', lastMessageAt: reply.timestamp, mode: null }}
        back={jest.fn()}
        mediaEnabled
      />,
    );
    await screen.findByText(reply.text);
    fireEvent.click(screen.getByRole('button', { name: 'View quoted message' }));
    const albumRow = container.querySelector('li[data-message-id="photo-one"]');
    expect(albumRow).toHaveAttribute('data-message-ids', JSON.stringify([first.id, second.id]));
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(albumRow);
    expect(
      get.mock.calls.some(([url]) => url.endsWith(`/messages/${encodeURIComponent(second.id)}`)),
    ).toBe(false);
  } finally {
    if (originalScrollIntoView)
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

test('second photo retains its own quote and forwarded badge without merging into the first photo', async () => {
  const original = {
    ...message('original'),
    senderName: 'Source Alice',
    text: '> original source prefix stays',
  };
  const first = { ...message('photo-one'), media: { type: 'image' }, text: 'First photo' };
  const second = {
    ...message('photo-two'),
    media: { type: 'image' },
    text: '> original source prefix stays\nSecond photo',
    replyTo: { messageId: original.id },
    forwarded: true,
  };
  jest.mocked(axios.get).mockImplementation(async (url) => {
    if (url.endsWith('/timeline'))
      return {
        data: {
          items: [original, first, second].map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    if (url.endsWith('/features'))
      return { data: { connections: false, dailySummary: false, manualSend: false } };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  mount(
    <Conversation
      userId="user-A"
      accountId={accountId}
      chat={{ id: groupId, lastMessageAt: stamp, mode: null }}
      back={jest.fn()}
      mediaEnabled
    />,
  );
  const content = await screen.findByText(
    (_text, element) => element?.tagName === 'P' && !!element.textContent?.includes('Second photo'),
  );
  const secondPhoto = content.closest('article');
  if (!secondPhoto) throw new Error('SECOND_PHOTO_NOT_RENDERED');
  expect(within(secondPhoto).getByText('Forwarded')).toBeInTheDocument();
  expect(
    within(secondPhoto).getByRole('button', { name: 'View quoted message' }),
  ).toHaveTextContent(original.text);
  const firstPhoto = screen.getByText('First photo').closest('article');
  expect(firstPhoto).not.toBe(secondPhoto);
  expect(screen.queryByRole('button', { name: /View photo album/ })).not.toBeInTheDocument();
});
