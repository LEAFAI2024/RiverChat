import axios from 'axios';
import userEvent from '@testing-library/user-event';
import { QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '../../../../data-provider/Leaf/session';
import EmailSearch from './EmailSearch';

jest.mock('../../../../hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

const mailboxId = 'a'.repeat(24);
const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'scrollIntoView',
);
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: jest.fn(),
  });
});
afterAll(() => {
  if (scrollIntoViewDescriptor) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoViewDescriptor);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});
const otherMailboxId = 'b'.repeat(24);
const mailbox = (id: string, emailAddress: string) => ({
  id,
  emailAddress,
  active: true,
  revision: 1,
});
const searchResponse = (subject: string) => ({
  data: {
    data: {
      messages: [{ uid: '42', subject, from: 'sender@example.test', date: '' }],
      truncated: false,
    },
  },
});

function mountSearch() {
  beginLeafSession('user-1');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <EmailSearch userId="user-1" query="維修" />
    </QueryClientProvider>,
  );
  return {
    client,
    view,
    cleanup: () => {
      view.unmount();
      client.clear();
      lockActiveLeafSession();
    },
  };
}

async function chooseMailbox(emailAddress: string) {
  const user = userEvent.setup();
  const picker = await screen.findByRole('combobox', { name: 'com_ui_leaf_search_email_mailbox' });
  await waitFor(() => expect(picker).toBeEnabled());
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
  await user.click(await screen.findByRole('option', { name: emailAddress }));
}

it('requires an explicit choice when a selected mailbox disappears instead of searching another mailbox', async () => {
  const a = mailbox(mailboxId, 'first@example.test');
  const b = mailbox(otherMailboxId, 'second@example.test');
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { mailboxes: [a, b] } });
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: { data: { folders: ['INBOX'] } } })
    .mockResolvedValueOnce(searchResponse('First mailbox result'))
    .mockResolvedValueOnce({ data: { data: { folders: ['INBOX'] } } })
    .mockResolvedValueOnce(searchResponse('Second mailbox result'));
  const { client, cleanup } = mountSearch();
  try {
    await chooseMailbox(a.emailAddress);
    expect(await screen.findByText('First mailbox result')).toBeVisible();
    const { generation } = captureLeafSession('user-1');
    await act(async () => {
      client.setQueryData(
        [QueryKeys.leafPrivateEmailSearch, 'user-1', generation, 'mailboxes'],
        [b],
      );
    });
    await waitFor(() => expect(screen.queryByText('First mailbox result')).not.toBeInTheDocument());
    expect(post).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('combobox', { name: 'com_ui_leaf_search_email_mailbox' }),
    ).toHaveTextContent('com_ui_leaf_search_email_mailbox');
    await chooseMailbox(b.emailAddress);
    expect(await screen.findByText('Second mailbox result')).toBeVisible();
    expect(post).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Leaf-Private-Mailbox-Id': otherMailboxId }),
      }),
    );
  } finally {
    cleanup();
  }
});

it('requires a new choice when the selected folder disappears instead of searching the remaining folder', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: { mailboxes: [mailbox(mailboxId, 'owner@example.test')] },
  });
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: { data: { folders: ['INBOX', 'Archive'] } } })
    .mockResolvedValueOnce(searchResponse('Inbox result'))
    .mockResolvedValueOnce(searchResponse('Archive result'));
  const user = userEvent.setup();
  const { client, cleanup } = mountSearch();
  try {
    const picker = await screen.findByRole('combobox', {
      name: 'com_ui_leaf_search_email_folder',
    });
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    await user.click(await screen.findByRole('option', { name: 'INBOX' }));
    expect(await screen.findByText('Inbox result')).toBeVisible();
    const { generation } = captureLeafSession('user-1');
    await act(async () => {
      client.setQueryData(
        [QueryKeys.leafPrivateEmailSearch, 'user-1', generation, 'folders', mailboxId, 1],
        ['Archive'],
      );
    });
    await waitFor(() => expect(screen.queryByText('Inbox result')).not.toBeInTheDocument());
    expect(post).toHaveBeenCalledTimes(2);
    expect(picker).toHaveTextContent('com_ui_leaf_search_email_folder');
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    await user.click(await screen.findByRole('option', { name: 'Archive' }));
    expect(await screen.findByText('Archive result')).toBeVisible();
    expect(post).toHaveBeenLastCalledWith(
      expect.any(String),
      JSON.stringify({ operation: 'search', folder: 'Archive', query: '維修' }),
      expect.any(Object),
    );
  } finally {
    cleanup();
  }
});

it('does not display a late result from the previous mailbox after switching accounts', async () => {
  const a = mailbox(mailboxId, 'first@example.test');
  const b = mailbox(otherMailboxId, 'second@example.test');
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { mailboxes: [a, b] } });
  let completeFirst!: (response: ReturnType<typeof searchResponse>) => void;
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: { data: { folders: ['INBOX'] } } })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFirst = resolve;
        }),
    )
    .mockResolvedValueOnce({ data: { data: { folders: ['INBOX'] } } })
    .mockResolvedValueOnce(searchResponse('Current mailbox result'));
  const { cleanup } = mountSearch();
  try {
    await chooseMailbox(a.emailAddress);
    await screen.findByText('com_ui_loading');
    expect(post).toHaveBeenCalledTimes(2);
    await chooseMailbox(b.emailAddress);
    expect(await screen.findByText('Current mailbox result')).toBeVisible();
    await act(async () => completeFirst(searchResponse('Retired mailbox result')));
    expect(screen.queryByText('Retired mailbox result')).not.toBeInTheDocument();
    expect(screen.getByText('Current mailbox result')).toBeVisible();
  } finally {
    cleanup();
  }
});

it('searches the authorized folder in UTF-8 and retires results when the session locks', async () => {
  beginLeafSession('user-1');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const get = jest.spyOn(axios, 'get').mockResolvedValue({
    data: {
      mailboxes: [{ id: mailboxId, emailAddress: 'owner@example.test', active: true, revision: 1 }],
    },
  });
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: { data: { folders: ['INBOX'] } } })
    .mockResolvedValueOnce({
      data: {
        data: {
          messages: [{ uid: '42', subject: '維修報告', from: 'sender@example.test', date: '' }],
          truncated: false,
        },
      },
    })
    .mockRejectedValueOnce(new Error('EMAIL_ACCESS_DENIED'))
    .mockResolvedValueOnce({ data: { data: { messages: [], truncated: false } } });
  const content = (query: string) => (
    <QueryClientProvider client={client}>
      <EmailSearch userId="user-1" query={query} />
    </QueryClientProvider>
  );
  const view = render(content('維修'));
  try {
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(await screen.findByText('維修報告')).toBeVisible();
    expect(get).toHaveBeenCalledWith(
      expect.stringMatching(/\/email\/private\/mailboxes$/),
      expect.any(Object),
    );
    expect(post).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/email\/private\/read$/),
      JSON.stringify({ operation: 'search', folder: 'INBOX', query: '維修' }),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Leaf-Private-Mailbox-Id': mailboxId }),
      }),
    );
    expect(screen.queryByText('42')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    view.rerender(content('另一封'));
    expect(screen.queryByText('維修報告')).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_leaf_search_failed');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(await screen.findByText('com_ui_leaf_search_no_results')).toBeVisible();
    act(() => lockActiveLeafSession());
    expect(screen.queryByText('com_ui_leaf_search_no_results')).not.toBeInTheDocument();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  } finally {
    view.unmount();
    client.clear();
    lockActiveLeafSession();
  }
});
