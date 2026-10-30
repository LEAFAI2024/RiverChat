import { networkInterfaces } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { lstat, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { UserRoleMergeError } from '../methods/roleMerge';

const execute = promisify(execFile);

/**
 * Offline fence for one operator in an isolated loopback namespace.
 * The maintenance owner must exclusively control container/namespace attachment,
 * scheduled startup and the read-only mount of the same Mongo data volume.
 */
export function createOfflineRoleFence(
  mongoose: typeof import('mongoose'),
): <T>(
  scope: { roleName: 'USER' | 'ADMIN'; tenantId: string },
  operation: (assertLockOwnership: () => Promise<void>) => Promise<T>,
) => Promise<T> {
  async function verify(): Promise<void> {
    if (process.platform !== 'linux')
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_LINUX_REQUIRED');
    const links = await readdir('/sys/class/net');
    const interfaces = networkInterfaces();
    if (
      links.length !== 1 ||
      links[0] !== 'lo' ||
      Object.keys(interfaces).some((name) => name !== 'lo') ||
      !interfaces.lo?.some((entry) => entry.address === '127.0.0.1' && entry.internal)
    ) {
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_NETWORK_NOT_ISOLATED');
    }
    const connection = mongoose.connection;
    if (connection.readyState !== 1 || connection.host !== '127.0.0.1' || !connection.db) {
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_MONGO_NOT_LOOPBACK');
    }
    const info: { parsed?: { storage?: { dbPath?: string }; net?: { bindIp?: string } } } =
      await connection.db.admin().command({ getCmdLineOpts: 1 });
    const dbPath = info.parsed?.storage?.dbPath;
    if (!dbPath || !isAbsolute(dbPath) || info.parsed?.net?.bindIp !== '127.0.0.1') {
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_MONGO_CONFIGURATION_INVALID');
    }
    const lockPath = join(dbPath, 'mongod.lock');
    const lock = await lstat(lockPath);
    if (!lock.isFile() || lock.isSymbolicLink())
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_LOCK_INVALID');
    try {
      await execute('flock', ['-n', '-s', lockPath, 'true']);
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_MONGO_LOCK_NOT_HELD');
    } catch (error) {
      if (error instanceof UserRoleMergeError) throw error;
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 1 ||
        !('stderr' in error) ||
        error.stderr !== ''
      ) {
        throw new UserRoleMergeError('USER_ROLE_OFFLINE_LOCK_CHECK_FAILED');
      }
    }
    const after = await lstat(lockPath);
    if (lock.dev !== after.dev || lock.ino !== after.ino)
      throw new UserRoleMergeError('USER_ROLE_OFFLINE_LOCK_CHANGED');
  }
  return async (_scope, operation) => {
    await verify();
    const result = await operation(verify);
    await verify();
    return result;
  };
}
