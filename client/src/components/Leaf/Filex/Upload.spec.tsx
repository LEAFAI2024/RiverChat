import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Upload from './Upload';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
const session = {
  resourceId: 'company:1',
  groupId: '764',
  rootPath: 'Documents://764',
  displayName: 'Hillcrest',
};
const receipt = { name: 'evidence.txt', path: 'evidence.txt', size: 3, sha256: 'a'.repeat(64) };
function mount() {
  const refresh = jest.fn();
  const page = render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <Upload
        userId="employee"
        projectId="764"
        session={session}
        maxUploadBytes={100}
        onRefresh={refresh}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload' }));
  fireEvent.change(screen.getByLabelText('com_ui_filex_upload_choose'), {
    target: { files: [new File(['abc'], 'evidence.txt')] },
  });
  return {
    page,
    refresh,
    submit: () =>
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'com_ui_filex_upload' }),
      ),
  };
}
afterEach(() => jest.restoreAllMocks());

it('selects a dropped file without uploading until confirmed', async () => {
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue(receipt);
  const t = mount();
  const dropZone = screen.getByText('com_ui_filex_drop_hint').parentElement!;
  fireEvent.drop(dropZone, {
    dataTransfer: {
      files: [new File(['abc'], 'evidence.txt')],
      items: [{ kind: 'file', webkitGetAsEntry: () => ({ isFile: true }) }],
    },
  });
  expect(screen.getByText('evidence.txt')).toBeInTheDocument();
  expect(upload).not.toHaveBeenCalled();
  t.submit();
  await screen.findByText('com_ui_filex_upload_confirmed');
});

it('rejects a dropped directory or multiple files', () => {
  mount();
  const dropZone = screen.getByText('com_ui_filex_drop_hint').parentElement!;
  fireEvent.drop(dropZone, {
    dataTransfer: {
      files: [new File(['abc'], 'folder')],
      items: [{ kind: 'file', webkitGetAsEntry: () => ({ isFile: false, isDirectory: true }) }],
    },
  });
  expect(screen.getByText('com_ui_filex_drop_invalid')).toBeInTheDocument();
  fireEvent.drop(dropZone, {
    dataTransfer: { files: [new File(['a'], 'a'), new File(['b'], 'b')], items: [] },
  });
  expect(screen.getByText('com_ui_filex_drop_invalid')).toBeInTheDocument();
});

it('clears selected file and completed state when reopened', async () => {
  jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue(receipt);
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_confirmed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload' }));
  expect(screen.queryByText('com_ui_filex_upload_confirmed')).not.toBeInTheDocument();
  expect(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'com_ui_filex_upload' }),
  ).toBeDisabled();
});

it('rejects a drop whose file type cannot be verified', () => {
  mount();
  fireEvent.drop(screen.getByText('com_ui_filex_drop_hint').parentElement!, {
    dataTransfer: { files: [new File(['a'], 'a')], items: [{ kind: 'file' }] },
  });
  expect(screen.getByText('com_ui_filex_drop_invalid')).toBeInTheDocument();
});

it('reports completion only after the verified receipt and refreshes the original file view', async () => {
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue(receipt);
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_confirmed');
  expect(upload).toHaveBeenCalledWith(
    '764',
    'company:1',
    expect.any(File),
    expect.any(AbortSignal),
  );
  expect(t.refresh).toHaveBeenCalledTimes(1);
});
it('does not claim completion for a mismatched receipt', async () => {
  jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({ ...receipt, size: 2 });
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_unconfirmed');
  expect(screen.queryByText('com_ui_filex_upload_confirmed')).not.toBeInTheDocument();
});
it('does not retry an uncertain write automatically', async () => {
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockRejectedValue(new Error('network'));
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_unconfirmed');
  expect(upload).toHaveBeenCalledTimes(1);
});
it('really aborts on Stop and does not label an uncertain write successful', async () => {
  let signal: AbortSignal | undefined;
  jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockImplementation((_group, _resource, _file, value) => {
      signal = value;
      return new Promise((_resolve, reject) =>
        value.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }),
      );
    });
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_busy');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload_stop' }));
  await waitFor(() => expect(signal?.aborted).toBe(true));
  expect(screen.queryByText('com_ui_filex_upload_confirmed')).not.toBeInTheDocument();
  await screen.findByText('com_ui_filex_upload_unconfirmed');
});
it('aborts transfer on leaving the employee workspace', async () => {
  let signal: AbortSignal | undefined;
  jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockImplementation((_group, _resource, _file, value) => {
      signal = value;
      return new Promise((_resolve, reject) =>
        value.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }),
      );
    });
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_busy');
  t.page.unmount();
  expect(signal?.aborted).toBe(true);
  expect(t.refresh).not.toHaveBeenCalled();
});
