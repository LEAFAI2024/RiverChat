import type { FilexOperationOutcome } from './operations';
import { createFilexActionTools } from './actions';

function setup(outcome: FilexOperationOutcome) {
  const invoke = jest.fn().mockResolvedValue(outcome);
  const tools = createFilexActionTools(invoke, 64000);
  return { invoke, tools };
}

it('keeps pending copies pending and never invents a success link', async () => {
  const { invoke, tools } = setup({ status: 'pending', operationId: 42 });
  const copy = tools.find((item) => item.name === 'leaf_filex_copy')!;
  expect(
    JSON.parse(String(await copy.invoke({ groupId: '764', path: 'report.txt', target: '' }))),
  ).toEqual({
    success: true,
    data: { status: 'pending', operationId: 42 },
  });
  expect(invoke).toHaveBeenCalledWith('copy', { groupId: '764', path: 'report.txt', target: '' });
});

it('links only a verified completed destination', async () => {
  const { tools } = setup({
    status: 'done',
    path: 'archive/report.txt',
    type: 'file',
    resourceId: 'company:1',
    verification: 'directory_entry',
  });
  const move = tools.find((item) => item.name === 'leaf_filex_move')!;
  const result = JSON.parse(
    String(await move.invoke({ groupId: '764', path: 'report.txt', target: 'archive' })),
  );
  expect(result).toEqual(
    expect.objectContaining({
      success: true,
      data: expect.objectContaining({
        openUrl:
          '/files/open?projectId=764&resourceId=company%3A1&path=archive%2Freport.txt&fileName=report.txt',
      }),
    }),
  );
});

it('does not provide an open link for an item after it was moved to trash', async () => {
  const { tools } = setup({
    status: 'done',
    path: 'report.txt',
    type: 'file',
    resourceId: 'company:1',
    verification: 'trashed',
  });
  const remove = tools.find((item) => item.name === 'leaf_filex_delete')!;
  const result = JSON.parse(String(await remove.invoke({ groupId: '764', path: 'report.txt' })));
  expect(result).toEqual({
    success: true,
    data: {
      status: 'done',
      path: 'report.txt',
      type: 'file',
      resourceId: 'company:1',
      verification: 'trashed',
    },
  });
});

it('returns provider failures as a safe non-success result', async () => {
  const { tools } = setup({ status: 'error', code: 'FILEX_DESTINATION_EXISTS' });
  const folder = tools.find((item) => item.name === 'leaf_filex_create_folder')!;
  expect(
    JSON.parse(String(await folder.invoke({ groupId: '764', path: '', name: 'Archive' }))),
  ).toEqual({
    success: false,
    code: 'FILEX_DESTINATION_EXISTS',
  });
});

it('rejects invalid base64 and overlong create-file names at the tool schema', async () => {
  const { invoke, tools } = setup({ status: 'error', code: 'unexpected' });
  const createFile = tools.find((item) => item.name === 'leaf_filex_create_file')!;
  const valid = { groupId: '764', path: '', name: 'evidence.bin', contentBase64: 'AQID' };

  await expect(createFile.invoke({ ...valid, contentBase64: 'not base64!' })).rejects.toThrow();
  await expect(createFile.invoke({ ...valid, name: 'x'.repeat(256) })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
