import { createMatterSignalTool, MATTER_SIGNAL_TOOL } from './signal';
import { prepareMatterCapture } from './source';

it('binds the AI signal to the verified source and stable text revision', async () => {
  const args = JSON.stringify({
    issues: [{ title: 'Quote', intentSummary: 'Evaluate a supplier' }],
  });
  const toolResult = await createMatterSignalTool({ onExecuted: async () => {} }).invoke(
    JSON.parse(args),
    { toolCall: { id: 'call', name: MATTER_SIGNAL_TOOL, args: JSON.parse(args) } },
  );
  const output = typeof toolResult === 'string' ? toolResult : toolResult.content;
  if (typeof output !== 'string') throw new Error('Expected a string tool result');
  const owner = { user: 'user', tenantId: 'tenant', conversationId: 'conversation' };
  const input = {
    tenantId: 'tenant',
    actorId: 'user',
    conversationId: 'conversation',
    sourceMessageId: 'message',
    responseMessageId: 'response',
    sourceInstance: 'pms',
    sourceProjectId: '764',
    target: 'project' as const,
    targetProjectId: '764',
    source: {
      ...owner,
      messageId: 'message',
      isCreatedByUser: true,
      text: 'Please evaluate this supplier.',
    },
    response: {
      ...owner,
      messageId: 'response',
      parentMessageId: 'message',
      isCreatedByUser: false,
      content: [
        { type: 'tool_call', tool_call: { id: 'call', name: MATTER_SIGNAL_TOOL, args, output } },
      ],
    },
  };
  const result = prepareMatterCapture(input);
  expect(result.source.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(result.issues).toHaveLength(1);
  expect(prepareMatterCapture(input)).toEqual(result);
  expect(() => prepareMatterCapture({ ...input, targetProjectId: 'other' })).toThrow(
    'MATTER_SOURCE_INVALID',
  );
  expect(() =>
    prepareMatterCapture({ ...input, source: { ...input.source, privacyRevision: 'private' } }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, response: { ...input.response, user: 'another' } }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, response: { ...input.response, isUserSubmitted: true } }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, response: { ...input.response, unfinished: true } }),
  ).toThrow('MATTER_SOURCE_INVALID');
});
