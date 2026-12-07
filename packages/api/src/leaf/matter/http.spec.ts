import { z } from 'zod';
import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { matterSourceEvidenceSchema } from 'librechat-data-provider';
import type { MatterDetailSourceInput } from './candidates';
import type { MatterClientCall } from './client';
import { projectMatterCandidates } from './candidates';
import { FoundationError } from '../foundation/types';
import { createMatterReadRouter } from './http';

const owner = { tenantId: 't', riverUserId: 'u', leafUserId: 'l', sessionId: 's' };
const scope = { type: 'personal' as const, id: 'u' };
const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';

// Exact evidence contract from 47c3d247, matter.ts blob c6310c0ff131a7be3e6de935d174d75d4229b3a8.
const sourceInstanceSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\x20-\x7e]+$/u)
  .refine((value) => value.trim() === value);
const legacyEvidenceSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('available'),
      sourceText: z.string(),
      conversationTarget: z
        .object({
          kind: z.literal('riverchat_conversation'),
          conversationId: sourceInstanceSchema,
          sourceMessageId: sourceInstanceSchema,
          responseMessageId: sourceInstanceSchema,
        })
        .strict(),
    })
    .strict(),
  z.object({ status: z.literal('unavailable') }).strict(),
]);

const legacyEvidence = {
  status: 'available' as const,
  sourceText: 'verified source',
  conversationTarget: {
    kind: 'riverchat_conversation' as const,
    conversationId: 'conversation',
    sourceMessageId: 'message',
    responseMessageId: 'response',
  },
};
const author = { kind: 'user' as const, displayName: 'Verified Actor' };
const mixedVersionDetail = {
  id: first,
  title: 'Matter',
  status: 'open' as const,
  version: 1,
  origin: 'ai' as const,
  summary: null,
  intentSummary: 'Verified summary',
  sourceRef: null,
  timeline: [
    {
      id: second,
      type: 'observation_recorded' as const,
      sequence: 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      sourceEvidence: [legacyEvidence],
    },
  ],
};

it('reproduces the exact 47c strict evidence parser rejecting an unsolicited author field', () => {
  expect(legacyEvidenceSchema.safeParse(legacyEvidence).success).toBe(true);
  expect(legacyEvidenceSchema.safeParse({ ...legacyEvidence, author }).success).toBe(false);
});

it.each([
  { client: 'old', server: 'old' },
  { client: 'old', server: 'new' },
  { client: 'new', server: 'old' },
  { client: 'new', server: 'new' },
])('keeps $client client compatible with $server server', async ({ client, server }) => {
  const app = express();
  const authorize = jest.fn(async () => {});
  if (server === 'old') {
    app.get('/personal/:matterId', (_req, res) => {
      res.json({ scope: { type: 'personal' }, item: mixedVersionDetail });
    });
  } else {
    app.use(
      createMatterReadRouter({
        requireAuth: (_req, _res, next) => next(),
        authorize,
        resolve: async () => ({ owner, scope }),
        call: async () => ({ status: 200, body: mixedVersionDetail }),
        projectCandidateDetail: async () => ({
          detail: {
            ...mixedVersionDetail,
            timeline: [
              {
                ...mixedVersionDetail.timeline[0],
                sourceEvidence: [{ ...legacyEvidence, author }],
              },
            ],
          },
          sourcePairsChecked: 1,
        }),
      }),
    );
  }
  const pending = request(app).get(`/personal/${first}`);
  if (client === 'new') pending.set('X-Matter-Source-Projection', 'author-v1');
  const response = await pending.expect(200);
  const evidence = response.body.item.timeline[0].sourceEvidence[0];
  expect(
    (client === 'old' ? legacyEvidenceSchema : matterSourceEvidenceSchema).safeParse(evidence)
      .success,
  ).toBe(true);
  if (client === 'new' && server === 'new') expect(evidence.author).toEqual(author);
  else expect(evidence).not.toHaveProperty('author');
  if (server === 'new') expect(authorize).toHaveBeenCalledTimes(2);
});

it.each([undefined, 'author-v1', 'future-version'])(
  'does not invent an author or bypass denied access for projection %s',
  async (projection) => {
    const app = express();
    let denied = false;
    app.use(
      createMatterReadRouter({
        requireAuth: (_req, _res, next) => next(),
        authorize: async () => {
          if (denied) throw new FoundationError('MATTER_SOURCE_ACCESS_DENIED');
        },
        resolve: async () => ({ owner, scope }),
        call: async () => ({ status: 200, body: mixedVersionDetail }),
        projectCandidateDetail: async () => ({ detail: mixedVersionDetail, sourcePairsChecked: 1 }),
      }),
    );
    const read = () => {
      const pending = request(app).get(`/personal/${first}`);
      return projection ? pending.set('X-Matter-Source-Projection', projection) : pending;
    };
    const response = await read().expect(200);
    expect(response.body.item.timeline[0].sourceEvidence[0]).not.toHaveProperty('author');
    denied = true;
    const rejected = await read().expect(403);
    expect(rejected.body).toEqual({ error_code: 'MATTER_SOURCE_ACCESS_DENIED' });
  },
);

it('searches authorized AI items without draining a large manual list and rechecks access', async () => {
  const authorize = jest.fn(async () => {});
  const call = jest.fn(async (input: MatterClientCall) => ({
    status: 200,
    body:
      input.method === 'GET' && input.cursor
        ? {
            items: [{ id: second, title: 'Manual', status: 'open', version: 1 }],
            nextCursor: null,
            total: 2,
            open: 2,
          }
        : {
            items: [{ id: first, title: 'Other', status: 'open', version: 1 }],
            nextCursor: second,
            total: 1001,
            open: 1001,
          },
  }));
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize,
      resolve: async () => ({ owner, scope }),
      call,
      projectCandidates: async () => [
        {
          item: {
            id: '00000000-0000-4000-8000-000000000003',
            title: 'Target',
            status: 'open',
            version: 1,
          },
          intentSummary: 'Fixture',
          metaScore: 4,
          importanceScore: 3,
        },
      ],
    }),
  );
  const response = await request(app)
    .get('/personal?searchBy=name&search=Target&sortBy=name')
    .expect(200);
  expect(response.body.items.map((item: { title: string }) => item.title)).toEqual(['Target']);
  expect(call).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledTimes(2);
});

it('projects and counts only AI matters whose source remains authorized', async () => {
  const source = {
    sourceInstance: 'pms',
    conversationId: 'c',
    messageId: 'm',
    revision: createHash('sha256').update('source').digest('hex'),
  };
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({ status: 200, body: { items: [], nextCursor: null, total: 0, open: 0 } }),
      projectCandidates: async () =>
        projectMatterCandidates(
          [
            {
              id: first,
              title: 'Allowed',
              status: 'open',
              version: 1,
              intentSummary: 'Follow up',
              metaScore: 4,
              importanceScore: 5,
              sources: [source],
            },
            {
              id: second,
              title: 'Denied',
              status: 'open',
              version: 1,
              intentSummary: 'Private',
              metaScore: 4,
              importanceScore: 2,
              sources: [{ ...source, conversationId: 'denied' }],
            },
          ],
          {
            tenantId: 't',
            actorId: 'u',
            sourceInstance: 'pms',
            authorizeSource: async (id) => (id === 'c' ? 'allowed' : 'denied'),
            getMatterSource: async () => ({
              tenantId: 't',
              user: 'u',
              conversationId: 'c',
              messageId: 'm',
              isCreatedByUser: true,
              text: 'source',
            }),
          },
        ),
    }),
  );
  const response = await request(app).get('/personal').expect(200);
  expect(response.body.total).toBe(1);
  expect(response.body.open).toBe(1);
  expect(response.body.items.map((item: { title: string }) => item.title)).toEqual(['Allowed']);
  expect(JSON.stringify(response.body)).not.toContain('Denied');
});

it('returns an AI origin only for an authorized projected detail', async () => {
  const app = express();
  const item = { id: first, title: 'Allowed', status: 'open' as const, version: 1 };
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({ status: 404, body: {} }),
      projectCandidates: async () => [
        { item, intentSummary: 'Follow up', metaScore: 4, importanceScore: 3 },
      ],
    }),
  );
  const response = await request(app).get(`/personal/${first}`).expect(200);
  expect(response.body.item).toMatchObject({ origin: 'ai', intentSummary: 'Follow up' });
  expect(response.body.item).not.toHaveProperty('source');
});

it('reads an AI detail by stored matter id and rechecks only that detail source pair', async () => {
  const locator = {
    kind: 'riverchat_message',
    sourceInstance: 'pms',
    conversationId: 'conversation-1',
    messageId: 'source-1',
    responseMessageId: 'response-1',
    sourceCreatedAt: '2026-11-25T00:00:00.000Z',
    responseCreatedAt: '2026-11-25T00:01:00.000Z',
    revision: 'a'.repeat(64),
    responseRevision: 'b'.repeat(64),
    segmentKey: 'segment-1',
  };
  const centerDetail = {
    id: first,
    displayNumber: 'M-000001',
    title: 'Stored matter',
    status: 'open' as const,
    version: 1,
    createdAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:01:00.000Z',
    origin: 'ai_inferred' as const,
    summary: null,
    intentSummary: 'Follow up',
    sourceRef: null,
    sourceLocators: [locator],
    timeline: [
      {
        id: second,
        type: 'observation_recorded' as const,
        sequence: 1,
        occurredAt: '2026-11-25T00:01:00.000Z',
        intentSummary: 'Follow up',
        metaScore: 4,
        importanceScore: 3,
        sourceKinds: ['riverchat_message'],
        sourceOccurredAt: locator.sourceCreatedAt,
        sourceLocators: [locator],
      },
    ],
  };
  const projectCandidates = jest.fn(async () => []);
  const projectCandidateDetail = jest.fn(
    async (_req, _context, detail: MatterDetailSourceInput) => ({
      detail: {
        ...detail,
        timeline: detail.timeline.map((event) => ({
          ...event,
          sourceEvidence: [
            {
              status: 'available' as const,
              sourceText: 'authorized source text',
              conversationTarget: {
                kind: 'riverchat_conversation' as const,
                conversationId: locator.conversationId,
                sourceMessageId: locator.messageId,
                responseMessageId: locator.responseMessageId,
              },
            },
          ],
        })),
      },
      sourcePairsChecked: 1,
    }),
  );
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async (input) =>
        input.method === 'GET' && input.matterId
          ? { status: 200, body: centerDetail }
          : { status: 200, body: { items: [], total: 0, open: 0, nextCursor: null } },
      projectCandidates,
      projectCandidateDetail,
    }),
  );
  const response = await request(app).get(`/personal/${first}`).expect(200);
  expect(response.body.item.origin).toBe('ai');
  expect(response.body.item.createdAt).toBe(centerDetail.createdAt);
  expect(response.body.item.updatedAt).toBe(centerDetail.updatedAt);
  expect(response.body.item.timeline[0].sourceEvidence[0].sourceText).toBe(
    'authorized source text',
  );
  expect(response.headers['server-timing']).toContain('matter_center;dur=');
  expect(response.headers['server-timing']).toContain('matter_source;dur=');
  expect(response.headers['server-timing']).toContain('matter_source_fence;dur=');
  expect(projectCandidates).not.toHaveBeenCalled();
  expect(projectCandidateDetail).toHaveBeenCalledTimes(2);
});

it('returns not found when the persisted detail source ACL is denied', async () => {
  const projectCandidates = jest.fn(async () => []);
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({
        status: 200,
        body: {
          id: first,
          title: 'Private matter',
          status: 'open',
          version: 1,
          origin: 'ai_inferred',
          summary: null,
          intentSummary: 'Private',
          sourceRef: null,
          timeline: [],
        },
      }),
      projectCandidates,
      projectCandidateDetail: async () => null,
    }),
  );
  const response = await request(app).get(`/personal/${first}`).expect(404);
  expect(JSON.stringify(response.body)).not.toContain('Private matter');
  expect(response.headers['server-timing']).toContain('matter_source;dur=');
  expect(projectCandidates).not.toHaveBeenCalled();
});

it('maps a fresh source ACL revocation to a safe access-denied response', async () => {
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({
        status: 200,
        body: {
          id: first,
          title: 'Private matter',
          status: 'open',
          version: 1,
          origin: 'ai_inferred',
          summary: null,
          intentSummary: 'Private',
          sourceRef: null,
          timeline: [],
        },
      }),
      projectCandidates: async () => [],
      projectCandidateDetail: async () => {
        throw new FoundationError('MATTER_SOURCE_ACCESS_DENIED');
      },
    }),
  );

  const response = await request(app).get(`/personal/${first}`).expect(403);

  expect(response.body).toEqual({ error_code: 'MATTER_SOURCE_ACCESS_DENIED' });
  expect(JSON.stringify(response.body)).not.toContain('Private matter');
});

it('reads a scored observation timeline from the Matter service detail', async () => {
  const observed = {
    id: first,
    type: 'observation_recorded' as const,
    sequence: 1,
    occurredAt: '2026-11-27T06:52:03.000Z',
    intentSummary: 'Explore potential partnership opportunities',
    metaScore: 4,
    importanceScore: 5,
    sourceKinds: ['riverchat_message', 'riverchat_message'],
  };
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      projectCandidates: async () => [
        {
          item: {
            id: first,
            displayNumber: 'M-000001',
            title: 'Seek a business partnership',
            status: 'open',
            version: 1,
          },
          intentSummary: observed.intentSummary,
          metaScore: 4,
          importanceScore: 5,
        },
      ],
      call: async () => ({
        status: 200,
        body: {
          id: first,
          displayNumber: 'M-000001',
          title: 'Seek a business partnership',
          status: 'open',
          version: 1,
          origin: 'ai_inferred',
          summary: null,
          intentSummary: observed.intentSummary,
          sourceRef: null,
          timeline: [observed],
        },
      }),
    }),
  );
  const response = await request(app).get(`/personal/${first}`).expect(200);
  expect(response.body.item).toMatchObject({
    origin: 'ai',
    intentSummary: observed.intentSummary,
    timeline: [observed],
  });
});

it('does not expose an AI detail unless its source passed projection', async () => {
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({
        status: 200,
        body: {
          id: first,
          title: 'Private',
          status: 'open',
          version: 1,
          origin: 'ai_inferred',
          summary: null,
          intentSummary: 'Private',
          sourceRef: null,
          timeline: [],
        },
      }),
      projectCandidates: async () => [],
    }),
  );
  const response = await request(app).get(`/personal/${first}`).expect(404);
  expect(JSON.stringify(response.body)).not.toContain('Private');
});

it('projects the Matter list once after reauthorization and verifies source pairs afterward', async () => {
  const app = express();
  const calls: string[] = [];
  const sourcePair = {
    sourceInstance: 'source-instance',
    conversationId: 'source-conversation',
    messageId: 'source-message',
    revision: 'a'.repeat(64),
  };
  const item = {
    id: first,
    title: 'Authorized candidate',
    status: 'open' as const,
    version: 1,
  };
  let sourceFenceCalls = 0;
  const projectCandidateList = jest.fn(async () => {
    calls.push('projectCandidateList');
    return {
      candidates: [{ item, intentSummary: 'Authorized summary', metaScore: 4, importanceScore: 3 }],
      sourcePairs: [sourcePair],
    };
  });
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {
        calls.push('authorize');
      },
      resolve: async () => {
        calls.push('resolve');
        return { owner, scope };
      },
      call: async () => {
        calls.push('center');
        return { status: 200, body: { items: [], total: 0, open: 0, nextCursor: null } };
      },
      projectCandidateList,
      verifyCandidateSources: async (_req, _context, sources) => {
        calls.push('verifyCandidateSources');
        sourceFenceCalls += 1;
        expect(sources).toEqual([sourcePair]);
        return true;
      },
    }),
  );
  const response = await request(app).get('/personal').expect(200);
  expect(response.body.items.map((candidate: { title: string }) => candidate.title)).toEqual([
    'Authorized candidate',
  ]);
  expect(projectCandidateList).toHaveBeenCalledTimes(1);
  expect(sourceFenceCalls).toBe(1);
  expect(calls).toEqual([
    'authorize',
    'resolve',
    'center',
    'resolve',
    'authorize',
    'projectCandidateList',
    'verifyCandidateSources',
    'resolve',
    'authorize',
  ]);
});

it('reports aggregate source-check durations without request identifiers', async () => {
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({ status: 200, body: { items: [], total: 0, open: 0, nextCursor: null } }),
      projectCandidateList: async (_req, _context, recordStageTiming) => {
        recordStageTiming?.('conversation_lookup', 2);
        recordStageTiming?.('conversation_lookup', 4);
        return { candidates: [], sourcePairs: [] };
      },
      verifyCandidateSources: async (_req, _context, _sources, recordStageTiming) => {
        recordStageTiming?.('message_lookup', 3);
        return true;
      },
    }),
  );

  const response = await request(app).get('/personal').expect(200);
  const timing = response.headers['server-timing'];
  expect(timing).toContain('matter_candidate_conversation_lookup;dur=6.0;desc="count:2;max:4.0"');
  expect(timing).toMatch(/matter_fence_message_lookup;dur=3\.0;desc="count:1;max:3\.0"/);
  expect(timing).not.toContain('conversationId');
  expect(timing).not.toContain('messageId');
});

it('does not return list candidates when an end-of-projection source fence detects a change', async () => {
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({ status: 200, body: { items: [], total: 0, open: 0, nextCursor: null } }),
      projectCandidateList: async () => ({
        candidates: [
          {
            item: {
              id: first,
              title: 'Stale source-derived title',
              status: 'open' as const,
              version: 1,
            },
            intentSummary: 'Stale source-derived summary',
            metaScore: 4,
            importanceScore: null,
          },
        ],
        sourcePairs: [
          {
            sourceInstance: 'source-instance',
            conversationId: 'source-conversation',
            messageId: 'source-message',
            revision: 'a'.repeat(64),
          },
        ],
      }),
      verifyCandidateSources: async () => false,
    }),
  );

  const response = await request(app).get('/personal').expect(409);

  expect(response.body).toEqual({ error_code: 'MATTER_SOURCE_ACCESS_CHANGED' });
  expect(JSON.stringify(response.body)).not.toContain('Stale source-derived');
});

it('passes through a service-assigned number for manual list and detail', async () => {
  const item = {
    id: first,
    displayNumber: 'M-000001',
    title: 'Manual',
    status: 'open',
    version: 1,
  };
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async (input) =>
        input.method === 'GET' && input.matterId
          ? {
              status: 200,
              body: { ...item, summary: null, intentSummary: null, sourceRef: null, timeline: [] },
            }
          : { status: 200, body: { items: [item], total: 1, open: 1, nextCursor: null } },
    }),
  );
  expect((await request(app).get('/personal').expect(200)).body.items[0].displayNumber).toBe(
    'M-000001',
  );
  expect((await request(app).get(`/personal/${first}`).expect(200)).body.item.displayNumber).toBe(
    'M-000001',
  );
});

it('accepts the Center source-locator contract for list and detail reads', async () => {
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
  const item = {
    id: first,
    displayNumber: 'M-000001',
    createdAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:01:00.000Z',
    importanceScore: 3,
    sourceOccurredAt: historyLocator.occurredAt,
    sourceLocators: [historyLocator, chatLocator],
    title: 'Matter',
    status: 'open',
    version: 1,
  };
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async (input) =>
        input.method === 'GET' && input.matterId
          ? {
              status: 200,
              body: {
                ...item,
                origin: 'manual',
                summary: null,
                intentSummary: 'Follow up',
                sourceRef: null,
                timeline: [
                  {
                    id: first,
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
            }
          : {
              status: 200,
              body: { items: [item], total: 1, open: 1, nextCursor: null },
            },
    }),
  );

  const listResponse = await request(app).get('/personal').expect(200);
  expect(listResponse.body.items[0].sourceLocators).toEqual([historyLocator, chatLocator]);
  const detailResponse = await request(app).get(`/personal/${first}`).expect(200);
  expect(detailResponse.body.item.sourceLocators).toEqual([historyLocator, chatLocator]);
  expect(detailResponse.body.item.timeline[0].sourceLocators).toEqual([historyLocator]);
});
