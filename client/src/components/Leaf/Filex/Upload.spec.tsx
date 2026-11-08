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
        within(screen.getByRole('region', { name: 'com_ui_filex_upload' })).getByRole('button', {
          name: 'com_ui_filex_upload',
        }),
      ),
  };
}
afterEach(() => jest.restoreAllMocks());

it('keeps the file input in the workspace without a modal focus or pointer lock', () => {
  mount();
  const region = screen.getByRole('region', { name: 'com_ui_filex_upload' });
  expect(within(region).getByLabelText('com_ui_filex_upload_choose')).toBeEnabled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(document.body.style.pointerEvents).not.toBe('none');
});

it('clears the previous selection and receipt when the upload panel is reopened', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  expect(screen.getByRole('button', { name: 'com_ui_filex_upload' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_upload' }));
  expect(screen.getByLabelText('com_ui_filex_upload_choose')).toHaveValue('');
  expect(
    within(screen.getByRole('region', { name: 'com_ui_filex_upload' })).getByRole('button', {
      name: 'com_ui_filex_upload',
    }),
  ).toBeDisabled();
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
