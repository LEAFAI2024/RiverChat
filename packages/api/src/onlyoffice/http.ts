import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { createHash, randomUUID } from 'crypto';
import type {
  CreateOnlyOfficeSessionInput,
  OnlyOfficeFilexSaveOperationInput,
  OnlyOfficeFilexSaveOperationRecord,
  OnlyOfficeFilexSaveOperationResult,
  OnlyOfficeEditedCopyRecord,
  OnlyOfficeSaveReceiptRecord,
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
import { forceSaveReceiptId } from './forceSaveReceipt';

/** Plain service contract: keep Mongoose document types behind data-schemas. */
export interface OnlyOfficeSessionRecord {
  sessionId: string;
  documentKey: string;
  userId: string;
  tenantId?: string;
  accessScopeId: string;
  conversationId: string;
  sourceFileId: string;
  sourceKind?: 'attachment' | 'filex';
  filexTenantId?: string;
  filexProjectId?: string;
  filexResourceId?: string;
  filexPath?: string;
  leafSessionHash?: string;
  sourceSha256?: string;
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
  createFilexSession: (
    request: Request,
    input: {
      projectId: string;
      path: string;
      resourceId: string;
      conversationId?: string;
      mode: 'view' | 'edit';
      userId: string;
      tenantId?: string;
      filexTenantId: string;
      accessScopeId: string;
      ttlSeconds: number;
      maxFileBytes: number;
      leafSessionHash: string;
    },
  ) => Promise<OnlyOfficeSessionRecord>;
  createFilexSessionReference: (
    request: Request,
    input: { tenantId?: string; projectId: string; userId: string; mode: 'view' | 'edit' },
  ) => Promise<{ sessionHash: string; filexTenantId: string }>;
  authorizeFilexRead: (
    request: Request,
    scope: {
      userId: string;
      tenantId?: string;
      projectId: string;
      sessionHash: string;
      filexTenantId: string;
      mode: 'view' | 'edit';
    },
  ) => Promise<void>;
  getActiveSession: (
    sessionId: string,
    documentKey: string,
  ) => Promise<OnlyOfficeSessionRecord | null>;
  getSession: (sessionId: string, documentKey: string) => Promise<OnlyOfficeSessionRecord | null>;
  getScopedSession: (scope: OnlyOfficeSessionScope) => Promise<OnlyOfficeSessionRecord | null>;
  hasSaveReceipt: (scope: OnlyOfficeSessionScope, receiptId: string) => Promise<boolean>;
  getSaveReceipt: (
    scope: OnlyOfficeSessionScope,
    receiptId: string,
  ) => Promise<OnlyOfficeSaveReceiptRecord | null>;
  recordSaveReceipt: (input: OnlyOfficeSaveReceiptInput) => Promise<boolean>;
  beginFilexSaveOperation: (
    input: OnlyOfficeFilexSaveOperationInput,
  ) => Promise<OnlyOfficeFilexSaveOperationResult>;
  getPendingFilexSaveOperation: (
    scope: OnlyOfficeSessionScope,
  ) => Promise<OnlyOfficeFilexSaveOperationRecord | null>;
  acknowledgeFilexSaveOperation: (
    scope: OnlyOfficeSessionScope,
    operationId: string,
  ) => Promise<boolean>;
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

const createSessionBody = z.discriminatedUnion('sourceKind', [
  z
    .object({
      sourceKind: z.literal('attachment'),
      fileId: z.string().min(1).max(256),
      conversationId: z.string().min(1).max(256),
      mode: z.enum(['view', 'edit']).default('edit'),
    })
    .strict(),
  z
    .object({
      sourceKind: z.literal('filex'),
      projectId: z.string().regex(/^[1-9]\d{0,15}$/),
      path: z.string().min(1).max(2048),
      resourceId: z.string().min(1).max(256),
      conversationId: z.string().min(1).max(256).optional(),
      mode: z.enum(['view', 'edit']).default('view'),
    })
    .strict(),
]);

export function resolveFilexConversationId(
  conversationId: string | undefined,
  projectId: string,
): string {
  return conversationId ?? `filex-${projectId}`;
}

const callbackBody = z
  .object({
    key: z.string().min(1).max(256),
    status: z.number().int(),
    url: z.string().url().optional(),
    token: z.string().min(1).max(16_384),
  })
  .passthrough();

const filexSaveOperationBody = z
  .object({
    operationId: z.string().uuid(),
    resultFileId: z.string().min(1).max(256),
    destinationPath: z.string().min(1).max(2048),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().positive().safe(),
  })
  .strict();

const OFFICE_MIME_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
};

interface ResolvedOnlyOfficeConfig {
  enabled: true;
  documentServerUrl: string;
  documentServerInternalUrl?: string;
  riverChatUrl: string;
  browserRiverChatUrl: string;
  maxFileBytes: number;
  sessionTtlSeconds: number;
}

function readConfig(request: ServerRequest): ResolvedOnlyOfficeConfig | null {
  const config = request.config?.onlyOffice;
  if (
    !config?.enabled ||
    !config.documentServerUrl ||
    !config.riverChatUrl ||
    !config.browserRiverChatUrl
  )
    return null;
  return {
    enabled: true,
    documentServerUrl: config.documentServerUrl,
    ...(config.documentServerInternalUrl
      ? { documentServerInternalUrl: config.documentServerInternalUrl }
      : {}),
    riverChatUrl: config.riverChatUrl,
    browserRiverChatUrl: config.browserRiverChatUrl,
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

function isEditedFileBuffer(buffer: Buffer, extension: string): boolean {
  if (extension === 'csv') return !buffer.includes(0);
  return isOfficeBuffer(buffer);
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

  async function authorizeFilexSession(request: Request, session: OnlyOfficeSessionRecord) {
    if (session.sourceKind !== 'filex') return;
    if (!session.filexTenantId || !session.filexProjectId || !session.leafSessionHash) {
      throw new Error('FILEX_ACCESS_DENIED');
    }
    await options.authorizeFilexRead(request, {
      userId: session.userId,
      ...(session.tenantId ? { tenantId: session.tenantId } : {}),
      projectId: session.filexProjectId,
      sessionHash: session.leafSessionHash,
      filexTenantId: session.filexTenantId,
      mode: session.mode ?? 'view',
    });
  }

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
      let session: OnlyOfficeSessionRecord;
      if (body.data.sourceKind === 'filex') {
        const filex = body.data;
        if (/\.pdf$/i.test(filex.path) && filex.mode !== 'view') {
          return httpError(response, 415, 'ONLYOFFICE_FILE_TYPE_UNSUPPORTED');
        }
        const filexReference = await options.createFilexSessionReference(request, {
          ...(userScope.tenantId ? { tenantId: userScope.tenantId } : {}),
          projectId: filex.projectId,
          userId: userScope.userId,
          mode: filex.mode,
        });
        session = await options.createFilexSession(request, {
          projectId: filex.projectId,
          path: filex.path,
          resourceId: filex.resourceId,
          ...(filex.conversationId ? { conversationId: filex.conversationId } : {}),
          mode: filex.mode,
          userId: userScope.userId,
          ...(userScope.tenantId ? { tenantId: userScope.tenantId } : {}),
          filexTenantId: filexReference.filexTenantId,
          accessScopeId: userScope.accessScopeId,
          maxFileBytes: config.maxFileBytes,
          ttlSeconds: config.sessionTtlSeconds,
          leafSessionHash: filexReference.sessionHash,
        });
      } else {
        const attachment = body.data;
        session = await options.createSession({
          userId: userScope.userId,
          ...(userScope.tenantId ? { tenantId: userScope.tenantId } : {}),
          accessScopeId: userScope.accessScopeId,
          conversationId: attachment.conversationId,
          sourceFileId: attachment.fileId,
          mode: attachment.mode,
          maxFileBytes: config.maxFileBytes,
          ttlSeconds: config.sessionTtlSeconds,
        });
      }
      const editorConfig = createOnlyOfficeEditorConfig({
        session,
        user: {
          id: userScope.userId,
          name: req.user?.name ?? req.user?.username ?? userScope.userId,
        },
        riverChatUrl: config.riverChatUrl,
        browserRiverChatUrl: config.browserRiverChatUrl,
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
        AUTHENTICATED_ACTOR_REQUIRED: 401,
        FILEX_ACCESS_DENIED: 403,
        FILEX_UPLOAD_DISABLED: 403,
        FILEX_IDENTITY_UNASSIGNED: 403,
        FILEX_INVALID_REQUEST: 400,
        FILEX_PATH_INVALID: 400,
        FILEX_RESOURCE_UNASSIGNED: 404,
        FILEX_RESOURCE_CHANGED: 409,
        FILEX_READ_FAILED: 502,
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

  router.post(
    '/sessions/:sessionId/filex-save-operations',
    options.requireAuth,
    async (request, response) => {
      const req = request as ServerRequest;
      const scope = readUserScope(req);
      const body = filexSaveOperationBody.safeParse(req.body);
      if (!scope) {
        httpError(response, 401, 'SESSION_INVALID');
        return;
      }
      if (!body.success) {
        httpError(response, 400, 'ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID');
        return;
      }
      try {
        const result = await options.beginFilexSaveOperation({
          ...scope,
          sessionId: request.params.sessionId,
          ...body.data,
        });
        response.json({
          operationId: result.operation.operationId,
          status: result.status,
          destinationPath: result.operation.destinationPath,
        });
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        const statusByCode: Record<string, number> = {
          ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID: 400,
          ONLYOFFICE_FILEX_SAVE_DESTINATION_INVALID: 400,
          ONLYOFFICE_FILEX_SAVE_OPERATION_UNAUTHORIZED: 403,
          ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT: 409,
          ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED: 409,
          ONLYOFFICE_FILEX_SAVE_OPERATION_LIMIT: 409,
        };
        const status = statusByCode[code] ?? 503;
        httpError(
          response,
          status,
          status === 503 ? 'ONLYOFFICE_FILEX_SAVE_OPERATION_FAILED' : code,
        );
      }
    },
  );

  router.get(
    '/sessions/:sessionId/filex-save-operations/pending',
    options.requireAuth,
    async (request, response) => {
      const scope = readUserScope(request as ServerRequest);
      if (!scope) {
        httpError(response, 401, 'SESSION_INVALID');
        return;
      }
      try {
        const operation = await options.getPendingFilexSaveOperation({
          ...scope,
          sessionId: request.params.sessionId,
        });
        if (!operation) {
          response.status(204).end();
          return;
        }
        response.json({
          operationId: operation.operationId,
          sessionId: operation.sessionId,
          resultFileId: operation.resultFileId,
          destinationPath: operation.destinationPath,
          sha256: operation.sha256,
          bytes: operation.bytes,
          status: operation.status,
        });
      } catch {
        httpError(response, 503, 'ONLYOFFICE_FILEX_SAVE_OPERATION_FAILED');
      }
    },
  );

  router.post(
    '/sessions/:sessionId/filex-save-operations/:operationId/acknowledge',
    options.requireAuth,
    async (request, response) => {
      const scope = readUserScope(request as ServerRequest);
      if (!scope) {
        httpError(response, 401, 'SESSION_INVALID');
        return;
      }
      try {
        const acknowledged = await options.acknowledgeFilexSaveOperation(
          { ...scope, sessionId: request.params.sessionId },
          request.params.operationId,
        );
        if (!acknowledged) {
          httpError(response, 409, 'ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT');
          return;
        }
        response.status(204).end();
        return;
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        const statusByCode: Record<string, number> = {
          ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID: 400,
          ONLYOFFICE_FILEX_SAVE_OPERATION_UNAUTHORIZED: 403,
          ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT: 409,
        };
        const status = statusByCode[code] ?? 503;
        httpError(
          response,
          status,
          status === 503 ? 'ONLYOFFICE_FILEX_SAVE_OPERATION_FAILED' : code,
        );
      }
    },
  );

  router.post('/sessions/:sessionId/force-save', options.requireAuth, async (request, response) => {
    const req = request as ServerRequest;
    const scope = readUserScope(req);
    const config = readConfig(req);
    if (!scope) {
      httpError(response, 401, 'SESSION_INVALID');
      return;
    }
    if (!config) {
      httpError(response, 503, 'ONLYOFFICE_NOT_CONFIGURED');
      return;
    }
    try {
      const session = await options.getScopedSession({
        ...scope,
        sessionId: request.params.sessionId,
      });
      if (!session || session.state !== 'open' || session.mode !== 'edit') {
        httpError(response, 404, 'ONLYOFFICE_SESSION_NOT_FOUND');
        return;
      }
      const secret = (options.readSecret ?? resolveOnlyOfficeJwtSecret)(true);
      if (!secret) {
        httpError(response, 503, 'ONLYOFFICE_NOT_CONFIGURED');
        return;
      }
      const requestId = randomUUID();
      const payload = { c: 'forcesave', key: session.documentKey, userdata: requestId };
      const origin = safeDocumentOrigin(
        config.documentServerInternalUrl ?? config.documentServerUrl,
      );
      const result = await fetch(new URL('/coauthoring/CommandService.ashx', origin), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          token: jwt.sign(payload, secret, { algorithm: 'HS256', expiresIn: 60 }),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!result.ok) {
        httpError(response, 503, 'ONLYOFFICE_FORCE_SAVE_FAILED');
        return;
      }
      const body: unknown = await result.json();
      const commandResult = z.object({ error: z.number().int() }).safeParse(body);
      if (commandResult.success && commandResult.data.error === 4) {
        httpError(response, 409, 'ONLYOFFICE_FORCE_SAVE_NO_CHANGES');
        return;
      }
      if (!commandResult.success || commandResult.data.error !== 0) {
        httpError(response, 503, 'ONLYOFFICE_FORCE_SAVE_FAILED');
        return;
      }
      const receiptId = forceSaveReceiptId(requestId, session.documentKey);
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const receipt = await options.getSaveReceipt(sessionScope(session), receiptId);
        if (receipt) {
          response.json({ saved: true, resultFileId: receipt.resultFileId });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      httpError(response, 504, 'ONLYOFFICE_FORCE_SAVE_TIMEOUT');
    } catch {
      httpError(response, 503, 'ONLYOFFICE_FORCE_SAVE_FAILED');
    }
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
      await authorizeFilexSession(request, session);
      buffer = await options.readSource(request, session);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'ONLYOFFICE_SOURCE_REVISION_CHANGED') {
        httpError(response, 409, code);
        return;
      }
      if (code === 'FILEX_ACCESS_DENIED' || code === 'SESSION_INVALID') {
        httpError(response, 403, 'ONLYOFFICE_SOURCE_ACCESS_DENIED');
        return;
      }
      httpError(response, 503, 'ONLYOFFICE_SOURCE_UNAVAILABLE');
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
      const receiptId =
        claims.status === 6 && claims.userdata
          ? forceSaveReceiptId(claims.userdata, session.documentKey)
          : createHash('sha256').update(`${claims.status}\n${claims.url}`).digest('hex');
      if (session.state !== 'open') {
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
      if (await options.hasSaveReceipt(sessionScope(session), receiptId)) {
        response.json({ error: 0 });
        return;
      }

      await authorizeFilexSession(request, session);
      const buffer = await options.fetchEditedFile(
        claims.url,
        config.maxFileBytes,
        config.documentServerUrl,
        config.documentServerInternalUrl,
      );
      const extension = session.sourceFilename.split('.').pop()?.toLowerCase() ?? '';
      if (
        buffer.length === 0 ||
        buffer.length > config.maxFileBytes ||
        !isEditedFileBuffer(buffer, extension)
      ) {
        httpError(response, 413, 'ONLYOFFICE_EDITED_FILE_INVALID');
        return;
      }
      const file = await options.saveEditedCopy(request, session, buffer, claims.status === 2);
      const recorded = await options.recordSaveReceipt({
        ...sessionScope(session),
        receiptId,
        resultFileId: file.fileId,
        sha256: createHash('sha256').update(buffer).digest('hex'),
        bytes: buffer.length,
        complete: claims.status === 2,
      });
      if (!recorded) {
        httpError(response, 409, 'ONLYOFFICE_SAVE_RECEIPT_REJECTED');
        return;
      }
      response.json({ error: 0 });
    } catch (error) {
      if (
        error instanceof Error &&
        ['FILEX_ACCESS_DENIED', 'SESSION_INVALID'].includes(error.message)
      ) {
        httpError(response, 403, 'ONLYOFFICE_SOURCE_ACCESS_DENIED');
        return;
      }
      httpError(response, 503, 'ONLYOFFICE_CALLBACK_FAILED');
    }
  });

  return router;
}
