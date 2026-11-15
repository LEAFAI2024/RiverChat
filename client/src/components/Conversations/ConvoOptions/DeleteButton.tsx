import React, { useCallback, useRef } from 'react';
import { Trans } from 'react-i18next';
import { QueryKeys } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Button,
  Spinner,
  OGDialog,
  OGDialogClose,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
  useToastContext,
} from '@librechat/client';
import type { TMessage } from 'librechat-data-provider';
import {
  captureArchiveSession,
  isArchiveSessionCurrent,
  leaveRemovedChat,
  useConversationRouteRevision,
} from '~/hooks/Conversations/archiveDestination';
import { captureConversationNavigationEpoch } from '~/hooks/Conversations/useNavigateToConvo';
import { useDeleteConversationMutation } from '~/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize, useNewConvo } from '~/hooks';
import { NotificationSeverity } from '~/common';

type DeleteButtonProps = {
  conversationId: string;
  retainView: () => void;
  title: string;
  showDeleteDialog?: boolean;
  setShowDeleteDialog?: (value: boolean) => void;
  triggerRef?: React.RefObject<HTMLButtonElement>;
  setMenuOpen?: (open: boolean) => void;
  currentConversationId?: string;
  /** Read when the delete settles, for callers whose dialog outlives the route it was opened on. */
  getCurrentConversationId?: () => string | undefined;
};

export function DeleteConversationDialog({
  setShowDeleteDialog,
  conversationId,
  currentConversationId,
  getCurrentConversationId,
  setMenuOpen,
  retainView,
  title,
}: {
  setMenuOpen?: (open: boolean) => void;
  setShowDeleteDialog: (value: boolean) => void;
  conversationId: string;
  currentConversationId?: string;
  getCurrentConversationId?: () => string | undefined;
  retainView: () => void;
  title: string;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToastContext();
  const { newConversation } = useNewConvo();
  const { user } = useAuthContext();
  const accountRef = useRef(user?.id);
  accountRef.current = user?.id;
  const providerRef = useRef(user?.provider);
  providerRef.current = user?.provider;
  const { conversationId: routeConversationId } = useParams();
  const currentConvoId = currentConversationId ?? routeConversationId;
  const routeRevision = useConversationRouteRevision(currentConvoId);
  const currentConvoRef = useRef(currentConvoId);
  currentConvoRef.current = currentConvoId;
  const attempts = useRef(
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
      const initial = attempts.current.get(vars);
      attempts.current.delete(vars);
      if (
        !initial ||
        !initial.accountId ||
        initial.accountId !== accountRef.current ||
        !isArchiveSessionCurrent(initial.session)
      )
        return;
      setShowDeleteDialog(false);
      const openConvoId = getCurrentConversationId
        ? getCurrentConversationId()
        : currentConvoRef.current;
      if (
        openConvoId === conversationId &&
        routeRevision.current.revision === initial.revision &&
        captureConversationNavigationEpoch() === initial.navigationEpoch &&
        window.location.href === initial.location
      ) {
        leaveRemovedChat(providerRef.current, navigate, newConversation);
      }
      setMenuOpen?.(false);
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

  const confirmDelete = useCallback(() => {
    const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
    const thread_id = messages?.[messages.length - 1]?.thread_id;
    const endpoint = messages?.[messages.length - 1]?.endpoint;

    const vars = { conversationId, thread_id, endpoint, source: 'button' as const };
    attempts.current.set(vars, {
      accountId: user?.id,
      session: captureArchiveSession(user?.id, user?.provider),
      revision: routeRevision.current.revision,
      navigationEpoch: captureConversationNavigationEpoch(),
      location: window.location.href,
    });
    deleteMutation.mutate(vars);
  }, [conversationId, deleteMutation, queryClient, user?.id, routeRevision]);

  return (
    <OGDialogContent
      id="delete-conversation-dialog"
      className="w-11/12 max-w-md"
      showCloseButton={false}
      aria-describedby="delete-conversation-description"
    >
      <OGDialogHeader>
        <OGDialogTitle>{localize('com_ui_delete_conversation')}</OGDialogTitle>
      </OGDialogHeader>
      <div id="delete-conversation-description" className="w-full truncate">
        <Trans
          i18nKey="com_ui_delete_confirm_strong"
          values={{ title }}
          components={{ strong: <strong /> }}
        />
      </div>
      <div className="flex justify-end gap-4 pt-4">
        <OGDialogClose asChild>
          <Button aria-label="cancel" variant="outline">
            {localize('com_ui_cancel')}
          </Button>
        </OGDialogClose>
        <Button variant="destructive" onClick={confirmDelete} disabled={deleteMutation.isLoading}>
          {deleteMutation.isLoading ? <Spinner /> : localize('com_ui_delete')}
        </Button>
      </div>
    </OGDialogContent>
  );
}

export default function DeleteButton({
  conversationId,
  currentConversationId,
  getCurrentConversationId,
  retainView,
  title,
  setMenuOpen,
  showDeleteDialog,
  setShowDeleteDialog,
  triggerRef,
}: DeleteButtonProps) {
  if (showDeleteDialog === undefined || setShowDeleteDialog === undefined) {
    return null;
  }

  if (!conversationId) {
    return null;
  }

  return (
    <OGDialog open={showDeleteDialog!} onOpenChange={setShowDeleteDialog!} triggerRef={triggerRef}>
      <DeleteConversationDialog
        setShowDeleteDialog={setShowDeleteDialog}
        conversationId={conversationId}
        currentConversationId={currentConversationId}
        getCurrentConversationId={getCurrentConversationId}
        setMenuOpen={setMenuOpen}
        retainView={retainView}
        title={title}
      />
    </OGDialog>
  );
}
