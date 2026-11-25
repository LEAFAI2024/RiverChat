import request from './request';
import { createMatter, getMatterDetail, getMatterList } from './matter';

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
