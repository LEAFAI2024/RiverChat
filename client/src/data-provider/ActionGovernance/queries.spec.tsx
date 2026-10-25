import { dataService, QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ActionLogPage } from 'librechat-data-provider';
import type { PropsWithChildren } from 'react';
import { useActionLog } from './queries';

jest.mock('librechat-data-provider', () => ({
  QueryKeys: jest.requireActual('../../../../packages/data-provider/src/keys').QueryKeys,
  dataService: { getActionLog: jest.fn() },
}));
const clients: QueryClient[] = [];
function setup(owner: string | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    client,
    ...renderHook(({ userId }) => useActionLog(userId), {
      wrapper,
      initialProps: { userId: owner },
    }),
  };
}
beforeEach(() => jest.mocked(dataService.getActionLog).mockReset());
afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients.length = 0;
});
it('does not read an anonymous owner and aborts/removes the exact owner query on unmount', async () => {
  const view = setup(undefined);
  expect(dataService.getActionLog).not.toHaveBeenCalled();
  jest.mocked(dataService.getActionLog).mockImplementation(() => new Promise(() => {}));
  view.rerender({ userId: 'owner-a' });
  await waitFor(() => expect(dataService.getActionLog).toHaveBeenCalledTimes(1));
  const signal = jest.mocked(dataService.getActionLog).mock.calls[0][1]!;
  expect(signal.aborted).toBe(false);
  view.unmount();
  expect(signal.aborted).toBe(true);
  expect(view.client.getQueryData([QueryKeys.actionLog, 'owner-a'])).toBeUndefined();
});
it('a late prior-owner response cannot populate the new owner query or recreate the removed owner cache', async () => {
  let completeOld!: (value: ActionLogPage) => void;
  jest
    .mocked(dataService.getActionLog)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeOld = resolve;
        }),
    )
    .mockResolvedValueOnce({ items: [], nextCursor: 'owner-b-cursor' });
  const view = setup('owner-a');
  await waitFor(() => expect(dataService.getActionLog).toHaveBeenCalledTimes(1));
  const oldSignal = jest.mocked(dataService.getActionLog).mock.calls[0][1]!;
  view.rerender({ userId: 'owner-b' });
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  expect(oldSignal.aborted).toBe(true);
  await act(async () => completeOld({ items: [], nextCursor: 'owner-a-private-cursor' }));
  expect(view.result.current.data?.pages[0].nextCursor).toBe('owner-b-cursor');
  expect(view.client.getQueryData([QueryKeys.actionLog, 'owner-a'])).toBeUndefined();
});
it('passes only the server cursor and AbortSignal to subsequent pages', async () => {
  jest
    .mocked(dataService.getActionLog)
    .mockResolvedValueOnce({ items: [], nextCursor: 'next-owned-page' })
    .mockResolvedValueOnce({ items: [] });
  const view = setup('owner-a');
  await waitFor(() => expect(view.result.current.hasNextPage).toBe(true));
  await act(async () => {
    await view.result.current.fetchNextPage();
  });
  const call = jest.mocked(dataService.getActionLog).mock.calls[1];
  expect(call[0]).toBe('next-owned-page');
  expect(call[1]).toBeInstanceOf(AbortSignal);
  await waitFor(() => expect(view.result.current.data?.pages).toHaveLength(2));
  expect(view.result.current.hasNextPage).toBe(false);
});
