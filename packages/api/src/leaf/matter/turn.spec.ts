import { MatterAdmissionError } from './host';
import { admitMatterTurn } from './turn';

const base = {
  conversationId: 'c',
  sourceMessageId: 'm',
  responseMessageId: 'r',
  isRegenerate: false,
  isContinued: false,
  editedContent: null,
  isCompaction: false,
  isAgentTrigger: false,
};
const observation = {
  kind: 'intent' as const,
  title: 'Seek a business partnership',
  intentSummary: 'Explore potential partnership opportunities',
  metaScore: 4,
  importanceScore: 3,
  boundary: 'continue' as const,
};

function setup(
  overrides: {
    body?: Record<string, unknown>;
    locals?: Record<string, unknown>;
  } = {},
) {
  const admit = jest.fn().mockResolvedValue({ pendingId: 'p' });
  const finish = jest.fn().mockResolvedValue(undefined);
  const recover = jest.fn().mockResolvedValue({ pending: false });
  const host = { admit, finish, recover, prove: jest.fn() };
  const req = { body: { matterCaptureTarget: 'personal', ...overrides.body } };
  const res: { locals: Record<string, unknown> } = {
    locals: {
      leafMatterCaptureHost: host,
      leafMatterCapturePolicy: { minimumScore: 3, segmentIdleTimeoutHours: 24 },
      leafMatterCaptureSourceAllowed: true,
      ...overrides.locals,
    },
  };
  return { admit, finish, recover, host, req, res };
}

it('admits one eligible observation from the assistant completion without a Matter tool call', async () => {
  const fixture = setup();
  const turn = await admitMatterTurn({
    ...base,
    req: fixture.req as never,
    res: fixture.res as never,
    report: jest.fn(),
  });
  (fixture.res.locals.leafMatterObservationSink as (value: unknown) => void)(observation);
  await turn.start(true, { messageId: 'r' });
  expect(fixture.admit).toHaveBeenCalledTimes(1);
  expect(fixture.admit).toHaveBeenCalledWith(
    fixture.req,
    expect.objectContaining({ target: 'personal', observations: [observation] }),
  );
  expect(fixture.finish).toHaveBeenCalledWith(fixture.req, { pendingId: 'p' });
  await turn.recover();
  expect(fixture.recover).toHaveBeenCalledWith(fixture.req, 'c', 'p');
  expect(turn.status()).toBe('complete');
});

it('admits multiple distinct observations from one user response in a single pending batch', async () => {
  const fixture = setup();
  const turn = await admitMatterTurn({
    ...base,
    req: fixture.req as never,
    res: fixture.res as never,
    report: jest.fn(),
  });
  const sink = fixture.res.locals.leafMatterObservationSink as (value: unknown) => void;
  sink(observation);
  sink({
    ...observation,
    title: 'Resolve a billing complaint',
    intentSummary: 'Resolve a disputed duplicate charge',
    metaScore: 4,
  });
  await turn.start(true, { messageId: 'r' });

  expect(fixture.admit).toHaveBeenCalledTimes(1);
  expect(fixture.admit).toHaveBeenCalledWith(
    fixture.req,
    expect.objectContaining({
      observations: [
        observation,
        expect.objectContaining({
          title: 'Resolve a billing complaint',
          intentSummary: 'Resolve a disputed duplicate charge',
        }),
      ],
    }),
  );
  expect(fixture.finish).toHaveBeenCalledTimes(1);
});

it('collects every observation returned by final-response parsing and deduplicates streamed copies', async () => {
  const fixture = setup();
  const turn = await admitMatterTurn({
    ...base,
    req: fixture.req as never,
    res: fixture.res as never,
    report: jest.fn(),
  });
  const second = {
    ...observation,
    title: 'Resolve a billing complaint',
    intentSummary: 'Resolve a disputed duplicate charge',
  };
  const sink = fixture.res.locals.leafMatterObservationSink as (value: unknown) => void;
  sink(observation);
  turn.observe([observation, second]);
  await turn.start(true, { messageId: 'r' });

  expect(fixture.admit).toHaveBeenCalledWith(
    fixture.req,
    expect.objectContaining({ observations: [observation, second] }),
  );
});

it('does not admit greetings, weak observations, or disallowed agent-source turns', async () => {
  for (const { body, locals, metaScore, turnOverrides } of [
    { body: {}, locals: {}, metaScore: undefined, turnOverrides: {} },
    { body: {}, locals: {}, metaScore: 2, turnOverrides: {} },
    {
      body: {},
      locals: { leafMatterCaptureSourceAllowed: false },
      metaScore: 4,
      turnOverrides: {},
    },
    { body: {}, locals: {}, metaScore: 4, turnOverrides: { isAgentTrigger: true } },
  ]) {
    const fixture = setup({ body, locals });
    const turn = await admitMatterTurn({
      ...base,
      ...turnOverrides,
      req: fixture.req as never,
      res: fixture.res as never,
      report: jest.fn(),
    });
    if (
      metaScore !== undefined &&
      typeof fixture.res.locals.leafMatterObservationSink === 'function'
    )
      (fixture.res.locals.leafMatterObservationSink as (value: unknown) => void)({
        ...observation,
        metaScore,
      });
    await turn.start(true, { messageId: 'r' });
    expect(fixture.admit).not.toHaveBeenCalled();
    expect(fixture.finish).not.toHaveBeenCalled();
  }
});

it('records explicit no_intent without creating a pending Matter or calling the host', async () => {
  const fixture = setup();
  const turn = await admitMatterTurn({
    ...base,
    req: fixture.req as never,
    res: fixture.res as never,
    report: jest.fn(),
  });
  (fixture.res.locals.leafMatterObservationSink as (value: unknown) => void)({
    kind: 'no_intent',
    metaScore: 1,
    importanceScore: 1,
  });
  await turn.start(true, { messageId: 'r' });
  expect(fixture.admit).not.toHaveBeenCalled();
  expect(fixture.finish).not.toHaveBeenCalled();
  expect(turn.status()).toBeUndefined();
});

it.each([
  [2, 3, false],
  [3, 3, true],
  [3, 4, false],
  [4, 4, true],
  [5, 5, true],
])(
  'applies the configured score threshold: score %i, minimum %i, admitted %s',
  async (score, minimumScore, admitted) => {
    const fixture = setup({
      locals: {
        leafMatterCapturePolicy: { minimumScore, segmentIdleTimeoutHours: 24 },
      },
    });
    const turn = await admitMatterTurn({
      ...base,
      req: fixture.req as never,
      res: fixture.res as never,
      report: jest.fn(),
    });
    (fixture.res.locals.leafMatterObservationSink as (value: unknown) => void)({
      ...observation,
      metaScore: score,
    });
    await turn.start(true, { messageId: 'r' });
    expect(fixture.admit).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect(fixture.finish).toHaveBeenCalledTimes(admitted ? 1 : 0);
  },
);

it('uses a valid per-user Matter score preference instead of the deployment default', async () => {
  const fixture = setup();
  (fixture.req as { user?: unknown }).user = {
    personalization: { matterObservationMinimumScore: 5 },
  };
  const turn = await admitMatterTurn({
    ...base,
    req: fixture.req as never,
    res: fixture.res as never,
    report: jest.fn(),
  });
  (fixture.res.locals.leafMatterObservationSink as (value: unknown) => void)({
    ...observation,
    metaScore: 4,
  });
  await turn.start(true, { messageId: 'r' });
  expect(fixture.admit).not.toHaveBeenCalled();

  const next = setup();
  (next.req as { user?: unknown }).user = {
    personalization: { matterObservationMinimumScore: 4 },
  };
  const admitted = await admitMatterTurn({
    ...base,
    req: next.req as never,
    res: next.res as never,
    report: jest.fn(),
  });
  (next.res.locals.leafMatterObservationSink as (value: unknown) => void)(observation);
  await admitted.start(true, { messageId: 'r' });
  expect(next.admit).toHaveBeenCalledTimes(1);
});

it('does not admit regenerated or mismatched response turns', async () => {
  const fixture = setup();
  const turn = await admitMatterTurn({
    ...base,
    isRegenerate: true,
    req: fixture.req as never,
    res: fixture.res as never,
    report: jest.fn(),
  });
  await turn.start(true, { messageId: 'r' });
  expect(fixture.admit).not.toHaveBeenCalled();

  const second = setup();
  const report = jest.fn();
  const eligible = await admitMatterTurn({
    ...base,
    req: second.req as never,
    res: second.res as never,
    report,
  });
  (second.res.locals.leafMatterObservationSink as (value: unknown) => void)(observation);
  await eligible.start(true, { messageId: 'other' });
  expect(second.admit).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith('MATTER_CAPTURE_SOURCE_MISMATCH');
});

it('reports a safe admission reason while keeping the user-facing status unavailable', async () => {
  const fixture = setup();
  fixture.admit.mockRejectedValue(new MatterAdmissionError('PROJECT_CONTEXT_CHANGED'));
  const report = jest.fn();
  const turn = await admitMatterTurn({
    ...base,
    req: fixture.req as never,
    res: fixture.res as never,
    report,
  });
  (fixture.res.locals.leafMatterObservationSink as (value: unknown) => void)(observation);
  await turn.start(true, { messageId: 'r' });
  expect(turn.status()).toBe('unavailable');
  expect(report).toHaveBeenCalledWith('MATTER_CAPTURE_ADMISSION_PROJECT_CONTEXT_CHANGED');
});
