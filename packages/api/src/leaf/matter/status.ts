import { z } from 'zod';
import { Router } from 'express';
import type { MatterPendingMethods } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { AuthContext } from '../foundation/types';
import { LeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';

/** Reads one server-owned turn without starting or retrying capture. */
export function createMatterStatusRouter(options: {
  requireAuth: RequestHandler;
  owner(req: Request): Promise<AuthContext>;
  sourceAccess(
    req: Request,
    conversationId: string,
  ): Promise<{ owner: AuthContext; projectId: string }>;
  pending: MatterPendingMethods;
  sourceInstance: string;
}): Router {
  const router = Router();
  router.use(options.requireAuth);
  router.get('/:pendingId', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const id = z.string().uuid().safeParse(req.params.pendingId);
      if (!id.success) {
        res.status(404).json({ error_code: 'MATTER_CAPTURE_NOT_FOUND' });
        return;
      }
      const owner = await options.owner(req);
      const record = await options.pending.getMatterPending({
        tenantId: owner.tenantId,
        actorId: owner.riverUserId,
        pendingId: id.data,
      });
      if (!record) {
        res.status(404).json({ error_code: 'MATTER_CAPTURE_NOT_FOUND' });
        return;
      }
      const first = await options.sourceAccess(req, record.conversationId);
      const current = await options.sourceAccess(req, record.conversationId);
      if (
        first.owner.tenantId !== owner.tenantId ||
        first.owner.riverUserId !== owner.riverUserId ||
        first.owner.leafUserId !== owner.leafUserId ||
        first.owner.sessionId !== owner.sessionId ||
        first.projectId !== record.sourceProjectId ||
        record.sourceInstance !== options.sourceInstance ||
        JSON.stringify(first) !== JSON.stringify(current)
      ) {
        res.status(404).json({ error_code: 'MATTER_CAPTURE_NOT_FOUND' });
        return;
      }
      if (
        !['awaiting', 'ready', 'completed', 'failed'].includes(record.state) ||
        !['personal', 'project'].includes(record.target)
      )
        throw new Error('MATTER_PENDING_STATE_INVALID');
      const captureDigestValid = /^[a-f0-9]{64}$/.test(record.captureDigest ?? '');
      if (
        record.state === 'completed' &&
        (!/^[a-f0-9]{64}$/.test(record.sourceRevision ?? '') ||
          (!captureDigestValid && record.legacyCompletionProofValid !== true))
      )
        throw new Error('MATTER_PENDING_PROOF_INVALID');
      let status: 'complete' | 'failed' | 'pending' = 'pending';
      if (record.state === 'completed') status = 'complete';
      else if (record.state === 'failed') status = 'failed';
      res.json({
        status,
        conversationId: record.conversationId,
        target: record.target,
        projectId: record.target === 'project' ? record.sourceProjectId : null,
      });
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
        res.status(401).json({ error_code: 'SESSION_INVALID' });
        return;
      }
      if (
        (error instanceof LeafFeatureError && error.status !== 503) ||
        (error instanceof FoundationError &&
          ['CONVERSATION_SCOPE_NOT_USABLE', 'MATTER_SOURCE_ACCESS_DENIED'].includes(error.code))
      ) {
        res.status(404).json({ error_code: 'MATTER_CAPTURE_NOT_FOUND' });
        return;
      }
      res.status(503).json({ error_code: 'MATTER_SERVICE_UNAVAILABLE' });
    }
  });
  return router;
}
