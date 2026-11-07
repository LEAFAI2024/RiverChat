import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { useAtom } from 'jotai';
import * as Ariakit from '@ariakit/react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DropdownPopup, useToastContext } from '@librechat/client';
import { Archive, ArchiveRestore, Check, Ellipsis, Mail, Pencil, X } from 'lucide-react';
import { dataService, QueryKeys, resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import type { AssistantFaceMood } from '~/components/UnifiedSidebar/AssistantFaceIcon';
import {
  useArchiveConvoMutation,
  useGetStartupConfig,
  useMarkConversationUnreadMutation,
} from '~/data-provider';
import {
  bootstrapMasterConversation,
  masterConversationKey,
} from '~/data-provider/Leaf/masterBootstrap';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { assistantNameAtom } from '~/components/UnifiedSidebar/assistantState';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import useNavigateToConvo from '~/hooks/Conversations/useNavigateToConvo';
import { getLeafRequestRoom } from '~/data-provider/Leaf/requestRoom';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { getNewConversationDraftToken } from '~/utils';
import { useAuthContext } from '~/hooks/AuthContext';
import { NotificationSeverity } from '~/common';
import { isConversationUnseen } from '~/utils';
import { useLocalize } from '~/hooks';

type PrimaryAssistantProps = {
  onNavigate: () => void;
  mood?: AssistantFaceMood;
  compact?: boolean;
  statusLabel?: string;
  masterId?: string | null;
};

/** A fixed entry point for the primary LEAF assistant, separate from chat search and history. */
const PrimaryAssistant = forwardRef<{ open: () => void }, PrimaryAssistantProps>(
  function PrimaryAssistant(
    { onNavigate, mood = 'neutral', compact = false, statusLabel, masterId }: PrimaryAssistantProps,
    ref,
  ) {
    const localize = useLocalize();
    const { handleNewChatClick } = useNewChat({ onNewChat: onNavigate });
    const { data: startupConfig } = useGetStartupConfig();
    const { navigateToConvo } = useNavigateToConvo();
    const { user } = useAuthContext();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { conversationId: activeId } = useParams();
    const { showToast } = useToastContext();
    const archiveMutation = useArchiveConvoMutation();
    const unreadMutation = useMarkConversationUnreadMutation();
    const [openError, setOpenError] = useState(false);
    const [opening, setOpening] = useState(false);
    const openGeneration = useRef(0);
    const [savedName, setSavedName] = useAtom(assistantNameAtom);
    const [isEditing, setIsEditing] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const masterQuery = useQuery(
      [QueryKeys.conversation, masterId],
      () => dataService.getConversationById(masterId!),
      { enabled: !!masterId, retry: false, staleTime: 30000 },
    );
    const menuId = useId();
    const [draftName, setDraftName] = useState('');
    const nameInputRef = useRef<HTMLInputElement>(null);
    const renameButtonRef = useRef<HTMLButtonElement>(null);
    const wasEditing = useRef(false);
    const defaultName = localize('com_ui_leaf_assistant');
    const label = savedName.trim() || defaultName;

    useEffect(() => {
      const failed = () => setOpenError(true);
      window.addEventListener('leaf:master-claim-failed', failed);
      return () => window.removeEventListener('leaf:master-claim-failed', failed);
    }, []);

    useEffect(() => {
      if (isEditing) {
        nameInputRef.current?.focus();
        nameInputRef.current?.select();
      } else if (wasEditing.current) {
        renameButtonRef.current?.focus();
      }
      wasEditing.current = isEditing;
    }, [isEditing]);

    const startEditing = () => {
      setDraftName(savedName.trim() || defaultName);
      setIsEditing(true);
    };

    const saveName = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const nextName = draftName.trim();
      if (!nextName) {
        return;
      }
      setSavedName(nextName === defaultName ? '' : nextName);
      setIsEditing(false);
    };

    const openMaster = async () => {
      if (!user || user.provider !== 'leaf') return;
      const generation = ++openGeneration.current;
      const initialLocation = window.location.href;
      const initialDraftToken = getNewConversationDraftToken(0);
      const stillWanted = () =>
        generation === openGeneration.current &&
        window.location.href === initialLocation &&
        getNewConversationDraftToken(0) === initialDraftToken;
      const session = captureLeafSession(user.id);
      const selected = getLeafRequestRoom(queryClient, user);
      if (!selected) {
        setOpenError(true);
        return;
      }
      const room = { type: selected.type, groupIds: selected.groupIds };
      setOpenError(false);
      setOpening(true);
      try {
        const result = await dataService.resolveLeafMasterConversation(room);
        if (!stillWanted() || !isLeafSessionCurrent(session)) return;
        const current = getLeafRequestRoom(queryClient, user);
        if (
          !current ||
          current.type !== room.type ||
          current.groupIds.length !== room.groupIds.length ||
          !room.groupIds.every((id) => current.groupIds.includes(id))
        )
          throw new Error('MASTER_SCOPE_CHANGED');
        if (result.conversationId) {
          queryClient.setQueryData(masterConversationKey(user.id, room), result);
          const conversation = await dataService.getConversationById(result.conversationId);
          if (!stillWanted() || !isLeafSessionCurrent(session)) return;
          const latest = getLeafRequestRoom(queryClient, user);
          if (
            !latest ||
            latest.type !== room.type ||
            latest.groupIds.length !== room.groupIds.length ||
            !room.groupIds.every((id) => latest.groupIds.includes(id))
          )
            throw new Error('MASTER_SCOPE_CHANGED');
          navigateToConvo(conversation);
          onNavigate();
        } else {
          const specs = startupConfig?.modelSpecs;
          const spec = specs?.enforce && specs.list?.length === 1 ? specs.list[0] : undefined;
          const model = spec?.preset.model;
          if (
            !spec ||
            resolveModelSpecEndpoint(spec) !== 'openAI' ||
            typeof model !== 'string' ||
            !model
          )
            throw new Error('MASTER_MODEL_UNAVAILABLE');
          const created = await bootstrapMasterConversation(room, model);
          if (!stillWanted() || !isLeafSessionCurrent(session)) return;
          const claimed = await dataService.claimLeafMasterConversation(
            room,
            created.conversationId!,
          );
          if (!stillWanted() || !isLeafSessionCurrent(session)) return;
          queryClient.setQueryData(masterConversationKey(user.id, room), claimed);
          const target =
            claimed.conversationId === created.conversationId
              ? created
              : await dataService.getConversationById(claimed.conversationId);
          if (!stillWanted() || !isLeafSessionCurrent(session)) return;
          const latest = getLeafRequestRoom(queryClient, user);
          if (
            !latest ||
            latest.type !== room.type ||
            latest.groupIds.length !== room.groupIds.length ||
            !room.groupIds.every((id) => latest.groupIds.includes(id))
          )
            throw new Error('MASTER_SCOPE_CHANGED');
          navigateToConvo(target);
          onNavigate();
        }
      } catch {
        if (generation === openGeneration.current) setOpenError(true);
      } finally {
        if (generation === openGeneration.current) setOpening(false);
      }
    };

    useImperativeHandle(ref, () => ({ open: () => void openMaster() }));

    const openAssistant = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (user?.provider !== 'leaf') {
        handleNewChatClick(event);
        return;
      }
      event.preventDefault();
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      void openMaster();
    };

    const chatEntry = (
      <a
        href="/c/new"
        data-testid="primary-assistant-entry"
        aria-label={label}
        onClick={(event) => void openAssistant(event)}
        aria-busy={opening}
        className={
          compact
            ? 'hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex size-10 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none'
            : 'text-text-primary hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none'
        }
      >
        <AssistantFaceIcon
          mood={mood}
          className={compact ? 'size-7' : 'size-7 shrink-0 md:size-9'}
        />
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
        {isEditing ? (
          <form className="flex h-12 items-center gap-1.5" onSubmit={saveName}>
            <AssistantFaceIcon mood={mood} className="size-7 shrink-0 md:size-9" />
            <input
              ref={nameInputRef}
              className="text-text-primary bg-surface-primary border-border-medium focus:border-border-heavy min-w-0 flex-1 rounded-md border px-2 py-1 text-sm outline-none"
              aria-label={localize('com_ui_leaf_assistant_name_placeholder')}
              maxLength={40}
              required
              pattern=".*\S.*"
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setIsEditing(false);
                }
              }}
            />
            <button
              type="submit"
              className="hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
              aria-label={localize('com_ui_leaf_assistant_save_name')}
            >
              <Check className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
              aria-label={localize('com_ui_leaf_assistant_cancel_rename')}
              onClick={() => setIsEditing(false)}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </form>
        ) : (
          <div className="group flex h-12 items-center gap-1 md:h-11">
            {chatEntry}
            {openError && (
              <span role="alert" className="text-text-secondary text-xs">
                {localize('com_ui_leaf_master_open_failed')}
              </span>
            )}
            <DropdownPopup
              menuId={menuId}
              portal={true}
              className="z-[125]"
              isOpen={menuOpen}
              setIsOpen={setMenuOpen}
              finalFocus={renameButtonRef}
              trigger={
                <Ariakit.MenuButton
                  ref={renameButtonRef}
                  aria-label={localize('com_nav_convo_menu_options')}
                  className="text-text-secondary hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
                >
                  <Ellipsis className="size-4" aria-hidden="true" />
                </Ariakit.MenuButton>
              }
              items={[
                {
                  label: localize('com_ui_mark_unread'),
                  show:
                    !!masterId && activeId !== masterId && !isConversationUnseen(masterQuery.data),
                  disabled: !masterQuery.data || unreadMutation.isLoading,
                  onClick: () => {
                    if (!masterId) return;
                    unreadMutation.mutate(
                      { conversationId: masterId },
                      {
                        onError: () =>
                          showToast({
                            message: localize('com_ui_mark_unread_error'),
                            severity: NotificationSeverity.ERROR,
                            showIcon: true,
                          }),
                      },
                    );
                  },
                  icon: <Mail className="icon-sm text-text-primary mr-2" aria-hidden="true" />,
                },
                {
                  label: localize('com_ui_rename'),
                  onClick: startEditing,
                  icon: <Pencil className="icon-sm text-text-primary mr-2" aria-hidden="true" />,
                },
                {
                  label: localize(
                    masterQuery.data?.isArchived ? 'com_ui_unarchive' : 'com_ui_archive',
                  ),
                  show: !!masterId,
                  disabled: !masterQuery.data || archiveMutation.isLoading,
                  onClick: () => {
                    if (!masterId || !masterQuery.data) return;
                    const isArchived = !masterQuery.data.isArchived;
                    archiveMutation.mutate(
                      { conversationId: masterId, isArchived },
                      {
                        onSuccess: (conversation) => {
                          queryClient.setQueryData(
                            [QueryKeys.conversation, masterId],
                            conversation,
                          );
                          if (isArchived && activeId === masterId) navigate('/c/new');
                        },
                        onError: () =>
                          showToast({
                            message: localize(
                              isArchived ? 'com_ui_archive_error' : 'com_ui_unarchive_error',
                            ),
                            severity: NotificationSeverity.ERROR,
                            showIcon: true,
                          }),
                      },
                    );
                  },
                  icon: masterQuery.data?.isArchived ? (
                    <ArchiveRestore className="icon-sm mr-2" aria-hidden="true" />
                  ) : (
                    <Archive className="icon-sm mr-2" aria-hidden="true" />
                  ),
                },
              ]}
            />
          </div>
        )}
      </div>
    );
  },
);

export default PrimaryAssistant;
