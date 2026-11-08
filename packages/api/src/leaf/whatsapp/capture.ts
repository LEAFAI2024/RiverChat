import { randomUUID } from 'node:crypto';
import type { WhatsAppSyncResponse } from 'librechat-data-provider';
import type { WhatsAppCapturedCall } from '@librechat/data-schemas';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppSourceBatch } from './types';
import type { WhatsAppBinding } from './types';
import type { WhatsAppStore } from './store';
import { FoundationError } from '../foundation/types';
import { canonicalWhatsAppSource } from './bindings';
import { readWhatsAppSource } from './source';

/** Manual and live captures share the same account lock and authorization fences. */
export async function captureWhatsAppSource({
  pool,
  store,
  captureBatch,
  beginCaptureScan,
  finishCaptureScan,
  captureCallBatch,
  saveCallAvailability,
  reportCallSourceError,
  sourceScopeKey,
  binding,
  authorize,
  skipUnchanged = false,
  includeReplyText = false,
}: {
  pool: Pool;
  store?: WhatsAppStore;
  captureBatch?: (
    batch: WhatsAppSourceBatch,
    client: PoolClient,
    sourceScanId: string,
  ) => Promise<void>;
  beginCaptureScan?: (sourceScanId: string, client: PoolClient) => Promise<void>;
  finishCaptureScan?: (sourceScanId: string, client: PoolClient) => Promise<void>;
  captureCallBatch?: (calls: WhatsAppCapturedCall[], client: PoolClient) => Promise<void>;
  saveCallAvailability?: (available: boolean, client: PoolClient) => Promise<void>;
  reportCallSourceError?: (code: string) => void;
  sourceScopeKey?: string;
  binding: WhatsAppBinding;
  authorize: (client: PoolClient) => Promise<void>;
  skipUnchanged?: boolean;
  includeReplyText?: boolean;
}): Promise<WhatsAppSyncResponse> {
  if (!store && !captureBatch) throw new FoundationError('WHATSAPP_CAPTURE_STORE_REQUIRED');
  if (store && captureBatch) throw new FoundationError('WHATSAPP_CAPTURE_STORE_REQUIRED');
  if (captureBatch && (!beginCaptureScan || !finishCaptureScan))
    throw new FoundationError('WHATSAPP_CAPTURE_STORE_REQUIRED');
  if (!captureBatch && (beginCaptureScan || finishCaptureScan))
    throw new FoundationError('WHATSAPP_CAPTURE_STORE_REQUIRED');
  if (store)
    await store.claimSource(
      binding,
      binding.accountId,
      canonicalWhatsAppSource(binding),
      authorize,
    );
  const connection = await pool.connect();
  const key =
    sourceScopeKey ?? JSON.stringify([binding.tenantId, binding.riverUserId, binding.accountId]);
  let locked = false;
  let discard = false;
  let callTransaction = false;
  let result: WhatsAppSyncResponse | undefined;
  let failure: Error | undefined;
  try {
    const acquired = await connection.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
      [key],
    );
    if (acquired.rows[0]?.locked !== true) throw new FoundationError('WHATSAPP_SYNC_RUNNING');
    locked = true;
    await authorize(connection);
    const sourceScanId = randomUUID();
    await beginCaptureScan?.(sourceScanId, connection);
    const source = await readWhatsAppSource(
      binding.storePath,
      (batch) =>
        store
          ? store.capture(binding, binding.accountId, batch, authorize, connection)
          : captureBatch!(batch, connection, sourceScanId),
      skipUnchanged
        ? {
            scopeKey: key,
            afterRead: async () => {
              await authorize(connection);
              await finishCaptureScan?.(sourceScanId, connection);
            },
          }
        : undefined,
      {
        includeReplyText,
        ...(captureCallBatch && {
          consumeCalls: async (calls: WhatsAppCapturedCall[] | null) => {
            if (calls === null) return;
            if (!callTransaction) {
              await connection.query('BEGIN');
              callTransaction = true;
            }
            await authorize(connection);
            await captureCallBatch(calls, connection);
            await authorize(connection);
          },
          finishCalls: async () => {
            if (!callTransaction) return;
            await authorize(connection);
            await saveCallAvailability?.(true, connection);
            await authorize(connection);
            await connection.query('COMMIT');
            callTransaction = false;
          },
          onCallsError: async (error) => {
            if (callTransaction) {
              await connection.query('ROLLBACK');
              callTransaction = false;
            }
            if (saveCallAvailability) {
              await connection.query('BEGIN');
              callTransaction = true;
              await authorize(connection);
              await saveCallAvailability(false, connection);
              await authorize(connection);
              await connection.query('COMMIT');
              callTransaction = false;
            }
            reportCallSourceError?.(error.code);
          },
        }),
      },
    );
    if (!skipUnchanged) {
      await authorize(connection);
      await finishCaptureScan?.(sourceScanId, connection);
    }
    result = { ...source, source: 'local_wacli_store' };
  } catch (error) {
    discard = true;
    failure = error instanceof Error ? error : new FoundationError('WHATSAPP_REQUEST_FAILED');
  }
  if (callTransaction) {
    try {
      await connection.query('ROLLBACK');
      callTransaction = false;
    } catch {
      failure = new FoundationError('WHATSAPP_SYNC_ROLLBACK_FAILED');
    }
  }
  try {
    if (locked) {
      const released = await connection.query<{ unlocked: boolean }>(
        'SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',
        [key],
      );
      if (released.rows[0]?.unlocked !== true)
        throw new FoundationError('WHATSAPP_SYNC_UNLOCK_FAILED');
    }
  } catch {
    discard = true;
    failure = new FoundationError('WHATSAPP_SYNC_UNLOCK_FAILED');
  } finally {
    connection.release(discard);
  }
  if (failure) throw failure;
  if (!result) throw new FoundationError('WHATSAPP_REQUEST_FAILED');
  return result;
}
