import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Upload from './Upload';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key, values) => {
    if (key === 'com_ui_filex_upload_destination_display') return `Folder: ${values.name}`;
    if (key === 'com_ui_filex_upload_limit_display') return `Max file size: ${values.size}`;
    if (key === 'com_ui_filex_upload_file_size_display') return values.size;
    if (key === 'com_ui_filex_upload_selected_count_one') return `${values.count} file selected`;
    if (key === 'com_ui_filex_upload_selected_count_other') return `${values.count} files selected`;
    return key;
  },
}));
const session = {
  resourceId: 'company:1',
  groupId: '764',
  rootPath: 'Documents://764',
  displayName: 'Hillcrest',
};
const files = [new File(['abc'], 'evidence.txt'), new File(['photo'], 'photo.png')];
const receipt = (file) => ({
  name: file.name,
  path: file.name,
  size: file.size,
  sha256: 'a'.repeat(64),
});
function mount(selected = files, maxUploadBytes = 100) {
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
        maxUploadBytes={maxUploadBytes}
        onRefresh={refresh}
      />
    </QueryClientProvider>,
  );
  const trigger = screen.getByRole('button', { name: 'com_ui_filex_upload' });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload' }));
  fireEvent.change(screen.getByLabelText('com_ui_filex_upload_choose_files'), {
    target: { files: selected },
  });
  return {
    page,
    refresh,
    trigger,
    submit: () =>
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'com_ui_filex_upload' })).getByRole('button', {
          name: 'com_ui_filex_upload',
        }),
      ),
  };
}
afterEach(() => jest.restoreAllMocks());

it('renders the compact upload trigger as an accessible icon button', () => {
  const t = mount();
  expect(t.trigger).toHaveAttribute('title', 'com_ui_filex_upload');
  expect(t.trigger).toHaveClass('h-8', 'w-8');
  expect(t.trigger.querySelector('svg')).toBeInTheDocument();
});

it('offers a mobile camera input that accepts multiple images', () => {
  mount([]);
  const cameraInput = screen.getByLabelText('com_ui_filex_upload_take_photo');
  expect(cameraInput).toHaveAttribute('accept', 'image/*');
  expect(cameraInput).toHaveAttribute('capture', 'environment');
  expect(cameraInput).toHaveAttribute('multiple');

  const click = jest.spyOn(cameraInput, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload_take_photo' }));
  expect(click).toHaveBeenCalledTimes(1);
});

it('shows a clear selected state and the backend-provided size limit in readable units', () => {
  mount(files, 10_485_760);

  expect(screen.getByText('Max file size: 10 MB')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('2 files selected');
  expect(screen.getByText('3 B')).toBeInTheDocument();
});

it('selects a nested folder drop in the upload dialog without starting the upload', async () => {
  const file = new File(['image'], 'photo.png');
  const fileEntry = {
    name: file.name,
    isFile: true,
    isDirectory: false,
    file: (resolve: (value: File) => void) => resolve(file),
  };
  const folder = {
    name: 'Inspection',
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let read = false;
      return {
        readEntries: (resolve: (entries: (typeof fileEntry)[]) => void) => {
          resolve(read ? [] : [fileEntry]);
          read = true;
        },
      };
    },
  };
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({
    name: file.name,
    path: 'Inspection/photo.png',
    size: file.size,
    sha256: 'c'.repeat(64),
  });
  const t = mount([]);
  const dropZone = screen.getByText('com_ui_filex_drop_files').parentElement;
  if (!dropZone) throw new Error('Upload drop zone was not rendered');
  fireEvent.drop(dropZone, {
    dataTransfer: {
      types: ['Files'],
      items: [{ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => folder }],
      files: [file],
    } as unknown as DataTransfer,
  });
  const selectedList = await screen.findByRole('list', {
    name: 'com_ui_filex_upload_selected',
  });
  expect(within(selectedList).getByText('Inspection/photo.png')).toBeInTheDocument();
  expect(upload).not.toHaveBeenCalled();
  t.submit();
  await screen.findByText('com_ui_filex_upload_success');
  expect(upload).toHaveBeenCalledWith(
    '764',
    'company:1',
    file,
    'Inspection/photo.png',
    expect.any(AbortSignal),
  );
});

it('uploads selected files sequentially and confirms every server receipt', async () => {
  const upload = jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockResolvedValueOnce(receipt(files[0]))
    .mockResolvedValueOnce(receipt(files[1]));
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_success');
  const dialog = screen.getByRole('dialog', { name: 'com_ui_filex_upload' });
  expect(within(dialog).getByRole('status')).toHaveTextContent('com_ui_filex_upload_success');
  expect(within(dialog).queryByText('com_ui_filex_upload_file_confirmed')).not.toBeInTheDocument();
  expect(
    within(dialog).queryByRole('button', { name: 'com_ui_filex_upload' }),
  ).not.toBeInTheDocument();
  expect(within(dialog).queryByText('com_ui_filex_upload_confirmed_count')).not.toBeInTheDocument();
  expect(upload.mock.calls.map((call) => call[2].name)).toEqual(['evidence.txt', 'photo.png']);
  expect(upload).toHaveBeenNthCalledWith(
    1,
    '764',
    'company:1',
    files[0],
    files[0].name,
    expect.any(AbortSignal),
  );
  expect(upload).toHaveBeenNthCalledWith(
    2,
    '764',
    'company:1',
    files[1],
    files[1].name,
    expect.any(AbortSignal),
  );
  expect(t.refresh).toHaveBeenCalledTimes(1);
});

it('keeps confirmed files visible and stops after a partial upload failure', async () => {
  const upload = jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockResolvedValueOnce(receipt(files[0]))
    .mockRejectedValueOnce(new Error('network'));
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_unconfirmed');
  expect(
    within(screen.getByRole('list', { name: 'com_ui_filex_upload_selected' })).getByText(
      'evidence.txt',
    ),
  ).toBeInTheDocument();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(t.refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('com_ui_filex_upload_success')).not.toBeInTheDocument();
});

it('refreshes after a mismatched receipt without treating it as success', async () => {
  const upload = jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockResolvedValueOnce({ ...receipt(files[0]), size: 0 });
  const t = mount();
  t.submit();
  await screen.findByText('com_ui_filex_upload_unconfirmed');
  expect(upload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(t.refresh).toHaveBeenCalledTimes(1));
});

it('rejects duplicate names and files over the configured limit before uploading', async () => {
  const tooLarge = new File([new Uint8Array(101)], 'large.bin');
  const t = mount([files[0], tooLarge]);
  const upload = jest.spyOn(dataService, 'uploadFilexFile');
  expect(screen.getByText('com_ui_filex_upload_too_large')).toBeInTheDocument();
  t.submit();
  expect(upload).not.toHaveBeenCalled();
  const duplicate = new File(['other'], 'EVIDENCE.TXT');
  fireEvent.change(screen.getByLabelText('com_ui_filex_upload_choose_files'), {
    target: { files: [files[0], duplicate] },
  });
  await screen.findByText('com_ui_filex_upload_duplicate_names');
  expect(screen.getByText('com_ui_filex_upload_duplicate_names')).toBeInTheDocument();
  expect(
    within(screen.getByRole('dialog', { name: 'com_ui_filex_upload' })).getByRole('button', {
      name: 'com_ui_filex_upload',
    }),
  ).toBeDisabled();
});

it('ignores a repeated selection of the same file', async () => {
  const file = new File(['same contents'], 'evidence.txt', { lastModified: 123 });
  const t = mount([]);
  const input = screen.getByLabelText('com_ui_filex_upload_choose_files');

  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByRole('listitem');
  const selectedList = screen.getByRole('list', { name: 'com_ui_filex_upload_selected' });
  fireEvent.change(input, {
    target: { files: [new File(['same contents'], 'evidence.txt', { lastModified: 123 })] },
  });
  await screen.findByText('com_ui_filex_upload_checking_selection');
  await waitFor(() =>
    expect(screen.queryByText('com_ui_filex_upload_checking_selection')).not.toBeInTheDocument(),
  );

  expect(within(selectedList).getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByText('com_ui_filex_upload_duplicate_names')).not.toBeInTheDocument();
  expect(
    within(screen.getByRole('dialog', { name: 'com_ui_filex_upload' })).getByRole('button', {
      name: 'com_ui_filex_upload',
    }),
  ).toBeEnabled();
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue(receipt(file));
  t.submit();
  await screen.findByText('com_ui_filex_upload_success');
  expect(upload).toHaveBeenCalledTimes(1);
});

it('keeps different files with the same path visible and removes only the selected duplicate', async () => {
  mount([files[0]]);
  const input = screen.getByLabelText('com_ui_filex_upload_choose_files');
  fireEvent.change(input, { target: { files: [new File(['duplicate'], 'EVIDENCE.TXT')] } });
  await screen.findByText('com_ui_filex_upload_duplicate_names');
  expect(screen.getByText('com_ui_filex_upload_duplicate_names')).toBeInTheDocument();
  const selectedList = screen.getByRole('list', { name: 'com_ui_filex_upload_selected' });
  expect(within(selectedList).getAllByRole('listitem')).toHaveLength(2);

  fireEvent.click(screen.getAllByRole('button', { name: 'com_ui_filex_upload_remove' })[1]);
  expect(screen.queryByText('com_ui_filex_upload_duplicate_names')).not.toBeInTheDocument();
  expect(within(selectedList).getAllByRole('listitem')).toHaveLength(1);
  expect(
    within(screen.getByRole('dialog', { name: 'com_ui_filex_upload' })).getByRole('button', {
      name: 'com_ui_filex_upload',
    }),
  ).toBeEnabled();
});

it('does not automatically retry an uncertain write', async () => {
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockRejectedValue(new Error('network'));
  const t = mount([files[0]]);
  t.submit();
  await screen.findByText('com_ui_filex_upload_unconfirmed');
  expect(upload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(t.refresh).toHaveBeenCalledTimes(1));
});

it('aborts the active file on Stop and marks its outcome unconfirmed', async () => {
  let signal;
  jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockImplementation((_group, _resource, _file, _path, value) => {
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
  await screen.findByText('com_ui_filex_upload_unconfirmed');
  expect(screen.queryByText('com_ui_filex_upload_success')).not.toBeInTheDocument();
});

it('aborts the active transfer when leaving the workspace', async () => {
  let signal;
  jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockImplementation((_group, _resource, _file, _path, value) => {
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

it('clears the selection when the upload dialog is reopened', async () => {
  const t = mount();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_filex_upload' })).toHaveFocus(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload' }));
  expect(screen.getByLabelText('com_ui_filex_upload_choose_files')).toHaveValue('');
  expect(
    within(screen.getByRole('dialog', { name: 'com_ui_filex_upload' })).getByRole('button', {
      name: 'com_ui_filex_upload',
    }),
  ).toBeDisabled();
  expect(t.refresh).not.toHaveBeenCalled();
});

it('preserves folder paths when uploading a selected directory', async () => {
  const file = new File(['photo'], 'evidence.png');
  Object.defineProperty(file, 'webkitRelativePath', { value: 'Inspection/photos/evidence.png' });
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({
    ...receipt(file),
    path: 'Inspection/photos/evidence.png',
  });
  const t = mount([]);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload_choose_folder' }));
  const folderInput = screen.getByLabelText('com_ui_filex_upload_choose_folder');
  expect(folderInput).toHaveAttribute('webkitdirectory');
  expect(folderInput).toHaveAttribute('multiple');
  fireEvent.change(folderInput, { target: { files: [file] } });
  expect(screen.getByText(/Inspection\/photos\/evidence\.png/)).toBeInTheDocument();
  t.submit();
  await screen.findByText('com_ui_filex_upload_success');
  expect(upload).toHaveBeenCalledWith(
    '764',
    'company:1',
    file,
    'Inspection/photos/evidence.png',
    expect.any(AbortSignal),
  );
});
