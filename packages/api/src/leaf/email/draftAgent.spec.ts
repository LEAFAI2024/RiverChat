import type { IConversation } from '@librechat/data-schemas';
import type { Agent } from 'librechat-data-provider';
import type { Request } from 'express';
import { createManualDraftAgentResolver } from './draftAgent';

const scope = { tenantId: 'tenant', userId: 'owner', sessionId: 'a'.repeat(64) };
const draft = {
  mailboxId: 'b'.repeat(24),
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 1,
  uidValidity: 2,
  projectId: 'project',
  conversationId: 'chat',
};
const request = {} as Request;
const conversation = {
  user: 'owner',
  conversationId: 'chat',
  endpoint: 'agents',
  agent_id: 'agent-1',
  model: 'model-a',
} as IConversation;
const agent = {
  id: 'agent-1',
  provider: 'openAI',
  model: 'model-a',
  model_parameters: {},
} as Agent;

it('resolves the agent only from the owner conversation and verifies agent access', async () => {
  const getConversation = jest.fn().mockResolvedValue(conversation);
  const getAgent = jest.fn().mockResolvedValue(agent);
  const canUseAgent = jest.fn().mockResolvedValue(true);
  const resolve = createManualDraftAgentResolver({
    getConversation,
    getAgent,
    getConfiguredAgent: getAgent,
    canUseAgent,
  });
  expect(await resolve(scope, draft, request, {})).toMatchObject({
    provider: agent.provider,
    model: agent.model,
  });
  expect(getConversation).toHaveBeenCalledWith('owner', 'chat');
  expect(canUseAgent).toHaveBeenCalledWith(request, 'agent-1');
  expect(getAgent).toHaveBeenCalledWith('agent-1');
  getConversation.mockResolvedValue({ ...conversation, user: 'another' });
  expect(await resolve(scope, draft, request, {})).toBeNull();
  getConversation.mockResolvedValue(conversation);
  canUseAgent.mockResolvedValue(false);
  expect(await resolve(scope, draft, request, {})).toBeNull();
  canUseAgent.mockResolvedValue(true);
  getAgent.mockResolvedValue({ ...agent, model: 'other-model' });
  expect(await resolve(scope, draft, request, {})).toBeNull();
});

it('uses the enforced LEAF model for an owned OpenAI conversation and rejects mismatches', async () => {
  const getConversation = jest.fn().mockResolvedValue({
    ...conversation,
    endpoint: 'openAI',
    spec: 'leaf-assistant',
    model: 'model-a',
  });
  const getAgent = jest.fn();
  const canUseAgent = jest.fn();
  const resolve = createManualDraftAgentResolver({
    getConversation,
    getAgent,
    getConfiguredAgent: getAgent,
    canUseAgent,
  });
  const config = {
    modelSpecs: {
      enforce: true,
      list: [{ name: 'leaf-assistant', preset: { endpoint: 'openAI', model: 'model-a' } }],
    },
  };
  const leafRequest = { user: { provider: 'leaf' } } as unknown as Request;
  expect(await resolve(scope, draft, leafRequest, config)).toMatchObject({
    provider: 'openAI',
    model: 'model-a',
  });
  expect(getAgent).not.toHaveBeenCalled();
  getConversation.mockResolvedValue({
    ...conversation,
    endpoint: 'openAI',
    spec: 'leaf-assistant',
    model: 'other',
  });
  expect(await resolve(scope, draft, leafRequest, config)).toBeNull();
  getConversation.mockResolvedValue({
    ...conversation,
    user: 'other',
    endpoint: 'openAI',
    spec: 'leaf-assistant',
    model: 'model-a',
  });
  expect(await resolve(scope, draft, leafRequest, config)).toBeNull();
});

it('uses the authorized enforced agent only when its model matches the owned OpenAI conversation', async () => {
  const getConversation = jest.fn().mockResolvedValue({
    ...conversation,
    endpoint: 'openAI',
    spec: 'leaf-assistant',
    model: 'model-a',
  });
  const getAgent = jest.fn().mockResolvedValue(agent);
  const canUseAgent = jest.fn().mockResolvedValue(true);
  const resolve = createManualDraftAgentResolver({
    getConversation,
    getAgent,
    getConfiguredAgent: getAgent,
    canUseAgent,
  });
  const config = {
    modelSpecs: {
      enforce: true,
      list: [{ name: 'leaf-assistant', preset: { endpoint: 'agents', agent_id: 'a'.repeat(24) } }],
    },
  };
  const leafRequest = { user: { provider: 'leaf' } } as unknown as Request;
  expect(await resolve(scope, draft, leafRequest, config)).toMatchObject({
    provider: agent.provider,
    model: agent.model,
  });
  canUseAgent.mockResolvedValue(false);
  expect(await resolve(scope, draft, leafRequest, config)).toBeNull();
  canUseAgent.mockResolvedValue(true);
  getAgent.mockResolvedValue({ ...agent, model: 'different' });
  expect(await resolve(scope, draft, leafRequest, config)).toBeNull();
});
