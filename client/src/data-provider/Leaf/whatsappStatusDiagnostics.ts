import { isAxiosError } from 'axios';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { ZodError } from 'zod';

export type WhatsAppStatusSurface = 'connection' | 'features';
type FailureClass = 'network' | 'http' | 'invalid_response' | 'client';

interface StatusObservation {
  observationId: string;
  surface: WhatsAppStatusSurface;
  status: 'unavailable' | 'recovered';
  failureClass?: FailureClass;
  observedAt: string;
  accountId?: string;
  httpStatus?: number;
  errorCode?: string;
}

interface StatusObservationStore {
  events: StatusObservation[];
  activeEpisodes: string[];
}

const prefix = 'whatsapp-status-observations:v1:';
const memoryStores = new Map<string, StatusObservationStore>();
const volatileStores = new Set<string>();
const flushes = new Map<string, Promise<void>>();
const deliveryRetryAt = new Map<string, number>();
const maxQueuedEvents = 1000;

function key(userId: string) {
  return `${prefix}${encodeURIComponent(userId)}`;
}

function readStore(userId: string): StatusObservationStore {
  const storageKey = key(userId);
  const cached = memoryStores.get(storageKey);
  if (cached) return cached;
  try {
    if (typeof window === 'undefined') {
      volatileStores.add(storageKey);
      return { events: [], activeEpisodes: [] };
    }
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      const store = { events: [], activeEpisodes: [] };
      memoryStores.set(storageKey, store);
      return store;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'events' in parsed &&
      Array.isArray(parsed.events) &&
      'activeEpisodes' in parsed &&
      Array.isArray(parsed.activeEpisodes)
    ) {
      const store = parsed as StatusObservationStore;
      memoryStores.set(storageKey, store);
      return store;
    }
    volatileStores.add(storageKey);
    console.error('[whatsapp-status] diagnostic queue format is invalid; preserving stored data');
  } catch {
    volatileStores.add(storageKey);
    console.error('[whatsapp-status] diagnostic queue cannot be read; preserving stored data');
  }
  const store = { events: [], activeEpisodes: [] };
  memoryStores.set(storageKey, store);
  return store;
}

function persistStore(userId: string, store: StatusObservationStore) {
  const storageKey = key(userId);
  if (volatileStores.has(storageKey)) return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(store));
  } catch {
    volatileStores.add(storageKey);
    console.error(
      '[whatsapp-status] diagnostic queue cannot be persisted; attempting immediate delivery',
    );
  }
}

function classify(
  error: unknown,
): { failureClass: FailureClass; httpStatus?: number; errorCode?: string } | undefined {
  if (
    error instanceof Error &&
    ['WHATSAPP_READ_RETIRED', 'LEAF_CACHE_LOCKED'].includes(error.message)
  )
    return undefined;
  if (isAxiosError(error) && error.code === 'ERR_CANCELED') return undefined;
  if (
    error instanceof ZodError ||
    (error instanceof Error && error.message === 'WHATSAPP_CONNECTION_RESPONSE_INVALID')
  )
    return { failureClass: 'invalid_response' };
  if (isAxiosError(error)) {
    if (error.response) {
      const body = error.response.data as { error_code?: unknown } | undefined;
      return {
        failureClass: 'http',
        httpStatus: error.response.status,
        ...(typeof body?.error_code === 'string' && /^[A-Z0-9_]{1,64}$/.test(body.error_code)
          ? { errorCode: body.error_code }
          : {}),
      };
    }
    return { failureClass: 'network' };
  }
  if (error instanceof Error) return { failureClass: 'client' };
  return undefined;
}

function eventEpisode(
  event: Pick<
    StatusObservation,
    'surface' | 'accountId' | 'failureClass' | 'httpStatus' | 'errorCode'
  >,
) {
  return JSON.stringify([
    event.surface,
    event.accountId ?? '',
    event.failureClass,
    event.httpStatus ?? '',
    event.errorCode ?? '',
  ]);
}

async function deliver(userId: string) {
  const store = readStore(userId);
  while (store.events.length > 0) {
    const current = store.events[0];
    try {
      await request.post(`${apiBaseUrl()}/api/auth/leaf/whatsapp/status-observations`, current);
    } catch {
      deliveryRetryAt.set(key(userId), Date.now() + 15_000);
      console.warn('[whatsapp-status] diagnostic delivery deferred; event remains queued');
      return;
    }
    store.events.shift();
    persistStore(userId, store);
  }
  deliveryRetryAt.delete(key(userId));
}

function flush(userId: string, force = false) {
  const storageKey = key(userId);
  if (!force && (deliveryRetryAt.get(storageKey) ?? 0) > Date.now()) return Promise.resolve();
  const active = flushes.get(storageKey);
  if (active) return active;
  const pending = deliver(userId).finally(() => flushes.delete(storageKey));
  flushes.set(storageKey, pending);
  return pending;
}

function enqueue(userId: string, event: StatusObservation): boolean {
  const store = readStore(userId);
  if (store.events.length >= maxQueuedEvents) {
    console.warn('[whatsapp-status] diagnostic queue full; new event was not stored');
    void flush(userId);
    return false;
  }
  store.events.push(event);
  persistStore(userId, store);
  void flush(userId);
  return true;
}

export function recordWhatsAppStatusFailure(
  userId: string,
  surface: WhatsAppStatusSurface,
  accountId: string | undefined,
  error: unknown,
) {
  const failure = classify(error);
  if (!failure) return;
  const store = readStore(userId);
  const event: StatusObservation = {
    observationId: crypto.randomUUID(),
    surface,
    status: 'unavailable',
    failureClass: failure.failureClass,
    observedAt: new Date().toISOString(),
    ...(accountId ? { accountId } : {}),
    ...(failure.httpStatus === undefined ? {} : { httpStatus: failure.httpStatus }),
    ...(failure.errorCode === undefined ? {} : { errorCode: failure.errorCode }),
  };
  const episode = eventEpisode(event);
  if (!store.activeEpisodes.includes(episode)) {
    if (store.activeEpisodes.length >= maxQueuedEvents) {
      console.warn('[whatsapp-status] diagnostic queue full; new event was not stored');
      void flush(userId);
      return;
    }
    if (!enqueue(userId, event)) return;
    store.activeEpisodes.push(episode);
    persistStore(userId, store);
  }
}

export function resolveWhatsAppStatusFailure(
  userId: string,
  surface: WhatsAppStatusSurface,
  accountId?: string,
) {
  const store = readStore(userId);
  const matchingEpisodes = store.activeEpisodes.filter((episode) => {
    try {
      const [storedSurface, storedAccount] = JSON.parse(episode) as [string, string];
      return storedSurface === surface && storedAccount === (accountId ?? '');
    } catch {
      return false;
    }
  });
  if (matchingEpisodes.length === 0) {
    void flush(userId, true);
    return;
  }
  const recovered: StatusObservation = {
    observationId: crypto.randomUUID(),
    surface,
    status: 'recovered',
    observedAt: new Date().toISOString(),
    ...(accountId ? { accountId } : {}),
  };
  if (!enqueue(userId, recovered)) return;
  const matchingSet = new Set(matchingEpisodes);
  store.activeEpisodes = store.activeEpisodes.filter((episode) => !matchingSet.has(episode));
  persistStore(userId, store);
  void flush(userId, true);
}
