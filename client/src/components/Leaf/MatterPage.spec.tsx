import { useState } from 'react';
import { getDefaultStore } from 'jotai';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getMatterList, getMatterDetail, getMatterCaptureStatus } from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import { matterCaptureTargetAtom, matterCaptureStatusAtom } from './Matter/target';
import { showPersonalMatterAtom } from './Matter/preferences';
import { consumeChatFocus } from '~/utils/focus';
import MatterPage from './MatterPage';

let mockActiveGroup = '766';
let mockUserId = 'user-a';
let mockGeneration = 1;
let mockConversationId = 'chat-1';
beforeEach(() => {
  mockUserId = 'user-a';
  mockGeneration = 1;
  mockConversationId = 'chat-1';
  consumeChatFocus();
});
beforeEach(() => getDefaultStore().set(showPersonalMatterAtom('user-a'), true));
jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: () => ({ conversation: { conversationId: mockConversationId } }),
}));
afterEach(() => {
  getDefaultStore().set(matterCaptureTargetAtom, null);
  getDefaultStore().set(matterCaptureStatusAtom, null);
});
jest.mock('librechat-data-provider', () => ({
  getMatterList: jest.fn(),
  getMatterCaptureStatus: jest.fn(),
  getMatterDetail: jest.fn(),
  createMatter: jest.fn(),
  QueryKeys: { leafMatters: 'leafMatters', leafMatterCapture: 'leafMatterCapture' },
  PermissionTypes: { LEAF_MATTER: 'LEAF_MATTER' },
  Permissions: { CREATE: 'CREATE' },
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: mockUserId } }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({
    context: {
      data: {
        room: { type: 'single', state: 'READY', groupIds: [mockActiveGroup] },
        groups: [{ groupId: mockActiveGroup, name: `Project ${mockActiveGroup}` }],
      },
    },
  }),
}));
jest.mock('~/data-provider/Leaf/context', () => ({ currentContext: (value: object) => value }));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: () => ({ accountId: mockUserId, generation: mockGeneration }),
  isLeafSessionCurrent: () => true,
}));
jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: { children: ReactNode; variant?: string; size?: string } & ComponentProps<'button'>) => (
    <button {...props}>{children}</button>
  ),
}));

it('loads the active Project without another selector and reloads after Project changes', async () => {
  mockActiveGroup = '766';
  const get = getMatterList as jest.Mock;
  get.mockImplementation(async (scope) => ({
    scope: { type: 'community', id: scope.expectedProject },
    items: [
      {
        id: scope.expectedProject,
        title: `Matter ${scope.expectedProject}`,
        status: 'open',
        version: 1,
      },
    ],
    nextCursor: null,
    total: 1,
    open: 1,
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('Matter 766');
  expect(screen.queryByText('Project 766')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'com_ui_matter_search_by' })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'com_ui_matter_sort_by' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'com_ui_matter_create' })).not.toBeInTheDocument();
  mockActiveGroup = '767';
  view.rerender(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  expect(screen.queryByText('Matter 766')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByText('Matter 767')).toBeInTheDocument());
  get.mockImplementation(async () => ({
    scope: { type: 'personal' },
    items: [{ id: 'personal-1', title: 'Personal matter', status: 'open', version: 1 }],
    nextCursor: null,
    total: 1,
    open: 1,
  }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_personal' }));
  expect(getDefaultStore().get(matterCaptureTargetAtom)).toEqual({
    accountId: 'user-a',
    generation: 1,
    target: 'personal',
  });
  expect(screen.queryByText('Matter 767')).not.toBeInTheDocument();
  await screen.findByText('Personal matter');
  expect(get).toHaveBeenLastCalledWith({ mode: 'personal' }, undefined, expect.any(AbortSignal), {
    search: '',
    searchBy: 'name',
    sortBy: 'date',
  });
});

it('prefetches a detail in the active project when its list row is approached', async () => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [{ id: 'matter-766', title: 'Matter 766', status: 'open', version: 1 }],
    nextCursor: null,
    total: 1,
    open: 1,
  });
  (getMatterDetail as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    item: {
      id: 'matter-766',
      title: 'Matter 766',
      status: 'open',
      version: 1,
      summary: null,
      intentSummary: null,
      sourceRef: null,
      timeline: [],
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  const row = await screen.findByRole('button', { name: /Matter 766/ });
  fireEvent.mouseEnter(row);
  await waitFor(() =>
    expect(getMatterDetail).toHaveBeenCalledWith(
      { mode: 'project', expectedProject: '766' },
      'matter-766',
      expect.anything(),
    ),
  );
});

it('keeps earlier results visible while the same scope is refreshing', async () => {
  mockActiveGroup = '766';
  const get = getMatterList as jest.Mock;
  get.mockReset();
  get.mockResolvedValueOnce({
    scope: { type: 'community', id: '766' },
    items: [{ id: 'one', title: 'Private matter', status: 'open', version: 1 }],
    nextCursor: null,
    total: 1,
    open: 1,
  });
  let finish: ((value: object) => void) | undefined;
  get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('Private matter');
  void client.invalidateQueries(['leafMatters']);
  await waitFor(() => expect(screen.getByText('Private matter')).toBeInTheDocument());
  finish?.({
    scope: { type: 'community', id: '766' },
    items: [],
    nextCursor: null,
    total: 0,
    open: 0,
  });
  await screen.findByText('com_ui_matter_empty');
});

it('clears pending only when the same capture receipt reports complete', async () => {
  getDefaultStore().set(matterCaptureStatusAtom, {
    accountId: 'user-a',
    generation: 1,
    captureId: 'capture-1',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
    status: 'pending',
  });
  (getMatterCaptureStatus as jest.Mock).mockResolvedValue({
    status: 'complete',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
  });
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [],
    total: 0,
    open: 0,
    nextCursor: null,
  });
  mockActiveGroup = '766';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(getDefaultStore().get(matterCaptureStatusAtom)).toBeNull());
  expect(getMatterCaptureStatus).toHaveBeenCalledWith('capture-1', expect.any(AbortSignal));
});

it('shows unknown when the receipt cannot be read, without claiming success', async () => {
  getDefaultStore().set(matterCaptureStatusAtom, {
    accountId: 'user-a',
    generation: 1,
    captureId: 'capture-2',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
    status: 'pending',
  });
  (getMatterCaptureStatus as jest.Mock).mockRejectedValue(new Error('unavailable'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('com_ui_matter_capture_unknown');
  expect(getDefaultStore().get(matterCaptureStatusAtom)?.status).toBe('pending');
});

it('does not clear a newer capture when an older receipt resolves', async () => {
  getDefaultStore().set(matterCaptureStatusAtom, {
    accountId: 'user-a',
    generation: 1,
    captureId: 'old',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
    status: 'pending',
  });
  let resolveOld: ((value: object) => void) | undefined;
  (getMatterCaptureStatus as jest.Mock).mockImplementation((id) =>
    id === 'old'
      ? new Promise((resolve) => {
          resolveOld = resolve;
        })
      : new Promise(() => {}),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(resolveOld).toBeDefined());
  act(() => {
    getDefaultStore().set(matterCaptureStatusAtom, {
      accountId: 'user-a',
      generation: 1,
      captureId: 'new',
      conversationId: 'chat-1',
      target: 'project',
      projectId: '766',
      status: 'pending',
    });
    resolveOld?.({
      status: 'complete',
      conversationId: 'chat-1',
      target: 'project',
      projectId: '766',
    });
  });
  await waitFor(() =>
    expect(getMatterCaptureStatus).toHaveBeenCalledWith('new', expect.any(AbortSignal)),
  );
  expect(getDefaultStore().get(matterCaptureStatusAtom)?.captureId).toBe('new');
});

it('shows rejected capture status without marking completion', async () => {
  getDefaultStore().set(matterCaptureStatusAtom, {
    accountId: 'user-a',
    generation: 1,
    captureId: 'invalid',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
    status: 'pending',
  });
  (getMatterCaptureStatus as jest.Mock).mockResolvedValue({
    status: 'signal_invalid',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('com_ui_matter_capture_signal_invalid');
  expect(getDefaultStore().get(matterCaptureStatusAtom)?.status).toBe('signal_invalid');
});

it('does not query a capture from a prior session generation', async () => {
  getDefaultStore().set(matterCaptureStatusAtom, {
    accountId: 'user-a',
    generation: 0,
    captureId: 'stale',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
    status: 'pending',
  });
  (getMatterCaptureStatus as jest.Mock).mockClear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByRole('navigation', { name: 'com_ui_matter_scope' });
  expect(getMatterCaptureStatus).not.toHaveBeenCalled();
  expect(screen.queryByText('com_ui_matter_capture_pending')).not.toBeInTheDocument();
});

it('opens a full detail and returns to the existing list', async () => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [{ id: 'one', title: 'First matter', status: 'open', version: 1 }],
    total: 1,
    open: 1,
    nextCursor: null,
  });
  (getMatterDetail as jest.Mock).mockResolvedValue({
    item: {
      id: 'one',
      title: 'First matter',
      status: 'open',
      version: 1,
      origin: 'ai',
      summary: null,
      intentSummary: 'Follow up',
      sourceRef: null,
      timeline: [],
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  const row = await screen.findByRole('button', { name: /First matter/ });
  const listRegion = row.closest('section');
  if (!listRegion) throw new Error('LIST_REGION_MISSING');
  listRegion.scrollTop = 120;
  fireEvent.click(row);
  await screen.findByText('com_ui_matter_timeline_empty');
  expect(screen.queryByText('com_ui_matter_capture_target')).not.toBeInTheDocument();
  expect(screen.getByRole('navigation', { name: 'com_ui_matter_scope' })).toContainElement(
    screen.getByRole('button', { name: 'com_ui_matter_back' }),
  );
  expect(screen.queryByText('Follow up')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'First matter' })).toHaveFocus();
  expect(screen.getByRole('button', { name: 'com_ui_matter_back' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /First matter/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_back' }));
  expect(screen.getByRole('button', { name: /First matter/ })).toBeInTheDocument();
  expect(listRegion.scrollTop).toBe(120);
  expect(row).toHaveFocus();
});

it.each([
  [503, true],
  [403, false],
  [401, false],
])('refresh error %i %s preserves old data only for service failure', async (status, keep) => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock)
    .mockResolvedValueOnce({
      scope: { type: 'community', id: '766' },
      items: [{ id: 'one', title: 'Prior matter', status: 'open', version: 1 }],
      total: 1,
      open: 1,
      nextCursor: null,
    })
    .mockRejectedValueOnce({ response: { status } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('Prior matter');
  void client.invalidateQueries(['leafMatters']);
  if (keep) {
    await screen.findByText('com_ui_matter_stale');
    expect(screen.getByText('Prior matter')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_matter_retry' })).not.toBeInTheDocument();
  } else {
    await screen.findByText('com_ui_matter_list_error');
    expect(screen.queryByText('Prior matter')).not.toBeInTheDocument();
  }
});

it('removes a detail when its source is no longer available', async () => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [{ id: 'one', title: 'Private item', status: 'open', version: 1 }],
    total: 1,
    open: 1,
    nextCursor: null,
  });
  (getMatterDetail as jest.Mock)
    .mockResolvedValueOnce({
      item: {
        id: 'one',
        title: 'Private item',
        status: 'open',
        version: 1,
        origin: 'ai',
        summary: 'Sensitive source summary',
        intentSummary: 'Sensitive intention',
        sourceRef: null,
        timeline: [],
      },
    })
    .mockRejectedValueOnce({ response: { status: 404 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Private item/ }));
  await screen.findByText('Sensitive source summary');
  void client.invalidateQueries(['leafMatters', 'user-a', 1, 'project', '766', 'one']);
  await screen.findByText('com_ui_matter_detail_error');
  expect(screen.queryByText('Sensitive source summary')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Private item' })).not.toBeInTheDocument();
});

it('does not accept a status for a different conversation or target', async () => {
  mockActiveGroup = '766';
  getDefaultStore().set(matterCaptureStatusAtom, {
    accountId: 'user-a',
    generation: 1,
    captureId: 'mismatch',
    conversationId: 'chat-1',
    target: 'project',
    projectId: '766',
    status: 'pending',
  });
  (getMatterCaptureStatus as jest.Mock).mockResolvedValue({
    status: 'complete',
    conversationId: 'other-chat',
    target: 'personal',
    projectId: null,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('com_ui_matter_capture_unknown');
  expect(getDefaultStore().get(matterCaptureStatusAtom)?.status).toBe('pending');
});

it('purges denied data so a remount cannot redisplay it while a new read is pending', async () => {
  mockActiveGroup = '766';
  const get = getMatterList as jest.Mock;
  get.mockReset();
  get
    .mockResolvedValueOnce({
      scope: { type: 'community', id: '766' },
      items: [{ id: 'one', title: 'Old private item', status: 'open', version: 1 }],
      total: 1,
      open: 1,
      nextCursor: null,
    })
    .mockRejectedValueOnce({ response: { status: 403 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  await screen.findByText('Old private item');
  void client.invalidateQueries(['leafMatters']);
  await screen.findByText('com_ui_matter_list_error');
  await waitFor(() =>
    expect(
      JSON.stringify(client.getQueryData(['leafMatters', 'user-a', 1, 'project', '766'])) ?? '',
    ).not.toContain('Old private item'),
  );
  view.unmount();
  get.mockImplementationOnce(() => new Promise(() => {}));
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  expect(screen.queryByText('Old private item')).not.toBeInTheDocument();
});

it('places scope controls and close in one wrapping toolbar', async () => {
  const close = jest.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage onClose={close} />
    </QueryClientProvider>,
  );
  const title = screen.getByRole('heading', { name: 'com_ui_matter_title', level: 2 });
  const work = screen.getByRole('button', { name: 'com_ui_matter_current_project' });
  const personal = screen.getByRole('button', { name: 'com_ui_matter_personal' });
  const button = screen.getByRole('button', { name: 'com_ui_close' });
  expect(title.parentElement).toBe(button.parentElement);
  expect(work.parentElement).toBe(button.parentElement);
  expect(personal.parentElement).toBe(button.parentElement);
  expect(button.parentElement).toHaveClass('flex-wrap');
  fireEvent.click(button);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each([
  { initialPath: '/c/chat-1', target: 'chat-1' },
  { initialPath: '/matter', target: 'chat-target' },
])(
  'keeps the Matter panel and original route open for Source from $initialPath',
  async ({ initialPath, target }) => {
    mockConversationId = target === 'chat-1' ? 'chat-1' : 'different-current-chat';
    (getMatterList as jest.Mock).mockResolvedValue({
      scope: { type: 'community', id: '766' },
      items: [{ id: 'matter-link', title: 'Matter with source', status: 'open', version: 1 }],
      total: 1,
      open: 1,
      nextCursor: null,
    });
    (getMatterDetail as jest.Mock).mockResolvedValue({
      scope: { type: 'community', id: '766' },
      item: {
        id: 'matter-link',
        title: 'Matter with source',
        status: 'open',
        version: 1,
        summary: null,
        timeline: [
          {
            id: 'source-event',
            type: 'observation_recorded',
            sequence: 1,
            occurredAt: '2026-12-07T01:00:00Z',
            sourceLocators: [
              {
                kind: 'riverchat_message',
                sourceInstance: 'source-instance',
                conversationId: target,
                messageId: 'source-message',
                responseMessageId: 'response-message',
                sourceCreatedAt: '2026-12-06T01:00:00.000Z',
                responseCreatedAt: '2026-12-06T01:01:00.000Z',
                revision: 'a'.repeat(64),
                responseRevision: 'b'.repeat(64),
                segmentKey: 'source-segment',
              },
            ],
            sourceEvidence: [
              {
                status: 'available',
                sourceText: 'Synthetic source content',
                conversationTarget: {
                  kind: 'riverchat_conversation',
                  conversationId: target,
                  sourceMessageId: 'source-message',
                  responseMessageId: 'response-message',
                },
              },
            ],
          },
        ],
      },
    });
    const close = jest.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function RouteLocation() {
      const location = useLocation();
      return <p data-testid="route-path">{location.pathname}</p>;
    }
    function MatterHost() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <RouteLocation />
          {open && (
            <MatterPage
              onClose={() => {
                close();
                setOpen(false);
              }}
            />
          )}
        </>
      );
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="*" element={<MatterHost />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Matter with source/ }));
    await screen.findAllByText('Synthetic source content');
    fireEvent.click(screen.getByText('com_ui_matter_evidence'));
    const link = screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' });
    expect(link).toHaveAttribute('href', `/c/${target}`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.click(link);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId('route-path')).toHaveTextContent(initialPath);
    expect(screen.getByRole('heading', { name: 'com_ui_matter_title' })).toBeVisible();
    expect(screen.getByText('Synthetic source content', { selector: 'blockquote' })).toBeVisible();
    expect(consumeChatFocus()).toBe(false);
    client.clear();
  },
);

it('hides Personal by default per account without changing an existing Personal capture target', async () => {
  const store = getDefaultStore();
  store.set(showPersonalMatterAtom('user-a'), false);
  store.set(showPersonalMatterAtom('other-user'), true);
  store.set(matterCaptureTargetAtom, { accountId: 'user-a', generation: 1, target: 'personal' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  expect(store.get(showPersonalMatterAtom('user-a'))).toBe(false);
  expect(store.get(showPersonalMatterAtom('other-user'))).toBe(true);
  expect(screen.queryByRole('button', { name: 'com_ui_matter_personal' })).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_matter_personal_hidden_target')).toBeInTheDocument();
  expect(store.get(matterCaptureTargetAtom)?.target).toBe('personal');
  act(() => store.set(showPersonalMatterAtom('user-a'), true));
  expect(screen.getByRole('button', { name: 'com_ui_matter_personal' })).toBeInTheDocument();
  expect(store.get(matterCaptureTargetAtom)?.target).toBe('personal');
  act(() => store.set(showPersonalMatterAtom('user-a'), false));
  expect(screen.getByText('com_ui_matter_personal_hidden_target')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_current_project' }));
  expect(store.get(matterCaptureTargetAtom)?.target).toBe('project');
});

it('defaults a new account to hidden', () => {
  expect(getDefaultStore().get(showPersonalMatterAtom('new-account-never-set'))).toBe(false);
});

// Synthetic transport fixtures: no customer content or real service calls.
it('shows selected authorized title before delayed detail resolves and preserves list on back', async () => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [
      {
        id: 'delayed',
        displayNumber: 'M-000071',
        title: 'Delayed synthetic matter',
        status: 'open',
        version: 1,
      },
    ],
    total: 1,
    open: 1,
    nextCursor: null,
  });
  let resolveDetail: ((value: object) => void) | undefined;
  (getMatterDetail as jest.Mock).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  const row = await screen.findByRole('button', { name: /Delayed synthetic matter/ });
  const listRegion = row.closest('section');
  if (!listRegion) throw new Error('LIST_REGION_MISSING');
  listRegion.scrollTop = 90;
  fireEvent.click(row);
  const heading = screen.getByRole('heading', { name: 'M-000071 Delayed synthetic matter' });
  expect(heading).toHaveFocus();
  expect(screen.getByText('com_ui_matter_loading')).toBeVisible();
  expect(screen.queryByText('Resolved synthetic summary')).not.toBeInTheDocument();
  await act(async () =>
    resolveDetail?.({
      item: {
        id: 'delayed',
        displayNumber: 'M-000071',
        title: 'Delayed synthetic matter',
        status: 'open',
        version: 1,
        summary: 'Resolved synthetic summary',
        intentSummary: null,
        sourceRef: null,
        timeline: [],
      },
    }),
  );
  await screen.findByText('Resolved synthetic summary');
  expect(screen.queryByText('com_ui_matter_loading')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_back' }));
  expect(row).toHaveFocus();
  expect(listRegion.scrollTop).toBe(90);
  expect(getMatterList).toHaveBeenCalledTimes(1);
  client.clear();
});

it('keeps a later selection when an earlier request resolves out of order', async () => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [
      { id: 'a', title: 'Synthetic A', status: 'open', version: 1 },
      { id: 'b', title: 'Synthetic B', status: 'open', version: 1 },
    ],
    total: 2,
    open: 2,
    nextCursor: null,
  });
  const resolvers = new Map<string, (value: object) => void>();
  (getMatterDetail as jest.Mock).mockImplementation(
    (_scope, id) => new Promise((resolve) => resolvers.set(id, resolve)),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MatterPage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Synthetic A/ }));
  expect(screen.getByRole('heading', { name: 'Synthetic A' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_back' }));
  fireEvent.click(screen.getByRole('button', { name: /Synthetic B/ }));
  expect(screen.getByRole('heading', { name: 'Synthetic B' })).toBeVisible();
  await act(async () =>
    resolvers.get('a')?.({
      item: {
        id: 'a',
        title: 'Synthetic A',
        status: 'open',
        summary: 'Late private A',
        intentSummary: null,
        sourceRef: null,
        timeline: [],
      },
    }),
  );
  expect(screen.getByRole('heading', { name: 'Synthetic B' })).toBeVisible();
  expect(screen.queryByText('Late private A')).not.toBeInTheDocument();
  client.clear();
});

it.each(['project', 'account', 'session'])(
  'clears immediate private heading after %s context changes',
  async (change) => {
    mockActiveGroup = '766';
    (getMatterList as jest.Mock)
      .mockResolvedValueOnce({
        scope: { type: 'community', id: '766' },
        items: [{ id: 'one', title: 'Private prior shell', status: 'open', version: 1 }],
        total: 1,
        open: 1,
        nextCursor: null,
      })
      .mockImplementation(() => new Promise(() => {}));
    (getMatterDetail as jest.Mock).mockImplementation(() => new Promise(() => {}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MatterPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Private prior shell/ }));
    expect(screen.getByRole('heading', { name: 'Private prior shell' })).toBeVisible();
    if (change === 'project') mockActiveGroup = '767';
    if (change === 'account') mockUserId = 'user-b';
    if (change === 'session') mockGeneration = 2;
    view.rerender(
      <QueryClientProvider client={client}>
        <MatterPage />
      </QueryClientProvider>,
    );
    expect(screen.queryByText('Private prior shell')).not.toBeInTheDocument();
    client.clear();
  },
);

it.each([403, 503])(
  'clears immediate shell and focuses the error after detail failure %i',
  async (status) => {
    mockActiveGroup = '766';
    (getMatterList as jest.Mock).mockResolvedValue({
      scope: { type: 'community', id: '766' },
      items: [{ id: 'denied', title: 'Revoked shell', status: 'open', version: 1 }],
      total: 1,
      open: 1,
      nextCursor: null,
    });
    let rejectDetail: ((value: object) => void) | undefined;
    (getMatterDetail as jest.Mock).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectDetail = reject;
        }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MatterPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Revoked shell/ }));
    expect(screen.getByRole('heading', { name: 'Revoked shell' })).toBeVisible();
    await act(async () => rejectDetail?.({ response: { status } }));
    await screen.findByText('com_ui_matter_detail_error');
    expect(screen.queryByRole('heading', { name: 'Revoked shell' })).not.toBeInTheDocument();
    expect(screen.queryByText('Revoked shell')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'com_ui_matter_retry' })).toBeVisible();
    client.clear();
  },
);

it('passes source-backed detail content and real supplied creation/update dates through the host adapter', async () => {
  mockActiveGroup = '766';
  (getMatterList as jest.Mock).mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [
      {
        id: 'source-backed',
        title: 'Synthetic source-backed matter',
        status: 'open',
        version: 1,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-06T00:00:00.000Z',
      },
    ],
    total: 1,
    open: 1,
    nextCursor: null,
  });
  (getMatterDetail as jest.Mock).mockResolvedValue({
    item: {
      id: 'source-backed',
      title: 'Synthetic source-backed matter',
      status: 'open',
      version: 1,
      origin: 'ai',
      summary: null,
      intentSummary: 'Hidden annotation',
      sourceRef: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
      timeline: [
        {
          id: 'source-event',
          type: 'observation_recorded',
          sequence: 1,
          occurredAt: '2026-12-06T00:00:00.000Z',
          sourceEvidence: [
            {
              status: 'available',
              sourceText: 'Synthetic source text from the keyed detail DTO',
              conversationTarget: {
                kind: 'riverchat_conversation',
                conversationId: 'synthetic-chat',
                sourceMessageId: 'user-message',
                responseMessageId: 'assistant-message',
              },
            },
          ],
        },
      ],
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <MatterPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Synthetic source-backed matter/ }));
  await screen.findByRole('heading', { name: /Synthetic source text from the keyed detail DTO/ });
  expect(screen.queryByText('Hidden annotation')).not.toBeInTheDocument();
  const detail = screen.getByRole('region', { name: 'com_ui_matter_details' });
  expect(detail.querySelector('time[datetime="2026-12-01T00:00:00.000Z"]')).not.toBeNull();
  expect(detail.querySelector('time[datetime="2026-12-06T00:00:00.000Z"]')).not.toBeNull();
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(
    screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' }),
  ).toHaveAttribute('href', '/c/synthetic-chat');
  client.clear();
});

it.each([403, 409, 503, 'unavailable'] as const)(
  'removes previously cached original text and target after fresh %s result',
  async (outcome) => {
    mockActiveGroup = '766';
    const id = 'cached-source';
    const sourceText = 'Synthetic previously authorized original source';
    const item = {
      id,
      title: 'Synthetic cached matter',
      status: 'open',
      version: 1,
      timeline: [
        {
          id: 'event',
          type: 'observation_recorded',
          sequence: 1,
          occurredAt: '2026-12-06T00:00:00.000Z',
          sourceEvidence: [
            {
              status: 'available',
              sourceText,
              conversationTarget: {
                kind: 'riverchat_conversation',
                conversationId: 'synthetic-cached-chat',
                sourceMessageId: 'synthetic-user',
                responseMessageId: 'synthetic-response',
              },
            },
          ],
        },
      ],
    };
    (getMatterList as jest.Mock).mockResolvedValue({
      scope: { type: 'community', id: '766' },
      items: [{ id, title: item.title, status: 'open', version: 1 }],
      nextCursor: null,
    });
    const getDetail = getMatterDetail as jest.Mock;
    getDetail.mockReset().mockResolvedValueOnce({ item });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['leafMatters', 'user-a', 1, 'project', '766', id];
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <MatterPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(item.title) }));
    await screen.findByRole('heading', { name: new RegExp(sourceText) });
    fireEvent.click(screen.getByText('com_ui_matter_evidence'));
    expect(
      screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' }),
    ).toHaveAttribute('href', '/c/synthetic-cached-chat');
    expect(JSON.stringify(client.getQueryData(key))).toContain(sourceText);
    if (outcome === 'unavailable') {
      getDetail.mockResolvedValue({
        item: {
          ...item,
          timeline: [{ ...item.timeline[0], sourceEvidence: [{ status: 'unavailable' }] }],
        },
      });
    } else {
      getDetail.mockRejectedValue({ response: { status: outcome } });
    }
    await act(async () => {
      await client.invalidateQueries({ queryKey: key, exact: true });
    });
    await waitFor(() => expect(screen.queryByText(sourceText)).not.toBeInTheDocument());
    expect(
      screen.queryByRole('link', { name: 'com_ui_matter_open_source_conversation' }),
    ).not.toBeInTheDocument();
    expect(JSON.stringify(client.getQueryData(key)) ?? '').not.toContain(sourceText);
    expect(JSON.stringify(client.getQueryData(key)) ?? '').not.toContain('synthetic-cached-chat');
    if (outcome === 'unavailable') {
      expect(screen.getAllByText('com_ui_matter_event_content_unavailable')).toHaveLength(1);
    } else {
      expect(screen.getByText('com_ui_matter_detail_error')).toBeVisible();
    }
    client.clear();
  },
);
