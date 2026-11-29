import { logger, tenantStorage } from '@librechat/data-schemas';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import type { BrowserRole } from './role';
import { revokeBrowserUiAccess, browserUiAccessTargets } from '../mcp/browserUiRunRegistry';

export type BrowserAccessMutationHandler = (
  req: ServerRequest,
  actorIds: readonly string[],
  destination: { roleName: string },
) => Promise<void>;

/** Delivery uses each run's registered Engine and configured cleanup budget. */
export async function revokeCommittedBrowserAccess(
  _req: ServerRequest,
  actorIds: readonly string[],
): Promise<void> {
  const result = await revokeBrowserUiAccess({ actorIds });
  if (result.failed > 0) throw new Error('BROWSER_REVOCATION_UNAVAILABLE');
}

/** Mutation-only reconciliation; normal Browser/status requests never enter this path. */
export function createBrowserAccessMutationHandler(deps: {
  getRoleByName: (name: string) => Promise<BrowserRole | null>;
}): BrowserAccessMutationHandler {
  return async (_req, actorIds, destination) => {
    await Promise.all(
      browserUiAccessTargets(actorIds).map(async (group) => {
        // One post-commit decision per affected tenant/role, never one lookup per user.
        const role = await tenantStorage.run(
          { ...tenantStorage.getStore(), tenantId: group.tenantId },
          () => deps.getRoleByName(destination.roleName),
        );
        if (!role) throw new Error('BROWSER_REVOCATION_UNAVAILABLE');
        if (role.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] === true) return;
        const result = await revokeBrowserUiAccess({
          actorIds: group.actorIds,
          tenantId: group.tenantId,
        });
        if (result.failed > 0) throw new Error('BROWSER_REVOCATION_UNAVAILABLE');
      }),
    );
  };
}

/** CJS controller wiring delegates its successful-logout decision to TypeScript. */
export async function revokeBrowserAccessAfterLogout(
  req: ServerRequest,
  status: number,
): Promise<void> {
  if (status !== 200 || !req.user?.id) return;
  await revokeCommittedBrowserAccess(req, [req.user.id]);
}

type DeletedAccountBrowserReceipt = { verified: boolean };

/** Keep an independent Browser failure from skipping the account's other cleanup. */
export async function revokeDeletedAccountBrowserAccess(
  req: ServerRequest,
  actorId: string,
): Promise<DeletedAccountBrowserReceipt> {
  try {
    await revokeCommittedBrowserAccess(req, [actorId]);
    return { verified: true };
  } catch {
    logger.error('[Browser] Deleted-account Viewer revocation delivery unconfirmed');
    return { verified: false };
  }
}

export function sendDeletedAccountBrowserResult(
  res: Response,
  receipt: DeletedAccountBrowserReceipt,
): Response {
  return receipt.verified
    ? res.status(200).send({ message: 'User deleted' })
    : res.status(503).json({
        code: 'USER_DELETION_POST_COMMIT_CLEANUP_UNCERTAIN',
        message: 'The account was deleted, but Browser access revocation could not be confirmed.',
        user: { state: 'deleted' },
        cleanup: { browserViewerAccess: 'uncertain' },
      });
}
