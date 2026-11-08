import { z } from 'zod';
import type { Readable } from 'node:stream';
import type { FileSnapshot } from './draftFiles';
import { createDraftFileStreamReader } from './draftFiles';

type Metadata = {
  fileId: string;
  version: string;
  filename: string;
  contentType: string;
  bytes: number;
  storage: {
    source: string;
    filepath: string;
    storageKey?: string;
    storageRegion?: string;
  };
};
const metadataSchema: z.ZodType<Metadata> = z.strictObject({
  fileId: z.string().min(1),
  version: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  bytes: z.number().int().nonnegative().safe(),
  storage: z.strictObject({
    source: z.string().min(1),
    filepath: z.string().min(1),
    storageKey: z.string().optional(),
    storageRegion: z.string().optional(),
  }),
});
type Scope = { tenantId: string; userId: string; projectId: string | null; conversationId: string };
type Reference = { fileId: string; version: string };

/** The host supplies owner-scoped metadata, Project authorization, and a storage strategy. */
export function createDraftStorageReader(deps: {
  lookup: (
    scope: Pick<Scope, 'tenantId' | 'userId' | 'conversationId'>,
    ref: Reference,
  ) => Promise<Metadata | null>;
  authorizeProject: (scope: Scope, signal?: AbortSignal) => Promise<boolean>;
  openStorage: (
    scope: Scope,
    storage: Metadata['storage'],
    signal?: AbortSignal,
  ) => Promise<Readable>;
}) {
  return async (
    scope: Scope,
    ref: Reference,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<FileSnapshot> => {
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    const allowed = await deps.authorizeProject(scope, signal);
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    if (!allowed) throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const owner = {
      tenantId: scope.tenantId,
      userId: scope.userId,
      conversationId: scope.conversationId,
    };
    const initialMetadata = await deps.lookup(owner, ref);
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    const parsed = metadataSchema.safeParse(initialMetadata);
    if (!parsed.success || parsed.data.fileId !== ref.fileId || parsed.data.version !== ref.version)
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const source = parsed.data;
    if (source.bytes > maxBytes) throw new Error('EMAIL_DRAFT_INVALID');
    const read = createDraftFileStreamReader({
      openAuthorized: async (_scope, _ref, currentSignal) => ({
        fileId: source.fileId,
        version: source.version,
        filename: source.filename,
        contentType: source.contentType,
        stream: await deps.openStorage(scope, source.storage, currentSignal),
      }),
    });
    const snapshot = await read(scope, ref, maxBytes, signal);
    if (!snapshot || snapshot.content.length !== source.bytes)
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const currentMetadata = await deps.lookup(owner, ref);
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    const current = metadataSchema.safeParse(currentMetadata);
    if (!current.success || JSON.stringify(current.data) !== JSON.stringify(source))
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const stillAllowed = await deps.authorizeProject(scope, signal);
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    if (!stillAllowed) throw new Error('EMAIL_DRAFT_FILE_DENIED');
    return snapshot;
  };
}
