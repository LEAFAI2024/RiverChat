import { useLayoutEffect } from 'react';
import { webcrypto } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { AxiosError, AxiosHeaders } from 'axios';
import { TextEncoder, TextDecoder } from 'node:util';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Constants, dataService, QueryKeys } from 'librechat-data-provider';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { LeafComposerRecord } from '../../../../packages/data-provider/src/leaf-composer';
import type { CachedLeafContext } from './cache';
import {
  composerTransport,
  nativeComposer,
  captureNativeComposerLease,
  configureNativeComposer,
  bindNativeComposer,
  updateNativeComposerContext,
} from './native-composer';
import {
  LeafComposerProvider,
  LeafComposerStatus,
  LeafComposerScopeRecovery,
  useLeafComposerReady,
  useNativeComposerScope,
} from './composer-provider';
import { canonicalComposerTarget } from '../../../../packages/data-provider/src/leaf-composer';
import { getBrowserTabId, getComposerDraftId, getDraft, clearAllDrafts } from '~/utils/drafts';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useLeafConversationRoom } from './hooks';
import { leafCache } from './cache';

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
const tabCacheName = `composer-v1:${getBrowserTabId()}`;

function Composer({
  conversationId = 'new',
  index = 0,
  isSubmitting = false,
  draftId,
}: {
  conversationId?: string;
  index?: number;
  isSubmitting?: boolean;
  draftId?: string;
}) {
  const ready = useLeafComposerReady();
  const lease = useNativeComposerScope(
    draftId ?? getComposerDraftId(index, conversationId, isSubmitting),
    conversationId,
  );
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

  test.each(['new', `${Constants.PENDING_CONVO}`, 'new:1', `${Constants.PENDING_CONVO}:1`])(
    '%s resolves the selected Group before a pane has rebound and preserves the old draft',
    async (id) => {
      const context = { ...view(), composerTabId: getBrowserTabId() };
      context.groups.push({ ...context.groups[0], groupId: '2' });
      jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
      jest.spyOn(composerTransport, 'save').mockImplementation(async (input) => ({
        operationId: input.operationId,
        records: [
          {
            ...canonicalComposerTarget(input),
            revision: input.expectedRevision + 1,
            state: input.state,
          },
        ],
      }));
      configureNativeComposer('leaf', context);
      nativeComposer.setTransport(composerTransport);
      await nativeComposer.initialize(context);
      const slot = {
        kind: id.startsWith('new') ? ('new' as const) : ('pending' as const),
        index: id.endsWith(':1') ? 1 : 0,
      };
      const previous = bindNativeComposer(id, {
        room: { type: 'single', groupIds: ['1'] },
        slot,
      });
      await nativeComposer.write(previous, {
        text: 'Keep Group 1 draft',
        files: { fileIds: [], pendingPastes: {} },
      });
      const next = { ...context, room: { ...context.room!, groupIds: ['2'] } };
      updateNativeComposerContext(next);
      expect(() => clearAllDrafts(id, previous)).not.toThrow();
      expect(() => clearAllDrafts(id)).not.toThrow();
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
      const current = captureNativeComposerLease(id)!;
      expect(current.target.room.groupIds).toEqual(['2']);
      expect(nativeComposer.read(current).text).toBe('');
      expect(() => bindNativeComposer(id, previous.target)).toThrow('LEAF_COMPOSER_RETIRED');
      expect(captureNativeComposerLease(id)?.target.room.groupIds).toEqual(['2']);
      updateNativeComposerContext(context);
      expect(nativeComposer.read(captureNativeComposerLease(id)!).text).toBe('Keep Group 1 draft');
    },
  );

  test('shows a recovery warning instead of treating a failed preservation lookup as empty', async () => {
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    jest
      .spyOn(leafCache, 'hasPreserved')
      .mockRejectedValue(new Error('LEAF_COMPOSER_STORAGE_FAILED'));
    const fixture = mount(true, false);

    try {
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(
          'com_ui_leaf_composer_preserved_status_failed',
        ),
      );
      expect(screen.queryByText('com_ui_leaf_composer_preserved')).toBeNull();
    } finally {
      fixture.unmount();
    }
  });

  test('ignores a preservation lookup that finishes after the active account changes', async () => {
    let context = view();
    const list = jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
    const pendingA: ((value: boolean) => void)[] = [];
    const hasPreserved = jest.spyOn(leafCache, 'hasPreserved').mockImplementation((accountId) => {
      if (accountId !== 'composer-test') return Promise.resolve(false);
      return new Promise((resolve) => pendingA.push(resolve));
    });
    const page = () => (
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>
          <LeafComposerStatus />
        </LeafComposerProvider>
      </QueryClientProvider>
    );
    const fixture = render(page());

    try {
      await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(pendingA.length).toBeGreaterThan(0));
      act(() => beginLeafSession('other-composer-account'));
      await leafCache.unlock('other-composer-account', Buffer.alloc(32, 19).toString('base64'));
      context = { ...context, accountId: 'other-composer-account' };
      fixture.rerender(page());

      await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(hasPreserved).toHaveBeenCalledWith('other-composer-account', expect.any(String)),
      );
      await act(async () => pendingA.forEach((resolve) => resolve(true)));
      expect(screen.queryByText('com_ui_leaf_composer_preserved')).toBeNull();
    } finally {
      fixture.unmount();
    }
  });

  async function retainScopeConflicts(records: LeafComposerRecord[]) {
    const envelope = {
      version: 1,
      records,
      operations: records.map((record) => ({
        kind: 'save' as const,
        input: {
          room: record.room,
          slot: record.slot,
          state: record.state,
          expectedRevision: 0,
          operationId: crypto.randomUUID(),
        },
      })),
    };
    await leafCache.write('composer-test', 'composer-v1', envelope);
    const cloud = records.map((record) => ({
      ...record,
      revision: 2,
      state: { ...record.state, text: `Cloud ${record.state.text}` },
    }));
    const list = jest.spyOn(composerTransport, 'list').mockResolvedValue(cloud);
    const conflict = new AxiosError('Conflict', undefined, undefined, undefined, {
      status: 409,
      statusText: 'Conflict',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { error_code: 'COMPOSER_REVISION_CONFLICT' },
    });
    const save = jest.spyOn(composerTransport, 'save').mockImplementation(async (input) => {
      if (!input.clientId) throw conflict;
      return {
        operationId: input.operationId,
        records: [
          {
            ...canonicalComposerTarget(input),
            revision: input.expectedRevision + 1,
            state: input.state,
          },
        ],
      };
    });
    const move = jest.spyOn(composerTransport, 'move');
    return { envelope, cloud, list, save, move };
  }

  function scopeRecord(slot: LeafComposerRecord['slot'], groupId = '1'): LeafComposerRecord {
    return {
      room: { type: 'single', groupIds: [groupId] },
      slot,
      revision: 1,
      state: {
        text: `Retained ${groupId} ${JSON.stringify(slot)}`,
        files: { fileIds: [], pendingPastes: {} },
      },
    };
  }

  test.each([
    { name: 'idle-only', kinds: ['new'] as const },
    { name: 'pending-only', kinds: ['pending'] as const },
    { name: 'both', kinds: ['new', 'pending'] as const },
  ])('$name conflicts auto-restore only the matching room and pane', async ({ kinds }) => {
    const index = 0;
    const context = view();
    context.groups.push({ ...context.groups[0], groupId: '2' });
    const selected = kinds.map((kind) => scopeRecord({ kind, index }));
    const foreign = [
      scopeRecord({ kind: 'new', index }, '2'),
      scopeRecord({ kind: 'pending', index }, '2'),
      scopeRecord({ kind: 'new', index: 1 - index }),
      scopeRecord({ kind: 'pending', index: 1 - index }),
    ];
    const { envelope, cloud, list, save, move } = await retainScopeConflicts([
      ...selected,
      ...foreign,
    ]);
    const fixture = render(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>
          <LeafComposerScopeRecovery conversationId="new" index={index} isSubmitting={false} />
          <Composer index={index} />
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
    try {
      await waitFor(() =>
        expect(nativeComposer.getConflicts()).toHaveLength(
          envelope.operations.length - selected.length,
        ),
      );
      await waitFor(() =>
        expect(save).toHaveBeenCalledTimes(envelope.operations.length + selected.length),
      );
      expect(screen.queryByRole('button', { name: 'com_ui_agent_version_restore' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'com_nav_save_drafts' })).toBeNull();
      expect(list).toHaveBeenCalledTimes(1 + selected.length);
      expect(save).toHaveBeenCalledTimes(envelope.operations.length + selected.length);
      expect(move).not.toHaveBeenCalled();
      const remaining = envelope.operations.slice(selected.length);
      const retained = await leafCache.read<
        typeof envelope & {
          revisionConflicts: string[];
          recoveries: { id: string; choice: string; cloud: LeafComposerRecord[] }[];
        }
      >('composer-test', tabCacheName);
      expect(retained?.revisionConflicts).toEqual(remaining.map((op) => op.input.operationId));
      expect(retained?.recoveries.map(({ id, choice }) => ({ id, choice }))).toEqual(
        envelope.operations.slice(0, selected.length).map((op) => ({
          id: op.input.operationId,
          choice: 'local',
        })),
      );
      for (let at = 0; at < selected.length; at++) {
        const lease = nativeComposer.capture(selected[at]);
        expect(nativeComposer.isCurrent(lease)).toBe(true);
        expect(nativeComposer.read(lease)).toEqual(selected[at].state);
        expect(retained?.recoveries[at].cloud).toContainEqual(cloud[at]);
      }
      await waitFor(() => expect(screen.getByLabelText('Composer')).toBeEnabled());
      expect(nativeComposer.getConflicts().map((entry) => entry.id)).toEqual(
        envelope.operations.slice(selected.length).map((operation) => operation.input.operationId),
      );
      expect(retained?.operations).toEqual(envelope.operations);
      expect(save).toHaveBeenCalledTimes(envelope.operations.length + selected.length);
      expect(move).not.toHaveBeenCalled();
    } finally {
      fixture.unmount();
    }
  });

  test.each(['conversation', 'conversation-new-pane', 'answer-mode', 'submitting'] as const)(
    '%s recovery does not expose or unlock sibling idle/pending conflicts',
    async (mode) => {
      const conversationId = mode === 'submitting' ? 'new' : crypto.randomUUID();
      const actionId = crypto.randomUUID();
      const isSubmitting = mode === 'submitting';
      let draftId: string | undefined;
      let slot: LeafComposerRecord['slot'] = { kind: 'conversation', id: conversationId };
      if (mode === 'answer-mode') {
        draftId = `ask-answer:${actionId}`;
        slot = { kind: 'ask-answer', conversationId, actionId };
      } else if (mode === 'conversation-new-pane') {
        draftId = 'new';
        slot = { kind: 'new', index: 0 };
      } else if (isSubmitting) {
        slot = { kind: 'pending', index: 0 };
      }
      const selected = scopeRecord(slot);
      const siblings = [
        ...(slot.kind === 'new' ? [] : [scopeRecord({ kind: 'new', index: 0 })]),
        ...(slot.kind === 'pending' ? [] : [scopeRecord({ kind: 'pending', index: 0 })]),
      ];
      const context = view();
      jest.spyOn(dataService, 'getLeafConversationRoom').mockResolvedValue(context.room);
      const { envelope, save, move } = await retainScopeConflicts([selected, ...siblings]);
      const fixture = render(
        <QueryClientProvider client={client}>
          <LeafComposerProvider context={context}>
            <LeafComposerScopeRecovery
              conversationId={conversationId}
              index={0}
              isSubmitting={isSubmitting}
              draftId={draftId}
            />
            <Composer
              conversationId={conversationId}
              isSubmitting={isSubmitting}
              draftId={draftId}
            />
          </LeafComposerProvider>
        </QueryClientProvider>,
      );
      try {
        await waitFor(() => expect(nativeComposer.getConflicts()).toHaveLength(siblings.length));
        expect(screen.queryByRole('button', { name: 'com_ui_agent_version_restore' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'com_nav_save_drafts' })).toBeNull();
        expect(nativeComposer.isCurrent(nativeComposer.capture(selected))).toBe(true);
        expect(nativeComposer.read(nativeComposer.capture(selected))).toEqual(selected.state);
        for (const record of siblings) {
          expect(() => nativeComposer.capture(record)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
        }
        expect(nativeComposer.getConflicts().map((entry) => entry.id)).toEqual(
          envelope.operations.slice(1).map((operation) => operation.input.operationId),
        );
        await waitFor(() => expect(save).toHaveBeenCalledTimes(envelope.operations.length + 1));
        expect(move).not.toHaveBeenCalled();
        const cached = await leafCache.read<{
          recoveries: { choice: string; cloud: LeafComposerRecord[] }[];
        }>('composer-test', tabCacheName);
        expect(cached?.recoveries[0].choice).toBe('local');
        expect(cached?.recoveries[0].cloud[0].state.text).toContain('Cloud');
      } finally {
        fixture.unmount();
      }
    },
  );

  test('synchronous draft readers mount only after hydration without changing retained encrypted drafts', async () => {
    const record: LeafComposerRecord = {
      room: { type: 'single', groupIds: ['1'] },
      slot: { kind: 'new', index: 0 },
      revision: 1,
      state: { text: 'Persisted hydration draft', files: { fileIds: [], pendingPastes: {} } },
    };
    const envelope = { version: 1, records: [record], operations: [] };
    await leafCache.write('composer-test', 'composer-v1', envelope);
    const ciphertext = localStorage.getItem('leaf:v1:composer-test:composer-v1');
    expect(ciphertext).not.toBeNull();
    let finish!: (records: LeafComposerRecord[]) => void;
    const list = jest
      .spyOn(composerTransport, 'list')
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const save = jest.spyOn(composerTransport, 'save');
    const move = jest.spyOn(composerTransport, 'move');
    const reads = jest.fn();
    function DirectReader() {
      reads();
      return <textarea aria-label="Direct draft" readOnly value={getDraft('new') ?? ''} />;
    }
    const fixture = render(
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={view()}>
          <nav>{'Chat navigation'}</nav>
          <DirectReader />
        </LeafComposerProvider>
      </QueryClientProvider>,
    );
    try {
      await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
      expect(screen.queryByText('Chat navigation')).toBeNull();
      expect(reads).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Direct draft')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_composer_loading');
      expect(() => captureNativeComposerLease('new')).toThrow('LEAF_COMPOSER_NOT_HYDRATED');
      expect(localStorage.getItem('leaf:v1:composer-test:composer-v1')).toBe(ciphertext);
      expect(save).not.toHaveBeenCalled();
      expect(move).not.toHaveBeenCalled();
      await act(async () => finish([record]));
      await waitFor(() =>
        expect(screen.getByLabelText('Direct draft')).toHaveValue(record.state.text),
      );
      expect(reads).toHaveBeenCalled();
      expect(await leafCache.read('composer-test', 'composer-v1')).toEqual(envelope);
      expect(save).not.toHaveBeenCalled();
      expect(move).not.toHaveBeenCalled();
    } finally {
      fixture.unmount();
    }
  });

  test('A-to-B rerender unmounts synchronous draft readers before effects and waits for B hydration', async () => {
    let context = view();
    const a: LeafComposerRecord = {
      room: { type: 'single', groupIds: ['1'] },
      slot: { kind: 'new', index: 0 },
      revision: 1,
      state: { text: 'Account A draft', files: { fileIds: [], pendingPastes: {} } },
    };
    const b = { ...a, state: { ...a.state, text: 'Account B draft' } };
    const list = jest.spyOn(composerTransport, 'list').mockResolvedValueOnce([a]);
    const save = jest.spyOn(composerTransport, 'save');
    const move = jest.spyOn(composerTransport, 'move');
    const reads = jest.fn();
    const commits: { accountId: string; readerMounted: boolean }[] = [];
    function DirectReader() {
      reads(context.accountId);
      return <textarea aria-label="Direct draft" readOnly value={getDraft('new') ?? ''} />;
    }
    function CommitProbe({ accountId }: { accountId: string }) {
      useLayoutEffect(() => {
        commits.push({
          accountId,
          readerMounted: screen.queryByLabelText('Direct draft') !== null,
        });
      }, [accountId]);
      return null;
    }
    const page = () => (
      <QueryClientProvider client={client}>
        <LeafComposerProvider context={context}>
          <DirectReader />
        </LeafComposerProvider>
        <CommitProbe accountId={context.accountId} />
      </QueryClientProvider>
    );
    const fixture = render(page());
    try {
      await waitFor(() => expect(screen.getByLabelText('Direct draft')).toHaveValue(a.state.text));
      const ciphertext = localStorage.getItem('leaf:v1:composer-test:composer-v1');
      let finish!: (records: LeafComposerRecord[]) => void;
      list.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      act(() => beginLeafSession('other-composer-account'));
      await leafCache.unlock('other-composer-account', Buffer.alloc(32, 19).toString('base64'));
      context = { ...context, accountId: 'other-composer-account' };
      reads.mockClear();
      fixture.rerender(page());
      expect(commits[commits.length - 1]).toEqual({
        accountId: 'other-composer-account',
        readerMounted: false,
      });
      expect(reads).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Direct draft')).toBeNull();
      await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      expect(localStorage.getItem('leaf:v1:composer-test:composer-v1')).toBe(ciphertext);
      await act(async () => finish([b]));
      await waitFor(() => expect(screen.getByLabelText('Direct draft')).toHaveValue(b.state.text));
      expect(reads.mock.calls.every(([accountId]) => accountId === context.accountId)).toBe(true);
      expect(localStorage.getItem('leaf:v1:composer-test:composer-v1')).toBe(ciphertext);
      expect(save).not.toHaveBeenCalled();
      expect(move).not.toHaveBeenCalled();
    } finally {
      fixture.unmount();
    }
  });

  test.each(['initial', 'retry'] as const)(
    'late account A %s hydration cannot publish readiness or drafts into account B',
    async (phase) => {
      let context = view();
      const a: LeafComposerRecord = {
        room: { type: 'single', groupIds: ['1'] },
        slot: { kind: 'new', index: 0 },
        revision: 1,
        state: { text: 'Retired A draft', files: { fileIds: [], pendingPastes: {} } },
      };
      const b = { ...a, state: { ...a.state, text: 'Current B draft' } };
      const list = jest.spyOn(composerTransport, 'list');
      if (phase === 'retry') list.mockRejectedValueOnce(new Error('PRIVATE_A_HYDRATION_FAILURE'));
      let finish!: (records: LeafComposerRecord[]) => void;
      list.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      list.mockResolvedValue([b]);
      const save = jest.spyOn(composerTransport, 'save');
      const move = jest.spyOn(composerTransport, 'move');
      function DirectReader() {
        return <textarea aria-label="Direct draft" readOnly value={getDraft('new') ?? ''} />;
      }
      const page = () => (
        <QueryClientProvider client={client}>
          <LeafComposerProvider context={context}>
            <DirectReader />
            <Composer />
          </LeafComposerProvider>
        </QueryClientProvider>
      );
      const fixture = render(page());
      try {
        if (phase === 'retry') {
          await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
          fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
        }
        await waitFor(() => expect(list).toHaveBeenCalledTimes(phase === 'retry' ? 2 : 1));
        act(() => beginLeafSession('other-composer-account'));
        await leafCache.unlock('other-composer-account', Buffer.alloc(32, 19).toString('base64'));
        context = { ...context, accountId: 'other-composer-account' };
        fixture.rerender(page());
        await waitFor(() => expect(screen.getByLabelText('Composer')).toBeEnabled());
        expect(screen.getByLabelText('Direct draft')).toHaveValue(b.state.text);
        const lease = captureNativeComposerLease('new');
        if (!lease) throw new Error('Expected B lease');
        const ciphertext = localStorage.getItem(`leaf:v1:other-composer-account:${tabCacheName}`);
        expect(ciphertext).not.toBeNull();
        await act(async () => finish([a]));
        expect(screen.getByLabelText('Composer')).toBeEnabled();
        expect(screen.getByLabelText('Direct draft')).toHaveValue(b.state.text);
        expect(nativeComposer.isCurrent(lease)).toBe(true);
        expect(nativeComposer.read(lease).text).toBe(b.state.text);
        expect(localStorage.getItem(`leaf:v1:other-composer-account:${tabCacheName}`)).toBe(
          ciphertext,
        );
        expect(localStorage.getItem('leaf:v1:composer-test:composer-v1')).toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(move).not.toHaveBeenCalled();
      } finally {
        fixture.unmount();
      }
    },
  );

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

  test.each(['success', '403', 'missing', 'retired'] as const)(
    'an idle invalidated exact binding revalidates once and stays closed until %s settles',
    async (outcome) => {
      const affected = crypto.randomUUID();
      const unaffected = crypto.randomUUID();
      const context = view();
      context.groups.push({ ...context.groups[0], groupId: '2' });
      jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
      const binding = jest
        .spyOn(dataService, 'getLeafConversationRoom')
        .mockResolvedValue(context.room);
      const save = jest.spyOn(composerTransport, 'save');
      const move = jest.spyOn(composerTransport, 'move');
      const page = () => (
        <QueryClientProvider client={client}>
          <LeafComposerProvider context={context}>
            <LeafComposerScopeRecovery conversationId={affected} index={0} isSubmitting={false} />
            <Composer conversationId={affected} />
            <Composer conversationId={unaffected} />
          </LeafComposerProvider>
        </QueryClientProvider>
      );
      const fixture = render(page());
      try {
        await waitFor(() => expect(screen.getByLabelText(affected)).toBeEnabled());
        await waitFor(() => expect(screen.getByLabelText(unaffected)).toBeEnabled());
        const previous = captureNativeComposerLease(affected);
        if (!previous) throw new Error('Expected exact binding lease');
        const initialReads = binding.mock.calls.filter(([id]) => id === affected).length;
        const otherReads = binding.mock.calls.filter(([id]) => id === unaffected).length;
        let finish!: (room: typeof context.room) => void;
        let fail!: (error: Error) => void;
        binding.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finish = resolve;
              fail = reject;
            }),
        );
        const key = [QueryKeys.leafConversationRoom, context.accountId, affected];
        await act(async () => {
          await client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
        });
        await waitFor(() =>
          expect(binding.mock.calls.filter(([id]) => id === affected)).toHaveLength(
            initialReads + 1,
          ),
        );
        expect(screen.getByLabelText(affected)).toBeDisabled();
        expect(screen.getByLabelText(unaffected)).toBeEnabled();
        if (outcome === 'retired') act(() => lockActiveLeafSession());
        await act(async () => {
          if (outcome === '403') {
            fail(
              new AxiosError('Private rejection', undefined, undefined, undefined, {
                status: 403,
                statusText: 'Forbidden',
                headers: {},
                config: { headers: new AxiosHeaders() },
                data: {},
              }),
            );
          } else {
            finish(outcome === 'missing' ? null : { ...context.room!, groupIds: ['2'] });
          }
        });
        if (outcome === 'success') {
          await waitFor(() => expect(screen.getByLabelText(affected)).toBeEnabled());
          expect(captureNativeComposerLease(affected)?.target.room.groupIds).toEqual(['2']);
          expect(context.room?.groupIds).toEqual(['1']);
        } else {
          await waitFor(() => expect(client.getQueryState(key)?.fetchStatus).toBe('idle'));
          expect(screen.getByLabelText(affected)).toBeDisabled();
          if (outcome !== 'retired') expect(screen.getByRole('alert')).toBeVisible();
          expect(screen.queryByText('Private rejection')).toBeNull();
          if (outcome === 'missing') expect(client.getQueryData(key)).toBeNull();
          if (outcome === 'retired') {
            expect(nativeComposer.isCurrent(previous)).toBe(false);
            expect(client.getQueryData(key)).not.toEqual(
              expect.objectContaining({ groupIds: ['2'] }),
            );
          }
        }
        fixture.rerender(page());
        await act(async () => {
          await Promise.resolve();
        });
        expect(binding.mock.calls.filter(([id]) => id === affected)).toHaveLength(initialReads + 1);
        expect(binding.mock.calls.filter(([id]) => id === unaffected)).toHaveLength(otherReads);
        expect(save).not.toHaveBeenCalled();
        expect(move).not.toHaveBeenCalled();
      } finally {
        fixture.unmount();
      }
    },
  );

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
    if (reason === 'account') {
      expect(frames).toHaveLength(0);
      expect(screen.queryByLabelText(id)).toBeNull();
    } else {
      expect(frames[0]).toBe(false);
      expect(screen.getByLabelText(id)).toBeDisabled();
    }
    await act(async () => {
      await Promise.resolve();
    });
    fixture.unmount();
  });

  test('failed hydration exposes retry at the boundary and keeps descendants unmounted', async () => {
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
    expect(screen.queryByLabelText('Composer')).toBeNull();
    expect(screen.queryByText('Chat navigation')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(screen.getByLabelText('Composer')).toBeEnabled());
    expect(screen.getByText('Chat navigation')).toBeVisible();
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

  test('a replay conflict restores this draft automatically, retains the cloud version, and offers no choice', async () => {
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
    const save = jest.spyOn(composerTransport, 'save').mockImplementation(async (input) => {
      if (!input.clientId) throw conflict;
      return {
        operationId: input.operationId,
        records: [
          {
            ...canonicalComposerTarget(input),
            revision: input.expectedRevision + 1,
            state: input.state,
          },
        ],
      };
    });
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
    await waitFor(() => expect(screen.getByLabelText('Composer')).toBeEnabled());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'com_ui_agent_version_restore' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'com_nav_save_drafts' })).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    const retained = await leafCache.read<
      typeof envelope & {
        recoveries: {
          candidates: LeafComposerRecord[];
          cloud: LeafComposerRecord[];
          local: LeafComposerRecord[];
          choice: string;
        }[];
      }
    >('composer-test', tabCacheName);
    expect(retained?.operations).toEqual(envelope.operations);
    expect(retained?.recoveries[0].candidates).toEqual(envelope.records);
    expect(retained?.recoveries[0].cloud[0].revision).toBe(2);
    expect(retained?.recoveries[0].local[0]).toMatchObject(envelope.records[0]);
    expect(retained?.recoveries[0].local[0].clientId).toBe(getBrowserTabId());
    expect(retained?.recoveries[0].choice).toBe('local');
    const lease = captureNativeComposerLease(getComposerDraftId(0, 'new', false));
    expect(lease && nativeComposer.read(lease).text).toBe('Synthetic retained draft');
    fixture.unmount();
  });

  test('hydration failure remains visible without a descendant status consumer', async () => {
    jest.spyOn(composerTransport, 'list').mockRejectedValue(new Error('TEST_FAILURE'));
    const fixture = mount(false, false);
    await waitFor(() => expect(nativeComposer.getStatus()).toBe('failed'));
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_recovery_failed');
    expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeEnabled();
    expect(screen.queryByLabelText('Composer')).toBeNull();
    fixture.unmount();
  });
});
