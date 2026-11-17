import { MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES } from 'librechat-data-provider';
import type { AuthContext } from '../foundation/types';
import type { ServerRequest } from '~/types';

export interface PersonalContactCardPhotoFile {
  file_id: string;
  filepath: string;
  source: string;
  type: string;
  bytes: number;
  storageKey?: string;
  storageRegion?: string;
  model?: string;
  tenantId?: string;
}

export type PersonalContactCardPhotoImage = {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/avif';
  bytes: Uint8Array;
};

const imageMimeTypes = new Set<PersonalContactCardPhotoImage['mimeType']>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

function attachedFileId(file: unknown): string | undefined {
  if (file === null || typeof file !== 'object' || Array.isArray(file) || !('file_id' in file))
    return undefined;
  return typeof file.file_id === 'string' ? file.file_id : undefined;
}

/**
 * Resolves only the single image attached to the authenticated card-saving request, then
 * validates its stored bytes before returning a durable contact-owned copy.
 */
export function createPersonalContactCardPhotoResolver(options: {
  findOwnedFiles: (
    userId: string,
    tenantId: string,
    fileIds: string[],
  ) => Promise<PersonalContactCardPhotoFile[]>;
  openFile: (
    request: ServerRequest,
    file: PersonalContactCardPhotoFile,
  ) => Promise<AsyncIterable<Uint8Array> | null>;
  detectMimeType: (bytes: Uint8Array) => Promise<string | undefined>;
  maxBytes?: (request: ServerRequest) => number;
}): (request: ServerRequest, owner: AuthContext) => Promise<PersonalContactCardPhotoImage | null> {
  return async (request, owner) => {
    const maxBytes = options.maxBytes?.(request) ?? MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES;
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1_048_576 ||
      maxBytes > MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES
    )
      return null;
    const requestBody: unknown = request.body;
    const attached =
      requestBody !== null &&
      typeof requestBody === 'object' &&
      !Array.isArray(requestBody) &&
      'files' in requestBody &&
      Array.isArray(requestBody.files)
        ? requestBody.files
        : [];
    const fileIds = [
      ...new Set(attached.map(attachedFileId).filter((id): id is string => id !== undefined)),
    ];
    const userId = request.user?.id;
    const tenantId = request.user?.tenantId;
    if (
      fileIds.length === 0 ||
      fileIds.length > 100 ||
      fileIds.some((fileId) => fileId.length === 0 || fileId.length > 256) ||
      typeof userId !== 'string' ||
      typeof tenantId !== 'string' ||
      userId !== owner.riverUserId ||
      tenantId !== owner.tenantId
    ) {
      return null;
    }

    const files = await options.findOwnedFiles(userId, tenantId, fileIds);
    const images = files.filter(
      (file) =>
        fileIds.includes(file.file_id) &&
        typeof file.type === 'string' &&
        file.type.startsWith('image/'),
    );
    if (images.length !== 1) return null;

    const file = images[0];
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > maxBytes) return null;
    const stream = await options.openFile(request, file);
    if (!stream) return null;

    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    for await (const chunk of stream) {
      byteLength += chunk.byteLength;
      if (byteLength > file.bytes || byteLength > maxBytes) {
        const destroy = (stream as AsyncIterable<Uint8Array> & { destroy?: () => void }).destroy;
        destroy?.call(stream);
        return null;
      }
      chunks.push(chunk);
    }
    if (byteLength === 0 || byteLength !== file.bytes) return null;

    const buffer = Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk)),
      byteLength,
    );
    const mimeType = await options.detectMimeType(buffer);
    if (
      mimeType == null ||
      !imageMimeTypes.has(mimeType as PersonalContactCardPhotoImage['mimeType'])
    )
      return null;
    return {
      mimeType: mimeType as PersonalContactCardPhotoImage['mimeType'],
      bytes: buffer,
    };
  };
}
