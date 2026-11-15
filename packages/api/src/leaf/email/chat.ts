import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailChatResolution } from './attachment';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailAttachmentService } from './attachment';

export type PrivateEmailChatResolver = (
  projectId: string | null,
  conversationId: string,
  handles: unknown,
) => Promise<PrivateEmailChatResolution>;

/** Resolves signed selections using the current request's identity, mailbox and Project. */
export function createPrivateEmailChatResolver(deps: {
  key: Buffer;
  port: PrivateEmailAssistantPort;
}): PrivateEmailChatResolver {
  const { port } = deps;
  const sources = createPrivateEmailAttachmentService({ key: deps.key, read: port.read });
  const resolve: PrivateEmailChatResolver = async (projectId, conversationId, handles) => {
    const denied = { ok: false as const, code: 'EMAIL_SOURCE_DENIED' as const };
    await port.authorizeRead();
    if (!(await port.canUseContext(projectId, conversationId))) return denied;
    const selected = await port.resolveContext(projectId, conversationId);
    const actor = { ...selected.actor };
    const { mailboxId } = selected;
    if (
      actor.surface !== 'ai' ||
      actor.projectId !== projectId ||
      actor.conversationId !== conversationId
    )
      return denied;
    const canAttach = async (candidate: PrivateEmailActor) => {
      await port.authorizeRead();
      if (!(await port.canUseContext(projectId, conversationId))) return false;
      const current = await port.resolveContext(projectId, conversationId);
      return (
        current.mailboxId === mailboxId &&
        current.actor.userId === actor.userId &&
        current.actor.tenantId === actor.tenantId &&
        current.actor.sessionId === actor.sessionId &&
        current.actor.surface === 'ai' &&
        current.actor.projectId === projectId &&
        current.actor.conversationId === conversationId &&
        candidate.userId === actor.userId &&
        candidate.tenantId === actor.tenantId &&
        candidate.sessionId === actor.sessionId
      );
    };
    return sources.resolveForChat(actor, handles, {
      mailboxId,
      canAttach,
      protectConversation: () => port.protectConversation(projectId, conversationId),
    });
  };
  return resolve;
}
