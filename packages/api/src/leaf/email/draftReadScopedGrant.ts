import { z } from 'zod';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { PrivateEmailActor } from './private';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => v === v.trim() && !/\p{Cc}/u.test(v));
const actorSchema = z.strictObject({
  tenantId: id,
  userId: id,
  sessionId: id,
  projectId: id.nullable(),
  surface: z.enum(['human', 'ai']),
  conversationId: id.nullable().optional(),
});
const identitySchema = z.strictObject({
  mailboxId: id.refine((v) => Buffer.byteLength(v, 'utf8') <= 256),
  mailboxRevision: z.number().int().positive().safe(),
  folder: z
    .string()
    .min(1)
    .max(1024)
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 1024),
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
});
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const payloadSchema = z.strictObject({
  version: z.literal(1),
  actor: actorSchema,
  identityHash: hashSchema,
  sessionHash: hashSchema,
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().int().positive().safe(),
});
type Identity = z.infer<typeof identitySchema>;
type Proof = { ticketHash: string; sessionHash: string; identity: Identity; expiresAt: Date };
type Dependencies = {
  key: Buffer;
  lifetimeMs: number;
  /** Atomically persist proof and its actor only after validating current access. */
  authorizeAndArm: (actor: PrivateEmailActor, proof: Proof) => Promise<boolean>;
  /** Recover actor only from the authenticated token; revalidate and atomically consume. */
  authorizeAndConsume: (actor: PrivateEmailActor, proof: Proof) => Promise<boolean>;
};
const hash = (input: string) => createHash('sha256').update(input).digest('hex');

/** Server-only; redeem hashes exclusively after authenticating the Roundcube bridge. */
export function createPrivateDraftReadScopedGrantService(deps: Dependencies) {
  if (
    !Buffer.isBuffer(deps.key) ||
    deps.key.length !== 32 ||
    !Number.isSafeInteger(deps.lifetimeMs) ||
    deps.lifetimeMs < 1 ||
    deps.lifetimeMs > 300_000
  )
    throw new Error('EMAIL_DRAFT_READ_GRANT_CONFIGURATION_INVALID');
  const aad = Buffer.from('leaf-email-draft-read-scoped-grant-v1');
  const key = Buffer.from(
    hkdfSync('sha256', deps.key, '', 'leaf-email-draft-read-scoped-grant-v1/aead', 32),
  );
  return {
    async issue(
      actor: PrivateEmailActor,
      input: { cookie: string; identity: Identity },
    ): Promise<string> {
      const scope = actorSchema.parse(actor);
      const identity = identitySchema.parse(input.identity);
      if (
        typeof input.cookie !== 'string' ||
        !input.cookie ||
        Buffer.byteLength(input.cookie) > 8192 ||
        /[\r\n]/.test(input.cookie)
      )
        throw new Error('EMAIL_DRAFT_READ_GRANT_INVALID');
      const payload = {
        version: 1 as const,
        actor: scope,
        identityHash: hash(JSON.stringify(identity)),
        sessionHash: hash(input.cookie),
        secret: randomBytes(32).toString('base64url'),
        expiresAt: Date.now() + deps.lifetimeMs,
      };
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
      const token = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
      if (token.length > 6144) throw new Error('EMAIL_DRAFT_READ_GRANT_INVALID');
      if (
        (await deps.authorizeAndArm(scope, {
          ticketHash: hash(payload.secret),
          sessionHash: payload.sessionHash,
          identity,
          expiresAt: new Date(payload.expiresAt),
        })) !== true
      )
        throw new Error('EMAIL_DRAFT_READ_DENIED');
      return token;
    },
    async consumeHashes(
      token: string,
      input: { sessionHash: string; identity: Identity },
    ): Promise<boolean> {
      if (
        typeof token !== 'string' ||
        !/^[A-Za-z0-9_-]{44,6144}$/.test(token) ||
        !hashSchema.safeParse(input.sessionHash).success
      )
        return false;
      const requested = identitySchema.safeParse(input.identity);
      if (!requested.success) return false;
      let payload: z.infer<typeof payloadSchema>;
      try {
        const bytes = Buffer.from(token, 'base64url');
        if (bytes.length <= 28 || bytes.toString('base64url') !== token) return false;
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(bytes.subarray(12, 28));
        const parsed = payloadSchema.safeParse(
          JSON.parse(
            Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'),
          ),
        );
        if (!parsed.success) return false;
        payload = parsed.data;
      } catch {
        return false;
      }
      if (
        payload.expiresAt <= Date.now() ||
        payload.sessionHash !== input.sessionHash ||
        payload.identityHash !== hash(JSON.stringify(requested.data))
      )
        return false;
      return (
        (await deps.authorizeAndConsume(payload.actor, {
          ticketHash: hash(payload.secret),
          sessionHash: payload.sessionHash,
          identity: requested.data,
          expiresAt: new Date(payload.expiresAt),
        })) === true
      );
    },
  };
}
