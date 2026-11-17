import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import type { ServerRequest } from '~/types';
import { beginBrowserUiRun, closeBrowserUiRun } from './browserUiRunRegistry';

const beginSchema = z.object({ conversationId: z.string().min(1).max(256).optional() }).strict();
const closeSchema = z.object({ runId: z.string().min(1).max(256) }).strict();

export function createBrowserUiRunHandler(dependencies: {
  getRoleByName: (roleName: string) => Promise<IRole | null>;
}) {
  return async (req: ServerRequest, res: Response): Promise<void> => {
    const local = req.config?.config.capabilityHub?.localPoc;
    const composition = req.app?.locals?.capabilityHubMCPComposition as
      CapabilityHubMCPComposition | undefined;
    if (local?.enabled !== true || !composition || !req.user?.id || !req.user.tenantId) {
      res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
      return;
    }
    let role: IRole | null;
    try {
      role = req.user.role ? await dependencies.getRoleByName(req.user.role) : null;
    } catch {
      res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
      return;
    }
    if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) {
      res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);
    try {
      if (req.method === 'DELETE') {
        const parsedParams = closeSchema.safeParse(req.params);
        if (!parsedParams.success) {
          res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        const runId = parsedParams.data.runId;
        const closed = closeBrowserUiRun({
          runId,
          tenantId: req.user.tenantId,
          actorId: req.user.id,
        });
        res.status(closed ? 204 : 404).end();
        return;
      }
      const parsed = beginSchema.safeParse(req.body ?? {});
      const requestId = randomUUID();
      if (!parsed.success) {
        res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      const run = await beginBrowserUiRun({
        composition,
        requestId,
        tenantId: req.user.tenantId,
        actorId: req.user.id,
        conversationId: parsed.data.conversationId,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) res.status(201).json(run);
    } catch {
      if (!controller.signal.aborted) res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
    } finally {
      res.removeListener('close', onClose);
    }
  };
}
