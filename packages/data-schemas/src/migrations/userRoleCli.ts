import { isAbsolute } from 'node:path';
import type { UserRoleMergePlan, UserRoleMergeReceipt } from '../methods/roleMerge';
import type { createUserRoleMergeFileOperator } from './userRole';
import { UserRoleMergeError } from '../methods/roleMerge';

export interface UserRoleMergeCliDeps {
  connect: () => Promise<unknown>;
  disconnect: () => Promise<unknown>;
  runAsSystem: <T>(operation: () => Promise<T>) => Promise<T>;
  createOperator: (
    recordDirectory: string,
    mode: 'shared' | 'offline',
  ) => ReturnType<typeof createUserRoleMergeFileOperator>;
  write: (message: string) => void;
  writeError: (message: string) => void;
}

const usage =
  'Usage: [--offline] dry-run <USER|ADMIN> <legacy-id> <canonical-id> <tenant-id> <absolute-record-dir> | apply <absolute-plan> <absolute-record-dir> | rollback <absolute-receipt> <absolute-record-dir>';

/** Explicit operator command; does not run as part of service startup. */
export async function runUserRoleMergeCli(
  args: string[],
  deps: UserRoleMergeCliDeps,
): Promise<number> {
  const mode = args[0] === '--offline' ? 'offline' : 'shared';
  if (mode === 'offline') args = args.slice(1);
  const [action] = args;
  if (args.length === 1 && action === '--help') {
    deps.write(usage);
    return 0;
  }
  const dryRun =
    action === 'dry-run' &&
    args.length === 6 &&
    (args[1] === 'USER' || args[1] === 'ADMIN') &&
    Boolean(args[2] && args[3] && args[4]) &&
    isAbsolute(args[5]);
  const apply =
    action === 'apply' && args.length === 3 && isAbsolute(args[1]) && isAbsolute(args[2]);
  const rollback =
    action === 'rollback' && args.length === 3 && isAbsolute(args[1]) && isAbsolute(args[2]);
  if (!dryRun && !apply && !rollback) {
    deps.writeError(usage);
    return 2;
  }
  try {
    await deps.connect();
    const operator = deps.createOperator(dryRun ? args[5] : args[2], mode);
    if (dryRun) {
      const result = await deps.runAsSystem(() =>
        operator.dryRun({
          roleName: args[1] as 'USER' | 'ADMIN',
          legacyId: args[2],
          canonicalId: args[3],
          tenantId: args[4],
        }),
      );
      deps.write(`Plan saved: ${result.planPath}`);
    } else if (apply) {
      const plan = JSON.parse(await operator.readRecord(args[1])) as UserRoleMergePlan;
      const result = await deps.runAsSystem(() => operator.apply(plan));
      deps.write(`Receipt saved: ${result.receiptPath}`);
    } else {
      const receipt = JSON.parse(await operator.readRecord(args[1])) as UserRoleMergeReceipt;
      await deps.runAsSystem(() => operator.rollback(receipt));
      deps.write('Rollback completed.');
    }
    return 0;
  } catch (error) {
    // Never print snapshots, database details or arbitrary errors.
    const fenceErrors = new Set([
      'ROLE_FENCE_OPERATOR_REQUIRED',
      'ROLE_FENCE_DIRECTORY_MISMATCH',
      'ROLE_FENCE_INVALID_ROLE',
      'ROLE_FENCE_CROSS_PROCESS_CACHE_REQUIRED',
      'ROLE_FENCE_LOCK_REQUIRED',
    ]);
    const code =
      error instanceof UserRoleMergeError
        ? error.code
        : error instanceof Error && fenceErrors.has(error.message)
          ? error.message
          : 'ROLE_OPERATOR_FAILED';
    deps.writeError(`Role operation failed: ${code}`);
    return 1;
  } finally {
    await deps.disconnect();
  }
}
