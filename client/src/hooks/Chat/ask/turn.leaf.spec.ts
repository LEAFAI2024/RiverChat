import { EModelEndpoint, createPayload } from 'librechat-data-provider';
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
