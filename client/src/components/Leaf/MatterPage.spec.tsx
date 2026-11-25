import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps, ReactNode } from 'react';
import { getMatterList } from 'librechat-data-provider';
import MatterPage from './MatterPage';

let mockActiveGroup = '766';
jest.mock('librechat-data-provider', () => ({
  getMatterList: jest.fn(),
  getMatterDetail: jest.fn(),
  createMatter: jest.fn(),
  QueryKeys: { leafMatters: 'leafMatters' },
  PermissionTypes: { LEAF_MATTER: 'LEAF_MATTER' },
  Permissions: { CREATE: 'CREATE' },
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'user-a' } }),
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
  captureLeafSession: () => ({ accountId: 'user-a', generation: 1 }),
  isLeafSessionCurrent: () => true,
}));
jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    variant: _variant,
    ...props
  }: { children: ReactNode; variant?: string } & ComponentProps<'button'>) => (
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
  expect(screen.getByText('Project 766')).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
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
  expect(screen.queryByText('Matter 767')).not.toBeInTheDocument();
  await screen.findByText('Personal matter');
  expect(get).toHaveBeenLastCalledWith({ mode: 'personal' }, undefined, expect.any(AbortSignal));
});
