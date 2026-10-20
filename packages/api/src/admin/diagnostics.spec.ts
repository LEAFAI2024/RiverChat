import type { Response } from 'express';
import { createAdminContextHandler } from './diagnostics';

function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res as typeof res & Response;
}

it('returns a successful empty lookup and rejects owner overrides before querying storage', async () => {
  const read = jest.fn().mockResolvedValue([]);
  const handler = createAdminContextHandler({ getContextSnapshots: read });
  const empty = response();
  await handler({ query: {} }, empty);
  expect(empty.json).toHaveBeenCalledWith({ snapshots: [] });
  read.mockClear();
  const invalid = response();
  await handler({ query: { userId: 'another-user' } }, invalid);
  expect(invalid.status).toHaveBeenCalledWith(400);
  expect(read).not.toHaveBeenCalled();
});

it('reports operational failure without exposing the private exception', async () => {
  const handler = createAdminContextHandler({
    getContextSnapshots: async () => {
      throw new Error('credential=private-value');
    },
  });
  const res = response();
  await handler({ query: { conversationId: 'conversation-1' } }, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({
    error: 'CONTEXT_DIAGNOSTICS_READ_FAILED',
  });
});

it.each(['', 'a'.repeat(129), '../private', 'conversation id', ['conversation-1'], { id: 'x' }])(
  'rejects malformed conversation filters before querying storage: %p',
  async (conversationId) => {
    const read = jest.fn();
    const handler = createAdminContextHandler({ getContextSnapshots: read });
    const res = response();
    await handler({ query: { conversationId } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(read).not.toHaveBeenCalled();
  },
);

it('accepts the exact 128-character conversation boundary', async () => {
  const read = jest.fn().mockResolvedValue([]);
  const res = response();
  const conversationId = 'a'.repeat(128);
  await createAdminContextHandler({ getContextSnapshots: read })(
    { query: { conversationId } },
    res,
  );
  expect(read).toHaveBeenCalledWith(conversationId);
  expect(res.json).toHaveBeenCalledWith({ snapshots: [] });
});
