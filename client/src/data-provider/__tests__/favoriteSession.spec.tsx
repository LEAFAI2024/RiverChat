import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataService, QueryKeys, setTokenHeader } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  useAddToolFavoriteMutation,
  useRemoveToolFavoriteMutation,
  useUpdateFavoritesMutation,
} from '../Favorites';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      updateFavorites: jest.fn(),
      addToolFavorite: jest.fn(),
      removeToolFavorite: jest.fn(),
    },
  };
});

jest.mock('~/utils/queue', () => ({ enqueue: (_key: string, run: () => unknown) => run() }));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const signInAs = (userId: string) => {
  const payload = btoa(JSON.stringify({ id: userId })).replace(/=+$/, '');
  setTokenHeader(`header.${payload}.signature`);
};

const setup = () => {
  signInAs('user-a');
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
};

describe('account-bound favorite mutations', () => {
  afterEach(() => setTokenHeader(undefined));

  it('does not send or restore account A favorites after B signs in during cache preparation', async () => {
    const { client, wrapper } = setup();
    const gate = deferred<void>();
    jest.spyOn(client, 'cancelQueries').mockReturnValue(gate.promise);
    const ownerFavorites = [{ agentId: 'agent-a' }];
    const nextFavorites = [{ agentId: 'agent-a' }, { agentId: 'agent-b' }];
    const replacementFavorites = [{ agentId: 'agent-b' }];
    client.setQueryData([QueryKeys.favorites], ownerFavorites);
    const hook = renderHook(() => useUpdateFavoritesMutation(), { wrapper });
    let pending!: Promise<unknown>;

    act(() => {
      pending = hook.result.current.mutateAsync(nextFavorites);
    });
    await waitFor(() => expect(client.cancelQueries).toHaveBeenCalled());
    signInAs('user-b');
    client.removeQueries([QueryKeys.favorites]);
    client.setQueryData([QueryKeys.favorites], replacementFavorites);

    await act(async () => {
      gate.resolve();
      await expect(pending).rejects.toThrow('favorites write abandoned');
    });

    expect(dataService.updateFavorites).not.toHaveBeenCalled();
    expect(client.getQueryData([QueryKeys.favorites])).toEqual(replacementFavorites);
    hook.unmount();
    client.clear();
  });

  it('does not add a tool favorite to B cache after A signs out during cache preparation', async () => {
    const { client, wrapper } = setup();
    const gate = deferred<void>();
    jest.spyOn(client, 'cancelQueries').mockReturnValue(gate.promise);
    const target = { itemType: 'builtin' as const, itemId: 'agent-a' };
    const replacement = [{ itemType: 'builtin' as const, itemId: 'agent-b' }];
    client.setQueryData([QueryKeys.toolFavorites], []);
    const hook = renderHook(() => useAddToolFavoriteMutation(), { wrapper });
    let pending!: Promise<unknown>;

    act(() => {
      pending = hook.result.current.mutateAsync(target);
    });
    await waitFor(() => expect(client.cancelQueries).toHaveBeenCalled());
    setTokenHeader(undefined);
    client.removeQueries([QueryKeys.toolFavorites]);
    client.setQueryData([QueryKeys.toolFavorites], replacement);

    await act(async () => {
      gate.resolve();
      await expect(pending).rejects.toThrow('tool favorite write abandoned');
    });

    expect(dataService.addToolFavorite).not.toHaveBeenCalled();
    expect(client.getQueryData([QueryKeys.toolFavorites])).toEqual(replacement);
    hook.unmount();
    client.clear();
  });

  it('does not remove a tool favorite from B cache after the account changes', async () => {
    const { client, wrapper } = setup();
    const gate = deferred<void>();
    jest.spyOn(client, 'cancelQueries').mockReturnValue(gate.promise);
    const target = { itemType: 'builtin' as const, itemId: 'agent-a' };
    const replacement = [{ itemType: 'builtin' as const, itemId: 'agent-b' }];
    client.setQueryData([QueryKeys.toolFavorites], [target]);
    const hook = renderHook(() => useRemoveToolFavoriteMutation(), { wrapper });
    let pending!: Promise<unknown>;

    act(() => {
      pending = hook.result.current.mutateAsync(target);
    });
    await waitFor(() => expect(client.cancelQueries).toHaveBeenCalled());
    signInAs('user-b');
    client.removeQueries([QueryKeys.toolFavorites]);
    client.setQueryData([QueryKeys.toolFavorites], replacement);

    await act(async () => {
      gate.resolve();
      await expect(pending).rejects.toThrow('tool favorite write abandoned');
    });

    expect(dataService.removeToolFavorite).not.toHaveBeenCalled();
    expect(client.getQueryData([QueryKeys.toolFavorites])).toEqual(replacement);
    hook.unmount();
    client.clear();
  });
});
