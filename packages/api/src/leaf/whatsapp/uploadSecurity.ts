import { z } from 'zod';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve, delimiter } from 'node:path';
import { lstat, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { FoundationError } from '../foundation/types';

export const WHATSAPP_UPLOAD_MAX_BYTES: number = 100 * 1024 * 1024;
export const WHATSAPP_UPLOAD_TTL_MS: number = 24 * 60 * 60 * 1000;
export const WHATSAPP_DWG_MIME = 'application/vnd.autodesk.dwg';

const dwgSignatures = new Set([
  'AC1002',
  'AC1003',
  'AC1004',
  'AC1006',
  'AC1009',
  'AC1012',
  'AC1014',
  'AC1015',
  'AC1018',
  'AC1021',
  'AC1024',
  'AC1027',
  'AC1032',
]);

function samePath(first: string, second: string): boolean {
  return process.platform === 'win32'
    ? first.toLowerCase() === second.toLowerCase()
    : first === second;
}

/** The configured root must already exist and be private to the service identity. */
export async function whatsappUploadRoot(root: string): Promise<string> {
  if (
    typeof root !== 'string' ||
    !isAbsolute(root) ||
    root !== root.trim() ||
    root.includes('\0') ||
    root.includes(delimiter) ||
    resolve(root) === resolve(root, '..')
  )
    throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
  const canonical = await realpath(root);
  const info = await lstat(root);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    !samePath(canonical, resolve(root)) ||
    (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
  )
    throw new FoundationError('WHATSAPP_UPLOAD_ROOT_UNSAFE');
  return canonical;
}

export async function whatsappUploadDirectory(root: string, id: string): Promise<string> {
  if (!z.string().uuid().safeParse(id).success)
    throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
  const directory = join(await whatsappUploadRoot(root), id);
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    !samePath(await realpath(directory), directory)
  )
    throw new FoundationError('WHATSAPP_UPLOAD_PATH_UNSAFE');
  return directory;
}

export function whatsappUploadFilename(filename: string): string {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename.length > 255 ||
    filename !== filename.trim() ||
    /[/\\:]/.test(filename) ||
    Array.from(filename).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    filename === '.' ||
    filename === '..'
  )
    throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
  return filename;
}

export type WhatsAppUploadTypeDetector = (path: string) => Promise<{ mime: string } | undefined>;

const supported = new Map<string, WhatsAppUploadEvidence['mediaType']>([
  ['image/png', 'image'],
  ['image/jpeg', 'image'],
  ['image/gif', 'image'],
  ['image/webp', 'document'],
  ['audio/mpeg', 'audio'],
  ['audio/ogg', 'audio'],
  ['audio/opus', 'audio'],
  ['audio/mp4', 'audio'],
  ['audio/webm', 'audio'],
  ['audio/wav', 'audio'],
  ['audio/x-wav', 'audio'],
  ['audio/flac', 'audio'],
  ['video/mp4', 'video'],
  ['video/webm', 'video'],
  [WHATSAPP_DWG_MIME, 'document'],
  ['application/pdf', 'document'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'document'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document'],
  ['text/plain', 'document'],
]);

export interface WhatsAppUploadEvidence {
  path: string;
  directory: string;
  byteLength: number;
  sha256: string;
  mimeType: string;
  mediaType: 'image' | 'video' | 'audio' | 'document';
}

/** Keep the .dwg suffix tied to bytes that carry a supported DWG header. */
export function validateWhatsAppUploadFilename(filename: string, mimeType: string): void {
  const hasDwgExtension = filename.toLowerCase().endsWith('.dwg');
  if (hasDwgExtension !== (mimeType === WHATSAPP_DWG_MIME))
    throw new FoundationError('WHATSAPP_UPLOAD_TYPE_UNSUPPORTED');
}

/** Hash every byte with bounded memory; MIME comes from bytes, never the multipart label. */
export async function inspectWhatsAppUpload(
  root: string,
  id: string,
  detectFileType: WhatsAppUploadTypeDetector,
): Promise<WhatsAppUploadEvidence> {
  if (typeof detectFileType !== 'function')
    throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
  const directory = await whatsappUploadDirectory(root, id);
  const path = join(directory, 'payload');
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    !samePath(await realpath(path), path)
  )
    throw new FoundationError('WHATSAPP_UPLOAD_PATH_UNSAFE');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (
      before.dev !== info.dev ||
      before.ino !== info.ino ||
      before.size <= 0 ||
      before.size > WHATSAPP_UPLOAD_MAX_BYTES
    )
      throw new FoundationError('WHATSAPP_UPLOAD_BYTES_INVALID');
    const header = Buffer.alloc(6);
    const { bytesRead: headerLength } = await handle.read(header, 0, header.length, 0);
    const hasDwgSignature =
      headerLength === header.length && dwgSignatures.has(header.toString('ascii'));
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let textValid = true;
    let byteLength = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      byteLength += bytesRead;
      if (byteLength > WHATSAPP_UPLOAD_MAX_BYTES)
        throw new FoundationError('WHATSAPP_UPLOAD_BYTES_INVALID');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (textValid) {
        try {
          const decoded = decoder.decode(chunk, { stream: true });
          if (
            Array.from(decoded).some((character) => {
              const code = character.charCodeAt(0);
              return code === 127 || (code < 32 && ![9, 10, 13].includes(code));
            })
          )
            textValid = false;
        } catch {
          textValid = false;
        }
      }
    }
    if (textValid) {
      try {
        decoder.decode();
      } catch {
        textValid = false;
      }
    }
    const detected = hasDwgSignature ? undefined : await detectFileType(path);
    const after = await handle.stat();
    const current = await lstat(path);
    await whatsappUploadDirectory(root, id);
    if (
      byteLength !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      current.isSymbolicLink()
    )
      throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
    const mimeType = hasDwgSignature
      ? WHATSAPP_DWG_MIME
      : (detected?.mime ?? (textValid ? 'text/plain' : undefined));
    if (mimeType === undefined) throw new FoundationError('WHATSAPP_UPLOAD_TYPE_UNSUPPORTED');
    const mediaType = supported.get(mimeType);
    if (!mediaType) throw new FoundationError('WHATSAPP_UPLOAD_TYPE_UNSUPPORTED');
    return { path, directory, mimeType, mediaType, byteLength, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

/** Delete only the fixed payload and empty UUID directory belonging to a ledger receipt. */
export async function removeWhatsAppUpload(root: string, id: string): Promise<void> {
  if (!z.string().uuid().safeParse(id).success)
    throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
  await whatsappUploadRoot(root);
  let directory: string;
  try {
    directory = await whatsappUploadDirectory(root, id);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  const path = join(directory, 'payload');
  try {
    const file = await lstat(path);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.nlink !== 1 ||
      !samePath(await realpath(path), path)
    )
      throw new FoundationError('WHATSAPP_UPLOAD_PATH_UNSAFE');
    await unlink(path);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  await rmdir(directory);
}
