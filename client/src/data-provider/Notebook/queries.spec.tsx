import axios from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import english from '~/locales/en/translation.json';
import { useNotebook } from './queries';

const input = { day: '2020-01-15', timezone: 'UTC' };
const result = { status: 'empty', ...input, capturedAt: '2020-01-15T12:00:00Z' };
const clients = new Set<QueryClient>();
function Harness({ owner }: { owner?: string }) {
  const { daily } = useNotebook(owner, 'daily_log', '');
  return (
    <>
      <button onClick={() => daily.mutate(input)}>{english.com_ui_notebook_daily_save}</button>
      {daily.isError && <p role="alert">{english.com_ui_notebook_daily_error}</p>}
      {daily.data && <p role="status">{daily.data.status}</p>}
    </>
  );
}
function NotesHarness({ owner }: { owner?: string }) {
  const { query, categories, remove } = useNotebook(owner, 'note', '', {
    state: 'archived',
    categoryPath: ['LEAF AI', 'Notebook'],
  });
  return (
    <>
      <button onClick={() => remove.mutate({ id: 'note-one', revision: 3 })}>
        {english.com_ui_delete}
      </button>
      {query.isSuccess && categories.isSuccess && <p role="status">{result.status}</p>}
      {remove.isError && <p role="alert">{english.com_ui_notebook_delete_error}</p>}
    </>
  );
}
function mount(owner?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (id?: string) => (
    <QueryClientProvider client={client}>
      <Harness owner={id} />
    </QueryClientProvider>
  );
  const view = render(tree(owner));
  return { client, changeOwner: (id?: string) => view.rerender(tree(id)) };
}
beforeEach(() => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [] } });
});
afterEach(() => {
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

it('uses real HTTP serialization and refreshes only the owner daily-log query after success', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: result });
  const { client } = mount('owner-a');
  await waitFor(() => expect(axios.get).toHaveBeenCalled());
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_notebook_daily_save }));
  expect(await screen.findByRole('status')).toHaveTextContent('empty');
  expect(post).toHaveBeenCalledWith(
    '/api/notebook/daily',
    JSON.stringify(input),
    expect.any(Object),
  );
  expect(invalidate).toHaveBeenCalledWith(['notebook', 'owner-a', 'daily_log']);
});
it('refreshes the owner daily-log query when a posted response fails integrity validation', async () => {
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { status: 'created' } });
  const { client } = mount('owner-a');
  await waitFor(() => expect(axios.get).toHaveBeenCalled());
  const invalidate = jest.spyOn(client, 'invalidateQueries');

  fireEvent.click(screen.getByRole('button', { name: english.com_ui_notebook_daily_save }));

  await screen.findByRole('alert');
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith(['notebook', 'owner-a', 'daily_log']),
  );
});
it('fails closed without an authenticated owner', async () => {
  const post = jest.spyOn(axios, 'post');
  mount();
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_notebook_daily_save }));
  await screen.findByRole('alert');
  expect(post).not.toHaveBeenCalled();
});
it('rejects late owner-retired evidence and never applies it to the new owner', async () => {
  let resolve!: (response: { data: typeof result }) => void;
  jest.spyOn(axios, 'post').mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { client, changeOwner } = mount('owner-a');
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_notebook_daily_save }));
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
  changeOwner('owner-b');
  await act(async () => {
    resolve({ data: result });
  });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith(['notebook', 'owner-a', 'daily_log']),
  );
  expect(invalidate).not.toHaveBeenCalledWith(['notebook', 'owner-b', 'daily_log']);
});

it('uses owner-scoped list and category caches and invalidates both only after a verified deletion', async () => {
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: url.startsWith('/api/notebook/categories')
      ? { paths: [['LEAF AI', 'Notebook']] }
      : { items: [] },
  }));
  const remove = jest.spyOn(axios, 'delete').mockResolvedValue({ data: { id: 'note-one' } });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.add(client);
  render(
    <QueryClientProvider client={client}>
      <NotesHarness owner="owner-a" />
    </QueryClientProvider>,
  );
  await screen.findByRole('status');
  const listUrl = get.mock.calls.find(([url]) => !url.includes('/categories'))?.[0];
  expect(listUrl).toBeDefined();
  expect(new URL(listUrl!, 'http://localhost').searchParams.get('state')).toBe('archived');
  expect(
    JSON.parse(new URL(listUrl!, 'http://localhost').searchParams.get('categoryPath')!),
  ).toEqual(['LEAF AI', 'Notebook']);
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_delete }));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith(['notebook', 'owner-a']));
  expect(remove).toHaveBeenCalledWith('/api/notebook/note-one', { data: { revision: 3 } });
  expect(client.getQueryData(['notebook', 'owner-a', 'categories'])).toEqual({
    paths: [['LEAF AI', 'Notebook']],
  });
  expect(client.getQueryData(['notebook', 'owner-b', 'categories'])).toBeUndefined();
});

it('blocks delete without an owner before sending an HTTP request', async () => {
  const remove = jest.spyOn(axios, 'delete');
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  clients.add(client);
  render(
    <QueryClientProvider client={client}>
      <NotesHarness />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_delete }));
  await screen.findByRole('alert');
  expect(remove).not.toHaveBeenCalled();
});

it('refreshes only the originating owner after a late deletion response fails', async () => {
  let rejectDelete!: (reason: Error) => void;
  jest.spyOn(axios, 'delete').mockReturnValue(new Promise((_, reject) => (rejectDelete = reject)));
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  clients.add(client);
  const tree = (owner: string) => (
    <QueryClientProvider client={client}>
      <NotesHarness owner={owner} />
    </QueryClientProvider>
  );
  const view = render(tree('owner-a'));
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_delete }));
  await waitFor(() => expect(axios.delete).toHaveBeenCalledTimes(1));
  view.rerender(tree('owner-b'));
  await act(async () => rejectDelete(new Error('Write response validation failed')));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith(['notebook', 'owner-a']));
  expect(invalidate).not.toHaveBeenCalledWith(['notebook', 'owner-b']);
});
