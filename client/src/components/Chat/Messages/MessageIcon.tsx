import { useMemo, memo } from 'react';
import { getEndpointField } from 'librechat-data-provider';
import type { Assistant, Agent, TMessage } from 'librechat-data-provider';
import type { TMessageIcon } from '~/common';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useAgentsMapContext } from '~/Providers/AgentsMapContext';
import ConvoIconURL from '~/components/Endpoints/ConvoIconURL';
import AgentAppearance from '~/components/Agents/Appearance';
import { useShareContext } from '~/Providers/ShareContext';
import { useGetEndpointsQuery } from '~/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import Icon from '~/components/Endpoints/Icon';
import { isImageURL } from '~/utils/icons';
import { getIconEndpoint } from '~/utils';

type MessageIconProps = {
  iconData?: TMessageIcon;
  assistant?: Assistant;
  agent?: Agent;
  socialAgent?: Agent;
  socialSource?: TMessage['socialSource'];
  conversationAgentId?: string;
};

/**
 * Compares only the fields MessageIcon actually renders.
 * Agent IDs are compared because the saved appearance is selected by Agent ID.
 */
export function arePropsEqual(prev: MessageIconProps, next: MessageIconProps): boolean {
  const checks: [unknown, unknown][] = [
    [prev.iconData?.endpoint, next.iconData?.endpoint],
    [prev.iconData?.model, next.iconData?.model],
    [prev.iconData?.iconURL, next.iconData?.iconURL],
    [prev.iconData?.modelLabel, next.iconData?.modelLabel],
    [prev.iconData?.isCreatedByUser, next.iconData?.isCreatedByUser],
    [prev.socialSource?.kind, next.socialSource?.kind],
    [prev.socialSource?.agentId, next.socialSource?.agentId],
    [prev.socialSource?.agentName, next.socialSource?.agentName],
    [prev.agent?.name, next.agent?.name],
    [prev.agent?.avatar?.filepath, next.agent?.avatar?.filepath],
    [prev.agent?.id, next.agent?.id],
    [prev.socialAgent?.name, next.socialAgent?.name],
    [prev.socialAgent?.id, next.socialAgent?.id],
    [prev.socialAgent?.avatar?.filepath, next.socialAgent?.avatar?.filepath],
    [prev.assistant?.name, next.assistant?.name],
    [prev.assistant?.metadata?.avatar, next.assistant?.metadata?.avatar],
    [prev.conversationAgentId, next.conversationAgentId],
  ];

  for (const [prevVal, nextVal] of checks) {
    if (prevVal !== nextVal) {
      return false;
    }
  }
  return true;
}

const MessageIcon = memo(
  ({
    iconData,
    assistant,
    agent,
    socialAgent,
    socialSource,
    conversationAgentId,
  }: MessageIconProps) => {
    const { isSharedConvo } = useShareContext();
    const { data: endpointsConfig } = useGetEndpointsQuery({ enabled: isSharedConvo !== true });
    const { user } = useAuthContext();
    const agentsMap = useAgentsMapContext();
    const lifecycle = useOptionalLeafLifecycle();
    const masterAgentId = lifecycle?.context.data?.masterAgentId;
    const masterAgent = masterAgentId ? agentsMap?.[masterAgentId] : undefined;
    const savedMasterAgent = masterAgent?.id === masterAgentId ? masterAgent : undefined;

    const agentName = agent?.name ?? '';
    const agentAvatar = agent?.avatar?.filepath ?? '';
    const assistantName = assistant?.name ?? '';
    const assistantAvatar = assistant?.metadata?.avatar ?? '';
    let avatarURL = '';
    if (assistant) {
      avatarURL = assistantAvatar;
    } else if (agent) {
      avatarURL = agentAvatar;
    }

    const iconURL = iconData?.iconURL;
    const endpoint = useMemo(
      () => getIconEndpoint({ endpointsConfig, iconURL, endpoint: iconData?.endpoint }),
      [endpointsConfig, iconURL, iconData?.endpoint],
    );

    const endpointIconURL = useMemo(
      () => getEndpointField(endpointsConfig, endpoint, 'iconURL'),
      [endpointsConfig, endpoint],
    );

    if (socialSource?.kind === 'openim') {
      const sourceAgent =
        socialAgent?.id === socialSource.agentId
          ? socialAgent
          : agent?.id === socialSource.agentId
            ? agent
            : undefined;
      return (
        <span
          className="flex size-6 items-center justify-center"
          title={sourceAgent?.name ?? socialSource.agentName}
        >
          {sourceAgent ? (
            <AgentAppearance agent={sourceAgent} size="icon" />
          ) : (
            <AssistantFaceIcon size={20} mood="neutral" className="size-5" />
          )}
        </span>
      );
    }

    if (iconData?.isCreatedByUser !== true && agent) {
      return <AgentAppearance agent={agent} size="icon" />;
    }

    if (
      savedMasterAgent &&
      conversationAgentId === masterAgentId &&
      iconData?.isCreatedByUser !== true
    ) {
      return <AgentAppearance agent={savedMasterAgent} size="icon" />;
    }

    if (user?.provider === 'leaf' && iconData?.isCreatedByUser !== true) {
      return <AssistantFaceIcon size={24} mood="neutral" className="size-6" />;
    }

    if (iconData?.isCreatedByUser !== true && isImageURL(iconURL)) {
      return (
        <ConvoIconURL
          iconURL={iconURL}
          modelLabel={iconData?.modelLabel}
          context="message"
          assistantAvatar={assistantAvatar}
          agentAvatar={agentAvatar}
          assistantName={assistantName}
          agentName={agentName}
        />
      );
    }

    return (
      <Icon
        isCreatedByUser={iconData?.isCreatedByUser ?? false}
        endpoint={endpoint}
        iconURL={avatarURL || endpointIconURL}
        endpointsConfig={endpointsConfig}
        model={iconData?.model}
        assistantName={assistantName}
        agentName={agentName}
        size={28.8}
      />
    );
  },
  arePropsEqual,
);

MessageIcon.displayName = 'MessageIcon';

export default MessageIcon;
