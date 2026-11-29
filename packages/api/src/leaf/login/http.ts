import { z } from 'zod';
import { Router } from 'express';
import {
  WorkHandoffClaimNotCurrentError,
  WorkHandoffDraftConflictError,
} from '@librechat/data-schemas';
import type { Request, RequestHandler, Response } from 'express';
import type { LeafTaskMutationService } from '../work/task-mutations';
import type { LeafWorkStore, WorkPageRequest } from '../work/store';
import type { WorkOrderSearchService } from '../workorders/search';
import type { WorkOrderService } from '../workorders/service';
import type { WorkHandoffService } from '../handoff/service';
import type { LeafConversationStore } from './conversations';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import type { LeafWorkService } from '../work/service';
import type { LeafComposerStore } from './composer';
import { createTaskMutationRouter } from '../work/task-http';
import { createWorkOrderRouter } from '../workorders/http';
import { createWorkHandoffRouter } from '../handoff/http';
import { MAX_CACHE_AGE_MS } from '../foundation/service';
import { draftSchema, LeafDraftStore } from './drafts';
import { sendBoundedWorkJson } from '../work/response';
import { WorkOrderError } from '../workorders/service';
import { FoundationError } from '../foundation/types';
import { LeafLoginBridge } from './bridge';

export const LEAF_SESSION_COOKIE = 'leaf_bridge';
const credentials = z
  .object({
    email: z.string().email(),
    password: z.string().min(1).max(4096),
    requestId: z.string().uuid().optional(),
  })
  .strict();
const room = z
  .object({
    type: z.enum(['single', 'all-group']),
    groupIds: z.array(z.string().min(1).max(256)).min(1).max(500),
  })
  .strict();
const masterResolve = z.object({ room }).strict();
const masterClaim = z.object({ room, conversationId: z.string().uuid() }).strict();
const sync = z
  .object({
    reason: z.enum(['open', 'foreground', 'daily', 'manual', 'reconnect', 'high-risk']),
    requestId: z.string().min(1).max(256),
  })
  .strict();
const workLink = z
  .object({
    groupId: z.string().min(1).max(256),
    taskId: z.number().int().positive(),
  })
  .strict();
const workPathId = z
  .string()
  .max(16)
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const unavailableConversationErrorCodes = new Set([
  'CONVERSATION_NOT_FOUND',
  'CONVERSATION_SCOPE_REQUIRED',
  'CONVERSATION_SCOPE_NOT_USABLE',
]);

function isUnavailableConversationError(error: unknown): boolean {
  return error instanceof FoundationError && unavailableConversationErrorCodes.has(error.code);
}

function parseWorkPage(query: Request['query']): WorkPageRequest {
  const parse = (value: unknown, fallback: number): number => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value))
      throw new FoundationError('INVALID_WORK_SEARCH');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) throw new FoundationError('INVALID_WORK_SEARCH');
    return parsed;
  };
  const limit = parse(query.limit, 25);
  const offset = parse(query.offset, 0);
  if (limit < 1 || limit > 50 || offset > 1000000) throw new FoundationError('INVALID_WORK_SEARCH');
  return { limit, offset };
}

function parseAssignment(value: unknown): 'mine' | 'all' {
  if (value === undefined || value === 'mine') return 'mine';
  if (value === 'all') return 'all';
  throw new FoundationError('INVALID_WORK_SEARCH');
}

export interface LeafHttpOptions {
  listAvailableProjects?: (
    context: AuthContext,
  ) => Promise<Array<{ groupId: string; name: string }>>;
  getMasterAgentId?: () => Promise<string | null>;
  conversations: LeafConversationStore;
  drafts: LeafDraftStore;
  composer?: LeafComposerStore;
  bridge: LeafLoginBridge;
  foundation: LeafFoundation;
  work?: LeafWorkService;
  workStore?: LeafWorkStore;
  workOrders?: WorkOrderService;
  workOrderSearch?: WorkOrderSearchService;
  taskMutations?: LeafTaskMutationService;
  handoffs?: WorkHandoffService | (() => Promise<WorkHandoffService>);
  handoffAdminControls?: (req: Request) => Parameters<WorkHandoffService['readAdministrative']>[2];
  handoffAdminListControls?: (
    req: Request,
  ) => Parameters<WorkHandoffService['listAdministrative']>[2];
  getOwnedConversation?: (riverUserId: string, conversationId: string) => Promise<boolean>;
  publicOrigin: string;
  secureCookies: boolean;
  ready: Promise<void>;
  /** Authentication prerequisites only; unrelated feature bootstrap must not block login. */
  loginReady: Promise<void>;
  getReadiness?: () => 'starting' | 'ready' | 'failed';
  requireAuth: RequestHandler;
  loginLimiter: RequestHandler;
  checkBan: RequestHandler;
  getNativeUserId: (request: Request) => string;
  issueNativeSession: (
    request: Request,
    response: Response,
    riverUserId: string,
    verifiedContext: AuthContext,
  ) => Promise<void>;
  /** Best-effort provisioning after the native session and verified bridge cookie exist. */
  syncFilexIdentity?: (request: Request, verifiedContext: AuthContext) => Promise<void>;
  reportFailure: (code: string, diagnostic?: LeafFailureDiagnostic) => void;
}

/** Safe, bounded context for server logs; never pass raw errors or request data. */
export interface LeafFailureDiagnostic {
  subsystem: string;
  phase?: string;
  request_id?: string;
  request_method?: string;
  request_path?: string;
  duration_ms?: number;
  error_type?: string;
  upstream_status?: number;
}

export function createLeafReadinessHandler(
  getReadiness: () => 'starting' | 'ready' | 'failed',
): RequestHandler {
  return (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const state = getReadiness();
    if (state === 'ready') {
      res.status(200).json({ ready: true });
      return;
    }
    res.status(503).json({
      ready: false,
      ...(state === 'failed' ? { error_code: 'LEAF_BOOTSTRAP_FAILED' } : {}),
    });
  };
}

export function createLeafRouter(options: LeafHttpOptions): Router {
  const router = Router();
  const cookieOptions = {
    httpOnly: true,
    secure: options.secureCookies,
    sameSite: 'strict' as const,
    path: '/',
  };
  const logDiagnosticSafely = (kind: string) => {
    try {
      console.error('[leaf-integration-diagnostic]', JSON.stringify({ kind }));
    } catch {
      // A diagnostic sink failure must not prevent a login response.
    }
  };
  const reportFailureSafely = (code: string) => {
    try {
      options.reportFailure(code);
    } catch (error) {
      const kind = error instanceof Error ? error.name : typeof error;
      logDiagnosticSafely(kind);
    }
  };
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ success: false, error_code: 'ORIGIN_REJECTED' });
      return;
    }
    next();
  });

  router.get('/readyz', createLeafReadinessHandler(options.getReadiness ?? (() => 'ready')));

  router.get('/projects/available', options.requireAuth, async (req, res) => {
    try {
      if (!options.ready || typeof options.ready.then !== 'function') {
        res.status(503).json({ error_code: 'PROJECT_ACCESS_UNAVAILABLE' });
        return;
      }
      await options.ready;
      if (!options.listAvailableProjects) throw new FoundationError('PROJECT_ACCESS_UNAVAILABLE');
      const owner = await context(req);
      res.json({ projects: await options.listAvailableProjects(owner) });
    } catch (error) {
      const code =
        error instanceof FoundationError &&
        ['SESSION_INVALID', 'AUTH_REAUTH_REQUIRED'].includes(error.code)
          ? error.code
          : 'PROJECT_ACCESS_UNAVAILABLE';
      const kind = error instanceof Error ? error.name : typeof error;
      reportFailureSafely(code);
      if (code === 'PROJECT_ACCESS_UNAVAILABLE') logDiagnosticSafely(kind);
      res.status(code === 'PROJECT_ACCESS_UNAVAILABLE' ? 503 : 401).json({ error_code: code });
    }
  });

  const handleWithReadiness =
    (
      run: (request: Request, response: Response) => Promise<void>,
      readiness: Promise<void> | undefined,
      missingReadinessCode: string,
    ): RequestHandler =>
    async (req, res) => {
      try {
        if (!readiness || typeof readiness.then !== 'function')
          throw new FoundationError(missingReadinessCode);
        await readiness;
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'LEAF_INTEGRATION_FAILED';
        if (!(error instanceof FoundationError)) {
          const kind = error instanceof Error ? error.name : typeof error;
          logDiagnosticSafely(kind);
        }
        reportFailureSafely(code);
        if (!res.headersSent) {
          res.status(503).json({
            success: false,
            error_code: code,
            write_allowed: false,
          });
        }
        return;
      }
      try {
        await run(req, res);
      } catch (error) {
        const handoffClaimExpired = error instanceof WorkHandoffClaimNotCurrentError;
        const handoffDraftConflict = error instanceof WorkHandoffDraftConflictError;
        let code = 'LEAF_INTEGRATION_FAILED';
        if (error instanceof FoundationError) code = error.code;
        else if (handoffClaimExpired) code = 'WORK_HANDOFF_CLAIM_NOT_CURRENT';
        else if (handoffDraftConflict) code = 'WORK_HANDOFF_DRAFT_ID_CONFLICT';
        if (!(error instanceof FoundationError) && !handoffClaimExpired && !handoffDraftConflict) {
          const kind = error instanceof Error ? error.name : typeof error;
          logDiagnosticSafely(kind);
        }
        reportFailureSafely(code);
        if (!res.headersSent) {
          let statusCode = error instanceof FoundationError ? 400 : 500;
          if (['SESSION_INVALID', 'AUTH_REAUTH_REQUIRED'].includes(code)) statusCode = 401;
          if (['AUTHORITY_UNAVAILABLE', 'AUTHORITY_ROTATION_RECOVERY_REQUIRED'].includes(code))
            statusCode = 503;
          if (code === 'PROJECT_ACCESS_UNAVAILABLE') statusCode = 503;
          if (code === 'PROJECT_NOT_AVAILABLE') statusCode = 403;
          if (code === 'LEAF_AUTHORIZATION_FAILED') statusCode = 403;
          if (req.baseUrl.endsWith('/work/tasks')) {
            if (['PERMISSION_DENIED', 'GROUP_NOT_AUTHORIZED'].includes(code)) statusCode = 403;
            if (code === 'LEAF_TASK_SOURCE_UNAVAILABLE') statusCode = 503;
            if (
              code === 'LEAF_TASK_AUTH_REFRESH_FAILED' ||
              code === 'LEAF_TASK_WRITE_OUTCOME_UNKNOWN' ||
              code.startsWith('MCP_')
            )
              statusCode = 502;
          }
          if (code === 'IDENTITY_STORE_TIMEOUT') statusCode = 503;
          if (code === 'COMPOSER_REVISION_CONFLICT') statusCode = 409;
          if (code === 'DEVICE_LIMIT_REACHED') statusCode = 409;
          if (req.baseUrl.endsWith('/work-orders')) {
            if (
              ['WORK_ORDER_SUBMIT_DENIED', 'PERMISSION_DENIED', 'GROUP_NOT_AUTHORIZED'].includes(
                code,
              )
            )
              statusCode = 403;
            if (
              code.startsWith('WORK_ORDER_SOURCE_') ||
              code.startsWith('WORK_ORDER_SEARCH_') ||
              code.startsWith('WORK_SOURCE_') ||
              code.startsWith('MCP_') ||
              [
                'INVALID_WORK_RESPONSE',
                'INVALID_WORK_ENVELOPE',
                'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
                'WORK_ORDER_AUTH_REFRESH_FAILED',
              ].includes(code)
            )
              statusCode = 502;
            if (code === 'WORK_ORDER_SOURCE_UNAVAILABLE' || code === 'WORK_SQL_SNAPSHOT_TOO_LARGE')
              statusCode = 503;
            if (code === 'WORK_ORDER_SEARCH_SNAPSHOT_CHANGED') statusCode = 409;
            if (
              [
                'STORED_WORK_PAYLOAD_HASH_MISMATCH',
                'INVALID_STORED_WORK_PAYLOAD',
                'STORED_WORK_REFERENCE_IDENTITY_MISMATCH',
                'INVALID_STORED_WORK',
              ].includes(code)
            )
              statusCode = 500;
          }
          if (req.baseUrl.endsWith('/handoffs')) {
            if (code === 'WORK_HANDOFF_NOT_FOUND' || code === 'WORK_HANDOFF_DISABLED')
              statusCode = 404;
            else if (
              code === 'WORK_HANDOFF_CONFLICT' ||
              code === 'WORK_HANDOFF_SOURCE_CHANGED' ||
              code === 'WORK_HANDOFF_CLAIM_NOT_CURRENT' ||
              code === 'WORK_HANDOFF_DRAFT_ID_CONFLICT' ||
              code === 'WORK_HANDOFF_RESULT_UNVERIFIED' ||
              code === 'WORK_HANDOFF_RESULT_UNAVAILABLE'
            )
              statusCode = 409;
            else if (
              code === 'WORK_HANDOFF_AGENT_NOT_AUTHORIZED' ||
              code === 'WORK_HANDOFF_SENDER_NOT_AUTHORIZED' ||
              code === 'WORK_HANDOFF_RECIPIENT_NOT_AUTHORIZED' ||
              code === 'GROUP_NOT_AUTHORIZED' ||
              code === 'LEAF_AUTHORIZATION_FAILED'
            )
              statusCode = 403;
            else if (
              code === 'WORK_HANDOFF_SOURCE_UNAVAILABLE' ||
              code === 'WORK_HANDOFF_AUDIT_UNAVAILABLE' ||
              code === 'WORK_HANDOFF_ADMIN_UNAVAILABLE' ||
              code === 'WORK_HANDOFF_RECIPIENT_DISCOVERY_UNAVAILABLE' ||
              code === 'WORK_HANDOFF_RECIPIENT_BINDING_INVALID'
            )
              statusCode = 503;
            else if (
              code.startsWith('WORK_SOURCE_') ||
              code === 'INVALID_WORK_RESPONSE' ||
              code === 'INVALID_WORK_ENVELOPE' ||
              code === 'WORK_ORDER_SOURCE_INVALID' ||
              code === 'WORK_ORDER_SOURCE_MISMATCH' ||
              code === 'WORK_HANDOFF_RECIPIENT_SOURCE_INVALID'
            )
              statusCode = 502;
            else if (!(error instanceof FoundationError)) statusCode = 500;
          }
          res.status(statusCode).json({
            success: false,
            error_code: code,
            write_allowed: false,
            ...(req.baseUrl.endsWith('/work/tasks') &&
            ['LEAF_TASK_WRITE_OUTCOME_UNKNOWN', 'MCP_WRITE_OUTCOME_UNKNOWN'].includes(code)
              ? { writeOutcome: 'unknown', retryAllowed: false }
              : {}),
            ...(error instanceof WorkOrderError && code === 'WORK_ORDER_WRITE_OUTCOME_UNKNOWN'
              ? {
                  writeOutcome: 'unknown',
                  retryAllowed: false,
                  ...(error.sourceErrorCode !== undefined
                    ? { sourceErrorCode: error.sourceErrorCode }
                    : {}),
                  ...(error.sourceMessage !== undefined
                    ? { sourceMessage: error.sourceMessage }
                    : {}),
                }
              : {}),
          });
        }
      }
    };
  const handle = (run: (request: Request, response: Response) => Promise<void>) =>
    handleWithReadiness(run, options.ready, 'LEAF_INTEGRATION_FAILED');
  const handleLogin = (run: (request: Request, response: Response) => Promise<void>) =>
    handleWithReadiness(run, options.loginReady, 'LEAF_LOGIN_BOOTSTRAP_FAILED');
  const context = (req: Request) =>
    options.bridge.context(
      options.getNativeUserId(req),
      typeof req.cookies?.[LEAF_SESSION_COOKIE] === 'string'
        ? req.cookies[LEAF_SESSION_COOKIE]
        : '',
    );
  const conversationScope = async (req: Request, conversationId: string) => {
    if (!z.string().uuid().safeParse(conversationId).success)
      throw new FoundationError('INVALID_CONVERSATION_ID');
    const owner = await context(req);
    if (!options.getOwnedConversation)
      throw new FoundationError('CONVERSATION_OWNERSHIP_UNAVAILABLE');
    if (!(await options.getOwnedConversation(owner.riverUserId, conversationId)))
      throw new FoundationError('CONVERSATION_NOT_FOUND');
    const room = await options.conversations.get(owner, conversationId);
    if (!room) throw new FoundationError('CONVERSATION_SCOPE_REQUIRED');
    if (room.state !== 'READY') throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    return { owner, room };
  };

  if (options.taskMutations) {
    router.use(
      '/work/tasks',
      createTaskMutationRouter({
        service: options.taskMutations,
        requireAuth: options.requireAuth,
        context,
        handle,
      }),
    );
  }
  if (options.workOrders) {
    router.use(
      '/work-orders',
      createWorkOrderRouter({
        service: options.workOrders,
        search: options.workOrderSearch,
        requireAuth: options.requireAuth,
        context,
        handle,
      }),
    );
  }
  if (options.handoffs) {
    router.use(
      '/handoffs',
      createWorkHandoffRouter({
        service: options.handoffs,
        requireAuth: options.requireAuth,
        context,
        handle,
        adminControls: options.handoffAdminControls,
        adminListControls: options.handoffAdminListControls,
      }),
    );
  }

  router.post(
    '/login',
    options.loginLimiter,
    options.checkBan,
    handleLogin(async (req, res) => {
      const input = credentials.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_LOGIN_CREDENTIALS');
      const result = await options.bridge.login(
        input.data.email,
        input.data.password,
        typeof req.cookies?.[LEAF_SESSION_COOKIE] === 'string'
          ? req.cookies[LEAF_SESSION_COOKIE]
          : undefined,
        input.data.requestId,
      );
      const originalEnd = res.end;
      let bufferedEnd: Parameters<Response['end']> | undefined;
      res.end = ((...args: Parameters<Response['end']>) => {
        bufferedEnd = args;
        return res;
      }) as Response['end'];
      let bridgeRevocationAttempted = false;
      const revokeBridgeSession = async () => {
        res.clearCookie(LEAF_SESSION_COOKIE, cookieOptions);
        bridgeRevocationAttempted = true;
        await options.bridge.logout(
          await options.bridge.context(result.riverUserId, result.sessionId),
        );
      };
      try {
        await options.issueNativeSession(req, res, result.riverUserId, result.verifiedContext);
        if (res.statusCode >= 400) {
          await revokeBridgeSession();
          reportFailureSafely('NATIVE_LOGIN_FAILED');
        } else {
          req.cookies = { ...(req.cookies ?? {}), [LEAF_SESSION_COOKIE]: result.sessionId };
          res.cookie(LEAF_SESSION_COOKIE, result.sessionId, {
            ...cookieOptions,
            expires: result.expiresAt,
          });
        }
      } catch (error) {
        res.clearCookie(LEAF_SESSION_COOKIE, cookieOptions);
        if (!bridgeRevocationAttempted) await revokeBridgeSession();
        throw error;
      } finally {
        res.end = originalEnd;
      }
      if (res.statusCode < 400 && options.syncFilexIdentity) {
        try {
          void options
            .syncFilexIdentity(req, result.verifiedContext)
            .catch(() => reportFailureSafely('FILEX_IDENTITY_SYNC_FAILED'));
        } catch {
          reportFailureSafely('FILEX_IDENTITY_SYNC_FAILED');
        }
      }
      if (bufferedEnd) res.end(...bufferedEnd);
    }),
  );
  router.get(
    '/context',
    options.requireAuth,
    handle(async (req, res) => {
      const session = await options.bridge.sessionContext(
        options.getNativeUserId(req),
        typeof req.cookies?.[LEAF_SESSION_COOKIE] === 'string'
          ? req.cookies[LEAF_SESSION_COOKIE]
          : '',
      );
      const owner = session.context;
      const [{ groups, room: savedRoom }, masterAgentId] = await Promise.all([
        options.foundation.readWorkspaceContext(owner),
        options.getMasterAgentId?.(),
      ]);
      res.json({
        accountId: owner.riverUserId,
        ...(masterAgentId === undefined ? {} : { masterAgentId }),
        groups: groups
          .filter((group) => group.state !== 'REVOKED')
          .map((group) => ({
            ...group,
            snapshot: group.snapshot
              ? {
                  ...group.snapshot,
                  payload: JSON.stringify(group.snapshot.payload),
                }
              : undefined,
          })),
        room: savedRoom,
        cacheKey: options.bridge.cacheKey(owner),
        cacheMaxAgeMs: MAX_CACHE_AGE_MS,
        sessionExpiresAt: session.expiresAt,
        servedAt: new Date().toISOString(),
      });
    }),
  );
  router.get(
    '/conversation/:conversationId',
    options.requireAuth,
    handle(async (req, res) => {
      if (typeof req.params.conversationId !== 'string')
        throw new FoundationError('INVALID_CONVERSATION_ID');
      res.json(await options.conversations.get(await context(req), req.params.conversationId));
    }),
  );
  router.post(
    '/master/conversation/resolve',
    options.requireAuth,
    handle(async (req, res) => {
      const input = masterResolve.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_SCOPE');
      if (!options.getOwnedConversation)
        throw new FoundationError('CONVERSATION_STORE_UNAVAILABLE');
      const owner = await context(req);
      let conversationId = await options.conversations.masterConversation(owner, input.data.room);
      if (
        conversationId &&
        !(await options.getOwnedConversation(owner.riverUserId, conversationId))
      ) {
        await options.conversations.removeMissingMasterConversation(
          owner,
          input.data.room,
          conversationId,
        );
        conversationId = await options.conversations.masterConversation(owner, input.data.room);
        if (
          conversationId &&
          !(await options.getOwnedConversation(owner.riverUserId, conversationId))
        )
          throw new FoundationError('CONVERSATION_NOT_FOUND');
      }
      if (
        conversationId &&
        (await options.conversations.masterConversation(owner, input.data.room)) !== conversationId
      )
        throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
      res.json({ conversationId });
    }),
  );
  router.post(
    '/master/conversation/claim',
    options.requireAuth,
    handle(async (req, res) => {
      const input = masterClaim.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_SCOPE');
      if (!options.getOwnedConversation)
        throw new FoundationError('CONVERSATION_STORE_UNAVAILABLE');
      const owner = await context(req);
      if (!(await options.getOwnedConversation(owner.riverUserId, input.data.conversationId)))
        throw new FoundationError('CONVERSATION_NOT_FOUND');
      const conversationId = await options.conversations.claimMasterConversation(
        owner,
        input.data.conversationId,
        input.data.room,
      );
      if (!(await options.getOwnedConversation(owner.riverUserId, conversationId)))
        throw new FoundationError('CONVERSATION_NOT_FOUND');
      if (
        (await options.conversations.masterConversation(owner, input.data.room)) !== conversationId
      )
        throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
      res.json({ conversationId });
    }),
  );
  router.post(
    '/room',
    options.requireAuth,
    handle(async (req, res) => {
      const input = room.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_SCOPE');
      const owner = await context(req);
      if (!options.listAvailableProjects) throw new FoundationError('PROJECT_ACCESS_UNAVAILABLE');
      const available = await options.listAvailableProjects(owner);
      const availableIds = new Set(available.map((project) => project.groupId));
      if (input.data.groupIds.some((groupId) => !availableIds.has(groupId)))
        throw new FoundationError('PROJECT_NOT_AVAILABLE');
      res.json(await options.foundation.selectRoom(owner, input.data));
    }),
  );
  router.post(
    '/sync',
    options.requireAuth,
    handle(async (req, res) => {
      const input = sync.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_REFRESH_REASON');
      res.json(
        await options.bridge.refresh(await context(req), input.data.reason, input.data.requestId),
      );
    }),
  );
  router.post(
    '/logout',
    options.requireAuth,
    handle(async (req, res) => {
      await options.bridge.logout(await context(req));
      res.clearCookie(LEAF_SESSION_COOKIE, cookieOptions);
      res.json({ success: true });
    }),
  );
  router.get(
    '/composer',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.composer) throw new FoundationError('COMPOSER_UNAVAILABLE');
      res.json(await options.composer.list(await context(req)));
    }),
  );
  router.get(
    '/work/orders/:groupId/:workOrderId',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      const workOrderId = workPathId.safeParse(req.params.workOrderId);
      if (!groupId.success || !workOrderId.success) throw new FoundationError('INVALID_WORK_ID');
      const exactWorkOrderId = Number(workOrderId.data);
      const page = parseWorkPage(req.query);
      const snapshot = await options.workStore.getWorkOrder(
        await context(req),
        groupId.data,
        exactWorkOrderId,
        page,
      );
      if (!snapshot) {
        sendBoundedWorkJson(res, {
          availability: 'reference_only',
          groupId: groupId.data,
          workOrderId: exactWorkOrderId,
          snapshot: null,
        });
        return;
      }
      if (snapshot.group_id !== groupId.data || snapshot.work_order_id !== exactWorkOrderId)
        throw new FoundationError('STORED_WORK_ORDER_SCOPE_MISMATCH');
      sendBoundedWorkJson(res, {
        availability: 'captured_snapshot',
        groupId: groupId.data,
        workOrderId: exactWorkOrderId,
        snapshot,
      });
    }),
  );
  router.get(
    '/work/orders/:groupId/:workOrderId/references',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      const workOrderId = workPathId.safeParse(req.params.workOrderId);
      if (!groupId.success || !workOrderId.success) throw new FoundationError('INVALID_WORK_ID');
      const page = parseWorkPage(req.query);
      sendBoundedWorkJson(res, {
        completeness: 'bounded_captured_references',
        linkedContent: {
          workOrders: 'references_only',
          houses: 'id_only',
          complaints: 'id_only',
        },
        groupId: groupId.data,
        workOrderId: Number(workOrderId.data),
        ...(await options.workStore.workOrderReferences(
          await context(req),
          groupId.data,
          Number(workOrderId.data),
          page,
        )),
      });
    }),
  );
  router.get(
    '/work/tasks',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const query = req.query;
      if (
        typeof query.groupId !== 'string' ||
        (query.query !== undefined && typeof query.query !== 'string') ||
        (query.status !== undefined && typeof query.status !== 'string') ||
        (query.limit !== undefined && typeof query.limit !== 'string') ||
        (query.offset !== undefined && typeof query.offset !== 'string')
      )
        throw new FoundationError('INVALID_WORK_SEARCH');
      const limit = query.limit === undefined ? undefined : Number(query.limit);
      const offset = query.offset === undefined ? undefined : Number(query.offset);
      const result = await options.workStore.search(await context(req), {
        groupId: query.groupId,
        query: query.query,
        status: query.status,
        limit,
        offset,
      });
      sendBoundedWorkJson(res, {
        completeness: 'bounded_captured_tasks',
        linkedContent: {
          workOrders: 'references_only',
          houses: 'id_only',
          complaints: 'id_only',
        },
        ...result,
      });
    }),
  );
  router.get(
    '/work/sync/runs',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore || typeof req.query.groupId !== 'string')
        throw new FoundationError('INVALID_WORK_SEARCH');
      const groupId = workPathId.safeParse(req.query.groupId);
      if (!groupId.success) throw new FoundationError('INVALID_WORK_ID');
      const history = await options.workStore.groupSyncRunHistory(
        await context(req),
        groupId.data,
        parseWorkPage(req.query),
      );
      res.json({ completeness: 'bounded_sync_run_history', ...history });
    }),
  );
  router.get(
    '/work/system/tasks/:groupId',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.work) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      if (!groupId.success) throw new FoundationError('INVALID_WORK_ID');
      const page = parseWorkPage(req.query);
      const parseOptional = (value: unknown, maxLength: number): string | undefined => {
        if (value === undefined) return undefined;
        if (typeof value !== 'string' || value.length > maxLength)
          throw new FoundationError('INVALID_WORK_SEARCH');
        return value;
      };
      sendBoundedWorkJson(
        res,
        await options.work.systemTasks(await context(req), groupId.data, {
          ...page,
          query: parseOptional(req.query.query, 200),
          status: parseOptional(req.query.status, 200),
          assignment: parseAssignment(req.query.assignment),
        }),
      );
    }),
  );
  router.get(
    '/work/system/tasks/:groupId/:taskId',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.work) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      const taskId = workPathId.safeParse(req.params.taskId);
      if (!groupId.success || !taskId.success) throw new FoundationError('INVALID_WORK_ID');
      sendBoundedWorkJson(
        res,
        await options.work.systemTask(await context(req), groupId.data, Number(taskId.data)),
      );
    }),
  );
  router.get(
    '/work/system/orders/:groupId/:workOrderId/tasks',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.work) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      const workOrderId = workPathId.safeParse(req.params.workOrderId);
      if (!groupId.success || !workOrderId.success) throw new FoundationError('INVALID_WORK_ID');
      const page = parseWorkPage(req.query);
      if (page.limit > 25) throw new FoundationError('INVALID_WORK_SEARCH');
      sendBoundedWorkJson(
        res,
        await options.work.systemTasksForWorkOrder(
          await context(req),
          groupId.data,
          Number(workOrderId.data),
          page,
        ),
      );
    }),
  );
  router.get(
    '/work/tasks/:groupId/:taskId',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      const taskId = workPathId.safeParse(req.params.taskId);
      if (!groupId.success || !taskId.success) throw new FoundationError('INVALID_WORK_ID');
      sendBoundedWorkJson(
        res,
        await options.workStore.getTask(await context(req), groupId.data, Number(taskId.data)),
      );
    }),
  );
  router.get(
    '/work/tasks/:groupId/:taskId/conversations',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const groupId = workPathId.safeParse(req.params.groupId);
      const taskId = workPathId.safeParse(req.params.taskId);
      if (!groupId.success || !taskId.success) throw new FoundationError('INVALID_WORK_ID');
      const page = parseWorkPage(req.query);
      const owner = await context(req);
      const getOwnedConversation = options.getOwnedConversation;
      if (!getOwnedConversation) throw new FoundationError('CONVERSATION_OWNERSHIP_UNAVAILABLE');
      const result = await options.workStore.conversationsForTask(
        owner,
        groupId.data,
        Number(taskId.data),
        page,
      );
      if (
        result.page.unit !== 'conversations' ||
        result.page.limit !== page.limit ||
        result.page.offset !== page.offset ||
        result.conversations.length > page.limit
      )
        throw new FoundationError('INVALID_STORED_WORK_COUNT');
      if (
        result.conversations.some(
          (candidate) => !z.string().uuid().safeParse(candidate.conversation_id).success,
        )
      )
        throw new FoundationError('INVALID_CONVERSATION_ID');
      const candidates = await Promise.all(
        result.conversations.map(async (candidate) => {
          try {
            if (!(await getOwnedConversation(owner.riverUserId, candidate.conversation_id)))
              return null;
            const room = await options.conversations.get(owner, candidate.conversation_id);
            if (!room || room.state !== 'READY' || !room.groupIds.includes(groupId.data))
              return null;
            return candidate;
          } catch (error) {
            if (isUnavailableConversationError(error)) return null;
            throw error;
          }
        }),
      );
      const conversations = candidates.filter(
        (candidate): candidate is (typeof result.conversations)[number] => candidate !== null,
      );
      res.json({
        groupId: groupId.data,
        taskId: Number(taskId.data),
        page: {
          unit: 'conversation_candidates',
          limit: result.page.limit,
          offset: result.page.offset,
          candidateTotal: result.page.total,
          hasMore: result.page.hasMore,
        },
        conversations,
      });
    }),
  );
  router.get(
    '/work/conversations/:conversationId/related',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const { owner, room } = await conversationScope(req, req.params.conversationId);
      const tasks = await options.workStore.relatedForConversation(
        owner,
        req.params.conversationId,
        room.groupIds,
      );
      sendBoundedWorkJson(res, {
        completeness: 'bounded_captured_tasks',
        linkedContent: {
          workOrders: 'references_only',
          houses: 'id_only',
          complaints: 'id_only',
        },
        tasks,
      });
    }),
  );
  router.post(
    '/work/conversations/:conversationId/links',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const input = workLink.safeParse(req.body);
      if (!input.success || !Number.isSafeInteger(input.data?.taskId))
        throw new FoundationError('INVALID_WORK_LINK');
      const { owner, room } = await conversationScope(req, req.params.conversationId);
      if (!room.groupIds.includes(input.data.groupId))
        throw new FoundationError('WORK_LINK_GROUP_OUTSIDE_CONVERSATION');
      await options.workStore.linkConversationTask(
        owner,
        req.params.conversationId,
        input.data.groupId,
        input.data.taskId,
      );
      res.status(201).json({
        success: true,
        conversationId: req.params.conversationId,
        groupId: input.data.groupId,
        taskId: input.data.taskId,
      });
    }),
  );
  router.delete(
    '/work/conversations/:conversationId/links/:groupId/:taskId',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.workStore) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const taskId = Number(req.params.taskId);
      if (!Number.isSafeInteger(taskId) || taskId < 1)
        throw new FoundationError('INVALID_WORK_LINK');
      const { owner, room } = await conversationScope(req, req.params.conversationId);
      if (!room.groupIds.includes(req.params.groupId))
        throw new FoundationError('WORK_LINK_GROUP_OUTSIDE_CONVERSATION');
      await options.workStore.unlinkConversationTask(
        owner,
        req.params.conversationId,
        req.params.groupId,
        taskId,
      );
      res.json({ success: true });
    }),
  );
  router.get(
    '/work/attempts',
    options.requireAuth,
    handle(async (req, res) => {
      if (
        !options.workStore ||
        typeof req.query.groupId !== 'string' ||
        (req.query.limit !== undefined && typeof req.query.limit !== 'string')
      )
        throw new FoundationError('INVALID_WORK_SEARCH');
      const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
      res.json({
        completeness: 'bounded_capture_attempts',
        attempts: await options.workStore.recentAttempts(
          await context(req),
          req.query.groupId,
          limit,
        ),
      });
    }),
  );
  router.post(
    '/work/sync/captured-orders',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.work) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const body = z
        .object({ groupId: z.string().regex(/^[1-9][0-9]*$/) })
        .strict()
        .safeParse(req.body);
      if (!body.success) throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
      const result = await options.work.syncCapturedWorkOrders(
        await context(req),
        body.data.groupId,
      );
      res.status(result.status === 'failed' ? 502 : 200).json(result);
    }),
  );
  router.post(
    '/work/sync',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.work) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const body = z
        .object({ groupId: z.string().regex(/^[1-9][0-9]*$/) })
        .strict()
        .safeParse(req.body);
      if (!body.success) throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
      const { completion, ...started } = await options.work.startGroupSync(
        await context(req),
        body.data.groupId,
      );
      void completion.catch((error: unknown) => {
        console.error(
          '[leaf-work-sync-failed]',
          JSON.stringify({
            runId: started.runId,
            errorCode: error instanceof FoundationError ? error.code : 'UNEXPECTED_SYNC_FAILURE',
          }),
        );
      });
      res.status(202).json(started);
    }),
  );
  router.post(
    '/work/capture',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.work) throw new FoundationError('WORK_STORE_UNAVAILABLE');
      const owner = await context(req);
      res.json(await options.work.captureExactIds(owner, req.body));
    }),
  );
  router.post(
    '/composer',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.composer) throw new FoundationError('COMPOSER_UNAVAILABLE');
      res.json(await options.composer.save(await context(req), req.body));
    }),
  );
  router.post(
    '/composer/move',
    options.requireAuth,
    handle(async (req, res) => {
      if (!options.composer) throw new FoundationError('COMPOSER_UNAVAILABLE');
      res.json(await options.composer.move(await context(req), req.body));
    }),
  );
  router.get(
    '/drafts',
    options.requireAuth,
    handle(async (req, res) => {
      res.json(await options.drafts.list(await context(req)));
    }),
  );
  router.post(
    '/drafts',
    options.requireAuth,
    handle(async (req, res) => {
      const input = draftSchema.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_DRAFT');
      res.json(await options.drafts.save(await context(req), input.data));
    }),
  );
  return router;
}
