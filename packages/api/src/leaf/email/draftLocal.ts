import path from 'node:path';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

type Storage = { source: string; filepath: string; storageKey?: string };
type Roots = { uploads: string; images: string };

async function closeHandles(handles: (FileHandle | undefined)[]): Promise<void> {
  const closed = await Promise.allSettled(
    handles.filter((handle) => handle !== undefined).map((handle) => handle.close()),
  );
  if (closed.some((result) => result.status === 'rejected'))
    throw new Error('EMAIL_DRAFT_FILE_CLOSE_FAILED');
}

async function requireTrustedDirectory(handle: FileHandle): Promise<void> {
  const stat = await handle.stat();
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
    throw new Error('EMAIL_DRAFT_FILE_DENIED');
}

/** Linux only: roots and their directories must be controlled by the server, not untrusted users. */
export function createDraftLocalOpener(roots: Roots) {
  return async (scope: { userId: string }, storage: Storage, signal?: AbortSignal) => {
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
    if (
      process.platform !== 'linux' ||
      !/^[a-f0-9]{24}$/.test(scope.userId) ||
      !['local', 'text'].includes(storage.source) ||
      storage.storageKey
    )
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const match =
      /^\/(uploads|images)\/([a-f0-9]{24})\/([^/\\:?#\p{Cc}]+)(?:\?v=\d{1,16})?(?![\s\S])/u.exec(
        storage.filepath,
      );
    if (!match || match[2] !== scope.userId || match[3] === '.' || match[3] === '..')
      throw new Error('EMAIL_DRAFT_FILE_DENIED');
    const root = match[1] === 'uploads' ? roots.uploads : roots.images;
    if (!path.isAbsolute(root) || root.includes('\0')) throw new Error('EMAIL_DRAFT_FILE_DENIED');
    let rootFd: FileHandle | undefined;
    let ownerFd: FileHandle | undefined;
    let fileFd: FileHandle | undefined;
    try {
      const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
      rootFd = await open(root, flags);
      await requireTrustedDirectory(rootFd);
      ownerFd = await open(`/proc/self/fd/${rootFd.fd}/${scope.userId}`, flags);
      await requireTrustedDirectory(ownerFd);
      fileFd = await open(
        `/proc/self/fd/${ownerFd.fd}/${match[3]}`,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const stat = await fileFd.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('EMAIL_DRAFT_FILE_DENIED');
      if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
      await ownerFd.close();
      ownerFd = undefined;
      await rootFd.close();
      rootFd = undefined;
      if (signal?.aborted) throw new Error('EMAIL_DRAFT_CANCELLED');
      const stream = fileFd.createReadStream({ autoClose: true });
      fileFd = undefined;
      return stream;
    } finally {
      await closeHandles([fileFd, ownerFd, rootFd]);
    }
  };
}
