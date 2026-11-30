import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ButtonHTMLAttributes } from 'react';
import enTranslation from '~/locales/en/translation.json';
import FilexFilePicker from '../FilexFilePicker';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/hooks/Input/useDebounce', () => ({
  __esModule: true,
  default: (value: string) => value,
}));
jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));
jest.mock('librechat-data-provider', () => ({
  dataService: {
    getFilexNativeSession: jest.fn(),
    listFilexFiles: jest.fn(),
    searchFilexFiles: jest.fn(),
  },
  QueryKeys: { filexNativeSession: 'filexNativeSession', filexFiles: 'filexFiles' },
  filexOpenUrl: (projectId: string, resourceId: string, path: string, fileName: string) => {
    const query = new URLSearchParams({ projectId, resourceId, path, fileName });
    return `/files/open?${query}`;
  },
  filexMarkdownLink: (fileName: string, url: string) => `[${fileName}](<${url}>)`,
}));

function setup({
  query = '',
  onSelect = jest.fn(),
}: { query?: string; onSelect?: jest.Mock } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <FilexFilePicker
        groupId="764"
        userId="employee-1"
        enabled
        query={query}
        onSelect={onSelect}
      />
    </QueryClientProvider>,
  );
  return { ...view, onSelect, queryClient };
}

function readySession() {
  return {
    status: 'ready' as const,
    resourceId: 'mount:3',
    groupId: '764',
    rootPath: '/documents',
    displayName: 'Hillcrest',
  };
}

function filePage(
  path: string,
  entries: Array<{
    name: string;
    path: string;
    directory: boolean;
    unsupported: boolean;
  }>,
) {
  return {
    resource: { id: 'mount:3', projectId: '764', displayName: 'Hillcrest' },
    path,
    entries: entries.map((entry) => ({
      ...entry,
      modified: null,
      size: null,
      contentType: null,
    })),
  };
}

function searchPage(path: string, entries: Parameters<typeof filePage>[1], truncated = false) {
  return { ...filePage(path, entries), total: entries.length, truncated };
}

afterEach(() => jest.restoreAllMocks());

it('defines the FileX picker loading label in English', () => {
  expect(enTranslation.com_ui_filex_picker_loading).toBe('Loading FileX files…');
});

it('shows a loading state while verifying the project FileX session', async () => {
  let resolveSession: ((session: ReturnType<typeof readySession>) => void) | undefined;
  jest.spyOn(dataService, 'getFilexNativeSession').mockReturnValue(
    new Promise((resolve) => {
      resolveSession = resolve;
    }),
  );
  jest.spyOn(dataService, 'listFilexFiles').mockResolvedValue(filePage('', []));
  setup();

  expect(screen.getByRole('status')).toHaveTextContent('com_ui_filex_picker_loading');
  resolveSession?.(readySession());
  expect(await screen.findByText('com_ui_filex_picker_empty')).toBeInTheDocument();
});

it('browses folders and inserts a project-scoped link for the selected file', async () => {
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue(readySession());
  const listFiles = jest
    .spyOn(dataService, 'listFilexFiles')
    .mockImplementation(async (_project, path) =>
      path === ''
        ? filePage('', [{ name: 'Reports', path: 'Reports', directory: true, unsupported: false }])
        : filePage('Reports', [
            {
              name: 'annual report.pdf',
              path: 'Reports/annual report.pdf',
              directory: false,
              unsupported: false,
            },
          ]),
    );
  const { onSelect } = setup();

  fireEvent.click(await screen.findByRole('button', { name: 'Reports' }));
  fireEvent.click(await screen.findByRole('button', { name: 'annual report.pdf' }));

  expect(listFiles).toHaveBeenNthCalledWith(1, '764', '', 'mount:3');
  expect(listFiles).toHaveBeenNthCalledWith(2, '764', 'Reports', 'mount:3');
  expect(onSelect).toHaveBeenCalledWith(
    '[annual report.pdf](</files/open?projectId=764&resourceId=mount%3A3&path=Reports%2Fannual+report.pdf&fileName=annual+report.pdf>)',
  );
});

it('indents nested folders through the folder tree structure', async () => {
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue(readySession());
  jest.spyOn(dataService, 'listFilexFiles').mockImplementation(async (_project, path) =>
    path === ''
      ? filePage('', [{ name: 'Reports', path: 'Reports', directory: true, unsupported: false }])
      : filePage('Reports', [
          { name: '2026', path: 'Reports/2026', directory: true, unsupported: false },
        ]),
  );
  setup();

  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_filex_picker_expand Reports' }));
  const nestedFolder = await screen.findByRole('button', { name: '2026' });

  expect(nestedFolder.closest('ul')).toHaveClass('ps-3');
  expect(nestedFolder.closest('ul')?.parentElement?.tagName).toBe('LI');
});

it('searches the selected folder and its descendants, showing the verified FileX results', async () => {
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue(readySession());
  jest
    .spyOn(dataService, 'listFilexFiles')
    .mockResolvedValue(
      filePage('', [{ name: 'Reports', path: 'Reports', directory: true, unsupported: false }]),
    );
  const searchFiles = jest
    .spyOn(dataService, 'searchFilexFiles')
    .mockResolvedValue(
      searchPage('', [
        { name: 'notes.txt', path: 'Reports/notes.txt', directory: false, unsupported: false },
      ]),
    );
  setup({ query: 'notes' });

  expect(await screen.findByRole('button', { name: /notes\.txt/ })).toBeInTheDocument();
  expect(searchFiles).toHaveBeenCalledWith('764', 'notes', '', 'mount:3');
  expect(screen.getAllByText('Reports').length).toBeGreaterThan(0);
});

it('shows when FileX search results are truncated', async () => {
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue(readySession());
  jest.spyOn(dataService, 'listFilexFiles').mockResolvedValue(filePage('', []));
  jest.spyOn(dataService, 'searchFilexFiles').mockResolvedValue(searchPage('', [], true));
  setup({ query: 'report' });

  expect(await screen.findByText('com_ui_filex_picker_search_truncated')).toBeInTheDocument();
});

it('does not list files if the session belongs to a different project', async () => {
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    ...readySession(),
    groupId: '999',
  });
  const listFiles = jest.spyOn(dataService, 'listFilexFiles');
  setup();

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_filex_unavailable');
  await waitFor(() => expect(listFiles).not.toHaveBeenCalled());
});

it('shows a retryable error when FileX cannot list the current folder', async () => {
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue(readySession());
  jest.spyOn(dataService, 'listFilexFiles').mockRejectedValue(new Error('unavailable'));
  setup();

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_filex_unavailable');
  expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeInTheDocument();
});
