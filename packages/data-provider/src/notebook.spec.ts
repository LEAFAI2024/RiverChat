import axios from 'axios';
import {
  generateNotebookDaily,
  getNotebook,
  getNotebookCategories,
  deleteNotebook,
} from './data-service';
import {
  notebookDailyInputSchema,
  notebookDailyResultSchema,
  notebookCategoryPathSchema,
  notebookDeleteSchema,
} from './notebook';

const input = { day: '2020-01-15', timezone: 'UTC' };
const empty = { status: 'empty', ...input, capturedAt: '2020-01-15T12:00:00Z' };
afterEach(() => jest.restoreAllMocks());

it('posts the strict daily request through the actual request transport', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: empty });
  await expect(generateNotebookDaily(input)).resolves.toEqual(empty);
  expect(post).toHaveBeenCalledWith(
    '/api/notebook/daily',
    JSON.stringify(input),
    expect.objectContaining({ headers: { 'Content-Type': 'application/json' } }),
  );
});
it('rejects owner/source injection before any request', async () => {
  const post = jest.spyOn(axios, 'post');
  await expect(
    generateNotebookDaily({ ...input, ownerId: 'forged' } as typeof input),
  ).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
it.each([
  { status: 'created' },
  { ...empty, status: 'success' },
  { ...empty, day: '2020-02-30' },
  { ...empty, capturedAt: null },
])('rejects malformed server evidence %j', async (data) => {
  jest.spyOn(axios, 'post').mockResolvedValue({ data });
  await expect(generateNotebookDaily(input)).rejects.toThrow();
});
it('rejects mismatched snapshot scope rather than substituting requested values', async () => {
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { ...empty, day: '2020-01-16' } });
  await expect(generateNotebookDaily(input)).rejects.toThrow('DAILY_LOG_RESPONSE_MISMATCH');
});
it('preserves HTTP failures without creating a successful result', async () => {
  const error = new Error('HTTP 503 DAILY_LOG_NOT_DEPLOYED');
  jest.spyOn(axios, 'post').mockRejectedValue(error);
  await expect(generateNotebookDaily(input)).rejects.toBe(error);
});
it('accepts the server canonical timezone for an explicitly supplied alias', async () => {
  jest.spyOn(axios, 'post').mockResolvedValue({ data: empty });
  await expect(generateNotebookDaily({ ...input, timezone: 'Etc/UTC' })).resolves.toEqual(empty);
});
it('validates explicit inputs and forbids empty results containing a fabricated item', () => {
  expect(notebookDailyInputSchema.safeParse({ day: input.day }).success).toBe(false);
  expect(
    notebookDailyResultSchema.safeParse({ ...empty, item: { title: 'Pretend journal' } }).success,
  ).toBe(false);
});

it('serializes archive, subtree and cursor filters without mixing empty paths with All notes', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [] } });
  await getNotebook('note', 'budget & costs', 'cursor', undefined, {
    state: 'archived',
    categoryPath: ['LEAF AI', 'Finance'],
  });
  const url = new URL(get.mock.calls[0][0], 'http://localhost');
  expect(url.searchParams.get('q')).toBe('budget & costs');
  expect(url.searchParams.get('state')).toBe('archived');
  expect(JSON.parse(url.searchParams.get('categoryPath')!)).toEqual(['LEAF AI', 'Finance']);
  expect(url.searchParams.get('cursor')).toBe('cursor');
  await getNotebook('note', '', undefined, undefined, { categoryPath: [] });
  expect(new URL(get.mock.calls[1][0], 'http://localhost').searchParams.get('categoryPath')).toBe(
    '[]',
  );
  await getNotebook('note', '');
  expect(new URL(get.mock.calls[2][0], 'http://localhost').searchParams.has('categoryPath')).toBe(
    false,
  );
});

it('validates complete category results instead of treating malformed responses as an empty tree', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { paths: [['LEAF AI', 'Notebook']] } })
    .mockResolvedValueOnce({ data: { items: [] } });
  await expect(getNotebookCategories()).resolves.toEqual({ paths: [['LEAF AI', 'Notebook']] });
  await expect(getNotebookCategories()).rejects.toThrow();
});

it('requires a real delete response for the requested ID and sends its revision', async () => {
  const remove = jest
    .spyOn(axios, 'delete')
    .mockResolvedValueOnce({ data: { id: 'note/id' } })
    .mockResolvedValueOnce({ data: { id: 'another-note' } });
  await expect(deleteNotebook('note/id', 3)).resolves.toEqual({ id: 'note/id' });
  expect(remove).toHaveBeenCalledWith('/api/notebook/note%2Fid', { data: { revision: 3 } });
  await expect(deleteNotebook('note/id', 3)).rejects.toThrow('NOTE_DELETE_RESPONSE_MISMATCH');
});

it.each([
  { path: [''] },
  { path: ['LEAF AI', ''] },
  { path: ['A/B'] },
  { path: Array(9).fill('level') },
])('rejects invalid category path %j', ({ path }) => {
  expect(notebookCategoryPathSchema.safeParse(path).success).toBe(false);
});

it('blocks absent or invalid delete revision before transport and preserves HTTP failures', async () => {
  const remove = jest.spyOn(axios, 'delete');
  expect(notebookDeleteSchema.safeParse({}).success).toBe(false);
  await expect(deleteNotebook('note-one', -1)).rejects.toThrow();
  expect(remove).not.toHaveBeenCalled();
  const failure = new Error('HTTP 409 NOTE_CHANGED');
  remove.mockRejectedValue(failure);
  await expect(deleteNotebook('note-one', 3)).rejects.toBe(failure);
});
