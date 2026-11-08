import { z } from 'zod';
import { Router } from 'express';
import { WhatsAppAccessError } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import type { WhatsAppSendProviderConfig } from './sendProvider';
import type { LeafFailureDiagnostic } from '../login/http';
import type { WhatsAppSendHttpOptions } from './sendHttp';
import type { WhatsAppConnections } from './connection';
import type { WhatsAppOwner } from './types';
import { WhatsAppMedia, WhatsAppMediaProviderError, whatsappMediaKeySchema } from './media';
import { FoundationError } from '../foundation/types';
import { sameOperationAccess } from './operation';

export interface WhatsAppMediaHttpOptions
  extends Omit<WhatsAppSendHttpOptions, 'provider' | 'assertReady'> {
  config: WhatsAppSendProviderConfig;
  authorizeCompanyAdminRead?: (request: Request, owner: WhatsAppOwner) => Promise<boolean>;
  withMediaDownload?: WhatsAppConnections['withMediaDownload'];
  reportFailure: (code: string, diagnostic?: LeafFailureDiagnostic) => void;
}

function statusFor(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (
    [
      'WHATSAPP_ACCOUNT_NOT_FOUND',
      'WHATSAPP_CHAT_NOT_FOUND',
      'WHATSAPP_MESSAGE_NOT_FOUND',
    ].includes(code)
  )
    return 404;
  if (['WHATSAPP_MEDIA_INPUT_INVALID', 'WHATSAPP_MEDIA_TYPE_UNSUPPORTED'].includes(code))
    return 400;
  if (code === 'WHATSAPP_MEDIA_RECEIVER_RUNNING') return 409;
  return 503;
}

export function createWhatsAppMediaRouter(options: WhatsAppMediaHttpOptions): Router {
  const router = Router();
  const service = new WhatsAppMedia(options.pool, options.config);
  const handle: RequestHandler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'POST' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ success: false, error_code: 'ORIGIN_REJECTED', write_allowed: false });
      return;
    }
    const controller = new AbortController();
    const abortIfDisconnected = () => {
      if (!res.writableFinished) controller.abort();
    };
    res.once('close', abortIfDisconnected);
    try {
      controller.signal.throwIfAborted();
      const owner = await options.context(req);
      const accountId = z.string().uuid().safeParse(req.params.accountId);
      if (!accountId.success) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const companyAdminRead = (await options.authorizeCompanyAdminRead?.(req, owner)) ?? false;
      // A media download only fills the local cache, so company media must use message-read scope.
      const operation = options.resolveOperation
        ? await options.resolveOperation(owner, accountId.data, false, undefined, companyAdminRead)
        : { binding: await options.resolveBinding(owner, accountId.data) };
      const { binding, access } = operation;
      if (
        binding.tenantId !== owner.tenantId ||
        (access
          ? access.actor.tenantId !== owner.tenantId ||
            access.actor.riverUserId !== owner.riverUserId
          : binding.riverUserId !== owner.riverUserId) ||
        binding.accountId !== accountId.data
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      if (
        req.method === 'POST' &&
        req.body !== undefined &&
        !z.object({}).strict().safeParse(req.body).success
      )
        throw new FoundationError('WHATSAPP_MEDIA_INPUT_INVALID');
      const key = whatsappMediaKeySchema.safeParse({
        chatId: req.params.chatId,
        messageId: req.params.messageId,
      });
      if (!key.success) throw new FoundationError('WHATSAPP_MEDIA_INPUT_INVALID');
      const authorize = async (client: PoolClient) => {
        const current = await options.context(req, client);
        if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
          throw new FoundationError('SESSION_INVALID');
        const activeCompanyAdminRead =
          (await options.authorizeCompanyAdminRead?.(req, current)) ?? false;
        const activeOperation = options.resolveOperation
          ? await options.resolveOperation(
              current,
              binding.accountId,
              false,
              client,
              activeCompanyAdminRead,
            )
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
        if (access) {
          try {
            await access.messageSender(client, key.data.chatId, key.data.messageId);
          } catch (error) {
            if (error instanceof WhatsAppAccessError && error.code === 'WHATSAPP_ACCESS_DENIED')
              throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
            throw error;
          }
        }
        if (req.method === 'POST') await options.authorizeWrite(req, owner, client);
      };
      const download = async () => {
        const retrieve = () =>
          service.retrieve(binding, key.data, authorize, true, controller.signal, !access);
        // Preserve this request's company-admin read grant through receiver coordination.
        const resolveAuthorizedBinding = async (client: PoolClient) => {
          await authorize(client);
          return binding;
        };
        // Gate before any uncached request can acquire the store lock. Cached
        // reads above never pause reception or launch a provider process.
        if (options.withMediaDownload)
          return options.withMediaDownload(binding, authorize, retrieve, resolveAuthorizedBinding);
        return retrieve();
      };
      const media = await service
        .retrieve(binding, key.data, authorize, false, controller.signal, !access)
        .catch((error) => {
          if (
            req.method !== 'POST' ||
            !(error instanceof FoundationError) ||
            error.code !== 'WHATSAPP_MEDIA_NOT_DOWNLOADED'
          )
            throw error;
          return download();
        });
      if (controller.signal.aborted) return;
      if (req.method === 'POST') {
        res.json({ available: true });
        return;
      }
      res.setHeader('Content-Type', media.mime);
      // Never execute document content in the application's origin.
      res.setHeader(
        'Content-Disposition',
        media.mime.startsWith('application/') || media.mime.startsWith('text/')
          ? 'attachment'
          : 'inline',
      );
      res.setHeader('Content-Length', String(media.bytes.length));
      res.end(media.bytes);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof FoundationError ? error.code : 'WHATSAPP_MEDIA_REQUEST_FAILED';
      if (error instanceof WhatsAppMediaProviderError)
        options.reportFailure(code, error.diagnostic);
      else options.reportFailure(code);
      res.status(statusFor(code)).json({ success: false, error_code: code, write_allowed: false });
    } finally {
      res.off('close', abortIfDisconnected);
    }
  };
  const path = '/accounts/:accountId/chats/:chatId/messages/:messageId/media';
  router.get(path, options.requireAuth, handle);
  router.post(path, options.requireAuth, handle);
  return router;
}
