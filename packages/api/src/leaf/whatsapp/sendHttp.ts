import { z } from 'zod';
import { Router } from 'express';
import type { WhatsAppSendResult } from 'librechat-data-provider';
import type { Request, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppOperationAccess, WhatsAppResolvedOperation } from './operation';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppUploads } from './uploads';
import { whatsappApprovalInputSchema, whatsappSendInputSchema } from './sendProvider';
import { WhatsAppManualSend, WhatsAppSendNotDispatchedError } from './send';
import { FoundationError } from '../foundation/types';
import { sameOperationAccess } from './operation';

export interface WhatsAppSendHttpOptions {
  pool: Pool;
  publicOrigin: string;
  requireAuth: RequestHandler;
  context: (request: Request, client?: PoolClient) => Promise<WhatsAppOwner>;
  authorizeWrite: (request: Request, owner: WhatsAppOwner, client: PoolClient) => Promise<void>;
  assertLegacySourceWritable?: (
    request: Request,
    owner: WhatsAppOwner,
    accountId: string,
    client: PoolClient,
  ) => Promise<void>;
  resolveBinding: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<WhatsAppBinding>;
  resolveOperation?: (
    owner: WhatsAppOwner,
    accountId: string,
    write: boolean,
    client?: PoolClient,
    companyAdminAuthorized?: boolean,
  ) => Promise<WhatsAppResolvedOperation>;
  assertReady: (
    binding: WhatsAppBinding,
    actor?: WhatsAppOwner,
    access?: WhatsAppOperationAccess,
  ) => Promise<void>;
  withForward?: (
    binding: WhatsAppBinding,
    authorize: (client: PoolClient) => Promise<void>,
    run: (assertReady: () => Promise<void>) => Promise<WhatsAppSendResult>,
  ) => Promise<WhatsAppSendResult>;
  withDelete?: (
    binding: WhatsAppBinding,
    authorize: (client: PoolClient) => Promise<void>,
    run: (assertReady: () => Promise<void>) => Promise<void>,
  ) => Promise<void>;
  provider: WhatsAppSendProvider;
  uploads?: WhatsAppUploads;
  /** Server composition only; these values never come from HTTP input. */
  service?: WhatsAppManualSend;
  initialize?: () => Promise<void>;
  isGovernedAiEnabled?: () => Promise<boolean>;
  reportFailure: (code: string) => void;
}

function statusFor(code: string): number {
  if (code === 'WHATSAPP_COMPANY_SEND_OPTION_UNSUPPORTED') return 400;
  if (code === 'WHATSAPP_NATIVE_APPROVAL_REQUIRED') return 403;
  if (code === 'SESSION_INVALID') return 401;
  if (
    [
      'WHATSAPP_ACCOUNT_NOT_FOUND',
      'WHATSAPP_CHAT_NOT_FOUND',
      'WHATSAPP_SEND_NOT_FOUND',
      'WHATSAPP_APPROVAL_NOT_FOUND',
      'WHATSAPP_APPROVAL_SOURCE_NOT_FOUND',
      'WHATSAPP_UPLOAD_NOT_FOUND',
      'WHATSAPP_FORWARD_NOT_FOUND',
    ].includes(code)
  )
    return 404;
  if (['WHATSAPP_ACCOUNT_QUARANTINED', 'WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY'].includes(code))
    return 423;
  if (
    [
      'WHATSAPP_SEND_UNCERTAIN',
      'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
      'WHATSAPP_FAILED_RETRY_UNAVAILABLE',
      'WHATSAPP_SEND_IN_PROGRESS',
      'WHATSAPP_SEND_REJECTED',
      'WHATSAPP_SEND_IDEMPOTENCY_CONFLICT',
      'WHATSAPP_SEND_APPROVED_REPLY_ALREADY_CLAIMED',
      'WHATSAPP_APPROVAL_ALREADY_EXISTS',
      'WHATSAPP_SEND_NOT_CONNECTED',
      'WHATSAPP_CONNECTION_STOPPED',
      'WHATSAPP_CONNECTION_NOT_READY',
      'WHATSAPP_CONNECTION_RUNNING',
      'WHATSAPP_MEDIA_RECEIVER_RUNNING',
      'WHATSAPP_UPLOAD_CHANGED',
      'WHATSAPP_FORWARD_SOURCE_CHANGED',
    ].includes(code)
  )
    return 409;
  if (code === 'WHATSAPP_VOICE_CONVERSION_TIMEOUT') return 504;
  if (
    [
      'WHATSAPP_SEND_REQUEST_FAILED',
      'WHATSAPP_SEND_LEDGER_FAILED',
      'WHATSAPP_VOICE_CONVERSION_FAILED',
      'WHATSAPP_VOICE_CLEANUP_FAILED',
    ].includes(code)
  )
    return 500;
  if (
    [
      'WHATSAPP_SEND_PIN_INVALID',
      'WHATSAPP_SEND_CONFIG_INVALID',
      'WHATSAPP_UPLOAD_CONFIG_INVALID',
      'WHATSAPP_UPLOAD_ROOT_UNSAFE',
      'WHATSAPP_VOICE_ENCODER_NOT_CONFIGURED',
      'WHATSAPP_VOICE_ENCODER_CONFIG_INVALID',
      'WHATSAPP_VOICE_ENCODER_PIN_INVALID',
      'WHATSAPP_FORWARD_OPERATION_NOT_CONFIGURED',
      'WHATSAPP_APPROVAL_SOURCE_UNAVAILABLE',
    ].includes(code)
  )
    return 503;
  return 400;
}

export function createWhatsAppSendRouter(options: WhatsAppSendHttpOptions): Router {
  const router = Router();
  const service =
    options.service ?? new WhatsAppManualSend(options.pool, options.provider, options.uploads);
  let ready: Promise<void> | undefined;
  const initialize = async () => {
    if (options.initialize) return options.initialize();
    if (!ready)
      ready = service.bootstrap().catch((error) => {
        ready = undefined;
        throw error;
      });
    await ready;
  };
  router.use(options.requireAuth);
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({
        success: false,
        error_code: 'ORIGIN_REJECTED',
        write_allowed: false,
        retry_allowed: true,
      });
      return;
    }
    next();
  });
  const handle =
    (run: (req: Request) => Promise<object>): RequestHandler =>
    async (req, res) => {
      try {
        res.json(await run(req));
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'WHATSAPP_SEND_REQUEST_FAILED';
        options.reportFailure(code);
        res.status(statusFor(code)).json({
          success: false,
          error_code: code,
          write_allowed: false,
          ...(code === 'WHATSAPP_FAILED_RETRY_UNAVAILABLE' &&
          error instanceof WhatsAppSendNotDispatchedError
            ? { not_dispatched: true }
            : {}),
          ...(code === 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN' &&
          req.query.sendRecovery === 'prior-request-id-v1' &&
          error instanceof WhatsAppSendNotDispatchedError &&
          error.priorClientRequestId
            ? { client_request_id: error.priorClientRequestId }
            : {}),
          ...(error instanceof WhatsAppSendNotDispatchedError &&
          code !== 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN' &&
          code !== 'WHATSAPP_FAILED_RETRY_UNAVAILABLE'
            ? { retry_allowed: true }
            : {}),
          manual_review_required:
            code === 'WHATSAPP_SEND_UNCERTAIN' || code === 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
        });
      }
    };
  const account = async (req: Request, bootstrap = true) => {
    const owner = await options.context(req);
    if (!z.string().uuid().safeParse(req.params.accountId).success)
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const resolved: WhatsAppResolvedOperation = options.resolveOperation
      ? await options.resolveOperation(owner, req.params.accountId, req.method !== 'GET')
      : { binding: await options.resolveBinding(owner, req.params.accountId) };
    const { binding, access } = resolved;
    if (
      binding.tenantId !== owner.tenantId ||
      (access
        ? access.actor.tenantId !== owner.tenantId || access.actor.riverUserId !== owner.riverUserId
        : binding.riverUserId !== owner.riverUserId) ||
      binding.accountId !== req.params.accountId
    )
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const authorize = async (client: PoolClient) => {
      const current = await options.context(req, client);
      if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
        throw new FoundationError('SESSION_INVALID');
      const activeOperation: WhatsAppResolvedOperation = options.resolveOperation
        ? await options.resolveOperation(current, binding.accountId, req.method !== 'GET', client)
        : { binding: await options.resolveBinding(current, binding.accountId, client) };
      const active = activeOperation.binding;
      if (
        active.tenantId !== binding.tenantId ||
        active.riverUserId !== binding.riverUserId ||
        active.accountId !== binding.accountId ||
        active.storePath !== binding.storePath ||
        !sameOperationAccess(access, activeOperation.access)
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      await access?.assertAccount(client);
      if (req.method !== 'GET') await options.authorizeWrite(req, owner, client);
      if (req.method !== 'GET')
        await options.assertLegacySourceWritable?.(req, owner, binding.accountId, client);
    };
    if (bootstrap) await initialize();
    return { binding, authorize, access, actor: owner };
  };
  router.get(
    '/approved-replies',
    handle(async (req) => {
      const parsed = z
        .object({
          conversationId: whatsappApprovalInputSchema.shape.conversationId.optional(),
          cursor: z.string().min(1).max(256).optional(),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new FoundationError('WHATSAPP_APPROVAL_INPUT_INVALID');
      const owner = await options.context(req);
      await initialize();
      const authorize = async (client: PoolClient) => {
        const current = await options.context(req, client);
        if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
          throw new FoundationError('SESSION_INVALID');
      };
      return service.approvalHistory(
        owner,
        parsed.data.conversationId,
        parsed.data.cursor,
        authorize,
      );
    }),
  );
  router.post(
    '/accounts/:accountId/approved-replies',
    handle(async (req) => {
      if ((await options.isGovernedAiEnabled?.()) === true)
        throw new FoundationError('WHATSAPP_NATIVE_APPROVAL_REQUIRED');
      const parsed = whatsappApprovalInputSchema.safeParse(req.body);
      if (!parsed.success) throw new FoundationError('WHATSAPP_APPROVAL_INPUT_INVALID');
      const { binding, authorize, access } = await account(req);
      if (access) throw new FoundationError('WHATSAPP_NATIVE_APPROVAL_REQUIRED');
      return service.registerApproval(binding, parsed.data, authorize);
    }),
  );
  router.get(
    '/accounts/:accountId/approved-replies',
    handle(async (req) => {
      const parsed = whatsappApprovalInputSchema
        .pick({
          conversationId: true,
          assistantMessageId: true,
        })
        .safeParse(req.query);
      if (!parsed.success) throw new FoundationError('WHATSAPP_APPROVAL_INPUT_INVALID');
      const { binding, authorize, access } = await account(req);
      if (access) throw new FoundationError('WHATSAPP_APPROVAL_NOT_FOUND');
      return service.approval(binding, parsed.data, authorize);
    }),
  );
  router.get(
    '/accounts/:accountId/forward-preview',
    handle(async (req) => {
      const parsed = z
        .object({
          chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/),
          messageId: z
            .string()
            .min(1)
            .max(256)
            .refine(
              (value) =>
                value === value.trim() &&
                Array.from(value).every(
                  (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
                ),
            ),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
      const { binding, authorize, access } = await account(req, false);
      if (access) throw new FoundationError('WHATSAPP_COMPANY_SEND_OPTION_UNSUPPORTED');
      return service.preview(binding, parsed.data, authorize);
    }),
  );
  router.post(
    '/accounts/:accountId/delete-message',
    handle(async (req) => {
      const parsed = z
        .object({
          chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/),
          messageId: z
            .string()
            .min(1)
            .max(256)
            .refine(
              (value) =>
                value === value.trim() &&
                Array.from(value).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
            ),
        })
        .strict()
        .safeParse(req.body);
      if (!parsed.success) throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
      const { binding, authorize, access } = await account(req, false);
      if (access || binding.companyLine)
        throw new FoundationError('WHATSAPP_COMPANY_SEND_OPTION_UNSUPPORTED');
      if (!options.withDelete || !options.provider.deleteForEveryone)
        throw new FoundationError('WHATSAPP_FORWARD_OPERATION_NOT_CONFIGURED');
      const remove = options.provider.deleteForEveryone;
      await options.withDelete(binding, authorize, (assertReady) =>
        remove(binding, parsed.data.chatId, parsed.data.messageId, assertReady),
      );
      return { success: true };
    }),
  );
  router.post(
    '/accounts/:accountId/send',
    handle(async (req) => {
      const parsed = whatsappSendInputSchema.safeParse(req.body);
      if (!parsed.success) throw new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_INPUT_INVALID');
      if (parsed.data.approvedReply && (await options.isGovernedAiEnabled?.()) === true)
        throw new FoundationError('WHATSAPP_NATIVE_APPROVAL_REQUIRED');
      const { binding, authorize, access, actor } = await account(req);
      if (access && parsed.data.forward)
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_COMPANY_SEND_OPTION_UNSUPPORTED');
      if (parsed.data.forward) {
        if (!options.withForward)
          throw new WhatsAppSendNotDispatchedError('WHATSAPP_FORWARD_OPERATION_NOT_CONFIGURED');
        const replay = await service.replay(binding, parsed.data, authorize);
        if (replay) return replay;
        return options.withForward(binding, authorize, (assertReady) =>
          service.send(binding, parsed.data, authorize, assertReady),
        );
      }
      return service.send(
        binding,
        parsed.data,
        authorize,
        (current) => options.assertReady(current, actor, access),
        undefined,
        access,
      );
    }),
  );
  router.get(
    '/accounts/:accountId/failed-sends',
    handle(async (req) => {
      const parsed = z
        .object({
          chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/),
          cursor: z.string().uuid().optional(),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
      const { binding, authorize, access } = await account(req);
      return service.failedSends(
        binding,
        parsed.data.chatId,
        authorize,
        access,
        parsed.data.cursor,
      );
    }),
  );
  router.delete(
    '/accounts/:accountId/failed-sends/:clientRequestId',
    handle(async (req) => {
      const parsed = z
        .object({ chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/) })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
      const { binding, authorize, access } = await account(req);
      return service.dismissFailedSend(
        binding,
        parsed.data.chatId,
        req.params.clientRequestId,
        authorize,
        access,
      );
    }),
  );
  router.get(
    '/accounts/:accountId/sends/:clientRequestId',
    handle(async (req) => {
      const { binding, authorize, access } = await account(req);
      return service.status(binding, req.params.clientRequestId, authorize, access);
    }),
  );
  return router;
}
