import type { PrivateEmailActor, PrivateMailbox } from './private';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailSendContent } from './sendApproval';

type Scope = {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  mailboxRevision: number;
  mailboxAddress?: string;
};

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

/** A connected private mailbox grants its owner writes; sending additionally requires CRS. */
export function createPrivateEmailWriteAccess(deps: {
  readPort: Pick<PrivateEmailAssistantPort, 'canUseContext' | 'resolveContext'>;
  findMailbox: (actor: PrivateEmailActor, mailboxId: string) => Promise<PrivateMailbox | null>;
}) {
  return async (actor: PrivateEmailActor, mailboxId: string): Promise<Scope | null> => {
    if (
      actor.surface !== 'ai' ||
      !validId(actor.tenantId) ||
      !validId(actor.userId) ||
      (actor.projectId !== null && !validId(actor.projectId)) ||
      !validId(actor.conversationId) ||
      !/^[a-f0-9]{64}$/.test(actor.sessionId) ||
      !validId(mailboxId)
    )
      return null;
    const projectId = actor.projectId;
    const conversationId = actor.conversationId;
    const bound = { ...actor };
    if (!(await deps.readPort.canUseContext(projectId, conversationId))) return null;
    const current = await deps.readPort.resolveContext(projectId, conversationId);
    if (
      current.mailboxId !== mailboxId ||
      current.actor.surface !== 'ai' ||
      current.actor.tenantId !== bound.tenantId ||
      current.actor.userId !== bound.userId ||
      current.actor.sessionId !== bound.sessionId ||
      current.actor.projectId !== bound.projectId ||
      current.actor.conversationId !== bound.conversationId
    )
      return null;
    const mailbox = await deps.findMailbox(bound, mailboxId);
    if (
      !mailbox ||
      mailbox.active !== true ||
      mailbox.id !== mailboxId ||
      mailbox.tenantId !== bound.tenantId ||
      mailbox.ownerUserId !== bound.userId ||
      !Number.isSafeInteger(mailbox.revision) ||
      mailbox.revision < 1
    )
      return null;
    return {
      tenantId: bound.tenantId,
      userId: bound.userId,
      sessionId: bound.sessionId,
      projectId,
      conversationId,
      mailboxId,
      mailboxRevision: mailbox.revision,
      ...(mailbox.emailAddress !== undefined && { mailboxAddress: mailbox.emailAddress }),
    };
  };
}

/** Bind send content and SMTP envelope to the currently connected owner's mailbox identity. */
export function createPrivateEmailSendWriteAuthorization(
  deps: Parameters<typeof createPrivateEmailWriteAccess>[0],
) {
  const authorizeWrite = createPrivateEmailWriteAccess(deps);
  return async (content: PrivateEmailSendContent, sessionId: string): Promise<boolean> => {
    const actor: PrivateEmailActor = {
      tenantId: content.tenantId,
      userId: content.userId,
      sessionId,
      surface: 'ai',
      projectId: content.projectId,
      conversationId: content.conversationId,
    };
    const scope = await authorizeWrite(actor, content.mailboxId);
    return (
      scope !== null &&
      validId(content.from) &&
      validId(content.envelopeFrom) &&
      scope.mailboxRevision === content.mailboxRevision &&
      typeof scope.mailboxAddress === 'string' &&
      scope.mailboxAddress.toLowerCase() === content.from.toLowerCase() &&
      scope.mailboxAddress.toLowerCase() === content.envelopeFrom.toLowerCase()
    );
  };
}
