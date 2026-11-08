import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectListResponse } from 'librechat-data-provider';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import EmailProjects from './Projects';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

const page = (id = 'a'.repeat(24)): ProjectListResponse => ({
  nextCursor: null,
  projects: [
    { _id: id, name: 'Owner project', conversationCount: 0, createdAt: '', updatedAt: '' },
  ],
});

beforeEach(() => beginLeafSession('owner'));
afterEach(() => jest.restoreAllMocks());

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const select = jest.fn();
  const close = jest.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <EmailProjects session={captureLeafSession('owner')} onSelect={select} onClose={close} />
    </QueryClientProvider>,
  );
  return { ...view, select, close };
}

it('shows server projects and selects only by an explicit click', async () => {
  const list = jest.spyOn(dataService, 'listProjects').mockResolvedValue(page());
  const { select } = mount();
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  await screen.findByRole('button', { name: 'Owner project' });
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Owner project' }));
  expect(select).toHaveBeenCalledWith('a'.repeat(24));
  expect(list).toHaveBeenCalledTimes(1);
});

it('keeps failure distinct from an empty list and supports retry', async () => {
  jest
    .spyOn(dataService, 'listProjects')
    .mockRejectedValueOnce(new Error('denied'))
    .mockResolvedValue(page());
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_projects_load_error');
  expect(screen.queryByText('com_ui_email_project_empty')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('button', { name: 'Owner project' })).toBeInTheDocument();
});

it('guides empty owners without creating a project or choosing an ID', async () => {
  jest.spyOn(dataService, 'listProjects').mockResolvedValue({ projects: [], nextCursor: null });
  const { select, close } = mount();
  expect(await screen.findByText('com_ui_email_project_empty')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /^(Cancel|com_ui_cancel)$/ })).toHaveLength(1);
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_cancel' }));
  expect(close).toHaveBeenCalled();
});

it('loads the next server page without dropping the existing choices', async () => {
  jest
    .spyOn(dataService, 'listProjects')
    .mockResolvedValueOnce({ ...page(), nextCursor: 'next' })
    .mockResolvedValueOnce({
      nextCursor: null,
      projects: [{ ...page().projects[0], _id: 'b'.repeat(24), name: 'Next project' }],
    });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('button', { name: 'Next project' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Owner project' })).toBeInTheDocument();
});

it('hides a pending result when the initiating session retires', async () => {
  let finish!: (value: ProjectListResponse) => void;
  jest.spyOn(dataService, 'listProjects').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { select } = mount();
  await waitFor(() => expect(finish).toBeDefined());
  act(() => lockActiveLeafSession());
  await act(async () => finish(page()));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByText('Owner project')).not.toBeInTheDocument();
  expect(select).not.toHaveBeenCalled();
});

it('isolates account replacement and clears the retired query cache', async () => {
  let finish!: (value: ProjectListResponse) => void;
  jest
    .spyOn(dataService, 'listProjects')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({
      projects: [{ ...page().projects[0], name: 'Second owner project' }],
      nextCursor: null,
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const select = jest.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <EmailProjects
        key="owner"
        session={captureLeafSession('owner')}
        onSelect={select}
        onClose={jest.fn()}
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(finish).toBeDefined());
  act(() => beginLeafSession('second'));
  view.rerender(
    <QueryClientProvider client={client}>
      <EmailProjects
        key="second"
        session={captureLeafSession('second')}
        onSelect={select}
        onClose={jest.fn()}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'Second owner project' });
  await act(async () => finish(page()));
  expect(screen.queryByRole('button', { name: 'Owner project' })).not.toBeInTheDocument();
  expect(
    client
      .getQueryCache()
      .findAll()
      .some((query) => query.queryKey.includes('owner')),
  ).toBe(false);
  expect(select).not.toHaveBeenCalled();
});

it('does not mistake a failed next page for an empty list and permits retry', async () => {
  jest
    .spyOn(dataService, 'listProjects')
    .mockResolvedValueOnce({ ...page(), nextCursor: 'next' })
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue(page());
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_projects_load_error');
  expect(screen.queryByText('com_ui_email_project_empty')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('button', { name: 'Owner project' })).toBeInTheDocument();
});
