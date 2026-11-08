import axios from 'axios';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beginLeafSession, lockActiveLeafSession } from '../../../../data-provider/Leaf/session';
import EmailSearch from './EmailSearch';

jest.mock('../../../../hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

const mailboxId = 'a'.repeat(24);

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
