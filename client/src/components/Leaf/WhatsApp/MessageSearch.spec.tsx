import { useRef, useState } from 'react';
import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import MessageSearch from './MessageSearch';

// Isolate shared primitives from unrelated application logger/ESM barrel imports.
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
// JSDOM has no layout scrolling; retain real Select behavior with its browser-only method stubbed.
Object.defineProperty(Element.prototype, 'scrollIntoView', {
  value: jest.fn(),
  configurable: true,
});
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const message = {
  id: 'original/id',
  chatId: 'room@g.us',
  timestamp: '2026-10-07T01:00:00Z',
  fromMe: false,
  senderName: 'Source supplier',
  text: '報價',
  media: { type: 'document', filename: 'actual-quote.pdf' },
};
const otherMessage = {
  ...message,
  id: 'original/other',
  timestamp: '2026-10-08T05:10:00Z',
  senderName: 'Second supplier',
  text: 'Invoice ready',
  media: { type: 'document', filename: 'invoice.pdf' },
};
function resultNamePattern(...context: string[]) {
  const escaped = context.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(escaped.join('.*'));
}
function mount(open = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const onSelect = jest.fn();
  const onOpenChange = jest.fn();
  return {
    onSelect,
    onOpenChange,
    ...render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MessageSearch
            userId="user-A"
            accountId="personal"
            chatId={message.chatId}
            open={open}
            onSelect={onSelect}
            onOpenChange={onOpenChange}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    ),
  };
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
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('NO_SEND_ALLOWED'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('limits the submitted search term and explains the limit', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({
    data: { items: [message], nextCursor: null },
  });
  mount();
  await screen.findByText('actual-quote.pdf');
  const search = screen.getByRole('searchbox');
  expect(search).toHaveAttribute('maxlength', '256');
  fireEvent.change(search, { target: { value: 'a'.repeat(257) } });
  expect(screen.getByText('Search is limited to 256 characters.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const url = new URL(String(get.mock.calls[1][0]), 'https://local.test');
  expect(url.searchParams.get('search')).toBe('a'.repeat(256));
});

test.each(['Escape', 'Close'])('returns focus to the trigger after %s', async (action) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [], nextCursor: null } });
  const client = new QueryClient();
  clients.add(client);
  const triggerLabel = 'Open message search';
  function SearchFixture() {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button
          ref={trigger}
          type="button"
          aria-label={triggerLabel}
          onClick={() => setOpen(true)}
        />
        {open && (
          <MessageSearch
            userId="user-A"
            accountId="personal"
            chatId={message.chatId}
            open={open}
            onOpenChange={setOpen}
            onSelect={jest.fn()}
            returnFocusRef={trigger}
          />
        )}
      </>
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <SearchFixture />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const trigger = screen.getByRole('button', { name: triggerLabel });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog');
  if (action === 'Escape') {
    fireEvent.keyDown(within(dialog).getByRole('searchbox'), { key: 'Escape' });
  } else {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  }
  await waitFor(() => expect(trigger).toHaveFocus());
});
test('result buttons expose distinct sender, time and content context and open exact IDs', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [message, otherMessage], nextCursor: null } });
  const { onSelect, onOpenChange } = mount();
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByText('actual-quote.pdf');
  expect(within(dialog).getByText('Source supplier')).toBeInTheDocument();
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '報價%' } });
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(
    new URL(String(get.mock.calls[1][0]), 'https://local.test').searchParams.get('search'),
  ).toBe('報價%');
  const firstResult = await within(dialog).findByRole('button', {
    name: resultNamePattern(
      message.senderName,
      new Date(message.timestamp).toLocaleString(),
      message.media.filename,
      message.text,
    ),
  });
  const secondResult = within(dialog).getByRole('button', {
    name: resultNamePattern(
      otherMessage.senderName,
      new Date(otherMessage.timestamp).toLocaleString(),
      otherMessage.media.filename,
      otherMessage.text,
    ),
  });
  expect(firstResult).toHaveAccessibleName(
    resultNamePattern(
      message.senderName,
      new Date(message.timestamp).toLocaleString(),
      message.media.filename,
      message.text,
    ),
  );
  expect(firstResult).toHaveAccessibleName(/Open original message/);
  expect(secondResult).toHaveAccessibleName(
    resultNamePattern(
      otherMessage.senderName,
      new Date(otherMessage.timestamp).toLocaleString(),
      otherMessage.media.filename,
      otherMessage.text,
    ),
  );
  fireEvent.click(firstResult);
  expect(onSelect).toHaveBeenCalledWith(message.id);
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(axios.post).not.toHaveBeenCalled();
});
test('type filters apply only on Search; result paging is never automatic', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [message], nextCursor: 'next' } });
  mount();
  await screen.findByText('actual-quote.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(new URL(String(get.mock.calls[1][0]), 'https://local.test').searchParams.get('type')).toBe(
    'document',
  );
  expect(await screen.findByRole('button', { name: 'Load more results' })).toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(2);
});
test('genuine source error remains an error and closing performs no search', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('WHATSAPP_SOURCE_UNAVAILABLE'));
  const closed = mount(false);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(get).not.toHaveBeenCalled();
  closed.unmount();
  mount();
  await screen.findByRole('alert');
  expect(screen.queryByText('No matching messages.')).not.toBeInTheDocument();
  act(() => lockActiveLeafSession());
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
});

test('invalid dates replace a previous source error and disable its stale retry action', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('WHATSAPP_SOURCE_UNAVAILABLE'));
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('WHATSAPP_SOURCE_UNAVAILABLE')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();

  fireEvent.change(screen.getByLabelText('After'), { target: { value: '2026-10-08T00:00' } });
  fireEvent.change(screen.getByLabelText('Before'), { target: { value: '2026-10-06T00:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Choose valid dates');
  expect(screen.getByRole('alert')).not.toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('WHATSAPP_SOURCE_UNAVAILABLE')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(1);
});

test('sender and local date boundaries apply together only after explicit Search', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [message], nextCursor: null } });
  mount();
  await screen.findByText('actual-quote.pdf');
  fireEvent.click(screen.getByText('Sender and dates'));
  fireEvent.change(screen.getByLabelText('Sender WhatsApp ID'), {
    target: { value: 'speaker+名@s.whatsapp.net' },
  });
  fireEvent.change(screen.getByLabelText('After'), { target: { value: '2026-10-06T00:00' } });
  fireEvent.change(screen.getByLabelText('Before'), { target: { value: '2026-10-08T00:00' } });
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const params = new URL(String(get.mock.calls[1][0]), 'https://local.test').searchParams;
  expect(params.get('senderId')).toBe('speaker+名@s.whatsapp.net');
  expect(params.get('after')).toBe(new Date('2026-10-06T00:00').toISOString());
  expect(params.get('before')).toBe(new Date('2026-10-08T00:00').toISOString());
  fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
  expect(get).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(
    new URL(String(get.mock.calls[2][0]), 'https://local.test').searchParams.get('senderId'),
  ).toBe('speaker+名@s.whatsapp.net');
  expect(axios.post).not.toHaveBeenCalled();
});

test('reversed date range blocks search and hides prior results until corrected', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [message], nextCursor: null } });
  mount();
  await screen.findByText('actual-quote.pdf');
  fireEvent.change(screen.getByLabelText('After'), { target: { value: '2026-10-08T00:00' } });
  fireEvent.change(screen.getByLabelText('Before'), { target: { value: '2026-10-06T00:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Choose valid dates');
  expect(screen.queryByText('actual-quote.pdf')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('After'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Before'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await screen.findByText('actual-quote.pdf');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('reset clears every draft and applied search filter together', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [message], nextCursor: null } });
  mount();
  await screen.findByText('actual-quote.pdf');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'invoice' } });
  fireEvent.click(screen.getByText('Sender and dates'));
  fireEvent.change(screen.getByLabelText('Sender WhatsApp ID'), {
    target: { value: 'speaker@s.whatsapp.net' },
  });
  fireEvent.change(screen.getByLabelText('After'), { target: { value: '2026-10-06T00:00' } });
  fireEvent.change(screen.getByLabelText('Before'), { target: { value: '2026-10-08T00:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));

  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
  const params = new URL(String(get.mock.calls[3][0]), 'https://local.test').searchParams;
  expect(params.get('search')).toBeNull();
  expect(params.get('senderId')).toBeNull();
  expect(params.get('after')).toBeNull();
  expect(params.get('before')).toBeNull();
  expect(params.get('type')).toBe('all');
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.getByLabelText('Sender WhatsApp ID')).toHaveValue('');
  expect(screen.getByLabelText('After')).toHaveValue('');
  expect(screen.getByLabelText('Before')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'All messages' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('changing a type never combines it with unsubmitted text, sender or dates', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [message], nextCursor: null } });
  mount();
  await screen.findByText('actual-quote.pdf');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'invoice' } });
  fireEvent.click(screen.getByText('Sender and dates'));
  fireEvent.change(screen.getByLabelText('Sender WhatsApp ID'), {
    target: { value: 'speaker@s.whatsapp.net' },
  });
  fireEvent.change(screen.getByLabelText('After'), { target: { value: '2026-10-06T00:00' } });
  fireEvent.change(screen.getByLabelText('Before'), { target: { value: '2026-10-08T00:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
  expect(get).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const params = new URL(String(get.mock.calls[1][0]), 'https://local.test').searchParams;
  expect(params.get('search')).toBe('invoice');
  expect(params.get('senderId')).toBe('speaker@s.whatsapp.net');
  expect(params.get('after')).toBe(new Date('2026-10-06T00:00').toISOString());
  expect(params.get('before')).toBe(new Date('2026-10-08T00:00').toISOString());
  expect(params.get('type')).toBe('document');
});
