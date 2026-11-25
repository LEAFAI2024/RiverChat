import type { Agent, TAgentsMap } from 'librechat-data-provider';
import { getConversationAgent } from './messagePresentation';

const master = { id: 'master-id', name: 'LEAF Assistant' } as Agent;
const staff = { id: 'staff-id', name: 'Staff Agent' } as Agent;
const agents = { 'master-id': master, 'staff-id': staff } as TAgentsMap;

describe('getConversationAgent', () => {
  it('uses the exact conversation binding before a different model key', () => {
    expect(getConversationAgent('staff-id', 'master-id', true, agents)).toBe(staff);
  });

  it('does not substitute a different Agent when the bound one is unavailable', () => {
    expect(getConversationAgent('unavailable-id', 'master-id', true, agents)).toBeUndefined();
  });

  it('resolves a model key only for an Agents endpoint without a conversation binding', () => {
    expect(getConversationAgent(undefined, 'staff-id', true, agents)).toBe(staff);
    expect(getConversationAgent(undefined, 'staff-id', false, agents)).toBeUndefined();
  });
});
