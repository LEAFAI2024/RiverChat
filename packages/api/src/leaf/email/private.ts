export type PrivateEmailActor = {
  userId: string;
  tenantId: string;
  sessionId: string;
  surface: 'human' | 'ai';
  projectId: string | null;
  /** Only the request-bound AI adapter may provide this owner-scoped conversation ID. */
  conversationId?: string | null;
};

export type PrivateMailbox = {
  id: string;
  tenantId: string;
  ownerUserId: string;
  emailAddress?: string;
  active: boolean;
  /** Repository must increment this for owner, status, address, or credential changes. */
  revision: number;
};

export type PrivateEmailReadResult<T> =
  | {
      ok: true;
      value: T;
      source: {
        classification: 'private_personal';
        tenantId: string;
        ownerUserId: string;
        mailboxId: string;
        mailboxRevision: number;
      };
    }
  | { ok: false; error: { code: 'EMAIL_ACCESS_DENIED' } };

export type PrivateEmailReaderDependencies<TInput, TOutput> = {
  isSessionValid: (actor: PrivateEmailActor) => Promise<boolean>;
  /** Enforce both USE and READ for the current actor. */
  canReadEmail: (actor: PrivateEmailActor) => Promise<boolean>;
  isProjectAllowed: (actor: PrivateEmailActor) => Promise<boolean>;
  /** Verify AI output cannot be stored in shared conversation or memory scope. */
  isPrivateContext: (actor: PrivateEmailActor) => Promise<boolean>;
  findMailbox: (actor: PrivateEmailActor, mailboxId: string) => Promise<PrivateMailbox | null>;
  readMailbox: (mailbox: PrivateMailbox, input: TInput) => Promise<TOutput>;
};

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

/** Actor, AI project and mailbox must come from verified server-side context and repository lookups. */
export function createPrivateEmailReader<TInput, TOutput>(
  deps: PrivateEmailReaderDependencies<TInput, TOutput>,
) {
  const denied = (): PrivateEmailReadResult<TOutput> => ({
    ok: false,
    error: { code: 'EMAIL_ACCESS_DENIED' },
  });

  async function check(
    actor: PrivateEmailActor,
    mailboxId: string,
  ): Promise<PrivateMailbox | null> {
    const [sessionValid, canRead, projectAllowed, privateContext, mailbox] = await Promise.all([
      deps.isSessionValid(actor),
      deps.canReadEmail(actor),
      actor.surface === 'ai' ? deps.isProjectAllowed(actor) : Promise.resolve(true),
      actor.surface === 'ai' ? deps.isPrivateContext(actor) : Promise.resolve(true),
      deps.findMailbox(actor, mailboxId),
    ]);
    if (
      sessionValid !== true ||
      canRead !== true ||
      projectAllowed !== true ||
      privateContext !== true ||
      !mailbox ||
      mailbox.active !== true ||
      mailbox.id !== mailboxId ||
      mailbox.tenantId !== actor.tenantId ||
      mailbox.ownerUserId !== actor.userId ||
      !Number.isSafeInteger(mailbox.revision) ||
      mailbox.revision < 1
    ) {
      return null;
    }
    return { ...mailbox };
  }

  return async (
    actor: PrivateEmailActor,
    mailboxId: string,
    input: TInput,
  ): Promise<PrivateEmailReadResult<TOutput>> => {
    if (
      !actor ||
      !validId(actor.userId) ||
      !validId(actor.tenantId) ||
      !validId(actor.sessionId) ||
      (actor.surface !== 'human' && actor.surface !== 'ai') ||
      (actor.surface === 'ai' &&
        ((actor.projectId !== null && !validId(actor.projectId)) ||
          !validId(actor.conversationId))) ||
      !validId(mailboxId)
    ) {
      return denied();
    }
    const identity = { ...actor };
    const mailbox = await check(identity, mailboxId);
    if (!mailbox) return denied();

    const value = await deps.readMailbox({ ...mailbox }, input);
    const currentMailbox = await check(identity, mailboxId);
    if (
      !currentMailbox ||
      currentMailbox.revision !== mailbox.revision ||
      currentMailbox.emailAddress !== mailbox.emailAddress
    )
      return denied();
    return {
      ok: true,
      value,
      source: {
        classification: 'private_personal',
        tenantId: mailbox.tenantId,
        ownerUserId: mailbox.ownerUserId,
        mailboxId: mailbox.id,
        mailboxRevision: mailbox.revision,
      },
    };
  };
}
