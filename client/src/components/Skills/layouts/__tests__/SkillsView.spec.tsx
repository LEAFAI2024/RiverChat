import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import SkillsView from '../SkillsView';

const mockUseHasAccess = jest.fn((..._args: unknown[]) => true);
const mockUseMediaQuery = jest.fn((_query: string) => false);
const mockGetSkillByIdQuery = jest.fn(() => ({
  isLoading: false,
  isError: false,
  data: null as { _id: string; name: string } | null,
}));

jest.mock('librechat-data-provider', () => ({
  PermissionTypes: { SKILLS: 'skills' },
  Permissions: { USE: 'use', CREATE: 'create' },
}));

jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  Spinner: () => <div data-testid="spinner" />,
  useMediaQuery: (query: string) => mockUseMediaQuery(query),
  useRemScale: () => 1,
}));

jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  __esModule: true,
  default: () => <div data-testid="open-sidebar" />,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useHasAccess: (...args: unknown[]) => mockUseHasAccess(...args),
  useAuthContext: () => ({
    user: { role: 'admin' },
    roles: { admin: {} },
  }),
}));

jest.mock('~/data-provider', () => ({
  useGetSkillByIdQuery: () => mockGetSkillByIdQuery(),
}));

jest.mock('~/components/Skills/forms', () => ({
  CreateSkillForm: () => <div data-testid="create-skill-form" />,
  SkillForm: () => <div data-testid="skill-form" />,
}));

jest.mock(
  '~/components/Skills/display/SkillFileViewer',
  () =>
    ({ skill, relativePath }: { skill?: { name: string }; relativePath: string }) => (
      <div data-testid="skill-file-viewer">{`${skill?.name}:${relativePath}`}</div>
    ),
);
jest.mock('~/components/Skills/display/SkillDetail', () => () => (
  <div data-testid="skill-detail" />
));
jest.mock('~/components/Skills/display/SkillState', () => ({ title }: { title: string }) => (
  <div>{title}</div>
));

describe('SkillsView', () => {
  beforeEach(() => {
    mockUseHasAccess.mockReset();
    mockUseHasAccess.mockReturnValue(true);
    mockUseMediaQuery.mockReset();
    mockUseMediaQuery.mockReturnValue(false);
    mockGetSkillByIdQuery.mockReset();
    mockGetSkillByIdQuery.mockReturnValue({ isLoading: false, isError: false, data: null });
  });

  it('renders the create skill form for /skills/new', () => {
    const router = createMemoryRouter([{ path: '/skills/new', element: <SkillsView /> }], {
      initialEntries: ['/skills/new'],
    });

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId('create-skill-form')).toBeInTheDocument();
  });

  it('passes the loaded skill and selected nested file to the live viewer', () => {
    mockGetSkillByIdQuery.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { _id: 'skill-id', name: 'stored skill' },
    });
    const router = createMemoryRouter([{ path: '/skills/:skillId', element: <SkillsView /> }], {
      initialEntries: ['/skills/skill-id?file=references%2Fqueries.md'],
    });

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId('skill-file-viewer')).toHaveTextContent(
      'stored skill:references/queries.md',
    );
  });

  it('renders the sidebar toggle on small screens', () => {
    mockUseMediaQuery.mockReturnValue(true);
    const router = createMemoryRouter([{ path: '/skills', element: <SkillsView /> }], {
      initialEntries: ['/skills'],
    });

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId('open-sidebar')).toBeInTheDocument();
  });

  it('does not render the sidebar toggle on large screens', () => {
    const router = createMemoryRouter([{ path: '/skills', element: <SkillsView /> }], {
      initialEntries: ['/skills'],
    });

    render(<RouterProvider router={router} />);

    expect(screen.queryByTestId('open-sidebar')).not.toBeInTheDocument();
  });

  it('reports a failed read as a connection error and offers retry, not not-found', () => {
    const refetch = jest.fn();
    (mockGetSkillByIdQuery as jest.Mock).mockReturnValueOnce({
      isLoading: false,
      isError: true,
      error: { response: { status: 503 } },
      refetch,
    });
    const router = createMemoryRouter([{ path: '/skills/:skillId', element: <SkillsView /> }], {
      initialEntries: ['/skills/read-failure'],
    });
    render(<RouterProvider router={router} />);
    expect(screen.queryByText('com_ui_skill_not_found')).not.toBeInTheDocument();
    expect(screen.getByText('com_ui_error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a genuine 404 separate from transient read failure', () => {
    (mockGetSkillByIdQuery as jest.Mock).mockReturnValueOnce({
      isLoading: false,
      isError: true,
      error: { response: { status: 404 } },
    });
    const router = createMemoryRouter([{ path: '/skills/:skillId', element: <SkillsView /> }], {
      initialEntries: ['/skills/missing'],
    });
    render(<RouterProvider router={router} />);
    expect(screen.getByText('com_ui_skill_not_found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
  });
});
