import { z } from 'zod';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const reservationSchema = z.strictObject({
  tenantId: id,
  userId: id,
  sessionId: hash,
  projectId: id.nullable(),
  conversationId: id,
  mailboxId: id,
  mailboxRevision: z.number().int().positive().safe(),
  operationId: z.string().uuid(),
  attemptId: z.string().uuid(),
  digest: hash,
});
const hashesSchema: z.ZodObject<{
  mimeHash: z.ZodString;
  sessionHash: z.ZodString;
  envelopeHash: z.ZodString;
}> = z.strictObject({ mimeHash: hash, sessionHash: hash, envelopeHash: hash });
const payloadSchema = z.strictObject({
  version: z.literal(1),
  reservation: reservationSchema,
  hashes: hashesSchema,
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().int().positive().safe(),
});
type Grant = z.infer<typeof hashesSchema> & { ticketHash: string; expiresAt: Date };
type Bindings = z.infer<typeof hashesSchema> & { operationId: string };

/** Authenticates scope before entering tenant storage; the journal supplies durable one-use CAS. */
export function createPrivateEmailSendGrantService(deps: {
  key: Buffer;
  lifetimeMs: number;
  arm: (reservation: PrivateEmailSendReservation, grant: Grant) => Promise<void>;
  consume: (reservation: PrivateEmailSendReservation, grant: Grant) => Promise<boolean>;
  /** Revalidate current owner, session, Project, private context and approved policy before CAS. */
  authorizeCurrent: (reservation: PrivateEmailSendReservation) => Promise<boolean>;
  runAsOwner: <T>(reservation: PrivateEmailSendReservation, fn: () => Promise<T>) => Promise<T>;
  withReviewFence?: (
    reservation: PrivateEmailSendReservation,
    fn: () => Promise<boolean>,
  ) => Promise<boolean>;
}) {
  if (
    !Buffer.isBuffer(deps.key) ||
    deps.key.length !== 32 ||
    !Number.isSafeInteger(deps.lifetimeMs) ||
    deps.lifetimeMs < 1 ||
    deps.lifetimeMs > 300_000
  )
    throw new Error('EMAIL_SEND_GRANT_CONFIGURATION_INVALID');
  const key = Buffer.from(deps.key);
  const aad = Buffer.from('leaf-email-send-grant-v1');
  const grantRecord = (payload: z.infer<typeof payloadSchema>): Grant => ({
    ...payload.hashes,
    ticketHash: createHash('sha256').update(payload.secret).digest('hex'),
    expiresAt: new Date(payload.expiresAt),
  });
  return {
    async issue(
      reservation: PrivateEmailSendReservation,
      hashes: z.infer<typeof hashesSchema>,
    ): Promise<string> {
      const payload = payloadSchema.parse({
        version: 1,
        reservation,
        hashes,
        secret: randomBytes(32).toString('base64url'),
        expiresAt: Date.now() + deps.lifetimeMs,
      });
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const bytes = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
      const token = Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
      if (token.length > 2048) throw new Error('EMAIL_SEND_GRANT_INVALID');
      await deps.runAsOwner(payload.reservation, () =>
        deps.arm(payload.reservation, grantRecord(payload)),
      );
      return token;
    },
    async consumeHashes(token: string, bindings: Bindings): Promise<boolean> {
      if (
        typeof token !== 'string' ||
        !/^[A-Za-z0-9_-]{44,2048}$/.test(token) ||
        !z
          .strictObject({ ...hashesSchema.shape, operationId: z.string().uuid() })
          .safeParse(bindings).success
      )
        return false;
      const payload = (() => {
        try {
          const bytes = Buffer.from(token, 'base64url');
          if (bytes.length <= 28 || bytes.toString('base64url') !== token) return null;
          const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
          decipher.setAAD(aad);
          decipher.setAuthTag(bytes.subarray(12, 28));
          return payloadSchema.parse(
            JSON.parse(
              Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
                'utf8',
              ),
            ),
          );
        } catch {
          return null;
        }
      })();
      if (
        !payload ||
        payload.expiresAt <= Date.now() ||
        payload.reservation.operationId !== bindings.operationId ||
        payload.hashes.mimeHash !== bindings.mimeHash ||
        payload.hashes.sessionHash !== bindings.sessionHash ||
        payload.hashes.envelopeHash !== bindings.envelopeHash
      )
        return false;
      return deps.runAsOwner(payload.reservation, async () => {
        const consume = async () => {
          if (!(await deps.authorizeCurrent(payload.reservation))) return false;
          return deps.consume(payload.reservation, grantRecord(payload));
        };
        return deps.withReviewFence
          ? deps.withReviewFence(payload.reservation, consume)
          : consume();
      });
    },
  };
}
