import axios from 'axios';
import {
  generateNotebookDaily,
  getNotebook,
  getNotebookCategories,
  deleteNotebook,
  createNotebook,
  updateNotebook,
} from './data-service';
import {
  notebookDailyInputSchema,
  notebookDailyProvenanceSchema,
  notebookDailyResultSchema,
  notebookCategoryPathSchema,
  notebookDeleteSchema,
  notebookEditSchema,
  NOTEBOOK_DAILY_SELECTION,
  notebookPageSchema,
} from './notebook';

const input = { day: '2020-01-15', timezone: 'UTC' };
const empty = { status: 'empty', ...input, capturedAt: '2020-01-15T12:00:00Z' };
const noteResponse = {
  id: 'note-1',
  revision: 2,
  kind: 'note' as const,
  title: 'Meeting',
  content: 'Agenda',
  source: { kind: 'manual' as const, reference: 'manual-entry' },
  archived: false,
  createdAt: '2026-10-16T00:00:00Z',
  updatedAt: '2026-10-16T00:00:00Z',
};
const dailyProvenance = {
  version: 1 as const,
  producer: 'notebook:daily' as const,
  day: input.day,
  timezone: input.timezone,
  capturedAt: '2020-01-15T12:00:00Z',
  contentSha256: '8e76a94ac8320d515375e625bef1829238b097ecbd33611b59eeefd4ffefebfb',
  selection: NOTEBOOK_DAILY_SELECTION,
  sources: [
    {
      kind: 'message' as const,
      conversationId: 'conversation-1',
      messageId: 'message-1',
      role: 'assistant' as const,
      createdAt: '2020-01-15T11:00:00Z',
      updatedAt: '2020-01-15T11:00:00Z',
      sha256: 'b'.repeat(64),
    },
  ],
};
const dailyResult = {
  status: 'created' as const,
  item: {
    id: 'daily-1',
    revision: 0,
    kind: 'daily_log' as const,
    title: 'Daily log',
    content: 'Summary',
    source: { kind: 'activity' as const, reference: JSON.stringify(dailyProvenance) },
    archived: false,
    createdAt: '2020-01-15T12:00:00Z',
    updatedAt: '2020-01-15T12:00:00Z',
  },
  provenance: dailyProvenance,
};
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
it('rejects a daily-log item whose persisted source reference contradicts its provenance', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({
    data: {
      ...dailyResult,
      item: { ...dailyResult.item, source: { ...dailyResult.item.source, reference: '{}' } },
    },
  });
  await expect(generateNotebookDaily(input)).rejects.toThrow('DAILY_LOG_SOURCE_REFERENCE_MISMATCH');
  expect(post).toHaveBeenCalledTimes(1);
});
it('rejects daily-log content that does not match the server-provided SHA-256', async () => {
  jest.spyOn(axios, 'post').mockResolvedValue({
    data: {
      ...dailyResult,
      item: { ...dailyResult.item, content: 'Tampered summary' },
    },
  });
  await expect(generateNotebookDaily(input)).rejects.toThrow('DAILY_LOG_CONTENT_HASH_MISMATCH');
});
it('rejects daily-log list content that does not match its stored SHA-256', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: { items: [{ ...dailyResult.item, content: 'Tampered summary' }] },
  });
  await expect(getNotebook('daily_log', '')).rejects.toThrow('DAILY_LOG_CONTENT_HASH_MISMATCH');
});
it('preserves HTTP failures without creating a successful result', async () => {
  const error = new Error('HTTP 503 DAILY_LOG_NOT_DEPLOYED');
  jest.spyOn(axios, 'post').mockRejectedValue(error);
  await expect(generateNotebookDaily(input)).rejects.toBe(error);
});
it('validates and normalizes notebook writes before sending them', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: noteResponse });
  const patch = jest
    .spyOn(axios, 'patch')
    .mockResolvedValue({ data: { ...noteResponse, id: 'note/1' } });

  await createNotebook({
    title: '  Meeting  ',
    content: '  Agenda  ',
    categoryPath: [' Work ', ' Notes '],
  });
  expect(post).toHaveBeenCalledWith(
    '/api/notebook',
    JSON.stringify({ title: 'Meeting', content: 'Agenda', categoryPath: ['Work', 'Notes'] }),
    expect.objectContaining({ headers: { 'Content-Type': 'application/json' } }),
  );

  await updateNotebook('note/1', { revision: 2, title: ' Updated ' });
  expect(patch).toHaveBeenCalledWith(
    '/api/notebook/note%2F1',
    JSON.stringify({ title: 'Updated', revision: 2 }),
    expect.objectContaining({ headers: { 'Content-Type': 'application/json' } }),
  );
});
it('blocks malformed or owner-injected notebook writes before transport', async () => {
  const post = jest.spyOn(axios, 'post');
  const patch = jest.spyOn(axios, 'patch');
  await expect(createNotebook({ title: '  ', content: 'valid' })).rejects.toThrow();
  await expect(
    createNotebook({ title: 'Valid', content: 'valid', user: 'forged' } as never),
  ).rejects.toThrow();
  await expect(updateNotebook('', { revision: 0 })).rejects.toThrow('INVALID_NOTE_ID');
  await expect(updateNotebook('note-1', { revision: -1 })).rejects.toThrow();
  await expect(updateNotebook('note-1', { revision: 0 })).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
});
it('rejects incomplete notebook list and mutation responses instead of trusting their TS types', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [{ id: 'note-1' }] } });
  await expect(getNotebook('note', '')).rejects.toThrow();

  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { id: 'note-1' } });
  await expect(createNotebook({ title: 'Meeting', content: 'Agenda' })).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
});
it('reads legacy notes beyond current write limits without rejecting the whole page', async () => {
  const legacy = {
    ...noteResponse,
    title: 't'.repeat(257),
    content: 'c'.repeat(50001),
  };
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [legacy] } });

  await expect(getNotebook('note', '')).resolves.toEqual({ items: [legacy] });
});
it('validates daily-log provenance before accepting a notebook page', () => {
  expect(notebookPageSchema.safeParse({ items: [dailyResult.item] }).success).toBe(true);
  expect(
    notebookPageSchema.safeParse({
      items: [
        {
          ...dailyResult.item,
          source: { ...dailyResult.item.source, reference: 'not-json' },
        },
      ],
    }).success,
  ).toBe(false);
});
it('accepts the server canonical timezone for an explicitly supplied alias', async () => {
  jest.spyOn(axios, 'post').mockResolvedValue({ data: empty });
  await expect(generateNotebookDaily({ ...input, timezone: 'Etc/UTC' })).resolves.toEqual(empty);
});
it('validates explicit inputs and forbids empty results containing a fabricated item', () => {
  expect(notebookDailyInputSchema.safeParse({ day: input.day }).success).toBe(false);
  expect(notebookDailyInputSchema.safeParse({ ...input, timezone: 'Not/AZone' }).success).toBe(
    false,
  );
  expect(
    notebookDailyResultSchema.safeParse({ ...empty, item: { title: 'Pretend journal' } }).success,
  ).toBe(false);
  expect(notebookEditSchema.safeParse({ revision: 0 }).success).toBe(false);
  expect(notebookEditSchema.safeParse({ revision: 0, title: undefined }).success).toBe(false);
});

it('accepts only the daily-log selection definition produced by the API', () => {
  expect(notebookDailyProvenanceSchema.safeParse(dailyProvenance).success).toBe(true);
  expect(
    notebookDailyProvenanceSchema.safeParse({ ...dailyProvenance, selection: 'messages and notes' })
      .success,
  ).toBe(false);
});
it('rejects whitespace-only activity evidence in daily-log results', () => {
  const created = {
    status: 'created',
    item: {
      id: 'daily-1',
      revision: 0,
      kind: 'daily_log',
      title: 'Daily log',
      content: 'Summary',
      source: { kind: 'activity', reference: '2020-01-15' },
      archived: false,
      createdAt: '2020-01-15T12:00:00Z',
      updatedAt: '2020-01-15T12:00:00Z',
    },
    provenance: {
      version: 1,
      producer: 'notebook:daily',
      day: input.day,
      timezone: input.timezone,
      capturedAt: '2020-01-15T12:00:00Z',
      contentSha256: '8e76a94ac8320d515375e625bef1829238b097ecbd33611b59eeefd4ffefebfb',
      selection: NOTEBOOK_DAILY_SELECTION,
      sources: [
        {
          kind: 'message',
          conversationId: 'conversation-1',
          messageId: 'message-1',
          role: 'assistant',
          createdAt: '2020-01-15T11:00:00Z',
          updatedAt: '2020-01-15T11:00:00Z',
          sha256: 'b'.repeat(64),
        },
      ],
    },
  };
  created.item.source.reference = JSON.stringify(created.provenance);
  expect(notebookDailyResultSchema.safeParse(created).success).toBe(true);
  expect(
    notebookDailyResultSchema.safeParse({
      ...created,
      provenance: { ...created.provenance, selection: '   ' },
    }).success,
  ).toBe(false);
  expect(
    notebookDailyResultSchema.safeParse({
      ...created,
      item: { ...created.item, content: '   ' },
    }).success,
  ).toBe(false);
});

it('requires exact JSON source-reference binding to the validated daily provenance', () => {
  expect(notebookDailyResultSchema.safeParse(dailyResult).success).toBe(true);

  const mismatchedReference = notebookDailyResultSchema.safeParse({
    ...dailyResult,
    item: {
      ...dailyResult.item,
      source: {
        ...dailyResult.item.source,
        reference: JSON.stringify({ ...dailyProvenance, day: '2020-01-16' }),
      },
    },
  });
  expect(mismatchedReference.success).toBe(false);
  if (!mismatchedReference.success) {
    expect(mismatchedReference.error.issues).toContainEqual(
      expect.objectContaining({
        path: ['item', 'source', 'reference'],
        message: 'DAILY_LOG_SOURCE_REFERENCE_MISMATCH',
      }),
    );
  }

  const mismatchedProvenance = notebookDailyResultSchema.safeParse({
    ...dailyResult,
    provenance: { ...dailyProvenance, selection: 'different selection' },
  });
  expect(mismatchedProvenance.success).toBe(false);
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
it('accepts valid legacy category whitespace in category and note responses without rewriting it', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { paths: [[' LEAF AI ']] } })
    .mockResolvedValueOnce({
      data: {
        items: [{ ...noteResponse, categoryPath: [' LEAF AI ', ' Notebook '] }],
      },
    });
  await expect(getNotebookCategories()).resolves.toEqual({ paths: [[' LEAF AI ']] });
  await expect(getNotebook('note', '')).resolves.toMatchObject({
    items: [{ categoryPath: [' LEAF AI ', ' Notebook '] }],
  });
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

it('rejects an update response for a different note ID', async () => {
  jest.spyOn(axios, 'patch').mockResolvedValue({ data: noteResponse });
  await expect(updateNotebook('requested-note', { revision: 0, title: 'Updated' })).rejects.toThrow(
    'NOTE_UPDATE_RESPONSE_MISMATCH',
  );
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
