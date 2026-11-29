import { createMatterCaptureRuntime } from './capture';

const owner = { tenantId: 't', riverUserId: 'u', leafUserId: 'l', sessionId: 's' };
const scope = { type: 'personal' as const, id: 'u' };
const record = {
  pendingId: '00000000-0000-4000-8000-000000000011',
  tenantId: 't',
  actorId: 'u',
  conversationId: 'c',
  sourceMessageId: 'm',
  responseMessageId: 'r',
  sourceInstance: 'pms',
  sourceProjectId: '764',
  target: 'personal' as const,
  policy: { minimumScore: 3, segmentIdleTimeoutHours: 24 },
  observation: {
    kind: 'intent' as const,
    title: 'Seek a business partnership',
    intentSummary: 'Explore potential partnership opportunities',
    metaScore: 4,
    importanceScore: 5,
    boundary: 'continue' as const,
  },
  state: 'awaiting' as const,
};
const rows = {
  source: {
    tenantId: 't',
    user: 'u',
    conversationId: 'c',
    messageId: 'm',
    createdAt: new Date('2026-11-27T06:52:00.000Z'),
    isCreatedByUser: true,
    text: 'Please help me find potential business partners.',
  },
  response: {
    tenantId: 't',
    user: 'u',
    conversationId: 'c',
    messageId: 'r',
    parentMessageId: 'm',
    createdAt: new Date('2026-11-27T06:52:03.000Z'),
    isCreatedByUser: false,
    content: [{ type: 'text', text: 'I will help explore the opportunity.' }],
  },
};

function setup(overrides: { rows?: typeof rows; receipt?: unknown } = {}) {
  const authorize = jest.fn().mockResolvedValue({ owner, scope });
  const readRows = jest.fn().mockResolvedValue(overrides.rows ?? rows);
  const markReady = jest.fn().mockResolvedValue(undefined);
  const complete = jest.fn().mockResolvedValue(undefined);
  const call = jest.fn().mockResolvedValue(
    overrides.receipt ?? {
      status: 200,
      body: { matterIds: ['00000000-0000-4000-8000-000000000012'] },
    },
  );
  const run = createMatterCaptureRuntime({ authorize, readRows, markReady, complete, call });
  return { authorize, readRows, markReady, complete, call, run };
}

it('reauthorizes and rereads the saved user source before accepting exactly one Matter receipt', async () => {
  const fixture = setup();
  await fixture.run({} as never, record);
  expect(fixture.authorize).toHaveBeenCalledTimes(2);
  expect(fixture.readRows).toHaveBeenCalledTimes(2);
  expect(fixture.markReady).toHaveBeenCalledTimes(1);
  expect(fixture.call).toHaveBeenCalledTimes(1);
  expect(fixture.complete).toHaveBeenCalledTimes(1);
});

it('captures multiple observations from one response and retries a partial batch idempotently', async () => {
  const secondObservation = {
    ...record.observation,
    title: 'Resolve a billing complaint',
    intentSummary: 'Resolve a disputed duplicate charge',
  };
  const fixture = setup();
  fixture.call
    .mockResolvedValueOnce({
      status: 200,
      body: { matterIds: ['00000000-0000-4000-8000-000000000012'] },
    })
    .mockResolvedValueOnce({ status: 503, body: {} });
  const batch = {
    ...record,
    observations: [record.observation, secondObservation],
    observation: undefined,
  };

  await expect(fixture.run({} as never, batch)).rejects.toThrow('MATTER_CAPTURE_FAILED');
  expect(fixture.complete).not.toHaveBeenCalled();
  const firstAttemptKeys = fixture.call.mock.calls.map(
    ([args]) => args.body.observation.observationKey,
  );
  expect(new Set(firstAttemptKeys).size).toBe(2);

  fixture.call.mockReset().mockResolvedValue({
    status: 200,
    body: { matterIds: ['00000000-0000-4000-8000-000000000012'] },
  });
  await fixture.run({} as never, batch);

  expect(fixture.call).toHaveBeenCalledTimes(2);
  expect(fixture.call.mock.calls.map(([args]) => args.body.observation.observationKey)).toEqual(
    firstAttemptKeys,
  );
  expect(fixture.complete).toHaveBeenCalledTimes(1);
});

it('does not deliver a changed source or complete a failed service call', async () => {
  const fixture = setup();
  fixture.readRows
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce({ ...rows, source: { ...rows.source, text: 'Changed' } });
  fixture.call.mockClear();
  await expect(fixture.run({} as never, record)).rejects.toThrow('MATTER_SOURCE_CHANGED');
  expect(fixture.call).not.toHaveBeenCalled();
  expect(fixture.complete).not.toHaveBeenCalled();
});

it.each([
  { status: 503, body: { matterIds: ['00000000-0000-4000-8000-000000000012'] } },
  { status: 200, body: {} },
  { status: 200, body: { matterIds: [] } },
  { status: 200, body: { matterIds: ['not-a-uuid'] } },
  {
    status: 200,
    body: {
      matterIds: ['00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000013'],
    },
  },
])('keeps the capture incomplete without exactly one valid Matter receipt', async (receipt) => {
  const fixture = setup({ receipt });
  await expect(fixture.run({} as never, record)).rejects.toThrow('MATTER_CAPTURE_FAILED');
  expect(fixture.complete).not.toHaveBeenCalled();
});
