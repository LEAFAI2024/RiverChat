import type { Agent, TAgentsMap, TMessage } from 'librechat-data-provider';

/** Agent-origin messages are persisted as user-authored input for model history. */
export function isCurrentUserMessage(message?: TMessage): boolean {
  return message?.socialSource?.kind !== 'openim' && message?.isCreatedByUser === true;
}

/** Resolves only through the permission-filtered saved-Agent catalog. */
export function getSocialSourceAgent(
  message: TMessage | undefined,
  agents: TAgentsMap | undefined,
): Agent | undefined {
  const source = message?.socialSource;
  if (source?.kind !== 'openim') {
    return undefined;
  }

  const agent = agents?.[source.agentId];
  return agent?.id === source.agentId ? agent : undefined;
}

export function getSocialSourceName(
  message: TMessage | undefined,
  agent?: Agent,
): string | undefined {
  const source = message?.socialSource;
  if (source?.kind !== 'openim') {
    return undefined;
  }
  return agent?.name || source.agentName;
}

/** Resolves a chat's bound Agent before considering the model key, using only VIEW-filtered data. */
export function getConversationAgent(
  conversationAgentId: string | null | undefined,
  model: string | null | undefined,
  isAgentEndpoint: boolean,
  agents: TAgentsMap | undefined,
): Agent | undefined {
  if (!agents) {
    return undefined;
  }

  if (conversationAgentId) {
    const agent = agents[conversationAgentId];
    return agent?.id === conversationAgentId ? agent : undefined;
  }

  if (!isAgentEndpoint || !model) {
    return undefined;
  }

  const agent = agents[model];
  return agent?.id === model ? agent : undefined;
}
