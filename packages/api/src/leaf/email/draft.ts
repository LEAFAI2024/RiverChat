import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { PrivateDraftJournal, PrivateDraftReservation } from '@librechat/data-schemas';
import type { FileSnapshot, ManifestItem } from './draftFiles';
import { draftFileReferences, draftFilesMatchManifest } from './draftFiles';

const uid = z.number().int().min(1).max(0xffffffff);
const draftIdentity: z.ZodObject<{ uid: z.ZodNumber; uidValidity: z.ZodNumber }, 'strict'> =
  z.strictObject({ uid, uidValidity: uid });
const address = z
  .string()
  .max(254)
  .email()
  .regex(/^[\x21-\x7e]+$/);

type DraftFields = {
  attachments: z.ZodOptional<typeof draftFileReferences>;
  operationId: z.ZodType<string>;
  to: z.ZodArray<z.ZodString>;
  cc: z.ZodArray<z.ZodString>;
  subject: z.ZodType<string>;
  text: z.ZodType<string>;
};
const fields: DraftFields = {
  attachments: draftFileReferences.optional(),
  operationId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase()),
  to: z.array(address).max(20),
  cc: z.array(address).max(20),
  subject: z
    .string()
    .max(998)
    .refine((value) => !/\p{Cc}/u.test(value)),
  text: z
    .string()
    .max(64 * 1024)
    .refine((value) => Buffer.byteLength(value, 'utf8') <= 64 * 1024 && !value.includes('\0')),
};

export const privateEmailDraftSchema: z.ZodDiscriminatedUnion<
  'operation',
  [
    z.ZodObject<DraftFields & { operation: z.ZodLiteral<'create'> }, 'strict'>,
    z.ZodObject<
      DraftFields & { operation: z.ZodLiteral<'update'>; previous: typeof draftIdentity },
      'strict'
    >,
  ]
> = z.discriminatedUnion('operation', [
  z.strictObject({ ...fields, operation: z.literal('create') }),
  z.strictObject({ ...fields, operation: z.literal('update'), previous: draftIdentity }),
]);

type DraftInput = z.infer<typeof privateEmailDraftSchema>;
type DraftIdentity = z.infer<typeof draftIdentity>;
const draftReceipt = draftIdentity.extend({ folder: z.string().min(1).max(1024).optional() });
type DraftReceipt = DraftIdentity & { folder?: string };
type Scope = {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  mailboxRevision: number;
};

const scopeId = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());
const scopeSchema: z.ZodType<Scope> = z.strictObject({
  tenantId: scopeId,
  userId: scopeId,
  sessionId: z.string().regex(/^[a-f0-9]{64}$/),
  projectId: scopeId.nullable(),
  conversationId: scopeId,
  mailboxId: scopeId,
  mailboxRevision: z.number().int().positive().safe(),
});

type FailureCode =
  | 'EMAIL_DRAFT_INVALID'
  | 'EMAIL_DRAFT_UPDATE_UNSUPPORTED'
  | 'EMAIL_DRAFT_ACCESS_DENIED'
  | 'EMAIL_DRAFT_CONFLICT'
  | 'EMAIL_DRAFT_CANCELLED'
  | 'EMAIL_DRAFT_OUTCOME_UNCERTAIN';

type Result =
  | { ok: true; draft: DraftReceipt; mailboxRevision?: number }
  | { ok: false; code: FailureCode };

class DraftCancelledBeforeDispatch extends Error {}

type PreparedFiles = { files: FileSnapshot[]; manifest: ManifestItem[] };
type Dependencies = PrivateDraftJournal & {
  resolveFiles?: (
    scope: Scope,
    refs: NonNullable<DraftInput['attachments']>,
    signal?: AbortSignal,
  ) => Promise<PreparedFiles>;
  /** Resolves a verified owner mailbox and enforces CREATE or UPDATE for the current request. */
  authorize: (operation: DraftInput['operation']) => Promise<Scope | null>;
  /** Writes only to the owner's configured Roundcube Drafts folder. No automatic retries. */
  save: (
    scope: Scope,
    input: DraftInput,
    markDispatched: () => void,
    reservation: PrivateDraftReservation,
    signal?: AbortSignal,
    files?: PreparedFiles,
  ) => Promise<unknown>;
};

function matchesScope(expected: Scope, actual: Scope | null): boolean {
  return (
    actual != null &&
    actual.tenantId === expected.tenantId &&
    actual.userId === expected.userId &&
    actual.sessionId === expected.sessionId &&
    actual.projectId === expected.projectId &&
    actual.conversationId === expected.conversationId &&
    actual.mailboxId === expected.mailboxId &&
    actual.mailboxRevision === expected.mailboxRevision
  );
}

/** Request-bound draft operation. A reserved write with unknown outcome remains blocked. */
export function createPrivateEmailDraftWriter(
  deps: Dependencies,
): (input: unknown, signal?: AbortSignal) => Promise<Result> {
  return async (unparsed: unknown, signal?: AbortSignal): Promise<Result> => {
    const parsed = privateEmailDraftSchema.safeParse(unparsed);
    if (!parsed.success) return { ok: false, code: 'EMAIL_DRAFT_INVALID' };
    if (signal?.aborted) return { ok: false, code: 'EMAIL_DRAFT_CANCELLED' };
    const input = parsed.data;
    const authorized = scopeSchema.safeParse(await deps.authorize(input.operation));
    if (!authorized.success) return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
    const scope = authorized.data;
    let preparedFiles: PreparedFiles | undefined;
    if (input.attachments?.length) {
      if (!deps.resolveFiles) return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
      try {
        const resolved = await deps.resolveFiles(scope, input.attachments, signal);
        if (!draftFilesMatchManifest(input.attachments, resolved))
          return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
        preparedFiles = {
          files: resolved.files.map((file) => ({
            fileId: file.fileId,
            version: file.version,
            filename: file.filename,
            contentType: file.contentType,
            content: Buffer.from(file.content),
          })),
          manifest: resolved.manifest.map((item) => ({
            fileId: item.fileId,
            version: item.version,
            filename: item.filename,
            contentType: item.contentType,
            sha256: item.sha256,
            size: item.size,
          })),
        };
      } catch (error) {
        if (
          signal?.aborted &&
          error != null &&
          typeof error === 'object' &&
          (('name' in error && error.name === 'AbortError') ||
            (error instanceof Error && error.message === 'EMAIL_DRAFT_CANCELLED'))
        )
          return { ok: false, code: 'EMAIL_DRAFT_CANCELLED' };
        if (error instanceof Error && error.message === 'EMAIL_DRAFT_FILE_DENIED')
          return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
        throw error;
      }
    }
    if (signal?.aborted) return { ok: false, code: 'EMAIL_DRAFT_CANCELLED' };
    const reservation: PrivateDraftReservation = {
      ...scope,
      operationId: input.operationId,
      attemptId: randomUUID(),
      digest: createHash('sha256')
        .update(JSON.stringify(preparedFiles ? { input, manifest: preparedFiles.manifest } : input))
        .digest('hex'),
      ...(input.operation === 'update' && { previous: input.previous }),
    };

    const reserved = preparedFiles
      ? await deps.reserve(
          reservation,
          preparedFiles.manifest.map(({ fileId, version, sha256, size }) => ({
            fileId,
            version,
            sha256,
            size,
          })),
        )
      : await deps.reserve(reservation);
    if (reserved.status === 'conflict') return { ok: false, code: 'EMAIL_DRAFT_CONFLICT' };
    if (reserved.status === 'pending') return { ok: false, code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN' };

    let allowed: boolean;
    try {
      allowed = matchesScope(scope, await deps.authorize(input.operation));
    } catch (error) {
      if (reserved.status === 'acquired') await deps.releaseBeforeDispatch(reservation);
      throw error;
    }
    if (!allowed || signal?.aborted) {
      if (reserved.status === 'acquired') await deps.releaseBeforeDispatch(reservation);
      return {
        ok: false,
        code: allowed ? 'EMAIL_DRAFT_CANCELLED' : 'EMAIL_DRAFT_ACCESS_DENIED',
      };
    }
    if (reserved.status === 'saved') {
      const receipt = draftReceipt.safeParse(reserved.draft);
      return receipt.success
        ? {
            ok: true,
            draft: receipt.data,
            ...(receipt.data.folder && { mailboxRevision: scope.mailboxRevision }),
          }
        : { ok: false, code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN' };
    }

    let saved: DraftReceipt;
    let dispatched = false;
    try {
      saved = draftReceipt.parse(
        await deps.save(
          scope,
          input,
          () => {
            if (signal?.aborted) throw new DraftCancelledBeforeDispatch();
            dispatched = true;
          },
          reservation,
          signal,
          preparedFiles,
        ),
      );
      if (!dispatched) {
        dispatched = true;
        throw new Error('EMAIL_DRAFT_DISPATCH_INVARIANT');
      }
      await deps.complete(reservation, saved);
    } catch (error) {
      if (!dispatched) {
        await deps.releaseBeforeDispatch(reservation);
        if (
          error instanceof DraftCancelledBeforeDispatch ||
          (signal?.aborted === true &&
            (error instanceof Error || error instanceof DOMException) &&
            (error.name === 'AbortError' || error.message === 'EMAIL_DRAFT_CANCELLED'))
        )
          return { ok: false, code: 'EMAIL_DRAFT_CANCELLED' };
        if (error instanceof Error && error.message === 'EMAIL_ACCESS_DENIED')
          return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
        if (error instanceof Error && error.message === 'EMAIL_DRAFT_UPDATE_UNSUPPORTED')
          return { ok: false, code: 'EMAIL_DRAFT_UPDATE_UNSUPPORTED' };
        throw error;
      }
      if (
        error instanceof Error &&
        (error.message === 'EMAIL_DRAFT_UPDATE_UNSUPPORTED' ||
          error.message === 'EMAIL_DRAFT_CONFLICT')
      ) {
        // Roundcube emits these only before consuming the grant or appending a message.
        // The journal row is still pending, so this exact response is safe to release.
        await deps.releaseBeforeDispatch(reservation);
        return { ok: false, code: error.message };
      }
      return { ok: false, code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN' };
    }

    return matchesScope(scope, await deps.authorize(input.operation))
      ? { ok: true, draft: saved, ...(saved.folder && { mailboxRevision: scope.mailboxRevision }) }
      : { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
  };
}
