import { z } from 'zod';
import type { Response } from 'express';
import type { GenerationJob } from '~/types/stream';
import type { ServerRequest } from '~/types';
import { createBrowserViewerService } from './viewerService';

const requestSchema = z
  .object({
    streamId: z.string().min(1).max(256),
    expectedCreatedAt: z.number().int().safe().nonnegative(),
  })
  .strict();

export function createBrowserViewerHandler(dependencies: {
  getJob: (streamId: string) => Promise<GenerationJob | undefined>;
}) {
  return async (req: ServerRequest, res: Response): Promise<void> => {
    const local = req.config?.config.capabilityHub?.localPoc;
    if (
      !local?.enabled ||
      !local.viewerUrl ||
      !local.cleanupTimeoutMs ||
      !req.user?.id ||
      !req.user.tenantId
    ) {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    const cleanupTimeoutMs = local.cleanupTimeoutMs;
    if (req.method === 'GET') {
      res.json({ viewerUrl: local.viewerUrl });
      return;
    }
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);
    try {
      const exchange = createBrowserViewerService({
        getJob: dependencies.getJob,
        allowedDomains: req.config?.mcpSettings?.allowedDomains,
        allowedAddresses: req.config?.mcpSettings?.allowedAddresses,
        cleanupSignal: () => AbortSignal.timeout(cleanupTimeoutMs),
      });
      const result = await exchange({
        ...parsed.data,
        user: { id: req.user.id, tenantId: req.user.tenantId },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) res.json(result);
    } catch {
      if (!controller.signal.aborted) res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
    } finally {
      res.removeListener('close', onClose);
    }
  };
}
