import { createHash } from 'node:crypto';
import type { MatterDetailSourceInput } from './candidates';
import {
  detailMatterCandidate,
  paginateMatterItems,
  projectMatterCandidates,
  projectMatterCandidatePages,
  projectMatterCandidatePagesWithSources,
  projectMatterCandidatesWithSources,
  projectMatterDetailSources,
  verifyMatterCandidateSources,
} from './candidates';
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

test('reuses initial source reads across pages and independently rereads the final fence', async () => {
  const first = candidate('1');
  const second = { ...candidate('2'), sources: first.sources };
  let revoked = false;
  const authorizeSource = jest.fn(async () =>
    revoked ? ('denied' as const) : ('allowed' as const),
  );
  const getMatterSource = jest.fn(opts.getMatterSource);
  const recordStageTiming = jest.fn();
  const options = { ...opts, authorizeSource, getMatterSource, recordStageTiming };
  const projection = await projectMatterCandidatePagesWithSources(
    async (cursor) => ({
      status: 200,
      body: { items: cursor ? [second] : [first], nextCursor: cursor ? null : 'page2' },
    }),
    options,
  );
  expect(projection.candidates).toHaveLength(2);
  expect(projection.sourcePairs).toHaveLength(1);
  expect(authorizeSource).toHaveBeenCalledTimes(1);
  expect(getMatterSource).toHaveBeenCalledTimes(1);
  expect(recordStageTiming.mock.calls.filter(([stage]) => stage === 'message_lookup')).toHaveLength(
    1,
  );

  expect(await verifyMatterCandidateSources(projection.sourcePairs, options)).toBe(true);
  expect(authorizeSource).toHaveBeenCalledTimes(2);
  expect(getMatterSource).toHaveBeenCalledTimes(2);
  revoked = true;
  expect(await verifyMatterCandidateSources(projection.sourcePairs, options)).toBe(false);
  expect(authorizeSource).toHaveBeenCalledTimes(3);
  expect(getMatterSource).toHaveBeenCalledTimes(2);
});

test('does not reuse an initial page snapshot across requests or hide source edits from the fence', async () => {
  let edited = false;
  const getMatterSource = jest.fn(async (input: Parameters<typeof opts.getMatterSource>[0]) => ({
    ...(await opts.getMatterSource(input)),
    text: edited ? 'edited source' : text,
  }));
  const options = { ...opts, getMatterSource };
  const fetchPage = async () => ({
    status: 200,
    body: { items: [candidate('1')], nextCursor: null },
  });
  const projection = await projectMatterCandidatePagesWithSources(fetchPage, options);
  edited = true;
  expect(await verifyMatterCandidateSources(projection.sourcePairs, options)).toBe(false);
  const next = await projectMatterCandidatePagesWithSources(fetchPage, options);
  expect(next.candidates).toEqual([]);
  expect(getMatterSource).toHaveBeenCalledTimes(3);
});

test('shares conversation authorization across pages without mixing distinct message revisions', async () => {
  const first = candidate('1');
  const second = {
    ...candidate('2'),
    sources: [{ ...first.sources[0], messageId: 'message2', revision: 'f'.repeat(64) }],
  };
  const authorizeSource = jest.fn(opts.authorizeSource);
  const getMatterSource = jest.fn(opts.getMatterSource);
  const result = await projectMatterCandidatePagesWithSources(
    async (cursor) => ({
      status: 200,
      body: { items: cursor ? [second] : [first], nextCursor: cursor ? null : 'page2' },
    }),
    { ...opts, authorizeSource, getMatterSource },
  );
  expect(result.candidates.map((entry) => entry.item.id)).toEqual([first.id]);
  expect(authorizeSource).toHaveBeenCalledTimes(1);
  expect(getMatterSource).toHaveBeenCalledTimes(2);
});
test('projects more than 500 paged candidates while excluding denied sources', async () => {
  const rows = Array.from({ length: 510 }, (_, i) => ({
    ...candidate('1'),
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    title: `Title ${i}`,
    sources: [
      {
        ...candidate('1').sources[0],
        conversationId: `conversation${i}`,
        messageId: `message${i}`,
      },
    ],
  }));
  const fetchPage = jest.fn(async (cursor?: string) => {
    const offset = cursor ? Number(cursor) : 0;
    return {
      status: 200,
      body: {
        items: rows.slice(offset, offset + 100),
        nextCursor: offset + 100 < rows.length ? String(offset + 100) : null,
      },
    };
  });
  const visible = await projectMatterCandidatePages(fetchPage, {
    ...opts,
    authorizeSource: async (c) => (c === 'conversation3' ? 'denied' : 'allowed'),
  });
  expect(fetchPage).toHaveBeenCalledTimes(6);
  expect(visible).toHaveLength(509);
  expect(visible.some((entry) => entry.item.title === 'Title 509')).toBe(true);
  expect(visible.some((entry) => entry.item.title === 'Title 3')).toBe(false);
});
test('rejects a repeated page cursor instead of looping', async () => {
  await expect(
    projectMatterCandidatePages(
      async () => ({ status: 200, body: { items: [], nextCursor: 'repeat' } }),
      opts,
    ),
  ).rejects.toThrow('MATTER_CURSOR_INVALID');
});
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
test.each([
  { kind: 'access revocation', change: 'acl' as const },
  { kind: 'source revision change', change: 'revision' as const },
  { kind: 'source privacy change', change: 'privacy' as const },
])(
  'rejects an earlier candidate when $kind occurs during a later projection',
  async ({ change }) => {
    let firstSourceRead = false;
    let laterSourceProjected = false;
    let releaseFirstSourceRead: () => void = () => {};
    const firstSourceReadComplete = new Promise<void>((resolve) => {
      releaseFirstSourceRead = resolve;
    });
    const options = {
      ...opts,
      authorizeSource: async (conversationId: string) => {
        if (conversationId === 'conversation1')
          return change === 'acl' && laterSourceProjected
            ? ('denied' as const)
            : ('allowed' as const);
        await firstSourceReadComplete;
        return 'allowed' as const;
      },
      getMatterSource: async (input: {
        tenantId: string;
        actorId: string;
        conversationId: string;
        messageId: string;
      }) => {
        if (input.messageId === 'message1') {
          firstSourceRead = true;
          releaseFirstSourceRead();
        } else if (input.messageId === 'message2') {
          laterSourceProjected = true;
        }
        const sourceChanged = laterSourceProjected;
        return {
          tenantId: input.tenantId,
          user: input.actorId,
          conversationId: input.conversationId,
          messageId: input.messageId,
          text:
            change === 'revision' && sourceChanged && input.messageId === 'message1'
              ? 'edited source'
              : text,
          ...(change === 'privacy' && sourceChanged && input.messageId === 'message1'
            ? { privacyRevision: 'private' }
            : {}),
          isCreatedByUser: true,
        };
      },
    };
    const projection = await projectMatterCandidatesWithSources(
      [candidate('1'), candidate('2')],
      options,
    );

    expect(firstSourceRead).toBe(true);
    expect(laterSourceProjected).toBe(true);
    expect(projection.candidates).toHaveLength(2);
    expect(JSON.stringify(projection.candidates)).not.toContain(text);
    await expect(verifyMatterCandidateSources(projection.sourcePairs, options)).resolves.toBe(
      false,
    );
  },
);
test('verifies every candidate source across bounded batches when there are more than 100', async () => {
  const sources = Array.from({ length: 101 }, (_, index) => ({
    sourceInstance: 'instance',
    conversationId: `conversation-${index}`,
    messageId: `message-${index}`,
    revision,
  }));
  const authorizeSource = jest.fn(async () => 'allowed' as const);
  const measuredStages: Array<{ stage: string; durationMs: number }> = [];
  let activeReads = 0;
  let peakReads = 0;
  const getMatterSource = jest.fn(
    async (input: {
      tenantId: string;
      actorId: string;
      conversationId: string;
      messageId: string;
    }) => {
      activeReads += 1;
      peakReads = Math.max(peakReads, activeReads);
      await Promise.resolve();
      activeReads -= 1;
      return {
        tenantId: input.tenantId,
        user: input.actorId,
        conversationId: input.conversationId,
        messageId: input.messageId,
        text,
        isCreatedByUser: true,
      };
    },
  );

  const options = {
    ...opts,
    authorizeSource,
    getMatterSource,
    recordStageTiming: (stage: string, durationMs: number) => {
      measuredStages.push({ stage, durationMs });
    },
  };
  const projection = await projectMatterCandidatesWithSources(
    [{ ...candidate('1'), sources }],
    options,
  );

  expect(projection.candidates).toHaveLength(1);
  expect(projection.sourcePairs).toHaveLength(101);
  expect(authorizeSource).toHaveBeenCalledTimes(101);
  expect(getMatterSource).toHaveBeenCalledTimes(101);
  expect(peakReads).toBe(16);
  await expect(verifyMatterCandidateSources(projection.sourcePairs, options)).resolves.toBe(true);
  expect(authorizeSource).toHaveBeenCalledTimes(202);
  expect(getMatterSource).toHaveBeenCalledTimes(202);
  expect(peakReads).toBe(16);
  expect(measuredStages.filter(({ stage }) => stage === 'message_lookup')).toHaveLength(202);
  expect(measuredStages.filter(({ stage }) => stage === 'source_validation')).toHaveLength(202);
  expect(
    measuredStages.every(({ durationMs }) => Number.isFinite(durationMs) && durationMs >= 0),
  ).toBe(true);
  expect(JSON.stringify(measuredStages)).not.toContain('conversation-0');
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

test('projects one persisted detail with source text only after fresh pair and revision checks', async () => {
  const sourceCreatedAt = '2026-12-01T10:00:00.000Z';
  const responseCreatedAt = '2026-12-01T10:01:00.000Z';
  const responseText = 'assistant response must not be exposed';
  const locator = {
    kind: 'riverchat_message' as const,
    sourceInstance: 'instance',
    conversationId: 'conversation1',
    messageId: 'message1',
    responseMessageId: 'response1',
    sourceCreatedAt,
    responseCreatedAt,
    revision,
    responseRevision: createHash('sha256').update(responseText).digest('hex'),
    segmentKey: 'segment1',
  };
  const source = {
    tenantId: 'tenant',
    user: 'actor',
    conversationId: locator.conversationId,
    messageId: locator.messageId,
    text,
    isCreatedByUser: true,
    isUserSubmitted: true,
    createdAt: new Date(sourceCreatedAt),
  };
  const response = {
    tenantId: 'tenant',
    user: 'actor',
    conversationId: locator.conversationId,
    messageId: locator.responseMessageId,
    parentMessageId: locator.messageId,
    isCreatedByUser: false,
    isUserSubmitted: false,
    createdAt: new Date(responseCreatedAt),
    content: [{ type: 'text', text: responseText }],
  };
  const getMatterCaptureMessages = jest.fn(async () => ({ source, response }));
  const authorizeSource = jest.fn(async () => 'allowed' as const);
  const input: MatterDetailSourceInput = {
    ...candidate('1'),
    origin: 'ai_inferred' as const,
    sourceLocators: [locator],
    timeline: [{ sourceOccurredAt: sourceCreatedAt, sourceLocators: [locator] }],
  };
  const projected = await projectMatterDetailSources(input, {
    ...opts,
    authorizeSource,
    getMatterCaptureMessages,
  });
  expect(projected?.detail.timeline[0].sourceEvidence).toEqual([
    {
      status: 'available',
      sourceText: text,
      conversationTarget: {
        kind: 'riverchat_conversation',
        conversationId: locator.conversationId,
        sourceMessageId: locator.messageId,
        responseMessageId: locator.responseMessageId,
      },
    },
  ]);
  expect(JSON.stringify(projected)).not.toContain(responseText);
  expect(projected?.sourcePairsChecked).toBe(1);
  expect(authorizeSource).toHaveBeenCalledTimes(1);
  expect(getMatterCaptureMessages).toHaveBeenCalledTimes(1);

  const named = await projectMatterDetailSources(input, {
    ...opts,
    actorDisplayName: ' Verified Actor ',
    getMatterCaptureMessages,
  });
  expect(named?.detail.timeline[0].sourceEvidence?.[0]).toMatchObject({
    status: 'available',
    author: { kind: 'user', displayName: 'Verified Actor' },
  });
  for (const actorDisplayName of ['', '  ', 'unsafe\nname', 'n'.repeat(257)]) {
    const invalidLabel = await projectMatterDetailSources(input, {
      ...opts,
      actorDisplayName,
      getMatterCaptureMessages,
    });
    expect(invalidLabel?.detail.timeline[0].sourceEvidence?.[0]).not.toHaveProperty('author');
  }
  const differentWriter = await projectMatterDetailSources(input, {
    ...opts,
    actorDisplayName: 'Verified Actor',
    getMatterCaptureMessages: async () => ({ source: { ...source, user: 'other' }, response }),
  });
  expect(differentWriter?.detail.timeline[0].sourceEvidence).toEqual([{ status: 'unavailable' }]);
  expect(JSON.stringify(differentWriter)).not.toContain('Verified Actor');
});

test('keeps the Matter detail and removes source evidence when fresh source access is revoked', async () => {
  const sourceCreatedAt = '2026-12-01T10:00:00.000Z';
  const responseCreatedAt = '2026-12-01T10:01:00.000Z';
  const responseText = 'current response';
  const locator = {
    kind: 'riverchat_message' as const,
    sourceInstance: 'instance',
    conversationId: 'conversation1',
    messageId: 'message1',
    responseMessageId: 'response1',
    sourceCreatedAt,
    responseCreatedAt,
    revision,
    responseRevision: 'f'.repeat(64),
    segmentKey: 'segment1',
  };
  const source = {
    tenantId: 'tenant',
    user: 'actor',
    conversationId: locator.conversationId,
    messageId: locator.messageId,
    text,
    isCreatedByUser: true,
    isUserSubmitted: true,
    createdAt: new Date(sourceCreatedAt),
  };
  const response = {
    tenantId: 'tenant',
    user: 'actor',
    conversationId: locator.conversationId,
    messageId: locator.responseMessageId,
    parentMessageId: locator.messageId,
    isCreatedByUser: false,
    createdAt: new Date(responseCreatedAt),
    content: [{ type: 'text', text: responseText }],
  };
  const input: MatterDetailSourceInput = {
    ...candidate('1'),
    origin: 'ai_inferred' as const,
    sourceLocators: [locator],
    timeline: [{ sourceOccurredAt: sourceCreatedAt, sourceLocators: [locator] }],
  };
  const deniedCapture = jest.fn(async () => ({ source, response }));
  const denied = await projectMatterDetailSources(input, {
    ...opts,
    authorizeSource: async () => 'denied',
    getMatterCaptureMessages: deniedCapture,
  });
  expect(denied?.detail.timeline[0].sourceEvidence).toEqual([{ status: 'unavailable' }]);
  expect(denied?.detail.timeline[0].sourceOccurredAt).toBeNull();
  expect(denied?.sourcePairsChecked).toBe(1);
  expect(deniedCapture).not.toHaveBeenCalled();

  const getMatterCaptureMessages = jest.fn(async () => null);
  const missingPair = await projectMatterDetailSources(input, {
    ...opts,
    getMatterCaptureMessages,
  });
  expect(missingPair?.detail.timeline[0].sourceEvidence).toEqual([{ status: 'unavailable' }]);
  expect(missingPair?.detail.timeline[0].sourceOccurredAt).toBeNull();
  expect(getMatterCaptureMessages).toHaveBeenCalledTimes(1);

  const projected = await projectMatterDetailSources(input, {
    ...opts,
    getMatterCaptureMessages: async () => ({ source, response }),
  });
  expect(projected?.detail.timeline[0].sourceEvidence).toEqual([{ status: 'unavailable' }]);
  expect(JSON.stringify(projected)).not.toContain(text);
});

test('keeps legacy history details while marking unresolved source evidence unavailable', async () => {
  const historyLocator = {
    kind: 'riverchat_message' as const,
    sourceInstance: 'instance',
    reference: 'legacy-message-reference',
    revision: 'a'.repeat(64),
    occurredAt: '2026-12-01T10:00:00.000Z',
  };
  const input: MatterDetailSourceInput = {
    ...candidate('1'),
    origin: 'ai_inferred' as const,
    sourceOccurredAt: historyLocator.occurredAt,
    sourceLocators: [historyLocator],
    timeline: [
      {
        sourceOccurredAt: historyLocator.occurredAt,
        sourceLocators: [historyLocator],
      },
    ],
  };
  const authorizeSource = jest.fn(opts.authorizeSource);
  const getMatterCaptureMessages = jest.fn(async () => null);

  const projected = await projectMatterDetailSources(input, {
    ...opts,
    authorizeSource,
    getMatterCaptureMessages,
  });

  expect(projected?.detail.sourceOccurredAt).toBeNull();
  expect(projected?.detail.timeline[0]).toMatchObject({
    sourceOccurredAt: null,
    sourceEvidence: [{ status: 'unavailable' }],
  });
  expect(projected?.sourcePairsChecked).toBe(0);
  expect(authorizeSource).not.toHaveBeenCalled();
  expect(getMatterCaptureMessages).not.toHaveBeenCalled();
});

test('does not pass through source evidence that has no locator to validate', async () => {
  const input = {
    ...candidate('1'),
    origin: 'ai_inferred' as const,
    sourceLocators: [
      {
        kind: 'riverchat_message' as const,
        sourceInstance: 'instance',
        reference: 'legacy-source-reference',
        revision: 'a'.repeat(64),
        occurredAt: '2026-12-01T10:00:00.000Z',
      },
    ],
    timeline: [
      {
        sourceEvidence: [
          {
            status: 'available' as const,
            sourceText: 'stale source text',
            conversationTarget: {
              kind: 'riverchat_conversation' as const,
              conversationId: 'stale-conversation',
              sourceMessageId: 'stale-source',
              responseMessageId: 'stale-response',
            },
          },
        ],
      },
    ],
  };

  const projected = await projectMatterDetailSources(input, {
    ...opts,
    getMatterCaptureMessages: async () => null,
  });

  expect(projected?.detail.timeline[0]).not.toHaveProperty('sourceEvidence');
  expect(JSON.stringify(projected)).not.toContain('stale source text');
});

test('rejects conflicting timestamps for the same source pair and revisions', async () => {
  const responseText = 'assistant response';
  const locator = {
    kind: 'riverchat_message' as const,
    sourceInstance: 'instance',
    conversationId: 'conversation1',
    messageId: 'message1',
    responseMessageId: 'response1',
    sourceCreatedAt: '2026-12-01T10:00:00.000Z',
    responseCreatedAt: '2026-12-01T10:02:00.000Z',
    revision,
    responseRevision: createHash('sha256').update(responseText).digest('hex'),
    segmentKey: 'segment1',
  };
  const conflictingLocator = {
    ...locator,
    sourceCreatedAt: '2026-12-01T10:00:01.000Z',
  };
  const authorizeSource = jest.fn(opts.authorizeSource);

  await expect(
    projectMatterDetailSources(
      {
        ...candidate('1'),
        origin: 'ai_inferred',
        sourceLocators: [locator, conflictingLocator],
        timeline: [{ sourceLocators: [locator, conflictingLocator] }],
      },
      {
        ...opts,
        authorizeSource,
        getMatterCaptureMessages: async () => null,
      },
    ),
  ).rejects.toThrow('MATTER_CANDIDATE_INVALID');
  expect(authorizeSource).not.toHaveBeenCalled();
});

test('suppresses an event date that does not match the verified source timestamp', async () => {
  const sourceCreatedAt = '2026-12-01T10:00:00.000Z';
  const responseCreatedAt = '2026-12-01T10:01:00.000Z';
  const responseText = 'assistant response';
  const locator = {
    kind: 'riverchat_message' as const,
    sourceInstance: 'instance',
    conversationId: 'conversation1',
    messageId: 'message1',
    responseMessageId: 'response1',
    sourceCreatedAt,
    responseCreatedAt,
    revision,
    responseRevision: createHash('sha256').update(responseText).digest('hex'),
    segmentKey: 'segment1',
  };
  const pair = {
    source: {
      tenantId: 'tenant',
      user: 'actor',
      conversationId: locator.conversationId,
      messageId: locator.messageId,
      text,
      isCreatedByUser: true,
      isUserSubmitted: true,
      createdAt: new Date(sourceCreatedAt),
    },
    response: {
      tenantId: 'tenant',
      user: 'actor',
      conversationId: locator.conversationId,
      messageId: locator.responseMessageId,
      parentMessageId: locator.messageId,
      isCreatedByUser: false,
      isUserSubmitted: false,
      createdAt: new Date(responseCreatedAt),
      content: [{ type: 'text', text: responseText }],
    },
  };
  const mismatchedDate = '2026-12-01T09:00:00.000Z';

  const projected = await projectMatterDetailSources(
    {
      ...candidate('1'),
      origin: 'ai_inferred',
      sourceOccurredAt: mismatchedDate,
      sourceLocators: [locator],
      timeline: [{ sourceOccurredAt: mismatchedDate, sourceLocators: [locator] }],
    },
    {
      ...opts,
      getMatterCaptureMessages: async () => pair,
    },
  );

  expect(projected?.detail.sourceOccurredAt).toBeNull();
  expect(projected?.detail.timeline[0]).toMatchObject({
    sourceOccurredAt: null,
    sourceEvidence: [{ status: 'available', sourceText: text }],
  });
});

test('verifies every source pair across batches when a detail has more than 100', async () => {
  const sourceCreatedAt = '2026-12-01T10:00:00.000Z';
  const responseCreatedAt = '2026-12-01T10:01:00.000Z';
  const responseText = 'assistant response';
  const responseRevision = createHash('sha256').update(responseText).digest('hex');
  const locators = Array.from({ length: 101 }, (_, index) => ({
    kind: 'riverchat_message' as const,
    sourceInstance: 'instance',
    conversationId: `conversation${index}`,
    messageId: `message${index}`,
    responseMessageId: `response${index}`,
    sourceCreatedAt,
    responseCreatedAt,
    revision,
    responseRevision,
    segmentKey: `segment${index}`,
  }));
  const authorizeSource = jest.fn(async () => 'allowed' as const);
  let activePairs = 0;
  let peakPairs = 0;
  const getMatterCaptureMessages = jest.fn(
    async (input: {
      tenantId: string;
      actorId: string;
      conversationId: string;
      sourceMessageId: string;
      responseMessageId: string;
    }) => {
      activePairs += 1;
      peakPairs = Math.max(peakPairs, activePairs);
      await Promise.resolve();
      activePairs -= 1;
      return {
        source: {
          tenantId: input.tenantId,
          user: input.actorId,
          conversationId: input.conversationId,
          messageId: input.sourceMessageId,
          text,
          isCreatedByUser: true,
          isUserSubmitted: true,
          createdAt: new Date(sourceCreatedAt),
        },
        response: {
          tenantId: input.tenantId,
          user: input.actorId,
          conversationId: input.conversationId,
          messageId: input.responseMessageId,
          parentMessageId: input.sourceMessageId,
          isCreatedByUser: false,
          isUserSubmitted: false,
          createdAt: new Date(responseCreatedAt),
          content: [{ type: 'text', text: responseText }],
        },
      };
    },
  );

  const detail: MatterDetailSourceInput = {
    ...candidate('1'),
    origin: 'ai_inferred',
    sourceOccurredAt: sourceCreatedAt,
    sourceLocators: [locators[0]],
    timeline: locators.map((locator) => ({
      sourceOccurredAt: sourceCreatedAt,
      sourceLocators: [locator],
    })),
  };
  const projected = await projectMatterDetailSources(detail, {
    ...opts,
    authorizeSource,
    getMatterCaptureMessages,
  });

  expect(projected?.sourcePairsChecked).toBe(101);
  expect(getMatterCaptureMessages).toHaveBeenCalledTimes(101);
  expect(peakPairs).toBe(8);
  expect(projected?.detail.timeline[0].sourceEvidence).toEqual([
    { status: 'available', sourceText: text, conversationTarget: expect.any(Object) },
  ]);
  expect(projected?.detail.timeline[100]).toMatchObject({
    sourceOccurredAt: sourceCreatedAt,
    sourceEvidence: [{ status: 'available', sourceText: text }],
  });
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

test('searches the projected list and sorts by date, number, importance, and name', () => {
  const projected = [
    {
      item: {
        id: candidate('1').id,
        displayNumber: 'M-000015',
        title: 'Vendor partnership',
        status: 'open' as const,
        version: 1,
        createdAt: '2026-12-01T10:00:00.000Z',
        importanceScore: 5,
      },
      intentSummary: 'Vendor partnership',
      metaScore: 4,
      importanceScore: 5,
    },
    {
      item: {
        id: candidate('2').id,
        displayNumber: 'M-000009',
        title: 'Invoice review',
        status: 'open' as const,
        version: 1,
        createdAt: '2026-12-03T10:00:00.000Z',
        importanceScore: 2,
      },
      intentSummary: 'Invoice review',
      metaScore: 4,
      importanceScore: 2,
    },
    {
      item: {
        id: candidate('3').id,
        displayNumber: 'M-000010',
        title: 'Printer fault',
        status: 'open' as const,
        version: 1,
        createdAt: '2026-12-02T10:00:00.000Z',
        importanceScore: 3,
      },
      intentSummary: 'Printer fault',
      metaScore: 4,
      importanceScore: 3,
    },
  ];
  const query = (
    searchBy: 'number' | 'name' | 'importance',
    search = '',
    sortBy: 'date' | 'number' | 'importance' | 'name' = 'date',
  ) => paginateMatterItems([], projected, undefined, 50, { searchBy, search, sortBy });

  expect(query('name').items.map(({ title }) => title)).toEqual([
    'Invoice review',
    'Printer fault',
    'Vendor partnership',
  ]);
  expect(query('number', '0010').items.map(({ displayNumber }) => displayNumber)).toEqual([
    'M-000010',
  ]);
  expect(query('name', 'printer').items.map(({ displayNumber }) => displayNumber)).toEqual([
    'M-000010',
  ]);
  expect(query('importance', '5').items.map(({ displayNumber }) => displayNumber)).toEqual([
    'M-000015',
  ]);
  expect(query('name', '', 'number').items.map(({ displayNumber }) => displayNumber)).toEqual([
    'M-000009',
    'M-000010',
    'M-000015',
  ]);
  expect(query('name', '', 'name').items.map(({ title }) => title)).toEqual([
    'Invoice review',
    'Printer fault',
    'Vendor partnership',
  ]);
  expect(query('name', '', 'importance').items.map(({ displayNumber }) => displayNumber)).toEqual([
    'M-000015',
    'M-000010',
    'M-000009',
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
