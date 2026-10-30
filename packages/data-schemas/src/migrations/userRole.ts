import { isAbsolute, join } from 'node:path';
import { mkdir, open, readFile } from 'node:fs/promises';
import type {
  UserRoleMergeDeps,
  UserRoleMergeInput,
  UserRoleMergePlan,
  UserRoleMergeReceipt,
} from '../methods/roleMerge';
import { createUserRoleMergeMethods, UserRoleMergeError } from '../methods/roleMerge';

export interface UserRoleMergeOperatorOptions extends Omit<UserRoleMergeDeps, 'persistBackup'> {
  recordDirectory: string;
}

/** Concrete local operator entry with durable, verified backups and apply receipts. */
export function createUserRoleMergeFileOperator(
  mongoose: typeof import('mongoose'),
  options: UserRoleMergeOperatorOptions,
): {
  dryRun: (input: UserRoleMergeInput) => Promise<{ plan: UserRoleMergePlan; planPath: string }>;
  apply: (
    plan: UserRoleMergePlan,
  ) => Promise<{ receipt: UserRoleMergeReceipt; receiptPath: string }>;
  rollback: (receipt: UserRoleMergeReceipt) => Promise<void>;
} {
  if (!isAbsolute(options.recordDirectory)) {
    throw new UserRoleMergeError('USER_ROLE_MERGE_RECORD_DIRECTORY_ABSOLUTE_REQUIRED');
  }

  async function preserve(name: string, content: string): Promise<string> {
    await mkdir(options.recordDirectory, { recursive: true });
    const path = join(options.recordDirectory, name);
    // Existing records are never overwritten. A retry reuses only byte-identical evidence.
    try {
      const handle = await open(path, 'wx');
      try {
        await handle.writeFile(content, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
    }
    if ((await readFile(path, 'utf8')) !== content) {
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
    // A receipt-write failure is an error: the verified before snapshot still permits inspection.
    const receiptPath = await preserve(
      `user-role-applied-${plan.sha256}.json`,
      JSON.stringify(receipt, null, 2),
    );
    return { receipt, receiptPath };
  }

  async function rollback(receipt: UserRoleMergeReceipt): Promise<void> {
    await methods.rollback(receipt);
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
  }

  return { dryRun, apply, rollback };
}
