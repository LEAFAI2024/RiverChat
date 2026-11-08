import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { bindActionPersistence, bindActionTurn } from '../../actionGovernance/turn';
import { createPrivateEmailSendInstructionResolver } from './sendInstruction';
import { parsePrivateEmailSendContent } from './sendApproval';

const identity = {
  userId: 'user',
  conversationId: 'conversation',
  instructionMessageId: 'human-1',
  assistantMessageId: 'response-1',
};
const content = parsePrivateEmailSendContent({
  tenantId: 'tenant',
  userId: 'user',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['to@example.test'],
  action: 'send',
  from: 'owner@example.test',
  to: ['to@example.test'],
  cc: [],
  bcc: [],
  subject: 'Hi',
  text: 'Hi',
  attachments: [],
});
const invocation = {
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response-1', 123]) },
};
const persisted = {
  message: {
    user: 'user',
    conversationId: 'conversation',
    messageId: 'human-1',
    isCreatedByUser: true,
  },
};

it('resolves the exact persisted owned instruction from the response and source reader', async () => {
  const response = {};
  bindActionTurn(response, identity);
  bindActionPersistence(response, Promise.resolve(persisted));
  const read = jest.fn().mockResolvedValue({
    ok: true,
    instruction: { messageId: 'human-1', text: 'Hi', createdAt: 'now' },
    nativeScope: { kind: 'tenant', tenantId: 'native' },
  });
  const resolve = createPrivateEmailSendInstructionResolver({
    response,
    userId: 'user',
    nativeTenantId: 'native',
    sources: { resolveOwnedNativeUserInstruction: read },
  });
  await expect(resolve(invocation, content)).resolves.toBe('human-1');
  expect(read).toHaveBeenCalledWith({
    nativeTenantId: 'native',
    userId: 'user',
    conversationId: 'conversation',
    instructionMessageId: 'human-1',
  });
});

it('rejects missing persistence, wrong owner, response, conversation or source tenant', async () => {
  const response = {};
  bindActionTurn(response, identity);
  const read = jest.fn().mockResolvedValue({
    ok: true,
    instruction: { messageId: 'human-1' },
    nativeScope: { kind: 'tenant', tenantId: 'other' },
  });
  const resolve = createPrivateEmailSendInstructionResolver({
    response,
    userId: 'user',
    nativeTenantId: 'native',
    sources: { resolveOwnedNativeUserInstruction: read },
  });
  await expect(resolve(invocation, content)).rejects.toThrow('EMAIL_SEND_INSTRUCTION_INVALID');
  bindActionPersistence(response, Promise.resolve(persisted));
  for (const [call, item] of [
    [invocation, { ...content, userId: 'other' }],
    [invocation, { ...content, conversationId: 'other' }],
    [
      {
        configurable: {
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['other', 123]),
        },
      },
      content,
    ],
    [invocation, content],
  ] as const)
    await expect(resolve(call, item)).rejects.toThrow('EMAIL_SEND_INSTRUCTION_INVALID');
});
