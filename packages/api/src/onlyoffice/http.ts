import { z } from 'zod';
import { Router } from 'express';
import { createHash } from 'crypto';
import type {
  CreateOnlyOfficeSessionInput,
  OnlyOfficeEditedCopyRecord,
  OnlyOfficeSaveReceiptInput,
  OnlyOfficeSessionScope,
} from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { ServerRequest } from '~/types';
import {
  resolveOnlyOfficeJwtSecret,
  verifyOnlyOfficeCallbackToken,
  verifyOnlyOfficeDownloadToken,
} from './jwt';
import { createOnlyOfficeEditorConfig } from './editor';

/** Plain service contract: keep Mongoose document types behind data-schemas. */
export interface OnlyOfficeSessionRecord {
  sessionId: string;
  documentKey: string;
  userId: string;
  tenantId?: string;
  accessScopeId: string;
  conversationId: string;
  sourceFileId: string;
  sourceUpdatedAt: Date;
  sourceBytes: number;
  sourceFilename: string;
  mode?: 'view' | 'edit';
  expiresAt: Date;
  state: 'open' | 'saved' | 'revoked';
  resultFileId?: string;
}

export interface OnlyOfficeHttpOptions {
  requireAuth: RequestHandler;
  createSession: (input: CreateOnlyOfficeSessionInput) => Promise<OnlyOfficeSessionRecord>;
  getActiveSession: (
    sessionId: string,
    documentKey: string,
  ) => Promise<OnlyOfficeSessionRecord | null>;
  getSession: (sessionId: string, documentKey: string) => Promise<OnlyOfficeSessionRecord | null>;
  getScopedSession: (scope: OnlyOfficeSessionScope) => Promise<OnlyOfficeSessionRecord | null>;
  hasSaveReceipt: (scope: OnlyOfficeSessionScope, receiptId: string) => Promise<boolean>;
  recordSaveReceipt: (input: OnlyOfficeSaveReceiptInput) => Promise<boolean>;
  getEditedCopies: (scope: {
    sourceFileId: string;
    conversationId: string;
    userId: string;
    tenantId?: string;
  }) => Promise<OnlyOfficeEditedCopyRecord[]>;
  readSource: (request: Request, session: OnlyOfficeSessionRecord) => Promise<Buffer>;
  fetchEditedFile: (
    url: string,
    maxBytes: number,
    documentServerUrl: string,
    documentServerInternalUrl?: string,
  ) => Promise<Buffer>;
  saveEditedCopy: (
    request: Request,
    session: OnlyOfficeSessionRecord,
    buffer: Buffer,
    complete: boolean,
  ) => Promise<{ fileId: string }>;
  readSecret?: (enabled: boolean) => string | null;
}

const createSessionBody = z
  .object({
    fileId: z.string().min(1).max(256),
    conversationId: z.string().min(1).max(256),
    mode: z.enum(['view', 'edit']).default('edit'),
  })
  .strict();

const callbackBody = z
  .object({
    key: z.string().min(1).max(256),
    status: z.number().int(),
    url: z.string().url().optional(),
    token: z.string().min(1).max(16_384),
  })
  .passthrough();

const OFFICE_MIME_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

interface ResolvedOnlyOfficeConfig {
  enabled: true;
  documentServerUrl: string;
  documentServerInternalUrl?: string;
  riverChatUrl: string;
  maxFileBytes: number;
  sessionTtlSeconds: number;
}

function readConfig(request: ServerRequest): ResolvedOnlyOfficeConfig | null {
  const config = request.config?.onlyOffice;
  if (!config?.enabled || !config.documentServerUrl || !config.riverChatUrl) return null;
  return {
    enabled: true,
    documentServerUrl: config.documentServerUrl,
    ...(config.documentServerInternalUrl
      ? { documentServerInternalUrl: config.documentServerInternalUrl }
      : {}),
    riverChatUrl: config.riverChatUrl,
    maxFileBytes: config.maxFileBytes ?? 52_428_800,
    sessionTtlSeconds: config.sessionTtlSeconds ?? 900,
  };
}

function readUserScope(request: ServerRequest): OnlyOfficeSessionScope | null {
  const userId = request.user?.id;
  if (!userId) return null;
  const tenantId = request.user?.tenantId?.toString();
  return {
    sessionId: '',
    userId,
    ...(tenantId ? { tenantId } : {}),
    accessScopeId: tenantId ?? userId,
  };
}

function readBearerToken(request: Request): string | null {
  const authorization = request.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  return authorization.slice('Bearer '.length).trim() || null;
}

function sessionScope(session: OnlyOfficeSessionRecord): OnlyOfficeSessionScope {
  return {
    sessionId: session.sessionId,
    userId: session.userId,
    ...(session.tenantId ? { tenantId: session.tenantId } : {}),
    accessScopeId: session.accessScopeId,
  };
}

function isOfficeBuffer(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

function safeDocumentOrigin(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('ONLYOFFICE_DOCUMENT_SERVER_URL_INVALID');
  }
  return url.origin;
}

function httpError(res: Parameters<RequestHandler>[1], status: number, errorCode: string): void {
  res.status(status).json({ error_code: errorCode });
}

/** Authenticated session creation plus short-lived Document Server fetch/callback routes. */
export function createOnlyOfficeRouter(options: OnlyOfficeHttpOptions): ReturnType<typeof Router> {
  const router = Router();

  router.get(
    '/files/:sourceFileId/edited-copies',
    options.requireAuth,
    async (request, response) => {
      const req = request as ServerRequest;
      const params = request as Request<{ sourceFileId: string }>;
      const scope = readUserScope(req);
      const sourceFileId = params.params.sourceFileId;
      const query = z.object({ conversationId: z.string().min(1).max(256) }).safeParse(req.query);
      if (!scope || !sourceFileId || sourceFileId.length > 256 || !query.success) {
        httpError(response, 400, 'ONLYOFFICE_EDITED_COPIES_REQUEST_INVALID');
        return;
      }
      try {
        const files = await options.getEditedCopies({
          sourceFileId,
          conversationId: query.data.conversationId,
          userId: scope.userId,
          ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        });
        response.json({ files });
      } catch {
        httpError(response, 503, 'ONLYOFFICE_EDITED_COPIES_UNAVAILABLE');
      }
    },
  );

  router.post('/sessions', options.requireAuth, async (request, response) => {
    const req = request as ServerRequest;
    const config = readConfig(req);
    const userScope = readUserScope(req);
    const body = createSessionBody.safeParse(req.body);
    if (!config) {
      httpError(response, 503, 'ONLYOFFICE_DISABLED');
      return;
    }
    if (!userScope) {
      httpError(response, 401, 'SESSION_INVALID');
      return;
    }
    if (!body.success) {
      httpError(response, 400, 'ONLYOFFICE_SESSION_REQUEST_INVALID');
      return;
    }

    try {
      const secret = (options.readSecret ?? resolveOnlyOfficeJwtSecret)(true);
      if (!secret) {
        httpError(response, 503, 'ONLYOFFICE_NOT_CONFIGURED');
        return;
      }
      const session = await options.createSession({
        userId: userScope.userId,
        ...(userScope.tenantId ? { tenantId: userScope.tenantId } : {}),
        accessScopeId: userScope.accessScopeId,
        conversationId: body.data.conversationId,
        sourceFileId: body.data.fileId,
        mode: body.data.mode,
        maxFileBytes: config.maxFileBytes,
        ttlSeconds: config.sessionTtlSeconds,
      });
      const editorConfig = createOnlyOfficeEditorConfig({
        session,
        user: {
          id: userScope.userId,
          name: req.user?.name ?? req.user?.username ?? userScope.userId,
        },
        riverChatUrl: config.riverChatUrl,
        signingSecret: secret,
      });
      response.status(201).json({
        sessionId: session.sessionId,
        documentServerUrl: config.documentServerUrl,
        editorConfig,
      });
      return;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const statusByCode: Record<string, number> = {
        ONLYOFFICE_SOURCE_FILE_NOT_FOUND: 404,
        ONLYOFFICE_FILE_TYPE_UNSUPPORTED: 415,
        ONLYOFFICE_SOURCE_FILE_TOO_LARGE: 413,
        ONLYOFFICE_SESSION_INPUT_INVALID: 400,
      };
      const status = statusByCode[code] ?? 503;
      httpError(response, status, status === 503 ? 'ONLYOFFICE_SESSION_CREATE_FAILED' : code);
      return;
    }
  });

  router.get('/sessions/:sessionId', options.requireAuth, async (request, response) => {
    const sessionId = (request as Request<{ sessionId: string }>).params.sessionId;
    const req = request as ServerRequest;
    const userScope = readUserScope(req);
    if (!userScope) return httpError(response, 401, 'SESSION_INVALID');
    const session = await options.getScopedSession({
      ...userScope,
      sessionId,
    });
    if (!session) {
      httpError(response, 404, 'ONLYOFFICE_SESSION_NOT_FOUND');
      return;
    }
    response.json({
      state: session.state,
      ...(session.resultFileId ? { resultFileId: session.resultFileId } : {}),
      filename: session.sourceFilename,
    });
    return;
  });

  router.get('/sessions/:sessionId/document', async (request, response) => {
    const sessionId = (request as Request<{ sessionId: string }>).params.sessionId;
    const req = request as ServerRequest;
    const config = readConfig(req);
    const token = readBearerToken(request);
    const documentKey = typeof req.query.key === 'string' ? req.query.key : '';
    if (!config || !token || !documentKey) {
      httpError(response, 401, 'ONLYOFFICE_FETCH_UNAUTHORIZED');
      return;
    }
    try {
      const secret = (options.readSecret ?? resolveOnlyOfficeJwtSecret)(true);
      if (!secret) {
        httpError(response, 503, 'ONLYOFFICE_NOT_CONFIGURED');
        return;
      }
      const expectedUrl = new URL(request.originalUrl, config.riverChatUrl).toString();
      verifyOnlyOfficeDownloadToken(token, secret, expectedUrl);
    } catch {
      httpError(response, 401, 'ONLYOFFICE_FETCH_UNAUTHORIZED');
      return;
    }
    const session = await options.getActiveSession(sessionId, documentKey);
    if (!session) {
      httpError(response, 404, 'ONLYOFFICE_SESSION_NOT_FOUND');
      return;
    }
    let buffer: Buffer;
    try {
      buffer = await options.readSource(request, session);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      httpError(
        response,
        code === 'ONLYOFFICE_SOURCE_REVISION_CHANGED' ? 409 : 503,
        code === 'ONLYOFFICE_SOURCE_REVISION_CHANGED' ? code : 'ONLYOFFICE_SOURCE_UNAVAILABLE',
      );
      return;
    }
    if (buffer.length > config.maxFileBytes || buffer.length !== session.sourceBytes) {
      httpError(response, 409, 'ONLYOFFICE_SOURCE_REVISION_CHANGED');
      return;
    }
    const extension = session.sourceFilename.split('.').pop()?.toLowerCase() ?? '';
    const contentType = OFFICE_MIME_TYPES[extension];
    if (!contentType) {
      httpError(response, 415, 'ONLYOFFICE_FILE_TYPE_UNSUPPORTED');
      return;
    }
    response.set({
      'Cache-Control': 'no-store',
      'Content-Length': String(buffer.length),
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
    });
    response.status(200).send(buffer);
    return;
  });

  router.post('/sessions/:sessionId/callback', async (request, response) => {
    const sessionId = (request as Request<{ sessionId: string }>).params.sessionId;
    const req = request as ServerRequest;
    const config = readConfig(req);
    const body = callbackBody.safeParse(req.body);
    if (!config || !body.success) {
      httpError(response, 400, 'ONLYOFFICE_CALLBACK_INVALID');
      return;
    }
    try {
      const secret = (options.readSecret ?? resolveOnlyOfficeJwtSecret)(true);
      if (!secret) {
        httpError(response, 503, 'ONLYOFFICE_NOT_CONFIGURED');
        return;
      }
      const session = await options.getSession(sessionId, body.data.key);
      if (!session) {
        httpError(response, 404, 'ONLYOFFICE_SESSION_NOT_FOUND');
        return;
      }
      const claims = verifyOnlyOfficeCallbackToken(body.data.token, secret, session.documentKey);
      if (
        claims.status !== body.data.status ||
        (claims.url !== undefined && claims.url !== body.data.url)
      ) {
        httpError(response, 400, 'ONLYOFFICE_CALLBACK_INVALID');
        return;
      }
      if ([0, 1, 4].includes(claims.status)) {
        response.json({ error: 0 });
        return;
      }
      if (![2, 6].includes(claims.status) || !claims.url) {
        httpError(response, 400, 'ONLYOFFICE_CALLBACK_INVALID');
        return;
      }
      if (session.mode === 'view') {
        response.json({ error: 0 });
        return;
      }
      if (session.state !== 'open') {
        const receiptId = createHash('sha256')
          .update(`${claims.status}\n${claims.url}`)
          .digest('hex');
        if (await options.hasSaveReceipt(sessionScope(session), receiptId)) {
          response.json({ error: 0 });
          return;
        }
        httpError(response, 409, 'ONLYOFFICE_SESSION_CLOSED');
        return;
      }

      const docsOrigin = safeDocumentOrigin(config.documentServerUrl);
      if (new URL(claims.url).origin !== docsOrigin) {
        httpError(response, 400, 'ONLYOFFICE_CALLBACK_URL_INVALID');
        return;
      }
      const receiptId = createHash('sha256')
        .update(`${claims.status}\n${claims.url}`)
        .digest('hex');
      if (await options.hasSaveReceipt(sessionScope(session), receiptId)) {
        response.json({ error: 0 });
        return;
      }

      const buffer = await options.fetchEditedFile(
        claims.url,
        config.maxFileBytes,
        config.documentServerUrl,
        config.documentServerInternalUrl,
      );
      if (buffer.length === 0 || buffer.length > config.maxFileBytes || !isOfficeBuffer(buffer)) {
        httpError(response, 413, 'ONLYOFFICE_EDITED_FILE_INVALID');
        return;
      }
      const file = await options.saveEditedCopy(request, session, buffer, claims.status === 2);
      const recorded = await options.recordSaveReceipt({
        ...sessionScope(session),
        receiptId,
        resultFileId: file.fileId,
        complete: claims.status === 2,
      });
      if (!recorded) {
        httpError(response, 409, 'ONLYOFFICE_SAVE_RECEIPT_REJECTED');
        return;
      }
      response.json({ error: 0 });
    } catch {
      httpError(response, 503, 'ONLYOFFICE_CALLBACK_FAILED');
    }
  });

  return router;
}
