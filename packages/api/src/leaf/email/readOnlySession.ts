import { z } from 'zod';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PrivateEmailActor, PrivateMailbox } from './private';
import type { LeafLoginBridge } from '../login/bridge';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';
import { hash } from '../foundation/service';

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const claimsSchema = z.strictObject({
  userId: objectId,
  mailboxId: objectId,
  sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(),
});

type Owner = { tenantId: string; userId: string };
type Dependencies = {
  bridgeKey: Buffer;
  bridge: Pick<LeafLoginBridge, 'context' | 'resolveSessionReference'>;
  authorizeProject: (context: AuthContext) => Promise<void>;
  mailboxAddressForOwner: (owner: Owner) => string | undefined;
  findMailbox: (owner: Owner, id: string) => Promise<PrivateMailbox | null>;
};

export function createPrivateEmailReadOnlySession(deps: Dependencies) {
  function signature(payload: string) {
    return createHmac('sha256', deps.bridgeKey)
      .update('leaf-email-roundcube-read-only-v1\n')
      .update(payload)
      .digest();
  }
  const findScopedMailbox = async (owner: Owner, id: string) => {
    const address = deps.mailboxAddressForOwner(owner);
    if (!address) return null;
    const mailbox = await deps.findMailbox(owner, id);
    if (
      !mailbox?.active ||
      mailbox.id !== id ||
      mailbox.tenantId !== owner.tenantId ||
      mailbox.ownerUserId !== owner.userId ||
      mailbox.emailAddress !== address
    ) {
      return null;
    }
    return mailbox;
  };
  return {
    async issue(actor: PrivateEmailActor, mailboxId: string): Promise<string | undefined> {
      if (!deps.mailboxAddressForOwner(actor)) return undefined;
      if (actor.surface !== 'human') throw new Error('EMAIL_ACCESS_DENIED');
      const mailbox = await findScopedMailbox(actor, mailboxId);
      if (!mailbox) throw new Error('EMAIL_ACCESS_DENIED');
      const claims = claimsSchema.parse({
        userId: actor.userId,
        mailboxId,
        sessionHash: hash(actor.sessionId),
        revision: mailbox.revision,
      });
      const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
      return payload + '.' + signature(payload).toString('base64url');
    },
    async check(scope: string, ticketMailboxId?: string): Promise<boolean> {
      const match = /^([A-Za-z0-9_-]{1,768})\.([A-Za-z0-9_-]{43})$/.exec(scope);
      if (!match) return false;
      const supplied = Buffer.from(match[2], 'base64url');
      if (supplied.length !== 32 || !timingSafeEqual(signature(match[1]), supplied)) return false;
      try {
        const claims = claimsSchema.parse(
          JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')),
        );
        if (ticketMailboxId && claims.mailboxId !== ticketMailboxId) return false;
        const sessionId = await deps.bridge.resolveSessionReference(
          claims.userId,
          claims.sessionHash,
        );
        const context = await deps.bridge.context(claims.userId, sessionId);
        const owner = { tenantId: context.tenantId, userId: context.riverUserId };
        if (context.riverUserId !== claims.userId || hash(context.sessionId) !== claims.sessionHash)
          return false;
        const [, mailbox] = await Promise.all([
          deps.authorizeProject(context),
          findScopedMailbox(owner, claims.mailboxId),
        ]);
        return mailbox?.revision === claims.revision;
      } catch (error) {
        if (
          error instanceof FoundationError &&
          ['SESSION_INVALID', 'LEAF_FEATURE_DENIED', 'ACCESS_NO_GROUP_ACCESS'].includes(error.code)
        ) {
          return false;
        }
        throw error;
      }
    },
  };
}
