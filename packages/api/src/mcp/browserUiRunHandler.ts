import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import type { ServerRequest } from '~/types';
import {
  beginBrowserUiRun,
  bindBrowserUiRunConversation,
  closeBrowserUiRun,
  findBoundBrowserUiRun,
  resolveBrowserUiRun,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';

const beginSchema = z
  .object({
    conversationId: z.string().min(1).max(256).optional(),
    attachRunId: z.string().min(1).max(256).optional(),
    url: z
      .string()
      .url()
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            (url.protocol === 'http:' || url.protocol === 'https:') &&
            !url.username &&
            !url.password
          );
        } catch {
          return false;
        }
      })
      .optional(),
  })
  .strict();
const closeSchema = z.object({ runId: z.string().min(1).max(256) }).strict();

export function createBrowserUiRunHandler(dependencies: {
  getRoleByName: (roleName: string) => Promise<IRole | null>;
  getConversation?: (userId: string, conversationId: string) => Promise<unknown>;
  openBrowser?: (
    req: ServerRequest,
    runId: string,
    url: string | undefined,
    signal: AbortSignal,
  ) => Promise<void>;
  stopBrowser?: (req: ServerRequest, runId: string, signal: AbortSignal) => Promise<void>;
}) {
  const pendingStops = new Map<string, Promise<boolean>>();
  return async (req: ServerRequest, res: Response): Promise<void> => {
    const local = req.config?.config.capabilityHub?.localPoc;
    const composition = req.app?.locals?.capabilityHubMCPComposition as
      | CapabilityHubMCPComposition
      | undefined;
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
    let allocatedRunId: string | undefined;
    try {
      if (req.method === 'DELETE') {
        const parsedParams = closeSchema.safeParse(req.params);
        if (!parsedParams.success) {
          res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        const runId = parsedParams.data.runId;
        const owner = { runId, tenantId: req.user.tenantId, actorId: req.user.id };
        const runtime = resolveBrowserUiRun(owner);
        if (!runtime) {
          const cleanup = waitForBrowserUiCleanup(owner);
          if (cleanup) {
            try {
              await cleanup;
            } catch {
              res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
              return;
            }
          }
          // Viewer refresh may already have retired a successfully closed run.
          // Only an owner-bound verified-close receipt makes this idempotent.
          res.status(closeBrowserUiRun(owner) ? 204 : 404).end();
          return;
        }
        let stop = pendingStops.get(runId);
        if (!stop) {
          stop = (async () => {
            // A successful MCP close already verified cleanup. Retire its UI
            // registration without attempting another close on the ended source.
            if (!runtime.hasClosedBrowserSession()) {
              if (!dependencies.stopBrowser) throw new Error('BROWSER_RUN_UNAVAILABLE');
              const signal = AbortSignal.timeout(30_000);
              await dependencies.stopBrowser(req, runId, signal);
            }
            const retired = closeBrowserUiRun(owner);
            // Expiry can retire this exact run while stopBrowser is in flight.
            const cleanup = waitForBrowserUiCleanup(owner);
            if (cleanup) {
              await cleanup;
              return closeBrowserUiRun(owner);
            }
            return retired;
          })().finally(() => pendingStops.delete(runId));
          pendingStops.set(runId, stop);
        }
        const closed = await stop;
        if (!controller.signal.aborted) res.status(closed ? 204 : 404).end();
        return;
      }
      const parsed = beginSchema.safeParse(req.body ?? {});
      const requestId = randomUUID();
      if (!parsed.success) {
        res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (parsed.data.attachRunId && (!parsed.data.conversationId || parsed.data.url)) {
        res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (
        parsed.data.conversationId &&
        (!dependencies.getConversation ||
          !(await dependencies.getConversation(req.user.id, parsed.data.conversationId)))
      ) {
        res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (req.params && Object.prototype.hasOwnProperty.call(req.params, 'lookup')) {
        if (req.params.lookup !== 'current' || parsed.data.attachRunId || parsed.data.url) {
          res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        const runId = findBoundBrowserUiRun({
          tenantId: req.user.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId,
        });
        if (!runId) {
          res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        res.status(200).json({ runId });
        return;
      }
      if (parsed.data.attachRunId) {
        const attached = await bindBrowserUiRunConversation({
          runId: parsed.data.attachRunId,
          tenantId: req.user.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId!,
          signal: controller.signal,
        });
        res.status(attached ? 204 : 404).end();
        return;
      }
      if (req.params && Object.prototype.hasOwnProperty.call(req.params, 'runId')) {
        const params = closeSchema.safeParse(req.params);
        if (!params.success || !parsed.data.url || !dependencies.openBrowser) {
          res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        const runtime = resolveBrowserUiRun({
          runId: params.data.runId,
          tenantId: req.user.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId,
        });
        if (!runtime?.getActiveViewerSession()) {
          res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        await dependencies.openBrowser(req, params.data.runId, parsed.data.url, controller.signal);
        if (!controller.signal.aborted) res.status(204).end();
        return;
      }
      const run = await beginBrowserUiRun({
        composition,
        requestId,
        tenantId: req.user.tenantId,
        actorId: req.user.id,
        conversationId: parsed.data.conversationId,
        signal: controller.signal,
        onRunAllocated: (runId) => {
          allocatedRunId = runId;
        },
        initialize: parsed.data.url
          ? async (runId, runSignal) => {
              if (!dependencies.openBrowser) throw new Error('BROWSER_RUN_UNAVAILABLE');
              await dependencies.openBrowser(req, runId, undefined, runSignal);
              try {
                await dependencies.openBrowser(req, runId, parsed.data.url, runSignal);
                return {};
              } catch {
                runSignal.throwIfAborted();
                return { initialNavigationFailed: true };
              }
            }
          : undefined,
      });
      if (!controller.signal.aborted) res.status(201).json(run);
    } catch {
      if (!controller.signal.aborted)
        res.status(503).json({
          code: 'BROWSER_RUN_UNAVAILABLE',
          ...(allocatedRunId && { browserRunId: allocatedRunId }),
        });
    } finally {
      res.removeListener('close', onClose);
    }
  };
}
