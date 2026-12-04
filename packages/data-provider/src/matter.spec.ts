import { createMatter, getMatterDetail, getMatterList } from './matter';
import request from './request';

jest.mock('./request', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));

const get = request.get as jest.Mock;
const post = request.post as jest.Mock;
const selection = { mode: 'project' as const, expectedProject: '766' };

beforeEach(() => jest.clearAllMocks());

it('uses the current project as a fence and rejects a different returned scope', async () => {
  get.mockResolvedValue({
    scope: { type: 'community', id: '767' },
    items: [],
    nextCursor: null,
    total: 0,
    open: 0,
  });
  await expect(getMatterList(selection)).rejects.toThrow('MATTER_SCOPE_CHANGED');
  expect(get).toHaveBeenCalledWith('/api/auth/leaf/matters/project', {
    signal: undefined,
    headers: { 'X-Matter-Expected-Project': '766' },
  });
});

it('sends search, sort, cursor, and project fence together for Matter pagination', async () => {
  get.mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [],
    nextCursor: null,
    total: 0,
    open: 0,
  });
  const controller = new AbortController();
  await getMatterList(selection, '00000000-0000-4000-8000-000000000001', controller.signal, {
    searchBy: 'importance',
    search: '5',
    sortBy: 'date',
  });
  expect(get).toHaveBeenCalledWith(
    '/api/auth/leaf/matters/project?searchBy=importance&cursor=00000000-0000-4000-8000-000000000001&search=5',
    {
      signal: controller.signal,
      headers: { 'X-Matter-Expected-Project': '766' },
    },
  );
});

it('preserves Matter source and last-updated timestamps from the API', async () => {
  const sourceOccurredAt = '2026-11-25T00:00:00Z';
  const updatedAt = '2026-12-04T09:10:00.000Z';
  get.mockResolvedValue({
    scope: { type: 'community', id: '766' },
    items: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        displayNumber: 'M-000001',
        title: 'Matter',
        status: 'open',
        version: 1,
        sourceOccurredAt,
        updatedAt,
      },
    ],
    nextCursor: null,
    total: 1,
    open: 1,
  });

  const result = await getMatterList(selection);
  expect(result.items[0]).toMatchObject({ sourceOccurredAt, updatedAt });
});

it('sends the idempotency key and project fence when creating a matter', async () => {
  post.mockResolvedValue({ scope: { type: 'community', id: '766' }, matterId: 'one', version: 1 });
  await createMatter(selection, { title: 'Vendor' }, 'request-1');
  expect(post).toHaveBeenCalledWith(
    '/api/auth/leaf/matters/project',
    { title: 'Vendor' },
    {
      headers: { 'X-Matter-Expected-Project': '766', 'Idempotency-Key': 'request-1' },
    },
  );
});

it('does not treat an unverified source as a link and rejects malformed details', async () => {
  get.mockResolvedValue({
    scope: { type: 'personal' },
    item: {
      id: 'one',
      title: 'Vendor',
      status: 'open',
      version: 1,
      summary: null,
      intentSummary: null,
      sourceRef: 'email 42',
      timeline: [],
    },
  });
  const result = await getMatterDetail({ mode: 'personal' }, 'one');
  expect(result.item.sourceRef).toBe('email 42');
  get.mockResolvedValue({ scope: { type: 'personal' }, item: { id: 'one' } });
  await expect(getMatterDetail({ mode: 'personal' }, 'one')).rejects.toThrow();
});

it('parses a scored AI observation timeline from the Matter detail API', async () => {
  const timeline = {
    id: 'event-1',
    type: 'observation_recorded',
    sequence: 1,
    occurredAt: '2026-11-27T06:52:03.000Z',
    intentSummary: 'Explore potential partnership opportunities',
    metaScore: 4,
    importanceScore: 5,
    sourceKinds: ['riverchat_message'],
  };
  get.mockResolvedValue({
    scope: { type: 'personal' },
    item: {
      id: 'one',
      title: 'Seek a business partnership',
      status: 'open',
      version: 2,
      origin: 'ai',
      summary: null,
      intentSummary: timeline.intentSummary,
      sourceRef: null,
      timeline: [timeline],
    },
  });
  const result = await getMatterDetail({ mode: 'personal' }, 'one');
  expect(result.item.timeline).toEqual([timeline]);
});
