import { z } from 'zod';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { closeBrowserUiRun, resolveBrowserUiRun } from './browserUiRunRegistry';
import { createBrowserUiViewerService } from './browserUiViewerService';
import { BrowserViewerExchangeError } from './browserUiViewerExchange';

const requestSchema = z
  .object({
    browserRunId: z.string().min(1).max(256),
  })
  .strict();

export function createBrowserUiViewerHandler(dependencies: {
  getRoleByName: (roleName: string) => Promise<IRole | null>;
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
    let role: IRole | null;
    try {
      role = req.user.role ? await dependencies.getRoleByName(req.user.role) : null;
    } catch {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) {
      res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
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
    const scope = {
      runId: parsed.data.browserRunId,
      tenantId: req.user.tenantId,
      actorId: req.user.id,
    };
    const runtime = resolveBrowserUiRun(scope);
    if (!runtime) {
      res.status(410).json({ code: 'BROWSER_SESSION_ENDED' });
      return;
    }
    if (runtime.hasClosedBrowserSession()) {
      closeBrowserUiRun(scope);
      res.status(410).json({ code: 'BROWSER_SESSION_ENDED' });
      return;
    }
    if (!runtime.getActiveViewerSession()) {
      res.status(409).json({ code: 'BROWSER_SESSION_PENDING' });
      return;
    }
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);
    try {
      const exchange = createBrowserUiViewerService({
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
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error instanceof BrowserViewerExchangeError &&
        error.message === 'BROWSER_SESSION_ENDED'
      ) {
        closeBrowserUiRun(scope);
        res.status(410).json({ code: 'BROWSER_SESSION_ENDED' });
        return;
      }
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
    } finally {
      res.removeListener('close', onClose);
    }
  };
}
