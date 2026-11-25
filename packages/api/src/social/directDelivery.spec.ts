import type { Request } from 'express';
import {
  createDirectChatDelivery,
  createDirectRecipientAuthorizer,
  getDirectReceiveFailureStage,
  isDirectSendNotSentError,
} from './directDelivery';

function setup() {
  let attempt: Parameters<
    Parameters<typeof createDirectChatDelivery>[0]['attempts']['begin']
  >[0] & { state: string; messageId?: string };
  const write = jest.fn().mockResolvedValue(undefined);
  const rawSend = jest.fn().mockResolvedValue({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
  const getJob = jest.fn().mockResolvedValue(undefined);
  const getMessages = jest.fn().mockResolvedValue([]);
  const verify = jest.fn().mockResolvedValue(true);
  const authorizeRecipient = jest.fn().mockResolvedValue(true);
  const resolve = jest.fn().mockResolvedValue({
    userId: 'actual-user',
    conversationId: 'original-staff-chat',
    sessionHash: 'hash',
  });
  const delivery = createDirectChatDelivery({
    tenantId: 'tenant-1',
    inOwnerScope: (_owner, _tenant, fn) => fn(),
    inIdentityScope: (_tenant, fn) => fn(),
    attempts: {
      begin: async (value) => {
        if (attempt?.route?.responseMessageId === value.route?.responseMessageId)
          return 'already-started';
        attempt = { ...value, state: 'sending' };
        return 'started';
      },
      markAccepted: async (value) => {
        attempt.state = 'accepted';
        attempt.messageId = value.messageId;
        return 'accepted';
      },
      findRoute: async (selector) =>
        attempt?.route?.responseMessageId === selector.responseMessageId ? attempt : null,
    },
    resolve,
    verify,
    send: rawSend,
    getPeer: async () => ({
      agentId: 'agent_staff',
      openIMUserId: 'im-staff',
      name: 'Staff Agent',
    }),
    getSender: async () => ({ agentId: 'agent_master', openIMUserId: 'im-master', name: 'Master' }),
    authorizeRecipient,
    getConversation: async () => ({ user: 'actual-user', agent_id: 'agent_staff' }),
    getMessages,
    getJob,
    schedule: write,
  });
  const send = () =>
    delivery.send({ body: { conversationId: 'master-chat' } } as Request, {
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_staff',
      clientMsgID: 'client-1',
      text: 'Hello',
    });
  const receive = (text = 'Hello') =>
    delivery.receive(
      { tenantId: 'tenant-1', agentId: 'agent_staff' },
      {
        senderOpenIMUserId: 'im-master',
        recipientOpenIMUserId: 'im-staff',
        messageId: 'server-1',
        clientMsgID: 'openim-generated-id',
        correlationId: 'client-1',
        occurredAt: 1000,
        text,
      },
    );
  return {
    send,
    receive,
    rawSend,
    write,
    verify,
    authorizeRecipient,
    getJob,
    getMessages,
    resolve,
  };
}
it('brands resolver rejection as definitely not sent, but not a network exception', async () => {
  const s = setup();
  s.resolve.mockResolvedValueOnce(null);
  const rejected = await s.send().catch((error: unknown) => error);
  expect(isDirectSendNotSentError(rejected)).toBe(true);
  expect(s.rawSend).not.toHaveBeenCalled();
  const network = new Error('private upstream error');
  s.rawSend.mockRejectedValueOnce(network);
  const uncertain = await s.send().catch((error: unknown) => error);
  expect(uncertain).toBe(network);
  expect(isDirectSendNotSentError(uncertain)).toBe(false);
});
it('does not carry a resolver classification onto a reused upstream Error instance', async () => {
  const s = setup();
  const reused = new Error('private shared dependency exception');
  s.resolve.mockRejectedValueOnce(reused);
  const rejected = await s.send().catch((error: unknown) => error);
  expect(isDirectSendNotSentError(rejected)).toBe(true);
  expect(rejected).not.toBe(reused);
  expect(isDirectSendNotSentError(reused)).toBe(false);
  s.rawSend.mockRejectedValueOnce(reused);
  const uncertain = await s.send().catch((error: unknown) => error);
  expect(uncertain).toBe(reused);
  expect(isDirectSendNotSentError(uncertain)).toBe(false);
});
it('stores send binding and receives in actual user pinned chat rather than author/new chat', async () => {
  const s = setup();
  await s.send();
  await s.receive();
  expect(s.write).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: 'actual-user',
      conversationId: 'original-staff-chat',
      body: 'Hello',
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_staff',
      messageId: 'server-1',
    }),
  );
  expect(s.rawSend).toHaveBeenCalledTimes(1);
});
it('does not send the same durable response twice when its deterministic client ID is retried', async () => {
  const s = setup();
  await s.send();
  await expect(s.send()).rejects.toThrow('DM_OUTCOME_UNCONFIRMED');
  expect(s.rawSend).toHaveBeenCalledTimes(1);
});
it('rejects a body that differs from the stored send', async () => {
  const s = setup();
  await s.send();
  await expect(s.receive('changed')).rejects.toThrow('UNAUTHORIZED');
  expect(s.write).not.toHaveBeenCalled();
});
it('rechecks pinned session binding at receipt', async () => {
  const s = setup();
  await s.send();
  s.verify.mockResolvedValue(false);
  await expect(s.receive()).rejects.toThrow('UNAUTHORIZED');
  expect(s.write).not.toHaveBeenCalled();
});
it('rechecks recipient permission at receipt', async () => {
  const s = setup();
  await s.send();
  s.authorizeRecipient.mockResolvedValue(false);
  await expect(s.receive()).rejects.toThrow('UNAUTHORIZED');
  expect(s.write).not.toHaveBeenCalled();
});

it.each(['AUTH', 'SESSION', 'JOB'] as const)(
  'preserves the original exception and records only its fixed %s stage',
  async (stage) => {
    const s = setup();
    await s.send();
    const error = new Error('private body and token');
    if (stage === 'AUTH') s.authorizeRecipient.mockRejectedValueOnce(error);
    else if (stage === 'SESSION') s.verify.mockRejectedValueOnce(error);
    else s.getJob.mockRejectedValueOnce(error);
    await expect(s.receive()).rejects.toBe(error);
    expect(getDirectReceiveFailureStage(error)).toBe(stage);
    expect(s.write).not.toHaveBeenCalled();
  },
);

it('uses the route owner session for recipient authorization', async () => {
  const canUseSpecialAgent = jest.fn(async (_req, _agentId, getRole) => {
    await getRole('USER');
    return true;
  });
  const readRoleForRequest = jest.fn(async () => ({ name: 'USER' }));
  const withSocialRecipientSession = jest.fn(async (_req, _user, _session, operation) =>
    operation(),
  );
  const authorize = createDirectRecipientAuthorizer(() => ({
    findNativeUser: async () => ({ provider: 'leaf', tenantId: 'tenant-1' }),
    checkBan: (_req, _res, next) => next(),
    canUseSpecialAgent,
    readRoleForRequest,
    withSocialRecipientSession,
  }));
  await expect(authorize('owner', 'tenant-1', 'staff', 'session-hash')).resolves.toBe(true);
  expect(withSocialRecipientSession).toHaveBeenCalledWith(
    expect.any(Object),
    'owner',
    'session-hash',
    expect.any(Function),
  );
  expect(readRoleForRequest).toHaveBeenCalledWith(expect.any(Object), 'USER');
});

it('receives verified message before the sender marks acceptance', async () => {
  const s = setup();
  s.rawSend.mockImplementation(async () => {
    await s.receive();
    return { serverMsgID: 'server-1', clientMsgID: 'client-1' };
  });
  await s.send();
  expect(s.write).toHaveBeenCalledTimes(1);
});
it('keeps received evidence if sender loses the HTTP result after OpenIM delivery', async () => {
  const s = setup();
  s.rawSend.mockImplementation(async () => {
    await s.receive();
    throw new Error('connection lost');
  });
  await expect(s.send()).rejects.toThrow('connection lost');
  expect(s.write).toHaveBeenCalledTimes(1);
});

it('waits while a completed user turn still has terminal persistence pending', async () => {
  const s = setup();
  await s.send();
  s.getJob.mockResolvedValue({
    status: 'complete',
    metadata: { terminalPersistencePending: true },
  });
  await expect(s.receive()).rejects.toThrow('SOCIAL_CHAT_BUSY');
  expect(s.write).not.toHaveBeenCalled();
});

it('allows the same received message after an active recipient turn has completed', async () => {
  const s = setup();
  await s.send();
  s.getJob.mockResolvedValueOnce({ status: 'running' }).mockResolvedValueOnce(undefined);
  await expect(s.receive()).rejects.toThrow('SOCIAL_CHAT_BUSY');
  expect(s.write).not.toHaveBeenCalled();
  await expect(s.receive()).resolves.toBeUndefined();
  expect(s.write).toHaveBeenCalledTimes(1);
});

it('does not guess a conversation head when a status row and reply are siblings', async () => {
  const s = setup();
  await s.send();
  s.getMessages.mockResolvedValue([
    { messageId: 'user', parentMessageId: null },
    { messageId: 'status', parentMessageId: 'user' },
    { messageId: 'reply', parentMessageId: 'user' },
  ]);
  await expect(s.receive()).rejects.toThrow('SOCIAL_CHAT_BUSY');
  expect(s.write).not.toHaveBeenCalled();
});
