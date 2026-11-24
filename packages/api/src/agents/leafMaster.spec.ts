import type { Agent } from 'librechat-data-provider';
import {
  resolveLeafMasterAgent,
  resolveLeafMasterEndpoint,
  leafMasterAgentFilter,
} from './leafMaster';
import { LEAF_MASTER_ROLE_INSTRUCTIONS } from './leafRoleInstructions';

it('uses the admitted tenant to load the Master and rejects a missing tenant', () => {
  expect(leafMasterAgentFilter('agent_master', 'company-a')).toEqual({
    id: 'agent_master',
    tenantId: 'company-a',
  });
  expect(() => leafMasterAgentFilter('agent_master', undefined)).toThrow(
    'MASTER_TENANT_UNAVAILABLE',
  );
});

it('keeps a verified Master identity separate from its platform model endpoint', () => {
  const options = {
    isMaster: true,
    configuredAgentId: 'agent_master',
    agentId: 'agent_master',
    modelEndpoint: 'openAI',
    defaultEndpoint: 'agents',
  };
  expect(resolveLeafMasterEndpoint(options)).toBe('openAI');
  expect(resolveLeafMasterEndpoint({ ...options, isMaster: false })).toBe('agents');
  expect(() => resolveLeafMasterEndpoint({ ...options, agentId: 'other' })).toThrow(
    'MASTER_MODEL_ENDPOINT_INVALID',
  );
  expect(() => resolveLeafMasterEndpoint({ ...options, modelEndpoint: 'agents' })).toThrow(
    'MASTER_MODEL_ENDPOINT_INVALID',
  );
});

const base = {
  id: 'ephemeral',
  provider: 'openAI',
  model: 'platform-model',
  model_parameters: { temperature: 0.5 },
  instructions: 'Platform instructions',
  tools: ['common-tool'],
} as Agent;
const saved = {
  id: 'agent_master',
  provider: 'other',
  model: 'other-model',
  model_parameters: { temperature: 1 },
  instructions: 'Master instructions',
  tools: ['common-tool', 'special-tool'],
} as Agent;

it('loads the saved definition only for a verified Master and keeps shared model and tools', async () => {
  const load = jest.fn(async () => saved);
  const result = await resolveLeafMasterAgent(base, {
    isMaster: true,
    configuredAgentId: 'agent_master',
    authorize: async () => true,
    load,
  });
  expect(result.id).toBe('agent_master');
  expect(result.provider).toBe('openAI');
  expect(result.model).toBe('platform-model');
  expect(result.model_parameters).toEqual({ temperature: 0.5 });
  expect(result.instructions).toBe(
    `Platform instructions\n\nMaster instructions\n\n${LEAF_MASTER_ROLE_INSTRUCTIONS}`,
  );
  expect(result.tools).toEqual(['common-tool', 'special-tool']);
});

it('does not load a saved Agent for other conversations', async () => {
  const load = jest.fn(async () => saved);
  expect(
    await resolveLeafMasterAgent(base, {
      isMaster: false,
      configuredAgentId: saved.id,
      authorize: async () => true,
      load,
    }),
  ).toBe(base);
  expect(load).not.toHaveBeenCalled();
});

it('adds the Master role baseline when the canonical chat has no saved Agent configured', async () => {
  const load = jest.fn(async () => saved);
  const authorize = jest.fn(async () => true);
  const result = await resolveLeafMasterAgent(base, {
    isMaster: true,
    configuredAgentId: null,
    authorize,
    load,
  });
  expect(result).not.toBe(base);
  expect(result.instructions).toBe(`Platform instructions\n\n${LEAF_MASTER_ROLE_INSTRUCTIONS}`);
  expect(load).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
});

it('does not hide a missing configured Agent', async () => {
  await expect(
    resolveLeafMasterAgent(base, {
      isMaster: true,
      configuredAgentId: 'agent_master',
      authorize: async () => true,
      load: async () => null,
    }),
  ).rejects.toThrow('MASTER_AGENT_UNAVAILABLE');
});

it('does not load a configured Agent that the user cannot access', async () => {
  const load = jest.fn(async () => saved);
  await expect(
    resolveLeafMasterAgent(base, {
      isMaster: true,
      configuredAgentId: 'agent_master',
      authorize: async () => false,
      load,
    }),
  ).rejects.toThrow('MASTER_AGENT_ACCESS_DENIED');
  expect(load).not.toHaveBeenCalled();
});
