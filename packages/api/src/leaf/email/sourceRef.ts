import { z } from 'zod';
import { randomBytes, createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import type { PrivateEmailActor } from './private';

export type PrivateEmailSource = {
  tenantId: string;
  ownerUserId: string;
  mailboxId: string;
  mailboxRevision: number;
  folder: string;
  uidValidity: string;
  uid: string;
  messageRevision: string;
};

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
const imapNumber: z.ZodType<string> = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((value) => Number(value) <= 4294967295);
const sourceSchema: z.ZodType<PrivateEmailSource> = z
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
  const stableIdKey = createHmac('sha256', key).update('private-email-source-id-v1').digest();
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
  const deriveSourceIdentity = (actor: PrivateEmailActor, source: PrivateEmailSource) => {
    const identity = JSON.stringify([
      'private-email-source-v1',
      actor.tenantId,
      actor.userId,
      source.mailboxId,
      source.folder,
      source.uidValidity,
      source.uid,
    ]);
    const revision = JSON.stringify([
      'private-email-source-revision-v1',
      actor.tenantId,
      actor.userId,
      source.mailboxId,
      source.folder,
      source.uidValidity,
      source.uid,
      source.mailboxRevision,
      source.messageRevision,
    ]);
    return {
      sourceId: `email:v1:${createHmac('sha256', stableIdKey).update(identity).digest('base64url')}`,
      sourceRevision: `email-rev:v1:${createHmac('sha256', stableIdKey).update(revision).digest('base64url')}`,
    };
  };
  const parsePart = (value: string): Buffer => {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid');
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.toString('base64url') !== value) throw new Error('invalid');
    return decoded;
  };
  const authenticate = (
    actor: PrivateEmailActor,
    handle: string,
  ): PrivateEmailSource | undefined => {
    if (
      !actorValid(actor) ||
      typeof handle !== 'string' ||
      Buffer.byteLength(handle, 'utf8') > deps.maxHandleBytes
    )
      return undefined;
    try {
      const parts = handle.split('.');
      if (parts.length !== 4 || parts[0] !== 'v1') return undefined;
      const nonce = parsePart(parts[1]);
      const tag = parsePart(parts[2]);
      if (nonce.length !== 12 || tag.length !== 16) return undefined;
      const cipher = createDecipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(actor));
      cipher.setAuthTag(tag);
      const raw = JSON.parse(
        Buffer.concat([cipher.update(parsePart(parts[3])), cipher.final()]).toString('utf8'),
      );
      const decoded = z
        .object({ version: z.literal(1), source: sourceSchema })
        .strict()
        .safeParse(raw);
      if (
        !decoded.success ||
        decoded.data.source.tenantId !== actor.tenantId ||
        decoded.data.source.ownerUserId !== actor.userId
      )
        return undefined;
      return decoded.data.source;
    } catch {
      return undefined;
    }
  };
  return {
    /** Checks integrity and ownership only; this does not authorize access or establish freshness. */
    authenticate: (actor: PrivateEmailActor, handle: string): boolean =>
      authenticate(actor, handle) !== undefined,
    async issue(
      actor: PrivateEmailActor,
      candidate: unknown,
    ): Promise<{ ok: true; handle: string; sourceId: string; sourceRevision: string } | Failure> {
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
      const { sourceId, sourceRevision } = deriveSourceIdentity(identity, parsed.data);
      return { ok: true, handle, sourceId, sourceRevision };
    },
    async resolve(
      actor: PrivateEmailActor,
      handle: string,
    ): Promise<
      { ok: true; source: PrivateEmailSource; sourceId: string; sourceRevision: string } | Failure
    > {
      const identity = { ...actor };
      const source = authenticate(identity, handle);
      if (!source) return { ok: false, code: 'EMAIL_SOURCE_INVALID' };
      const check = await deps.checkSource({ ...identity }, { ...source });
      if (check !== 'allowed') return failure(check);
      const { sourceId, sourceRevision } = deriveSourceIdentity(identity, source);
      return { ok: true, source, sourceId, sourceRevision };
    },
  };
}
