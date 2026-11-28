import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { Ellipsis, Mail, MessagesSquare, UsersRound } from 'lucide-react';
import { DropdownPopup, Spinner, useToastContext } from '@librechat/client';
import type { Agent } from 'librechat-data-provider';
import type { AssistantFaceMood } from '~/components/UnifiedSidebar/AssistantFaceIcon';
import {
  suppressConversationSeen,
  clearConversationSeenSuppression,
} from '~/hooks/Conversations/unreadSuppression';
import { useActiveJobs, useMarkConversationUnreadMutation } from '~/data-provider';
import useMasterConversation from '~/data-provider/Leaf/useMasterConversation';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { openSocialRoomCreateDialog } from '~/components/Social/events';
import AgentAppearance from '~/components/Agents/Appearance';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { useAuthContext } from '~/hooks/AuthContext';
import { NotificationSeverity } from '~/common';
import { isConversationUnseen } from '~/utils';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type PrimaryAssistantProps = {
  onNavigate: () => void;
  mood?: AssistantFaceMood;
  compact?: boolean;
  statusLabel?: string;
  masterId?: string | null;
  masterAgentId?: string | null;
};

/** A fixed entry point for the primary LEAF assistant, separate from chat search and history. */
const PrimaryAssistant = forwardRef<{ open: () => void }, PrimaryAssistantProps>(
  function PrimaryAssistant(
    {
      onNavigate,
      mood = 'neutral',
      compact = false,
      statusLabel,
      masterId,
      masterAgentId,
    }: PrimaryAssistantProps,
    ref,
  ) {
    const localize = useLocalize();
    const navigate = useNavigate();
    const { handleNewChatClick } = useNewChat({ onNewChat: onNavigate });
    const { user } = useAuthContext();
    const { conversationId: activeId } = useParams();
    const { showToast } = useToastContext();
    const unreadMutation = useMarkConversationUnreadMutation();
    const { data: activeJobsData } = useActiveJobs();
    const {
      open: openMaster,
      openError,
      setOpenError,
      opening,
    } = useMasterConversation(onNavigate);
    const [menuOpen, setMenuOpen] = useState(false);
    const masterQuery = useQuery(
      [QueryKeys.conversation, masterId],
      () => dataService.getConversationById(masterId!),
      { enabled: !!masterId, retry: false, staleTime: 30000 },
    );
    const menuId = useId();
    const menuButtonRef = useRef<HTMLButtonElement>(null);
    const label = localize('com_ui_leaf_assistant');
    const isGenerating =
      opening || (!!masterId && activeJobsData?.activeJobIds.includes(masterId) === true);
    const assistantAvatar = (className: string) =>
      masterAgentId ? (
        <AgentAppearance
          agent={{ id: masterAgentId, name: 'LEAF Assistant' } as Agent}
          size="sidebar"
        />
      ) : (
        <AssistantFaceIcon animated mood={mood} className={className} />
      );

    useEffect(() => {
      const failed = () => setOpenError(true);
      window.addEventListener('leaf:master-claim-failed', failed);
      return () => window.removeEventListener('leaf:master-claim-failed', failed);
    }, [setOpenError]);

    useImperativeHandle(ref, () => ({ open: () => void openMaster() }));
    useEffect(() => {
      const open = () => void openMaster();
      window.addEventListener('leaf:open-master', open);
      return () => window.removeEventListener('leaf:open-master', open);
    });

    const openAssistant = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (user?.provider !== 'leaf') {
        handleNewChatClick(event);
        return;
      }
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      void openMaster();
    };

    const chatEntry = (
      <a
        href="/c/new"
        data-testid="primary-assistant-entry"
        aria-label={`${label}${isGenerating ? `, ${localize('com_ui_generating')}` : ''}`}
        aria-current={masterId && activeId === masterId ? 'page' : undefined}
        onClick={(event) => void openAssistant(event)}
        aria-busy={isGenerating}
        className={cn(
          'relative',
          masterId && activeId === masterId
            ? 'bg-surface-nav-selected before:bg-text-primary before:absolute before:top-1 before:bottom-1 before:left-0 before:w-0.5 before:rounded-full'
            : 'hover:bg-surface-nav-hover',
          compact
            ? 'focus-visible:ring-border-heavy flex size-10 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none'
            : 'text-text-primary focus-visible:ring-border-heavy flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none',
        )}
      >
        <span
          data-testid="primary-assistant-running-avatar"
          className={cn(
            'relative flex shrink-0 items-center justify-center',
            isGenerating && 'convo-running-avatar',
          )}
        >
          <span className={compact ? 'size-7' : 'size-7 shrink-0 md:size-9'}>
            {assistantAvatar('size-full')}
          </span>
          {isGenerating && (
            <Spinner
              size={34}
              strokeWidth={1.9}
              bgOpacity={0.14}
              className="pointer-events-none absolute top-1/2 left-1/2 size-[2.125rem] -translate-x-1/2 -translate-y-1/2"
            />
          )}
        </span>
        {!compact && <span className="truncate">{label}</span>}
        {isConversationUnseen(masterQuery.data) && (
          <span
            className="bg-surface-active size-2 shrink-0 rounded-full"
            aria-label={localize('com_ui_unread')}
          />
        )}
      </a>
    );
    if (compact) {
      return (
        <div className="relative">
          {chatEntry}
          {openError && (
            <span role="alert" className="text-text-secondary text-xs">
              {localize('com_ui_leaf_master_open_failed')}
            </span>
          )}
          <span role="status" className="sr-only">
            {statusLabel}
          </span>
        </div>
      );
    }

    return (
      <div className="shrink-0 px-3 pb-1">
        <div className="group flex h-12 items-center gap-1 md:h-11">
          {chatEntry}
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
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </Ariakit.MenuButton>
            }
            items={[
              ...(user?.provider === 'leaf'
                ? [
                    {
                      label: localize('com_social_rooms_new_chat'),
                      onClick: () => {
                        setMenuOpen(false);
                        openSocialRoomCreateDialog();
                        onNavigate();
                      },
                      icon: (
                        <UsersRound className="icon-sm text-text-primary mr-2" aria-hidden="true" />
                      ),
                    },
                    {
                      label: localize('com_social_rooms_title'),
                      onClick: () => {
                        setMenuOpen(false);
                        navigate('/social/rooms');
                        onNavigate();
                      },
                      icon: (
                        <MessagesSquare
                          className="icon-sm text-text-primary mr-2"
                          aria-hidden="true"
                        />
                      ),
                    },
                  ]
                : []),
              {
                label: localize('com_ui_mark_unread'),
                disabled:
                  !masterQuery.data ||
                  isConversationUnseen(masterQuery.data) ||
                  unreadMutation.isLoading,
                onClick: () => {
                  if (!masterId) return;
                  const keepUnreadWhileOpen = activeId === masterId;
                  if (keepUnreadWhileOpen) {
                    suppressConversationSeen(masterId);
                  }
                  unreadMutation.mutate(
                    { conversationId: masterId },
                    {
                      onError: () => {
                        if (keepUnreadWhileOpen) {
                          clearConversationSeenSuppression(masterId);
                        }
                        showToast({
                          message: localize('com_ui_mark_unread_error'),
                          severity: NotificationSeverity.ERROR,
                          showIcon: true,
                        });
                      },
                    },
                  );
                },
                icon: <Mail className="icon-sm text-text-primary mr-2" aria-hidden="true" />,
              },
            ]}
          />
        </div>
        {openError && (
          <p role="alert" className="text-text-secondary px-2.5 pb-1 text-xs">
            {localize('com_ui_leaf_master_open_failed')}
          </p>
        )}
      </div>
    );
  },
);

export default PrimaryAssistant;
