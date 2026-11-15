import { createHash } from 'node:crypto';
import type { PrivateEmailActor } from './private';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';

type Identity = {
  mailboxId: string;
  mailboxRevision: number;
  folder: string;
  uid: number;
  uidValidity: number;
};

type AuthorizedSource = Identity & { tenantId: string; ownerUserId: string };
type RawDraft = { source: AuthorizedSource; mime: Buffer };
type Failure = { ok: false; code: 'EMAIL_DRAFT_DENIED' | 'EMAIL_DRAFT_STALE' };
type SnapshotResult =
  | Failure
  | { ok: true; source: AuthorizedSource; revision: string; mime: Buffer };
type Dependencies = {
  /** Host must authenticate the actor and read this identity from the owner's mailbox. */
  readAuthorized: (actor: PrivateEmailActor, identity: Identity) => Promise<RawDraft | null>;
  /** Recheck current identity and access, including the mailbox revision, after the read. */
  authorize: (actor: PrivateEmailActor, source: AuthorizedSource) => Promise<boolean>;
};

const denied: Failure = { ok: false, code: 'EMAIL_DRAFT_DENIED' };
const stale: Failure = { ok: false, code: 'EMAIL_DRAFT_STALE' };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sameIdentity = (a: Identity, b: Identity) =>
  a.mailboxId === b.mailboxId &&
  a.mailboxRevision === b.mailboxRevision &&
  a.folder === b.folder &&
  a.uid === b.uid &&
  a.uidValidity === b.uidValidity;
const sameActor = (a: PrivateEmailActor, b: PrivateEmailActor) =>
  a.tenantId === b.tenantId &&
  a.userId === b.userId &&
  a.sessionId === b.sessionId &&
  a.surface === b.surface &&
  a.projectId === b.projectId &&
  a.conversationId === b.conversationId;
const sameSource = (a: AuthorizedSource, b: AuthorizedSource) =>
  sameIdentity(a, b) && a.tenantId === b.tenantId && a.ownerUserId === b.ownerUserId;
const validIdentity = (value: Identity) =>
  typeof value.mailboxId === 'string' &&
  value.mailboxId.length > 0 &&
  typeof value.folder === 'string' &&
  value.folder.length > 0 &&
  Number.isSafeInteger(value.mailboxRevision) &&
  value.mailboxRevision > 0 &&
  Number.isInteger(value.uid) &&
  value.uid > 0 &&
  value.uid <= 0xffffffff &&
  Number.isInteger(value.uidValidity) &&
  value.uidValidity > 0 &&
  value.uidValidity <= 0xffffffff;

/** The host must keep bytes server-side and must not accept actor or source ownership from AI. */
export function createPrivateDraftSnapshotService(deps: Dependencies): {
  read: (actor: PrivateEmailActor, identity: Identity) => Promise<SnapshotResult>;
  revalidate: (
    actor: PrivateEmailActor,
    identity: Identity,
    revision: string,
  ) => Promise<SnapshotResult>;
} {
  async function read(actor: PrivateEmailActor, identity: Identity, expectedHash?: string) {
    const trustedActor = Object.freeze({ ...actor });
    const requestedIdentity = Object.freeze({ ...identity });
    if (
      !validIdentity(requestedIdentity) ||
      (expectedHash !== undefined && !/^[a-f0-9]{64}$/.test(expectedHash))
    ) {
      return denied;
    }
    const result = await deps.readAuthorized(trustedActor, requestedIdentity);
    if (!sameActor(actor, trustedActor) || !sameIdentity(identity, requestedIdentity))
      return denied;
    if (!result) return denied;
    const source = Object.freeze({ ...result.source });
    const { mime } = result;
    if (source.tenantId !== trustedActor.tenantId || source.ownerUserId !== trustedActor.userId)
      return denied;
    if (!sameIdentity(requestedIdentity, source)) return stale;
    if (!Buffer.isBuffer(mime) || mime.length === 0 || mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES) {
      return stale;
    }
    const bytes = Buffer.from(mime);
    const revision = hash(bytes);
    if (expectedHash !== undefined && revision !== expectedHash) return stale;
    if ((await deps.authorize(trustedActor, source)) !== true) return denied;
    if (
      !sameActor(actor, trustedActor) ||
      !sameIdentity(identity, requestedIdentity) ||
      !sameSource(result.source, source)
    )
      return denied;
    return { ok: true as const, source, revision, mime: bytes };
  }
  return {
    read,
    revalidate: (actor: PrivateEmailActor, identity: Identity, revision: string) =>
      read(actor, identity, revision),
  };
}
