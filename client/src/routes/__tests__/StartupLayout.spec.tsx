/* eslint-disable i18next/no-literal-string */
import React from 'react';
import { render, waitFor, screen, fireEvent } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import StartupLayout from '~/routes/Layouts/Startup';
import { SESSION_KEY } from '~/utils';

const mockRefetch = jest.fn();
const mockStartupQuery = jest.fn(() => ({
  data: null,
  isFetching: false,
  error: undefined as Error | undefined,
  refetch: mockRefetch,
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockStartupQuery() }));

jest.mock('~/hooks', () => ({
  useLocalize: jest.fn(() => (key: string) => key),
  TranslationKeys: {},
}));

jest.mock('~/components/Auth/AuthLayout', () => {
  return function MockAuthLayout({ children }: { children: React.ReactNode }) {
    return <div data-testid="auth-layout">{children}</div>;
  };
});

function ChildRoute() {
  return <div data-testid="child-route">Child</div>;
}

function NewConversation() {
  return <div data-testid="new-conversation">New Conversation</div>;
}

const createTestRouter = (initialEntry: string, isAuthenticated: boolean) =>
  createMemoryRouter(
    [
      {
        path: '/login',
        element: <StartupLayout isAuthenticated={isAuthenticated} />,
        children: [{ index: true, element: <ChildRoute /> }],
      },
      {
        path: '/c/new',
        element: <NewConversation />,
      },
    ],
    { initialEntries: [initialEntry] },
  );

describe('StartupLayout — redirect race condition', () => {
  beforeEach(() => {
    sessionStorage.clear();
    mockRefetch.mockReset();
    mockStartupQuery.mockReturnValue({
      data: null,
      isFetching: false,
      error: undefined,
      refetch: mockRefetch,
    });
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    jest.restoreAllMocks();
  });

  it('navigates to /c/new when authenticated with no pending redirect', async () => {
    window.history.replaceState({}, '', '/login');

    const router = createTestRouter('/login', true);
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/c/new');
    });
  });

  it('does NOT navigate to /c/new when redirect_to URL param is present', async () => {
    window.history.replaceState({}, '', '/login?redirect_to=%2Fc%2Fabc123');

    const router = createTestRouter('/login?redirect_to=%2Fc%2Fabc123', true);
    render(<RouterProvider router={router} />);

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(router.state.location.pathname).toBe('/login');
  });

  it('does NOT navigate to /c/new when sessionStorage redirect is present', async () => {
    window.history.replaceState({}, '', '/login');
    sessionStorage.setItem(SESSION_KEY, '/c/abc123');

    const router = createTestRouter('/login', true);
    render(<RouterProvider router={router} />);

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(router.state.location.pathname).toBe('/login');
  });

  it('does NOT navigate when not authenticated', async () => {
    window.history.replaceState({}, '', '/login');

    const router = createTestRouter('/login', false);
    render(<RouterProvider router={router} />);

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(router.state.location.pathname).toBe('/login');
  });
  it('shows immediate pending feedback while startup config has not settled', () => {
    mockStartupQuery.mockReturnValue({
      data: null,
      isFetching: true,
      error: undefined,
      refetch: mockRefetch,
    });
    const router = createTestRouter('/login', false);
    render(<RouterProvider router={router} />);
    expect(screen.getByRole('status').textContent).toContain('com_ui_loading');
    expect(router.state.location.pathname).toBe('/login');
  });
  it('offers retry after failed startup config without treating the error as authenticated success', () => {
    mockStartupQuery.mockReturnValue({
      data: null,
      isFetching: false,
      error: new Error('Synthetic config failure'),
      refetch: mockRefetch,
    });
    const router = createTestRouter('/login', false);
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByRole('button'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
    expect(router.state.location.pathname).toBe('/login');
  });
});
