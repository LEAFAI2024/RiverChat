import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { Message, ResolvedMessage } from './Conversation';
import translation from '~/locales/en/translation.json';

jest.unmock('react-i18next');
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    isAuthenticated: true,
    user: { id: 'presentation-user', provider: 'leaf' },
  }),
}));
jest.mock('~/components/Nav/Settings/Dialog', () => ({ __esModule: true, default: () => null }));
jest.mock('librechat-data-provider/react-query', () => ({}));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('../../../../../packages/client/src/components/Tooltip.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../../packages/client/src/components/Dialog'),
  ...jest.requireActual('../../../../../packages/client/src/components/Table'),
}));

const i18n = i18next.createInstance();
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const source: WhatsAppMessage = {
  id: 'quoted-source',
  chatId: 'presentation@g.us',
  timestamp: '2026-10-08T01:00:00Z',
  fromMe: false,
  text: 'Exact original',
};
const reply: WhatsAppMessage = {
  ...source,
  id: 'reply-source',
  senderName: 'Captured sender',
  replyTo: { messageId: source.id },
  text: `> ${source.text}\n  Reply body\n(message)`,
};
let client: QueryClient;

beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  beginLeafSession('presentation-user');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_PRESENTATION_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_PRESENTATION_POST'));
});
afterEach(() => {
  cleanup();
  client.clear();
  lockActiveLeafSession();
  jest.restoreAllMocks();
});
afterAll(() => {
  if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
  else Reflect.deleteProperty(globalThis, 'crypto');
});

function mount(props: Parameters<typeof Message>[0]) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Message {...props} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function body() {
  return screen.getByRole('article').querySelector('[data-whatsapp-text]')?.textContent;
}

function bodyLines() {
  return body()
    ?.split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

test('incoming and outgoing captured Markdown tables and bold render without changing the message', () => {
  const message = Object.freeze({
    ...source,
    text: '**Report**\n\n| Field | Value |\n| --- | --- |\n| Status | Ready |',
  });
  const view = mount({ message });
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(screen.getByText('Report').tagName).toBe('STRONG');
  view.unmount();
  mount({ message: { ...message, fromMe: true } });
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(message.text).toContain('**Report**');
  expect(axios.post).not.toHaveBeenCalled();
});

test('long incoming and outgoing messages expand locally without changing source or sending', () => {
  const text = 'Original message\n'.repeat(40);
  const message = Object.freeze({ ...source, text });
  const view = mount({ message });
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(screen.getByRole('article').querySelector('p.whitespace-pre-wrap')?.textContent).toBe(
    text,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  expect(message.text).toBe(text);
  expect(axios.post).not.toHaveBeenCalled();
  view.unmount();
  mount({ message: { ...message, fromMe: true } });
  expect(screen.getByRole('button', { name: 'Read more' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(screen.getByRole('article').querySelector('p.whitespace-pre-wrap')?.textContent).toBe(
    text,
  );
  expect(axios.post).not.toHaveBeenCalled();
});

test.each(['Exact original', 'First line\nSecond line', '  Exact original  ', '(message)'])(
  'deduplicates the exact source prefix once without trimming: %j',
  (text) => {
    const quoted = { ...source, text };
    const original = Object.freeze({
      ...reply,
      text: `> ${text}\n> ${text}\n  Reply body\n(message)`,
    });
    const before = JSON.stringify(original);
    const onReply = jest.fn();
    const onQuote = jest.fn();
    mount({ message: original, quotedMessage: quoted, onReply, onQuote });
    expect(bodyLines()).toEqual([
      ...text.split('\n').map((line) => line.trim()),
      'Reply body',
      '(message)',
    ]);
    expect(screen.getByRole('article').querySelectorAll('blockquote')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'View quoted message' }).textContent).toContain(text);
    fireEvent.click(
      screen.getByRole('button', { name: translation.com_ui_whatsapp_message_actions }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(onReply.mock.calls[0][0]).toBe(original);
    fireEvent.click(screen.getByRole('button', { name: 'View quoted message' }));
    expect(onQuote).toHaveBeenCalledWith(source.id);
    expect(JSON.stringify(original)).toBe(before);
  },
);

test.each([
  ['unresolved', undefined, reply],
  ['different chat', { ...source, chatId: 'other@g.us' }, reply],
  ['different ID', { ...source, id: 'other-source' }, reply],
  ['empty quote', { ...source, text: '' }, reply],
  ['whitespace-only quote', { ...source, text: ' \t ' }, { ...reply, text: '>  \t \n  Body ' }],
  ['absent quote text', { ...source, text: undefined }, reply],
  ['no reply metadata', source, { ...reply, replyTo: undefined }],
  ['leading space', source, { ...reply, text: ` ${reply.text}` }],
  ['different case', source, { ...reply, text: '> exact original\nReply' }],
  ['different quote whitespace', source, { ...reply, text: '> Exact original \nReply' }],
  ['CRLF mismatch', source, { ...reply, text: '> Exact original\r\nReply' }],
  ['prefix in middle', source, { ...reply, text: `Body\n${reply.text}` }],
] satisfies Array<[string, WhatsAppMessage | undefined, WhatsAppMessage]>)(
  'preserves the original body for %s',
  (_label, quotedMessage, message) => {
    const before = JSON.stringify(message);
    mount({ message, quotedMessage });
    expect(bodyLines()).toEqual(
      message.text
        ?.split(/\r?\n/)
        .map((line) => line.replace(/^\s*> ?/, '').trim())
        .filter(Boolean),
    );
    expect(JSON.stringify(message)).toBe(before);
  },
);

test('preserves a literal (message) without quote metadata', () => {
  mount({ message: { ...source, text: '(message)' } });
  expect(body()).toBe('(message)');
});

test('distinguishes a quoted reply without exposing the internal message ID', () => {
  mount({ message: reply, onQuote: jest.fn() });
  const quote = screen.getByRole('button', { name: 'View quoted message' });
  expect(quote).toHaveTextContent('Quoted message');
  expect(quote).not.toHaveTextContent(source.id);
  expect(quote.firstElementChild).toHaveClass('bg-surface-secondary');
  expect(body()).toContain('Reply body');
});

test('uses a separately captured reply body without changing its original display text', () => {
  const message = {
    ...reply,
    text: '> Multi-line excerpt\nActual reply',
    replyText: 'Actual reply',
  };
  const before = JSON.stringify(message);
  mount({ message });
  expect(body()).toBe('Actual reply');
  expect(JSON.stringify(message)).toBe(before);
});

test('does not show quoted display text as the body of a media-only reply', () => {
  mount({
    message: {
      ...reply,
      text: '> Quoted text\nSent image',
      replyText: null,
      media: { type: 'image' },
    },
  });
  expect(body()).toBeUndefined();
});

test('identifies a quoted image when its original message has no text', () => {
  mount({
    message: reply,
    quotedMessage: { ...source, text: undefined, media: { type: 'image' } },
    onQuote: jest.fn(),
  });
  expect(screen.getByRole('button', { name: 'View quoted message' })).toHaveTextContent(
    'WhatsApp image',
  );
});

test('previews the actual body when the quoted message is itself a reply', () => {
  mount({
    message: reply,
    quotedMessage: {
      ...source,
      replyTo: { messageId: 'earlier' },
      text: '> Earlier message\nActual quoted reply',
      replyText: 'Actual quoted reply',
    },
    onQuote: jest.fn(),
  });
  const quote = screen.getByRole('button', { name: 'View quoted message' });
  expect(quote).toHaveTextContent('Actual quoted reply');
  expect(quote).not.toHaveTextContent('Earlier message');
});

test('previews the attachment when the quoted reply has no text body', () => {
  mount({
    message: reply,
    quotedMessage: {
      ...source,
      replyTo: { messageId: 'earlier' },
      text: '> Earlier message\nSent image',
      replyText: null,
      media: { type: 'image' },
    },
    onQuote: jest.fn(),
  });
  const quote = screen.getByRole('button', { name: 'View quoted message' });
  expect(quote).toHaveTextContent('WhatsApp image');
  expect(quote).not.toHaveTextContent('Earlier message');
});

test('loads an older quoted message and removes only its exact duplicated prefix', async () => {
  jest.mocked(axios.get).mockResolvedValue({ data: { ...source, senderName: 'Original sender' } });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <ResolvedMessage
          userId="presentation-user"
          accountId="personal-account"
          message={reply}
          onQuote={jest.fn()}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await waitFor(() => expect(screen.getByText('Original sender')).toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'View quoted message' })).toHaveTextContent(
    'Exact original',
  );
  expect(body()).toBe('  Reply body\n(message)');
  expect(axios.get).toHaveBeenCalledTimes(1);
  expect(axios.post).not.toHaveBeenCalled();
});

test('does not fetch an older quoted message before its reply is visible', async () => {
  const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
  let callback: IntersectionObserverCallback | undefined;
  class Observer {
    constructor(fn: IntersectionObserverCallback) {
      callback = fn;
    }

    observe() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: Observer,
  });
  try {
    jest.mocked(axios.get).mockResolvedValue({ data: source });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <ResolvedMessage
            userId="presentation-user"
            accountId="personal-account"
            message={reply}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(axios.get).not.toHaveBeenCalled();
    act(() =>
      callback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    await waitFor(() => expect(axios.get).toHaveBeenCalledTimes(1));
  } finally {
    if (originalObserver)
      Object.defineProperty(globalThis, 'IntersectionObserver', originalObserver);
    else Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  }
});

test('reuses an already loaded original without another request', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <ResolvedMessage
          userId="presentation-user"
          accountId="personal-account"
          message={reply}
          quotedMessage={source}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(body()).toBe('  Reply body\n(message)');
  expect(axios.get).not.toHaveBeenCalled();
});

test('preserves literal whitespace in the body after removing an exact quote prefix', () => {
  mount({ message: { ...reply, text: `> ${source.text}\n \t \n ` }, quotedMessage: source });
  expect(body()).toBe(' \t \n ');
});

test('does not render a media caption twice when it matches the reply body after quote removal', () => {
  const message: WhatsAppMessage = {
    ...reply,
    text: `> ${source.text}\nShared caption and reply body`,
    media: { type: 'image', caption: 'Shared caption and reply body' },
  };
  mount({ message, quotedMessage: source });
  expect(body()).toBe('Shared caption and reply body');
  expect(screen.getAllByText('Shared caption and reply body')).toHaveLength(1);
});

test('a removed quote URL does not suppress the caption URL card or change source JSON', () => {
  const quoted = { ...source, text: 'https://example.test/quoted' };
  const message = {
    ...reply,
    text: `> ${quoted.text}\nReply body`,
    media: { type: 'image', caption: 'https://example.test/caption' },
  };
  const before = JSON.stringify(message);
  mount({ message, quotedMessage: quoted });
  expect(body()).toBe('Reply body');
  expect(screen.getByRole('link', { name: 'example.test /caption' })).toHaveAttribute(
    'href',
    message.media.caption,
  );
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(JSON.stringify(message)).toBe(before);
});

test.each([false, true])(
  'audio wrap retains source text, caption, metadata and reply, owned=%s',
  (owned) => {
    const message: WhatsAppMessage = {
      ...reply,
      text: `> ${source.text}\nSent audio`,
      forwarded: true,
      media: {
        type: 'audio',
        caption: '  User caption\n(message)',
        filename: 'original.ogg',
        mimeType: 'audio/ogg',
      },
    };
    const before = JSON.stringify(message);
    const onReply = jest.fn();
    mount({
      message,
      quotedMessage: source,
      onQuote: jest.fn(),
      onReply,
      onForward: jest.fn(),
      mediaOwner: owned
        ? { userId: 'presentation-user', accountId: 'presentation-account' }
        : undefined,
    });
    const article = screen.getByRole('article');
    const details = article.querySelector('details')!;
    const wrap = details.parentElement!;
    const time = article.querySelector('time')!;
    expect(wrap).toHaveClass('flex', 'flex-wrap', 'min-w-0');
    expect(time.parentElement?.parentElement).toBe(wrap);
    expect(body()).toBe('Sent audio');
    expect(screen.getByText('User caption (message)').textContent).toBe(message.media?.caption);
    expect(details.textContent).toContain('original.ogg');
    expect(details.textContent).toContain('audio/ogg');
    expect(time).toHaveAttribute('datetime', message.timestamp);
    expect(screen.getByText('Captured sender')).toBeInTheDocument();
    expect(screen.getByText('Forwarded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View quoted message' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Forward' })).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: translation.com_ui_whatsapp_message_actions }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(onReply.mock.calls[0][0]).toBe(message);
    expect(JSON.stringify(message)).toBe(before);
    if (owned)
      expect(
        screen.getByRole('button', { name: 'Play voice message' }).closest('.min-h-5')
          ?.parentElement,
      ).toBe(wrap);
    else expect(screen.getByText('Attachment: audio')).toBeInTheDocument();
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('non-audio keeps its separate footer and original forward callback', () => {
  const message = {
    ...source,
    media: { type: 'image', caption: 'Image caption', filename: 'original.jpg' },
  };
  const onForward = jest.fn();
  mount({ message, onForward, onReply: jest.fn() });
  const article = screen.getByRole('article');
  const details = article.querySelector('details')!;
  expect(details.parentElement).toHaveClass('space-y-1');
  expect(article.querySelector('time')?.parentElement?.parentElement).toBe(article);
  expect(screen.getByText('Image caption')).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_message_actions }),
  );
  const menu = screen.getByRole('dialog');
  expect(menu).toBeVisible();
  expect(menu).not.toHaveClass('opacity-0');
  expect(screen.getByRole('button', { name: 'Forward' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reply' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  expect(onForward.mock.calls[0][0]).toBe(message);
});
