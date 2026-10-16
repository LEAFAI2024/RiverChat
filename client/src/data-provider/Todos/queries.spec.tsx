import axios from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useTodos } from './queries';

const labels = {
  create: 'Create',
  update: 'Update',
  createFailed: 'Create failed',
  updateFailed: 'Update failed',
};

function Harness({ owner }: { owner?: string }) {
  const { create, update } = useTodos(owner);
  return (
    <>
      <button
        onClick={() =>
          create.mutate({
            title: 'Prepare report',
            purpose: 'Collect the maintenance report',
            nextWakeAt: '2026-10-16T09:00:00+08:00',
            timezone: 'Asia/Singapore',
          })
        }
      >
        {labels.create}
      </button>
      <button onClick={() => update.mutate({ id: 'todo-1', input: { revision: 3 } })}>
        {labels.update}
      </button>
      {create.isError && <p role="alert">{labels.createFailed}</p>}
      {update.isError && <p role="alert">{labels.updateFailed}</p>}
    </>
  );
}

it('blocks create and update requests when there is no authenticated owner', async () => {
  const post = jest.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected request'));
  const patch = jest.spyOn(axios, 'patch').mockRejectedValue(new Error('Unexpected request'));
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: labels.create }));
  fireEvent.click(screen.getByRole('button', { name: labels.update }));

  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  expect(post).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
  client.clear();
});

it('does not invalidate the new owner after an old owner create resolves late', async () => {
  const response = {
    id: 'todo-1',
    revision: 3,
    title: 'Prepare report',
    purpose: 'Collect the maintenance report',
    status: 'waiting',
    nextWakeAt: '2026-10-16T09:00:00+08:00',
    timezone: 'Asia/Singapore',
    source: {
      kind: 'instruction',
      reference: 'conversation:test/message:test',
      instruction: 'Remind me to collect the maintenance report',
    },
  };
  let resolvePost!: (value: { data: typeof response }) => void;
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [] } });
  jest.spyOn(axios, 'post').mockReturnValue(
    new Promise((resolve) => {
      resolvePost = resolve;
    }),
  );
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const tree = (owner: string) => (
    <QueryClientProvider client={client}>
      <Harness owner={owner} />
    </QueryClientProvider>
  );
  const view = render(tree('owner-a'));
  const invalidate = jest.spyOn(client, 'invalidateQueries');

  fireEvent.click(screen.getByRole('button', { name: labels.create }));
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
  view.rerender(tree('owner-b'));
  await act(async () => resolvePost({ data: response }));

  expect(invalidate).not.toHaveBeenCalled();
  client.clear();
});
