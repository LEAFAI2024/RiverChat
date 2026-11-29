import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import FilexAttachmentDialog from './FilexAttachmentDialog';

const mockSelect = jest.fn();
const mockClose = jest.fn();

jest.mock('~/data-provider/Leaf/hooks', () => ({ useLeafContext: jest.fn() }));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const passthrough = ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', null, children);
  return {
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
      React.createElement('button', props, children),
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement('input', props),
    Dialog: ({ children }: { children: React.ReactNode }) => passthrough({ children }),
    DialogContent: passthrough,
    DialogDescription: ({ children }: { children: React.ReactNode }) =>
      React.createElement('p', null, children),
    DialogHeader: passthrough,
    DialogTitle: ({ children }: { children: React.ReactNode }) =>
      React.createElement('h2', null, children),
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement('input', props),
  };
});

const useLeafContextMock = jest.mocked(useLeafContext);

function setup() {
  useLeafContextMock.mockReturnValue({
    data: {
      groups: [
        {
          groupId: '764',
          name: 'Hillcrest',
          state: 'FRESH',
          snapshot: {
            version: '1',
            payloadHash: 'a'.repeat(64),
            capturedAt: '',
            payload: '',
          },
        },
      ],
    },
    isLoading: false,
    isError: false,
    locked: false,
  } as unknown as ReturnType<typeof useLeafContext>);
  render(<FilexAttachmentDialog userId="user-1" select={mockSelect} close={mockClose} />);
}

beforeEach(() => {
  mockSelect.mockReset();
  mockClose.mockReset();
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

test('browses an authorized FileX project and passes the downloaded file to WhatsApp', async () => {
  const getSession = jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    status: 'ready',
    groupId: '764',
    resourceId: 'resource:1',
    rootPath: 'Documents',
    displayName: 'Hillcrest documents',
  });
  const listFiles = jest.spyOn(dataService, 'listFilexFiles');
  listFiles
    .mockResolvedValueOnce({
      resource: {
        id: 'resource:1',
        projectId: '764',
        displayName: 'Hillcrest',
      },
      path: '',
      entries: [
        {
          name: 'Reports',
          path: 'Reports',
          directory: true,
          modified: null,
          size: null,
          contentType: null,
          unsupported: false,
        },
      ],
    })
    .mockResolvedValueOnce({
      resource: {
        id: 'resource:1',
        projectId: '764',
        displayName: 'Hillcrest',
      },
      path: 'Reports',
      entries: [
        {
          name: 'analysis.xlsx',
          path: 'Reports/analysis.xlsx',
          directory: false,
          modified: null,
          size: 4,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          unsupported: false,
        },
      ],
    });
  const content = jest.spyOn(dataService, 'getFilexFileContent').mockResolvedValue({
    data: new Blob(['data'], { type: 'application/octet-stream' }),
  } as unknown as Awaited<ReturnType<typeof dataService.getFilexFileContent>>);
  expect(new Blob(['data']) instanceof Blob).toBe(true);
  expect(typeof File).toBe('function');
  expect(
    new File([new Blob(['data'])], 'test.xlsx', {
      type: 'application/octet-stream',
    }),
  ).toBeInstanceOf(File);
  setup();
  const user = userEvent.setup();

  await user.click(screen.getByRole('button', { name: 'Hillcrest' }));
  await user.click(await screen.findByRole('button', { name: 'Reports' }));
  await user.click(await screen.findByRole('button', { name: 'analysis.xlsx' }));

  expect(content).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(mockSelect).toHaveBeenCalledTimes(1));
  const selected = mockSelect.mock.calls[0][0] as File;
  expect(selected.name).toBe('analysis.xlsx');
  expect(selected.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  expect(getSession).toHaveBeenCalledWith('764');
  expect(listFiles).toHaveBeenNthCalledWith(2, '764', 'Reports', 'resource:1');
  expect(content).toHaveBeenCalledWith(
    '764',
    'Reports/analysis.xlsx',
    'resource:1',
    expect.any(AbortSignal),
  );
  expect(mockClose).toHaveBeenCalledTimes(0);
});

test('blocks a FileX session that is not scoped to the selected project', async () => {
  const getSession = jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    status: 'ready',
    groupId: 'other-project',
    resourceId: 'resource:1',
    rootPath: 'Documents',
    displayName: 'Other project',
  });
  const listFiles = jest.spyOn(dataService, 'listFilexFiles');
  setup();

  await userEvent.setup().click(screen.getByRole('button', { name: 'Hillcrest' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_whatsapp_filex_unavailable');
  expect(getSession).toHaveBeenCalledWith('764');
  expect(listFiles).not.toHaveBeenCalled();
  expect(mockSelect).not.toHaveBeenCalled();
});
