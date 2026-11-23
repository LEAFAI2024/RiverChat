import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailChatResolution, PrivateEmailSourceDiagnostic } from './attachment';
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
  diagnostic?: (event: PrivateEmailSourceDiagnostic) => void;
}): PrivateEmailChatResolver {
  const { port } = deps;
  const diagnose = (reason: string, code: 'EMAIL_SOURCE_DENIED' | 'EMAIL_SOURCE_UNAVAILABLE', fields?: string[]) => {
    try {
      deps.diagnostic?.({ stage: 'chat_resolution', code, reason, ...(fields && { fields }) });
    } catch {
      // Diagnostics must not change authorization or source resolution.
    }
  };
  const sources = createPrivateEmailAttachmentService({ key: deps.key, read: port.read, diagnostic: deps.diagnostic });
  const resolve: PrivateEmailChatResolver = async (projectId, conversationId, handles) => {
    const denied = { ok: false as const, code: 'EMAIL_SOURCE_DENIED' as const };
    let operation = 'authorize_read';
    try {
      await port.authorizeRead();
      operation = 'check_chat_access';
      if (!(await port.canUseContext(projectId, conversationId))) {
        diagnose('chat_access_denied', denied.code);
        return denied;
      }
      operation = 'resolve_chat_context';
      const selected = await port.resolveContext(projectId, conversationId);
      const actor = { ...selected.actor };
      const { mailboxId } = selected;
      const scopeFields = [
        ...(actor.surface !== 'ai' ? ['surface'] : []),
        ...(actor.projectId !== projectId ? ['projectId'] : []),
        ...(actor.conversationId !== conversationId ? ['conversationId'] : []),
        ...(!mailboxId ? ['mailboxId'] : []),
      ];
      if (scopeFields.length > 0) {
        diagnose('chat_scope_mismatch', denied.code, scopeFields);
        return denied;
      }
      const canAttach = async (candidate: PrivateEmailActor) => {
        operation = 'revalidate_chat_access';
        await port.authorizeRead();
        if (!(await port.canUseContext(projectId, conversationId))) return false;
        const current = await port.resolveContext(projectId, conversationId);
        const fields = [
          ...(current.mailboxId !== mailboxId ? ['mailboxId'] : []),
          ...(current.actor.userId !== actor.userId ? ['userId'] : []),
          ...(current.actor.tenantId !== actor.tenantId ? ['tenantId'] : []),
          ...(current.actor.sessionId !== actor.sessionId ? ['sessionId'] : []),
          ...(current.actor.surface !== 'ai' ? ['surface'] : []),
          ...(current.actor.projectId !== projectId ? ['projectId'] : []),
          ...(current.actor.conversationId !== conversationId ? ['conversationId'] : []),
          ...(candidate.userId !== actor.userId ? ['candidate.userId'] : []),
          ...(candidate.tenantId !== actor.tenantId ? ['candidate.tenantId'] : []),
          ...(candidate.sessionId !== actor.sessionId ? ['candidate.sessionId'] : []),
        ];
        if (fields.length > 0) diagnose('chat_context_mismatch', denied.code, fields);
        return fields.length === 0;
      };
      operation = 'resolve_source_handles';
      return sources.resolveForChat(actor, handles, {
        mailboxId,
        canAttach,
        protectConversation: async () => {
          operation = 'protect_conversation';
          return port.protectConversation(projectId, conversationId);
        },
      });
    } catch (error) {
      diagnose(`${operation}_failed`, 'EMAIL_SOURCE_UNAVAILABLE');
      throw error;
    }
  };
  return resolve;
}
