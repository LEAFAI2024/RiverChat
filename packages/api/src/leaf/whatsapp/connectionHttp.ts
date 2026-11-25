import { createHmac } from 'node:crypto';

import { z } from 'zod';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import type { WhatsAppConnections } from './connection';
import type { WhatsAppOwner } from './types';
import { connectionCreateSchema } from './connectionRegistry';
import { FoundationError } from '../foundation/types';

export interface WhatsAppConnectionHttpOptions {
  connections: WhatsAppConnections;
  allowPersonalAccountCreation: boolean;
  publicOrigin: string;
  requireAuth: RequestHandler;
  context: (request: Request, client?: PoolClient) => Promise<WhatsAppOwner>;
  authorizeWrite: (request: Request, owner: WhatsAppOwner, client: PoolClient) => Promise<void>;
  isCompanyAccount?: (owner: WhatsAppOwner, accountId: string) => Promise<boolean>;
  isPrivateAccount?: (owner: WhatsAppOwner, accountId: string) => Promise<boolean>;
  canPairCompanyAccount?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<boolean>;
  canPairPrivateAccount?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<boolean>;
  reportFailure: (code: string) => void;
  reportWhatsAppStatus?: (event: WhatsAppStatusDiagnostic) => void;
}

export interface WhatsAppStatusDiagnostic {
  source: 'server_state' | 'client_observation' | 'server_lifecycle';
  surface: 'connection' | 'features';
  recordedAt: string;
  observedAt: string;
  accountRef?: string;
  status: string;
  verifiedConnected?: boolean;
  desiredRunning?: boolean;
  errorCode?: string;
  failureClass?: 'network' | 'http' | 'invalid_response' | 'client' | 'server';
  httpStatus?: number;
  observationId?: string;
  instance?: string;
  pid?: number;
}

const statusObservationSchema = z
  .object({
    observationId: z.string().uuid(),
    surface: z.enum(['connection', 'features']),
    status: z.enum(['unavailable', 'recovered']),
    failureClass: z.enum(['network', 'http', 'invalid_response', 'client']).optional(),
    observedAt: z.string().datetime({ offset: true }),
    accountId: z.string().min(1).max(256).optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    errorCode: z
      .string()
      .regex(/^[A-Z0-9_]{1,64}$/)
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.status === 'unavailable' && value.failureClass !== undefined) ||
      (value.status === 'recovered' && value.failureClass === undefined),
    'WhatsApp status observation result is invalid',
  )
  .refine(
    (value) =>
      (value.surface === 'connection' && !!value.accountId) ||
      (value.surface === 'features' && value.accountId === undefined),
    'WhatsApp status observation scope is invalid',
  );

function whatsappAccountRef(owner: WhatsAppOwner, accountId: string): string | undefined {
  const secret = process.env.JWT_SECRET;
  if (!secret) return undefined;
  return createHmac('sha256', secret)
    .update(`${owner.tenantId}\u0000${owner.riverUserId}\u0000${accountId}`)
    .digest('hex')
    .slice(0, 20);
}

function safeErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : undefined;
}

function errorCodeFrom(error: unknown): string | undefined {
  if (error instanceof FoundationError) return safeErrorCode(error.code);
  if (typeof error === 'object' && error !== null && 'code' in error)
    return safeErrorCode(error.code);
  return undefined;
}

function reportStatus(options: WhatsAppConnectionHttpOptions, event: WhatsAppStatusDiagnostic) {
  try {
    options.reportWhatsAppStatus?.(event);
  } catch {
    process.emitWarning(
      JSON.stringify({ event: 'whatsapp_status_reporter_failed', status: event.status }),
      { code: 'WHATSAPP_STATUS_REPORTER_FAILED' },
    );
  }
}

function statusFor(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (code === 'WHATSAPP_PERSONAL_ACCOUNT_CREATION_DISABLED') return 403;
  if (code === 'WHATSAPP_COMPANY_POLICY_ADMIN_ONLY') return 403;
  if (code === 'WHATSAPP_COMPANY_PAIRING_DENIED') return 403;
  if (code === 'WHATSAPP_ACCOUNT_NOT_FOUND') return 404;
  if (code === 'WHATSAPP_CONNECTION_RUNNING') return 409;
  if (code === 'WHATSAPP_CONNECTION_AUTH_REQUIRED') return 409;
  if (code === 'WHATSAPP_CONNECTION_PAIRING_NOT_CANCELLABLE') return 409;
  if (
    code === 'WHATSAPP_CONNECTION_INPUT_INVALID' ||
    code === 'WHATSAPP_CONNECTION_CONSENT_REQUIRED' ||
    code === 'WHATSAPP_STATUS_DIAGNOSTIC_INVALID'
  )
    return 400;
  if (code === 'WHATSAPP_STATUS_DIAGNOSTIC_RATE_LIMIT') return 429;
  return 503;
}

export function createWhatsAppConnectionRouter(options: WhatsAppConnectionHttpOptions): Router {
  const router = Router();
  const lastNonGreenState = new Map<string, string>();
  const observedClientEvents = new Set<string>();
  const observedClientEventOrder: string[] = [];
  const clientEventRates = new Map<string, { startedAt: number; count: number }>();
  router.use(options.requireAuth);
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ success: false, error_code: 'ORIGIN_REJECTED', write_allowed: false });
      return;
    }
    next();
  });
  const handle =
    (run: (req: Request, owner: WhatsAppOwner) => Promise<object>): RequestHandler =>
    async (req, res) => {
      try {
        const owner = await options.context(req);
        const result = await run(req, owner);
        const current = await options.context(req);
        if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
          throw new FoundationError('SESSION_INVALID');
        res.json(result);
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'WHATSAPP_CONNECTION_FAILED';
        options.reportFailure(code);
        res
          .status(statusFor(code))
          .json({ success: false, error_code: code, write_allowed: false });
      }
    };
  const authorize = (req: Request, owner: WhatsAppOwner) => async (client: PoolClient) => {
    const current = await options.context(req, client);
    if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
      throw new FoundationError('SESSION_INVALID');
    await options.authorizeWrite(req, owner, client);
  };
  router.post(
    '/status-observations',
    handle(async (req, owner) => {
      const parsed = statusObservationSchema.safeParse(req.body);
      if (!parsed.success) throw new FoundationError('WHATSAPP_STATUS_DIAGNOSTIC_INVALID');
      const observation = parsed.data;
      const accountRef = observation.accountId
        ? whatsappAccountRef(owner, observation.accountId)
        : undefined;
      const dedupeKey = `${owner.tenantId}:${owner.riverUserId}:${observation.observationId}`;
      if (observedClientEvents.has(dedupeKey)) return { accepted: true };
      const ownerKey = `${owner.tenantId}:${owner.riverUserId}`;
      const now = Date.now();
      const rate = clientEventRates.get(ownerKey);
      if (!rate || now - rate.startedAt >= 60_000) {
        clientEventRates.set(ownerKey, { startedAt: now, count: 0 });
      }
      if (clientEventRates.size > 5000) {
        for (const key of clientEventRates.keys()) {
          clientEventRates.delete(key);
          if (clientEventRates.size <= 4000) break;
        }
      }
      const currentRate = clientEventRates.get(ownerKey)!;
      if (currentRate.count >= 30)
        throw new FoundationError('WHATSAPP_STATUS_DIAGNOSTIC_RATE_LIMIT');
      currentRate.count += 1;
      observedClientEvents.add(dedupeKey);
      observedClientEventOrder.push(dedupeKey);
      if (observedClientEventOrder.length > 2000) {
        const oldest = observedClientEventOrder.shift();
        if (oldest) observedClientEvents.delete(oldest);
      }
      reportStatus(options, {
        source: 'client_observation',
        surface: observation.surface,
        recordedAt: new Date().toISOString(),
        observedAt: observation.observedAt,
        accountRef,
        status: observation.status,
        ...(observation.failureClass ? { failureClass: observation.failureClass } : {}),
        httpStatus: observation.httpStatus,
        errorCode: observation.errorCode,
        observationId: observation.observationId,
        instance: process.env.HOSTNAME,
      });
      return { accepted: true };
    }),
  );
  router.post(
    '/connections',
    handle(async (req, owner) => {
      if (!options.allowPersonalAccountCreation)
        throw new FoundationError('WHATSAPP_PERSONAL_ACCOUNT_CREATION_DISABLED');
      const input = connectionCreateSchema.safeParse(req.body);
      if (!input.success) throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      const row = await options.connections.create(owner, input.data, authorize(req, owner));
      return {
        account: {
          id: row.binding.accountId,
          label: row.binding.label,
          timeZone: row.binding.timeZone,
        },
        connection: row.state,
      };
    }),
  );
  router.get(
    '/accounts/:accountId/connection',
    handle(async (req, owner) => {
      const ownerScope = `${owner.tenantId}\u0000${owner.riverUserId}\u0000${req.params.accountId}`;
      let connection: Awaited<ReturnType<WhatsAppConnections['state']>>;
      try {
        connection = await options.connections.state(owner, req.params.accountId);
      } catch (error) {
        const code = errorCodeFrom(error);
        const fingerprint = `unavailable:${code ?? ''}`;
        if (lastNonGreenState.get(ownerScope) !== fingerprint) {
          lastNonGreenState.set(ownerScope, fingerprint);
          reportStatus(options, {
            source: 'server_state',
            surface: 'connection',
            recordedAt: new Date().toISOString(),
            observedAt: new Date().toISOString(),
            accountRef: whatsappAccountRef(owner, req.params.accountId),
            status: 'unavailable',
            failureClass: 'server',
            ...(code ? { errorCode: code } : {}),
            instance: process.env.HOSTNAME,
          });
        }
        throw error;
      }
      const isGreen =
        connection.phase === 'connected' &&
        connection.verifiedConnected &&
        connection.desiredRunning;
      if (isGreen) {
        if (lastNonGreenState.delete(ownerScope)) {
          reportStatus(options, {
            source: 'server_state',
            surface: 'connection',
            recordedAt: new Date().toISOString(),
            observedAt: new Date().toISOString(),
            accountRef: whatsappAccountRef(owner, req.params.accountId),
            status: connection.phase,
            verifiedConnected: connection.verifiedConnected,
            desiredRunning: connection.desiredRunning,
            instance: process.env.HOSTNAME,
          });
        }
      } else {
        const fingerprint = JSON.stringify([
          connection.phase,
          connection.verifiedConnected,
          connection.desiredRunning,
          safeErrorCode(connection.errorCode),
        ]);
        if (lastNonGreenState.get(ownerScope) !== fingerprint) {
          if (lastNonGreenState.size > 5000) {
            const oldest = lastNonGreenState.keys().next().value;
            if (oldest) lastNonGreenState.delete(oldest);
          }
          lastNonGreenState.set(ownerScope, fingerprint);
          reportStatus(options, {
            source: 'server_state',
            surface: 'connection',
            recordedAt: new Date().toISOString(),
            observedAt: new Date().toISOString(),
            accountRef: whatsappAccountRef(owner, req.params.accountId),
            status: connection.phase,
            verifiedConnected: connection.verifiedConnected,
            desiredRunning: connection.desiredRunning,
            errorCode: safeErrorCode(connection.errorCode),
            instance: process.env.HOSTNAME,
          });
        }
      }
      const includeQr = req.query.includeQr === 'true';
      const isCompany = await options.isCompanyAccount?.(owner, req.params.accountId);
      const isPrivate =
        !isCompany && (await options.isPrivateAccount?.(owner, req.params.accountId));
      if (
        connection.qrCode &&
        (!includeQr ||
          (isCompany && !(await options.canPairCompanyAccount?.(owner, req.params.accountId))) ||
          (isPrivate && !(await options.canPairPrivateAccount?.(owner, req.params.accountId))))
      ) {
        return { connection: { ...connection, qrCode: undefined, qrExpiresAt: undefined } };
      }
      return { connection };
    }),
  );
  router.post(
    '/accounts/:accountId/connect',
    handle(async (req, owner) => {
      if (
        !z
          .object({ consent: z.literal(true) })
          .strict()
          .safeParse(req.body).success
      )
        throw new FoundationError('WHATSAPP_CONNECTION_CONSENT_REQUIRED');
      return {
        connection: await options.connections.connect(
          owner,
          req.params.accountId,
          async (client) => {
            await authorize(req, owner)(client);
            if (
              (await options.isCompanyAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairCompanyAccount?.(owner, req.params.accountId, client))
            ) {
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
            }
            if (
              (await options.isPrivateAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairPrivateAccount?.(owner, req.params.accountId, client))
            ) {
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
            }
          },
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/disconnect',
    handle(async (req, owner) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      if (await options.isCompanyAccount?.(owner, req.params.accountId))
        throw new FoundationError('WHATSAPP_COMPANY_POLICY_ADMIN_ONLY');
      return {
        connection: await options.connections.disconnect(
          owner,
          req.params.accountId,
          authorize(req, owner),
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/resume',
    handle(async (req, owner) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      if (!(await options.isPrivateAccount?.(owner, req.params.accountId)))
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        connection: await options.connections.resumePrivateReceiving(
          owner,
          req.params.accountId,
          authorize(req, owner),
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/cancel-pairing',
    handle(async (req, owner) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      return {
        connection: await options.connections.cancelPairingAccount(
          owner,
          req.params.accountId,
          async (client) => {
            await authorize(req, owner)(client);
            if (
              (await options.isCompanyAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairCompanyAccount?.(owner, req.params.accountId, client))
            )
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
            if (
              (await options.isPrivateAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairPrivateAccount?.(owner, req.params.accountId, client))
            )
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
          },
        ),
      };
    }),
  );
  return router;
}
