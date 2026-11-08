import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const reference = z.strictObject({ fileId: id, version: id });
const scopeSchema = z.strictObject({
  tenantId: id,
  userId: id,
  projectId: id.nullable(),
  conversationId: id,
});
export const draftFileReferences: z.ZodType<Reference[]> = z
  .array(reference)
  .max(10)
  .refine((items) => new Set(items.map((item) => item.fileId)).size === items.length);

type Scope = { tenantId: string; userId: string; projectId: string | null; conversationId: string };
type Reference = { fileId: string; version: string };
export type FileSnapshot = Reference & {
  filename: string;
  contentType: string;
  content: Buffer;
};
export type ManifestItem = Reference & {
  filename: string;
  contentType: string;
  sha256: string;
  size: number;
};

/** The supplied opener must authorize the exact scope and version, and honor cancellation. */
export function createDraftFileStreamReader(deps: {
  openAuthorized: (
    scope: Scope,
    ref: Reference,
    signal?: AbortSignal,
  ) => Promise<(Omit<FileSnapshot, 'content'> & { stream: Readable }) | null>;
}) {
  return async (
    scope: Scope,
    ref: Reference,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<FileSnapshot | null> => {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > PRIVATE_DRAFT_MIME_MAX_BYTES)
      throw new Error('EMAIL_DRAFT_INVALID');
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    const source = await deps.openAuthorized(scope, ref, signal);
    if (signal?.aborted) {
      source?.stream.destroy();
      throw new Error('EMAIL_DRAFT_CANCELLED');
    }
    if (!source) return null;
    if (source.fileId !== ref.fileId || source.version !== ref.version) {
      source.stream.destroy();
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const onAbort = () => source.stream.destroy(new Error('EMAIL_DRAFT_CANCELLED'));
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      for await (const chunk of source.stream) {
        if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array))
          throw new Error('EMAIL_DRAFT_INVALID');
        size += chunk.byteLength;
        if (size > maxBytes) throw new Error('EMAIL_DRAFT_INVALID');
        chunks.push(Buffer.from(chunk));
      }
      return {
        fileId: source.fileId,
        version: source.version,
        filename: source.filename,
        contentType: source.contentType,
        content: Buffer.concat(chunks, size),
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      source.stream.destroy();
    }
  };
}

export function draftFilesMatchManifest(
  requested: Reference[],
  prepared: { files: FileSnapshot[]; manifest: ManifestItem[] },
): boolean {
  if (requested.length !== prepared.files.length || requested.length !== prepared.manifest.length)
    return false;
  let total = 0;
  for (let index = 0; index < requested.length; index++) {
    const ref = requested[index];
    const file = prepared.files[index];
    const entry = prepared.manifest[index];
    if (!file || !entry || !Buffer.isBuffer(file.content)) return false;
    total += file.content.length;
    if (
      total > PRIVATE_DRAFT_MIME_MAX_BYTES ||
      file.fileId !== ref.fileId ||
      file.version !== ref.version ||
      entry.fileId !== ref.fileId ||
      entry.version !== ref.version ||
      file.filename !== entry.filename ||
      file.contentType !== entry.contentType ||
      file.content.length !== entry.size ||
      createHash('sha256').update(file.content).digest('hex') !== entry.sha256
    )
      return false;
  }
  return true;
}

/** The host must enforce ownership, Project membership and version while opening each snapshot. */
export function createDraftFileResolver(deps: {
  readAuthorized: (
    scope: Scope,
    reference: Reference,
    maxBytes: number,
    signal?: AbortSignal,
  ) => Promise<FileSnapshot | null>;
  isAuthorized: (scope: Scope, manifest: ManifestItem[], signal?: AbortSignal) => Promise<boolean>;
}) {
  return async (
    unparsedScope: unknown,
    unparsedReferences: unknown,
    signal?: AbortSignal,
  ): Promise<{ files: FileSnapshot[]; manifest: ManifestItem[] }> => {
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    const scope = scopeSchema.parse(unparsedScope);
    const requested = draftFileReferences.parse(unparsedReferences);
    const files: FileSnapshot[] = [];
    const manifest: ManifestItem[] = [];
    let bytes = 0;
    for (const item of requested) {
      const snapshot = await deps.readAuthorized(
        scope,
        item,
        PRIVATE_DRAFT_MIME_MAX_BYTES - bytes,
        signal,
      );
      if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
      if (
        !snapshot ||
        snapshot.fileId !== item.fileId ||
        snapshot.version !== item.version ||
        !Buffer.isBuffer(snapshot.content)
      ) {
        throw new Error('EMAIL_DRAFT_FILE_DENIED');
      }
      if (snapshot.content.length > PRIVATE_DRAFT_MIME_MAX_BYTES - bytes) {
        throw new Error('EMAIL_DRAFT_INVALID');
      }
      const content = Buffer.from(snapshot.content);
      bytes += content.length;
      files.push({
        fileId: item.fileId,
        version: item.version,
        filename: snapshot.filename,
        contentType: snapshot.contentType,
        content,
      });
      manifest.push({
        fileId: item.fileId,
        version: item.version,
        filename: snapshot.filename,
        contentType: snapshot.contentType,
        size: content.length,
        sha256: createHash('sha256').update(content).digest('hex'),
      });
    }
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    if (!(await deps.isAuthorized(scope, manifest, signal)))
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    return { files, manifest };
  };
}
