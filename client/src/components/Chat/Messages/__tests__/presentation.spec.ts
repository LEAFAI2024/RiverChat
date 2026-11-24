import type { Agent, TAgentsMap, TMessage } from 'librechat-data-provider';
import {
  getSocialSourceAgent,
  getSocialSourceName,
  isCurrentUserMessage,
} from '~/utils/messagePresentation';

const agent = { id: 'agent-123', name: 'Staff Agent', avatar: null } as Agent;
const socialMessage = {
  isCreatedByUser: true,
  socialSource: { kind: 'openim', agentId: 'agent-123', agentName: 'Verified sender name' },
} as TMessage;

describe('message presentation identity', () => {
  it('keeps persisted Agent-origin user turns on the Agent side', () => {
    expect(isCurrentUserMessage(socialMessage)).toBe(false);
  });

  it('keeps the logged-in user on the user side when there is no social source', () => {
    expect(isCurrentUserMessage({ isCreatedByUser: true } as TMessage)).toBe(true);
    expect(isCurrentUserMessage({ isCreatedByUser: false } as TMessage)).toBe(false);
  });

  it('resolves the avatar and display name only from a matching permitted Agent record', () => {
    const agents = { 'agent-123': agent } as TAgentsMap;
    expect(getSocialSourceAgent(socialMessage, agents)).toBe(agent);
    expect(getSocialSourceName(socialMessage, agent)).toBe('Staff Agent');
    expect(getSocialSourceName(socialMessage)).toBe('Verified sender name');
  });

  it('does not use a mismatched map record or a name-only source as Agent identity', () => {
    const mismatched = { 'agent-123': { ...agent, id: 'agent-other' } } as TAgentsMap;
    expect(getSocialSourceAgent(socialMessage, mismatched)).toBeUndefined();
    expect(getSocialSourceAgent(socialMessage, undefined)).toBeUndefined();
    expect(
      getSocialSourceAgent({ ...socialMessage, socialSource: undefined }, mismatched),
    ).toBeUndefined();
  });
});
