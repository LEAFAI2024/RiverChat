import { createMatter, getMatterDetail, getMatterList, matterSourceEvidenceSchema } from './matter';
import request from './request';

jest.mock('./request', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));

const get = request.get as jest.Mock;
const post = request.post as jest.Mock;
const selection = { mode: 'project' as const, expectedProject: '766' };

beforeEach(() => jest.clearAllMocks());

it('accepts optional verified user authors and rejects invented author kinds or malformed names', () => {
  const evidence = {
    status: 'available',
    sourceText: 'verified text',
    conversationTarget: {
      kind: 'riverchat_conversation',
      conversationId: 'conversation-1',
      sourceMessageId: 'message-1',
      responseMessageId: 'response-1',
    },
  };
  expect(matterSourceEvidenceSchema.parse(evidence)).not.toHaveProperty('author');
  expect(
    matterSourceEvidenceSchema.parse({
      ...evidence,
      author: { kind: 'user', displayName: 'Actor name' },
    }),
  ).toMatchObject({ author: { kind: 'user', displayName: 'Actor name' } });
  for (const author of [
    { kind: 'assistant', displayName: 'Actor name' },
    { kind: 'email', displayName: 'guessed sender' },
    { kind: 'user', displayName: '' },
    { kind: 'user', displayName: 'unsafe\nname' },
    { kind: 'user', displayName: 'n'.repeat(257) },
  ]) {
    expect(matterSourceEvidenceSchema.safeParse({ ...evidence, author }).success).toBe(false);
  }
  expect(
    matterSourceEvidenceSchema.safeParse({
      status: 'unavailable',
      author: { kind: 'user', displayName: 'Actor' },
    }).success,
  ).toBe(false);
});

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

it('preserves verified history and stored-chat locators from list and detail responses', async () => {
  const historyLocator = {
    kind: 'email_message',
    sourceInstance: 'mailbox-1',
    reference: 'message-42',
    revision: 'a'.repeat(64),
    occurredAt: '2026-11-25T00:00:00.000Z',
  };
  const chatLocator = {
    kind: 'riverchat_message',
    sourceInstance: 'riverchat-1',
    conversationId: 'conversation-1',
    messageId: 'message-1',
    responseMessageId: 'response-1',
    sourceCreatedAt: '2026-11-25T00:00:00.000Z',
    responseCreatedAt: '2026-11-25T00:01:00.000Z',
    revision: 'b'.repeat(64),
    responseRevision: 'c'.repeat(64),
    segmentKey: 'segment-1',
  };
  const id = '00000000-0000-4000-8000-000000000001';
  get.mockResolvedValueOnce({
    scope: { type: 'personal' },
    items: [
      {
        id,
        displayNumber: 'M-000001',
        title: 'Matter',
        status: 'open',
        version: 1,
        createdAt: '2026-11-25T00:00:00.000Z',
        updatedAt: '2026-11-25T00:01:00.000Z',
        sourceOccurredAt: historyLocator.occurredAt,
        sourceLocators: [historyLocator, chatLocator],
        importanceScore: 3,
      },
    ],
    nextCursor: null,
    total: 1,
    open: 1,
  });
  const list = await getMatterList({ mode: 'personal' });
  expect(list.items[0].sourceLocators).toEqual([historyLocator, chatLocator]);

  get.mockResolvedValueOnce({
    scope: { type: 'personal' },
    item: {
      id,
      displayNumber: 'M-000001',
      title: 'Matter',
      status: 'open',
      version: 1,
      createdAt: '2026-11-25T00:00:00.000Z',
      updatedAt: '2026-11-25T00:01:00.000Z',
      sourceOccurredAt: historyLocator.occurredAt,
      sourceLocators: [historyLocator],
      importanceScore: 3,
      origin: 'manual',
      summary: null,
      intentSummary: 'Follow up',
      sourceRef: null,
      timeline: [
        {
          id,
          type: 'observation_recorded',
          sequence: 1,
          occurredAt: '2026-11-25T00:01:00.000Z',
          intentSummary: 'Follow up',
          metaScore: 4,
          importanceScore: 3,
          sourceKinds: ['email_message'],
          sourceOccurredAt: historyLocator.occurredAt,
          sourceLocators: [historyLocator],
        },
      ],
    },
  });
  const detail = await getMatterDetail({ mode: 'personal' }, id);
  expect(detail.item.sourceLocators).toEqual([historyLocator]);
  expect(detail.item.timeline[0].sourceLocators).toEqual([historyLocator]);
});

it('parses the typed verified-source detail contract, including unavailable content', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const locator = {
    kind: 'riverchat_message',
    sourceInstance: 'riverchat-1',
    conversationId: 'conversation-1',
    messageId: 'message-1',
    responseMessageId: 'response-1',
    sourceCreatedAt: '2026-11-25T00:00:00.000Z',
    responseCreatedAt: '2026-11-25T00:01:00.000Z',
    revision: 'b'.repeat(64),
    responseRevision: 'c'.repeat(64),
    segmentKey: 'segment-1',
  };
  const item = {
    id,
    displayNumber: 'M-000001',
    title: 'Matter',
    status: 'open',
    version: 1,
    origin: 'ai' as const,
    summary: null,
    intentSummary: 'Follow up',
    sourceRef: null,
    timeline: [
      {
        id,
        type: 'observation_recorded' as const,
        sequence: 1,
        occurredAt: '2026-11-25T00:01:00.000Z',
        sourceLocators: [locator],
        sourceEvidence: [
          {
            status: 'available' as const,
            sourceText: 'verified source text',
            conversationTarget: {
              kind: 'riverchat_conversation' as const,
              conversationId: locator.conversationId,
              sourceMessageId: locator.messageId,
              responseMessageId: locator.responseMessageId,
            },
          },
          { status: 'unavailable' as const },
        ],
      },
    ],
  };
  get.mockResolvedValueOnce({ scope: { type: 'personal' }, item });
  const result = await getMatterDetail({ mode: 'personal' }, id);
  expect(result.item.timeline[0].sourceEvidence).toEqual(item.timeline[0].sourceEvidence);
  expect(get).toHaveBeenLastCalledWith(`/api/auth/leaf/matters/personal/${id}`, {
    signal: undefined,
    headers: { 'X-Matter-Source-Projection': 'author-v1' },
  });
});

it('preserves every locator and evidence entry when a detail has more than 100', async () => {
  const locator = {
    kind: 'email_message',
    sourceInstance: 'mailbox-1',
    reference: 'message-1',
    revision: 'a'.repeat(64),
    occurredAt: '2026-11-25T00:00:00.000Z',
  };
  const item = {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Matter',
    status: 'open',
    version: 1,
    origin: 'ai' as const,
    summary: null,
    intentSummary: 'Follow up',
    sourceRef: null,
    timeline: [
      {
        id: '00000000-0000-4000-8000-000000000002',
        type: 'observation_recorded' as const,
        sequence: 1,
        occurredAt: '2026-11-25T00:01:00.000Z',
        sourceLocators: Array.from({ length: 101 }, (_, index) => ({
          ...locator,
          reference: `message-${index}`,
        })),
        sourceEvidence: Array.from({ length: 101 }, () => ({ status: 'unavailable' as const })),
      },
    ],
  };
  get.mockResolvedValueOnce({ scope: { type: 'personal' }, item });

  const result = await getMatterDetail({ mode: 'personal' }, item.id);

  expect(result.item.timeline[0].sourceLocators).toHaveLength(101);
  expect(result.item.timeline[0].sourceEvidence).toHaveLength(101);
});

it('rejects unverified or malformed Matter source locators', async () => {
  get.mockResolvedValue({
    scope: { type: 'personal' },
    items: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        title: 'Matter',
        status: 'open',
        version: 1,
        sourceLocators: [{ kind: 'unverified_user_reference', reference: 'email 42' }],
      },
    ],
    nextCursor: null,
    total: 1,
    open: 1,
  });
  await expect(getMatterList({ mode: 'personal' })).rejects.toThrow();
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
