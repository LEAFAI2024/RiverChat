import { logger } from '@librechat/data-schemas';
import type { ContextDiagnosticSnapshot } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { getSafeErrorMetadata } from '~/utils/errors';

export function createAdminContextHandler(deps: {
  getContextSnapshots: (conversationId?: string) => Promise<ContextDiagnosticSnapshot[]>;
}) {
  return async (req: Pick<ServerRequest, 'query'>, res: Response): Promise<Response> => {
    const { conversationId } = req.query;
    if (
      Object.keys(req.query).some((key) => key !== 'conversationId') ||
      (conversationId !== undefined &&
        (typeof conversationId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(conversationId)))
    ) {
      return res.status(400).json({ error: 'INVALID_CONTEXT_DIAGNOSTICS_QUERY' });
    }
    try {
      return res.json({
        snapshots: await deps.getContextSnapshots(conversationId),
      });
    } catch (error) {
      logger.error('[admin] Context diagnostics failed', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'CONTEXT_DIAGNOSTICS_READ_FAILED' });
    }
  };
}
