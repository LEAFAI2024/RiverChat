import { dirname, isAbsolute, join, resolve } from 'node:path';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { secureRoleRecordDirectory, secureRoleRecordFile } from './userRoleStorage';
import { createOfflineRoleFence } from './offlineRoleFence';
import type {
  UserRoleMergeDeps,
  UserRoleMergeInput,
  UserRoleMergePlan,
  UserRoleMergeReceipt,
} from '../methods/roleMerge';
import { createUserRoleMergeMethods, UserRoleMergeError } from '../methods/roleMerge';

export interface UserRoleMergeOperatorOptions extends Omit<UserRoleMergeDeps, 'persistBackup'> {
  recordDirectory: string;
  /** Trusted host adapters may provide equivalent ACL verification. */
  recordStorage?: {
    verifyDirectory: (path: string) => Promise<void>;
    verifyFile: (path: string) => Promise<void>;
  };
}

/** Concrete local operator entry with durable, verified backups and apply receipts. */
export function createUserRoleMergeFileOperator(
  mongoose: typeof import('mongoose'),
  options: UserRoleMergeOperatorOptions,
): {
  readRecord: (path: string) => Promise<string>;
  dryRun: (input: UserRoleMergeInput) => Promise<{ plan: UserRoleMergePlan; planPath: string }>;
  apply: (
    plan: UserRoleMergePlan,
  ) => Promise<{ receipt: UserRoleMergeReceipt; receiptPath: string }>;
  rollback: (receipt: UserRoleMergeReceipt) => Promise<void>;
} {
  if (!isAbsolute(options.recordDirectory)) {
    throw new UserRoleMergeError('USER_ROLE_MERGE_RECORD_DIRECTORY_ABSOLUTE_REQUIRED');
  }

  const storage = options.recordStorage ?? {
    verifyDirectory: secureRoleRecordDirectory,
    verifyFile: secureRoleRecordFile,
  };

  async function readRecord(path: string): Promise<string> {
    if (!isAbsolute(path) || resolve(dirname(path)) !== resolve(options.recordDirectory)) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_RECORD_PATH_INVALID');
    }
    await storage.verifyDirectory(options.recordDirectory);
    await storage.verifyFile(path);
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      await storage.verifyDirectory(options.recordDirectory);
      await storage.verifyFile(path);
      const current = await lstat(path);
      if (opened.dev !== current.dev || opened.ino !== current.ino) {
        throw new UserRoleMergeError('USER_ROLE_MERGE_RECORD_CHANGED');
      }
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  }

  async function preserve(name: string, content: string): Promise<string> {
    await storage.verifyDirectory(options.recordDirectory);
    const path = join(options.recordDirectory, name);
    // Existing records are never overwritten. A retry reuses only byte-identical evidence.
    try {
      const handle = await open(path, 'wx', 0o600);
      try {
        await handle.writeFile(content, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST')
        throw error;
    }
    if ((await readRecord(path)) !== content) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_BACKUP_VERIFICATION_FAILED');
    }
    return path;
  }

  const methods = createUserRoleMergeMethods(mongoose, {
    getUserRoleDirectory: options.getUserRoleDirectory,
    getCache: options.getCache,
    withRoleWritersFenced: options.withRoleWritersFenced,
    persistBackup: (plan) => preserve(`user-role-before-${plan.sha256}.ejson`, plan.before),
  });

  async function dryRun(
    input: UserRoleMergeInput,
  ): Promise<{ plan: UserRoleMergePlan; planPath: string }> {
    const plan = await methods.prepare(input);
    const planPath = await preserve(
      `user-role-plan-${plan.sha256}.json`,
      JSON.stringify(plan, null, 2),
    );
    return { plan, planPath };
  }

  async function apply(
    plan: UserRoleMergePlan,
  ): Promise<{ receipt: UserRoleMergeReceipt; receiptPath: string }> {
    const receipt = await methods.apply(plan);
    try {
      const receiptPath = await preserve(
        `user-role-applied-${plan.sha256}.json`,
        JSON.stringify(receipt, null, 2),
      );
      return { receipt, receiptPath };
    } catch {
      // The DB transaction has committed. Never present this as a safe retry.
      throw new UserRoleMergeError('USER_ROLE_MERGE_COMMITTED_RECEIPT_WRITE_FAILED');
    }
  }

  async function rollback(receipt: UserRoleMergeReceipt): Promise<void> {
    await methods.rollback(receipt);
    try {
      await preserve(
        `user-role-rollback-${receipt.plan.sha256}.json`,
        JSON.stringify(
          {
            canonicalId: receipt.plan.canonicalId,
            restoredLegacyId: receipt.plan.legacyId,
            planSha256: receipt.plan.sha256,
          },
          null,
          2,
        ),
      );
    } catch {
      throw new UserRoleMergeError('USER_ROLE_MERGE_ROLLBACK_COMMITTED_RECORD_WRITE_FAILED');
    }
  }

  return { readRecord, dryRun, apply, rollback };
}

/** Selects only a verified shared lock or the explicitly requested isolated maintenance fence. */
export function createUserRoleMergeRuntimeOperator(
  mongoose: typeof import('mongoose'),
  options: UserRoleMergeOperatorOptions,
  mode: 'shared' | 'offline',
): ReturnType<typeof createUserRoleMergeFileOperator> {
  return createUserRoleMergeFileOperator(mongoose, {
    ...options,
    withRoleWritersFenced:
      mode === 'offline' ? createOfflineRoleFence(mongoose) : options.withRoleWritersFenced,
  });
}
