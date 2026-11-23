import React from 'react';
import * as Ariakit from '@ariakit/react';
import { useParams } from 'react-router-dom';
import { Ellipsis, Mail } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { dataService, EModelEndpoint } from 'librechat-data-provider';
import { DropdownPopup, Spinner, useToastContext } from '@librechat/client';
import type { Agent, TModelSpec, TEndpointsConfig } from 'librechat-data-provider';
import type { FavoriteModel } from '~/store/favorites';
import {
  clearConversationSeenSuppression,
  suppressConversationSeen,
} from '~/hooks/Conversations/unreadSuppression';
import SpecIcon from '~/components/Chat/Menus/Endpoints/components/SpecIcon';
import { getLeafRequestRoom } from '~/data-provider/Leaf/requestRoom';
import { useMarkConversationUnreadMutation } from '~/data-provider';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import UnpinButton from '~/components/Conversations/UnpinButton';
import AgentAppearance from '~/components/Agents/Appearance';
import { useAuthContext } from '~/hooks/AuthContext';
import { useFavorites, useLocalize } from '~/hooks';
import { NotificationSeverity } from '~/common';
import LeafIcon from '~/components/LeafIcon';
import { cn } from '~/utils';

type Kwargs = {
  model?: string;
  agent_id?: string;
  assistant_id?: string;
  spec?: string | null;
};

type FavoriteItemBaseProps = {
  isActive?: boolean;
  isGenerating?: boolean;
  onRemoveFocus?: () => void;
  /** Shortcuts an owning list handles for this row, declared here because this
   *  is the element that takes focus. */
  keyShortcuts?: string;
};

type AgentFavoriteProps = FavoriteItemBaseProps & {
  type: 'agent';
  item: Agent;
  onSelectEndpoint?: (endpoint?: EModelEndpoint | string | null, kwargs?: Kwargs) => void;
  /** Defers special-agent navigation until a mobile sidebar finishes closing. */
  afterNavigation?: (navigate: () => void) => void;
};

type ModelFavoriteProps = FavoriteItemBaseProps & {
  type: 'model';
  item: FavoriteModel;
  onSelectEndpoint?: (endpoint?: EModelEndpoint | string | null, kwargs?: Kwargs) => void;
  endpointsConfig?: TEndpointsConfig;
};

type SpecFavoriteProps = FavoriteItemBaseProps & {
  type: 'spec';
  item: TModelSpec;
  onSelectSpec?: (spec: TModelSpec) => void;
  endpointsConfig?: TEndpointsConfig;
  /** Avatar of the agent the spec targets, used when the spec defines no icon of its own. */
  agentAvatarURL?: string;
};

type FavoriteItemProps = AgentFavoriteProps | ModelFavoriteProps | SpecFavoriteProps;

export default function FavoriteItem(props: FavoriteItemProps) {
  const { onRemoveFocus, keyShortcuts, isActive = false, isGenerating = false } = props;
  const localize = useLocalize();
  const openSpecialAgent = useSpecialAgent();
  const { showToast } = useToastContext();
  const { user } = useAuthContext();
  const queryClient = useQueryClient();
  const { conversationId: activeConversationId } = useParams();
  const markUnreadMutation = useMarkConversationUnreadMutation();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [isResolvingConversation, setIsResolvingConversation] = React.useState(false);
  const menuId = React.useId();
  const menuButtonRef = React.useRef<HTMLButtonElement>(null);
  const { removeFavoriteAgent, removeFavoriteModel, removeFavoriteSpec } = useFavorites();

  const handleSelect = async () => {
    if (props.type === 'agent') {
      try {
        if (await openSpecialAgent(props.item.id, props.afterNavigation)) return;
      } catch {
        showToast({ message: localize('com_ui_error'), severity: NotificationSeverity.ERROR });
        return;
      }
      props.onSelectEndpoint?.(EModelEndpoint.agents, { agent_id: props.item.id });
    } else if (props.type === 'spec') {
      props.onSelectSpec?.(props.item);
    } else {
      props.onSelectEndpoint?.(props.item.endpoint, { model: props.item.model });
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[data-testid="favorite-unpin-button"]')) {
      return;
    }
    handleSelect();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleSelect();
    }
  };

  const handleRemove = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (props.type === 'agent') {
      removeFavoriteAgent(props.item.id);
    } else if (props.type === 'spec') {
      removeFavoriteSpec(props.item.name);
    } else {
      removeFavoriteModel(props.item.model, props.item.endpoint);
    }
    requestAnimationFrame(() => {
      onRemoveFocus?.();
    });
  };

  const handleMarkUnread = async () => {
    if (props.type !== 'agent' || user?.provider !== 'leaf') {
      return;
    }
    const room = getLeafRequestRoom(queryClient, user);
    if (!room) {
      showToast({ message: localize('com_ui_error'), severity: NotificationSeverity.ERROR });
      return;
    }
    setIsResolvingConversation(true);
    try {
      const result = await dataService.resolveLeafSpecialConversation({
        agentId: props.item.id,
        room,
        existingOnly: true,
      });
      if ('kind' in result) {
        showToast({
          message: localize('com_ui_special_agent_no_conversation'),
          severity: NotificationSeverity.ERROR,
        });
        return;
      }
      const conversationId = result.conversationId;
      const keepUnreadWhileOpen = activeConversationId === conversationId;
      if (keepUnreadWhileOpen) {
        suppressConversationSeen(conversationId);
      }
      markUnreadMutation.mutate(
        { conversationId },
        {
          onSuccess: () => setMenuOpen(false),
          onError: () => {
            if (keepUnreadWhileOpen) {
              clearConversationSeenSuppression(conversationId);
            }
            showToast({
              message: localize('com_ui_mark_unread_error'),
              severity: NotificationSeverity.ERROR,
            });
          },
        },
      );
    } catch {
      showToast({ message: localize('com_ui_error'), severity: NotificationSeverity.ERROR });
    } finally {
      setIsResolvingConversation(false);
    }
  };

  const renderIcon = () => {
    if (props.type === 'agent') {
      return (
        <span className="relative mr-2 flex size-7 shrink-0 items-center justify-center md:size-9">
          <span
            data-testid="favorite-running-avatar"
            className={isGenerating ? 'convo-running-avatar' : undefined}
          >
            <AgentAppearance agent={props.item} size="sidebar" />
          </span>
          {isGenerating && (
            <Spinner
              size={44}
              strokeWidth={1.9}
              bgOpacity={0.14}
              className="pointer-events-none absolute top-1/2 left-1/2 size-11 -translate-x-1/2 -translate-y-1/2"
            />
          )}
        </span>
      );
    }
    if (props.type === 'spec') {
      return (
        <div className="mr-2 h-5 w-5">
          <SpecIcon
            currentSpec={props.item}
            endpointsConfig={props.endpointsConfig}
            agentAvatarURL={props.agentAvatarURL}
          />
        </div>
      );
    }
    return (
      <div className="mr-2 h-5 w-5">
        <LeafIcon />
      </div>
    );
  };

  let name: string;
  let typeLabel: string;
  if (props.type === 'agent') {
    name = props.item.name ?? '';
    typeLabel = localize('com_ui_agent');
  } else if (props.type === 'spec') {
    name = props.item.label;
    typeLabel = localize('com_ui_model_spec');
  } else {
    name = props.item.model;
    typeLabel = localize('com_ui_model');
  }
  const ariaLabel =
    `${name} (${typeLabel})` +
    (props.type === 'agent' && isGenerating ? `, ${localize('com_ui_generating')}` : '');

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-busy={props.type === 'agent' ? isGenerating : undefined}
      aria-current={isActive ? 'page' : undefined}
      aria-keyshortcuts={keyShortcuts}
      className={cn(
        'text-text-primary focus-visible:ring-text-primary group relative flex w-full cursor-pointer items-center justify-between rounded-lg p-2 text-sm outline-hidden focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset',
        isActive
          ? 'bg-surface-nav-selected before:bg-text-primary before:absolute before:top-1 before:bottom-1 before:left-0 before:w-0.5 before:rounded-full'
          : 'hover:bg-surface-nav-hover',
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      data-testid="favorite-item"
    >
      <div className="flex flex-1 items-center truncate pr-6">
        {renderIcon()}
        <span className="truncate">{name}</span>
      </div>

      {/* Keep shortcut management separate from opening the agent. */}
      <div className="absolute right-1 flex items-center" onClick={(e) => e.stopPropagation()}>
        {props.type === 'agent' && user?.provider === 'leaf' ? (
          <DropdownPopup
            menuId={menuId}
            portal={true}
            className="z-[125]"
            isOpen={menuOpen}
            setIsOpen={setMenuOpen}
            finalFocus={menuButtonRef}
            trigger={
              <Ariakit.MenuButton
                ref={menuButtonRef}
                aria-label={localize('com_nav_convo_menu_options')}
                className="text-text-secondary hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.stopPropagation();
                  }
                }}
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </Ariakit.MenuButton>
            }
            items={[
              {
                label: localize('com_ui_mark_unread'),
                disabled: markUnreadMutation.isLoading || isResolvingConversation,
                onClick: () => void handleMarkUnread(),
                icon: <Mail className="icon-sm text-text-primary mr-2" aria-hidden="true" />,
              },
            ]}
          />
        ) : (
          <UnpinButton
            testId="favorite-unpin-button"
            onClick={handleRemove}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.stopPropagation();
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
