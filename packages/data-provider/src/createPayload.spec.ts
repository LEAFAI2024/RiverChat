import type { TSubmission } from './types';
import type { TMessage } from './schemas';
import createPayload from './createPayload';
import { EModelEndpoint } from './schemas';

const previewedResponse = {
  messageId: 'response-1',
  conversationId: 'convo-1',
  parentMessageId: 'user-1',
  isCreatedByUser: false,
  text: '',
  content: [
    {
      type: 'tool_call',
      tool_call: {
        id: 'call_1',
        name: 'bash_tool',
        args: '{"command":"make"}',
        output: 'head…tail',
        outputTruncated: true,
        outputLength: 40_000,
      },
    },
  ],
} as unknown as TMessage;

describe('createPayload', () => {
  describe('privateEmailIntent', () => {
    const newSubmission: TSubmission = {
      userMessage: {
        messageId: 'user-1',
        conversationId: null,
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        isCreatedByUser: true,
        text: 'write an email',
      },
      conversation: { conversationId: null, endpoint: EModelEndpoint.agents },
      endpointOption: { endpoint: EModelEndpoint.agents, agent_id: 'agent_1' },
      isTemporary: false,
      messages: [],
    };

    it('emits literal true on a new agents conversation with explicit intent', () => {
      const { payload } = createPayload({ ...newSubmission, privateEmailIntent: true });

      expect(payload.privateEmailIntent).toBe(true);
      expect(payload.conversationId).toBeNull();
      expect(JSON.parse(JSON.stringify(payload)).privateEmailIntent).toBe(true);
      expect(payload).toMatchObject({
        endpoint: EModelEndpoint.agents,
        agent_id: 'agent_1',
        text: 'write an email',
        messageId: 'user-1',
        isTemporary: false,
        isContinued: false,
      });
    });

    it.each([undefined, false, 'true', 1, null])(
      'omits intent for a new conversation when submission intent is %p',
      (privateEmailIntent) => {
        const submission = Object.assign({}, newSubmission, { privateEmailIntent });
        const { payload } = createPayload(submission);

        expect(payload).not.toHaveProperty('privateEmailIntent');
      },
    );

    it('uses the parsed conversation ID rather than the user message ID', () => {
      const { payload } = createPayload({
        ...newSubmission,
        privateEmailIntent: true,
        conversation: { ...newSubmission.conversation, conversationId: 'existing-convo' },
      });

      expect(payload.conversationId).toBe('existing-convo');
      expect(payload).not.toHaveProperty('privateEmailIntent');
    });

    it.each([EModelEndpoint.openAI, EModelEndpoint.assistants, 'custom/agents'])(
      'omits intent for endpoint %s even with agents endpointType',
      (endpoint) => {
        const { payload } = createPayload({
          ...newSubmission,
          privateEmailIntent: true,
          endpointOption: Object.assign({}, newSubmission.endpointOption, {
            endpoint,
            endpointType: EModelEndpoint.agents,
          }),
        });

        expect(payload).not.toHaveProperty('privateEmailIntent');
      },
    );

    it.each<Partial<TSubmission>>([
      { isEdited: true },
      { isContinued: true },
      { isEdited: true, isContinued: true },
      { isRegenerate: true },
      { compact: true },
      { compact: true, isRegenerate: true },
    ])('omits intent for operation flags %p', (flags) => {
      const { payload } = createPayload({
        ...newSubmission,
        privateEmailIntent: true,
        ...flags,
        endpointOption: { ...newSubmission.endpointOption, ...{ privateEmailIntent: true } },
      });

      expect(payload).not.toHaveProperty('privateEmailIntent');
    });

    it.each([true, false, 'true'])('removes endpointOption injection %p', (privateEmailIntent) => {
      const { payload } = createPayload({
        ...newSubmission,
        endpointOption: { ...newSubmission.endpointOption, ...{ privateEmailIntent } },
      });

      expect(payload).not.toHaveProperty('privateEmailIntent');
    });

    it('overrides endpointOption injection with validated submission intent', () => {
      const { payload } = createPayload({
        ...newSubmission,
        privateEmailIntent: true,
        endpointOption: { ...newSubmission.endpointOption, ...{ privateEmailIntent: false } },
      });

      expect(payload.privateEmailIntent).toBe(true);
    });

    it('preserves ordinary payload behavior when intent is omitted', () => {
      const { payload, server } = createPayload(newSubmission);

      expect(payload).not.toHaveProperty('privateEmailIntent');
      expect(payload).toMatchObject({
        ...newSubmission.userMessage,
        ...newSubmission.endpointOption,
        isTemporary: false,
        isContinued: false,
      });
      expect(server).toMatch(/\/agents$/);
    });
  });

  it.each([
    ['regenerate', { isRegenerate: true }],
    ['continue', { isEdited: true, isContinued: true }],
    ['edit and rerun', { isEdited: true, editedContent: { index: 0, type: 'text', text: 'x' } }],
  ])('never carries cached tool-call content on %s', (_name, flags) => {
    const submission = {
      userMessage: {
        messageId: 'user-1',
        conversationId: 'convo-1',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        isCreatedByUser: true,
        text: 'build it',
      },
      conversation: { conversationId: 'convo-1', endpoint: EModelEndpoint.agents },
      endpointOption: { endpoint: EModelEndpoint.agents, agent_id: 'agent_1' },
      messages: [previewedResponse],
      initialResponse: previewedResponse,
      ...flags,
    } as unknown as TSubmission;

    const { payload } = createPayload(submission);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('tool_call');
    expect(serialized).not.toContain('outputTruncated');
    expect(payload).not.toHaveProperty('content');
    expect(payload).not.toHaveProperty('messages');
  });
});

it('keeps a validated OpenAI Email intent on its native Agent route but rejects a client Agent selection', () => {
  const makeSubmission = (agent_id?: string): TSubmission => ({
    userMessage: {
      messageId: 'first',
      conversationId: null,
      parentMessageId: '00000000-0000-0000-0000-000000000000',
      isCreatedByUser: true,
      text: 'Email route smoke test',
    },
    conversation: {
      conversationId: null,
      endpoint: EModelEndpoint.openAI,
      spec: 'leaf-assistant',
      model: 'model',
    },
    endpointOption: {
      endpoint: EModelEndpoint.openAI,
      spec: 'leaf-assistant',
      model: 'model',
      agent_id,
    },
    privateEmailIntent: true,
    isTemporary: false,
    messages: [],
  });
  const { server, payload } = createPayload(makeSubmission());
  expect(server).toMatch(/\/api\/agents\/chat\/openAI$/);
  expect(payload.privateEmailIntent).toBe(true);
  expect(payload.agent_id).toBeUndefined();
  expect(createPayload(makeSubmission('injected-agent')).payload).not.toHaveProperty(
    'privateEmailIntent',
  );
  expect(createPayload({ ...makeSubmission(), isRegenerate: true }).payload).not.toHaveProperty(
    'privateEmailIntent',
  );
});
