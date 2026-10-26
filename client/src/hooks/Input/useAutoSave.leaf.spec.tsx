import { useRef, useState } from 'react';
import { RecoilRoot } from 'recoil';
import { webcrypto } from 'node:crypto';
import { useForm } from 'react-hook-form';
import { serialize, deserialize } from 'node:v8';
import { TextEncoder, TextDecoder } from 'node:util';
import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { TFile } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type {
  LeafComposerMutation,
  LeafComposerMove,
  LeafComposerRecord,
} from '../../../../packages/data-provider/src/leaf-composer';
import type { CachedLeafContext } from '~/data-provider/Leaf/cache';
import type { ChatFormValues } from '~/common';
import type { ExtendedFile } from '~/common';
import {
  canonicalComposerTarget,
  composerTargetKey,
} from '../../../../packages/data-provider/src/leaf-composer';
import {
  clearDraft,
  getBrowserTabId,
  getDraft,
  getFilesDraft,
  getPendingDraftId,
} from '~/utils/drafts';
import { LeafComposerProvider, LeafComposerStatus } from '~/data-provider/Leaf/composer-provider';
import { nativeComposer, captureNativeComposerLease } from '~/data-provider/Leaf/native-composer';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { ChatFormProvider, useChatFormContext } from '~/Providers/ChatFormContext';
import { leafCache } from '~/data-provider/Leaf/cache';
import { useAutoSave } from './useAutoSave';

const mockRows = new Map<string, LeafComposerRecord>();
const tabComposerCacheName = `composer-v1:${getBrowserTabId()}`;
const mockList = jest.fn(async () => [...mockRows.values()]);
const mockSave = jest.fn(async (input: LeafComposerMutation) => {
  const record = {
    ...canonicalComposerTarget(input),
    revision: input.expectedRevision + 1,
    state: input.state,
  };
  mockRows.set(composerTargetKey(input), record);
  return { operationId: input.operationId, records: [record] };
});
const mockMove = jest.fn(async (input: LeafComposerMove) => {
  const from = mockRows.get(composerTargetKey(input.from))!;
  const records = [
    {
      ...canonicalComposerTarget(input.from),
      revision: input.from.expectedRevision + 1,
      state: { text: '', files: { fileIds: [], pendingPastes: {} } },
    },
    {
      ...canonicalComposerTarget(input.to),
      revision: input.to.expectedRevision + 1,
      state: from.state,
    },
  ];
  for (const record of records) mockRows.set(composerTargetKey(record), record);
  return { operationId: input.operationId, records };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  apiBaseUrl: () => '',
  request: {
    get: () => mockList(),
    post: (url: string, input: LeafComposerMutation | LeafComposerMove) =>
      url.endsWith('/move')
        ? mockMove(input as LeafComposerMove)
        : mockSave(input as LeafComposerMutation),
  },
  dataService: {
    getLeafConversationRoom: async () => ({
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    }),
  },
}));
jest.mock('~/Providers', () => jest.requireActual('~/Providers/ChatFormContext'));
jest.mock('~/utils', () => jest.requireActual('~/utils/drafts'));
const mockFiles: (TFile & ExtendedFile)[] = [];
jest.mock('~/data-provider', () => ({ useGetFiles: () => ({ data: mockFiles }) }));
jest.mock('~/hooks/Files/useFileHandling', () => ({ hasInFlightUpload: () => false }));
jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  return {
    __esModule: true,
    default: { saveDrafts: atom({ key: 'actual-leaf-autosave-enabled', default: true }) },
  };
});
jest.mock('@librechat/client', () => ({
  Spinner: ({ className }: { className?: string }) => (
    <svg aria-hidden="true" className={className} />
  ),
  Button: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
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
const context = (accountId = 'A'): CachedLeafContext => ({
  accountId,
  room: { type: 'single', groupIds: ['1'], state: 'READY', updatedAt: new Date().toISOString() },
  cacheMaxAgeMs: 72 * 3600000,
  servedAt: new Date().toISOString(),
  sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  groups: [
    {
      groupId: '1',
      name: 'Synthetic',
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
type ComposerProps = { id?: string; submitting?: boolean; index?: number; draftId?: string };
function ComposerInput({ id = 'new', submitting = false, index = 0, draftId }: ComposerProps) {
  const form = useChatFormContext();
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const [files, setFiles] = useState<Map<string, ExtendedFile>>(new Map());
  const {
    composerLease: lease,
    recoveryFailed,
    recoveryPending,
    retryRecovery,
  } = useAutoSave({
    index,
    conversationId: id,
    isSubmitting: submitting,
    draftId,
    textAreaRef,
    files,
    setFiles,
  });
  const register = form.register('text');
  return (
    <>
      <button
        type="button"
        onClick={() =>
          setFiles(
            new Map([
              [
                'transition-upload',
                { file_id: 'transition-upload', filename: 'retained.txt', size: 1, progress: 1 },
              ],
            ]),
          )
        }
      >
        {'Attach transition file '}
        {index}
      </button>
      <span aria-label={`Attached files ${index}`}>
        {Array.from(files.values(), (file) => file.filename).join(',')}
      </span>
      {recoveryFailed && (
        <button type="button" onClick={retryRecovery}>
          {'com_ui_leaf_retry'}
        </button>
      )}
      <textarea
        aria-label={`Composer ${index}`}
        data-ready={lease !== null && !recoveryPending}
        disabled={lease === null || recoveryPending}
        {...register}
        ref={(node) => {
          register.ref(node);
          Object.assign(textAreaRef, { current: node });
        }}
      />
    </>
  );
}
function Composer(props: ComposerProps) {
  const form = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  return (
    <ChatFormProvider {...form}>
      <ComposerInput {...props} />
    </ChatFormProvider>
  );
}
function Fixture({ children, view }: { children: ReactNode; view: CachedLeafContext }) {
  return (
    <RecoilRoot>
      <LeafComposerProvider context={view}>{children}</LeafComposerProvider>
    </RecoilRoot>
  );
}
describe('actual Leaf autosave, React Query, native utilities and encrypted cache', () => {
  const key = Buffer.alloc(32, 17).toString('base64');
  beforeEach(async () => {
    localStorage.clear();
    mockFiles.length = 0;
    mockRows.clear();
    mockList.mockReset().mockImplementation(async () => [...mockRows.values()]);
    mockSave.mockClear();
    mockMove.mockClear();
    beginLeafSession('A');
    await leafCache.unlock('A', key);
  });
  afterEach(() => {
    act(() => lockActiveLeafSession());
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  function mount(children: ReactNode, view = context()) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      logger: { log: console.log, warn: console.warn, error: () => undefined },
    });
    return {
      client,
      ...render(
        <QueryClientProvider client={client}>
          <Fixture view={view}>{children}</Fixture>
        </QueryClientProvider>,
      ),
    };
  }
  test.each(['replay', 'move'] as const)(
    'pending-to-saved %s failure retains chips, text and source draft until explicit retry succeeds',
    async (phase) => {
      mockFiles.push({
        user: 'A',
        file_id: 'transition-upload',
        filename: 'retained.txt',
        filepath: '/synthetic/retained.txt',
        object: 'file',
        type: 'text/plain',
        embedded: false,
        usage: 0,
        size: 1,
        progress: 1,
        bytes: 1,
      });
      const view = context();
      const fixture = mount(<Composer submitting />, view);
      try {
        await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'Attach transition file 0' }));
        await waitFor(() =>
          expect(getFilesDraft(getPendingDraftId()).fileIds).toEqual(['transition-upload']),
        );
        await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
        if (phase === 'replay') mockSave.mockRejectedValueOnce(new Error('TEST_SAVE_FAILURE'));
        fireEvent.input(screen.getByLabelText('Composer 0'), {
          target: { value: 'Retained transition text' },
        });
        await waitFor(() => expect(getDraft(getPendingDraftId())).toBe('Retained transition text'));
        await waitFor(() =>
          expect(nativeComposer.getStatus()).toBe(
            phase === 'replay' ? 'failed' : 'cloud-confirmed',
          ),
        );
        if (phase === 'replay') mockSave.mockRejectedValueOnce(new Error('TEST_REPLAY_FAILURE'));
        else mockMove.mockRejectedValueOnce(new Error('TEST_MOVE_FAILURE'));
        const source = getFilesDraft(getPendingDraftId());
        const id = crypto.randomUUID();
        fixture.rerender(
          <QueryClientProvider client={fixture.client}>
            <Fixture view={view}>
              <Composer id={id} />
            </Fixture>
          </QueryClientProvider>,
        );
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeVisible(),
        );
        expect(screen.getByLabelText('Composer 0')).toBeDisabled();
        expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained transition text');
        expect(screen.getByLabelText('Attached files 0')).toHaveTextContent('retained.txt');
        expect(getDraft(getPendingDraftId())).toBe('Retained transition text');
        expect(getFilesDraft(getPendingDraftId())).toEqual(source);
        expect(getDraft(id)).toBe('');
        const retained = await leafCache.read<{
          records: LeafComposerRecord[];
          operations: { kind: string }[];
        }>('A', tabComposerCacheName);
        expect(retained?.records).toContainEqual(
          expect.objectContaining({
            slot: { kind: 'pending', index: 0 },
            state: expect.objectContaining({ text: 'Retained transition text' }),
          }),
        );
        expect(retained?.operations).toHaveLength(1);
        expect(retained?.operations[0].kind).toBe(phase === 'replay' ? 'save' : 'move');
        fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
        await waitFor(() => expect(getDraft(id)).toBe('Retained transition text'));
        await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
        expect(screen.queryByRole('button', { name: 'com_ui_leaf_retry' })).toBeNull();
        expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained transition text');
        expect(screen.getByLabelText('Attached files 0')).toHaveTextContent('retained.txt');
        expect(getFilesDraft(id).fileIds).toEqual(['transition-upload']);
        expect(getDraft(getPendingDraftId())).toBe('');
        expect(mockMove).toHaveBeenCalledTimes(phase === 'move' ? 2 : 1);
        if (phase === 'move') expect(mockMove.mock.calls[1][0]).toEqual(mockMove.mock.calls[0][0]);
      } finally {
        fixture.unmount();
        fixture.client.clear();
      }
    },
  );
  test.each([
    ['new', 'success'],
    ['new', 'missing'],
    ['new', 'failure'],
    ['pending', 'success'],
    ['pending', 'missing'],
    ['pending', 'failure'],
  ])(
    '%s-to-saved waits for the exact binding (%s) without writing or clearing drafts',
    async (source, outcome) => {
      const view = context();
      const sourceId = source === 'pending' ? getPendingDraftId() : 'new';
      const fixture = mount(<Composer submitting={source === 'pending'} />, view);
      const binding = jest.spyOn(dataService, 'getLeafConversationRoom');
      try {
        await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
        fireEvent.input(screen.getByLabelText('Composer 0'), {
          target: { value: 'Retained transition draft' },
        });
        await waitFor(() => expect(getDraft(sourceId)).toBe('Retained transition draft'));
        await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
        const envelope = await leafCache.read('A', tabComposerCacheName);
        const writes = mockSave.mock.calls.length;
        const id = crypto.randomUUID();
        let finish!: (room: typeof view.room) => void;
        let fail!: (error: Error) => void;
        binding.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finish = resolve;
              fail = reject;
            }),
        );
        fixture.rerender(
          <QueryClientProvider client={fixture.client}>
            <Fixture view={view}>
              <Composer id={id} />
            </Fixture>
          </QueryClientProvider>,
        );
        await waitFor(() => expect(binding).toHaveBeenCalledWith(id));
        expect(screen.getByLabelText('Composer 0')).toBeDisabled();
        expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained transition draft');
        expect(() => captureNativeComposerLease(id)).toThrow('LEAF_COMPOSER_SCOPE_MISSING');
        expect(getDraft(sourceId)).toBe('Retained transition draft');
        expect(mockSave).toHaveBeenCalledTimes(writes);
        expect(mockMove).not.toHaveBeenCalled();
        expect(await leafCache.read('A', tabComposerCacheName)).toEqual(envelope);
        await act(async () => {
          if (outcome === 'failure') fail(new Error('TEST_BINDING_FAILURE'));
          else finish(outcome === 'missing' ? null : view.room);
        });
        if (outcome === 'success') {
          await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
          if (source === 'pending') {
            await waitFor(() => expect(mockMove).toHaveBeenCalledTimes(1));
            expect(getDraft(id)).toBe('Retained transition draft');
          } else {
            expect(getDraft('new')).toBe('Retained transition draft');
            expect(mockMove).not.toHaveBeenCalled();
          }
        } else {
          await waitFor(() => expect(fixture.client.isFetching()).toBe(0));
          expect(screen.getByLabelText('Composer 0')).toBeDisabled();
          expect(getDraft(sourceId)).toBe('Retained transition draft');
          expect(mockSave).toHaveBeenCalledTimes(writes);
          expect(mockMove).not.toHaveBeenCalled();
          expect(await leafCache.read('A', tabComposerCacheName)).toEqual(envelope);
        }
      } finally {
        fixture.unmount();
        fixture.client.clear();
        binding.mockRestore();
      }
    },
  );
  test.each([false, true])(
    'switching before the text debounce preserves the departing draft without overwriting the destination (remount=%s)',
    async (remount) => {
      const from = crypto.randomUUID();
      const to = crypto.randomUUID();
      const target = {
        room: { type: 'single' as const, groupIds: ['1'] },
        slot: { kind: 'conversation' as const, id: to },
      };
      mockRows.set(composerTargetKey(target), {
        ...target,
        revision: 1,
        state: { text: 'Destination draft', files: { fileIds: [], pendingPastes: {} } },
      });
      const fixture = mount(<Composer id={from} key={from} />);
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      act(() => {
        fireEvent.input(screen.getByLabelText('Composer 0'), {
          target: { value: 'Departing draft' },
        });
        fixture.rerender(
          <QueryClientProvider client={fixture.client}>
            <Fixture view={context()}>
              <Composer id={to} key={remount ? to : from} />
            </Fixture>
          </QueryClientProvider>,
        );
      });
      await waitFor(() =>
        expect(screen.getByLabelText('Composer 0')).toHaveValue('Destination draft'),
      );
      await waitFor(() => expect(getDraft(from)).toBe('Departing draft'));
      expect(getDraft(to)).toBe('Destination draft');
      fixture.unmount();
      fixture.client.clear();
    },
  );

  test('pending-to-chat restoration is not rejected by another pane conflict', async () => {
    const id = crypto.randomUUID();
    const room = { type: 'single' as const, groupIds: ['1'] };
    const clientId = getBrowserTabId();
    const pending = { room, slot: { kind: 'pending' as const, index: 0 }, clientId };
    const other = { room, slot: { kind: 'new' as const, index: 1 }, clientId };
    const state = { text: 'Pending draft retained', files: { fileIds: [], pendingPastes: {} } };
    const operation = {
      kind: 'save',
      input: { ...other, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const pendingRecord = { ...pending, state, revision: 1 };
    mockRows.set(composerTargetKey(pending), pendingRecord);
    await leafCache.write('A', tabComposerCacheName, {
      version: 1,
      records: [pendingRecord, { ...other, state, revision: 1 }],
      operations: [operation],
      revisionConflicts: [operation.input.operationId],
    });
    const fixture = mount(<Composer id={id} submitting />);
    try {
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      fixture.rerender(
        <QueryClientProvider client={fixture.client}>
          <Fixture view={context()}>
            <Composer id={id} />
          </Fixture>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(mockMove).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      expect(screen.getByLabelText('Composer 0')).toHaveValue(state.text);
      expect(nativeComposer.getConflicts()[0].id).toBe(operation.input.operationId);
      expect(mockSave.mock.calls.every(([input]) => input.slot.kind === 'pending')).toBe(true);
    } finally {
      fixture.unmount();
      fixture.client.clear();
    }
  });

  test('pending-to-chat restoration leaves another pane failed save in the encrypted outbox', async () => {
    const id = crypto.randomUUID();
    const fixture = mount(<Composer id={id} submitting />);
    const failure = new Error('TEST_OTHER_PANE_SAVE_FAILURE');
    const originalSave = mockSave.getMockImplementation()!;
    try {
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      fireEvent.input(screen.getByLabelText('Composer 0'), {
        target: { value: 'Complete pending draft' },
      });
      await waitFor(() => expect(getDraft(getPendingDraftId())).toBe('Complete pending draft'));
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
      const other = nativeComposer.capture({
        room: { type: 'single', groupIds: ['1'] },
        slot: { kind: 'new', index: 1 },
      });
      mockSave.mockImplementation(async (input) => {
        if (composerTargetKey(input) === composerTargetKey(other.target)) throw failure;
        return originalSave(input);
      });
      await act(async () => {
        await expect(
          nativeComposer.write(other, {
            text: 'Other pane retained draft',
            files: { fileIds: [], pendingPastes: {} },
          }),
        ).rejects.toBe(failure);
      });
      const calls = mockSave.mock.calls.length;
      fixture.rerender(
        <QueryClientProvider client={fixture.client}>
          <Fixture view={context()}>
            <Composer id={id} />
          </Fixture>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(mockMove).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      expect(screen.getByLabelText('Composer 0')).toHaveValue('Complete pending draft');
      expect(screen.queryByRole('button', { name: 'com_ui_leaf_retry' })).not.toBeInTheDocument();
      expect(mockSave).toHaveBeenCalledTimes(calls);
      const retained = await leafCache.read<{
        operations: { input: LeafComposerMutation }[];
      }>('A', tabComposerCacheName);
      expect(retained?.operations).toHaveLength(1);
      expect(retained?.operations[0].input.state.text).toBe('Other pane retained draft');
      expect(nativeComposer.getStatus()).toBe('local');
    } finally {
      mockSave.mockImplementation(originalSave);
      fixture.unmount();
      fixture.client.clear();
    }
  });

  test('Tasks-style chat unmount and same-chat return reuse hydration and retain the encrypted outbox while a save is pending', async () => {
    const id = crypto.randomUUID();
    const binding = jest.spyOn(dataService, 'getLeafConversationRoom');
    let complete!: (ack: Awaited<ReturnType<typeof mockSave>>) => void;
    mockSave.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const fixture = mount(<Composer id={id} />);
    const show = (children: ReactNode) =>
      fixture.rerender(
        <QueryClientProvider client={fixture.client}>
          <Fixture view={context()}>{children}</Fixture>
        </QueryClientProvider>,
      );
    try {
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      fireEvent.input(screen.getByLabelText('Composer 0'), {
        target: { value: 'Retained pending draft' },
      });
      await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
      const envelope = await leafCache.read('A', tabComposerCacheName);
      const pending = mockSave.mock.calls[0][0];
      expect(envelope).toEqual(
        expect.objectContaining({ operations: [expect.objectContaining({ input: pending })] }),
      );
      show(<div data-testid="tasks-route" />);
      expect(screen.queryByLabelText('Composer 0')).toBeNull();
      expect(nativeComposer.getStatus()).toBe('pending');
      show(<Composer id={id} />);
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained pending draft');
      expect(mockList).toHaveBeenCalledTimes(1);
      expect(binding).toHaveBeenCalledTimes(1);
      expect(mockSave).toHaveBeenCalledTimes(1);
      expect(await leafCache.read('A', tabComposerCacheName)).toEqual(envelope);
      await act(async () => {
        complete({
          operationId: pending.operationId,
          records: [
            {
              ...canonicalComposerTarget(pending),
              revision: pending.expectedRevision + 1,
              state: pending.state,
            },
          ],
        });
      });
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
    } finally {
      fixture.unmount();
      fixture.client.clear();
    }
  });

  test('Task-to-Chat return after same-account relogin hydrates and replays the retained outbox with a new session lease', async () => {
    const fixture = mount(<Composer />);
    const page = (chat: boolean) => (
      <QueryClientProvider client={fixture.client}>
        {chat ? (
          <Fixture view={context()}>
            <Composer />
          </Fixture>
        ) : (
          <div data-testid="tasks-route" />
        )}
      </QueryClientProvider>
    );
    try {
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      // The mounted file effect first persists pendingUploadIds before any user edit.
      await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
      expect(mockSave.mock.calls[0][0].state.text).toBe('');
      mockSave.mockClear();
      const previous = captureNativeComposerLease('new');
      if (!previous) throw new Error('Expected A lease');
      mockSave.mockRejectedValueOnce(new Error('TEST_SAVE_FAILURE'));
      fireEvent.input(screen.getByLabelText('Composer 0'), {
        target: { value: 'Retained across relogin' },
      });
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('failed'));
      const pending = mockSave.mock.calls[0][0];
      expect(pending.state.text).toBe('Retained across relogin');
      const envelope = await leafCache.read('A', tabComposerCacheName);
      expect(envelope).toEqual(
        expect.objectContaining({ operations: [{ kind: 'save', input: pending }] }),
      );
      fixture.rerender(page(false));
      const ciphertext = localStorage.getItem(`leaf:v1:A:${tabComposerCacheName}`);
      expect(ciphertext).not.toBeNull();
      act(() => lockActiveLeafSession());
      expect(nativeComposer.isCurrent(previous)).toBe(false);
      expect(localStorage.getItem(`leaf:v1:A:${tabComposerCacheName}`)).toBe(ciphertext);
      act(() => beginLeafSession('A'));
      await leafCache.unlock('A', key);
      expect(await leafCache.read('A', tabComposerCacheName)).toEqual(envelope);
      fixture.rerender(page(true));
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained across relogin');
      expect(mockList).toHaveBeenCalledTimes(2);
      expect(mockSave).toHaveBeenCalledTimes(2);
      expect(mockSave.mock.calls[1][0]).toEqual(pending);
      const current = captureNativeComposerLease('new');
      if (!current) throw new Error('Expected relogin lease');
      expect(current.session.accountId).toBe('A');
      expect(current.session.generation).not.toBe(previous.session.generation);
      expect(nativeComposer.isCurrent(previous)).toBe(false);
      expect(nativeComposer.isCurrent(current)).toBe(true);
      expect(nativeComposer.getStatus()).toBe('cloud-confirmed');
      expect(await leafCache.read('A', tabComposerCacheName)).toEqual(
        expect.objectContaining({ operations: [] }),
      );
      expect(mockMove).not.toHaveBeenCalled();
    } finally {
      fixture.unmount();
      fixture.client.clear();
    }
  });

  test('a late account A save ACK cannot replace account B text, lease, status or encrypted outbox', async () => {
    let finish!: (ack: Awaited<ReturnType<typeof mockSave>>) => void;
    const fixture = mount(<Composer />);
    try {
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
      expect(mockSave.mock.calls[0][0].state.text).toBe('');
      mockSave.mockClear();
      mockSave.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      const previous = captureNativeComposerLease('new');
      if (!previous) throw new Error('Expected A lease');
      fireEvent.input(screen.getByLabelText('Composer 0'), {
        target: { value: 'Unacknowledged account A draft' },
      });
      await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
      const pending = mockSave.mock.calls[0][0];
      expect(pending.state.text).toBe('Unacknowledged account A draft');
      const aCiphertext = localStorage.getItem(`leaf:v1:A:${tabComposerCacheName}`);
      expect(aCiphertext).not.toBeNull();
      expect(await leafCache.read('A', tabComposerCacheName)).toEqual(
        expect.objectContaining({ operations: [{ kind: 'save', input: pending }] }),
      );
      // The HTTP fixture must expose B's rows, not A's account-partitioned server rows.
      mockRows.clear();
      act(() => beginLeafSession('B'));
      await leafCache.unlock('B', Buffer.alloc(32, 19).toString('base64'));
      fixture.rerender(
        <QueryClientProvider client={fixture.client}>
          <Fixture view={context('B')}>
            <Composer />
          </Fixture>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
      expect(screen.getByLabelText('Composer 0')).toHaveValue('');
      await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
      expect(mockSave.mock.calls[1][0].state.text).toBe('');
      fireEvent.input(screen.getByLabelText('Composer 0'), {
        target: { value: 'Current account B draft' },
      });
      await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(getDraft('new')).toBe('Current account B draft'));
      await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
      const current = captureNativeComposerLease('new');
      if (!current) throw new Error('Expected B lease');
      const bCiphertext = localStorage.getItem(`leaf:v1:B:${tabComposerCacheName}`);
      const bEnvelope = await leafCache.read('B', tabComposerCacheName);
      expect(bCiphertext).not.toBeNull();
      await act(async () => {
        finish({
          operationId: pending.operationId,
          records: [
            {
              ...canonicalComposerTarget(pending),
              revision: pending.expectedRevision + 1,
              state: pending.state,
            },
          ],
        });
      });
      expect(screen.getByLabelText('Composer 0')).toBeEnabled();
      expect(screen.getByLabelText('Composer 0')).toHaveValue('Current account B draft');
      expect(getDraft('new')).toBe('Current account B draft');
      expect(nativeComposer.isCurrent(previous)).toBe(false);
      expect(nativeComposer.isCurrent(current)).toBe(true);
      expect(nativeComposer.read(current).text).toBe('Current account B draft');
      expect(nativeComposer.getStatus()).toBe('cloud-confirmed');
      expect(localStorage.getItem(`leaf:v1:A:${tabComposerCacheName}`)).toBe(aCiphertext);
      expect(localStorage.getItem(`leaf:v1:B:${tabComposerCacheName}`)).toBe(bCiphertext);
      expect(await leafCache.read('B', tabComposerCacheName)).toEqual(bEnvelope);
      expect(mockSave).toHaveBeenCalledTimes(3);
      expect(mockMove).not.toHaveBeenCalled();
    } finally {
      fixture.unmount();
      fixture.client.clear();
    }
  });

  test('provider defers descendants during hydration without overwriting the retained encrypted draft', async () => {
    const record: LeafComposerRecord = {
      room: { type: 'single', groupIds: ['1'] },
      slot: { kind: 'conversation', id: crypto.randomUUID() },
      revision: 1,
      state: { text: 'Retained draft', files: { fileIds: [], pendingPastes: {} } },
    };
    await leafCache.write('A', 'composer-v1', { version: 1, records: [record], operations: [] });
    const ciphertext = localStorage.getItem('leaf:v1:A:composer-v1');
    expect(ciphertext).not.toBeNull();
    let complete!: (records: LeafComposerRecord[]) => void;
    mockList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const fixture = mount(
      <>
        <nav>{'Workspace navigation'}</nav>
        <LeafComposerStatus criticalOnly />
        <Composer id={record.slot.kind === 'conversation' ? record.slot.id : ''} />
      </>,
    );
    expect(screen.queryByText('Workspace navigation')).toBeNull();
    expect(screen.queryByLabelText('Composer 0')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_composer_loading');
    const activity = screen.getByRole('status');
    const dots = activity.querySelectorAll('.motion-safe\\:animate-bounce');
    expect(dots).toHaveLength(3);
    expect(dots[0].parentElement).toHaveAttribute('aria-hidden', 'true');
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(screen.queryByLabelText('Composer 0')).toBeNull();
    expect(localStorage.getItem('leaf:v1:A:composer-v1')).toBe(ciphertext);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    await act(async () => complete([record]));
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
    expect(screen.getByText('Workspace navigation')).toBeVisible();
    expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained draft');
    expect(screen.queryByText('com_ui_leaf_composer_loading')).toBeNull();
    expect(fixture.container.querySelector('.motion-safe\\:animate-bounce')).toBeNull();
    expect(mockSave.mock.calls.some(([input]) => input.state.text === '')).toBe(false);
    fixture.unmount();
    fixture.client.clear();
  });
  test('failed hydration retains the encrypted draft and blocks writes until real retry restores it', async () => {
    const record: LeafComposerRecord = {
      room: { type: 'single', groupIds: ['1'] },
      slot: { kind: 'new', index: 0 },
      revision: 1,
      state: {
        text: 'Retained after failed hydration',
        files: { fileIds: [], pendingPastes: {}, pendingUploadIds: [] },
      },
    };
    const envelope = { version: 1, records: [record], operations: [] };
    await leafCache.write('A', 'composer-v1', envelope);
    const ciphertext = localStorage.getItem('leaf:v1:A:composer-v1');
    expect(ciphertext).not.toBeNull();
    mockRows.set(composerTargetKey(record), record);
    let finish!: (records: LeafComposerRecord[]) => void;
    mockList
      .mockRejectedValueOnce(new Error('INTERNAL_TEST_FAILURE'))
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const fixture = mount(
      <>
        <nav>{'Workspace navigation'}</nav>
        <LeafComposerStatus criticalOnly />
        <Composer />
      </>,
    );
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_recovery_failed'),
    );
    expect(screen.queryByText('Workspace navigation')).toBeNull();
    expect(screen.queryByText('INTERNAL_TEST_FAILURE')).toBeNull();
    expect(screen.getByRole('alert').querySelector('svg')).toBeNull();
    expect(screen.getByRole('alert').querySelector('.motion-safe\\:animate-bounce')).toBeNull();
    expect(screen.queryByLabelText('Composer 0')).toBeNull();
    expect(localStorage.getItem('leaf:v1:A:composer-v1')).toBe(ciphertext);
    expect(await leafCache.read('A', 'composer-v1')).toEqual(envelope);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText('Composer 0')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_composer_loading');
    expect(localStorage.getItem('leaf:v1:A:composer-v1')).toBe(ciphertext);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    await act(async () => finish([record]));
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
    expect(screen.getByText('Workspace navigation')).toBeVisible();
    expect(screen.getByLabelText('Composer 0')).toHaveValue(record.state.text);
    expect(await leafCache.read('A', 'composer-v1')).toEqual(envelope);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    expect(mockList).toHaveBeenCalledTimes(2);
    fixture.unmount();
    fixture.client.clear();
  });
  test('real AES key rotation preserves local ciphertext and displays a persistent workspace warning after cloud hydration', async () => {
    await leafCache.write('A', 'composer-v1', { version: 1, records: [], operations: [] });
    await leafCache.unlock('A', Buffer.alloc(32, 29).toString('base64'));
    const fixture = mount(
      <>
        <LeafComposerStatus criticalOnly />
        <Composer />
      </>,
    );
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
    await expect(leafCache.hasPreserved('A', 'composer-v1')).resolves.toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_composer_preserved');
    expect(screen.queryByText('com_ui_leaf_composer_saved')).toBeNull();
    act(() => lockActiveLeafSession());
    expect(screen.getByLabelText('Composer 0')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_session_locked');
    expect(screen.getByRole('status').querySelector('svg')).toBeNull();
    fixture.unmount();
    fixture.client.clear();
  });
  test('routine composer status is rendered by the workspace consumer rather than the provider root', async () => {
    const fixture = mount(<Composer />);
    await waitFor(() =>
      expect(screen.getByLabelText('Composer 0')).toHaveAttribute('data-ready', 'true'),
    );
    expect(screen.queryByText('com_ui_leaf_composer_saved')).toBeNull();
    fixture.rerender(
      <QueryClientProvider client={fixture.client}>
        <Fixture view={context()}>
          <LeafComposerStatus />
          <Composer />
        </Fixture>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_composer_saved'),
    );
    fixture.unmount();
    fixture.client.clear();
  });
  test.each(['failed', 'conflict', 'locked'] as const)(
    'global status visibly retains %s with its original announcement role',
    (status) => {
      jest.spyOn(nativeComposer, 'getStatus').mockReturnValue(status);
      const fixture = render(<LeafComposerStatus criticalOnly />);
      const message = screen.getByRole(status === 'locked' ? 'status' : 'alert');
      expect(message).toHaveTextContent(
        status === 'locked' ? 'com_ui_leaf_session_locked' : `com_ui_leaf_composer_${status}`,
      );
      expect(message).toBeVisible();
      fixture.unmount();
    },
  );
  test('global status omits routine cloud confirmation', () => {
    jest.spyOn(nativeComposer, 'getStatus').mockReturnValue('cloud-confirmed');
    const fixture = render(<LeafComposerStatus criticalOnly />);
    expect(screen.queryByRole('status')).toBeNull();
    fixture.unmount();
  });
  test.each(['pending', 'local'] as const)(
    'compact status keeps %s persistence visible',
    (status) => {
      jest.spyOn(nativeComposer, 'getStatus').mockReturnValue(status);
      const fixture = render(<LeafComposerStatus criticalOnly />);
      expect(screen.getByRole('status')).toHaveTextContent(`com_ui_leaf_composer_${status}`);
      expect(screen.getByRole('status')).toBeVisible();
      fixture.unmount();
    },
  );
  test('actual autosave writes complete owned state and keeps two new panes separate', async () => {
    const fixture = mount(
      <>
        <Composer />
        <Composer index={1} />
      </>,
    );
    await waitFor(() => expect(screen.getByLabelText('Composer 1')).toBeTruthy());
    await waitFor(() => expect(captureNativeComposerLease('new:1')).toBeTruthy());
    await waitFor(() => {
      expect(screen.getByLabelText('Composer 0')).toBeEnabled();
      expect(screen.getByLabelText('Composer 1')).toBeEnabled();
    });
    fireEvent.input(screen.getByLabelText('Composer 0'), {
      target: { value: 'Synthetic pane zero' },
    });
    fireEvent.input(screen.getByLabelText('Composer 1'), {
      target: { value: 'Synthetic pane one' },
    });
    await waitFor(() => expect(getDraft('new:1')).toBe('Synthetic pane one'));
    await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
    expect(getDraft('new')).toBe('Synthetic pane zero');
    expect(JSON.stringify(localStorage)).not.toContain('Synthetic pane zero');
    expect(
      mockSave.mock.calls.some(([input]) => input.slot.kind === 'new' && input.slot.index === 1),
    ).toBe(true);
    fixture.unmount();
    fixture.client.clear();
  });
  test('scheduled autosave and delayed clear from A cannot target newly logged in B', async () => {
    const fixture = mount(<Composer />);
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeTruthy());
    await waitFor(() => expect(captureNativeComposerLease('new')).toBeTruthy());
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
    jest.useFakeTimers();
    fireEvent.input(screen.getByLabelText('Composer 0'), { target: { value: 'Retired A input' } });
    clearDraft('new', captureNativeComposerLease('new'));
    act(() => {
      lockActiveLeafSession();
    });
    fixture.unmount();
    beginLeafSession('B');
    await leafCache.unlock('B', Buffer.alloc(32, 19).toString('base64'));
    const b = mount(<Composer />, context('B'));
    await act(async () => {
      jest.advanceTimersByTime(2600);
    });
    jest.useRealTimers();
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeTruthy());
    expect(getDraft('new')).toBe('');
    expect(mockSave.mock.calls.some(([input]) => input.state.text === 'Retired A input')).toBe(
      false,
    );
    b.unmount();
    b.client.clear();
    fixture.client.clear();
  });
  test.each([0, 1])(
    'pane %s pending-to-conversation transition publishes once after atomic move ACK without moving the other pane',
    async (index) => {
      const view = context();
      const other = index === 0 ? 1 : 0;
      const id = crypto.randomUUID();
      const page = (submitting: boolean) => (
        <>
          <Composer index={index} id={submitting ? 'new' : id} submitting={submitting} />
          <Composer index={other} submitting />
        </>
      );
      mockFiles.push({
        user: 'A',
        file_id: 'transition-upload',
        filename: 'retained.txt',
        filepath: '/synthetic/retained.txt',
        object: 'file',
        type: 'text/plain',
        embedded: false,
        usage: 0,
        size: 1,
        progress: 1,
        bytes: 1,
      });
      const fixture = mount(page(true), view);
      try {
        await waitFor(() => expect(screen.getByLabelText(`Composer ${index}`)).toBeEnabled());
        await waitFor(() => expect(screen.getByLabelText(`Composer ${other}`)).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: `Attach transition file ${index}` }));
        fireEvent.input(screen.getByLabelText(`Composer ${index}`), {
          target: { value: 'Synthetic unsent follow-up' },
        });
        fireEvent.input(screen.getByLabelText(`Composer ${other}`), {
          target: { value: 'Other pane retained' },
        });
        await waitFor(() =>
          expect(getDraft(getPendingDraftId(index))).toBe('Synthetic unsent follow-up'),
        );
        await waitFor(() => expect(getDraft(getPendingDraftId(other))).toBe('Other pane retained'));
        await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
        expect(getFilesDraft(getPendingDraftId(index)).fileIds).toEqual(['transition-upload']);
        const source = captureNativeComposerLease(getPendingDraftId(index));
        if (!source) throw new Error('Expected source lease');
        const applyMove = mockMove.getMockImplementation();
        if (!applyMove) throw new Error('Expected move transport');
        let finish!: () => void;
        mockMove.mockImplementationOnce(
          (input) => new Promise((resolve) => (finish = () => resolve(applyMove(input)))),
        );
        const show = () =>
          fixture.rerender(
            <QueryClientProvider client={fixture.client}>
              <Fixture view={view}>{page(false)}</Fixture>
            </QueryClientProvider>,
          );
        show();
        await waitFor(() => expect(mockMove).toHaveBeenCalledTimes(1));
        expect(mockMove.mock.calls[0][0]).toEqual(
          expect.objectContaining({
            from: expect.objectContaining({ slot: { kind: 'pending', index } }),
            to: expect.objectContaining({ slot: { kind: 'conversation', id } }),
          }),
        );
        expect(screen.getByLabelText(`Composer ${index}`)).toBeDisabled();
        expect(screen.getByLabelText(`Composer ${index}`)).toHaveValue(
          'Synthetic unsent follow-up',
        );
        expect(screen.getByLabelText(`Attached files ${index}`)).toHaveTextContent('retained.txt');
        expect(getDraft(getPendingDraftId(index))).toBe('Synthetic unsent follow-up');
        expect(getDraft(id)).toBe('');
        expect(nativeComposer.isCurrent(source)).toBe(true);
        expect(screen.getByLabelText(`Composer ${other}`)).toBeEnabled();
        expect(screen.getByLabelText(`Composer ${other}`)).toHaveValue('Other pane retained');
        expect(getFilesDraft(getPendingDraftId(other)).fileIds).toEqual([]);
        const envelope = await leafCache.read<{ operations: { kind: string }[] }>(
          'A',
          tabComposerCacheName,
        );
        expect(envelope?.operations).toEqual([{ kind: 'move', input: mockMove.mock.calls[0][0] }]);
        show();
        expect(mockMove).toHaveBeenCalledTimes(1);
        await act(async () => finish());
        await waitFor(() => expect(screen.getByLabelText(`Composer ${index}`)).toBeEnabled());
        expect(screen.getByLabelText(`Composer ${index}`)).toHaveValue(
          'Synthetic unsent follow-up',
        );
        expect(screen.getByLabelText(`Attached files ${index}`)).toHaveTextContent('retained.txt');
        expect(getDraft(getPendingDraftId(index))).toBe('');
        expect(getDraft(id)).toBe('Synthetic unsent follow-up');
        expect(getFilesDraft(id).fileIds).toEqual(['transition-upload']);
        expect(nativeComposer.isCurrent(source)).toBe(false);
        expect(getDraft(getPendingDraftId(other))).toBe('Other pane retained');
        show();
        await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
        expect(mockMove).toHaveBeenCalledTimes(1);
      } finally {
        fixture.unmount();
        fixture.client.clear();
      }
    },
  );
  test('actual answer-phase autosave restores the separately bound conversation after the question resolves', async () => {
    const view = context();
    const id = crypto.randomUUID();
    const target = {
      room: { type: 'single' as const, groupIds: ['1'] },
      slot: { kind: 'conversation' as const, id },
    };
    mockRows.set(composerTargetKey(target), {
      ...target,
      revision: 1,
      state: { text: 'Synthetic stashed conversation', files: { fileIds: [], pendingPastes: {} } },
    });
    const fixture = mount(<Composer id={id} />, view);
    await waitFor(() =>
      expect((screen.getByLabelText('Composer 0') as HTMLTextAreaElement).value).toBe(
        'Synthetic stashed conversation',
      ),
    );
    const ask = 'ask-answer:synthetic-action';
    fixture.rerender(
      <QueryClientProvider client={fixture.client}>
        <Fixture view={view}>
          <Composer id={id} draftId={ask} />
        </Fixture>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect((screen.getByLabelText('Composer 0') as HTMLTextAreaElement).value).toBe(''),
    );
    fireEvent.input(screen.getByLabelText('Composer 0'), {
      target: { value: 'Synthetic unfinished answer' },
    });
    await waitFor(() => expect(getDraft(ask)).toBe('Synthetic unfinished answer'));
    fixture.rerender(
      <QueryClientProvider client={fixture.client}>
        <Fixture view={view}>
          <Composer id={id} />
        </Fixture>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect((screen.getByLabelText('Composer 0') as HTMLTextAreaElement).value).toBe(
        'Synthetic stashed conversation',
      ),
    );
    expect(getDraft(ask)).toBe('Synthetic unfinished answer');
    fixture.unmount();
    fixture.client.clear();
  });
});
