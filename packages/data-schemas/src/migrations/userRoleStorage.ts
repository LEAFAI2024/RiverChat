import { dirname, parse } from 'node:path';
import { lstat, mkdir } from 'node:fs/promises';
import { UserRoleMergeError } from '../methods/roleMerge';

/** Restrict snapshots to a private, owned directory and non-writable ancestor chain. */
export async function secureRoleRecordDirectory(path: string): Promise<void> {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') {
    throw new UserRoleMergeError('USER_ROLE_MERGE_STORAGE_ACL_UNVERIFIED');
  }
  const uid = process.getuid();
  let current = dirname(path);
  const root = parse(current).root;
  while (true) {
    const parent = await lstat(current);
    if (
      !parent.isDirectory() ||
      parent.isSymbolicLink() ||
      (parent.uid !== uid && parent.uid !== 0) ||
      (parent.mode & 0o022) !== 0
    ) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_STORAGE_ANCESTOR_UNSAFE');
    }
    if (current === root) break;
    current = dirname(current);
  }
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST')
      throw error;
  }
  const directory = await lstat(path);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    directory.uid !== uid ||
    (directory.mode & 0o077) !== 0
  ) {
    throw new UserRoleMergeError('USER_ROLE_MERGE_STORAGE_DIRECTORY_UNSAFE');
  }
}

/** Existing files must be owned regular files with no group or other access. */
export async function secureRoleRecordFile(path: string): Promise<void> {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') {
    throw new UserRoleMergeError('USER_ROLE_MERGE_STORAGE_ACL_UNVERIFIED');
  }
  const file = await lstat(path);
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.nlink !== 1 ||
    file.uid !== process.getuid() ||
    (file.mode & 0o077) !== 0
  ) {
    throw new UserRoleMergeError('USER_ROLE_MERGE_STORAGE_FILE_UNSAFE');
  }
}
