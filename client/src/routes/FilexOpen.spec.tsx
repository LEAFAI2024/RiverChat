import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import FilexOpen from './FilexOpen';

const mockAuthState: { isAuthenticated: boolean; user: { id: string } | null } = {
  isAuthenticated: true,
  user: { id: 'user-1' },
};

jest.mock('~/hooks/AuthContext', () => ({
  AuthPending: () => <p data-testid="auth-pending" />,
  useAuthContext: () => mockAuthState,
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/components/Leaf/Filex/Preview', () => ({
  __esModule: true,
  default: ({
    fullPage,
    selection,
  }: {
    fullPage: boolean;
    selection: {
      userId: string;
      projectId: string;
      resourceId: string;
      path: string;
      name: string;
    };
  }) => (
    <div
      data-testid="filex-preview"
      data-full-page={fullPage}
      data-user={selection.userId}
      data-project={selection.projectId}
      data-resource={selection.resourceId}
      data-path={selection.path}
      data-name={selection.name}
    />
  ),
}));

function renderFilexOpen(search: string) {
  const router = createMemoryRouter(
    [
      { path: '/files/open', element: <FilexOpen /> },
      { path: '/files', element: <div data-testid="filex-workspace" /> },
      { path: '/office-preview', element: <div data-testid="office-preview" /> },
      { path: '/c/new', element: <div data-testid="new-chat" /> },
    ],
    { initialEntries: [`/files/open${search}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  mockAuthState.isAuthenticated = true;
  mockAuthState.user = { id: 'user-1' };
});

it('opens the verified project folder in the native FileX workspace', async () => {
  const router = renderFilexOpen(
    '?projectId=764&resourceId=hillcrest%3A2&path=Reports%2F2026&fileName=2026&kind=folder',
  );

  expect(await screen.findByTestId('filex-workspace')).toBeInTheDocument();
  const target = new URLSearchParams(router.state.location.search);
  expect(router.state.location.pathname).toBe('/files');
  expect(target.get('projectId')).toBe('764');
  expect(target.get('resourceId')).toBe('hillcrest:2');
  expect(target.get('path')).toBe('Reports/2026');
});

it('opens an authenticated image or text preview for the supplied project and revision', () => {
  renderFilexOpen(
    '?projectId=764&resourceId=hillcrest%3A2&path=minutes%2Fsummary.txt&fileName=summary.txt',
  );

  const preview = screen.getByTestId('filex-preview');
  expect(preview).toHaveAttribute('data-full-page', 'true');
  expect(preview).toHaveAttribute('data-user', 'user-1');
  expect(preview).toHaveAttribute('data-project', '764');
  expect(preview).toHaveAttribute('data-resource', 'hillcrest:2');
  expect(preview).toHaveAttribute('data-path', 'minutes/summary.txt');
  expect(preview).toHaveAttribute('data-name', 'summary.txt');
});

it('hands Office documents to the existing authenticated OnlyOffice route', async () => {
  const router = renderFilexOpen(
    '?projectId=764&resourceId=hillcrest%3A2&path=reports%2Fannual.xlsx&fileName=annual.xlsx',
  );

  expect(await screen.findByTestId('office-preview')).toBeInTheDocument();
  const target = new URLSearchParams(router.state.location.search);
  expect(router.state.location.pathname).toBe('/office-preview');
  expect(target.get('sourceKind')).toBe('filex');
  expect(target.get('projectId')).toBe('764');
  expect(target.get('resourceId')).toBe('hillcrest:2');
  expect(target.get('path')).toBe('reports/annual.xlsx');
  expect(target.get('fileName')).toBe('annual.xlsx');
  expect(target.has('token')).toBe(false);
});

it('opens CSV files in the OnlyOffice spreadsheet workspace', async () => {
  const router = renderFilexOpen(
    '?projectId=764&resourceId=hillcrest%3A2&path=reports%2Fbudget.csv&fileName=budget.csv',
  );

  expect(await screen.findByTestId('office-preview')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/office-preview');
  expect(new URLSearchParams(router.state.location.search).get('fileName')).toBe('budget.csv');
});

it('rejects malformed and traversal links before requesting content', () => {
  renderFilexOpen('?projectId=764&resourceId=r1%3A1&path=..%2Fprivate.txt&fileName=private.txt');

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_filex_open_invalid');
  expect(screen.queryByTestId('filex-preview')).not.toBeInTheDocument();
});

it('waits for authentication before rendering a file preview', () => {
  mockAuthState.isAuthenticated = false;
  renderFilexOpen('?projectId=764&resourceId=r1&path=notes.txt&fileName=notes.txt');

  expect(screen.getByTestId('auth-pending')).toBeInTheDocument();
  expect(screen.queryByTestId('filex-preview')).not.toBeInTheDocument();
});
