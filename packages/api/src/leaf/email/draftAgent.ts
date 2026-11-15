import type { Agent, PrivateEmailDraftPreview } from 'librechat-data-provider';
import type { IConversation } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import type { Request } from 'express';
import type { ManualDraftScope } from './draftManualSend';

export type DraftModelConfig = {
  modelSpecs?: {
    enforce?: boolean;
    list?: Array<{
      name?: string;
      preset?: { endpoint?: string | null; model?: string | null; agent_id?: string | null };
    }>;
  };
};
export type ResolvedDraftModel = {
  provider: Agent['provider'];
  model: string;
  model_parameters?: Agent['model_parameters'];
};

/** Only server-loaded, owner-scoped conversations and authorized agents select the classifier. */
export function createManualDraftAgentResolver(deps: {
  getConversation: (userId: string, conversationId: string) => Promise<IConversation | null>;
  getAgent: (agentId: string) => Promise<Agent | null>;
  getConfiguredAgent: (id: string) => Promise<Agent | null>;
  canUseAgent: (request: Request, agentId: string) => Promise<boolean>;
}) {
  return async (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    request: Request,
    config: DraftModelConfig,
  ): Promise<ResolvedDraftModel | null> => {
    const conversation = await deps.getConversation(scope.userId, draft.conversationId);
    if (
      !conversation ||
      conversation.conversationId !== draft.conversationId ||
      String(conversation.user) !== scope.userId
    )
      return null;
    const specs = config.modelSpecs;
    const enforced = specs?.enforce === true && specs.list?.length === 1 ? specs.list[0] : null;
    if (
      (request as ServerRequest).user?.provider === 'leaf' &&
      conversation.endpoint === 'openAI' &&
      conversation.spec === 'leaf-assistant' &&
      enforced?.name === conversation.spec &&
      enforced.preset?.endpoint === 'openAI' &&
      !enforced.preset.agent_id &&
      typeof enforced.preset.model === 'string' &&
      enforced.preset.model.length > 0 &&
      enforced.preset.model === conversation.model
    )
      return { provider: 'openAI', model: enforced.preset.model };
    const configuredAgentId =
      enforced?.preset?.endpoint === 'agents' ? enforced.preset.agent_id : undefined;
    if (
      (request as ServerRequest).user?.provider === 'leaf' &&
      conversation.endpoint === 'openAI' &&
      conversation.spec === enforced?.name &&
      typeof configuredAgentId === 'string' &&
      /^[a-f0-9]{24}$/i.test(configuredAgentId)
    ) {
      const configuredAgent = await deps.getConfiguredAgent(configuredAgentId);
      if (
        configuredAgent?.id &&
        configuredAgent.model &&
        configuredAgent.provider === conversation.endpoint &&
        configuredAgent.model === conversation.model &&
        (await deps.canUseAgent(request, configuredAgent.id))
      )
        return {
          provider: configuredAgent.provider,
          model: configuredAgent.model,
          model_parameters: configuredAgent.model_parameters,
        };
      return null;
    }
    if (
      conversation.endpoint !== 'agents' ||
      typeof conversation.agent_id !== 'string' ||
      !conversation.agent_id
    )
      return null;
    if (!(await deps.canUseAgent(request, conversation.agent_id))) return null;
    const agent = await deps.getAgent(conversation.agent_id);
    if (!agent || agent.id !== conversation.agent_id || !agent.model || !agent.provider)
      return null;
    if (conversation.model && conversation.model !== agent.model) return null;
    return {
      provider: agent.provider,
      model: agent.model,
      model_parameters: agent.model_parameters,
    };
  };
}
