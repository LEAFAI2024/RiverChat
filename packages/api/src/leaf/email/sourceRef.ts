import { z } from 'zod';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import type { PrivateEmailActor } from './private';

const safeText = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine(
      (value) =>
        value.trim() === value &&
        [...value].every((char) => {
          const code = char.codePointAt(0);
          return code !== undefined && code >= 32 && code !== 127;
        }) &&
        Buffer.byteLength(value, 'utf8') <= limit,
    );
const imapNumber = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((value) => Number(value) <= 4294967295);
const sourceSchema = z
  .object({
    tenantId: safeText(128),
    ownerUserId: safeText(128),
    mailboxId: safeText(128),
    mailboxRevision: z.number().int().positive().safe(),
    folder: safeText(255),
    uidValidity: imapNumber,
    uid: imapNumber,
    messageRevision: safeText(256),
  })
  .strict();

export type PrivateEmailSource = z.infer<typeof sourceSchema>;
type Check = 'allowed' | 'denied' | 'stale' | 'unavailable';
type Failure = {
  ok: false;
  code:
    | 'EMAIL_SOURCE_DENIED'
    | 'EMAIL_SOURCE_STALE'
    | 'EMAIL_SOURCE_UNAVAILABLE'
    | 'EMAIL_SOURCE_INVALID';
};
type Dependencies = {
  key: Buffer;
  maxHandleBytes: number;
  /** Verify server-side actor, private context, current mailbox ACL/revision and source version. */
  checkSource: (actor: PrivateEmailActor, source: PrivateEmailSource) => Promise<Check>;
};

/** Host must supply authenticated actors and provider-derived source identities, never model input. */
export function createPrivateEmailSourceReferences(deps: Dependencies) {
  if (
    !Buffer.isBuffer(deps.key) ||
    deps.key.length !== 32 ||
    !Number.isSafeInteger(deps.maxHandleBytes) ||
    deps.maxHandleBytes <= 0
  ) {
    throw new Error('EMAIL_SOURCE_CONFIGURATION_INVALID');
  }
  const key = Buffer.from(deps.key);
  const actorValid = (actor: PrivateEmailActor) =>
    actor &&
    safeText(128).safeParse(actor.tenantId).success &&
    safeText(128).safeParse(actor.userId).success &&
    safeText(128).safeParse(actor.sessionId).success &&
    (actor.surface === 'human' || actor.surface === 'ai');
  const aad = (actor: PrivateEmailActor) =>
    Buffer.from(JSON.stringify(['email-source-v1', actor.tenantId, actor.userId]));
  const failure = (check: Exclude<Check, 'allowed'>): Failure => {
    if (check === 'denied') return { ok: false, code: 'EMAIL_SOURCE_DENIED' };
    if (check === 'stale') return { ok: false, code: 'EMAIL_SOURCE_STALE' };
    return { ok: false, code: 'EMAIL_SOURCE_UNAVAILABLE' };
  };
  const parsePart = (value: string): Buffer => {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid');
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.toString('base64url') !== value) throw new Error('invalid');
    return decoded;
  };
  return {
    async issue(
      actor: PrivateEmailActor,
      candidate: unknown,
    ): Promise<{ ok: true; handle: string } | Failure> {
      const parsed = sourceSchema.safeParse(candidate);
      if (
        !actorValid(actor) ||
        !parsed.success ||
        parsed.data.tenantId !== actor.tenantId ||
        parsed.data.ownerUserId !== actor.userId
      ) {
        return { ok: false, code: 'EMAIL_SOURCE_INVALID' };
      }
      const identity = { ...actor };
      const check = await deps.checkSource({ ...identity }, { ...parsed.data });
      if (check !== 'allowed') return failure(check);
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(identity));
      const encrypted = Buffer.concat([
        cipher.update(JSON.stringify({ version: 1, source: parsed.data }), 'utf8'),
        cipher.final(),
      ]);
      const handle = [
        'v1',
        nonce.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        encrypted.toString('base64url'),
      ].join('.');
      if (Buffer.byteLength(handle, 'utf8') > deps.maxHandleBytes)
        throw new Error('EMAIL_SOURCE_CONFIGURATION_INVALID');
      return { ok: true, handle };
    },
    async resolve(
      actor: PrivateEmailActor,
      handle: string,
    ): Promise<{ ok: true; source: PrivateEmailSource } | Failure> {
      if (
        !actorValid(actor) ||
        typeof handle !== 'string' ||
        Buffer.byteLength(handle, 'utf8') > deps.maxHandleBytes
      ) {
        return { ok: false, code: 'EMAIL_SOURCE_INVALID' };
      }
      const identity = { ...actor };
      let raw: unknown;
      try {
        const parts = handle.split('.');
        if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('invalid');
        const nonce = parsePart(parts[1]);
        const tag = parsePart(parts[2]);
        if (nonce.length !== 12 || tag.length !== 16) throw new Error('invalid');
        const cipher = createDecipheriv('aes-256-gcm', key, nonce);
        cipher.setAAD(aad(identity));
        cipher.setAuthTag(tag);
        raw = JSON.parse(
          Buffer.concat([cipher.update(parsePart(parts[3])), cipher.final()]).toString('utf8'),
        );
      } catch {
        return { ok: false, code: 'EMAIL_SOURCE_INVALID' };
      }
      const decoded = z
        .object({ version: z.literal(1), source: sourceSchema })
        .strict()
        .safeParse(raw);
      if (
        !decoded.success ||
        decoded.data.source.tenantId !== identity.tenantId ||
        decoded.data.source.ownerUserId !== identity.userId
      ) {
        return { ok: false, code: 'EMAIL_SOURCE_INVALID' };
      }
      const check = await deps.checkSource({ ...identity }, { ...decoded.data.source });
      return check === 'allowed' ? { ok: true, source: decoded.data.source } : failure(check);
    },
  };
}
