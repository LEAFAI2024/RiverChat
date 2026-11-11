import React from 'react';
import '@testing-library/jest-dom/extend-expect';
import { dataService, setTokenHeader } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MemoryEditDialog from '../MemoryEditDialog';
import { useMemoriesQuery } from '~/data-provider';

const mockAuth = {
  user: { id: 'user-a', tenantId: 'tenant-a' },
  token: 'session-a',
  isAuthenticated: true,
};
const memory = {
  _id: 'memory-refetch-1',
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
jest.mock('@librechat/client', () => ({
  OGDialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  OGDialogTemplate: ({ main, buttons }: { main: React.ReactNode; buttons: React.ReactNode }) => (
    <section role="dialog">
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

function MemoryEditorFromQuery() {
  const { data } = useMemoriesQuery();
  return (
    <MemoryEditDialog memory={data?.memories[0] ?? memory} open onOpenChange={jest.fn()}>
      <span />
    </MemoryEditDialog>
  );
}

it('preserves a dirty draft while the real memories query refetches a replacement object', async () => {
  const getMemories = jest
    .spyOn(dataService, 'getMemories')
    .mockResolvedValue({ memories: [memory] } as never);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  setTokenHeader('session-a');

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryEditorFromQuery />
    </QueryClientProvider>,
  );

  const value = await screen.findByLabelText('com_ui_value');
  await waitFor(() => expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeEnabled());
  fireEvent.change(value, { target: { value: 'Bangkok with family' } });
  getMemories.mockResolvedValue({ memories: [{ ...memory, value: 'New server value' }] } as never);

  await act(async () => {
    await queryClient.invalidateQueries(['memories']);
  });

  expect(getMemories).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText('com_ui_value')).toHaveValue('Bangkok with family');
  queryClient.clear();
  setTokenHeader(undefined);
  getMemories.mockRestore();
});
