import { logger } from '@librechat/data-schemas';
import type { IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';

type LeafWorkspaceSetupRequest = Omit<ServerRequest, 'body'> & { user?: IUser };

export interface LeafWorkspaceSetupHandlerDeps {
  completeSetup: (
    userId: string,
    tenantId: string | undefined,
    options: { preserveExpiresAt: true },
  ) => Promise<IUser | null>;
}

export function createLeafWorkspaceSetupHandler(deps: LeafWorkspaceSetupHandlerDeps) {
  return async (req: LeafWorkspaceSetupRequest, res: Response): Promise<Response> => {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error_code: 'AUTHENTICATION_REQUIRED' });
    if (req.user?.provider !== 'leaf')
      return res.status(403).json({ error_code: 'LEAF_ACCOUNT_REQUIRED' });

    try {
      const updated = await deps.completeSetup(userId, req.user.tenantId, {
        preserveExpiresAt: true,
      });
      if (!updated) return res.status(404).json({ error_code: 'USER_NOT_FOUND' });
      if (updated.leafWorkspaceSetupStatus !== 'complete') {
        return res.status(500).json({ error_code: 'LEAF_WORKSPACE_SETUP_NOT_PERSISTED' });
      }
      return res.status(200).json({
        updated: true,
        leafWorkspaceSetupStatus: 'complete',
      });
    } catch (error) {
      logger.error('[LeafWorkspaceSetup] Could not persist setup completion', {
        userId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return res.status(500).json({ error_code: 'LEAF_WORKSPACE_SETUP_SAVE_FAILED' });
    }
  };
}
