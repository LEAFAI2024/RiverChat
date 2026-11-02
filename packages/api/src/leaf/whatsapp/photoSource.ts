import type {
  OwnedNativeInstructionImageInput,
  OwnedNativeInstructionImageReader,
} from 'librechat-data-provider';
import type { Readable } from 'node:stream';
import type { WhatsAppPhotoEvidence } from './photoEvidence';
import { readWhatsAppActionPhoto, untilCancelled } from './photoEvidence';
import { FoundationError } from '../foundation/types';

type Storage = { source: string; filepath: string; storageKey?: string; storageRegion?: string };

/** Internal adapter: storage coordinates are read from the verified file, never from the model. */
export async function readOwnedWhatsAppPhoto(options: {
  input: OwnedNativeInstructionImageInput;
  reader: OwnedNativeInstructionImageReader;
  open: (storage: Storage, signal?: AbortSignal) => Promise<Readable>;
  detect: (bytes: Buffer, signal?: AbortSignal) => Promise<{ mime: string } | undefined>;
  authorize: (signal?: AbortSignal) => Promise<void>;
  maxBytes: number;
  signal?: AbortSignal;
  expected?: WhatsAppPhotoEvidence;
}): Promise<{ bytes: Buffer; evidence: WhatsAppPhotoEvidence }> {
  const { input, reader, authorize, signal } = options;
  signal?.throwIfAborted();
  await untilCancelled(authorize(signal), signal);
  const initial = await untilCancelled(reader.resolveOwnedNativeInstructionImage(input), signal);
  if (!initial.ok) throw new FoundationError(initial.error.code);
  const same = async (currentSignal?: AbortSignal) => {
    await authorize(currentSignal);
    const current = await reader.resolveOwnedNativeInstructionImage(input);
    if (!current.ok) throw new FoundationError(current.error.code);
    if (
      current.image.fileId !== input.fileId ||
      current.image.mimeType !== initial.image.mimeType ||
      current.nativeScope.kind !== initial.nativeScope.kind ||
      current.nativeScope.tenantId !== initial.nativeScope.tenantId ||
      current.storage.source !== initial.storage.source ||
      current.storage.filepath !== initial.storage.filepath ||
      current.storage.storageKey !== initial.storage.storageKey ||
      current.storage.storageRegion !== initial.storage.storageRegion
    )
      throw new FoundationError('WHATSAPP_PHOTO_SOURCE_CHANGED');
  };
  if (
    initial.image.fileId !== input.fileId ||
    initial.nativeScope.tenantId !== (input.nativeTenantId ?? null)
  )
    throw new FoundationError('WHATSAPP_PHOTO_SOURCE_CHANGED');
  return readWhatsAppActionPhoto({
    fileId: input.fileId,
    declaredMimeType: initial.image.mimeType,
    maxBytes: options.maxBytes,
    signal,
    expected: options.expected,
    authorize: same,
    open: (openSignal) => options.open(initial.storage, openSignal),
    detect: options.detect,
  });
}
