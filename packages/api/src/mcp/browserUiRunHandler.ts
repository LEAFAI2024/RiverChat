import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import type { BrowserRole, BrowserRoleReader } from '../browser/role';
import type { BrowserProjectScope } from '../browser/projectAccess';
import type { ServerRequest } from '~/types';
import {
  beginBrowserUiRun,
  bindBrowserUiRunConversation,
  clearBrowserUiRunCloseError,
  closeBrowserUiRun,
  findBoundBrowserUiRun,
  getBrowserUiConversationStatus,
  getBoundBrowserUiRunStatus,
  getBrowserUiRunOwnerForActor,
  setBrowserUiRunCloseStatus,
  resolveBrowserUiRun,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';
import { BROWSER_PROJECT_DISABLED } from '../browser/projectAccess';
import { readBrowserRole } from '../browser/role';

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
const statusParamsSchema = z.object({ conversationId: z.string().min(1).max(256) }).strict();
const lookupParamsSchema = z.object({ lookup: z.string().min(1).max(32) });

export function createBrowserUiRunHandler(
  dependencies: BrowserRoleReader & {
    getRoleByName: (roleName: string) => Promise<IRole | null>;
    getConversation?: (userId: string, conversationId: string) => Promise<unknown>;
    authorizeProject?: (
      req: ServerRequest,
      res: Response,
      conversationId: string,
    ) => Promise<BrowserProjectScope | null>;
    openBrowser?: (
      req: ServerRequest,
      runId: string,
      url: string | undefined,
      signal: AbortSignal,
      tenantId: string,
    ) => Promise<void>;
    stopBrowser?: (
      req: ServerRequest,
      runId: string,
      signal: AbortSignal,
      tenantId: string,
    ) => Promise<void>;
  },
) {
  const pendingStops = new Map<string, Promise<boolean>>();
  return async (req: ServerRequest, res: Response): Promise<void> => {
    const local = req.config?.config.capabilityHub?.localPoc;
    const composition = req.app?.locals?.capabilityHubMCPComposition as
      CapabilityHubMCPComposition | undefined;
    if (
      local?.enabled !== true ||
      !composition ||
      !req.user?.id ||
      (!req.user.tenantId && req.user.provider !== 'leaf')
    ) {
      res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
      return;
    }
    const leafUser = req.user.provider === 'leaf';
    const getProjectScope = async (
      conversationId?: string,
    ): Promise<{
      tenantId: string;
      groupId?: string;
      browserEnabled?: boolean;
      authorizeBrowserProject?: (operation: string) => Promise<boolean>;
    } | null> => {
      if (!leafUser) return req.user?.tenantId ? { tenantId: req.user.tenantId } : null;
      if (!conversationId || !dependencies.authorizeProject) return null;
      const scope = await dependencies.authorizeProject(req, res, conversationId);
      if (res.headersSent) return null;
      if (!scope || (req.user?.tenantId && scope.tenantId !== req.user.tenantId)) return null;
      return scope;
    };
    if (req.method === 'GET') {
      const parsed = statusParamsSchema.safeParse(req.params);
      if (!parsed.success || !dependencies.getConversation) {
        res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      try {
        if (!(await dependencies.getConversation(req.user.id, parsed.data.conversationId))) {
          res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
      } catch {
        res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      let role: BrowserRole | null;
      try {
        role = await readBrowserRole(dependencies, req);
      } catch {
        res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
        return;
      }
      let projectScope: Awaited<ReturnType<typeof getProjectScope>>;
      try {
        projectScope = await getProjectScope(parsed.data.conversationId);
      } catch {
        res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (!projectScope) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
        return;
      }
      if (leafUser && projectScope.browserEnabled === false) {
        res.status(403).json({ code: BROWSER_PROJECT_DISABLED });
        return;
      }
      if (leafUser && (!projectScope.groupId || !projectScope.authorizeBrowserProject)) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
        return;
      }
      res.set('Cache-Control', 'no-store');
      res.status(200).json({
        status: getBrowserUiConversationStatus({
          tenantId: projectScope.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId,
          ...(leafUser && projectScope.groupId && { projectId: projectScope.groupId }),
        }),
      });
      return;
    }
    if (req.method !== 'DELETE') {
      let role: BrowserRole | null;
      try {
        role = await readBrowserRole(dependencies, req);
      } catch {
        res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
        return;
      }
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
        const runOwner = getBrowserUiRunOwnerForActor({ runId, actorId: req.user.id });
        if (!runOwner || (req.user.tenantId && runOwner.tenantId !== req.user.tenantId)) {
          res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        const owner = { runId, ...runOwner };
        const runtime = resolveBrowserUiRun({ ...owner, allowClosing: true });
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
        setBrowserUiRunCloseStatus({ ...owner, status: 'ending' });
        let stop = pendingStops.get(runId);
        if (!stop) {
          stop = (async () => {
            try {
              // A successful MCP close already verified cleanup. Retire its UI
              // registration without attempting another close on the ended source.
              if (!runtime.hasClosedBrowserSession()) {
                if (!dependencies.stopBrowser) throw new Error('BROWSER_RUN_UNAVAILABLE');
                const signal = AbortSignal.timeout(30_000);
                await dependencies.stopBrowser(req, runId, signal, owner.tenantId);
              }
              const retired = closeBrowserUiRun(owner);
              // Expiry can retire this exact run while stopBrowser is in flight.
              const cleanup = waitForBrowserUiCleanup(owner);
              if (cleanup) {
                await cleanup;
                const closed = closeBrowserUiRun(owner);
                if (!closed) setBrowserUiRunCloseStatus({ ...owner, status: 'error' });
                return closed;
              }
              if (!retired) setBrowserUiRunCloseStatus({ ...owner, status: 'error' });
              return retired;
            } catch (error) {
              setBrowserUiRunCloseStatus({ ...owner, status: 'error' });
              throw error;
            }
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
      if (leafUser && !parsed.data.conversationId) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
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
      let projectScope: Awaited<ReturnType<typeof getProjectScope>>;
      try {
        projectScope = await getProjectScope(parsed.data.conversationId);
      } catch {
        res.status(503).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
        return;
      }
      if (!projectScope) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
        return;
      }
      if (leafUser && projectScope.browserEnabled === false) {
        res.status(403).json({ code: BROWSER_PROJECT_DISABLED });
        return;
      }
      if (leafUser && (!projectScope.groupId || !projectScope.authorizeBrowserProject)) {
        res.status(403).json({ code: 'BROWSER_RUN_FORBIDDEN' });
        return;
      }
      if (req.params && Object.prototype.hasOwnProperty.call(req.params, 'lookup')) {
        const lookup = lookupParamsSchema.safeParse(req.params);
        if (
          !lookup.success ||
          lookup.data.lookup !== 'current' ||
          parsed.data.attachRunId ||
          parsed.data.url
        ) {
          res.status(400).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        const runId = findBoundBrowserUiRun({
          tenantId: projectScope.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId,
          ...(leafUser && projectScope.groupId && { projectId: projectScope.groupId }),
        });
        if (!runId) {
          res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        res.status(200).json({
          runId,
          status: getBoundBrowserUiRunStatus({
            tenantId: projectScope.tenantId,
            actorId: req.user.id,
            conversationId: parsed.data.conversationId,
            ...(leafUser && projectScope.groupId && { projectId: projectScope.groupId }),
          }),
        });
        return;
      }
      if (parsed.data.attachRunId) {
        const attached = await bindBrowserUiRunConversation({
          runId: parsed.data.attachRunId,
          tenantId: projectScope.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId!,
          ...(leafUser && projectScope.groupId && { projectId: projectScope.groupId }),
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
          tenantId: projectScope.tenantId,
          actorId: req.user.id,
          conversationId: parsed.data.conversationId,
          ...(leafUser && projectScope.groupId && { projectId: projectScope.groupId }),
        });
        if (!runtime?.getActiveViewerSession()) {
          res.status(404).json({ code: 'BROWSER_RUN_UNAVAILABLE' });
          return;
        }
        await dependencies.openBrowser(
          req,
          params.data.runId,
          parsed.data.url,
          controller.signal,
          projectScope.tenantId,
        );
        if (!controller.signal.aborted) {
          clearBrowserUiRunCloseError({
            runId: params.data.runId,
            tenantId: projectScope.tenantId,
            actorId: req.user.id,
          });
          res.status(204).end();
        }
        return;
      }
      const run = await beginBrowserUiRun({
        composition,
        requestId,
        tenantId: projectScope.tenantId,
        actorId: req.user.id,
        conversationId: parsed.data.conversationId,
        ...(leafUser && projectScope.groupId && { projectId: projectScope.groupId }),
        ...(leafUser && projectScope.authorizeBrowserProject && {
          authorizeBrowserProject: projectScope.authorizeBrowserProject,
        }),
        bindToConversation: Boolean(parsed.data.conversationId),
        signal: controller.signal,
        onRunAllocated: (runId) => {
          allocatedRunId = runId;
        },
        initialize: parsed.data.url
          ? async (runId, runSignal) => {
              if (!dependencies.openBrowser) throw new Error('BROWSER_RUN_UNAVAILABLE');
              await dependencies.openBrowser(req, runId, undefined, runSignal, projectScope.tenantId);
              try {
                await dependencies.openBrowser(
                  req,
                  runId,
                  parsed.data.url,
                  runSignal,
                  projectScope.tenantId,
                );
                return {};
              } catch {
                runSignal.throwIfAborted();
                return { initialNavigationFailed: true };
              }
            }
          : undefined,
      });
      if (!controller.signal.aborted) res.status(201).json(run);
    } catch (error) {
      if (!controller.signal.aborted) {
        const isClosing = error instanceof Error && error.message === 'BROWSER_RUN_ENDING';
        res.status(isClosing ? 409 : 503).json({
          code: isClosing ? 'BROWSER_RUN_ENDING' : 'BROWSER_RUN_UNAVAILABLE',
          ...(allocatedRunId && { browserRunId: allocatedRunId }),
        });
      }
    } finally {
      res.removeListener('close', onClose);
    }
  };
}
