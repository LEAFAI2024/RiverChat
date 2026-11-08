import { Types } from 'mongoose';
import type { Agent } from 'librechat-data-provider';
import { resolveMasterSharedSkills } from './skills';
import { resolveLeafMasterAgent } from './leafMaster';

const first = new Types.ObjectId();
const second = new Types.ObjectId();
const outsider = new Types.ObjectId();
const options = {
  isMaster: true,
  baseAgent: { id: 'ephemeral' },
  accessibleSkillIds: [first, second],
  editableSkillIds: [second],
  skillsCapabilityEnabled: true,
  ephemeralSkillsToggle: false,
  selected: [second],
  editable: [],
};

it('preserves common skills when a saved Master replaces the ordinary chat agent', async () => {
  const base = { id: 'ephemeral' } as Agent;
  const saved = { id: 'agent_master' } as Agent;
  const agent = await resolveLeafMasterAgent(base, {
    isMaster: true,
    configuredAgentId: saved.id,
    authorize: async () => true,
    load: async () => saved,
  });
  expect(agent.id).toBe(saved.id);
  const result = await resolveMasterSharedSkills({
    ...options,
    baseAgent: base,
    selected: [],
    modelSpecSkills: ['shared'],
    getSkillByName: jest.fn().mockResolvedValue({ _id: first }),
  });
  expect(result.selected).toEqual([first]);
});

it('merges model-spec skills with the Master skills, scoped to current access', async () => {
  const lookup = jest.fn().mockResolvedValueOnce({ _id: first }).mockResolvedValueOnce(null);
  const result = await resolveMasterSharedSkills({
    ...options,
    modelSpecSkills: ['shared', 'not-accessible'],
    getSkillByName: lookup,
  });
  expect(result.selected).toEqual([second, first]);
  expect(result.editable).toEqual([]);
  expect(lookup).toHaveBeenCalledWith('shared', [first, second], { preferModelInvocable: true });
  expect(result.selected).not.toContain(outsider);
});

it('honors the platform capability switch and does not expand other chats', async () => {
  expect(
    await resolveMasterSharedSkills({
      ...options,
      modelSpecSkills: true,
      skillsCapabilityEnabled: false,
    }),
  ).toEqual({ selected: [second], editable: [] });
  expect(
    await resolveMasterSharedSkills({ ...options, modelSpecSkills: true, isMaster: false }),
  ).toEqual({ selected: [second], editable: [] });
});

it('uses the current opt-in and editable scope without a model-spec override', async () => {
  expect(await resolveMasterSharedSkills({ ...options, ephemeralSkillsToggle: true })).toEqual({
    selected: [second, first],
    editable: [second],
  });
  expect(
    await resolveMasterSharedSkills({
      ...options,
      modelSpecSkills: false,
      ephemeralSkillsToggle: true,
    }),
  ).toEqual({ selected: [second], editable: [] });
});
