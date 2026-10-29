import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import { FoundationError, validateContext } from '../foundation/types';

/** Checks current LEAF site access, not permission to operate on resources. */
export async function verifyRcProjects(
  foundation: Pick<LeafFoundation, 'verifyUserGroupAccess'>,
  actor: AuthContext,
  projectIds: string[],
): Promise<string[]> {
  validateContext(actor);
  // Match the foundation's existing three-group refresh concurrency.
  const permitted: string[] = [];
  for (let start = 0; start < projectIds.length; start += 3) {
    const batch = projectIds.slice(start, start + 3);
    const checks = await Promise.all(
      batch.map(async (groupId) => {
        try {
          return await foundation.verifyUserGroupAccess(
            { tenantId: actor.tenantId, userId: actor.riverUserId, leafUserId: actor.leafUserId },
            groupId,
          );
        } catch (error) {
          if (error instanceof FoundationError && error.code === 'ACCESS_NO_GROUP_ACCESS')
            return false;
          throw error;
        }
      }),
    );
    checks.forEach((allowed, index) => allowed && permitted.push(batch[index]));
  }
  return permitted;
}
