import type { LeafConversationStore } from '../login/conversations';
import type { LeafFoundation } from '../foundation/service';
import type { LeafLoginBridge } from '../login/bridge';
import type { AuthContext } from '../foundation/types';
import type { PrivateEmailActor } from './private';
import { FoundationError } from '../foundation/types';

type Dependencies = {
  bridge: Pick<LeafLoginBridge, 'context'>;
  conversations: Pick<LeafConversationStore, 'get'>;
  foundation: Pick<LeafFoundation, 'verifyUserGroupAccess'>;
  isEmailGroupAllowed: (context: AuthContext, groupId: string) => Promise<boolean>;
  isOwnerPrivateConversation: (scope: {
    tenantId: string;
    userId: string;
    projectId: string | null;
    conversationId: string;
  }) => Promise<boolean>;
};

/** Match the chat binding to the currently selected PMS Project, including pilot restrictions. */
export function createPrivateEmailSelectedGroupCheck(deps: {
  foundation: Pick<LeafFoundation, 'getSavedRoom'>;
  pilot?: {
    mailboxAddressForOwner: (owner: { tenantId: string; userId: string }) => string | undefined;
    authorizeProject: (context: AuthContext, groupId: string) => Promise<void>;
  };
}) {
  return async (context: AuthContext, groupId: string): Promise<boolean> => {
    const selected = await deps.foundation.getSavedRoom(context);
    if (
      !selected ||
      selected.type !== 'single' ||
      selected.state !== 'READY' ||
      selected.groupIds.length !== 1 ||
      selected.groupIds[0] !== groupId
    )
      return false;
    if (
      deps.pilot?.mailboxAddressForOwner({
        tenantId: context.tenantId,
        userId: context.riverUserId,
      })
    ) {
      await deps.pilot.authorizeProject(context, groupId);
    }
    return true;
  };
}

/** Verify chat workspace ownership and the conversation's separate PMS group binding. */
export function createPrivateEmailAiProjectCheck(deps: Dependencies) {
  return async (actor: PrivateEmailActor): Promise<boolean> => {
    if (
      actor.surface !== 'ai' ||
      !actor.tenantId ||
      !actor.userId ||
      (actor.projectId !== null &&
        (typeof actor.projectId !== 'string' ||
          !actor.projectId.trim() ||
          actor.projectId.trim() !== actor.projectId)) ||
      !actor.conversationId ||
      !/^[a-f0-9]{64}$/.test(actor.sessionId)
    )
      return false;
    try {
      const context = await deps.bridge.context(actor.userId, actor.sessionId);
      if (
        context.tenantId !== actor.tenantId ||
        context.riverUserId !== actor.userId ||
        context.sessionId !== actor.sessionId
      )
        return false;
      const [privateConversation, room] = await Promise.all([
        deps.isOwnerPrivateConversation({
          tenantId: actor.tenantId,
          userId: actor.userId,
          projectId: actor.projectId,
          conversationId: actor.conversationId,
        }),
        deps.conversations.get(context, actor.conversationId),
      ]);
      if (
        privateConversation !== true ||
        !room ||
        room.state !== 'READY' ||
        room.type !== 'single' ||
        room.groupIds.length !== 1 ||
        !room.groupIds[0]
      )
        return false;
      const [membership, emailGroupAllowed] = await Promise.all([
        deps.foundation.verifyUserGroupAccess(
          {
            tenantId: context.tenantId,
            userId: context.riverUserId,
            leafUserId: context.leafUserId,
          },
          room.groupIds[0],
        ),
        deps.isEmailGroupAllowed(context, room.groupIds[0]),
      ]);
      return membership === true && emailGroupAllowed === true;
    } catch (error) {
      if (
        error instanceof FoundationError &&
        (error.code === 'SESSION_INVALID' ||
          error.code === 'ACCESS_NO_GROUP_ACCESS' ||
          error.code === 'INVALID_CONVERSATION_ID' ||
          error.code === 'LEAF_FEATURE_DENIED')
      )
        return false;
      throw error;
    }
  };
}

/** First-turn admission uses the conversation's captured PMS binding, never a chat-folder ID. */
export function createPrivateEmailConversationGroupCheck(
  deps: Pick<Dependencies, 'conversations' | 'foundation' | 'isEmailGroupAllowed'>,
): (context: AuthContext, conversationId: string, groupId: string) => Promise<boolean> {
  return async (context, conversationId, groupId) => {
    const [room, selected] = await Promise.all([
      deps.conversations.get(context, conversationId),
      deps.isEmailGroupAllowed(context, groupId),
    ]);
    if (
      !selected ||
      !room ||
      room.state !== 'READY' ||
      room.type !== 'single' ||
      room.groupIds.length !== 1 ||
      room.groupIds[0] !== groupId
    )
      return false;
    return deps.foundation.verifyUserGroupAccess(
      { tenantId: context.tenantId, userId: context.riverUserId, leafUserId: context.leafUserId },
      groupId,
    );
  };
}
