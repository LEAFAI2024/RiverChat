import { createMatterCaptureRuntime } from './capture';

const owner = { tenantId: 't', riverUserId: 'u', leafUserId: 'l', sessionId: 's' };
const record = {
  pendingId: 'p',
  tenantId: 't',
  actorId: 'u',
  conversationId: 'c',
  sourceMessageId: 'm',
  responseMessageId: 'r',
  sourceInstance: 'pms',
  sourceProjectId: '764',
  target: 'personal' as const,
  state: 'awaiting' as const,
};
const rows = {
  source: {
    tenantId: 't',
    user: 'u',
    conversationId: 'c',
    messageId: 'm',
    isCreatedByUser: true,
    text: 'Real text',
  },
  response: {
    tenantId: 't',
    user: 'u',
    conversationId: 'c',
    messageId: 'r',
    parentMessageId: 'm',
    isCreatedByUser: false,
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
  },
};

it('reauthorizes and rereads the saved source before delivery and completes only on receipt', async () => {
  const authorize = jest.fn().mockResolvedValue({ owner, scope: { type: 'personal', id: 'u' } });
  const readRows = jest.fn().mockResolvedValue(rows);
  const markReady = jest.fn().mockResolvedValue(undefined);
  const complete = jest.fn().mockResolvedValue(undefined);
  const call = jest.fn().mockResolvedValue({ status: 200, body: { matterIds: [] } });
  const run = createMatterCaptureRuntime({ authorize, readRows, markReady, complete, call });
  await run({} as never, record);
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(readRows).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledTimes(1);
});

it('does not deliver a changed source or complete a failed service call', async () => {
  const authorize = jest.fn().mockResolvedValue({ owner, scope: { type: 'personal', id: 'u' } });
  const readRows = jest
    .fn()
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce({ ...rows, source: { ...rows.source, text: 'Changed' } });
  const markReady = jest.fn().mockResolvedValue(undefined);
  const complete = jest.fn().mockResolvedValue(undefined);
  const call = jest.fn();
  const run = createMatterCaptureRuntime({ authorize, readRows, markReady, complete, call });
  await expect(run({} as never, record)).rejects.toThrow('MATTER_SOURCE_CHANGED');
  expect(call).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

it.each([
  { status: 503, body: { matterIds: [] } },
  { status: 200, body: {} },
  { status: 200, body: { matterIds: ['not-a-uuid'] } },
  { status: 200, body: { matterIds: ['00000000-0000-4000-8000-000000000001'] } },
])(
  'does not complete without a valid receipt matching the verified issue count',
  async (receipt) => {
    const authorize = jest.fn().mockResolvedValue({ owner, scope: { type: 'personal', id: 'u' } });
    const complete = jest.fn();
    const run = createMatterCaptureRuntime({
      authorize,
      readRows: jest.fn().mockResolvedValue(rows),
      markReady: jest.fn(),
      complete,
      call: jest.fn().mockResolvedValue(receipt),
    });
    await expect(run({} as never, record)).rejects.toThrow();
    expect(complete).not.toHaveBeenCalled();
  },
);
