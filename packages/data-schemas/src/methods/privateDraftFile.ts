import type { Model } from 'mongoose';
import type { IMongoFile } from '../types/file';
import { SYSTEM_TENANT_ID, tenantStorage } from '../config/tenantContext';

type StoredFile = {
  user: { toString(): string };
  tenantId: string;
  conversationId: string;
  file_id: string;
  updatedAt: Date;
  expiredAt?: Date | null;
  filename: string;
  type: string;
  source: string;
  filepath: string;
  storageKey?: string;
  storageRegion?: string;
  bytes: number;
};
type Scope = { tenantId: string; userId: string; conversationId: string };
type Reference = { fileId: string; version: string };
type FileMetadata = {
  fileId: string;
  version: string;
  filename: string;
  contentType: string;
  bytes: number;
  storage: { source: string; filepath: string; storageKey?: string; storageRegion?: string };
};

/** Local metadata may only reference a single file in the owner's upload or image directory.
 * This is not a symlink-safe open; the host must still use an independently safe storage opener. */
function isOwnedLocalPath(filepath: string, userId: string): boolean {
  const prefix = [`/uploads/${userId}/`, `/images/${userId}/`].find((part) =>
    filepath.startsWith(part),
  );
  if (!prefix) return false;
  const storedName = filepath.slice(prefix.length);
  const queryIndex = storedName.indexOf('?');
  if (queryIndex !== -1 && !/^\?v=\d{1,16}(?![\s\S])/.test(storedName.slice(queryIndex)))
    return false;
  const name = queryIndex === -1 ? storedName : storedName.slice(0, queryIndex);
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/:?#\p{Cc}]/u.test(name);
}

/** The timestamp identifies metadata only, not immutable storage content.
 * Caller must authorize the active Project and private conversation and bind actual bytes separately. */
export function createPrivateDraftFileLookup(
  files: Model<IMongoFile>,
): (scope: Scope, ref: Reference) => Promise<FileMetadata | null> {
  return async (scope: Scope, ref: Reference): Promise<FileMetadata | null> => {
    const context = tenantStorage.getStore();
    if (
      !scope.tenantId ||
      scope.tenantId === SYSTEM_TENANT_ID ||
      context?.tenantId !== scope.tenantId ||
      context.userId !== scope.userId ||
      !/^[a-f0-9]{24}$/.test(scope.userId) ||
      typeof scope.conversationId !== 'string' ||
      !scope.conversationId ||
      scope.conversationId.length > 256 ||
      scope.conversationId.trim() !== scope.conversationId ||
      /\p{Cc}/u.test(scope.conversationId) ||
      typeof ref.fileId !== 'string' ||
      !ref.fileId ||
      ref.fileId.length > 256 ||
      ref.fileId.trim() !== ref.fileId ||
      /\p{Cc}/u.test(ref.fileId) ||
      typeof ref.version !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(ref.version)
    )
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const version = new Date(ref.version);
    if (!Number.isFinite(version.getTime()) || version.toISOString() !== ref.version)
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const rows = await files
      .find({
        tenantId: scope.tenantId,
        user: scope.userId,
        conversationId: scope.conversationId,
        file_id: ref.fileId,
        updatedAt: version,
        $or: [{ expiredAt: null }, { expiredAt: { $gt: new Date() } }],
      })
      .select(
        'tenantId user conversationId file_id updatedAt expiredAt filename type source filepath storageKey storageRegion bytes',
      )
      .limit(2)
      .lean<StoredFile[]>()
      .exec();
    if (rows.length !== 1) return null;
    const file = rows[0];
    if (
      file.tenantId !== scope.tenantId ||
      file.user?.toString() !== scope.userId ||
      file.conversationId !== scope.conversationId ||
      file.file_id !== ref.fileId ||
      (file.expiredAt instanceof Date && file.expiredAt.getTime() <= Date.now()) ||
      !(file.updatedAt instanceof Date) ||
      file.updatedAt.toISOString() !== ref.version ||
      !file.filename ||
      !file.type ||
      !file.source ||
      !file.filepath ||
      ((file.source === 'local' || file.source === 'text') &&
        (Boolean(file.storageKey) || !isOwnedLocalPath(file.filepath, scope.userId))) ||
      [
        file.filename,
        file.type,
        file.source,
        file.filepath,
        file.storageKey,
        file.storageRegion,
      ].some((value) => value?.includes('\0')) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0
    )
      return null;
    return {
      fileId: file.file_id,
      version: ref.version,
      filename: file.filename,
      contentType: file.type,
      bytes: file.bytes,
      storage: {
        source: file.source,
        filepath: file.filepath,
        storageKey: file.storageKey,
        storageRegion: file.storageRegion,
      },
    };
  };
}
