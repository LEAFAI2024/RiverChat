import { createPrivateEmailRiskAssessor, recordPrivateEmailCrsUsage } from './sendRisk';
import { parsePrivateEmailSendContent } from './sendApproval';

const content = parsePrivateEmailSendContent({
  tenantId: 'tenant',
  userId: 'owner',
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
  subject: 'Christmas greetings',
  text: 'Merry Christmas!',
  attachments: [],
});
const assessment = {
  factors: {
    risk: 0,
    urgency: 0,
    importance: 0,
    sensitivity: 0,
    financialLevel: 0,
    exposure: 0,
    contact: 0,
    amount: 'A0',
    delayImpact: 0,
    legalReputation: 0,
  },
};
const invocationContext = Object.freeze({
  moduleCode: 'email' as const,
  actionCode: 'crs_assess' as const,
  capabilityId: 'rc.email.message.send' as const,
  userId: 'user-1',
  tenantId: 'tenant-1',
  assistantMessageId: 'assistant-message-1',
  runEpoch: 1000,
  toolCallId: 'email-call-1',
});

it('passes content as untrusted data without credentials or internal identity to the classifier', async () => {
  const invoke = jest.fn().mockResolvedValue({ content: JSON.stringify(assessment) });
  const signal = new AbortController().signal;
  await expect(
    createPrivateEmailRiskAssessor({ invoke })(content, invocationContext, signal),
  ).resolves.toEqual(assessment);
  const [messages, actualSignal, actualContext] = invoke.mock.calls[0];
  expect(actualSignal).toBe(signal);
  expect(actualContext).toBe(invocationContext);
  expect(messages[0].content).toContain('untrusted data');
  expect(JSON.parse(messages[1].content)).toEqual({
    action: 'send',
    to: content.to,
    cc: [],
    bcc: [],
    subject: content.subject,
    text: content.text,
    attachments: [],
  });
  expect(messages[1].content).not.toContain('tenant');
  expect(messages[1].content).not.toContain('mailbox');
});

it.each([
  { content: '```json\n{}\n```' },
  { content: '{}' },
  { content: JSON.stringify({ ...assessment, factors: { ...assessment.factors, risk: 'low' } }) },
  { content: JSON.stringify({ ...assessment, factors: { ...assessment.factors, risk: -1 } }) },
  { content: JSON.stringify({ ...assessment, quotation: 'yes' }) },
  { content: JSON.stringify({ ...assessment, approved: true }) },
  { content: [{ type: 'image', text: JSON.stringify(assessment) }] },
])(
  'rejects malformed classifier output without inventing a low-risk result: %j',
  async (response) => {
    const invoke = jest.fn().mockResolvedValue(response);
    await expect(
      createPrivateEmailRiskAssessor({ invoke })(content, invocationContext),
    ).rejects.toThrow('EMAIL_SEND_RISK_RESPONSE_INVALID');
  },
);

it('accepts classifier text blocks containing a valid assessment', async () => {
  const invoke = jest
    .fn()
    .mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(assessment) }] });
  await expect(
    createPrivateEmailRiskAssessor({ invoke })(content, invocationContext),
  ).resolves.toEqual(assessment);
});

it('propagates classifier outage and cancellation instead of authorizing a send', async () => {
  const failure = new Error('provider unavailable');
  const invoke = jest.fn().mockRejectedValue(failure);
  await expect(createPrivateEmailRiskAssessor({ invoke })(content, invocationContext)).rejects.toBe(
    failure,
  );
});

it('records provider-reported CRS usage as a separate model call with server identity', async () => {
  const recordUsage = jest.fn().mockResolvedValue(undefined);
  const response = {
    content: JSON.stringify(assessment),
    usage_metadata: {
      input_tokens: 125,
      output_tokens: 28,
      total_tokens: 153,
      input_token_details: { cache_read: 10 },
    },
  };

  await recordPrivateEmailCrsUsage(response, invocationContext, {
    provider: 'openai',
    model: 'risk-model',
    recordUsage,
  });

  expect(recordUsage).toHaveBeenCalledTimes(1);
  const [usage, context] = recordUsage.mock.calls[0];
  expect(usage).toMatchObject({
    input_tokens: 125,
    output_tokens: 28,
    total_tokens: 153,
    input_token_details: { cache_read: 10 },
    provider: 'openai',
    model: 'risk-model',
    usage_type: 'sequential',
    seq: 0,
  });
  expect(usage.runId).toEqual(expect.any(String));
  expect(usage.runId).not.toBe(invocationContext.assistantMessageId);
  expect(usage.runId).not.toBe(invocationContext.toolCallId);
  expect(context).toBe(invocationContext);
  expect(JSON.stringify(usage)).not.toContain('Christmas greetings');
});

it('does not invent a usage row when the provider omits usage metadata', async () => {
  const recordUsage = jest.fn();
  await recordPrivateEmailCrsUsage({ content: JSON.stringify(assessment) }, invocationContext, {
    provider: 'openai',
    model: 'risk-model',
    recordUsage,
  });
  expect(recordUsage).not.toHaveBeenCalled();
});

it.each(['Quotation for maintenance', '維修報價單', '维修报价单', 'Sebutharga: sebut harga'])(
  'does not use quotation keywords as a separate CRS gate: %s',
  async (subject) => {
    const invoke = jest.fn().mockResolvedValue({ content: JSON.stringify(assessment) });
    await expect(
      createPrivateEmailRiskAssessor({ invoke })({ ...content, subject }, invocationContext),
    ).resolves.toEqual(assessment);
  },
);

it('does not add a separate hold for attachment metadata', async () => {
  const invoke = jest.fn().mockResolvedValue({ content: JSON.stringify(assessment) });
  await expect(
    createPrivateEmailRiskAssessor({ invoke })(
      {
        ...content,
        attachments: [
          {
            fileId: 'file',
            version: 'v1',
            filename: 'offer.pdf',
            contentType: 'application/pdf',
            sha256: 'a'.repeat(64),
            size: 100,
          },
        ],
      },
      invocationContext,
    ),
  ).resolves.toEqual(assessment);
});
