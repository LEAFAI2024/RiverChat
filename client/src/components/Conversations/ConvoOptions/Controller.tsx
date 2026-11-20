import { useRef, useCallback, useLayoutEffect } from 'react';
import { QueryKeys } from 'librechat-data-provider';
import { useToastContext } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router-dom';
import type { MouseEvent, MutableRefObject } from 'react';
import type { TMessage } from 'librechat-data-provider';
import {
  leaveArchivedChat,
  leaveRemovedChat,
  captureArchiveSession,
  isArchiveSessionCurrent,
  useConversationRouteRevision,
} from '~/hooks/Conversations/archiveDestination';
import {
  useDeleteConversationMutation,
  useArchiveConvoMutation,
  usePinConversationMutation,
  useMarkConversationUnreadMutation,
} from '~/data-provider';
import {
  suppressConversationSeen,
  clearConversationSeenSuppression,
} from '~/hooks/Conversations/unreadSuppression';
import { captureConversationNavigationEpoch } from '~/hooks/Conversations/useNavigateToConvo';
import { useChatContext, useLiveAnnouncer } from '~/Providers';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize, useNewConvo } from '~/hooks';
import { NotificationSeverity } from '~/common';

export type ConvoMenuHandlers = {
  pin: () => void;
  markUnread: () => void;
  archive: (e?: MouseEvent) => void;
  instantDelete: (e: MouseEvent) => void;
};

export type ConvoMenuLoading = {
  pin: boolean;
  markUnread: boolean;
  archive: boolean;
  delete: boolean;
};

/**
 * The part of a row's overflow menu that costs something: four mutations, the route, the
 * chat context and the new-conversation machinery. The menu's trigger stays mounted on every
 * row the pointer reaches, so it cannot carry these; they mount here only once the menu is
 * used and publish their handlers through `handlersRef` for the trigger's items to call.
 */
function ConvoMenuController({
  conversationId,
  isPinned,
  isArchived,
  retainView,
  setIsPopoverActive,
  handlersRef,
  onLoadingChange,
}: {
  conversationId: string | null;
  isPinned: boolean;
  isArchived: boolean;
  retainView: () => void;
  setIsPopoverActive: (open: boolean) => void;
  handlersRef: MutableRefObject<ConvoMenuHandlers | null>;
  onLoadingChange: (loading: ConvoMenuLoading) => void;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const providerRef = useRef(user?.provider);
  providerRef.current = user?.provider;
  const accountRef = useRef(user?.id);
  accountRef.current = user?.id;
  const queryClient = useQueryClient();
  const { setConversation } = useChatContext();
  const { showToast } = useToastContext();
  /* Archiving or restoring removes the row from the list that held it, unmounting this
     menu: the announcement has to come from a live region that outlives the row. */
  const { announcePolite } = useLiveAnnouncer();

  const navigate = useNavigate();
  const { conversationId: currentConvoId } = useParams();
  const routeRevision = useConversationRouteRevision(currentConvoId);
  /* A mutation callback outlives the click that made it: the route it should compare
     against is whichever chat is open when the request resolves, not the one that was
     open when the menu item was pressed. */
  const openConvoIdRef = useRef(currentConvoId);
  openConvoIdRef.current = currentConvoId;
  const { newConversation } = useNewConvo();

  const archiveAttempts = useRef(
    new WeakMap<
      object,
      {
        accountId: string | undefined;
        session: ReturnType<typeof captureArchiveSession>;
        revision: number;
        navigationEpoch: number;
        location: string;
      }
    >(),
  );
  const archiveConvoMutation = useArchiveConvoMutation({
    onSuccess: (_data, vars) => {
      const attempt = archiveAttempts.current.get(vars);
      archiveAttempts.current.delete(vars);
      if (
        !attempt ||
        !attempt.accountId ||
        accountRef.current !== attempt.accountId ||
        !isArchiveSessionCurrent(attempt.session)
      )
        return;
      setConversation((prev) =>
        prev?.conversationId === vars.conversationId
          ? { ...prev, isArchived: vars.isArchived }
          : prev,
      );
      announcePolite({
        message: localize(vars.isArchived ? 'com_ui_convo_archived' : 'com_ui_convo_unarchived'),
        isStatus: true,
      });
      if (
        vars.isArchived &&
        openConvoIdRef.current === vars.conversationId &&
        routeRevision.current.revision === attempt.revision &&
        captureConversationNavigationEpoch() === attempt.navigationEpoch &&
        window.location.href === attempt.location
      ) {
        leaveArchivedChat(providerRef.current, navigate, newConversation);
      }
      retainView();
      setIsPopoverActive(false);
    },
    onError: (_error, vars) => {
      const attempt = archiveAttempts.current.get(vars);
      archiveAttempts.current.delete(vars);
      if (!attempt || !isArchiveSessionCurrent(attempt.session)) return;
      showToast({
        message: localize(vars.isArchived ? 'com_ui_archive_error' : 'com_ui_unarchive_error'),
        severity: NotificationSeverity.ERROR,
        showIcon: true,
      });
    },
  });
  const pinConvoMutation = usePinConversationMutation();
  const markUnreadMutation = useMarkConversationUnreadMutation();

  const deleteAttempts = useRef(
    new WeakMap<
      object,
      {
        accountId: string | undefined;
        session: ReturnType<typeof captureArchiveSession>;
        revision: number;
        navigationEpoch: number;
        location: string;
      }
    >(),
  );
  const deleteMutation = useDeleteConversationMutation({
    onSuccess: (_data, vars) => {
      const attempt = deleteAttempts.current.get(vars);
      deleteAttempts.current.delete(vars);
      if (
        !attempt ||
        !attempt.accountId ||
        accountRef.current !== attempt.accountId ||
        !isArchiveSessionCurrent(attempt.session)
      )
        return;
      if (
        openConvoIdRef.current === vars.conversationId &&
        routeRevision.current.revision === attempt.revision &&
        captureConversationNavigationEpoch() === attempt.navigationEpoch &&
        window.location.href === attempt.location
      ) {
        leaveRemovedChat(providerRef.current, navigate, newConversation);
      }
      retainView();
      showToast({
        message: localize('com_ui_convo_delete_success'),
        severity: NotificationSeverity.SUCCESS,
        showIcon: true,
      });
    },
    onError: () => {
      showToast({
        message: localize('com_ui_convo_delete_error'),
        severity: NotificationSeverity.ERROR,
        showIcon: true,
      });
    },
  });

  const instantDelete = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      const convoId = conversationId ?? '';
      if (!convoId) {
        return;
      }

      const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, convoId]);
      const thread_id = messages?.[messages.length - 1]?.thread_id;
      const endpoint = messages?.[messages.length - 1]?.endpoint;
      const vars = { conversationId: convoId, thread_id, endpoint, source: 'button' as const };
      deleteAttempts.current.set(vars, {
        accountId: user?.id,
        session: captureArchiveSession(user?.id, user?.provider),
        revision: routeRevision.current.revision,
        navigationEpoch: captureConversationNavigationEpoch(),
        location: window.location.href,
      });
      deleteMutation.mutate(vars);
    },
    [conversationId, deleteMutation, queryClient, user?.id, user?.provider, routeRevision],
  );

  const archive = useCallback(
    (e?: MouseEvent) => {
      e?.stopPropagation();
      const convoId = conversationId ?? '';
      if (!convoId) {
        return;
      }

      const vars = { conversationId: convoId, isArchived: !isArchived };
      archiveAttempts.current.set(vars, {
        accountId: user?.id,
        session: captureArchiveSession(user?.id, user?.provider),
        revision: routeRevision.current.revision,
        navigationEpoch: captureConversationNavigationEpoch(),
        location: window.location.href,
      });
      archiveConvoMutation.mutate(vars);
    },
    [conversationId, user?.id, user?.provider, routeRevision, isArchived, archiveConvoMutation],
  );

  const pin = useCallback(() => {
    const convoId = conversationId ?? '';
    if (!convoId) {
      return;
    }
    pinConvoMutation.mutate(
      { conversationId: convoId, pinned: !isPinned },
      {
        onSuccess: () => setIsPopoverActive(false),
        onError: () => {
          showToast({
            message: localize(isPinned ? 'com_ui_unpin_error' : 'com_ui_pin_error'),
            severity: NotificationSeverity.ERROR,
            showIcon: true,
          });
        },
      },
    );
  }, [conversationId, isPinned, pinConvoMutation, setIsPopoverActive, showToast, localize]);

  const markUnread = useCallback(() => {
    const convoId = conversationId ?? '';
    if (!convoId) {
      return;
    }
    const keepUnreadWhileOpen = openConvoIdRef.current === convoId;
    if (keepUnreadWhileOpen) {
      suppressConversationSeen(convoId);
    }
    markUnreadMutation.mutate(
      { conversationId: convoId },
      {
        onSuccess: () => setIsPopoverActive(false),
        onError: () => {
          if (keepUnreadWhileOpen) {
            clearConversationSeenSuppression(convoId);
          }
          showToast({
            message: localize('com_ui_mark_unread_error'),
            severity: NotificationSeverity.ERROR,
            showIcon: true,
          });
        },
      },
    );
  }, [conversationId, markUnreadMutation, setIsPopoverActive, showToast, localize]);

  handlersRef.current = { pin, markUnread, archive, instantDelete };

  const pinLoading = pinConvoMutation.isLoading;
  const markUnreadLoading = markUnreadMutation.isLoading;
  const archiveLoading = archiveConvoMutation.isLoading;
  const deleteLoading = deleteMutation.isLoading;
  useLayoutEffect(() => {
    onLoadingChange({
      pin: pinLoading,
      markUnread: markUnreadLoading,
      archive: archiveLoading,
      delete: deleteLoading,
    });
  }, [onLoadingChange, pinLoading, markUnreadLoading, archiveLoading, deleteLoading]);

  return null;
}

export default ConvoMenuController;
