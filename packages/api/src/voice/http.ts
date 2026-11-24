import { z } from 'zod';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { VoiceAdmissionQueryExecutor, VoiceAdmissionsStore } from './admissions';
import type { LeafConversationStore } from '../leaf/login/conversations';
import type { LeafFailureDiagnostic } from '../leaf/login/http';
import type { EngineAdmission, EngineJoin } from './client';
import type { LeafLoginBridge } from '../leaf/login/bridge';
import type { AuthContext } from '../leaf/foundation/types';
import type { VoiceCredentialsStore } from './credentials';
import type { VoiceSettingsStore } from './settings';
import type { VoiceInputRepository } from './input';
import type { FencedEngineStatus } from './fencing';
import { isVoiceInputContext } from '../../../../vendor/voice/text-bridge/input';
import { voiceJournalBatch, createVoiceJournal } from './journal';
import { FoundationError } from '../leaf/foundation/types';
import { LEAF_SESSION_COOKIE } from '../leaf/login/http';
import { getSafeErrorMetadata } from '../utils/errors';
import { closeFencedClaim, isReplaySafeConfirmation } from './fenced-cleanup';
import { preserveVoiceInput } from './input';
import { sessionIdSchema } from './schema';

const createBody = z
  .object({
    groupId: z.string().regex(/^[1-9]\d*$/),
    conversationId: z.string().uuid(),
    request_id: z.string().uuid().optional(),
  })
  .strict();

export interface VoiceConversationIdentity {
  endpoint: string;
  model: string;
  agentId: string | null;
}

export interface VoiceHttpOptions {
  ready: () => Promise<void>;
  requireAuth: RequestHandler;
  isLeafUser: (request: Request) => boolean;
  getNativeUserId: (request: Request) => string;
  getOwnedConversation?: (riverUserId: string, conversationId: string) => Promise<boolean>;
  getVoiceConversation?: (
    riverUserId: string,
    conversationId: string,
  ) => Promise<VoiceConversationIdentity | null>;
  canUseVoiceAgent?: (request: Request, agentId: string) => Promise<boolean>;
  canUseOpenAIModel?: (request: Request, model: string) => Promise<boolean>;
  bridge: Pick<LeafLoginBridge, 'context'>;
  conversations: Pick<LeafConversationStore, 'get'>;
  admissions: Pick<
    VoiceAdmissionsStore,
    | 'save'
    | 'saveForCleanup'
    | 'get'
    | 'withOpenAdmission'
    | 'withJournalAdmission'
    | 'claimClose'
    | 'markEngineClosed'
    | 'markClosed'
    | 'ownsCleanupClaim'
    | 'getClaimedRequestId'
    | 'markEngineClosedForTenant'
    | 'markClosedForTenant'
  >;
  journal?: ReturnType<typeof createVoiceJournal>;
  settings: Pick<VoiceSettingsStore, 'isEnabled'>;
  credentials: Pick<VoiceCredentialsStore, 'client' | 'fencedClient'>;
  fencingV2?: boolean;
  publicOrigin: string;
  reportFailure: (code: string, diagnostic?: LeafFailureDiagnostic) => void;
  inputRepository?: (request: Request, owner: AuthContext) => VoiceInputRepository;
}

export function createVoiceRouter(options: VoiceHttpOptions): Router {
  const router = Router();
  const journal = options.journal ?? createVoiceJournal();
  router.use(options.requireAuth);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  function requireOrigin(req: Request): void {
    if (req.get('Origin') !== options.publicOrigin)
      throw new FoundationError('VOICE_ORIGIN_DENIED');
  }

  async function owner(req: Request) {
    await options.ready();
    if (!options.isLeafUser(req)) throw new FoundationError('SESSION_INVALID');
    const cookie = req.cookies?.[LEAF_SESSION_COOKIE];
    if (typeof cookie !== 'string') throw new FoundationError('SESSION_INVALID');
    return options.bridge.context(options.getNativeUserId(req), cookie);
  }

  async function assertConversation(
    req: Request,
    principal: Awaited<ReturnType<typeof owner>>,
    conversationId: string,
    groupId: string,
    settingsQueryExecutor?: VoiceAdmissionQueryExecutor,
  ): Promise<VoiceConversationIdentity> {
    if (!options.getOwnedConversation)
      throw new FoundationError('CONVERSATION_OWNERSHIP_UNAVAILABLE');
    if (!(await options.getOwnedConversation(principal.riverUserId, conversationId)))
      throw new FoundationError('CONVERSATION_NOT_FOUND');
    const room = await options.conversations.get(principal, conversationId);
    if (
      !room ||
      room.state !== 'READY' ||
      room.type !== 'single' ||
      room.groupIds.length !== 1 ||
      room.groupIds[0] !== groupId
    )
      throw new FoundationError('VOICE_CONVERSATION_GROUP_DENIED');
    if (!(await options.settings.isEnabled(principal.tenantId, groupId, settingsQueryExecutor)))
      throw new FoundationError('VOICE_GROUP_DISABLED');
    if (!options.getVoiceConversation)
      throw new FoundationError('VOICE_AGENT_AUTHORIZATION_UNAVAILABLE');
    const identity = await options.getVoiceConversation(principal.riverUserId, conversationId);
    if (!identity?.model || identity.model !== identity.model.trim())
      throw new FoundationError('VOICE_MODEL_DENIED');
    if (identity.endpoint === 'openAI') {
      if (!options.canUseOpenAIModel || !(await options.canUseOpenAIModel(req, identity.model)))
        throw new FoundationError('VOICE_MODEL_DENIED');
    } else if (identity.endpoint === 'agents') {
      if (
        !identity.agentId ||
        identity.agentId !== identity.agentId.trim() ||
        !options.canUseVoiceAgent ||
        !(await options.canUseVoiceAgent(req, identity.agentId))
      )
        throw new FoundationError('VOICE_AGENT_DENIED');
    } else {
      throw new FoundationError('VOICE_ENDPOINT_DENIED');
    }
    return identity;
  }

  function sendFailure(
    res: Parameters<RequestHandler>[1],
    error: unknown,
    phase?: string,
    diagnostic?: Pick<LeafFailureDiagnostic, 'request_id' | 'duration_ms'>,
  ): void {
    const code = error instanceof FoundationError ? error.code : 'VOICE_SERVICE_UNAVAILABLE';
    const metadata = error instanceof FoundationError ? undefined : getSafeErrorMetadata(error);
    options.reportFailure(
      code,
      phase
        ? {
            subsystem: 'voice',
            phase,
            ...diagnostic,
            ...(metadata
              ? {
                  error_type: metadata.type,
                  ...(metadata.status !== undefined ? { upstream_status: metadata.status } : {}),
                }
              : {}),
          }
        : undefined,
    );
    let status = 403;
    if (code === 'SESSION_INVALID') status = 401;
    else if (
      code === 'VOICE_ADMISSION_REQUEST_INVALID' ||
      code === 'VOICE_SESSION_ID_INVALID' ||
      code === 'VOICE_JOURNAL_REQUEST_INVALID' ||
      code === 'VOICE_INPUT_CONTEXT_INVALID' ||
      code === 'VOICE_INPUT_PARENT_INVALID'
    )
      status = 400;
    else if (code === 'VOICE_ADMISSION_NOT_FOUND' || code === 'CONVERSATION_NOT_FOUND')
      status = 404;
    else if (
      code.includes('UNAVAILABLE') ||
      code === 'VOICE_ENGINE_NOT_AVAILABLE' ||
      code === 'VOICE_ADMISSION_BINDING_FAILED' ||
      code === 'VOICE_ADMISSION_COMPENSATION_FAILED' ||
      code === 'VOICE_ADMISSION_ORPHANED' ||
      code === 'VOICE_ADMISSION_CLEANUP_RECORD_FAILED' ||
      code === 'VOICE_ADMISSION_CLOSE_FAILED' ||
      code === 'VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN' ||
      code === 'VOICE_ADMISSION_CLOSE_STATE_UNCONFIRMED' ||
      code === 'VOICE_ADMISSION_EVENT_TRANSACTION_FAILED' ||
      code === 'VOICE_JOURNAL_WRITE_FAILED'
    )
      status = 503;
    else if (code === 'VOICE_ADMISSION_CLOSE_IN_PROGRESS' || code === 'VOICE_INPUT_SOURCE_CONFLICT')
      status = 409;
    res.status(status).json({ success: false, error_code: code, write_allowed: false });
  }

  function createPhaseTracker(initialPhase: string) {
    let phase = initialPhase;
    let phaseStartedAt = performance.now();
    return {
      enter(nextPhase: string) {
        phase = nextPhase;
        phaseStartedAt = performance.now();
      },
      failure() {
        return {
          phase,
          diagnostic: { duration_ms: performance.now() - phaseStartedAt },
        };
      },
    };
  }

  async function closeAdmission(
    principal: Awaited<ReturnType<typeof owner>>,
    sessionId: string,
    engine: Awaited<ReturnType<VoiceCredentialsStore['client']>>,
    enterPhase?: (phase: string) => void,
  ): Promise<EngineAdmission> {
    const toReceipt = (
      status: FencedEngineStatus,
    ): EngineAdmission & { cleanup_state: 'pending' | 'confirmed' } => {
      if (
        status.state !== 'closed' ||
        (!isReplaySafeConfirmation(status) &&
          !(
            status.media_close_state === 'pending' &&
            status.server_close_accepted === true &&
            status.media_room_delete_accepted_at
          ))
      )
        throw new FoundationError('VOICE_ADMISSION_CLOSE_STATE_UNCONFIRMED');
      return {
        contract_version: '1',
        voice_session_id: status.voice_session_id,
        request_id: status.request_id,
        state: 'closed',
        expires_at: status.expires_at,
        expired: status.expired,
        media_ready: false,
        join_allowed: false,
        cleanup_state: isReplaySafeConfirmation(status) ? 'confirmed' : 'pending',
      };
    };
    enterPhase?.('admission-close-claim');
    const claim = await options.admissions.claimClose(principal, sessionId);
    if (claim.state !== 'claimed') {
      if (options.fencingV2 && claim.state === 'closed') {
        const binding = await options.admissions.get(principal, sessionId);
        const fenced = await options.credentials.fencedClient(principal.tenantId);
        return toReceipt(await fenced.status(principal.tenantId, sessionId, binding.requestId));
      }
      throw new FoundationError(
        claim.state === 'closed' || claim.state === 'engine_confirmed'
          ? 'VOICE_ADMISSION_CLOSE_STATE_UNCONFIRMED'
          : 'VOICE_ADMISSION_CLOSE_IN_PROGRESS',
      );
    }

    if (options.fencingV2) {
      const fenced = await options.credentials.fencedClient(principal.tenantId);
      const status = await closeFencedClaim({
        tenantId: principal.tenantId,
        sessionId,
        token: claim.token,
        admissions: options.admissions,
        engine: fenced,
      });
      return toReceipt(status);
    }

    let closed: EngineAdmission;
    try {
      enterPhase?.('admission-close-engine-request');
      closed = await engine.close(sessionId);
    } catch {
      throw new FoundationError('VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN');
    }

    if (closed.state !== 'closed')
      throw new FoundationError('VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN');
    enterPhase?.('admission-close-engine-state-persist');
    await options.admissions.markEngineClosed(principal, sessionId, claim.token);
    enterPhase?.('admission-close-admission-persist');
    await options.admissions.markClosed(principal, sessionId, claim.token);
    return closed;
  }

  async function compensateUncommittedJoin(
    principal: Awaited<ReturnType<typeof owner>>,
    sessionId: string,
    engine: Awaited<ReturnType<VoiceCredentialsStore['client']>>,
    enterPhase?: (phase: string) => void,
  ): Promise<void> {
    try {
      await closeAdmission(principal, sessionId, engine, enterPhase);
    } catch {
      throw new FoundationError('VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN');
    }
  }

  router.post('/admission/:sessionId/input', async (req, res) => {
    const phases = createPhaseTracker('input-origin-validation');
    try {
      requireOrigin(req);
      phases.enter('input-request-validation');
      const session = sessionIdSchema.safeParse(req.params.sessionId);
      const parsed = z
        .object({
          conversation_id: z.string().uuid(),
          parent_message_id: z.string().uuid(),
          text: z.string().min(1).max(8192),
          input_context: z.unknown(),
        })
        .strict()
        .safeParse(req.body);
      if (
        !session.success ||
        !parsed.success ||
        !isVoiceInputContext(parsed.data.input_context, parsed.data.text)
      )
        throw new FoundationError('VOICE_INPUT_CONTEXT_INVALID');
      if (!options.inputRepository) throw new FoundationError('VOICE_INPUT_STORAGE_UNAVAILABLE');
      phases.enter('input-session-resolution');
      const principal = await owner(req);
      const repository = options.inputRepository(req, principal);
      phases.enter('input-admission-binding');
      const binding = await options.admissions.get(principal, session.data);
      phases.enter('input-binding-validation');
      if (binding.conversationId !== parsed.data.conversation_id)
        throw new FoundationError('VOICE_CONVERSATION_GROUP_DENIED');
      const input = parsed.data;
      const context = input.input_context;
      // Keep the validated narrowing across the admission callback.
      if (!isVoiceInputContext(context, input.text))
        throw new FoundationError('VOICE_INPUT_CONTEXT_INVALID');
      phases.enter('input-admission-transaction');
      const saved = await options.admissions.withOpenAdmission(
        principal,
        session.data,
        async (locked, query) => {
          if (locked.conversationId !== input.conversation_id)
            throw new FoundationError('VOICE_CONVERSATION_GROUP_DENIED');
          phases.enter('input-conversation-authorization');
          await assertConversation(req, principal, locked.conversationId, locked.groupId, query);
          phases.enter('input-persist');
          return preserveVoiceInput(repository, {
            userId: principal.riverUserId,
            sessionId: session.data,
            conversationId: binding.conversationId,
            parentMessageId: input.parent_message_id,
            text: input.text,
            context,
          });
        },
      );
      res.status(201).json(saved);
    } catch (error) {
      const failure = phases.failure();
      sendFailure(res, error, failure.phase, failure.diagnostic);
    }
  });

  router.post('/admission/:sessionId/events', async (req, res) => {
    const phases = createPhaseTracker('journal-write-origin-validation');
    try {
      requireOrigin(req);
      phases.enter('journal-write-request-validation');
      const session = sessionIdSchema.safeParse(req.params.sessionId);
      const input = voiceJournalBatch.safeParse(req.body);
      if (!session.success || !input.success)
        throw new FoundationError('VOICE_JOURNAL_REQUEST_INVALID');
      phases.enter('journal-write-session-resolution');
      const principal = await owner(req);
      phases.enter('journal-write-admission-binding');
      const binding = await options.admissions.get(principal, session.data);
      phases.enter('journal-write-binding-validation');
      if (binding.conversationId !== input.data.conversation_id)
        throw new FoundationError('VOICE_CONVERSATION_GROUP_DENIED');
      if (binding.closedAt) throw new FoundationError('VOICE_ADMISSION_CLOSED');
      if (binding.cleanupPendingAt) throw new FoundationError('VOICE_ADMISSION_CLEANUP_PENDING');
      phases.enter('journal-write-group-authorization');
      if (!(await options.settings.isEnabled(principal.tenantId, binding.groupId)))
        throw new FoundationError('VOICE_GROUP_DISABLED');
      phases.enter('journal-write-admission-transaction');
      await options.admissions.withJournalAdmission(principal, session.data, async (binding) => {
        if (binding.conversationId !== input.data.conversation_id)
          throw new FoundationError('VOICE_CONVERSATION_GROUP_DENIED');
        phases.enter('journal-write-persist');
        await journal.append(principal, session.data, binding.conversationId, input.data.events);
      });
      res.status(201).json({ stored: input.data.events.length });
    } catch (error) {
      const failure = phases.failure();
      sendFailure(res, error, failure.phase, failure.diagnostic);
    }
  });

  router.get('/admission/:sessionId/events', async (req, res) => {
    const phases = createPhaseTracker('journal-read-request-validation');
    try {
      const session = sessionIdSchema.safeParse(req.params.sessionId);
      const offset = z.coerce
        .number()
        .int()
        .min(0)
        .max(1000000)
        .safeParse(req.query.offset ?? 0);
      if (!session.success || !offset.success)
        throw new FoundationError('VOICE_JOURNAL_REQUEST_INVALID');
      phases.enter('journal-read-session-resolution');
      const principal = await owner(req);
      phases.enter('journal-read-admission-binding');
      const binding = await options.admissions.get(principal, session.data);
      phases.enter('journal-read-binding-validation');
      if (binding.cleanupPendingAt) throw new FoundationError('VOICE_ADMISSION_CLEANUP_PENDING');
      phases.enter('journal-read-group-authorization');
      if (!(await options.settings.isEnabled(principal.tenantId, binding.groupId)))
        throw new FoundationError('VOICE_GROUP_DISABLED');
      phases.enter('journal-read-persist');
      const events = await journal.read(principal, session.data, offset.data);
      res.json({ events, next_offset: events.length === 500 ? offset.data + 500 : null });
    } catch (error) {
      const failure = phases.failure();
      sendFailure(res, error, failure.phase, failure.diagnostic);
    }
  });

  router.post('/admission', async (req, res) => {
    let phase = 'origin-validation';
    let phaseStartedAt = performance.now();
    const enterPhase = (next: string) => {
      phase = next;
      phaseStartedAt = performance.now();
    };
    let requestId =
      req.body &&
      typeof req.body.request_id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        req.body.request_id,
      )
        ? req.body.request_id
        : undefined;
    try {
      requireOrigin(req);
      enterPhase('request-validation');
      const input = createBody.safeParse(req.body);
      if (!input.success) throw new FoundationError('VOICE_ADMISSION_REQUEST_INVALID');
      enterPhase('session-resolution');
      const principal = await owner(req);
      enterPhase('conversation-authorization');
      const identity = await assertConversation(
        req,
        principal,
        input.data.conversationId,
        input.data.groupId,
      );
      enterPhase('engine-configuration');
      const engine = await options.credentials.client(principal.tenantId);
      enterPhase('engine-capabilities');
      const capabilities = await engine.capabilities();
      if (!capabilities.media_join_available)
        throw new FoundationError('VOICE_ENGINE_NOT_AVAILABLE');
      requestId ??= randomUUID();
      enterPhase('engine-admission-create');
      const created = await engine.create({
        contract_version: '1',
        request_id: requestId,
        principal_ref: principal.riverUserId,
        tenant_ref: principal.tenantId,
        context_ref: input.data.conversationId,
        browser_origin: options.publicOrigin,
        language: 'en',
      });
      enterPhase('admission-binding-save');
      try {
        await options.admissions.save(principal, {
          sessionId: created.voice_session_id,
          requestId,
          conversationId: input.data.conversationId,
          groupId: input.data.groupId,
          agentId: identity.agentId,
          endpoint: identity.endpoint,
          model: identity.model,
          expiresAt: created.expires_at,
        });
      } catch {
        try {
          await engine.close(created.voice_session_id);
        } catch {
          try {
            await options.admissions.saveForCleanup(principal, {
              sessionId: created.voice_session_id,
              requestId,
              conversationId: input.data.conversationId,
              groupId: input.data.groupId,
              agentId: identity.agentId,
              endpoint: identity.endpoint,
              model: identity.model,
              expiresAt: created.expires_at,
            });
          } catch {
            throw new FoundationError('VOICE_ADMISSION_ORPHANED');
          }
          throw new FoundationError('VOICE_ADMISSION_COMPENSATION_FAILED');
        }
        throw new FoundationError('VOICE_ADMISSION_BINDING_FAILED');
      }
      res.status(201).json({
        contract_version: created.contract_version,
        voice_session_id: created.voice_session_id,
        request_id: created.request_id,
        state: created.state,
        expires_at: created.expires_at,
        expired: created.expired,
        media_ready: created.media_ready,
        join_allowed: created.join_allowed,
        context_ref: input.data.conversationId,
      });
    } catch (error) {
      sendFailure(res, error, phase, {
        ...(requestId ? { request_id: requestId } : {}),
        duration_ms: performance.now() - phaseStartedAt,
      });
    }
  });

  router.get('/admission/:sessionId', async (req, res) => {
    const phases = createPhaseTracker('admission-status-request-validation');
    try {
      const parsed = sessionIdSchema.safeParse(req.params.sessionId);
      if (!parsed.success) throw new FoundationError('VOICE_SESSION_ID_INVALID');
      phases.enter('admission-status-session-resolution');
      const principal = await owner(req);
      phases.enter('admission-status-binding-read');
      const binding = await options.admissions.get(principal, parsed.data);
      phases.enter('admission-status-binding-validation');
      if (binding.cleanupPendingAt) throw new FoundationError('VOICE_ADMISSION_CLEANUP_PENDING');
      if (binding.closedAt) throw new FoundationError('VOICE_ADMISSION_CLOSED');
      phases.enter('admission-status-conversation-authorization');
      const identity = await assertConversation(
        req,
        principal,
        binding.conversationId,
        binding.groupId,
      );
      if (
        identity.agentId !== binding.agentId ||
        identity.endpoint !== binding.endpoint ||
        identity.model !== binding.model
      )
        throw new FoundationError('VOICE_CONVERSATION_CHANGED');
      phases.enter('admission-status-engine-configuration');
      const engine = await options.credentials.client(principal.tenantId);
      phases.enter('admission-status-engine-read');
      const status = await engine.status(parsed.data);
      res.json({ ...status, context_ref: binding.conversationId });
    } catch (error) {
      const failure = phases.failure();
      sendFailure(res, error, failure.phase, failure.diagnostic);
    }
  });

  router.post('/admission/:sessionId/join', async (req, res) => {
    const phases = createPhaseTracker('admission-join-origin-validation');
    try {
      requireOrigin(req);
      phases.enter('admission-join-request-validation');
      const parsed = sessionIdSchema.safeParse(req.params.sessionId);
      if (!parsed.success) throw new FoundationError('VOICE_SESSION_ID_INVALID');
      phases.enter('admission-join-session-resolution');
      const principal = await owner(req);
      phases.enter('admission-join-binding-read');
      const binding = await options.admissions.get(principal, parsed.data);
      phases.enter('admission-join-binding-validation');
      if (binding.cleanupPendingAt) throw new FoundationError('VOICE_ADMISSION_CLEANUP_PENDING');
      if (binding.closedAt) throw new FoundationError('VOICE_ADMISSION_CLOSED');
      phases.enter('admission-join-engine-configuration');
      const engine = await options.credentials.client(principal.tenantId);
      let engineJoinSucceeded = false;
      let result: { grant: EngineJoin; contextRef: string };
      try {
        phases.enter('admission-join-lock-and-authorization');
        result = await options.admissions.withOpenAdmission(
          principal,
          parsed.data,
          async (currentBinding, queryExecutor) => {
            if (
              currentBinding.conversationId !== binding.conversationId ||
              currentBinding.groupId !== binding.groupId ||
              currentBinding.agentId !== binding.agentId ||
              currentBinding.endpoint !== binding.endpoint ||
              currentBinding.model !== binding.model
            )
              throw new FoundationError('VOICE_CONVERSATION_CHANGED');

            phases.enter('admission-join-conversation-authorization');
            const identity = await assertConversation(
              req,
              principal,
              currentBinding.conversationId,
              currentBinding.groupId,
              queryExecutor,
            );
            if (
              identity.agentId !== currentBinding.agentId ||
              identity.endpoint !== currentBinding.endpoint ||
              identity.model !== currentBinding.model
            )
              throw new FoundationError('VOICE_CONVERSATION_CHANGED');

            phases.enter('admission-join-engine-request');
            const grant = await engine.join(parsed.data);
            engineJoinSucceeded = true;
            phases.enter('admission-join-commit');
            return { grant, contextRef: currentBinding.conversationId };
          },
        );
      } catch (error) {
        if (engineJoinSucceeded) {
          const failedPhase = phases.failure().phase;
          phases.enter('admission-join-compensation');
          await compensateUncommittedJoin(principal, parsed.data, engine, phases.enter);
          phases.enter(failedPhase);
        }
        throw error;
      }
      res.json({ ...result.grant, context_ref: result.contextRef });
    } catch (error) {
      const failure = phases.failure();
      sendFailure(res, error, failure.phase, failure.diagnostic);
    }
  });

  router.post('/admission/:sessionId/close', async (req, res) => {
    const phases = createPhaseTracker('admission-close-origin-validation');
    try {
      requireOrigin(req);
      phases.enter('admission-close-request-validation');
      const parsed = sessionIdSchema.safeParse(req.params.sessionId);
      if (!parsed.success) throw new FoundationError('VOICE_SESSION_ID_INVALID');
      phases.enter('admission-close-session-resolution');
      const principal = await owner(req);
      phases.enter('admission-close-binding-read');
      const binding = await options.admissions.get(principal, parsed.data);
      phases.enter('admission-close-engine-configuration');
      const engine = await options.credentials.client(principal.tenantId);
      const closed = await closeAdmission(principal, parsed.data, engine, phases.enter);
      res.json({ ...closed, context_ref: binding.conversationId });
    } catch (error) {
      const failure = phases.failure();
      sendFailure(res, error, failure.phase, failure.diagnostic);
    }
  });

  return router;
}
