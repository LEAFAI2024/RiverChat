import React from 'react';
import { RecoilRoot } from 'recoil';
import { QueryKeys, Tools } from 'librechat-data-provider';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { TAttachment, EventSubmission } from 'librechat-data-provider';
import useAttachmentHandler from '../useAttachmentHandler';

jest.mock('~/utils/files', () => ({ invalidateRecentFiles: jest.fn() }));
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <RecoilRoot>{children}</RecoilRoot>
);
const event = (type: 'update' | 'delete' | 'error'): TAttachment =>
  ({
    messageId: 'm1',
    type: Tools.memory,
    [Tools.memory]: { type, key: 'name', value: 'unprojected' },
  }) as TAttachment;

it('clears old data and reloads the server projection instead of caching the event value', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [QueryKeys.memories];
  const projected = {
    memories: [{ _id: 'id', key: 'name', value: '', contentFilterBlocked: true }],
    totalTokens: 0,
    tokenLimit: 100,
  };
  client.setQueryData(key, projected);
  let resolve: (value: typeof projected) => void = () => {
    throw new Error('query not started');
  };
  const queryFn = jest.fn(
    () =>
      new Promise<typeof projected>((done) => {
        resolve = done;
      }),
  );
  const observer = new QueryObserver(client, { queryKey: key, queryFn, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => undefined);
  const { result, unmount } = renderHook(() => useAttachmentHandler(client), { wrapper });
  act(() => result.current({ data: event('update'), submission: {} as EventSubmission }));
  expect(client.getQueryData(key)).toBeUndefined();
  await act(async () => {
    resolve(projected);
  });
  await waitFor(() => expect(client.getQueryData(key)).toEqual(projected));
  unsubscribe();
  unmount();
  client.clear();
});

it('does not reset the query for a synthetic error artifact', () => {
  const client = new QueryClient();
  const reset = jest.spyOn(client, 'resetQueries');
  const { result, unmount } = renderHook(() => useAttachmentHandler(client), { wrapper });
  act(() => result.current({ data: event('error'), submission: {} as EventSubmission }));
  expect(reset).not.toHaveBeenCalled();
  unmount();
  client.clear();
});

it('clears an inactive snapshot so it is fetched on next mount', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [QueryKeys.memories];
  client.setQueryData(key, { memories: [{ key: 'old', value: 'old' }] });
  const { result, unmount } = renderHook(() => useAttachmentHandler(client), { wrapper });
  act(() => result.current({ data: event('delete'), submission: {} as EventSubmission }));
  expect(client.getQueryData(key)).toBeUndefined();
  const fresh = { memories: [], totalTokens: 0, tokenLimit: 100 };
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: async () => fresh,
    refetchOnMount: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  await waitFor(() => expect(client.getQueryData(key)).toEqual(fresh));
  unsubscribe();
  unmount();
  client.clear();
});

it('does not expose the stale snapshot when reload fails and permits retry', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [QueryKeys.memories];
  client.setQueryData(key, { memories: [{ key: 'old', value: 'old' }] });
  const fresh = { memories: [], totalTokens: 0, tokenLimit: 100 };
  const queryFn = jest
    .fn()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce(fresh);
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn,
    staleTime: Infinity,
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  const { result, unmount } = renderHook(() => useAttachmentHandler(client), { wrapper });
  act(() => result.current({ data: event('update'), submission: {} as EventSubmission }));
  await waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
  expect(client.getQueryData(key)).toBeUndefined();
  await act(async () => {
    await observer.refetch();
  });
  expect(client.getQueryData(key)).toEqual(fresh);
  unsubscribe();
  unmount();
  client.clear();
});

it('does not let an earlier reload replace a later event result', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [QueryKeys.memories];
  const initial = { memories: [], totalTokens: 0, tokenLimit: 100 };
  const earlier = { ...initial, memories: [{ key: 'old', value: 'old' }] };
  const later = { ...initial, memories: [{ key: 'new', value: 'new' }] };
  client.setQueryData(key, initial);
  const resolves: Array<(value: typeof earlier) => void> = [];
  const queryFn = jest.fn(() => new Promise<typeof earlier>((done) => resolves.push(done)));
  const observer = new QueryObserver(client, { queryKey: key, queryFn, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => undefined);
  const { result, unmount } = renderHook(() => useAttachmentHandler(client), { wrapper });
  act(() => result.current({ data: event('update'), submission: {} as EventSubmission }));
  act(() => result.current({ data: event('delete'), submission: {} as EventSubmission }));
  expect(resolves).toHaveLength(2);
  await act(async () => {
    resolves[1](later);
  });
  await waitFor(() => expect(client.getQueryData(key)).toEqual(later));
  await act(async () => {
    resolves[0](earlier);
  });
  expect(client.getQueryData(key)).toEqual(later);
  unsubscribe();
  unmount();
  client.clear();
});
