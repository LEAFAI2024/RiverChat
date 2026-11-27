import { z } from 'zod';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { BrowserRole, BrowserRoleReader } from '../browser/role';
import type { BrowserProjectScope } from '../browser/projectAccess';
import type { GenerationJob } from '~/types/stream';
import type { ServerRequest } from '~/types';
import { hasBrowserRoleReader, readBrowserRole } from '../browser/role';
import { BROWSER_PROJECT_DISABLED } from '../browser/projectAccess';
import { createBrowserViewerService } from './viewerService';

const requestSchema = z
  .object({
    streamId: z.string().min(1).max(256),
    expectedCreatedAt: z.number().int().safe().nonnegative(),
    conversationId: z.string().min(1).max(256).optional(),
  })
  .strict();
const conversationIdSchema = z.string().min(1).max(256);

export function createBrowserViewerHandler(
  dependencies: BrowserRoleReader & {
    getJob: (streamId: string) => Promise<GenerationJob | undefined>;
    authorizeProject?: (
      req: ServerRequest,
      res: Response,
      conversationId: string,
    ) => Promise<BrowserProjectScope | null>;
  },
) {
  return async (req: ServerRequest, res: Response): Promise<void> => {
    const local = req.config?.config.capabilityHub?.localPoc;
    if (!local?.enabled || !local.viewerUrl || !local.cleanupTimeoutMs || !req.user?.id) {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    const cleanupTimeoutMs = local.cleanupTimeoutMs;
    if (!hasBrowserRoleReader(dependencies)) {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    let role: BrowserRole | null;
    try {
      role = await readBrowserRole(dependencies, req);
    } catch {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) {
      res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
      return;
    }
    const parsed = req.method === 'GET' ? undefined : requestSchema.safeParse(req.body);
    if (parsed && !parsed.success) {
      res.status(400).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    let authorizedTenantId = req.user.tenantId;
    if (req.user.provider === 'leaf') {
      const parsedConversationId = conversationIdSchema.safeParse(
        req.method === 'GET'
          ? req.query?.conversationId
          : parsed?.success && parsed.data.conversationId,
      );
      const conversationId = parsedConversationId.success ? parsedConversationId.data : undefined;
      if (
        !conversationId ||
        (req.method !== 'GET' && parsed?.success && parsed.data.streamId !== conversationId) ||
        !dependencies.authorizeProject
      ) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
      let projectScope: Awaited<ReturnType<NonNullable<typeof dependencies.authorizeProject>>>;
      try {
        projectScope = await dependencies.authorizeProject(req, res, conversationId);
      } catch {
        if (!res.headersSent) {
          res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
        }
        return;
      }
      if (res.headersSent) return;
      if (
        !projectScope ||
        !projectScope.tenantId ||
        !projectScope.authorizeBrowserProject ||
        (authorizedTenantId !== undefined && projectScope.tenantId !== authorizedTenantId)
      ) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
      if (projectScope.browserEnabled === false) {
        res.status(403).json({ code: BROWSER_PROJECT_DISABLED });
        return;
      }
      authorizedTenantId = projectScope.tenantId;
      let projectAllowed: boolean;
      try {
        projectAllowed = await projectScope.authorizeBrowserProject('browser_viewer');
      } catch {
        if (!res.headersSent) {
          res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
        }
        return;
      }
      if (res.headersSent) return;
      if (!projectAllowed) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
    }
    if (req.method === 'GET') {
      res.json({ viewerUrl: local.viewerUrl });
      return;
    }
    if (!authorizedTenantId || !parsed?.success) {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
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
        user: { id: req.user.id, tenantId: authorizedTenantId },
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
