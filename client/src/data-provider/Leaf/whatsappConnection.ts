import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WhatsAppConnectionCreateInput,
  WhatsAppConnectionCreateResponse,
  WhatsAppConnectionResponse,
  WhatsAppConnectionState,
} from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import type { LeafSessionLifetime } from './session';
import { isLeafSessionCurrent, subscribeLeafSession } from './session';
import { useWhatsAppSession } from './whatsapp';
import {
  recordWhatsAppStatusFailure,
  resolveWhatsAppStatusFailure,
} from './whatsappStatusDiagnostics';

export const whatsappBase = () => `${apiBaseUrl()}/api/auth/leaf/whatsapp`;
export const whatsappAccountUrl = (id: string) =>
  `${whatsappBase()}/accounts/${encodeURIComponent(id)}`;
const featuresSchema = z
  .object({
    connections: z.boolean(),
    dailySummary: z.boolean(),
    manualSend: z.boolean(),
    aiReplyMode: z.enum(['native', 'legacy']).default('legacy'),
  })
  .strict();
const statusRecoveryInterval = 5000;
type RecoveryState = { scheduled: boolean; attempted: boolean };
type RecoveryRegistry = { byKey: Map<string, RecoveryState> };
const recoveryByClient = new WeakMap<QueryClient, RecoveryRegistry>();

function recoveryState(queryClient: QueryClient, queryKey: readonly unknown[]) {
  let registry = recoveryByClient.get(queryClient);
  if (!registry) {
    const byKey = new Map<string, RecoveryState>();
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'removed') byKey.delete(JSON.stringify(event.query.queryKey));
    });
    registry = { byKey };
    recoveryByClient.set(queryClient, registry);
  }
  const hash = JSON.stringify(queryKey);
  let state = registry.byKey.get(hash);
  if (!state) {
    state = { scheduled: false, attempted: false };
    registry.byKey.set(hash, state);
  }
  return state;
}

function retryWhatsAppRead(failureCount: number, error: Error | null) {
  return (
    failureCount < 1 &&
    isAxiosError(error) &&
    (error.response === undefined || error.response.status >= 500)
  );
}
const date = z.string().datetime({ offset: true });
export const connectionSchema = z
  .object({
    accountId: z.string().min(1),
    phase: z.enum([
      'idle',
      'pairing',
      'connected',
      'reconnecting',
      'stopping',
      'stopped',
      'expired',
      'failed',
    ]),
    desiredRunning: z.boolean(),
    verifiedConnected: z.boolean(),
    qrCode: z.string().min(1).max(4096).optional(),
    qrExpiresAt: date.optional(),
    lastConnectedAt: date.optional(),
    recovery: z
      .object({
        status: z.enum([
          'gap_detected',
          'replay_pending',
          'replay_announced',
          'replay_received',
          'archive_captured',
          'capture_failed',
        ]),
        coverage: z.literal('unverified'),
        disconnectedAt: date,
        reconnectedAt: date.optional(),
        offlineSyncPreview: z
          .object({
            total: z.number().int().nonnegative().safe(),
            messages: z.number().int().nonnegative().safe(),
            receipts: z.number().int().nonnegative().safe(),
            notifications: z.number().int().nonnegative().safe(),
            appDataChanges: z.number().int().nonnegative().safe(),
          })
          .strict()
          .optional(),
        offlineSyncCount: z.number().int().nonnegative().safe().optional(),
        offlineSyncCompletedAt: date.optional(),
        archiveCapture: z
          .object({
            captured: z.number().int().nonnegative().safe(),
            reconciled: z.number().int().nonnegative().safe(),
            sourceCursor: z.number().int().nonnegative().safe(),
            capturedAt: date,
          })
          .strict()
          .optional(),
        errorCode: z
          .string()
          .regex(/^[A-Z0-9_]{1,96}$/)
          .optional(),
      })
      .strict()
      .optional(),
    capture: z
      .object({
        phase: z.enum(['idle', 'capturing', 'draining', 'drained', 'failed']),
        sourceCursor: z.number().int().nonnegative().safe().optional(),
        completedAt: date.optional(),
        errorCode: z
          .string()
          .regex(/^[A-Z0-9_]{1,96}$/)
          .optional(),
      })
      .strict()
      .optional(),
    errorCode: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (value) =>
      (!value.verifiedConnected || (value.phase === 'connected' && value.desiredRunning)) &&
      ((value.qrCode === undefined && value.qrExpiresAt === undefined) ||
        (value.phase === 'pairing' &&
          value.qrCode !== undefined &&
          value.qrExpiresAt !== undefined)),
  );

export function useWhatsAppOwnerScope(userId: string, accountId?: string) {
  const queryClient = useQueryClient();
  const { session, active } = useWhatsAppSession(userId);
  useEffect(
    () => subscribeLeafSession(() => queryClient.removeQueries(['leaf-whatsapp', userId])),
    [queryClient, userId],
  );
  const check = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
  };
  return {
    session,
    active,
    queryClient,
    check,
    key: ['leaf-whatsapp', userId, session.generation, accountId],
  };
}

export function useWhatsAppFeatures(userId: string) {
  const scope = useWhatsAppOwnerScope(userId);
  const generation = scope.session.generation;
  const queryKey = useMemo(
    () => ['leaf-whatsapp', userId, generation, undefined, 'features'],
    [userId, generation],
  );
  const query = useQuery<z.infer<typeof featuresSchema>, Error>(
    queryKey,
    async () => {
      const recovery = recoveryState(scope.queryClient, queryKey);
      if (recovery.scheduled) {
        recovery.scheduled = false;
        recovery.attempted = true;
      }
      scope.check();
      const result = featuresSchema.parse(await request.get(`${whatsappBase()}/features`));
      scope.check();
      return result;
    },
    {
      enabled: scope.active,
      retry: retryWhatsAppRead,
      retryDelay: 250,
      cacheTime: 0,
      refetchOnWindowFocus: false,
      onError: (error) => recordWhatsAppStatusFailure(userId, 'features', undefined, error),
      onSuccess: () => resolveWhatsAppStatusFailure(userId, 'features'),
      refetchInterval: (_data, query) => {
        const recovery = recoveryState(scope.queryClient, queryKey);
        if (query.state.status === 'success' && query.state.fetchStatus !== 'fetching') {
          recovery.scheduled = false;
          recovery.attempted = false;
          return false;
        }
        if (
          query.state.status === 'error' &&
          !recovery.attempted &&
          retryWhatsAppRead(0, query.state.error)
        ) {
          recovery.scheduled = true;
          return statusRecoveryInterval;
        }
        return false;
      },
    },
  );
  return { ...query, data: scope.active ? query.data : undefined };
}

export function whatsappConnectionQueryKey(userId: string, generation: number, accountId: string) {
  return ['leaf-whatsapp', userId, generation, accountId, 'connection'] as const;
}

export function useWhatsAppConnection(
  userId: string,
  accountId: string,
  enabled = true,
  includeQr = false,
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const generation = scope.session.generation;
  const queryKey = useMemo(() => {
    const key = whatsappConnectionQueryKey(userId, generation, accountId);
    return includeQr ? [...key, true] : key;
  }, [userId, generation, accountId, includeQr]);
  const readable = scope.active && !!accountId && enabled;
  const query = useQuery<WhatsAppConnectionState, Error>(
    queryKey,
    async ({ signal }) => {
      const recovery = recoveryState(scope.queryClient, queryKey);
      if (recovery.scheduled) {
        recovery.scheduled = false;
        recovery.attempted = true;
      }
      const check = () => {
        scope.check();
        if (!readable || signal?.aborted) throw new Error('WHATSAPP_READ_RETIRED');
      };
      check();
      const result = z
        .object({ connection: connectionSchema })
        .strict()
        .parse(
          await request.get(
            `${whatsappAccountUrl(accountId)}/connection${includeQr ? '?includeQr=true' : ''}`,
            { signal },
          ),
        );
      if (result.connection.accountId !== accountId)
        throw new Error('WHATSAPP_CONNECTION_RESPONSE_INVALID');
      check();
      return result.connection;
    },
    {
      enabled: readable,
      retry: retryWhatsAppRead,
      retryDelay: 250,
      cacheTime: 0,
      refetchOnWindowFocus: false,
      refetchIntervalInBackground: false,
      onError: (error) => recordWhatsAppStatusFailure(userId, 'connection', accountId, error),
      onSuccess: () => resolveWhatsAppStatusFailure(userId, 'connection', accountId),
      refetchInterval: (_data, query) => {
        const recovery = recoveryState(scope.queryClient, queryKey);
        if (query.state.status === 'success' && query.state.fetchStatus !== 'fetching') {
          recovery.scheduled = false;
          recovery.attempted = false;
          return 2000;
        }
        if (query.state.status === 'error') {
          if (retryWhatsAppRead(0, query.state.error)) {
            recovery.scheduled = true;
            return statusRecoveryInterval;
          }
          return false;
        }
        return 2000;
      },
    },
  );
  const { queryClient } = scope;
  useEffect(() => {
    if (!readable) void queryClient.cancelQueries(queryKey, { exact: true });
  }, [queryClient, queryKey, readable]);
  return {
    ...query,
    data: readable && !query.isError ? query.data : undefined,
    active: scope.active,
  };
}

type ConnectionAction =
  | { kind: 'create'; input: WhatsAppConnectionCreateInput }
  | { kind: 'start' | 'stop' | 'resume' | 'cancel' };

function connectionActionPath(kind: 'start' | 'stop' | 'resume' | 'cancel') {
  switch (kind) {
    case 'start':
      return 'connect';
    case 'cancel':
      return 'cancel-pairing';
    case 'stop':
      return 'disconnect';
    case 'resume':
      return 'resume';
  }
}

export function useWhatsAppConnectionAction(userId: string, accountId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const mutation = useMutation<
    {
      result: WhatsAppConnectionCreateResponse | WhatsAppConnectionResponse;
      session: LeafSessionLifetime;
    },
    Error,
    ConnectionAction
  >(
    async (action) => {
      scope.check();
      const url =
        action.kind === 'create'
          ? `${whatsappBase()}/connections`
          : `${whatsappAccountUrl(accountId)}/${connectionActionPath(action.kind)}`;
      let body: WhatsAppConnectionCreateInput | { consent: true } | object = {};
      if (action.kind === 'create') body = action.input;
      if (action.kind === 'start') body = { consent: true };
      const response = await request.post(url, body);
      scope.check();
      let result: WhatsAppConnectionCreateResponse | WhatsAppConnectionResponse;
      if (action.kind === 'create') {
        const created = z
          .object({
            account: z
              .object({
                id: z.string().uuid(),
                label: z.string().min(1),
                timeZone: z.string().min(1),
              })
              .strict(),
            connection: connectionSchema,
          })
          .strict()
          .parse(response);
        if (
          created.account.id !== created.connection.accountId ||
          created.account.label !== action.input.label ||
          created.account.timeZone !== action.input.timeZone
        )
          throw new Error('WHATSAPP_CONNECTION_RESPONSE_INVALID');
        result = created;
      } else {
        result = z.object({ connection: connectionSchema }).strict().parse(response);
        if (result.connection.accountId !== accountId)
          throw new Error('WHATSAPP_CONNECTION_RESPONSE_INVALID');
      }
      await scope.queryClient.invalidateQueries([
        'leaf-whatsapp',
        userId,
        scope.session.generation,
      ]);
      scope.check();
      return { result, session: scope.session };
    },
    { retry: false },
  );
  const { reset } = mutation;
  useEffect(() => reset(), [reset, userId, accountId, scope.session.generation]);
  return {
    ...mutation,
    data:
      mutation.data && isLeafSessionCurrent(mutation.data.session)
        ? mutation.data.result
        : undefined,
  };
}
