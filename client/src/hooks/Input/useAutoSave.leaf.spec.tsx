import { webcrypto } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';
import { serialize, deserialize } from 'node:v8';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecoilRoot } from 'recoil';
import { dataService } from 'librechat-data-provider';
import type { ExtendedFile } from '~/common';
import type { ChatFormValues } from '~/common';
import type {
  LeafComposerMutation,
  LeafComposerMove,
  LeafComposerRecord,
} from '../../../../packages/data-provider/src/leaf-composer';
import {
  canonicalComposerTarget,
  composerTargetKey,
} from '../../../../packages/data-provider/src/leaf-composer';
import { ChatFormProvider, useChatFormContext } from '~/Providers/ChatFormContext';
import { LeafComposerProvider, LeafComposerStatus } from '~/data-provider/Leaf/composer-provider';
import { nativeComposer, captureNativeComposerLease } from '~/data-provider/Leaf/native-composer';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { leafCache } from '~/data-provider/Leaf/cache';
import type { CachedLeafContext } from '~/data-provider/Leaf/cache';
import { clearDraft, getDraft, getPendingDraftId } from '~/utils/drafts';
import { useAutoSave } from './useAutoSave';

const mockRows = new Map<string, LeafComposerRecord>();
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
const mockFiles: ExtendedFile[] = [];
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
  const lease = useAutoSave({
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
    <textarea
      aria-label={`Composer ${index}`}
      data-ready={lease !== null}
      disabled={lease === null}
      {...register}
      ref={(node) => {
        register.ref(node);
        Object.assign(textAreaRef, { current: node });
      }}
    />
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
    mockRows.clear();
    mockList.mockReset().mockImplementation(async () => [...mockRows.values()]);
    mockSave.mockClear();
    mockMove.mockClear();
    beginLeafSession('A');
    await leafCache.unlock('A', key);
  });
  afterEach(() => {
    clearDraft.cancel();
    act(() => lockActiveLeafSession());
    jest.useRealTimers();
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
    const pending = { room, slot: { kind: 'pending' as const, index: 0 } };
    const other = { room, slot: { kind: 'new' as const, index: 1 } };
    const state = { text: 'Pending draft retained', files: { fileIds: [], pendingPastes: {} } };
    const operation = {
      kind: 'save',
      input: { ...other, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const pendingRecord = { ...pending, state, revision: 1 };
    mockRows.set(composerTargetKey(pending), pendingRecord);
    await leafCache.write('A', 'composer-v1', {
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
      const envelope = await leafCache.read('A', 'composer-v1');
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
      expect(await leafCache.read('A', 'composer-v1')).toEqual(envelope);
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

  test('shell remains visible during hydration without overwriting the retained encrypted draft', async () => {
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
    expect(screen.getByText('Workspace navigation')).toBeVisible();
    expect(screen.getByLabelText('Composer 0')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_composer_loading');
    const activity = screen.getByRole('status');
    expect(activity.querySelector('svg')).toHaveClass('motion-reduce:animate-none');
    const dots = activity.querySelectorAll('.motion-safe\\:animate-bounce');
    expect(dots).toHaveLength(3);
    expect([...dots].map((dot) => (dot as HTMLElement).style.animationDelay)).toEqual([
      '0ms',
      '160ms',
      '320ms',
    ]);
    expect(dots[0].parentElement).toHaveAttribute('aria-hidden', 'true');
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    fireEvent.input(screen.getByLabelText('Composer 0'), { target: { value: '' } });
    expect(localStorage.getItem('leaf:v1:A:composer-v1')).toBe(ciphertext);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    await act(async () => complete([record]));
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
    expect(screen.getByLabelText('Composer 0')).toHaveValue('Retained draft');
    expect(screen.queryByText('com_ui_leaf_composer_loading')).toBeNull();
    expect(fixture.container.querySelector('.motion-safe\\:animate-bounce')).toBeNull();
    expect(mockSave.mock.calls.some(([input]) => input.state.text === '')).toBe(false);
    fixture.unmount();
    fixture.client.clear();
  });
  test('failed hydration retains the shell and blocks writes until real retry succeeds', async () => {
    mockList.mockRejectedValueOnce(new Error('INTERNAL_TEST_FAILURE'));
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
    expect(screen.getByText('Workspace navigation')).toBeVisible();
    expect(screen.queryByText('INTERNAL_TEST_FAILURE')).toBeNull();
    expect(screen.getByRole('alert').querySelector('svg')).toBeNull();
    expect(screen.getByRole('alert').querySelector('.motion-safe\\:animate-bounce')).toBeNull();
    expect(screen.getByLabelText('Composer 0')).toBeDisabled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeEnabled());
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
    expect(leafCache.hasPreserved('A', 'composer-v1')).toBe(true);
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
  test('actual pending-to-conversation transition publishes only after one atomic move ACK', async () => {
    const view = context();
    const fixture = mount(<Composer submitting />, view);
    await waitFor(() => expect(screen.getByLabelText('Composer 0')).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByLabelText('Composer 0').getAttribute('data-ready')).toBe('true'),
    );
    fireEvent.input(screen.getByLabelText('Composer 0'), {
      target: { value: 'Synthetic unsent follow-up' },
    });
    await waitFor(() => expect(getDraft(getPendingDraftId())).toBe('Synthetic unsent follow-up'));
    await waitFor(() => expect(nativeComposer.getStatus()).toBe('cloud-confirmed'));
    const id = crypto.randomUUID();
    fixture.rerender(
      <QueryClientProvider client={fixture.client}>
        <Fixture view={view}>
          <Composer id={id} />
        </Fixture>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mockMove).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect((screen.getByLabelText('Composer 0') as HTMLTextAreaElement).value).toBe(
        'Synthetic unsent follow-up',
      ),
    );
    expect(getDraft(getPendingDraftId())).toBe('');
    expect(getDraft(id)).toBe('Synthetic unsent follow-up');
    fixture.unmount();
    fixture.client.clear();
  });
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
