import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { BrowserRole, BrowserRoleReader } from '../browser/role';
import type { BrowserProjectScope } from '../browser/projectAccess';
import type { ServerRequest } from '~/types';
import {
  activateBrowserUiRenewal,
  browserUiRunNeedsRenewal,
  clearBrowserUiRunCloseError,
  retireBrowserUiRunFromViewer,
  renewBrowserUiRun,
  getBrowserUiRunProjectScopeForActor,
  resolveBrowserUiRun,
} from './browserUiRunRegistry';
import { createBrowserUiViewerService } from './browserUiViewerService';
import { BrowserViewerExchangeError } from './browserUiViewerExchange';
import { BROWSER_PROJECT_DISABLED } from '../browser/projectAccess';
import { logBrowserLifecycle } from './browserLifecycleTelemetry';
import { readBrowserRole } from '../browser/role';

const requestSchema = z
  .object({
    browserRunId: z.string().min(1).max(256),
  })
  .strict();

export function createBrowserUiViewerHandler(
  dependencies: BrowserRoleReader & {
    getRoleByName: (roleName: string) => Promise<IRole | null>;
    authorizeProject?: (
      req: ServerRequest,
      res: Response,
      conversationId: string,
    ) => Promise<BrowserProjectScope | null>;
    reauthorizeOwner?: (
      userId: string,
      tenantId: string,
      conversationId?: string,
    ) => Promise<boolean>;
  },
) {
  return async (req: ServerRequest, res: Response): Promise<void> => {
    const local = req.config?.config.capabilityHub?.localPoc;
    if (
      !local?.enabled ||
      !local.viewerUrl ||
      !local.cleanupTimeoutMs ||
      !req.user?.id ||
      (!req.user.tenantId && req.user.provider !== 'leaf')
    ) {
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
    let projectScope =
      req.user.provider === 'leaf'
        ? getBrowserUiRunProjectScopeForActor({
            runId: parsed.data.browserRunId,
            actorId: req.user.id,
          })
        : undefined;
    if (req.user.provider === 'leaf') {
      if (!projectScope || !dependencies.authorizeProject) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
      let currentProjectScope: Awaited<ReturnType<NonNullable<typeof dependencies.authorizeProject>>>;
      try {
        currentProjectScope = await dependencies.authorizeProject(
          req,
          res,
          projectScope.conversationId,
        );
      } catch {
        res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
        return;
      }
      if (res.headersSent) return;
      if (
        !currentProjectScope ||
        currentProjectScope.tenantId !== projectScope.tenantId ||
        currentProjectScope.groupId !== projectScope.projectId ||
        (req.user.tenantId !== undefined && currentProjectScope.tenantId !== req.user.tenantId)
      ) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
      if (currentProjectScope.browserEnabled === false) {
        res.status(403).json({ code: BROWSER_PROJECT_DISABLED });
        return;
      }
      projectScope = { ...projectScope, authorizeBrowserProject: currentProjectScope.authorizeBrowserProject };
      if (!(await projectScope.authorizeBrowserProject('browser_viewer'))) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
    }
    const tenantId = projectScope?.tenantId ?? req.user.tenantId;
    if (!tenantId) {
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
      return;
    }
    const scope = {
      runId: parsed.data.browserRunId,
      tenantId,
      actorId: req.user.id,
      ...(projectScope && {
        conversationId: projectScope.conversationId,
        projectId: projectScope.projectId,
      }),
    };
    const runtime = resolveBrowserUiRun(scope);
    if (!runtime) {
      res.status(410).json({ code: 'BROWSER_SESSION_ENDED' });
      return;
    }
    if (runtime.hasClosedBrowserSession()) {
      logBrowserLifecycle({
        correlationId: runtime.diagnosticId,
        stage: 'session_end_observed',
        cause: 'engine_session_closed_observed',
        code: 'BROWSER_SESSION_ENDED',
      });
      void retireBrowserUiRunFromViewer(scope).catch(() => {
        console.error('[Browser] Unable to retire ended viewer session');
      });
      res.status(410).json({ code: 'BROWSER_SESSION_ENDED' });
      return;
    }
    if (!runtime.getActiveViewerSession()) {
      res.status(409).json({ code: 'BROWSER_SESSION_PENDING' });
      return;
    }
    const controller = new AbortController();
    const exchangeCorrelationId = randomUUID();
    const exchangeStartedAt = performance.now();
    logBrowserLifecycle({
      correlationId: runtime.diagnosticId,
      transportCorrelationId: exchangeCorrelationId,
      stage: 'viewer_exchange_started',
    });
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
        logBrowserLifecycle({
          correlationId: runtime.diagnosticId,
          transportCorrelationId: exchangeCorrelationId,
          stage: 'viewer_request_closed',
          cause: 'client_closed_before_response',
          durationMs: performance.now() - exchangeStartedAt,
        });
      }
    };
    res.once('close', onClose);
    try {
      const actorId = req.user.id;
      const reauthorize = async (signal: AbortSignal, conversationId?: string) => {
        signal.throwIfAborted();
        const currentRole = await readBrowserRole(dependencies, req);
        const roleStillAllowsBrowser =
          currentRole?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] === true;
        const permitted = dependencies.reauthorizeOwner
          ? await dependencies.reauthorizeOwner(
              actorId,
              tenantId,
              conversationId ?? projectScope?.conversationId,
            )
          : false;
        signal.throwIfAborted();
        if (req.user?.provider !== 'leaf') return roleStillAllowsBrowser && permitted;
        const projectStillAllowsBrowser =
          !!projectScope &&
          (await projectScope.authorizeBrowserProject('browser_lease_renewal'));
        signal.throwIfAborted();
        return roleStillAllowsBrowser && permitted && projectStillAllowsBrowser;
      };
      const renewalOptions = {
        ...scope,
        allowedDomains: req.config?.mcpSettings?.allowedDomains,
        allowedAddresses: req.config?.mcpSettings?.allowedAddresses,
        reauthorize,
      };
      if (browserUiRunNeedsRenewal(scope)) {
        if (!dependencies.reauthorizeOwner) throw new Error('BROWSER_RUN_UNAVAILABLE');
        await renewBrowserUiRun({
          ...renewalOptions,
          signal: controller.signal,
        });
      }
      const exchange = createBrowserUiViewerService({
        allowedDomains: req.config?.mcpSettings?.allowedDomains,
        allowedAddresses: req.config?.mcpSettings?.allowedAddresses,
        cleanupSignal: () => AbortSignal.timeout(cleanupTimeoutMs),
      });
      if (
        projectScope &&
        !(await projectScope.authorizeBrowserProject('browser_viewer_exchange'))
      ) {
        res.status(403).json({ code: 'BROWSER_VIEWER_FORBIDDEN' });
        return;
      }
      const result = await exchange({
        ...parsed.data,
        user: { id: req.user.id, tenantId },
        signal: controller.signal,
      });
      logBrowserLifecycle({
        correlationId: runtime.diagnosticId,
        transportCorrelationId: exchangeCorrelationId,
        stage: 'viewer_exchange_succeeded',
        durationMs: performance.now() - exchangeStartedAt,
      });
      clearBrowserUiRunCloseError(scope);
      if (dependencies.reauthorizeOwner) activateBrowserUiRenewal(renewalOptions);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error instanceof BrowserViewerExchangeError &&
        error.message === 'BROWSER_SESSION_ENDED'
      ) {
        logBrowserLifecycle({
          correlationId: runtime.diagnosticId,
          transportCorrelationId: exchangeCorrelationId,
          stage: 'viewer_exchange_failed',
          cause: 'engine_session_closed_observed',
          code: 'BROWSER_SESSION_ENDED',
          durationMs: performance.now() - exchangeStartedAt,
        });
        void retireBrowserUiRunFromViewer(scope).catch(() => {
          console.error('[Browser] Unable to retire ended viewer session');
        });
        res.status(410).json({ code: 'BROWSER_SESSION_ENDED' });
        return;
      }
      logBrowserLifecycle({
        correlationId: runtime.diagnosticId,
        transportCorrelationId: exchangeCorrelationId,
        stage: 'viewer_exchange_failed',
        code: 'BROWSER_VIEWER_UNAVAILABLE',
        durationMs: performance.now() - exchangeStartedAt,
      });
      res.status(503).json({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
    } finally {
      res.removeListener('close', onClose);
    }
  };
}
