import { z } from 'zod';
import multer from 'multer';
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import type { WhatsAppOperationAccess } from './operation';
import type { WhatsAppSendHttpOptions } from './sendHttp';
import type { WhatsAppUploads } from './uploads';
import type { WhatsAppBinding } from './types';
import { WHATSAPP_UPLOAD_MAX_BYTES, whatsappUploadFilename } from './uploadSecurity';
import { FoundationError } from '../foundation/types';
import { sameOperationAccess } from './operation';

export interface WhatsAppUploadHttpOptions
  extends Omit<WhatsAppSendHttpOptions, 'provider' | 'assertReady' | 'uploads'> {
  uploads: WhatsAppUploads;
}

function statusFor(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (code === 'ORIGIN_REJECTED') return 403;
  if (
    ['WHATSAPP_ACCOUNT_NOT_FOUND', 'WHATSAPP_CHAT_NOT_FOUND', 'WHATSAPP_UPLOAD_NOT_FOUND'].includes(
      code,
    )
  )
    return 404;
  if (code === 'WHATSAPP_UPLOAD_BOUND') return 409;
  if (code === 'WHATSAPP_UPLOAD_TOO_LARGE') return 413;
  if (['WHATSAPP_UPLOAD_CONFIG_INVALID', 'WHATSAPP_UPLOAD_ROOT_UNSAFE'].includes(code)) return 503;
  if (
    [
      'WHATSAPP_UPLOAD_REQUEST_FAILED',
      'WHATSAPP_UPLOAD_LEDGER_FAILED',
      'WHATSAPP_UPLOAD_CLEANUP_FAILED',
    ].includes(code)
  )
    return 500;
  return 400;
}

export function createWhatsAppUploadRouter(options: WhatsAppUploadHttpOptions): Router {
  const router = Router();
  const slots = new WeakMap<Request, string>();
  const storage: multer.StorageEngine = {
    _handleFile(req, file, callback) {
      const id = slots.get(req);
      if (!id) {
        callback(new FoundationError('WHATSAPP_UPLOAD_AUTHORIZATION_FAILED'));
        return;
      }
      try {
        // A fixed ASCII wire name avoids Multer's latin1 filename-header decoding.
        if (file.originalname !== 'payload')
          throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
      } catch (error) {
        callback(
          error instanceof Error ? error : new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID'),
        );
        return;
      }
      options.uploads.receive(id, file.stream).then(
        (size) => callback(null, { size }),
        () => callback(new FoundationError('WHATSAPP_UPLOAD_TRANSFER_FAILED')),
      );
    },
    // Request rollback below owns deletion, including authorization failures after parsing.
    _removeFile(_req, _file, callback) {
      callback(null);
    },
  };
  const parse = multer({
    storage,
    preservePath: true,
    limits: {
      fileSize: WHATSAPP_UPLOAD_MAX_BYTES,
      files: 1,
      fields: 2,
      parts: 4,
      fieldSize: 2048,
      fieldNameSize: 32,
      headerPairs: 50,
    },
  }).single('file');
  const multipart = (req: Request, res: Response) =>
    new Promise<void>((resolve, reject) => {
      parse(req, res, (error: unknown) => (error ? reject(error) : resolve()));
    });
  let initialized: Promise<void> | undefined;
  const initialize = async () => {
    if (!initialized)
      initialized = options.uploads.bootstrap().catch((error) => {
        initialized = undefined;
        throw error;
      });
    await initialized;
  };
  const account = async (req: Request) => {
    if (req.get('origin') !== options.publicOrigin) throw new FoundationError('ORIGIN_REJECTED');
    const owner = await options.context(req);
    if (!z.string().uuid().safeParse(req.params.accountId).success)
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const operation = options.resolveOperation
      ? await options.resolveOperation(owner, req.params.accountId, true)
      : { binding: await options.resolveBinding(owner, req.params.accountId) };
    const { binding, access } = operation;
    if (
      binding.tenantId !== owner.tenantId ||
      (access
        ? access.actor.tenantId !== owner.tenantId || access.actor.riverUserId !== owner.riverUserId
        : binding.riverUserId !== owner.riverUserId) ||
      binding.accountId !== req.params.accountId
    )
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const authorize = async (client: PoolClient) => {
      if (req.get('origin') !== options.publicOrigin) throw new FoundationError('ORIGIN_REJECTED');
      const current = await options.context(req, client);
      if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
        throw new FoundationError('SESSION_INVALID');
      const activeOperation = options.resolveOperation
        ? await options.resolveOperation(current, binding.accountId, true, client)
        : { binding: await options.resolveBinding(current, binding.accountId, client) };
      const active = activeOperation.binding;
      if (
        active.accountId !== binding.accountId ||
        active.tenantId !== binding.tenantId ||
        active.riverUserId !== binding.riverUserId ||
        active.storePath !== binding.storePath ||
        !sameOperationAccess(access, activeOperation.access)
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      await access?.assertAccount(client);
      await options.authorizeWrite(req, owner, client);
    };
    await initialize();
    await options.uploads.authorize(binding, authorize);
    return { binding, authorize, access };
  };
  const fail = (res: Response, error: unknown) => {
    let code = 'WHATSAPP_UPLOAD_REQUEST_FAILED';
    if (error instanceof FoundationError) code = error.code;
    if (error instanceof multer.MulterError)
      code =
        error.code === 'LIMIT_FILE_SIZE'
          ? 'WHATSAPP_UPLOAD_TOO_LARGE'
          : 'WHATSAPP_UPLOAD_INPUT_INVALID';
    options.reportFailure(code);
    if (!res.destroyed)
      res.status(statusFor(code)).json({ success: false, error_code: code, write_allowed: false });
  };
  router.use(options.requireAuth);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.post('/accounts/:accountId/uploads', async (req, res) => {
    let rollback:
      | { binding: WhatsAppBinding; id: string; access?: WhatsAppOperationAccess }
      | undefined;
    try {
      const { binding, authorize, access } = await account(req);
      await options.uploads.cleanupExpired(binding, authorize, access);
      const id = await options.uploads.begin(binding, authorize, access);
      rollback = { binding, id, access };
      slots.set(req, id);
      await multipart(req, res);
      const fields = z
        .object({
          chatId: z.string().min(1).max(256),
          filenameUTF8: z.string().min(1).max(1532),
        })
        .strict()
        .safeParse(req.body);
      if (!fields.success || !req.file || req.aborted)
        throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
      let filename: unknown;
      try {
        filename = JSON.parse(fields.data.filenameUTF8);
      } catch {
        throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
      }
      if (typeof filename !== 'string') throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
      const name = whatsappUploadFilename(filename);
      const receipt = await options.uploads.finish(
        binding,
        id,
        fields.data.chatId,
        name,
        authorize,
        access,
      );
      rollback = undefined;
      res.json(receipt);
    } catch (error) {
      if (rollback) {
        try {
          // The server-created receiving slot may be rolled back even when its owner's session expires.
          await options.uploads.cancel(
            rollback.binding,
            rollback.id,
            async () => {},
            true,
            rollback.access,
          );
        } catch {
          fail(res, new FoundationError('WHATSAPP_UPLOAD_CLEANUP_FAILED'));
          return;
        }
      }
      fail(res, error);
    } finally {
      slots.delete(req);
    }
  });
  router.delete('/accounts/:accountId/uploads/:uploadId', async (req, res) => {
    try {
      const { binding, authorize, access } = await account(req);
      await options.uploads.cancel(binding, req.params.uploadId, authorize, false, access);
      res.status(204).end();
    } catch (error) {
      fail(res, error);
    }
  });
  return router;
}
