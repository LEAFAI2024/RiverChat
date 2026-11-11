import React from 'react';
import '@testing-library/jest-dom/extend-expect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import {
  beginAuthAttempt,
  captureAuthAttempt,
  dataService,
  finishAuthAttempt,
  setTokenHeader,
} from 'librechat-data-provider';
import {
  getMemorySessionIdentity,
  useUpdateMemoryMutation,
} from '~/data-provider/Memories/queries';
import MemoryEditDialog from '../MemoryEditDialog';

const mockAuth = {
  user: { id: 'user-a', tenantId: 'tenant-a' },
  token: 'session-a',
  isAuthenticated: true,
};
let mockMemoryQuery: {
  data: { memories: (typeof memory)[] };
  isLoading: boolean;
  isError: boolean;
};
const mockOnOpenChange = jest.fn();
const memory = {
  _id: 'memory-1',
  key: 'travel',
  value: 'Bangkok',
  updated_at: '2026-01-01T00:00:00Z',
};

jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useHasAccess: () => true,
  useClockFormat: () => false,
  useAuthContext: () => mockAuth,
}));
jest.mock('~/data-provider', () => {
  const queries = jest.requireActual('~/data-provider/Memories/queries');
  return {
    ...queries,
    useMemoriesQuery: () => mockMemoryQuery,
  };
});
jest.mock('@librechat/client', () => ({
  OGDialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  OGDialogTemplate: ({
    title,
    main,
    buttons,
  }: {
    title: string;
    main: React.ReactNode;
    buttons: React.ReactNode;
  }) => (
    <section role="dialog" aria-label={title}>
      {main}
      {buttons}
    </section>
  ),
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  FieldMessage: ({ message, hint }: { message?: string | null; hint?: string }) => (
    <div>{message ?? hint}</div>
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Label: (props: React.LabelHTMLAttributes<HTMLLabelElement>) => <label {...props} />,
  Spinner: () => null,
  Textarea: ({
    variant: _variant,
    ...props
  }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { variant?: string }) => (
    <textarea {...props} />
  ),
  useToastContext: () => ({ showToast: jest.fn() }),
}));
jest.mock('../MemoryUsageBadge', () => () => null);

function renderEditor(queryClient: QueryClient, currentMemory = memory) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryEditDialog memory={currentMemory} open onOpenChange={mockOnOpenChange}>
        <span />
      </MemoryEditDialog>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockAuth.user = { id: 'user-a', tenantId: 'tenant-a' };
  mockAuth.token = 'session-a';
  mockAuth.isAuthenticated = true;
  mockMemoryQuery = { data: { memories: [memory] }, isLoading: false, isError: false };
  mockOnOpenChange.mockClear();
  setTokenHeader('session-a');
});

afterEach(() => {
  jest.restoreAllMocks();
  setTokenHeader(undefined);
});

it('keeps the edit draft when a refetch replaces the record object', () => {
  const queryClient = new QueryClient();
  const view = renderEditor(queryClient);
  const value = screen.getByLabelText('com_ui_value');
  fireEvent.change(value, { target: { value: 'Bangkok with family' } });

  view.rerender(
    <QueryClientProvider client={queryClient}>
      <MemoryEditDialog
        memory={{ ...memory, value: 'Updated server projection' }}
        open
        onOpenChange={jest.fn()}
      >
        <span />
      </MemoryEditDialog>
    </QueryClientProvider>,
  );

  expect(screen.getByLabelText('com_ui_value')).toHaveValue('Bangkok with family');
  queryClient.clear();
});

it('clears the old draft and locks the editor when the authenticated account changes', () => {
  const update = jest
    .spyOn(dataService, 'updateMemoryById')
    .mockResolvedValue({ updated: true } as never);
  const queryClient = new QueryClient();
  const view = renderEditor(queryClient);
  fireEvent.change(screen.getByLabelText('com_ui_value'), {
    target: { value: 'Private draft for account A' },
  });

  mockAuth.user = { id: 'user-b', tenantId: 'tenant-b' };
  mockAuth.token = 'session-b';
  setTokenHeader('session-b');
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <MemoryEditDialog memory={memory} open onOpenChange={mockOnOpenChange}>
        <span />
      </MemoryEditDialog>
    </QueryClientProvider>,
  );

  expect(screen.getByLabelText('com_ui_value')).toHaveValue('');
  expect(mockOnOpenChange).toHaveBeenCalledWith(false);
  expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  expect(update).not.toHaveBeenCalled();
  queryClient.clear();
});

it('rejects an update carrying a previous session identity at the mutation boundary', async () => {
  const update = jest
    .spyOn(dataService, 'updateMemoryById')
    .mockResolvedValue({ updated: true } as never);
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const previousSessionIdentity = getMemorySessionIdentity(
    mockAuth.user.id,
    mockAuth.user.tenantId,
    captureAuthAttempt(),
  )!;
  const hook = renderHook(() => useUpdateMemoryMutation(), { wrapper });

  const newAuthAttempt = beginAuthAttempt('login');

  await act(async () => {
    await expect(
      hook.result.current.mutateAsync({
        id: 'memory-1',
        value: 'should not be sent',
        expectedSessionIdentity: previousSessionIdentity,
      }),
    ).rejects.toThrow('Memory session changed before update');
  });

  expect(update).not.toHaveBeenCalled();
  finishAuthAttempt(newAuthAttempt);
  hook.unmount();
  queryClient.clear();
});

it('rejects an update if the token changes after the mutation captures its session', async () => {
  const update = jest
    .spyOn(dataService, 'updateMemoryById')
    .mockResolvedValue({ updated: true } as never);
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const sessionIdentity = getMemorySessionIdentity(
    mockAuth.user.id,
    mockAuth.user.tenantId,
    captureAuthAttempt(),
  )!;
  const hook = renderHook(() => useUpdateMemoryMutation(), { wrapper });

  setTokenHeader('session-b');
  await act(async () => {
    await expect(
      hook.result.current.mutateAsync({
        id: 'memory-1',
        value: 'should not be sent',
        expectedSessionIdentity: sessionIdentity,
      }),
    ).rejects.toThrow('Memory session changed before update');
  });

  expect(update).not.toHaveBeenCalled();
  hook.unmount();
  queryClient.clear();
});
