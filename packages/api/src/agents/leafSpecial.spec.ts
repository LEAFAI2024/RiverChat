import type { Agent } from 'librechat-data-provider';
import { resolveLeafSpecialAgent, resolveLeafSpecialEndpoint } from './leafSpecial';
import { LEAF_STAFF_ROLE_INSTRUCTIONS } from './leafRoleInstructions';

const base = {
  id: 'base',
  provider: 'openAI',
  model: 'managed',
  tools: ['common'],
  instructions: 'Platform',
} as Agent;
const specialist = {
  id: 'staff',
  name: 'Staff Agent',
  provider: 'other',
  model: 'other',
  tools: ['special'],
  instructions: 'Staff',
} as Agent;

it('requires the verified specialist identity to use the managed model endpoint', () => {
  expect(resolveLeafSpecialEndpoint('staff', 'staff', 'openAI')).toBe('openAI');
  expect(() => resolveLeafSpecialEndpoint('staff', 'other', 'openAI')).toThrow(
    'SPECIAL_AGENT_MODEL_ENDPOINT_INVALID',
  );
  expect(() => resolveLeafSpecialEndpoint('staff', 'staff', 'agents')).toThrow(
    'SPECIAL_AGENT_MODEL_ENDPOINT_INVALID',
  );
});

it('uses the authorized agent role while retaining the managed model and shared tools', async () => {
  const result = await resolveLeafSpecialAgent(base, {
    agentId: 'staff',
    authorize: async () => true,
    load: async () => specialist,
  });
  expect(result).toMatchObject({
    id: 'staff',
    provider: 'openAI',
    model: 'managed',
    tools: ['common'],
    instructions: `Platform\n\nStaff\n\n${LEAF_STAFF_ROLE_INSTRUCTIONS}`,
  });
});

it('does not apply the Staff role to another bound Special Agent', async () => {
  const result = await resolveLeafSpecialAgent(base, {
    agentId: 'operations',
    authorize: async () => true,
    load: async () => ({
      ...specialist,
      id: 'operations',
      name: 'Operating Agent',
      instructions: 'Operations',
    }),
  });
  expect(result.instructions).toBe('Platform\n\nOperations');
});

it('does not load an unauthorized agent', async () => {
  const load = jest.fn(async () => specialist);
  await expect(
    resolveLeafSpecialAgent(base, { agentId: 'staff', authorize: async () => false, load }),
  ).rejects.toThrow('SPECIAL_AGENT_ACCESS_DENIED');
  expect(load).not.toHaveBeenCalled();
});

it('rejects a loaded definition that does not match the server binding', async () => {
  await expect(
    resolveLeafSpecialAgent(base, {
      agentId: 'operations',
      authorize: async () => true,
      load: async () => specialist,
    }),
  ).rejects.toThrow('SPECIAL_AGENT_UNAVAILABLE');
});

it('rejects delegation rather than running a child agent with an unmanaged model', async () => {
  await expect(
    resolveLeafSpecialAgent(base, {
      agentId: 'staff',
      authorize: async () => true,
      load: async () => ({ ...specialist, agent_ids: ['unmanaged'] }),
    }),
  ).rejects.toThrow('SPECIAL_AGENT_DELEGATION_UNSUPPORTED');
});
