import { webcrypto } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';
import { serialize, deserialize } from 'node:v8';
import { AxiosError, AxiosHeaders } from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataService, QueryKeys } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { LeafComposerRecord } from '../../../../packages/data-provider/src/leaf-composer';
import type { CachedLeafContext } from './cache';
import { leafCache } from './cache';
import { useLeafConversationRoom } from './hooks';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { composerTransport, nativeComposer, captureNativeComposerLease } from './native-composer';
import {
  LeafComposerProvider,
  LeafComposerStatus,
  LeafComposerScopeRecovery,
  useLeafComposerReady,
  useNativeComposerScope,
} from './composer-provider';

jest.mock('@librechat/client', () => ({
  Spinner: () => <svg aria-hidden="true" />,
  Button: ({
    children,
    onClick,
    disabled,
    title,
  }: {
    children: ReactNode;
    onClick: () => void;
    disabled?: boolean;
    title?: string;
  }) => (
    <button onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  ),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });
Object.defineProperty(globalThis, 'structuredClone', {
  value: (value: unknown) => deserialize(serialize(value)),
  configurable: true,
});

const view = (): CachedLeafContext => ({
  accountId: 'composer-test',
  room: { type: 'single', groupIds: ['1'], state: 'READY', updatedAt: new Date().toISOString() },
  cacheMaxAgeMs: 72 * 3600000,
  servedAt: new Date().toISOString(),
  sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  groups: [
    {
      groupId: '1',
      name: 'Synthetic test group',
      roles: [],
      state: 'FRESH',
      lastError: null,
      snapshot: {
        version: 'synthetic',
        payload: '{}',
        payloadHash: 'synthetic',
        capturedAt: new Date().toISOString(),
      },
    },
  ],
});

function Composer({ conversationId = 'new' }: { conversationId?: string }) {
  const ready = useLeafComposerReady();
  const lease = useNativeComposerScope(conversationId, conversationId);
  return (
    <textarea
      aria-label={conversationId === 'new' ? 'Composer' : conversationId}
      disabled={!ready || lease === null}
    />
  );
}

describe('composer hydration failure visibility at the provider boundary', () => {
  let client: QueryClient;
  beforeEach(async () => {
    localStorage.clear();
    beginLeafSession('composer-test');
    await leafCache.unlock('composer-test', Buffer.alloc(32, 17).toString('base64'));
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      logger: { log: console.log, warn: console.warn, error: () => undefined },
    });
  });
  afterEach(() => {
    act(() => lockActiveLeafSession());
    nativeComposer.lock();
    client.clear();
    jest.restoreAllMocks();
  });

  function mount(withConsumer = false, withRecovery = true) {
    return render(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={view()}>
          <nav>{'Chat navigation'}</nav>
          {withConsumer && <LeafComposerStatus />}
          {withRecovery && (
            <LeafComposerScopeRecovery conversationId="new" index={0} isSubmitting={false} />
          )}
          <Composer />
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
  }

  test('warm Task-to-Chat return admits its exact existing lease on the first render', async () => {
    const id = crypto.randomUUID();
    const context = view();
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    const binding = jest
      .spyOn(dataService, 'getLeafConversationRoom')
      .mockResolvedValue(context.room);
    const frames: boolean[] = [];
    function Probe() {
      useLeafConversationRoom(context.accountId, id, true);
      const lease = useNativeComposerScope(id, id);
      frames.push(!!lease);
      return <Composer conversationId={id} />;
    }
    const page = (chat: boolean) => (
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>{chat && <Probe />}</LeafComposerProvider>
      </QueryClientProvider>
    );
    const fixture = render(page(true));
    await waitFor(() => expect(screen.getByLabelText(id)).toBeEnabled());
    expect(binding).toHaveBeenCalledTimes(1);
    fixture.rerender(page(false));
    frames.length = 0;
    fixture.rerender(page(true));
    expect(frames[0]).toBe(true);
    expect(frames).not.toContain(false);
    expect(binding).toHaveBeenCalledTimes(1);
    await act(async () => {
      await Promise.resolve();
    });
    fixture.unmount();
  });

  test.each([
    'changed-binding',
    'missing-binding',
    'failed-binding',
    'invalidated-binding',
    'revoked',
    'stale',
    'account',
    'conflict',
  ])('warm return remains closed for %s on its first render', async (reason) => {
    const id = crypto.randomUUID();
    let context = view();
    context = { ...context, groups: [...context.groups, { ...context.groups[0], groupId: '2' }] };
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    if (reason === 'conflict') {
      jest.spyOn(composerTransport, 'save').mockRejectedValue(
        new AxiosError('Conflict', undefined, undefined, undefined, {
          status: 409,
          statusText: 'Conflict',
          headers: {},
          config: { headers: new AxiosHeaders() },
          data: { error_code: 'COMPOSER_REVISION_CONFLICT' },
        }),
      );
    }
    const binding = jest
      .spyOn(dataService, 'getLeafConversationRoom')
      .mockResolvedValue(context.room);
    const frames: boolean[] = [];
    function Probe() {
      const lease = useNativeComposerScope(id, id);
      frames.push(!!lease);
      return <Composer conversationId={id} />;
    }
    const page = (chat: boolean) => (
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>{chat && <Probe />}</LeafComposerProvider>
      </QueryClientProvider>
    );
    const fixture = render(page(true));
    await waitFor(() => expect(screen.getByLabelText(id)).toBeEnabled());
    fixture.rerender(page(false));
    const key = [QueryKeys.leafConversationRoom, context.accountId, id];
    if (reason === 'changed-binding') {
      client.setQueryData(key, { ...context.room, type: 'single', groupIds: ['2'] });
    }
    if (reason === 'missing-binding') {
      client.setQueryData(key, null);
      binding.mockResolvedValue(null);
    }
    if (reason === 'failed-binding') {
      const query = client.getQueryCache().find(key);
      if (!query) throw new Error('Expected exact binding query');
      query.setState({ status: 'error', error: new Error('Binding rejected') });
      binding.mockRejectedValue(new Error('Binding rejected'));
    }
    if (reason === 'invalidated-binding')
      await client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
    if (reason === 'revoked' || reason === 'stale') {
      context = {
        ...context,
        groups: context.groups.map((group) =>
          group.groupId === '1'
            ? { ...group, state: reason === 'revoked' ? 'REVOKED' : 'STALE' }
            : group,
        ),
      };
    }
    if (reason === 'account') {
      act(() => beginLeafSession('other-composer-account'));
      await leafCache.unlock('other-composer-account', Buffer.alloc(32, 19).toString('base64'));
      context = { ...context, accountId: 'other-composer-account' };
    }
    if (reason === 'conflict') {
      const lease = captureNativeComposerLease(id);
      if (!lease) throw new Error('Expected bound lease');
      await act(async () => {
        await expect(
          nativeComposer.write(lease, {
            text: 'Retained conflicting draft',
            files: { fileIds: [], pendingPastes: {} },
          }),
        ).rejects.toThrow();
      });
      expect(nativeComposer.getStatus()).toBe('conflict');
    }
    frames.length = 0;
    fixture.rerender(page(true));
    expect(frames[0]).toBe(false);
    expect(screen.getByLabelText(id)).toBeDisabled();
    await act(async () => {
      await Promise.resolve();
    });
    fixture.unmount();
  });

  test('failed hydration exposes retry only inside the composer and stays closed', async () => {
    const list = jest
      .spyOn(composerTransport, 'list')
      .mockRejectedValueOnce(new Error('PRIVATE_FAILURE'));
    list.mockResolvedValue([]);
    const save = jest.spyOn(composerTransport, 'save');
    const move = jest.spyOn(composerTransport, 'move');
    const fixture = mount();
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_recovery_failed');
    expect(screen.getByRole('alert')).not.toHaveClass('fixed');
    expect(screen.queryByText('PRIVATE_FAILURE')).toBeNull();
    expect(screen.getByLabelText('Composer')).toBeDisabled();
    expect(screen.getByText('Chat navigation')).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(screen.getByLabelText('Composer')).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('com_ui_leaf_composer_saved')).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
    fixture.unmount();
  });

  test('a scope recovery notice requires a composer owner', () => {
    render(
      <QueryClientProvider client={client}>
        <LeafComposerScopeRecovery conversationId="new" index={0} isSubmitting={false} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a failed exact binding exposes local retry which re-resolves without affecting another composer', async () => {
    const affected = '906c17f1-c7ad-51d9-97ef-c1f40b9490d1';
    const unaffected = 'b87c186c-6d22-401d-a179-d7f0e1d12019';
    const context = view();
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    const save = jest.spyOn(composerTransport, 'save');
    const move = jest.spyOn(composerTransport, 'move');
    const failure = new AxiosError('PRIVATE_BINDING_FAILURE', undefined, undefined, undefined, {
      status: 503,
      statusText: 'Unavailable',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: {},
    });
    let attempts = 0;
    const binding = jest
      .spyOn(dataService, 'getLeafConversationRoom')
      .mockImplementation(async (id) => {
        if (id === affected && ++attempts === 1) throw failure;
        return context.room;
      });
    const fixture = render(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>
          <section aria-label="Affected">
            <LeafComposerScopeRecovery conversationId={affected} index={0} isSubmitting={false} />
            <Composer conversationId={affected} />
          </section>
          <section aria-label="Unaffected">
            <LeafComposerScopeRecovery conversationId={unaffected} index={1} isSubmitting={false} />
            <Composer conversationId={unaffected} />
          </section>
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    await waitFor(() => expect(screen.getByLabelText(unaffected)).toBeEnabled());
    expect(screen.getByLabelText(affected)).toBeDisabled();
    expect(screen.getByRole('alert').closest('section')).toBe(
      screen.getByRole('region', { name: 'Affected' }),
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_recovery_failed');
    expect(screen.queryByText('PRIVATE_BINDING_FAILURE')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(screen.getByLabelText(affected)).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText(unaffected)).toBeEnabled();
    expect(binding.mock.calls.filter(([id]) => id === affected)).toHaveLength(2);
    expect(binding.mock.calls.filter(([id]) => id === unaffected)).toHaveLength(1);
    expect(
      client.getQueryState([QueryKeys.leafConversationRoom, 'composer-test', affected])?.status,
    ).toBe('success');
    expect(save).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    fixture.unmount();
  });

  test('retrying a missing binding cannot admit the current room as a replacement', async () => {
    const conversationId = '906c17f1-c7ad-51d9-97ef-c1f40b9490d1';
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    const binding = jest.spyOn(dataService, 'getLeafConversationRoom').mockResolvedValue(null);
    const fixture = render(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={view()}>
          <LeafComposerScopeRecovery
            conversationId={conversationId}
            index={0}
            isSubmitting={false}
          />
          <Composer conversationId={conversationId} />
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeEnabled(),
    );
    expect(screen.getByLabelText(conversationId)).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(binding).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeEnabled(),
    );
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.getByLabelText(conversationId)).toBeDisabled();
    expect(
      client.getQueryData([QueryKeys.leafConversationRoom, 'composer-test', conversationId]),
    ).toBeNull();
    act(() => lockActiveLeafSession());
    expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    expect(binding).toHaveBeenCalledTimes(2);
    fixture.unmount();
  });

  test('a binding retry completing after session retirement cannot publish a room or lease', async () => {
    const conversationId = '906c17f1-c7ad-51d9-97ef-c1f40b9490d1';
    const context = view();
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    let finish: (room: typeof context.room) => void = () => {
      throw new Error('TEST_REQUEST_NOT_STARTED');
    };
    const binding = jest
      .spyOn(dataService, 'getLeafConversationRoom')
      .mockRejectedValueOnce(new Error('TEST_BINDING_FAILURE'))
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const fixture = render(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>
          <LeafComposerScopeRecovery
            conversationId={conversationId}
            index={0}
            isSubmitting={false}
          />
          <Composer conversationId={conversationId} />
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(binding).toHaveBeenCalledTimes(2));
    act(() => lockActiveLeafSession());
    await act(async () => finish(context.room));
    await waitFor(() =>
      expect(
        client.getQueryState([QueryKeys.leafConversationRoom, 'composer-test', conversationId])
          ?.fetchStatus,
      ).toBe('idle'),
    );
    expect(
      client.getQueryData([QueryKeys.leafConversationRoom, 'composer-test', conversationId]),
    ).toBeUndefined();
    expect(screen.getByLabelText(conversationId)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeDisabled();
    fixture.unmount();
  });

  test('a replay conflict needs an explicit cloud choice and retains every original operation and candidate', async () => {
    const record: LeafComposerRecord = {
      room: { type: 'single', groupIds: ['1'] },
      slot: { kind: 'new', index: 0 },
      revision: 1,
      state: { text: 'Synthetic retained draft', files: { fileIds: [], pendingPastes: {} } },
    };
    const envelope = {
      version: 1,
      records: [record],
      operations: [
        {
          kind: 'save',
          input: {
            room: record.room,
            slot: record.slot,
            state: record.state,
            expectedRevision: 0,
            operationId: crypto.randomUUID(),
          },
        },
      ],
    };
    await leafCache.write('composer-test', 'composer-v1', envelope);
    jest.spyOn(composerTransport, 'list').mockResolvedValue([{ ...record, revision: 2 }]);
    const conflict = new AxiosError('Conflict', undefined, undefined, undefined, {
      status: 409,
      statusText: 'Conflict',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { error_code: 'COMPOSER_REVISION_CONFLICT' },
    });
    const save = jest.spyOn(composerTransport, 'save').mockRejectedValue(conflict);
    const fixture = mount(false, false);
    await waitFor(() => expect(nativeComposer.getStatus()).toBe('conflict'));
    expect(screen.queryByRole('alert')).toBeNull();
    const showScope = (index: number) =>
      fixture.rerender(
        <QueryClientProvider client={client}>
          <LeafComposerProvider context={view()}>
            <LeafComposerScopeRecovery conversationId="new" index={index} isSubmitting={false} />
            <Composer />
          </LeafComposerProvider>
        </QueryClientProvider>,
      );
    showScope(1);
    expect(screen.queryByRole('alert')).toBeNull();
    showScope(0);
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_conflict');
    expect(screen.getByLabelText('Composer')).toBeDisabled();
    expect(nativeComposer.getStatus()).toBe('conflict');
    expect(await leafCache.read('composer-test', 'composer-v1')).toEqual({
      ...envelope,
      revisionConflicts: [envelope.operations[0].input.operationId],
    });
    const otherId = crypto.randomUUID();
    jest.spyOn(dataService, 'getLeafConversationRoom').mockResolvedValue(view().room!);
    fixture.rerender(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={view()}>
          <LeafComposerStatus criticalOnly />
          <LeafComposerScopeRecovery conversationId={otherId} index={0} isSubmitting={false} />
          <Composer conversationId={otherId} />
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText(otherId)).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_conflict');
    expect(save).toHaveBeenCalledTimes(1);
    expect(await leafCache.read('composer-test', 'composer-v1')).toEqual({
      ...envelope,
      revisionConflicts: [envelope.operations[0].input.operationId],
    });
    showScope(0);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'com_ui_agent_version_restore' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_version_restore' }));
    await waitFor(() => expect(screen.getByLabelText('Composer')).toBeEnabled());
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    const retained = await leafCache.read<
      typeof envelope & { recoveries: { candidates: LeafComposerRecord[]; choice: string }[] }
    >('composer-test', 'composer-v1');
    expect(retained?.operations).toEqual(envelope.operations);
    expect(retained?.recoveries[0].candidates).toEqual(envelope.records);
    expect(retained?.recoveries[0].choice).toBe('cloud');
    fixture.unmount();
  });

  test('a page without an AI composer has no global hydration failure notice', async () => {
    jest.spyOn(composerTransport, 'list').mockRejectedValue(new Error('TEST_FAILURE'));
    const fixture = mount(false, false);
    await waitFor(() => expect(nativeComposer.getStatus()).toBe('failed'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    fixture.unmount();
  });
});
