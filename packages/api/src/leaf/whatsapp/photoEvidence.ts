import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { FoundationError } from '../foundation/types';

export interface WhatsAppPhotoEvidence {
  fileId: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
}

export function whatsappActionPhotoFilename(mimeType: string): string {
  const extension = (
    {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
      'image/gif': '.gif',
    } as Record<string, string | undefined>
  )[mimeType];
  if (!extension) throw new FoundationError('WHATSAPP_PHOTO_TYPE_UNSUPPORTED');
  return `whatsapp-photo${extension}`;
}

export function untilCancelled<T>(
  task: Promise<T>,
  signal?: AbortSignal,
  discard?: (value: T) => void,
): Promise<T> {
  if (!signal) return task;
  return new Promise((resolve, reject) => {
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      reject(new FoundationError('WHATSAPP_PHOTO_READ_CANCELLED'));
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    task.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        if (settled) {
          discard?.(value);
          return;
        }
        settled = true;
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        if (settled) return;
        settled = true;
        reject(error);
      },
    );
  });
}

/** The caller owns the exact user/message/file authorization and storage adapter. */
export async function readWhatsAppActionPhoto(options: {
  fileId: string;
  declaredMimeType: string;
  maxBytes: number;
  signal?: AbortSignal;
  authorize: (signal?: AbortSignal) => Promise<void>;
  open: (signal?: AbortSignal) => Promise<Readable>;
  detect: (bytes: Buffer, signal?: AbortSignal) => Promise<{ mime: string } | undefined>;
  expected?: WhatsAppPhotoEvidence;
}): Promise<{ bytes: Buffer; evidence: WhatsAppPhotoEvidence }> {
  const { fileId, declaredMimeType, maxBytes, signal, authorize, open, detect, expected } = options;
  if (
    !fileId ||
    fileId.trim() !== fileId ||
    fileId.includes('\0') ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1
  )
    throw new FoundationError('WHATSAPP_PHOTO_INPUT_INVALID');
  signal?.throwIfAborted();
  await untilCancelled(authorize(signal), signal);
  signal?.throwIfAborted();
  const stream = await untilCancelled(open(signal), signal, (late) => late.destroy());
  const abort = () => stream.destroy(new FoundationError('WHATSAPP_PHOTO_READ_CANCELLED'));
  signal?.addEventListener('abort', abort, { once: true });
  const chunks: Buffer[] = [];
  let byteLength = 0;
  try {
    signal?.throwIfAborted();
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new FoundationError('WHATSAPP_PHOTO_READ_INVALID');
      byteLength += chunk.byteLength;
      if (byteLength > maxBytes) throw new FoundationError('WHATSAPP_PHOTO_TOO_LARGE');
      chunks.push(Buffer.from(chunk));
    }
    signal?.removeEventListener('abort', abort);
    signal?.throwIfAborted();
    if (!byteLength) throw new FoundationError('WHATSAPP_PHOTO_READ_INVALID');
    const bytes = Buffer.concat(chunks, byteLength);
    const detected = await untilCancelled(detect(bytes, signal), signal);
    if (
      !detected ||
      !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(detected.mime) ||
      detected.mime !== declaredMimeType
    )
      throw new FoundationError('WHATSAPP_PHOTO_TYPE_UNSUPPORTED');
    const evidence = {
      fileId,
      mimeType: detected.mime,
      byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    if (
      expected &&
      (expected.fileId !== evidence.fileId ||
        expected.mimeType !== evidence.mimeType ||
        expected.byteLength !== evidence.byteLength ||
        expected.sha256 !== evidence.sha256)
    )
      throw new FoundationError('WHATSAPP_PHOTO_CHANGED');
    signal?.throwIfAborted();
    await untilCancelled(authorize(signal), signal);
    signal?.throwIfAborted();
    return { bytes, evidence };
  } finally {
    signal?.removeEventListener('abort', abort);
    stream.destroy();
  }
}
