import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import NextcloudFileResources from './NextcloudFileResources';

const mockListResources = jest.fn();
const mockListProjects = jest.fn();
const mockCreateResource = jest.fn();
const mockUpdateResource = jest.fn();
const mockShowToast = jest.fn();

jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    adminNextcloudFiles: 'adminNextcloudFiles',
    adminNextcloudFilesProjects: 'adminNextcloudFilesProjects',
  },
  dataService: {
    listAdminNextcloudFiles: (...args: unknown[]) => mockListResources(...args),
    listAdminNextcloudFileProjects: (...args: unknown[]) => mockListProjects(...args),
    createAdminNextcloudFileResource: (...args: unknown[]) => mockCreateResource(...args),
    updateAdminNextcloudFileResource: (...args: unknown[]) => mockUpdateResource(...args),
  },
}));

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  return {
    Button: ({
      children,
      variant: _variant,
      size: _size,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) =>
      React.createElement('button', props, children),
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement('input', props),
    Label: (props: React.LabelHTMLAttributes<HTMLLabelElement>) =>
      React.createElement('label', props),
    useToastContext: () => ({ showToast: mockShowToast }),
  };
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <NextcloudFileResources />
    </QueryClientProvider>,
  );
  return { ...result, client };
}

beforeEach(() => {
  jest.resetAllMocks();
  mockListResources.mockResolvedValue({ resources: [] });
  mockListProjects.mockResolvedValue({
    projects: [{ groupId: '764', name: 'Hillcrest' }],
    total: 1,
    limit: 100,
    offset: 0,
  });
  mockCreateResource.mockResolvedValue({ resource: { id: 'files-1' } });
});

it('registers a Project resource and sends the App Password only on save', async () => {
  renderPage();

  expect(screen.getByText('com_ui_nextcloud_files_projects_observed_only')).toBeInTheDocument();
  expect(await screen.findByText('com_ui_nextcloud_files_resources_empty')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_project'), {
    target: { value: '764' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_resource_name'), {
    target: { value: 'Hillcrest files' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_server_url'), {
    target: { value: 'https://cloud.example.com' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_username'), {
    target: { value: 'files-service' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_app_password'), {
    target: { value: 'secret-app-password' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_root_path'), {
    target: { value: '/Shared' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Initial setup' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

  await waitFor(() => expect(mockCreateResource).toHaveBeenCalledTimes(1));
  expect(mockCreateResource).toHaveBeenCalledWith({
    projectId: '764',
    displayName: 'Hillcrest files',
    serverUrl: 'https://cloud.example.com',
    username: 'files-service',
    appPassword: 'secret-app-password',
    rootPath: '/Shared',
    reason: 'Initial setup',
    active: true,
  });
  await waitFor(() =>
    expect(screen.queryByLabelText('com_ui_nextcloud_files_app_password')).toBeNull(),
  );
});

it('explains an unobserved Project without inventing a replacement', async () => {
  mockCreateResource.mockRejectedValue({
    response: { data: { error_code: 'NEXTCLOUD_FILES_PROJECT_INVALID' } },
  });
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  await screen.findByRole('option', { name: 'Hillcrest' });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_project'), {
    target: { value: '764' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_resource_name'), {
    target: { value: 'Files' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_server_url'), {
    target: { value: 'https://cloud.example.com' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_username'), {
    target: { value: 'service' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_app_password'), {
    target: { value: 'secret' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Register' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_nextcloud_files_project_not_observed',
    }),
  );
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('764');
});

it.each([
  { response: { data: { error_code: 'NEXTCLOUD_FILES_SAVE_UNCERTAIN' } } },
  new Error('connection lost'),
  { response: { data: { error_code: 'INTERNAL_SERVER_ERROR' } } },
])('does not automatically retry an unconfirmed create', async (failure) => {
  mockCreateResource.mockRejectedValueOnce(failure);
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  await screen.findByRole('option', { name: 'Hillcrest' });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_project'), {
    target: { value: '764' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_resource_name'), {
    target: { value: 'Files' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_server_url'), {
    target: { value: 'https://cloud.example.com' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_username'), {
    target: { value: 'service' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_app_password'), {
    target: { value: 'secret' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Register' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_nextcloud_files_save_uncertain',
    }),
  );
  expect(mockCreateResource).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('com_ui_nextcloud_files_app_password')).toBeNull();
  expect(mockListResources.mock.calls.length).toBeGreaterThan(1);
});

it('keeps the create form open for an already assigned Project', async () => {
  mockCreateResource.mockRejectedValueOnce({
    response: { data: { error_code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED' } },
  });
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  await screen.findByRole('option', { name: 'Hillcrest' });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_project'), {
    target: { value: '764' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_resource_name'), {
    target: { value: 'Files' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_server_url'), {
    target: { value: 'https://cloud.example.com' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_username'), {
    target: { value: 'service' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_app_password'), {
    target: { value: 'secret' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Register' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_nextcloud_files_project_already_assigned',
    }),
  );
  expect(mockCreateResource).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('764');
  expect(screen.getByLabelText('com_ui_nextcloud_files_app_password')).toHaveValue('secret');
});

it('loads additional Project pages and allows selecting a later Project', async () => {
  mockListProjects
    .mockResolvedValueOnce({
      projects: [{ groupId: '1', name: 'First' }],
      total: 2,
      limit: 100,
      offset: 0,
    })
    .mockResolvedValueOnce({
      projects: [{ groupId: '2', name: 'Second' }],
      total: 2,
      limit: 100,
      offset: 1,
    });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('option', { name: 'Second' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(2, 100, 1);
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_project'), {
    target: { value: '2' },
  });
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('2');
  expect(screen.queryByRole('button', { name: 'com_ui_load_more' })).toBeNull();
});

it('requests offset 100 after a full first page and selects a Project on the second page', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    groupId: String(index + 1),
    name: `Project ${index + 1}`,
  }));
  mockListProjects
    .mockResolvedValueOnce({ projects: firstPage, total: 101, limit: 100, offset: 0 })
    .mockResolvedValueOnce({
      projects: [{ groupId: '101', name: 'Project 101' }],
      total: 101,
      limit: 100,
      offset: 100,
    });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('option', { name: 'Project 101' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(1, 100, 0);
  expect(mockListProjects).toHaveBeenNthCalledWith(2, 100, 100);
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_project'), {
    target: { value: '101' },
  });
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('101');
  expect(screen.queryByRole('button', { name: 'com_ui_load_more' })).toBeNull();
});

it('replaces the existing Project ID option with its loaded name without duplicating it', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    groupId: String(index + 1),
    name: `Project ${index + 1}`,
  }));
  mockListProjects
    .mockResolvedValueOnce({ projects: firstPage, total: 101, limit: 100, offset: 0 })
    .mockResolvedValueOnce({
      projects: [{ groupId: '101', name: 'Project 101' }],
      total: 101,
      limit: 100,
      offset: 100,
    });
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: '101',
        displayName: 'Files',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: true,
        revision: 3,
      },
    ],
  });
  renderPage();

  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_edit' }));
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('101');
  expect(screen.getByRole('option', { name: '101' })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('option', { name: 'Project 101' })).toBeInTheDocument();
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('101');
  expect(
    screen.getAllByRole('option').filter((option) => (option as HTMLOptionElement).value === '101'),
  ).toHaveLength(1);
  expect(mockListProjects).toHaveBeenNthCalledWith(2, 100, 100);
});

it('retries a failed later page without losing already loaded Projects', async () => {
  mockListProjects
    .mockResolvedValueOnce({
      projects: [{ groupId: '1', name: 'First' }],
      total: 2,
      limit: 100,
      offset: 0,
    })
    .mockRejectedValueOnce(new Error('network failure'))
    .mockRejectedValueOnce(new Error('network failure again'))
    .mockResolvedValueOnce({
      projects: [{ groupId: '2', name: 'Second' }],
      total: 2,
      limit: 100,
      offset: 1,
    });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_more_failed',
  );
  expect(screen.getByRole('option', { name: 'First' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  await waitFor(() => expect(mockListProjects).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeEnabled());
  expect(screen.getByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_more_failed',
  );
  expect(screen.getByRole('option', { name: 'First' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('option', { name: 'Second' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(3, 100, 1);
  expect(mockListProjects).toHaveBeenNthCalledWith(4, 100, 1);
});

it('retains a failed page warning across a successful background refresh', async () => {
  const firstPage = {
    projects: [{ groupId: '1', name: 'First' }],
    total: 2,
    limit: 100,
    offset: 0,
  };
  mockListProjects
    .mockResolvedValueOnce(firstPage)
    .mockRejectedValueOnce(new Error('network failure'))
    .mockResolvedValueOnce(firstPage)
    .mockResolvedValueOnce({
      projects: [{ groupId: '2', name: 'Second' }],
      total: 2,
      limit: 100,
      offset: 1,
    });
  const { client } = renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_more_failed',
  );
  await act(async () => {
    await client.refetchQueries(['adminNextcloudFilesProjects']);
  });
  expect(mockListProjects).toHaveBeenNthCalledWith(3, 100, 0);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_more_failed',
  );
  expect(screen.getByRole('option', { name: 'First' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('option', { name: 'Second' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(4, 100, 1);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

it('retries the initial Project page after a failure', async () => {
  mockListProjects.mockRejectedValueOnce(new Error('network failure'));
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_failed',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('option', { name: 'Hillcrest' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(2, 100, 0);
});

it('reports an unexpected empty first page and retries it', async () => {
  mockListProjects.mockResolvedValueOnce({ projects: [], total: 1, limit: 100, offset: 0 });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_empty_page',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('option', { name: 'Hillcrest' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(2, 100, 0);
});

it('reports an unexpected empty later page and retries the same offset', async () => {
  mockListProjects
    .mockResolvedValueOnce({
      projects: [{ groupId: '1', name: 'First' }],
      total: 2,
      limit: 100,
      offset: 0,
    })
    .mockResolvedValueOnce({ projects: [], total: 2, limit: 100, offset: 1 })
    .mockResolvedValueOnce({
      projects: [{ groupId: '2', name: 'Second' }],
      total: 2,
      limit: 100,
      offset: 1,
    });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_files_projects_empty_page',
  );
  expect(screen.getByRole('option', { name: 'First' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('option', { name: 'Second' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(3, 100, 1);
});

it('shows each Project once across pages while advancing by the raw page size', async () => {
  mockListProjects
    .mockResolvedValueOnce({
      projects: [{ groupId: '1', name: 'First' }],
      total: 4,
      limit: 100,
      offset: 0,
    })
    .mockResolvedValueOnce({
      projects: [
        { groupId: '1', name: 'Repeated' },
        { groupId: '2', name: 'Second' },
      ],
      total: 4,
      limit: 100,
      offset: 1,
    })
    .mockResolvedValueOnce({
      projects: [{ groupId: '3', name: 'Third' }],
      total: 4,
      limit: 100,
      offset: 3,
    });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
  await screen.findByRole('option', { name: 'Second' });
  expect(
    screen.getAllByRole('option').filter((option) => (option as HTMLOptionElement).value === '1'),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_more' }));
  expect(await screen.findByRole('option', { name: 'Third' })).toBeInTheDocument();
  expect(mockListProjects).toHaveBeenNthCalledWith(3, 100, 3);
});

it('accepts an empty Project list when total is zero', async () => {
  mockListProjects.mockResolvedValueOnce({ projects: [], total: 0, limit: 100, offset: 0 });
  renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_files_add_resource' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_load_more' })).toBeNull();
});

it('preserves an assigned Project outside the loaded page when editing and saving', async () => {
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: 'later',
        displayName: 'Files',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: true,
        revision: 3,
      },
    ],
  });
  mockUpdateResource.mockResolvedValue({ resource: { id: 'files-1' } });
  renderPage();

  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_edit' }));
  await screen.findByRole('option', { name: 'Hillcrest' });
  expect(screen.getByLabelText('com_ui_nextcloud_files_project')).toHaveValue('later');
  expect(screen.getByRole('option', { name: 'later' })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Update resource' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() => expect(mockUpdateResource).toHaveBeenCalledTimes(1));
  expect(mockUpdateResource).toHaveBeenCalledWith(
    'files-1',
    expect.objectContaining({
      projectId: 'later',
      expectedRevision: 3,
    }),
  );
});

it('keeps the draft after a confirmed update failure', async () => {
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: '764',
        displayName: 'Files',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: true,
        revision: 3,
      },
    ],
  });
  mockUpdateResource.mockRejectedValueOnce({
    response: { data: { error_code: 'NEXTCLOUD_FILES_RESOURCE_UPDATE_FAILED' } },
  });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_resource_name'), {
    target: { value: 'Draft name' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Update' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_nextcloud_files_resource_save_failed',
    }),
  );
  expect(screen.getByLabelText('com_ui_nextcloud_files_resource_name')).toHaveValue('Draft name');
  expect(screen.getByLabelText('com_ui_nextcloud_files_change_reason')).toHaveValue('Update');
});

it('keeps the edited draft and explains a revision conflict', async () => {
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: '764',
        displayName: 'Files',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: true,
        revision: 3,
      },
    ],
  });
  mockUpdateResource.mockRejectedValueOnce({
    response: { data: { error_code: 'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT' } },
  });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_resource_name'), {
    target: { value: 'Draft name' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Update' },
  });
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: '764',
        displayName: 'Latest',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: true,
        revision: 4,
      },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_nextcloud_files_resource_revision_conflict',
    }),
  );
  expect(screen.getByLabelText('com_ui_nextcloud_files_resource_name')).toHaveValue('Draft name');
  expect(screen.getByLabelText('com_ui_nextcloud_files_change_reason')).toHaveValue('Update');
  expect(mockUpdateResource).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('Latest')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
  expect(screen.getByLabelText('com_ui_nextcloud_files_resource_name')).toHaveValue('Latest');
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Retry' },
  });
  mockUpdateResource.mockResolvedValueOnce({ resource: { id: 'files-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() => expect(mockUpdateResource).toHaveBeenCalledTimes(2));
  expect(mockUpdateResource).toHaveBeenLastCalledWith(
    'files-1',
    expect.objectContaining({ expectedRevision: 4 }),
  );
});

it('closes an uncertain update and refreshes state without repeating the write', async () => {
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: '764',
        displayName: 'Files',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: true,
        revision: 3,
      },
    ],
  });
  mockUpdateResource.mockRejectedValueOnce({
    response: { data: { error_code: 'NEXTCLOUD_FILES_SAVE_UNCERTAIN' } },
  });
  const page = renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_nextcloud_files_change_reason'), {
    target: { value: 'Update' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_nextcloud_files_save_uncertain',
    }),
  );
  expect(mockUpdateResource).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('com_ui_nextcloud_files_change_reason')).toBeNull();
  expect(mockListResources.mock.calls.length).toBeGreaterThan(1);
  mockListResources.mockResolvedValue({
    resources: [
      {
        id: 'files-1',
        projectId: '764',
        displayName: 'Files after reload',
        serverUrl: 'https://cloud.example.com',
        username: 'service',
        rootPath: '/',
        active: false,
        revision: 4,
      },
    ],
  });
  page.unmount();
  renderPage();
  expect(await screen.findByText('Files after reload')).toBeInTheDocument();
  expect(mockUpdateResource).toHaveBeenCalledTimes(1);
});
