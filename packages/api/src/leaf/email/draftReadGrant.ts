import { z } from 'zod';
import { createHash, randomBytes } from 'node:crypto';
import type { PrivateEmailActor } from './private';

const identitySchema = z.strictObject({
  mailboxId: z.string().min(1).max(256),
  mailboxRevision: z.number().int().positive().safe(),
  folder: z.string().min(1).max(1024),
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
});
type Identity = z.infer<typeof identitySchema>;
type Proof = { ticketHash: string; sessionHash: string; identity: Identity; expiresAt: Date };
type Dependencies = {
  lifetimeMs: number;
  /** Atomically check current actor, project and mailbox ownership before persisting the proof. */
  authorizeAndArm: (actor: PrivateEmailActor, proof: Proof) => Promise<boolean>;
  /** Atomically consume once and recheck the stored actor, session, ownership and expiry. */
  authorizeAndConsume: (proof: Omit<Proof, 'expiresAt'>) => Promise<boolean>;
};
const digest = (input: string) => createHash('sha256').update(input).digest('hex');
const validCookie = (value: string) =>
  typeof value === 'string' &&
  value.length > 0 &&
  Buffer.byteLength(value) <= 8192 &&
  !/[\r\n]/.test(value);

/** Host-only one-use proof; callers must authenticate the Roundcube bridge independently. */
export function createPrivateDraftReadGrantService(deps: Dependencies) {
  if (!Number.isSafeInteger(deps.lifetimeMs) || deps.lifetimeMs < 1 || deps.lifetimeMs > 300_000) {
    throw new Error('EMAIL_DRAFT_READ_GRANT_CONFIGURATION_INVALID');
  }
  async function consumeHashes(
    token: string,
    input: { sessionHash: string; identity: Identity },
  ): Promise<boolean> {
    const identity = identitySchema.safeParse(input.identity);
    if (
      !identity.success ||
      typeof input.sessionHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.sessionHash) ||
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(token)
    )
      return false;
    const decoded = Buffer.from(token, 'base64url');
    if (decoded.length !== 32 || decoded.toString('base64url') !== token) return false;
    return (
      (await deps.authorizeAndConsume({
        ticketHash: digest(token),
        sessionHash: input.sessionHash,
        identity: identity.data,
      })) === true
    );
  }
  return {
    async issue(
      actor: PrivateEmailActor,
      input: { cookie: string; identity: Identity },
    ): Promise<string> {
      const identity = identitySchema.parse(input.identity);
      if (!validCookie(input.cookie)) throw new Error('EMAIL_DRAFT_READ_GRANT_INVALID');
      const token = randomBytes(32).toString('base64url');
      const proof = {
        ticketHash: digest(token),
        sessionHash: digest(input.cookie),
        identity,
        expiresAt: new Date(Date.now() + deps.lifetimeMs),
      };
      if ((await deps.authorizeAndArm({ ...actor }, proof)) !== true) {
        throw new Error('EMAIL_DRAFT_READ_DENIED');
      }
      return token;
    },
    async consume(token: string, input: { cookie: string; identity: Identity }): Promise<boolean> {
      if (!validCookie(input.cookie)) return false;
      return consumeHashes(token, { sessionHash: digest(input.cookie), identity: input.identity });
    },
    /** Only an HMAC-authenticated bridge may supply the session hash. */
    consumeHashes,
  };
}
