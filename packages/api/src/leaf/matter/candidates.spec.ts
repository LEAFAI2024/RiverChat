import { createHash } from 'node:crypto';
import { detailMatterCandidate, paginateMatterItems, projectMatterCandidates } from './candidates';
const text = 'real source';
const revision = createHash('sha256').update(text).digest('hex');
const candidate = (n: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  title: `Title ${n}`,
  status: 'open' as const,
  version: 1,
  intentSummary: `Intent ${n}`,
  metaScore: 4,
  importanceScore: 3,
  sources: [
    {
      sourceInstance: 'instance',
      conversationId: `conversation${n}`,
      messageId: `message${n}`,
      revision,
    },
  ],
});
const opts = {
  tenantId: 'tenant',
  actorId: 'actor',
  sourceInstance: 'instance',
  authorizeSource: async () => 'allowed' as const,
  getMatterSource: async (input: {
    tenantId: string;
    actorId: string;
    conversationId: string;
    messageId: string;
  }) => ({
    tenantId: input.tenantId,
    user: input.actorId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    text,
    isCreatedByUser: true,
  }),
};
test('only authorized unmodified real sources enter totals and pagination', async () => {
  const visible = await projectMatterCandidates([candidate('1'), candidate('2'), candidate('3')], {
    ...opts,
    authorizeSource: async (c) => (c === 'conversation2' ? 'denied' : 'allowed'),
    getMatterSource: async (v) => ({
      ...(await opts.getMatterSource(v)),
      text: v.messageId === 'message3' ? 'edited' : text,
    }),
  });
  expect(visible).toHaveLength(1);
  const result = paginateMatterItems([], visible, undefined, 1);
  expect(result.total).toBe(1);
  expect(result.open).toBe(1);
  expect(result.items[0].title).toBe('Title 1');
  expect(detailMatterCandidate(visible, candidate('2').id)).toBeNull();
});
test('privacy or missing source is hidden while service failure aborts', async () => {
  expect(
    await projectMatterCandidates([candidate('1')], {
      ...opts,
      getMatterSource: async (v) => ({
        ...(await opts.getMatterSource(v)),
        privacyRevision: 'private',
      }),
    }),
  ).toEqual([]);
  await expect(
    projectMatterCandidates([candidate('1')], {
      ...opts,
      authorizeSource: async () => {
        throw new Error('SESSION_INVALID');
      },
    }),
  ).rejects.toThrow('SESSION_INVALID');
});
test('all Center source locators must be authorized and unchanged', async () => {
  const first = candidate('1');
  const second = candidate('2');
  const multi = { ...first, sources: [...first.sources, ...second.sources] };
  expect(await projectMatterCandidates([multi], opts)).toHaveLength(1);
  expect(
    await projectMatterCandidates([multi], {
      ...opts,
      authorizeSource: async (id) => (id === 'conversation2' ? 'denied' : 'allowed'),
    }),
  ).toEqual([]);
  expect(
    await projectMatterCandidates([multi], {
      ...opts,
      getMatterSource: async (input) => ({
        ...(await opts.getMatterSource(input)),
        text: input.messageId === 'message2' ? 'changed' : text,
      }),
    }),
  ).toEqual([]);
});
test('list contains only log-derived AI observations, not legacy/manual records', async () => {
  const visible = await projectMatterCandidates([candidate('2')], opts);
  const manual = { id: candidate('1').id, title: 'Manual', status: 'closed', version: 1 };
  const first = paginateMatterItems([manual], visible, undefined, 1);
  expect(first.total).toBe(1);
  expect(first.open).toBe(1);
  expect(first.items[0].title).toBe('Title 2');
  expect(first.nextCursor).toBeNull();
});
test('invalid authority and cross instance fail closed', async () => {
  await expect(
    projectMatterCandidates([candidate('1')], { ...opts, sourceInstance: 'another' }),
  ).rejects.toThrow('MATTER_CANDIDATE_INVALID');
  await expect(
    projectMatterCandidates([candidate('1')], {
      ...opts,
      authorizeSource: async () => undefined as never,
    }),
  ).rejects.toThrow('MATTER_AUTHORIZATION_INVALID');
});

test('reuses source access and source read within one request only', async () => {
  const first = candidate('1');
  const second = { ...candidate('2'), sources: first.sources };
  const authorize = jest.fn(opts.authorizeSource);
  const source = jest.fn(opts.getMatterSource);
  await projectMatterCandidates([first, second], {
    ...opts,
    authorizeSource: authorize,
    getMatterSource: source,
  });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(source).toHaveBeenCalledTimes(1);
  await projectMatterCandidates([first], {
    ...opts,
    authorizeSource: authorize,
    getMatterSource: source,
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(source).toHaveBeenCalledTimes(2);
});

test('authorized AI detail identifies its origin without exposing the source locator', async () => {
  const visible = await projectMatterCandidates([candidate('1')], opts);
  const detail = detailMatterCandidate(visible, candidate('1').id);
  expect(detail).toMatchObject({ origin: 'ai', intentSummary: 'Intent 1', sourceRef: null });
  expect(detail).not.toHaveProperty('source');
});

test('preserves service-assigned numbers for an authorized AI item and its detail', async () => {
  const visible = await projectMatterCandidates(
    [{ ...candidate('1'), displayNumber: 'M-000001' }],
    opts,
  );
  expect(paginateMatterItems([], visible).items[0].displayNumber).toBe('M-000001');
  expect(detailMatterCandidate(visible, candidate('1').id)?.displayNumber).toBe('M-000001');
  await expect(
    projectMatterCandidates([{ ...candidate('1'), displayNumber: 'M-1' }], opts),
  ).rejects.toThrow();
});

test('orders the Matter list by importance, then descending display number', () => {
  const numbered = [
    { ...candidate('1'), displayNumber: 'M-000015', importanceScore: 2 },
    { ...candidate('2'), displayNumber: 'M-000009', importanceScore: 5 },
    { ...candidate('3'), displayNumber: 'M-000010', importanceScore: 3 },
  ];
  const visible = numbered.map((entry) => ({
    item: {
      id: entry.id,
      displayNumber: entry.displayNumber,
      title: entry.title,
      status: entry.status,
      version: entry.version,
    },
    intentSummary: entry.intentSummary,
    metaScore: entry.metaScore,
    importanceScore: entry.importanceScore,
  }));

  expect(paginateMatterItems([], visible).items.map((entry) => entry.displayNumber)).toEqual([
    'M-000009',
    'M-000010',
    'M-000015',
  ]);
});
test('all three observation sources are checked and a denied historical source hides the item', async () => {
  const one = candidate('1');
  const multi = {
    ...one,
    sources: [...one.sources, ...candidate('2').sources, ...candidate('3').sources],
  };
  expect(await projectMatterCandidates([multi], opts)).toHaveLength(1);
  expect(
    await projectMatterCandidates([multi], {
      ...opts,
      authorizeSource: async (id) => (id === 'conversation2' ? 'denied' : 'allowed'),
    }),
  ).toEqual([]);
});
