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

it('records the chosen target before the model and reports pending while delivery runs', async () => {
  const admit = jest.fn().mockResolvedValue({ pendingId: 'p' });
  const finish = jest.fn().mockReturnValue(new Promise(() => {}));
  const prove = jest.fn().mockResolvedValue(undefined);
  const host = { admit, finish, recover: jest.fn(), prove };
  const res: {
    locals: {
      leafMatterCaptureHost: typeof host;
      leafMatterSignalProof?: (issues: [], callId: string) => Promise<void>;
    };
  } = { locals: { leafMatterCaptureHost: host } };
  const turn = await admitMatterTurn({
    ...base,
    req: { body: { matterCaptureTarget: 'personal' } } as never,
    res: res as never,
    report: jest.fn(),
  });
  expect(admit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ target: 'personal' }),
  );
  if (!res.locals.leafMatterSignalProof) throw new Error('Missing proof callback');
  await res.locals.leafMatterSignalProof([], 'call');
  expect(prove).toHaveBeenCalledWith(expect.anything(), { pendingId: 'p' }, [], 'call');
  turn.start(true, {
    content: [
      {
        type: 'tool_call',
        tool_call: {
          id: 'call',
          name: 'leaf_report_matter_intents',
          args: '{"issues":[]}',
          output: 'MATTER_INTENT_SIGNAL_RECORDED',
        },
      },
    ],
  });
  expect(finish).toHaveBeenCalledTimes(1);
  expect(turn.status()).toBe('pending');
  expect(turn.captureId()).toBe('p');
});

it('does not record regenerated turns and exposes admission failure', async () => {
  const report = jest.fn();
  const req = { body: { matterCaptureTarget: 'project' } } as never;
  const res = { locals: {} } as never;
  const skipped = await admitMatterTurn({ ...base, isRegenerate: true, req, res, report });
  expect(skipped.status()).toBeUndefined();
  const failed = await admitMatterTurn({ ...base, req, res, report });
  expect(failed.status()).toBe('unavailable');
  expect(failed.captureId()).toBeUndefined();
  expect(report).toHaveBeenCalledWith('MATTER_CAPTURE_ADMISSION_UNAVAILABLE');
});
