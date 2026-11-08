import { z } from 'zod';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { PrivateDraftReservation } from '@librechat/data-schemas';
import type { ManifestItem } from './draftFiles';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const fileBindingsSchema = z
  .array(
    z.strictObject({
      fileId: id,
      version: id,
      sha256: hash,
      size: z.number().int().nonnegative().safe(),
    }),
  )
  .max(10)
  .refine((items) => new Set(items.map((item) => item.fileId)).size === items.length);
const reservationSchema = z.strictObject({
  tenantId: id,
  userId: id,
  sessionId: z.string().regex(/^[a-f0-9]{64}$/),
  projectId: id.nullable(),
  conversationId: id,
  mailboxId: id,
  mailboxRevision: z.number().int().positive().safe(),
  operationId: z.string().uuid(),
  attemptId: z.string().uuid(),
  digest: hash,
  previous: z
    .strictObject({
      uid: z.number().int().min(1).max(0xffffffff),
      uidValidity: z.number().int().min(1).max(0xffffffff),
    })
    .optional(),
});
const payloadSchema = z
  .strictObject({
    version: z.literal(1),
    reservation: reservationSchema,
    secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    mimeHash: hash,
    sessionHash: hash,
    operation: z.enum(['create', 'update']),
    previous: z
      .strictObject({
        uid: z.number().int().min(1).max(0xffffffff),
        uidValidity: z.number().int().min(1).max(0xffffffff),
      })
      .optional(),
    expiresAt: z.number().int().positive().safe(),
  })
  .refine(({ operation, previous }) => (operation === 'create' ? !previous : !!previous));

type Grant = { ticketHash: string; mimeHash: string; sessionHash: string; expiresAt: Date };
type DraftOperation = 'create' | 'update';
type DraftIdentity = { uid: number; uidValidity: number };
const draftIdentitySchema = z.strictObject({
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
});
type FileBinding = Pick<ManifestItem, 'fileId' | 'version' | 'sha256' | 'size'>;
type Dependencies = {
  key: Buffer;
  lifetimeMs: number;
  arm: (reservation: PrivateDraftReservation, grant: Grant) => Promise<void>;
  readFileBindings: (reservation: PrivateDraftReservation) => Promise<unknown>;
  /** Atomically fence session, owner, Project, mailbox and each file's access and version
   * against consumption, checking expiry using database time in the same operation. */
  authorizeAndConsume: (
    reservation: PrivateDraftReservation,
    grant: Grant,
    files: FileBinding[],
  ) => Promise<boolean>;
  /** Establishes tenant storage only after the signed reservation has been verified. */
  runAsOwner: <T>(reservation: PrivateDraftReservation, fn: () => Promise<T>) => Promise<T>;
};

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const sameIdentity = (left?: DraftIdentity, right?: DraftIdentity) =>
  left === undefined
    ? right === undefined
    : right !== undefined && left.uid === right.uid && left.uidValidity === right.uidValidity;

/** Host-only proof; Roundcube must return it to a mutually authenticated server endpoint. */
export function createPrivateDraftGrantService(deps: Dependencies) {
  if (
    !Buffer.isBuffer(deps.key) ||
    deps.key.length !== 32 ||
    !Number.isSafeInteger(deps.lifetimeMs) ||
    deps.lifetimeMs < 1 ||
    deps.lifetimeMs > 300_000
  ) {
    throw new Error('EMAIL_DRAFT_GRANT_CONFIGURATION_INVALID');
  }
  const aad = Buffer.from('leaf-email-draft-grant-v1', 'utf8');

  async function consumeHashes(
    token: string,
    input: {
      mimeHash: string;
      sessionHash: string;
      operation: DraftOperation;
      previous?: DraftIdentity;
    },
  ): Promise<boolean> {
    if (
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]{44,2048}$/.test(token) ||
      !hash.safeParse(input.mimeHash).success ||
      !hash.safeParse(input.sessionHash).success ||
      !['create', 'update'].includes(input.operation) ||
      (input.operation === 'create'
        ? input.previous !== undefined
        : !draftIdentitySchema.safeParse(input.previous).success)
    )
      return false;
    const parsed = (() => {
      try {
        const raw = Buffer.from(token, 'base64url');
        if (raw.length <= 28 || raw.toString('base64url') !== token) return null;
        const decipher = createDecipheriv('aes-256-gcm', deps.key, raw.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(raw.subarray(12, 28));
        const plaintext = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
        return payloadSchema.safeParse(JSON.parse(plaintext.toString('utf8')));
      } catch {
        return null;
      }
    })();
    if (!parsed?.success) return false;
    const payload = parsed.data;
    if (
      payload.expiresAt <= Date.now() ||
      input.mimeHash !== payload.mimeHash ||
      input.sessionHash !== payload.sessionHash ||
      input.operation !== payload.operation ||
      !sameIdentity(input.previous, payload.previous) ||
      !sameIdentity(input.previous, payload.reservation.previous)
    )
      return false;
    return deps.runAsOwner(payload.reservation, async () => {
      const bindings = fileBindingsSchema.safeParse(
        await deps.readFileBindings(payload.reservation),
      );
      if (!bindings.success) return false;
      return deps.authorizeAndConsume(
        payload.reservation,
        {
          ticketHash: digest(payload.secret),
          mimeHash: payload.mimeHash,
          sessionHash: payload.sessionHash,
          expiresAt: new Date(payload.expiresAt),
        },
        bindings.data,
      );
    });
  }

  return {
    async issue(
      reservation: PrivateDraftReservation,
      input: {
        mime: Buffer;
        cookie: string;
        operation: DraftOperation;
        previous?: DraftIdentity;
      },
    ): Promise<string> {
      const scope = reservationSchema.parse(reservation);
      if (
        !Buffer.isBuffer(input.mime) ||
        input.mime.length === 0 ||
        input.mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES ||
        typeof input.cookie !== 'string' ||
        input.cookie.length === 0 ||
        input.cookie.length > 8192 ||
        /[\r\n]/.test(input.cookie) ||
        !['create', 'update'].includes(input.operation) ||
        (input.operation === 'create'
          ? input.previous !== undefined
          : !draftIdentitySchema.safeParse(input.previous).success ||
            !sameIdentity(input.previous, scope.previous))
      ) {
        throw new Error('EMAIL_DRAFT_GRANT_INVALID');
      }
      const payload = {
        version: 1 as const,
        reservation: scope,
        secret: randomBytes(32).toString('base64url'),
        mimeHash: digest(input.mime),
        sessionHash: digest(input.cookie),
        operation: input.operation,
        ...(input.previous && { previous: draftIdentitySchema.parse(input.previous) }),
        expiresAt: Date.now() + deps.lifetimeMs,
      };
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', deps.key, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(payload), 'utf8'),
        cipher.final(),
      ]);
      const token = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
      if (token.length > 2048) throw new Error('EMAIL_DRAFT_GRANT_INVALID');
      await deps.arm(scope, {
        ticketHash: digest(payload.secret),
        mimeHash: payload.mimeHash,
        sessionHash: payload.sessionHash,
        expiresAt: new Date(payload.expiresAt),
      });
      return token;
    },
    async consume(
      token: string,
      input: {
        mime: Buffer;
        cookie: string;
        operation: DraftOperation;
        previous?: DraftIdentity;
      },
    ): Promise<boolean> {
      if (
        !Buffer.isBuffer(input.mime) ||
        input.mime.length === 0 ||
        input.mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES ||
        typeof input.cookie !== 'string' ||
        input.cookie.length === 0 ||
        input.cookie.length > 8192 ||
        /[\r\n]/.test(input.cookie) ||
        !['create', 'update'].includes(input.operation) ||
        (input.operation === 'create'
          ? input.previous !== undefined
          : !draftIdentitySchema.safeParse(input.previous).success)
      )
        return false;
      return consumeHashes(token, {
        mimeHash: digest(input.mime),
        sessionHash: digest(input.cookie),
        operation: input.operation,
        ...(input.previous && { previous: input.previous }),
      });
    },
    /** Caller must authenticate the Roundcube bridge before accepting client-supplied hashes. */
    async consumeHashes(
      token: string,
      input: {
        mimeHash: string;
        sessionHash: string;
        operation: DraftOperation;
        previous?: DraftIdentity;
      },
    ): Promise<boolean> {
      return consumeHashes(token, input);
    },
  };
}
