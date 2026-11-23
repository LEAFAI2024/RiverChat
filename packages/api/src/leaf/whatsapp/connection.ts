import { z } from 'zod';
import { mkdir, realpath } from 'node:fs/promises';
import { relative, isAbsolute, join, resolve } from 'node:path';
import type {
  WhatsAppConnectionCreateInput,
  WhatsAppConnectionState,
  WhatsAppSyncResponse,
} from 'librechat-data-provider';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppConnectionConfig, ConnectionEvent } from './connectionProcess';
import type { ConnectionAuthorize, ConnectionRecord } from './connectionRegistry';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { WhatsAppOperationAccess } from './operation';
import {
  WhatsAppEventDecoder,
  assertWhatsAppStorePath,
  verifyWhatsAppExecutable,
  spawnWhatsAppReceiver,
  readWhatsAppProviderAuthStatus,
  stopWhatsAppReceiver,
} from './connectionProcess';
import {
  WhatsAppConnectionRegistry,
  connectionAuthorizationTimeoutMs,
  connectionCreateSchema,
} from './connectionRegistry';
import { ownedWhatsAppBinding, parseWhatsAppBindings } from './bindings';
import { FoundationError } from '../foundation/types';
import { operationOwner } from './operation';

export interface WhatsAppConnectionsOptions {
  pool: Pool;
  receiverPool: Pool;
  config: WhatsAppConnectionConfig;
  operatorBindings: () => readonly WhatsAppBinding[];
  /** Optional live ownership resolver for company lines; it must fail closed on unassigned lines. */
  resolveBinding?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<WhatsAppBinding>;
  /** Control-plane resolver for holder QR/state only; it must not grant message/data access. */
  resolvePairingBinding?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<WhatsAppBinding>;
  /** Rebinds persisted registrations to their current holder before background recovery. */
  resolveRecoveryBinding?: (
    bindings: readonly WhatsAppBinding[],
    binding: WhatsAppBinding,
  ) => Promise<WhatsAppBinding>;
  /** Checks durable native-user/tenant authority, not an expiring login request. */
  authorizeBackground: (binding: WhatsAppBinding, client: PoolClient) => Promise<void>;
  /** Verifies the server-read phone identity before any connected state or capture. */
  verifyConnectedIdentity?: (binding: WhatsAppBinding, client: PoolClient) => Promise<void>;
  /** Reuses the strict reader/store; must invoke authorize for each committed batch. */
  capture: (
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
  ) => Promise<WhatsAppSyncResponse | void>;
  reportFailure: (code: string) => void;
}

export type ConnectionRegistry = Pick<
  WhatsAppConnectionRegistry,
  | 'bootstrap'
  | 'create'
  | 'bindings'
  | 'preferredAccount'
  | 'get'
  | 'enable'
  | 'enableAuthenticated'
  | 'disable'
  | 'cancelPairing'
  | 'claim'
  | 'heartbeat'
  | 'observe'
  | 'updateRecovery'
  | 'captureState'
  | 'authenticated'
  | 'finish'
  | 'recoverable'
>;

interface Job {
  binding: WhatsAppBinding;
  done: Promise<void>;
  resolve: () => void;
  client: PoolClient;
  token: string;
  child: ChildProcessWithoutNullStreams;
  connected: boolean;
  stopping: boolean;
  draining: boolean;
  spawnFailed: boolean;
  pairingCheck?: ConnectionAuthorize;
  pairingDeadline: number;
  expiry?: ReturnType<typeof setTimeout>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
  stopAttempt?: Promise<void>;
  heartbeat?: ReturnType<typeof setInterval>;
  authorizationClient?: PoolClient;
  captureTimer?: ReturnType<typeof setInterval>;
  pending: Promise<void>;
  capturing?: Promise<void>;
  captureFailure?: string;
  reportedCaptureFailure?: string;
  queued: number;
  clientError: () => void;
  pairingProcess: boolean;
  transitioning: boolean;
  detachProcess: () => void;
  processGeneration: number;
  processStop?: Promise<void>;
  heartbeatPending: boolean;
  heartbeatStartedAt?: number;
  authorizationPending: boolean;
  authorizationStartedAt?: number;
  authenticated: boolean;
  recoveryFailureRecorded: boolean;
  recoveryPending: boolean;
  offlineReplayCompleted: boolean;
  captureAfterRecoveryReplay: boolean;
}

interface ReceiverOperation {
  settled: Promise<void>;
  cancelResume: boolean;
  reserved: boolean;
  failure?: string;
}

const pairingTimeoutMs = 300000;
const qrTtlMs = 45000;
const heartbeatIntervalMs = 5000;
const receiverOperationTimeoutMs = connectionAuthorizationTimeoutMs;
const shutdownCaptureDrainTimeoutMs = connectionAuthorizationTimeoutMs;
const retryableReceiverFailures = new Set([
  'WHATSAPP_CONNECTION_DEPENDENCY_UNAVAILABLE',
  'WHATSAPP_CONNECTION_PROCESS_EXITED',
  'WHATSAPP_CONNECTION_PROCESS_FAILED',
  'WHATSAPP_CONNECTION_HEARTBEAT_TIMEOUT',
  'WHATSAPP_CONNECTION_LEASE_LOST',
  'WHATSAPP_CONNECTION_AUTHORIZATION_TIMEOUT',
  'WHATSAPP_CONNECTION_EVENT_TIMEOUT',
  'WHATSAPP_CONNECTION_EVENT_BACKLOG',
  'WHATSAPP_CONNECTION_RECEIVER_POOL_UNAVAILABLE',
  'WHATSAPP_CONNECTION_CAPACITY',
]);
const archiveCaptureFailures = new Set([
  'WHATSAPP_CAPTURE_STORE_REQUIRED',
  'WHATSAPP_SYNC_RUNNING',
  'WHATSAPP_SYNC_UNLOCK_FAILED',
  'WHATSAPP_RECOVERY_CAPTURE_SUMMARY_UNAVAILABLE',
]);

function isArchiveCaptureFailure(error: unknown): boolean {
  if (!(error instanceof FoundationError)) return true;
  return error.code.startsWith('WHATSAPP_SOURCE_') || archiveCaptureFailures.has(error.code);
}

const retryablePostgresFailures = new Set([
  '40001',
  '40P01',
  '53300',
  '53400',
  '55P03',
  '57014',
  '57P01',
  '57P02',
  '57P03',
]);
const retryableNetworkFailures = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_SOCKET_CLOSED',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

function isTransientDependencyFailure(error: unknown): boolean {
  const seen = new Set<object>();
  let current = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    if (current instanceof FoundationError) return false;
    seen.add(current);
    const details = current as { code?: unknown; cause?: unknown; message?: unknown };
    const code = details.code;
    if (details.message === 'timeout exceeded when trying to connect') return true;
    if (
      typeof code === 'string' &&
      (code.startsWith('08') ||
        retryablePostgresFailures.has(code) ||
        retryableNetworkFailures.has(code))
    )
      return true;
    current = details.cause;
  }
  return false;
}
type RecoveryStageCode =
  | 'WHATSAPP_RECOVERY_REGISTRY_FAILED'
  | 'WHATSAPP_RECOVERY_BINDINGS_FAILED'
  | 'WHATSAPP_RECOVERY_LIST_FAILED'
  | 'WHATSAPP_RECOVERY_OWNER_FAILED'
  | 'WHATSAPP_RECOVERY_LAUNCH_FAILED'
  | 'WHATSAPP_RECOVERY_EXECUTABLE_FAILED'
  | 'WHATSAPP_RECOVERY_ROW_FAILED'
  | 'WHATSAPP_RECOVERY_CLAIM_FAILED'
  | 'WHATSAPP_RECOVERY_STORE_FAILED'
  | 'WHATSAPP_RECOVERY_AUTHORIZATION_FAILED'
  | 'WHATSAPP_RECOVERY_HEARTBEAT_FAILED'
  | 'WHATSAPP_RECOVERY_SPAWN_FAILED'
  | 'WHATSAPP_RECOVERY_FINISH_FAILED';

/** Explicit Start persists consent. Constructor/GET never connects private phones. */
export class WhatsAppConnections {
  private readonly registry: ConnectionRegistry;
  private readonly jobs = new Map<string, Job>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly operations = new Map<string, ReceiverOperation>();
  private readonly recoveryFailures = new Map<string, { attempts: number; retryAt: number }>();
  private recoveryPassFailures = 0;
  private recoveryPassRetryAt = 0;
  private ready?: Promise<void>;
  private closing = false;
  private recoveryTimer?: ReturnType<typeof setInterval>;
  private recoveryPass?: Promise<void>;

  constructor(
    private readonly options: WhatsAppConnectionsOptions,
    registry?: ConnectionRegistry,
  ) {
    if (
      options.pool === options.receiverPool ||
      !Number.isSafeInteger(options.config.maxReceivers) ||
      options.config.maxReceivers < 1 ||
      !options.receiverPool.options.max ||
      options.config.maxReceivers > options.receiverPool.options.max ||
      !Number.isSafeInteger(options.receiverPool.options.connectionTimeoutMillis) ||
      !options.receiverPool.options.connectionTimeoutMillis ||
      options.receiverPool.options.connectionTimeoutMillis < 0 ||
      options.receiverPool.options.connectionTimeoutMillis > 10000
    )
      throw new FoundationError('WHATSAPP_CONNECTION_CONFIG_INVALID');
    this.registry =
      registry ??
      new WhatsAppConnectionRegistry(options.pool, options.config.storeRoot, options.receiverPool);
  }

  private async initialize(client?: PoolClient): Promise<void> {
    if (!this.ready)
      this.ready = this.registry.bootstrap(client).catch((error) => {
        this.ready = undefined;
        throw error;
      });
    await this.ready;
  }

  async prepareCompanyEnrollment(): Promise<void> {
    await this.initialize();
  }

  async resolveBindings(client?: PoolClient): Promise<WhatsAppBinding[]> {
    await this.initialize(client);
    return parseWhatsAppBindings(
      JSON.stringify([
        ...this.options.operatorBindings(),
        ...(await this.registry.bindings(client)),
      ]),
    );
  }

  async listProviderAccounts(
    tenantId: string,
  ): Promise<Array<{ accountId: string; label: string }>> {
    await this.initialize();
    const bindings = await this.registry.bindings();
    return bindings
      .filter((binding) => binding.tenantId === tenantId)
      .map(({ accountId, label }) => ({ accountId, label }))
      .sort(
        (left, right) =>
          left.label.localeCompare(right.label) || left.accountId.localeCompare(right.accountId),
      );
  }

  async readProviderAuthStatus(tenantId: string, accountId: string): Promise<string> {
    if (!z.string().uuid().safeParse(accountId).success)
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    await this.initialize();
    const matches = (await this.registry.bindings()).filter(
      (binding) => binding.tenantId === tenantId && binding.accountId === accountId,
    );
    if (matches.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const binding = matches[0];
    const connection = await this.registry.get(binding);
    if (!connection?.registered) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');

    let root: string;
    let store: string;
    try {
      root = await realpath(this.options.config.storeRoot);
      store = await realpath(binding.storePath);
    } catch {
      throw new FoundationError('WHATSAPP_CONNECTION_STORE_INVALID');
    }
    const expected = join(root, accountId);
    const comparable = (value: string) =>
      process.platform === 'win32' ? value.toLowerCase() : value;
    if (comparable(store) !== comparable(expected))
      throw new FoundationError('WHATSAPP_CONNECTION_STORE_INVALID');
    return readWhatsAppProviderAuthStatus(this.options.config, store);
  }

  private async owned(
    owner: WhatsAppOwner,
    id: string,
    client?: PoolClient,
  ): Promise<WhatsAppBinding> {
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return this.options.resolveBinding
      ? this.options.resolveBinding(owner, id, client)
      : ownedWhatsAppBinding(await this.resolveBindings(client), owner, id);
  }

  private async pairingOwned(
    owner: WhatsAppOwner,
    id: string,
    client?: PoolClient,
  ): Promise<WhatsAppBinding> {
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return this.options.resolvePairingBinding
      ? this.options.resolvePairingBinding(owner, id, client)
      : this.owned(owner, id, client);
  }

  private authorizeBinding(
    owner: WhatsAppOwner,
    id: string,
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    resolveOwned: (
      owner: WhatsAppOwner,
      accountId: string,
      client?: PoolClient,
    ) => Promise<WhatsAppBinding> = this.owned.bind(this),
  ): ConnectionAuthorize {
    return async (client) => {
      await authorize(client);
      const current = await resolveOwned(owner, id, client);
      if (
        current.tenantId !== binding.tenantId ||
        current.accountId !== binding.accountId ||
        current.storePath !== binding.storePath
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    };
  }

  async create(
    owner: WhatsAppOwner,
    input: WhatsAppConnectionCreateInput,
    authorize: ConnectionAuthorize,
  ): Promise<ConnectionRecord> {
    if (!connectionCreateSchema.safeParse(input).success)
      throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
    await this.initialize();
    return this.registry.create(owner, input, authorize);
  }

  async isRegistered(owner: WhatsAppOwner, id: string, client?: PoolClient): Promise<boolean> {
    const binding = await this.owned(owner, id, client);
    return (await this.registry.get(binding, client))?.registered === true;
  }

  async preferredAccount(owner: WhatsAppOwner): Promise<string | undefined> {
    await this.initialize();
    return this.registry.preferredAccount(owner);
  }

  async state(
    owner: WhatsAppOwner,
    id: string,
    client?: PoolClient,
  ): Promise<WhatsAppConnectionState> {
    const binding = await this.pairingOwned(owner, id, client);
    const value = await this.registry.get(binding, client);
    return value
      ? value.state
      : { accountId: id, phase: 'idle', desiredRunning: false, verifiedConnected: false };
  }

  /** Sender requires an active provider-confirmed receiver, not merely a saved session. */
  async assertReady(
    binding: WhatsAppBinding,
    client?: PoolClient,
    access?: WhatsAppOperationAccess,
  ): Promise<void> {
    if (this.jobs.get(binding.accountId)?.stopping)
      throw new FoundationError('WHATSAPP_CONNECTION_NOT_READY');
    let current: WhatsAppBinding;
    if (access) {
      operationOwner(binding, access);
      const connection = client ?? (await this.options.pool.connect());
      try {
        await access.assertAccount(connection);
      } finally {
        if (!client) connection.release();
      }
      current = binding;
    } else {
      current = await this.owned(binding, binding.accountId, client);
    }
    if (
      current.storePath !== binding.storePath ||
      current.riverUserId !== binding.riverUserId ||
      current.tenantId !== binding.tenantId ||
      current.accountId !== binding.accountId
    )
      throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    const record = await this.registry.get(current, client);
    if (!record?.authenticated || !record.state.desiredRunning || !record.state.verifiedConnected)
      throw new FoundationError('WHATSAPP_CONNECTION_NOT_READY');
  }

  /** Native forward has no receiver IPC; reserve the verified receiver and its store until dispatch ends. */
  async withForward<T>(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    run: (assertReady: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    await this.assertReady(binding);
    return this.withMediaDownload(binding, authorize, async () => {
      const operation = this.operations.get(binding.accountId);
      if (!operation?.reserved) throw new FoundationError('WHATSAPP_CONNECTION_NOT_READY');
      const client = await this.options.pool.connect();
      const locks: string[] = [];
      const check = async () => {
        if (
          this.closing ||
          operation.cancelResume ||
          operation.failure ||
          this.operations.get(binding.accountId) !== operation
        )
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
        await authorize(client);
        await this.options.authorizeBackground(binding, client);
        const current = await this.owned(binding, binding.accountId, client);
        if (current.storePath !== binding.storePath)
          throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
        const record = await this.registry.get(current, client);
        if (
          !record?.authenticated ||
          !record.state.desiredRunning ||
          record.state.phase !== 'stopped' ||
          record.state.verifiedConnected
        )
          throw new FoundationError('WHATSAPP_CONNECTION_NOT_READY');
        if (this.closing || operation.cancelResume || operation.failure)
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      };
      let outcome: { ok: true; value: T } | { ok: false; error: unknown };
      try {
        const canonical = await realpath(binding.storePath);
        for (const path of new Set([binding.storePath, canonical])) {
          const lockKey = JSON.stringify([
            'leaf_whatsapp.receiver',
            process.platform === 'win32' ? path.toLowerCase() : path,
          ]);
          const result = await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
            [lockKey],
          );
          if (result.rows[0]?.locked !== true)
            throw new FoundationError('WHATSAPP_CONNECTION_RUNNING');
          locks.push(lockKey);
        }
        await check();
        outcome = { ok: true, value: await run(check) };
      } catch (error) {
        outcome = { ok: false, error };
      }
      try {
        await this.releaseForward(client, locks);
      } catch (releaseError) {
        if (outcome.ok) throw releaseError;
        this.options.reportFailure('WHATSAPP_CONNECTION_UNLOCK_FAILED');
      }
      if (!outcome.ok) throw outcome.error;
      return outcome.value;
    });
  }

  private async releaseForward(client: PoolClient, locks: readonly string[]): Promise<void> {
    let discard = false;
    try {
      for (const lock of locks) {
        const result = await client.query<{ unlocked: boolean }>(
          'SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',
          [lock],
        );
        if (result.rows[0]?.unlocked !== true)
          throw new FoundationError('WHATSAPP_CONNECTION_UNLOCK_FAILED');
      }
    } catch (error) {
      discard = true;
      const failure = new FoundationError('WHATSAPP_CONNECTION_UNLOCK_FAILED');
      failure.cause = error;
      throw failure;
    } finally {
      client.release(discard);
    }
  }

  async connect(
    owner: WhatsAppOwner,
    id: string,
    authorize: ConnectionAuthorize,
  ): Promise<WhatsAppConnectionState> {
    const resolvePairingBinding = this.pairingOwned.bind(this);
    const binding = await resolvePairingBinding(owner, id);
    await this.launch(
      binding,
      this.authorizeBinding(owner, id, binding, authorize, resolvePairingBinding),
      false,
    );
    return this.state(owner, id);
  }

  /** Resume a previously authenticated private receiver without permitting QR pairing. */
  async resumePrivateReceiving(
    owner: WhatsAppOwner,
    id: string,
    authorize: ConnectionAuthorize,
  ): Promise<WhatsAppConnectionState> {
    const binding = await this.owned(owner, id);
    await this.registry.enableAuthenticated(
      binding,
      this.authorizeBinding(owner, id, binding, authorize),
    );
    try {
      await this.launch(
        binding,
        this.authorizeBinding(owner, id, binding, authorize),
        true,
        undefined,
        true,
      );
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'WHATSAPP_CONNECTION_AUTH_REQUIRED') {
        await this.registry.disable(binding, this.authorizeBinding(owner, id, binding, authorize));
      }
      throw error;
    }
    return this.state(owner, id);
  }

  async disconnect(
    owner: WhatsAppOwner,
    id: string,
    authorize: ConnectionAuthorize,
  ): Promise<WhatsAppConnectionState> {
    const binding = await this.owned(owner, id);
    let cancelledOperation: ReceiverOperation | undefined;
    await this.registry.disable(binding, async (client) => {
      await this.authorizeBinding(owner, id, binding, authorize)(client);
      const operation = this.operations.get(id);
      if (operation) {
        operation.cancelResume = true;
        cancelledOperation = operation;
      }
    });
    const starting = this.starting.get(id);
    if (starting) {
      try {
        await starting;
      } catch (error) {
        // The download still rejects its cancelled restart. Stop itself may
        // complete after its own authorized cancellation prevented that spawn.
        if (
          !(error instanceof FoundationError) ||
          error.code !== 'WHATSAPP_CONNECTION_STOPPED' ||
          !cancelledOperation?.cancelResume
        )
          throw error;
        this.options.reportFailure(error.code);
      }
    }
    const job = this.jobs.get(id);
    if (job) await this.stop(job, 'stopped');
    await this.operations.get(id)?.settled;
    return this.state(owner, id);
  }

  async cancelPairingAccount(
    owner: WhatsAppOwner,
    id: string,
    authorize: ConnectionAuthorize,
  ): Promise<WhatsAppConnectionState> {
    const resolvePairingBinding = this.pairingOwned.bind(this);
    const binding = await resolvePairingBinding(owner, id);
    const current = await this.registry.get(binding);
    if (!current || current.authenticated || current.state.phase !== 'pairing')
      throw new FoundationError('WHATSAPP_CONNECTION_PAIRING_NOT_CANCELLABLE');
    await this.registry.cancelPairing(
      binding,
      this.authorizeBinding(owner, id, binding, authorize, resolvePairingBinding),
    );
    const starting = this.starting.get(id);
    if (starting) {
      try {
        await starting;
      } catch (error) {
        if (!(error instanceof FoundationError) || error.code !== 'WHATSAPP_CONNECTION_STOPPED')
          throw error;
      }
    }
    const job = this.jobs.get(id);
    if (job?.pairingProcess) await this.stop(job, 'stopped');
    return this.state(owner, id);
  }

  /** Serialize every uncached download; pause only this worker's verified local receiver. */
  async withMediaDownload<T>(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    run: () => Promise<T>,
    /** Optional request-scoped resolver for read grants broader than direct ownership. */
    resolveAuthorizedBinding?: (client: PoolClient) => Promise<WhatsAppBinding>,
  ): Promise<T> {
    if (this.closing) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    if (this.operations.has(binding.accountId))
      throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
    let settle!: () => void;
    const operation: ReceiverOperation = {
      settled: new Promise<void>((resolve) => {
        settle = resolve;
      }),
      cancelResume: false,
      reserved: false,
    };
    this.operations.set(binding.accountId, operation);
    try {
      const job = this.jobs.get(binding.accountId);
      const assertCurrentBinding = async (client: PoolClient) => {
        const current = resolveAuthorizedBinding
          ? await resolveAuthorizedBinding(client)
          : await this.owned(binding, binding.accountId, client);
        if (
          current.tenantId !== binding.tenantId ||
          current.riverUserId !== binding.riverUserId ||
          current.accountId !== binding.accountId
        )
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        if (current.storePath !== binding.storePath)
          throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
        if (!resolveAuthorizedBinding) await authorize(client);
      };
      if (!job) {
        if (this.starting.has(binding.accountId))
          throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
        const client = await this.options.pool.connect();
        try {
          await assertCurrentBinding(client);
          const row = await this.registry.get(binding, client);
          if (row?.state.desiredRunning)
            throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
        } finally {
          client.release();
        }
        if (this.closing || operation.cancelResume)
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
        // No previously desired receiver is started here. A concurrent external
        // receiver is still fenced by retrieve's PostgreSQL store lock.
        return await run();
      }
      const client = await this.options.pool.connect();
      try {
        await assertCurrentBinding(client);
        if (this.localReceiver(binding) !== job)
          throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
        await this.options.authorizeBackground(binding, client);
        const row = await this.registry.get(binding, client);
        if (!row?.authenticated || !row.state.desiredRunning || !row.state.verifiedConnected)
          throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
        if (!(await this.registry.heartbeat(binding, job.token, job.client)))
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
        await authorize(client);
        if (this.closing || operation.cancelResume || this.localReceiver(binding) !== job)
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      } finally {
        client.release();
      }
      operation.reserved = true;
      await this.stop(job, 'stopped');
      let outcome: { ok: true; value: T } | { ok: false; error: unknown };
      try {
        if (this.closing) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
        const captureFailure = await this.drainCapture(job, operation);
        if (operation.failure) {
          if (!retryableReceiverFailures.has(operation.failure))
            await this.registry.disable(binding, authorize);
          throw new FoundationError(operation.failure);
        }
        if (captureFailure && captureFailure !== 'WHATSAPP_CONNECTION_STOPPED') {
          throw new FoundationError(captureFailure);
        }
        if (this.closing || operation.cancelResume)
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
        // Pausing this receiver can retire its in-flight capture. The media
        // operation must still run and perform its own request authorization;
        // a cancelled capture is never evidence that a download succeeded.
        outcome = { ok: true, value: await run() };
      } catch (error) {
        outcome = { ok: false, error };
      }
      try {
        await this.resumeAfterOperation(binding, operation);
      } catch (resumeError) {
        // A failed restart must never replace an uncertain external-send result.
        // Report both failures; a successful run still rejects on restart failure.
        if (outcome.ok) throw resumeError;
        this.options.reportFailure(this.code(resumeError));
      }
      if (!outcome.ok) throw outcome.error;
      return outcome.value;
    } finally {
      this.operations.delete(binding.accountId);
      settle();
    }
  }

  private localReceiver(binding: WhatsAppBinding): Job {
    const job = this.jobs.get(binding.accountId);
    if (
      !job ||
      !job.connected ||
      job.stopping ||
      job.transitioning ||
      job.pairingProcess ||
      job.pairingCheck ||
      job.binding.tenantId !== binding.tenantId ||
      job.binding.storePath !== binding.storePath
    )
      throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
    return job;
  }

  private async resumeAfterOperation(
    binding: WhatsAppBinding,
    operation: ReceiverOperation,
  ): Promise<void> {
    if (operation.failure) throw new FoundationError(operation.failure);
    if (this.closing || operation.cancelResume) return;
    const row = await this.registry.get(binding);
    if (!row?.state.desiredRunning) return;
    const receiverBinding = this.options.resolveRecoveryBinding
      ? await this.options.resolveRecoveryBinding(await this.resolveBindings(), row.binding)
      : row.binding;
    await this.launch(
      receiverBinding,
      async () => {
        // Reception was consented independently of the downloading request's
        // login lifetime. The attachment still requires request authorization.
        const client = await this.options.pool.connect();
        try {
          await this.options.authorizeBackground(binding, client);
          const current = await this.registry.get(receiverBinding, client);
          if (current?.binding.storePath !== receiverBinding.storePath)
            throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
          if (
            this.closing ||
            operation.cancelResume ||
            !current?.authenticated ||
            !current.state.desiredRunning
          )
            throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
        } finally {
          client.release();
        }
      },
      true,
      operation,
    );
  }

  /** Resume a verified company receiver from server policy without initiating QR pairing. */
  async resumeCompanyReceiver(tenantId: string, accountId: string): Promise<void> {
    if (this.closing) return;
    if (this.jobs.has(accountId) || this.starting.has(accountId) || this.operations.has(accountId))
      return;
    const matches = (await this.registry.bindings()).filter(
      (binding) => binding.tenantId === tenantId && binding.accountId === accountId,
    );
    if (matches.length !== 1) throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    const binding: WhatsAppBinding = { ...matches[0], companyLine: true };
    const authorize: ConnectionAuthorize = async (client) => {
      await this.options.authorizeBackground(binding, client);
      const row = await this.registry.get(binding, client);
      if (!row?.authenticated || row.binding.storePath !== binding.storePath)
        throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    };
    await this.launch(binding, authorize, false);
  }

  /** Logout hook cancels only unfinished pairing; previously consented reception stays running. */
  async cancelPairing(owner: WhatsAppOwner): Promise<void> {
    const jobs = [...this.jobs.values()].filter(
      (job) =>
        job.pairingCheck &&
        job.binding.tenantId === owner.tenantId &&
        job.binding.riverUserId === owner.riverUserId,
    );
    await Promise.all(jobs.map((job) => this.stop(job, 'failed', 'SESSION_INVALID')));
  }

  /** Recover only rows that still have durable user consent and provider authentication. */
  recover(): Promise<void> {
    if (this.closing) return Promise.resolve();
    if (this.recoveryPass) return this.recoveryPass;
    if (Date.now() < this.recoveryPassRetryAt) return Promise.resolve();
    if (!this.closing && !this.recoveryTimer) {
      this.recoveryTimer = setInterval(() => {
        void this.recover().catch(() => this.reportRecoveryCode('WHATSAPP_RECOVERY_PASS_FAILED'));
      }, heartbeatIntervalMs);
      this.recoveryTimer.unref();
    }
    const pass = this.runRecovery()
      .then(() => {
        this.recoveryPassFailures = 0;
        this.recoveryPassRetryAt = 0;
      })
      .catch((error: unknown) => {
        this.recoveryPassFailures += 1;
        const delay = Math.min(heartbeatIntervalMs * 2 ** this.recoveryPassFailures, 60000);
        this.recoveryPassRetryAt = Date.now() + delay;
        throw error;
      })
      .finally(() => {
        if (this.recoveryPass === pass) this.recoveryPass = undefined;
      });
    this.recoveryPass = pass;
    return pass;
  }

  private async runRecovery(): Promise<void> {
    await this.observeRecoveryStage(true, 'WHATSAPP_RECOVERY_REGISTRY_FAILED', () =>
      this.initialize(),
    );
    const bindings = await this.observeRecoveryStage(
      true,
      'WHATSAPP_RECOVERY_BINDINGS_FAILED',
      () => this.resolveBindings(),
    );
    const rows = await this.observeRecoveryStage(true, 'WHATSAPP_RECOVERY_LIST_FAILED', () =>
      this.registry.recoverable(),
    );
    const recoverableAccountIds = new Set(rows.map((row) => row.binding.accountId));
    for (const accountId of this.recoveryFailures.keys())
      if (!recoverableAccountIds.has(accountId)) this.recoveryFailures.delete(accountId);
    for (const row of rows) {
      if (this.closing) return;
      if (
        this.jobs.has(row.binding.accountId) ||
        this.starting.has(row.binding.accountId) ||
        this.operations.has(row.binding.accountId)
      )
        continue;
      if (this.isRecoveryCoolingDown(row.binding.accountId)) continue;
      let binding: WhatsAppBinding;
      try {
        binding = await this.observeRecoveryStage(true, 'WHATSAPP_RECOVERY_OWNER_FAILED', () =>
          this.options.resolveRecoveryBinding
            ? this.options.resolveRecoveryBinding(bindings, row.binding)
            : Promise.resolve(ownedWhatsAppBinding(bindings, row.binding, row.binding.accountId)),
        );
      } catch (error) {
        if (this.closing) return;
        if (!(error instanceof FoundationError)) throw error;
        this.recordRecoveryFailure(row.binding.accountId);
        this.reportRecoveryCode('WHATSAPP_RECOVERY_ROW_FAILED');
        continue;
      }
      try {
        await this.launch(
          binding,
          (client) => this.options.authorizeBackground(binding, client),
          true,
        );
      } catch (error) {
        if (this.closing) return;
        if (!(error instanceof FoundationError)) {
          this.reportRecoveryCode('WHATSAPP_RECOVERY_LAUNCH_FAILED');
          throw error;
        }
        this.recordRecoveryFailure(row.binding.accountId);
        this.reportRecoveryCode(this.code(error));
      }
    }
  }

  private isRecoveryCoolingDown(accountId: string): boolean {
    return (this.recoveryFailures.get(accountId)?.retryAt ?? 0) > Date.now();
  }

  private recordRecoveryFailure(accountId: string): void {
    const previous = this.recoveryFailures.get(accountId);
    if (previous && previous.retryAt > Date.now()) return;
    const attempts = (previous?.attempts ?? 0) + 1;
    const delay = Math.min(heartbeatIntervalMs * 2 ** attempts, 60000);
    this.recoveryFailures.set(accountId, { attempts, retryAt: Date.now() + delay });
  }

  private reportRecoveryCode(code: string): void {
    try {
      this.options.reportFailure(code);
    } catch {
      process.emitWarning(
        JSON.stringify({ event: 'leaf_failure_reporter_failed', failureCode: code }),
        { code: 'LEAF_FAILURE_REPORTER_FAILED' },
      );
    }
  }

  private async observeRecoveryStage<T>(
    recovery: boolean,
    code: RecoveryStageCode,
    run: () => Promise<T> | T,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (recovery) this.reportRecoveryCode(code);
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    if (this.recoveryTimer) clearInterval(this.recoveryTimer);
    this.recoveryTimer = undefined;
    for (const operation of this.operations.values()) operation.cancelResume = true;
    let recoveryFailed = false;
    try {
      await this.recoveryPass;
    } catch {
      recoveryFailed = true;
    }
    await Promise.allSettled([...this.starting.values()]);
    const results = await Promise.allSettled(
      [...this.jobs.values()].map((job) => this.stop(job, 'stopped', undefined, true)),
    );
    await Promise.all([...this.operations.values()].map((operation) => operation.settled));
    if (results.some((result) => result.status === 'rejected'))
      throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
    if (recoveryFailed) throw new FoundationError('WHATSAPP_CONNECTION_SHUTDOWN_RECOVERY_FAILED');
  }

  private async prepareStore(row: ConnectionRecord): Promise<void> {
    assertWhatsAppStorePath(row.binding.storePath);
    if (!row.registered) {
      await realpath(row.binding.storePath);
      return;
    }
    await mkdir(this.options.config.storeRoot, { recursive: true, mode: 0o700 });
    const root = await realpath(this.options.config.storeRoot);
    const expected = join(this.options.config.storeRoot, row.binding.accountId);
    if (resolve(expected) !== resolve(row.binding.storePath))
      throw new FoundationError('WHATSAPP_CONNECTION_STORE_INVALID');
    await mkdir(row.binding.storePath, { recursive: true, mode: 0o700 });
    const path = await realpath(row.binding.storePath);
    const child = relative(root, path);
    if (
      !child ||
      child.startsWith('..') ||
      isAbsolute(child) ||
      path !== join(root, row.binding.accountId)
    )
      throw new FoundationError('WHATSAPP_CONNECTION_STORE_INVALID');
  }

  private async launch(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    recovery: boolean,
    operation?: ReceiverOperation,
    authenticatedOnly = false,
  ): Promise<void> {
    if (this.closing) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    const active = this.operations.get(binding.accountId);
    if (active && active !== operation) throw new FoundationError('WHATSAPP_CONNECTION_RUNNING');
    if (this.jobs.has(binding.accountId) || this.starting.has(binding.accountId))
      throw new FoundationError('WHATSAPP_CONNECTION_RUNNING');
    const receivers = new Set([
      ...this.jobs.keys(),
      ...this.starting.keys(),
      ...[...this.operations.entries()].filter(([, value]) => value.reserved).map(([id]) => id),
    ]);
    if (!receivers.has(binding.accountId) && receivers.size >= this.options.config.maxReceivers)
      throw new FoundationError('WHATSAPP_CONNECTION_CAPACITY');
    const start = this.start(binding, authorize, recovery, operation, authenticatedOnly);
    this.starting.set(binding.accountId, start);
    try {
      await start;
    } finally {
      this.starting.delete(binding.accountId);
    }
  }

  private async start(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    recovery: boolean,
    operation?: ReceiverOperation,
    authenticatedOnly = false,
  ): Promise<void> {
    await this.observeRecoveryStage(recovery, 'WHATSAPP_RECOVERY_EXECUTABLE_FAILED', () =>
      verifyWhatsAppExecutable(this.options.config),
    );
    const row = recovery
      ? await this.observeRecoveryStage(recovery, 'WHATSAPP_RECOVERY_ROW_FAILED', () =>
          this.registry.get(binding),
        )
      : await this.registry.enable(
          binding,
          authorize,
          binding.companyLine === true || binding.privateLine === true,
        );
    if (!row || !row.state.desiredRunning || this.closing) {
      if (recovery) this.reportRecoveryCode('WHATSAPP_RECOVERY_ROW_FAILED');
      throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    }
    if (authenticatedOnly && !row.authenticated)
      throw new FoundationError('WHATSAPP_CONNECTION_AUTH_REQUIRED');
    // This path is reached only after the authenticated owner explicitly starts
    // the connection. An unverified account needs QR pairing before it can send;
    // startup recovery remains limited to rows already marked authenticated.
    const pairingProcess = !row.authenticated;
    const startsRestartGap =
      recovery &&
      row.state.lastConnectedAt !== undefined &&
      (!row.state.recovery || row.state.recovery.status === 'archive_captured');
    const lease = await this.observeRecoveryStage(recovery, 'WHATSAPP_RECOVERY_CLAIM_FAILED', () =>
      this.registry.claim(binding, authorize),
    );
    let child: ChildProcessWithoutNullStreams;
    try {
      await this.observeRecoveryStage(recovery, 'WHATSAPP_RECOVERY_STORE_FAILED', () =>
        this.prepareStore(row),
      );
      await this.observeRecoveryStage(recovery, 'WHATSAPP_RECOVERY_AUTHORIZATION_FAILED', () =>
        this.withPoolClient(authorize),
      );
      if (this.closing) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      const heartbeat = await this.observeRecoveryStage(
        recovery,
        'WHATSAPP_RECOVERY_HEARTBEAT_FAILED',
        () => this.registry.heartbeat(binding, lease.token, lease.client),
      );
      if (!heartbeat) {
        if (recovery) this.reportRecoveryCode('WHATSAPP_RECOVERY_HEARTBEAT_FAILED');
        throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      }
      if (startsRestartGap) {
        await this.options.authorizeBackground(binding, lease.client);
        await this.registry.updateRecovery(binding, lease.token, lease.client, {
          type: 'gap_detected',
          at: new Date().toISOString(),
        });
        await this.options.authorizeBackground(binding, lease.client);
      }
      if (this.closing || operation?.cancelResume)
        throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      try {
        child = spawnWhatsAppReceiver(this.options.config, binding.storePath, pairingProcess);
      } catch (error) {
        if (recovery) this.reportRecoveryCode('WHATSAPP_RECOVERY_SPAWN_FAILED');
        throw error;
      }
    } catch (error) {
      const shutdownCancellation =
        this.closing &&
        error instanceof FoundationError &&
        error.code === 'WHATSAPP_CONNECTION_STOPPED';
      const errorCode = this.code(error);
      const recoverableFailure = row.authenticated && retryableReceiverFailures.has(errorCode);
      await this.observeRecoveryStage(recovery, 'WHATSAPP_RECOVERY_FINISH_FAILED', () =>
        this.registry.finish(
          binding,
          lease.token,
          lease.client,
          shutdownCancellation || recoverableFailure ? 'stopped' : 'failed',
          errorCode,
        ),
      );
      throw error;
    }
    let resolve!: () => void;
    const done = new Promise<void>((res) => {
      resolve = res;
    });
    const job: Job = {
      ...lease,
      binding,
      child,
      done,
      resolve,
      connected: false,
      stopping: false,
      draining: false,
      spawnFailed: false,
      pairingCheck: recovery ? undefined : authorize,
      pairingDeadline: Date.now() + pairingTimeoutMs,
      pending: Promise.resolve(),
      queued: 0,
      clientError: () => this.fail(job, 'WHATSAPP_CONNECTION_LEASE_LOST'),
      pairingProcess,
      transitioning: false,
      detachProcess: () => {},
      processGeneration: 0,
      heartbeatPending: false,
      authorizationPending: false,
      authenticated: row.authenticated,
      recoveryFailureRecorded: false,
      recoveryPending:
        startsRestartGap ||
        (row.state.recovery !== undefined && row.state.recovery.status !== 'archive_captured'),
      offlineReplayCompleted: false,
      captureAfterRecoveryReplay: false,
    };
    this.jobs.set(binding.accountId, job);
    this.attachProcess(job);
    lease.client.on('error', job.clientError);
    if (pairingProcess) {
      job.expiry = setTimeout(() => {
        void this.stop(job, 'expired', 'WHATSAPP_CONNECTION_PAIRING_EXPIRED').catch((error) =>
          this.options.reportFailure(this.code(error)),
        );
      }, pairingTimeoutMs);
    }
    job.heartbeat = setInterval(() => {
      void this.heartbeat(job);
      void this.authorizeReceiver(job);
    }, heartbeatIntervalMs);
    job.captureTimer = setInterval(() => this.requestCapture(job), 3000);
    job.expiry?.unref();
    job.heartbeat.unref();
    job.captureTimer.unref();
  }

  private attachProcess(job: Job): void {
    const child = job.child;
    const generation = ++job.processGeneration;
    const decoder = new WhatsAppEventDecoder();
    child.stdout.resume();
    const data = (chunk: Buffer) => {
      try {
        for (const event of decoder.push(chunk)) {
          if (
            [
              'qr_code',
              'connected',
              'disconnected',
              'stream_replaced',
              'stale',
              'error',
              'logged_out',
              'event_handler_panic',
              'warning',
              'offline_sync_preview',
              'offline_sync_completed',
            ].includes(event.event)
          )
            this.enqueue(job, () =>
              job.processGeneration === generation ? this.event(job, event) : Promise.resolve(),
            );
        }
      } catch (error) {
        this.fail(job, this.code(error));
      }
    };
    const error = () => {
      job.spawnFailed = child.pid === undefined;
      this.fail(job, 'WHATSAPP_CONNECTION_PROCESS_FAILED');
    };
    const close = () => {
      if (!job.stopping && !job.transitioning && child === job.child)
        this.fail(job, 'WHATSAPP_CONNECTION_PROCESS_EXITED');
    };
    child.stderr.on('data', data);
    child.on('error', error);
    child.on('close', close);
    job.detachProcess = () => {
      child.stderr.off('data', data);
      child.off('error', error);
      child.off('close', close);
    };
  }

  private async heartbeat(job: Job): Promise<void> {
    if (job.stopping) return;
    if (job.heartbeatPending) {
      if (
        job.heartbeatStartedAt !== undefined &&
        Date.now() - job.heartbeatStartedAt >= receiverOperationTimeoutMs
      )
        this.fail(job, 'WHATSAPP_CONNECTION_HEARTBEAT_TIMEOUT');
      return;
    }
    job.heartbeatPending = true;
    job.heartbeatStartedAt = Date.now();
    try {
      if (!(await this.registry.heartbeat(job.binding, job.token, job.client)))
        throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    } catch (error) {
      if (!job.stopping) this.fail(job, this.code(error));
    } finally {
      job.heartbeatPending = false;
      job.heartbeatStartedAt = undefined;
    }
  }

  private async authorizeReceiver(job: Job): Promise<void> {
    if (job.stopping) return;
    if (job.authorizationPending) {
      if (
        job.authorizationStartedAt !== undefined &&
        Date.now() - job.authorizationStartedAt >= receiverOperationTimeoutMs
      ) {
        job.authorizationClient?.release(true);
        job.authorizationClient = undefined;
        this.fail(job, 'WHATSAPP_CONNECTION_AUTHORIZATION_TIMEOUT');
      }
      return;
    }
    job.authorizationPending = true;
    job.authorizationStartedAt = Date.now();
    try {
      const client = await this.options.pool.connect();
      job.authorizationClient = client;
      if (job.stopping) return;
      if (job.pairingCheck) await job.pairingCheck(client);
      await this.options.authorizeBackground(job.binding, client);
    } catch (error) {
      if (!job.stopping) this.fail(job, this.code(error));
    } finally {
      const client = job.authorizationClient;
      job.authorizationClient = undefined;
      if (client) client.release();
      job.authorizationPending = false;
      job.authorizationStartedAt = undefined;
    }
  }

  private enqueue(job: Job, run: () => Promise<void>): void {
    if (job.stopping) return;
    if (job.queued >= 128) {
      this.fail(job, 'WHATSAPP_CONNECTION_EVENT_BACKLOG');
      return;
    }
    job.queued++;
    job.pending = job.pending
      .then(async () => {
        if (!job.stopping) await run();
      })
      .catch((error) => {
        if (!job.stopping) this.fail(job, this.code(error));
      })
      .finally(() => {
        job.queued--;
      });
  }

  private async event(job: Job, event: ConnectionEvent): Promise<void> {
    await this.withPoolClient(async (client) => {
      if (job.pairingCheck) await job.pairingCheck(client);
      await this.options.authorizeBackground(job.binding, client);
      if (job.stopping) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      await this.handleEvent(job, event, client);
    }, 'WHATSAPP_CONNECTION_EVENT_TIMEOUT');
  }

  private async handleEvent(job: Job, event: ConnectionEvent, client: PoolClient): Promise<void> {
    switch (event.event) {
      case 'qr_code':
        if (job.connected || !event.code)
          throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
        await this.registry.observe(job.binding, job.token, job.client, 'pairing', {
          code: event.code,
          expiresAt: new Date(Math.min(Date.now() + qrTtlMs, job.pairingDeadline)),
        });
        break;
      case 'connected':
        if (job.pairingProcess) {
          if (job.pairingCheck) await job.pairingCheck(client);
          job.transitioning = true;
          await this.stopChild(job);
          job.detachProcess();
          await this.options.verifyConnectedIdentity?.(job.binding, client);
          if (job.pairingCheck) await job.pairingCheck(client);
          if (job.expiry) clearTimeout(job.expiry);
          job.expiry = undefined;
          await this.registry.authenticated(job.binding, job.token, job.client);
          job.authenticated = true;
          if (job.stopping || !(await this.registry.heartbeat(job.binding, job.token, job.client)))
            throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
          await verifyWhatsAppExecutable(this.options.config);
          if (job.pairingCheck) await job.pairingCheck(client);
          if (job.stopping) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
          job.child = spawnWhatsAppReceiver(this.options.config, job.binding.storePath, false);
          job.processStop = undefined;
          job.pairingProcess = false;
          job.spawnFailed = false;
          this.attachProcess(job);
          job.transitioning = false;
          break;
        }
        await this.options.verifyConnectedIdentity?.(job.binding, client);
        await this.registry.observe(job.binding, job.token, job.client, 'connected');
        if (job.pairingCheck) await job.pairingCheck(client);
        job.connected = true;
        job.authenticated = true;
        this.recoveryFailures.delete(job.binding.accountId);
        job.pairingCheck = undefined;
        if (job.expiry) clearTimeout(job.expiry);
        if (job.recoveryPending) {
          await this.registry.updateRecovery(job.binding, job.token, job.client, {
            type: 'reconnected',
            at: new Date().toISOString(),
            replayCompleted: job.offlineReplayCompleted,
          });
          // Continue ordinary archive capture as soon as the receiver reconnects.
          // wacli may omit or delay offline_sync_completed (including when the replay
          // backlog is empty), so receiving must not wait for that notification.
          this.requestCapture(job);
        } else {
          this.requestCapture(job);
        }
        break;
      case 'disconnected':
      case 'stream_replaced':
      case 'stale':
        // Providers can repeat a disconnect notification while they remain offline.
        // Only a real connected -> disconnected transition starts a new gap record.
        // This keeps the original timestamp and avoids erasing replay progress on
        // duplicate notifications for the same outage.
        {
          const beganDisconnect = job.connected;
          job.connected = false;
          if (!beganDisconnect) break;
          job.recoveryPending = true;
          job.offlineReplayCompleted = false;
          job.captureAfterRecoveryReplay = false;
          await this.registry.updateRecovery(job.binding, job.token, job.client, {
            type: 'gap_detected',
            at: new Date().toISOString(),
          });
          await this.registry.observe(job.binding, job.token, job.client, 'reconnecting');
        }
        break;
      case 'offline_sync_preview':
        if (job.recoveryPending && event.offlineSyncPreview) {
          await this.registry.updateRecovery(job.binding, job.token, job.client, {
            type: 'replay_announced',
            preview: event.offlineSyncPreview,
          });
        }
        break;
      case 'offline_sync_completed':
        if (job.recoveryPending && event.offlineSyncCount !== undefined) {
          job.offlineReplayCompleted = true;
          await this.registry.updateRecovery(job.binding, job.token, job.client, {
            type: 'replay_received',
            count: event.offlineSyncCount,
            at: new Date().toISOString(),
          });
          if (job.connected) this.requestCapture(job);
        }
        break;
      case 'error':
        this.options.reportFailure('WHATSAPP_CONNECTION_PROVIDER_EVENT_ERROR');
        throw new FoundationError('WHATSAPP_CONNECTION_PROVIDER_FAILED');
      case 'logged_out':
        this.options.reportFailure('WHATSAPP_CONNECTION_PROVIDER_EVENT_LOGGED_OUT');
        throw new FoundationError('WHATSAPP_CONNECTION_PROVIDER_FAILED');
      case 'event_handler_panic':
        this.options.reportFailure('WHATSAPP_CONNECTION_PROVIDER_EVENT_HANDLER_PANIC');
        throw new FoundationError('WHATSAPP_CONNECTION_PROVIDER_FAILED');
      case 'warning':
        // Pinned wacli v0.20.0: sync.go warns after a stored unsupported payload;
        // sync_recovery.go continues after supplementary app-state sync failure;
        // internal/wa/logger.go marks even failed Signal attempts as diagnostics.
        // Encrypted edits for another chat, failed encrypted-edit decryption, and
        // undecryptable messages are message-local; none proves a provider disconnect.
        // Preserve their diagnostics without stopping reception or claiming the content arrived.
        // These never prove full content/app-state recovery or verify connectivity.
        if (
          [
            'unhandled_message_payload',
            'app_state_sync_failed',
            'libsignal_diagnostic',
            'encrypted_edit_chat_mismatch',
            'encrypted_edit_decrypt_failed',
            'undecryptable_message',
          ].includes(event.code ?? '')
        ) {
          this.options.reportFailure(
            `WHATSAPP_CONNECTION_PROVIDER_WARNING_${event.code!.toUpperCase()}`,
          );
          break;
        }
        if (!['sync_storage_uncapped', 'auth_connect_retry'].includes(event.code ?? '')) {
          // Surface only a bounded provider identifier, never message/QR/contact payloads.
          const code = /^[a-z0-9_]{1,64}$/.test(event.code ?? '')
            ? event.code!.toUpperCase()
            : 'UNSPECIFIED';
          throw new FoundationError(`WHATSAPP_CONNECTION_PROVIDER_WARNING_${code}`);
        }
        break;
    }
  }

  private requestCapture(job: Job): void {
    if ((job.stopping || !job.connected) && !job.draining) return;
    if (job.capturing) {
      if (job.recoveryPending && job.offlineReplayCompleted) job.captureAfterRecoveryReplay = true;
      return;
    }
    const capturesAfterRecoveryReplay = job.recoveryPending && job.offlineReplayCompleted;
    const startedDraining = job.draining;
    job.captureFailure = undefined;
    let captureAuthorizationFailed = false;
    const authorize: ConnectionAuthorize = async (client) => {
      try {
        await this.options.authorizeBackground(job.binding, client);
        const row = await this.registry.get(job.binding, client);
        if ((job.stopping && !job.draining) || !row?.state.desiredRunning)
          throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      } catch (error) {
        captureAuthorizationFailed = true;
        throw error;
      }
    };
    job.capturing = Promise.resolve()
      .then(async () => {
        await this.registry.captureState(
          job.binding,
          job.token,
          job.client,
          job.draining ? 'draining' : 'capturing',
        );
        return this.options.capture(job.binding, authorize);
      })
      .then(async (result) => {
        if (!result) throw new FoundationError('WHATSAPP_RECOVERY_CAPTURE_SUMMARY_UNAVAILABLE');
        let capturePhase: 'idle' | 'draining' | 'drained' = 'idle';
        if (startedDraining) capturePhase = 'drained';
        else if (job.draining) capturePhase = 'draining';
        await this.registry.captureState(
          job.binding,
          job.token,
          job.client,
          capturePhase,
          result.sourceCursor,
        );
        if (capturesAfterRecoveryReplay) {
          await this.withPoolClient(async (client) => {
            await this.options.authorizeBackground(job.binding, client);
            await this.registry.updateRecovery(job.binding, job.token, job.client, {
              type: 'archive_captured',
              captured: result.captured,
              reconciled: result.reconciled,
              sourceCursor: result.sourceCursor,
              at: new Date().toISOString(),
            });
            await this.options.authorizeBackground(job.binding, client);
          });
          job.recoveryPending = false;
        }
        job.reportedCaptureFailure = undefined;
      })
      .catch(async (error) => {
        if (capturesAfterRecoveryReplay && !job.stopping) {
          const code = this.code(error);
          try {
            await this.withPoolClient(async (client) => {
              await this.options.authorizeBackground(job.binding, client);
              await this.registry.updateRecovery(job.binding, job.token, job.client, {
                type: 'capture_failed',
                errorCode: code,
              });
              await this.options.authorizeBackground(job.binding, client);
            });
          } catch {
            this.options.reportFailure('WHATSAPP_RECOVERY_STATUS_UPDATE_FAILED');
          }
        }
        job.captureAfterRecoveryReplay = false;
        if (job.draining) {
          const code = this.code(error);
          job.captureFailure = code;
          this.options.reportFailure(code);
          await this.registry.captureState(
            job.binding,
            job.token,
            job.client,
            'failed',
            undefined,
            code,
          );
          return;
        }
        if (job.stopping) {
          const code = this.code(error);
          job.captureFailure = code;
          const operation = this.operations.get(job.binding.accountId);
          if (
            operation?.reserved &&
            code !== 'WHATSAPP_CONNECTION_STOPPED' &&
            (captureAuthorizationFailed || !isArchiveCaptureFailure(error))
          ) {
            operation.failure = code;
            operation.cancelResume = true;
          }
          return;
        }
        if (error instanceof FoundationError && error.code === 'WHATSAPP_SYNC_RUNNING') {
          // The page or another replica already owns this account's capture lock.
          // Keep the provider connection; the existing 3s timer retries capture.
          if (job.reportedCaptureFailure !== error.code) {
            job.reportedCaptureFailure = error.code;
            this.options.reportFailure(error.code);
          }
          return;
        }
        const code = this.code(error);
        if (
          captureAuthorizationFailed ||
          (error instanceof FoundationError && !isArchiveCaptureFailure(error))
        ) {
          this.fail(job, code);
          return;
        }
        // Capturing the local provider archive is independent from the live
        // WhatsApp socket. Keep receiving and retry on the existing timer.
        if (job.reportedCaptureFailure !== code) {
          job.reportedCaptureFailure = code;
          this.options.reportFailure(code);
        }
      })
      .finally(() => {
        job.capturing = undefined;
        const captureAgain = job.captureAfterRecoveryReplay;
        job.captureAfterRecoveryReplay = false;
        if (captureAgain && job.recoveryPending && job.offlineReplayCompleted)
          this.requestCapture(job);
      });
  }

  private async drainCapture(job: Job, operation: ReceiverOperation): Promise<string | undefined> {
    const capture = job.capturing;
    if (capture) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          capture,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new FoundationError('WHATSAPP_CONNECTION_CAPTURE_TIMEOUT')),
              receiverOperationTimeoutMs,
            );
          }),
        ]);
      } catch (error) {
        const code = this.code(error);
        operation.failure = code;
        operation.cancelResume = true;
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return job.captureFailure;
  }

  private fail(job: Job, code: string): void {
    if (job.stopping) return;
    const operation = this.operations.get(job.binding.accountId);
    if (operation && !(job.stopping && code === 'WHATSAPP_CONNECTION_STOPPED')) {
      operation.cancelResume = true;
      operation.failure = code;
    }
    this.options.reportFailure(code);
    void this.stop(job, code === 'WHATSAPP_CONNECTION_STOPPED' ? 'stopped' : 'failed', code).catch(
      (error) => this.options.reportFailure(this.code(error)),
    );
  }

  private stopChild(job: Job): Promise<void> {
    if (job.spawnFailed) return Promise.resolve();
    if (!job.processStop) job.processStop = stopWhatsAppReceiver(job.child);
    const stop = job.processStop;
    return stop.catch((error) => {
      if (job.processStop === stop) job.processStop = undefined;
      throw error;
    });
  }

  private async stop(
    job: Job,
    phase: 'stopped' | 'expired' | 'failed',
    code?: string,
    drainCapture = false,
  ): Promise<void> {
    if (job.stopping)
      return (async () => {
        if (!job.stopAttempt) throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
        await job.stopAttempt;
        if (drainCapture) await this.waitForCaptureDrain(job);
      })();
    job.stopping = true;
    job.connected = false;
    clearTimeout(job.expiry);
    clearInterval(job.heartbeat);
    clearInterval(job.captureTimer);
    job.authorizationClient?.release(true);
    job.authorizationClient = undefined;
    const attempt = this.finalizeStop(job, phase, code, drainCapture);
    job.stopAttempt = attempt;
    try {
      await attempt;
    } finally {
      if (job.stopAttempt === attempt) job.stopAttempt = undefined;
    }
  }

  private async finalizeStop(
    job: Job,
    phase: 'stopped' | 'expired' | 'failed',
    code?: string,
    drainCapture = false,
  ): Promise<void> {
    let cleanupStage: 'PROCESS' | 'CAPTURE' | 'LEASE' = 'PROCESS';
    try {
      await this.stopChild(job);
      job.detachProcess();
      cleanupStage = 'CAPTURE';
      await this.waitForCaptureDrain(job);
      if (drainCapture) {
        await job.pending;
        if (job.authenticated) {
          job.draining = true;
          await this.registry.captureState(job.binding, job.token, job.client, 'draining');
          this.requestCapture(job);
          await this.waitForCaptureDrain(job);
          if (job.captureFailure)
            throw new FoundationError('WHATSAPP_CONNECTION_CAPTURE_DRAIN_FAILED');
        }
      }
      job.client.off('error', job.clientError);
      const failure = this.operations.get(job.binding.accountId)?.failure;
      const recoverableFailure =
        job.authenticated && retryableReceiverFailures.has(failure ?? code ?? '');
      if (recoverableFailure && !job.recoveryFailureRecorded) {
        job.recoveryFailureRecorded = true;
        this.recordRecoveryFailure(job.binding.accountId);
      } else if (!recoverableFailure) {
        this.recoveryFailures.delete(job.binding.accountId);
      }
      cleanupStage = 'LEASE';
      let finalPhase = phase;
      if (phase === 'failed' && recoverableFailure) finalPhase = 'stopped';
      else if (phase === 'stopped' && failure)
        finalPhase = recoverableFailure ? 'stopped' : 'failed';
      await this.registry.finish(job.binding, job.token, job.client, finalPhase, failure ?? code);
      if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
      job.cleanupTimer = undefined;
      this.jobs.delete(job.binding.accountId);
      job.resolve();
    } catch (error) {
      this.reportRecoveryCode(`WHATSAPP_CONNECTION_STOP_${cleanupStage}_CLEANUP_FAILED`);
      if (!job.cleanupTimer) {
        job.cleanupTimer = setTimeout(() => {
          job.cleanupTimer = undefined;
          void this.finalizeStop(job, phase, code, drainCapture).catch((retryError) =>
            this.options.reportFailure(this.code(retryError)),
          );
        }, heartbeatIntervalMs);
        job.cleanupTimer.unref();
      }
      throw error;
    }
  }

  private async waitForCaptureDrain(job: Job): Promise<void> {
    const capture = job.capturing;
    if (!capture) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        capture,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new FoundationError('WHATSAPP_CONNECTION_CAPTURE_DRAIN_TIMEOUT')),
            shutdownCaptureDrainTimeoutMs,
          );
        }),
      ]);
    } catch (error) {
      if (
        error instanceof FoundationError &&
        error.code === 'WHATSAPP_CONNECTION_CAPTURE_DRAIN_TIMEOUT'
      )
        this.reportRecoveryCode(error.code);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private code(error: unknown): string {
    if (error instanceof FoundationError) return error.code;
    return isTransientDependencyFailure(error)
      ? 'WHATSAPP_CONNECTION_DEPENDENCY_UNAVAILABLE'
      : 'WHATSAPP_CONNECTION_FAILED';
  }

  private async withPoolClient<T>(
    run: (client: PoolClient) => Promise<T>,
    timeoutCode = 'WHATSAPP_CONNECTION_AUTHORIZATION_TIMEOUT',
  ): Promise<T> {
    let client: PoolClient | undefined;
    let timedOut = false;
    let released = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const operation = this.options.pool.connect().then(async (connected) => {
      client = connected;
      if (timedOut) {
        released = true;
        connected.release(true);
        throw new FoundationError(timeoutCode);
      }
      try {
        return await run(connected);
      } finally {
        if (!released) {
          released = true;
          connected.release(timedOut);
        }
      }
    });
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        if (client && !released) {
          released = true;
          client.release(true);
        }
        reject(new FoundationError(timeoutCode));
      }, connectionAuthorizationTimeoutMs);
    });
    try {
      return await Promise.race([operation, deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
