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
  for (let start = 0; start < projectIds.length; start += 3) {
    const batch = projectIds.slice(start, start + 3);
    const checks = await Promise.all(
      batch.map((groupId) =>
        foundation.verifyUserGroupAccess(
          { tenantId: actor.tenantId, userId: actor.riverUserId, leafUserId: actor.leafUserId },
          groupId,
        ),
      ),
    );
    if (checks.some((allowed) => !allowed)) throw new FoundationError('RC_ACCESS_UNAVAILABLE');
  }
  return projectIds;
}
