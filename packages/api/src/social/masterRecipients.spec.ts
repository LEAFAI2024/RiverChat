import type { Request, Response } from 'express';
import { createSocialMasterRecipientsHandler } from './masterRecipients';

function setup() {
  const deps = {
    capture: jest.fn().mockResolvedValue(true),
    list: jest.fn().mockResolvedValue([{ agentId: 'staff', conversationId: 'staff-chat' }]),
    userId: jest.fn().mockReturnValue('user'),
    tenantId: jest.fn().mockReturnValue('tenant'),
    getConversation: jest
      .fn()
      .mockResolvedValue({ user: 'user', tenantId: 'tenant', agent_id: 'staff' }),
    reportFailure: jest.fn(),
  };
  const req = { params: { conversationId: 'master' } } as unknown as Request;
  const res = {
    setHeader: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as unknown as Response;
  return {
    deps,
    req,
    res,
    run: () => createSocialMasterRecipientsHandler(deps)(req, res, jest.fn()),
  };
}

it('returns only the bound, owned and matching Staff conversation', async () => {
  const t = setup();
  await t.run();
  expect(t.res.json).toHaveBeenCalledWith({ agents: [{ agentId: 'staff' }] });
});

it.each([{ user: 'other' }, { tenantId: 'other' }, { agent_id: 'other' }, { isArchived: true }])(
  'does not disclose an invalid binding: %j',
  async (change) => {
    const t = setup();
    t.deps.getConversation.mockResolvedValue({
      user: 'user',
      tenantId: 'tenant',
      agent_id: 'staff',
      ...change,
    });
    await t.run();
    expect(t.res.json).toHaveBeenCalledWith({ agents: [] });
  },
);

it('rejects a missing identity before looking up bindings', async () => {
  const t = setup();
  t.deps.userId.mockReturnValue(undefined);
  await t.run();
  expect(t.res.status).toHaveBeenCalledWith(403);
  expect(t.deps.list).not.toHaveBeenCalled();
});

it('does not return a successful list after an authorization lookup failure', async () => {
  const t = setup();
  t.deps.list.mockRejectedValue(new Error('sensitive'));
  await t.run();
  expect(t.res.status).toHaveBeenCalledWith(503);
  expect(t.res.json).toHaveBeenCalledWith({ error: 'SOCIAL_MASTER_UNAVAILABLE' });
});
