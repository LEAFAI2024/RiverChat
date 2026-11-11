import { Constants, EModelEndpoint, createPayload } from 'librechat-data-provider';
import type { TConversation, TUser } from 'librechat-data-provider';
import { buildTurn } from './turn';

const input = (provider: string, spec: string | undefined) => ({
  text: 'Continue',
  params: { text: 'Continue' },
  options: {},
  conversationId: 'conversation-1',
  index: 0,
  conversation: {
    conversationId: 'conversation-1',
    endpoint: EModelEndpoint.agents,
    model: 'model',
    agent_id: 'agent_master',
    spec,
  } as TConversation,
  latestMessage: null,
  canClearFiles: false,
  modelSpecs: [
    {
      name: 'leaf-assistant',
      label: 'LEAF Assistant',
      preset: { endpoint: EModelEndpoint.openAI, model: 'model' },
    },
  ],
  user: { id: 'user-1', provider } as TUser,
  isTemporary: false,
  ephemeralAgent: null,
  getSender: () => 'Assistant',
  userKey: undefined,
  manualSkills: [],
  quotes: [],
  reasoningOverride: undefined,
  code: { approvalMode: undefined, environmentMode: undefined, workspaces: undefined },
});

it('preserves time templates for the server without mutating the saved conversation', () => {
  const request = input('local', undefined);
  request.conversation.endpoint = EModelEndpoint.openAI;
  request.user.name = 'Ada';
  request.conversation.promptPrefix = 'Hello {{current_user}}, today {{current_date}}.';
  const turn = buildTurn(request);
  expect(turn.submission.endpointOption.promptPrefix).toBe('Hello Ada, today {{current_date}}.');
  expect(createPayload(turn.submission).payload.promptPrefix).toBe(
    'Hello Ada, today {{current_date}}.',
  );
  expect(request.conversation.promptPrefix).toBe('Hello {{current_user}}, today {{current_date}}.');
});

it('continues a LEAF model-spec chat without sending its saved agent as a selection', () => {
  const turn = buildTurn(input('leaf', 'leaf-assistant'));
  const { payload } = createPayload(turn.submission);
  expect(payload.spec).toBe('leaf-assistant');
  expect(payload.endpoint).toBe(EModelEndpoint.openAI);
  expect(payload.agent_id).toBeUndefined();
  expect(turn.submission.conversation?.agent_id).toBe('agent_master');
});

it('preserves explicit agent selection for other users and conversations', () => {
  expect(createPayload(buildTurn(input('local', 'spec')).submission).payload.agent_id).toBe(
    'agent_master',
  );
  expect(createPayload(buildTurn(input('leaf', undefined)).submission).payload.agent_id).toBe(
    'agent_master',
  );
});

it('marks only the first explicit Email agent turn and preserves its selection', () => {
  const first = {
    ...input('leaf', undefined),
    conversationId: String(Constants.NEW_CONVO),
    privateEmailIntent: true,
  };
  const turn = buildTurn(first);
  expect(turn.submission.privateEmailIntent).toBe(true);
  expect(turn.submission.endpointOption.agent_id).toBe('agent_master');
  expect(
    buildTurn({ ...first, privateEmailIntent: false }).submission.privateEmailIntent,
  ).toBeUndefined();
  expect(
    buildTurn({ ...first, conversationId: 'existing' }).submission.privateEmailIntent,
  ).toBeUndefined();
  expect(
    buildTurn({ ...first, options: { isRegenerate: true } }).submission.privateEmailIntent,
  ).toBeUndefined();
  expect(buildTurn({ ...first, index: 1 }).submission.privateEmailIntent).toBeUndefined();
  expect(
    buildTurn({
      ...first,
      conversation: { ...first.conversation, endpoint: EModelEndpoint.openAI },
    }).submission.privateEmailIntent,
  ).toBeUndefined();
});

it('transports the explicit first Email turn through the enforced OpenAI spec without a saved agent selection', () => {
  const initial = input('leaf', 'leaf-assistant');
  const first = {
    ...initial,
    conversation: { ...initial.conversation, endpoint: EModelEndpoint.openAI },
    conversationId: String(Constants.NEW_CONVO),
    modelSpecsEnforce: true,
    privateEmailIntent: true,
  };
  const turn = buildTurn(first);
  const { server, payload } = createPayload(turn.submission);
  expect(server).toMatch(/\/api\/agents\/chat\/openAI$/);
  expect(payload).toMatchObject({
    endpoint: 'openAI',
    spec: 'leaf-assistant',
    model: 'model',
    privateEmailIntent: true,
  });
  expect(payload.agent_id).toBeUndefined();
  expect(payload).not.toHaveProperty('chatProjectId');
  expect(turn.submission.conversation?.agent_id).toBe('agent_master');
  for (const invalid of [
    { privateEmailIntent: false },
    { modelSpecsEnforce: false },
    { user: { id: 'user-1', provider: 'local' } as TUser },
    { conversationId: 'saved-chat' },
    { options: { isRegenerate: true } },
    { index: 1 },
  ]) {
    expect(
      createPayload(buildTurn({ ...first, ...invalid }).submission).payload,
    ).not.toHaveProperty('privateEmailIntent');
  }
});
