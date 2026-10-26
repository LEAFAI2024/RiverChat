import { z } from 'zod';
import { isAxiosError } from 'axios';
import type {
  LeafComposerTarget,
  LeafComposerRecord,
  LeafComposerState,
  LeafComposerMutation,
  LeafComposerMove,
  LeafComposerAcknowledgement,
} from '../../../../packages/data-provider/src/leaf-composer';
import type { CachedLeafContext, LeafCache } from './cache';
import type { LeafSessionLifetime } from './session';
import {
  canonicalComposerTarget,
  composerTargetKey,
  composerRecordSchema,
  composerMutationSchema,
  composerMoveSchema,
  composerAcknowledgementSchema,
  composerStateSchema,
} from '../../../../packages/data-provider/src/leaf-composer';
import { captureLeafSession, isLeafSessionCurrent, lockActiveLeafSession } from './session';
import { validateLocalRoom } from './context';

export type ComposerStatus =
  | 'loading'
  | 'pending'
  | 'local'
  | 'cloud-confirmed'
  | 'failed'
  | 'conflict'
  | 'locked';
type ComposerFailureStage =
  | 'operation'
  | 'cache-read'
  | 'cache-envelope-validation'
  | 'cloud-fetch'
  | 'cloud-validation'
  | 'session-check'
  | 'recovery-validation'
  | 'legacy-migration'
  | 'cache-preservation'
  | 'cache-persistence'
  | 'operation-replay';

const SAFE_COMPOSER_SCHEMA_FIELDS = new Set([
  'version',
  'records',
  'operations',
  'recoveries',
  'revisionConflicts',
  'id',
  'choice',
  'operationIds',
  'candidates',
  'cloud',
  'local',
  'kind',
  'input',
  'room',
  'type',
  'groupIds',
  'slot',
  'clientId',
  'conversationId',
  'actionId',
  'index',
  'revision',
  'state',
  'text',
  'files',
  'fileIds',
  'pendingPastes',
  'pendingUploadIds',
  'selectionStart',
  'selectionEnd',
  'replacedText',
  'sequence',
  'replacedApplied',
  'anchorBefore',
  'anchorAfter',
  'expectedRevision',
  'operationId',
]);
const SAFE_COMPOSER_SCHEMA_ISSUE_CODES = new Set([
  'invalid_type',
  'invalid_literal',
  'custom',
  'invalid_union',
  'invalid_union_discriminator',
  'invalid_enum_value',
  'unrecognized_keys',
  'invalid_arguments',
  'invalid_return_type',
  'invalid_date',
  'invalid_string',
  'too_small',
  'too_big',
  'invalid_intersection_types',
  'not_multiple_of',
  'not_finite',
]);
const SAFE_COMPOSER_ERROR_NAMES = new Set(['OperationError', 'QuotaExceededError']);
const SAFE_COMPOSER_ERROR_CODES = new Set([
  'LEAF_CACHE_INVALID',
  'LEAF_CACHE_LOCKED',
  'LEAF_CACHE_PRESERVATION_FAILED',
  'LEAF_COMPOSER_CACHE_ROTATION_FAILED',
  'LEAF_COMPOSER_CANDIDATE_MISSING',
  'LEAF_COMPOSER_CONFLICT_INVALID',
  'LEAF_COMPOSER_RECOVERY_INVALID',
  'LEAF_COMPOSER_RETIRED',
  'LEAF_COMPOSER_STORAGE_BLOCKED',
  'LEAF_COMPOSER_STORAGE_FAILED',
  'LEAF_COMPOSER_STORAGE_INVALID',
  'LEAF_COMPOSER_STORAGE_UNAVAILABLE',
  'LEAF_COMPOSER_STORAGE_CONFLICT',
]);

function safeComposerSchemaIssuePath(path: (string | number)[]): string {
  const fields: string[] = [];
  let skipPendingPasteKey = false;
  for (const part of path) {
    if (skipPendingPasteKey) {
      skipPendingPasteKey = false;
      continue;
    }
    if (typeof part !== 'string' || !SAFE_COMPOSER_SCHEMA_FIELDS.has(part)) continue;
    fields.push(part);
    if (part === 'pendingPastes') skipPendingPasteKey = true;
  }
  return fields.length ? fields.join('.') : '<root>';
}

function safeComposerFailureDetails(error: unknown, stage: ComposerFailureStage) {
  let kind: 'schema' | 'http' | 'network' | 'exception' | 'unknown';
  if (error instanceof z.ZodError) kind = 'schema';
  else if (isAxiosError(error)) kind = error.response ? 'http' : 'network';
  else if (error instanceof Error) kind = 'exception';
  else kind = 'unknown';

  let errorName: string | undefined;
  if (typeof error === 'object' && error !== null) {
    try {
      if (
        'name' in error &&
        typeof error.name === 'string' &&
        SAFE_COMPOSER_ERROR_NAMES.has(error.name)
      )
        errorName = error.name;
    } catch {
      // Diagnostics must not turn an unreadable error into a new failure.
    }
  }
  const errorCode =
    error instanceof Error && SAFE_COMPOSER_ERROR_CODES.has(error.message)
      ? error.message
      : undefined;
  const safeError = {
    ...(errorName ? { errorName } : {}),
    ...(errorCode ? { errorCode } : {}),
  };

  if (!(error instanceof z.ZodError)) return { stage, kind, ...safeError };

  const issueCodes = [
    ...new Set(
      error.issues
        .map((issue) => issue.code)
        .filter((code) => SAFE_COMPOSER_SCHEMA_ISSUE_CODES.has(code)),
    ),
  ].slice(0, 8);
  const fields = [
    ...new Set(error.issues.map((issue) => safeComposerSchemaIssuePath(issue.path))),
  ].slice(0, 12);

  return { stage, kind, issueCount: error.issues.length, issueCodes, fields };
}

export type ComposerLease = {
  session: LeafSessionLifetime;
  target: LeafComposerTarget;
  lifetime: number;
  slotEpoch: number;
};
export interface ComposerTransport {
  list(): Promise<LeafComposerRecord[]>;
  save(input: LeafComposerMutation): Promise<LeafComposerAcknowledgement>;
  move(input: LeafComposerMove): Promise<LeafComposerAcknowledgement>;
}
const operationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('save'), input: composerMutationSchema }).strict(),
  z.object({ kind: z.literal('move'), input: composerMoveSchema }).strict(),
]);
type Operation = z.infer<typeof operationSchema>;
const recoverySchema = z
  .object({
    id: z.string().uuid(),
    choice: z.enum(['cloud', 'local']),
    operationIds: z.array(z.string().uuid()).min(1).max(1000),
    candidates: z.array(composerRecordSchema).min(1).max(1000),
    cloud: z.array(composerRecordSchema).min(1).max(1000),
    local: z.array(composerRecordSchema).min(1).max(1000),
  })
  .strict();
type Recovery = z.infer<typeof recoverySchema>;
export type ComposerConflict = {
  id: string;
  targets: LeafComposerTarget[];
};
const isRevisionConflict = (error: unknown): error is Error =>
  isAxiosError<{ error_code?: string }>(error) &&
  error.response?.status === 409 &&
  error.response.data?.error_code === 'COMPOSER_REVISION_CONFLICT';
const envelopeSchema = z
  .object({
    version: z.literal(1),
    records: z.array(composerRecordSchema).max(1000),
    operations: z.array(operationSchema).max(1000),
    recoveries: z.array(recoverySchema).max(1000).optional(),
    revisionConflicts: z.array(z.string().uuid()).max(1000).optional(),
  })
  .strict();
const emptyState = (): LeafComposerState => ({
  text: '',
  files: { fileIds: [], pendingPastes: {} },
});
const LEGACY_CACHE_NAME = 'composer-v1';
const composerCacheName = (tabId?: string): string =>
  tabId ? `${LEGACY_CACHE_NAME}:${tabId}` : LEGACY_CACHE_NAME;
const operationTargets = (operation: Operation): LeafComposerTarget[] =>
  operation.kind === 'save' ? [operation.input] : [operation.input.from, operation.input.to];

/** Synchronous hydrated view; persistence/acknowledgements stay serialized and explicitly reported. */
export class LeafComposerController {
  private accountId: string | null = null;
  private session: LeafSessionLifetime | null = null;
  private context: CachedLeafContext | null = null;
  private cacheName = LEGACY_CACHE_NAME;
  private lifetime = 0;
  private leaseVersion = 0;
  private hydrated = false;
  private records = new Map<string, LeafComposerRecord>();
  private cloudRecords = new Map<string, LeafComposerRecord>();
  private operations: Operation[] = [];
  private recoveries: Recovery[] = [];
  private resolvedOperations = new Set<string>();
  private conflicts: ComposerConflict[] = [];
  private blockedTargets = new Set<string>();
  private conflictError: Error | null = null;
  private slotEpochs = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private status: ComposerStatus = 'locked';
  private error: Error | null = null;
  private contextWaiters = new Set<() => void>();
  constructor(
    private readonly cache: LeafCache,
    private transport: ComposerTransport,
  ) {}

  setTransport(transport: ComposerTransport): void {
    this.transport = transport;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getStatus = (): ComposerStatus => this.status;
  getLeaseVersion = (): number => this.leaseVersion;
  getError = (): Error | null => this.error;
  getConflicts = (): ComposerConflict[] => this.conflicts;
  private notify(status: ComposerStatus, error: Error | null = null): void {
    this.status = status;
    this.error = error;
    this.listeners.forEach((listener) => listener());
  }

  lock(): void {
    this.lifetime += 1;
    this.leaseVersion += 1;
    this.hydrated = false;
    this.accountId = null;
    this.session = null;
    this.context = null;
    this.cacheName = LEGACY_CACHE_NAME;
    this.records.clear();
    this.cloudRecords.clear();
    this.operations = [];
    this.recoveries = [];
    this.resolvedOperations.clear();
    this.conflicts = [];
    this.blockedTargets.clear();
    this.conflictError = null;
    this.slotEpochs.clear();
    this.queue = Promise.resolve();
    this.contextWaiters.forEach((resolve) => resolve());
    this.contextWaiters.clear();
    this.notify('locked');
  }

  updateContext(context: CachedLeafContext): void {
    if (
      context.accountId !== this.accountId ||
      !this.session ||
      !isLeafSessionCurrent(this.session)
    )
      throw new Error('LEAF_COMPOSER_RETIRED');
    this.context = context;
    this.contextWaiters.forEach((resolve) => resolve());
    this.contextWaiters.clear();
  }

  private assertLifetime(lifetime: number): void {
    if (
      this.lifetime !== lifetime ||
      !this.accountId ||
      !this.session ||
      !isLeafSessionCurrent(this.session)
    )
      throw new Error('LEAF_COMPOSER_RETIRED');
  }

  private authorize(target: LeafComposerTarget): void {
    if (
      !this.context ||
      Date.parse(this.context.sessionExpiresAt) <= Date.now() ||
      !Number.isFinite(Date.parse(this.context.sessionExpiresAt))
    )
      throw new Error('LEAF_COMPOSER_SCOPE_EXPIRED');
    validateLocalRoom(this.context, target.room);
  }

  capture(target: LeafComposerTarget): ComposerLease {
    this.assertLifetime(this.lifetime);
    if (!this.hydrated || !this.session) throw new Error('LEAF_COMPOSER_NOT_HYDRATED');
    const canonical = canonicalComposerTarget({
      ...target,
      ...(this.context?.composerTabId ? { clientId: this.context.composerTabId } : {}),
    });
    this.authorize(canonical);
    if (this.blockedTargets.has(composerTargetKey(canonical)))
      throw new Error('LEAF_COMPOSER_REVISION_CONFLICT');
    this.ensureTargetRecord(canonical);
    return {
      session: { ...this.session },
      target: canonical,
      lifetime: this.lifetime,
      slotEpoch: this.slotEpochs.get(composerTargetKey(canonical)) ?? 0,
    };
  }

  isCurrent(lease: ComposerLease): boolean {
    try {
      this.assertLifetime(lease.lifetime);
      this.authorize(lease.target);
      if (this.blockedTargets.has(composerTargetKey(lease.target))) return false;
      if (
        ['new', 'pending'].includes(lease.target.slot.kind) &&
        JSON.stringify(
          this.context?.room &&
            canonicalComposerTarget({ room: this.context.room, slot: lease.target.slot }).room,
        ) !== JSON.stringify(lease.target.room)
      )
        return false;
      return (
        this.hydrated &&
        !!this.accountId &&
        this.cache.isUnlocked(this.accountId) &&
        isLeafSessionCurrent(lease.session) &&
        lease.slotEpoch === (this.slotEpochs.get(composerTargetKey(lease.target)) ?? 0)
      );
    } catch {
      return false;
    }
  }

  read(lease: ComposerLease): LeafComposerState {
    if (!this.isCurrent(lease)) throw new Error('LEAF_COMPOSER_RETIRED');
    const record = this.ensureTargetRecord(lease.target);
    return structuredClone(record.state);
  }

  private ensureTargetRecord(target: LeafComposerTarget): LeafComposerRecord {
    const key = composerTargetKey(target);
    const existing = this.records.get(key);
    if (existing) return existing;
    const legacyTarget = { room: target.room, slot: target.slot };
    const legacy = target.clientId
      ? (this.records.get(composerTargetKey(legacyTarget)) ??
        this.cloudRecords.get(composerTargetKey(legacyTarget)))
      : undefined;
    const record: LeafComposerRecord = {
      ...canonicalComposerTarget(target),
      // A tab-scoped row is new even when seeded from an older shared draft.
      revision: 0,
      state: structuredClone(legacy?.state ?? emptyState()),
    };
    this.records.set(key, record);
    return record;
  }

  private apply(operation: Operation): void {
    if (operation.kind === 'save') {
      const { input } = operation;
      this.records.set(composerTargetKey(input), {
        ...canonicalComposerTarget(input),
        revision: input.expectedRevision + 1,
        state: structuredClone(input.state),
      });
    } else {
      const { from, to } = operation.input;
      const state = this.records.get(composerTargetKey(from))?.state ?? emptyState();
      this.records.set(composerTargetKey(from), {
        ...canonicalComposerTarget(from),
        revision: from.expectedRevision + 1,
        state: emptyState(),
      });
      this.records.set(composerTargetKey(to), {
        ...canonicalComposerTarget(to),
        revision: to.expectedRevision + 1,
        state: structuredClone(state),
      });
    }
  }

  private hasUnpublishedLocalRecovery(): boolean {
    return this.recoveries.some(
      (recovery) =>
        recovery.choice === 'local' && recovery.local.some((record) => !record.clientId),
    );
  }

  private async persist(lifetime: number): Promise<void> {
    this.assertLifetime(lifetime);
    const envelope = envelopeSchema.parse({
      version: 1,
      records: [...this.records.values()],
      operations: this.operations,
      ...(this.recoveries.length ? { recoveries: this.recoveries } : {}),
      ...(this.conflicts.some((entry) => !this.resolvedOperations.has(entry.id))
        ? {
            revisionConflicts: this.conflicts
              .filter((entry) => !this.resolvedOperations.has(entry.id))
              .map((entry) => entry.id),
          }
        : {}),
    });
    const accountId = this.accountId!;
    try {
      await this.cache.write(accountId, this.cacheName, envelope);
    } catch (error) {
      // Ordinary context refresh rotates AES key handles, not the authenticated
      // lifetime. Retry that interrupted encryption only after the new key is ready.
      if (
        !(error instanceof Error) ||
        error.message !== 'LEAF_CACHE_LOCKED' ||
        this.lifetime !== lifetime ||
        !this.session ||
        !isLeafSessionCurrent(this.session)
      )
        throw error;
      if (!this.cache.isUnlocked(accountId))
        await new Promise<void>((resolve, reject) => {
          const ready = () => {
            clearTimeout(timer);
            this.contextWaiters.delete(ready);
            resolve();
          };
          const timer = setTimeout(() => {
            this.contextWaiters.delete(ready);
            reject(new Error('LEAF_COMPOSER_CACHE_ROTATION_FAILED'));
          }, 2000);
          this.contextWaiters.add(ready);
        });
      this.assertLifetime(lifetime);
      await this.cache.write(accountId, this.cacheName, envelope);
    }
    this.assertLifetime(lifetime);
  }

  private failure(
    error: unknown,
    lifetime: number,
    stage: ComposerFailureStage = 'operation',
  ): void {
    if (this.lifetime !== lifetime || !this.session || !isLeafSessionCurrent(this.session)) return;
    const failure = error instanceof Error ? error : new Error('LEAF_COMPOSER_PERSISTENCE_FAILED');
    const details = {
      ...safeComposerFailureDetails(error, stage),
      httpStatus: isAxiosError(error) ? error.response?.status : undefined,
      revisionConflict: isRevisionConflict(error),
    };
    console.error(`LEAF_COMPOSER_FAILURE ${JSON.stringify(details)}`);
    if (
      isAxiosError(error) &&
      error.response &&
      (error.response.status === 401 ||
        error.response.status === 403 ||
        error.response.data?.error_code === 'SESSION_INVALID')
    ) {
      lockActiveLeafSession();
      this.lock();
      return;
    }
    const conflict =
      (error === this.conflictError && this.conflicts.length > 0) ||
      (isAxiosError(error) && error.response?.status === 409);
    let status: ComposerStatus = 'failed';
    if (conflict) status = 'conflict';
    else if (isAxiosError(error) && !error.response && this.hydrated) status = 'local';
    this.notify(status, failure);
  }

  private schedule(run: () => Promise<void>, lifetime: number): Promise<void> {
    // A failed operation is reported, never swallowed as a successful cloud acknowledgement.
    const task = this.queue.then(run);
    this.queue = task.catch((error: unknown) => {
      this.failure(error, lifetime);
    });
    return task;
  }

  async initialize(context: CachedLeafContext): Promise<void> {
    this.lock();
    this.accountId = context.accountId;
    this.session = captureLeafSession(context.accountId);
    this.context = context;
    this.cacheName = composerCacheName(context.composerTabId);
    const lifetime = this.lifetime;
    let failureStage: ComposerFailureStage = 'cache-read';
    this.notify('loading');
    try {
      this.assertLifetime(lifetime);
      let unreadableName: string | null = null;
      const readCache = async (name: string): Promise<unknown | null> => {
        try {
          return await this.cache.read<unknown>(context.accountId, name);
        } catch (error) {
          if (
            typeof error === 'object' &&
            error !== null &&
            'name' in error &&
            error.name === 'OperationError'
          ) {
            // Retain ciphertext and report it only after the server snapshot has loaded.
            unreadableName = name;
            return null;
          }
          if (!(error instanceof Error) || error.message !== 'LEAF_CACHE_LOCKED') throw error;
          this.assertLifetime(lifetime);
          if (!this.cache.isUnlocked(context.accountId))
            await new Promise<void>((resolve, reject) => {
              const ready = () => {
                clearTimeout(timer);
                this.contextWaiters.delete(ready);
                resolve();
              };
              const timer = setTimeout(() => {
                this.contextWaiters.delete(ready);
                reject(new Error('LEAF_COMPOSER_CACHE_ROTATION_FAILED'));
              }, 2000);
              this.contextWaiters.add(ready);
            });
          this.assertLifetime(lifetime);
          return this.cache.read<unknown>(context.accountId, name);
        }
      };
      let raw = await readCache(this.cacheName);
      if (raw === null && unreadableName === null && this.cacheName !== LEGACY_CACHE_NAME)
        raw = await readCache(LEGACY_CACHE_NAME);
      this.assertLifetime(lifetime);
      failureStage = 'cache-envelope-validation';
      const cached = raw === null ? null : envelopeSchema.parse(raw);
      let cloud: LeafComposerRecord[] | null = null;
      try {
        failureStage = 'cloud-fetch';
        const response = await this.transport.list();
        failureStage = 'cloud-validation';
        cloud = z.array(composerRecordSchema).max(1000).parse(response);
        failureStage = 'session-check';
        this.assertLifetime(lifetime);
      } catch (error) {
        const failedStage = failureStage;
        failureStage = 'session-check';
        this.assertLifetime(lifetime);
        failureStage = failedStage;
        // Only transport failure can use previously encrypted state, not an explicit rejection.
        if (!isAxiosError(error) || error.response || !cached) throw error;
      }
      failureStage = 'recovery-validation';
      this.records = new Map(
        (cloud ?? cached!.records).map((record) => [composerTargetKey(record), record]),
      );
      this.cloudRecords = new Map(
        (cloud ?? []).map((record) => [composerTargetKey(record), record]),
      );
      this.operations = cached?.operations ?? [];
      this.recoveries = cached?.recoveries ?? [];
      for (const recovery of this.recoveries) {
        if (
          recovery.operationIds.some(
            (id) => !this.operations.some((op) => op.input.operationId === id),
          )
        )
          throw new Error('LEAF_COMPOSER_RECOVERY_INVALID');
        for (const id of recovery.operationIds) this.resolvedOperations.add(id);
        if (recovery.choice === 'local')
          for (const record of recovery.local) this.records.set(composerTargetKey(record), record);
      }
      // Cached records include the candidates; overlay only targets with unacknowledged operations.
      if (cached)
        for (const operation of this.operations)
          if (!this.resolvedOperations.has(operation.input.operationId))
            for (const target of operationTargets(operation)) {
              const candidate = cached.records.find(
                (record) => composerTargetKey(record) === composerTargetKey(target),
              );
              if (!candidate) throw new Error('LEAF_COMPOSER_CANDIDATE_MISSING');
              this.records.set(composerTargetKey(target), candidate);
            }
      const migratedOperationIds = new Set<string>();
      if (context.composerTabId) {
        failureStage = 'legacy-migration';
        // A legacy shared outbox is copied into every new tab. Isolate saves before replay so
        // each tab writes the snapshot under its own revisioned target.
        const pendingMoves = this.operations.filter(
          (operation) =>
            operation.kind === 'move' && !this.resolvedOperations.has(operation.input.operationId),
        );
        const movedTargets = new Set(pendingMoves.flatMap(operationTargets).map(composerTargetKey));
        const legacySaves = new Map<string, { target: LeafComposerTarget; ids: string[] }>();
        for (const operation of this.operations) {
          if (
            operation.kind !== 'save' ||
            operation.input.clientId ||
            this.resolvedOperations.has(operation.input.operationId) ||
            movedTargets.has(composerTargetKey(operation.input))
          )
            continue;
          const key = composerTargetKey(operation.input);
          const entry = legacySaves.get(key) ?? { target: operation.input, ids: [] };
          entry.ids.push(operation.input.operationId);
          legacySaves.set(key, entry);
        }
        if (legacySaves.size) {
          const replacements = new Map<string, Operation | null>();
          for (const [key, { target, ids }] of legacySaves) {
            const candidate = this.records.get(key);
            if (!candidate) throw new Error('LEAF_COMPOSER_CANDIDATE_MISSING');
            for (const id of ids) migratedOperationIds.add(id);
            const scopedTarget = canonicalComposerTarget({
              ...target,
              clientId: context.composerTabId,
            });
            const scopedKey = composerTargetKey(scopedTarget);
            const cloudRecord = this.cloudRecords.get(scopedKey);
            if (
              cloudRecord &&
              JSON.stringify(cloudRecord.state) === JSON.stringify(candidate.state)
            ) {
              this.records.set(scopedKey, cloudRecord);
              replacements.set(ids[0], null);
              continue;
            }
            const input = composerMutationSchema.parse({
              ...scopedTarget,
              state: candidate.state,
              expectedRevision: cloudRecord?.revision ?? 0,
              operationId: crypto.randomUUID(),
            });
            const replacement: Operation = { kind: 'save', input };
            this.apply(replacement);
            replacements.set(ids[0], replacement);
          }
          this.operations = this.operations.flatMap((operation) => {
            if (!migratedOperationIds.has(operation.input.operationId)) return [operation];
            const replacement = replacements.get(operation.input.operationId);
            if (replacement === undefined) return [];
            return replacement ? [replacement] : [];
          });
        }
      }
      failureStage = 'recovery-validation';
      if (unreadableName) {
        failureStage = 'cache-preservation';
        await this.cache.preserveUnreadable(context.accountId, unreadableName);
      }
      for (const id of cached?.revisionConflicts ?? []) {
        const operation = this.operations.find((entry) => entry.input.operationId === id);
        if (!operation) {
          if (migratedOperationIds.has(id)) continue;
          throw new Error('LEAF_COMPOSER_CONFLICT_INVALID');
        }
        if (!this.resolvedOperations.has(id))
          this.blockConflict(operation, new Error('LEAF_COMPOSER_REVISION_CONFLICT'));
      }
      this.hydrated = true;
      failureStage = 'cache-persistence';
      await this.persist(lifetime);
      let status: ComposerStatus = 'cloud-confirmed';
      if (cloud === null) status = 'local';
      else if (this.operations.some((op) => !this.resolvedOperations.has(op.input.operationId)))
        status = 'pending';
      else if (this.hasUnpublishedLocalRecovery()) status = 'local';
      if (this.conflicts.length) status = 'conflict';
      this.notify(status, this.conflicts.length ? this.conflictError : null);
      if (
        cloud !== null &&
        this.operations.some(
          (op) =>
            !this.resolvedOperations.has(op.input.operationId) &&
            !operationTargets(op).some((target) =>
              this.blockedTargets.has(composerTargetKey(target)),
            ),
        )
      ) {
        try {
          failureStage = 'operation-replay';
          await this.replay();
        } catch (error) {
          if (error !== this.conflictError || !this.conflicts.length) throw error;
          this.assertLifetime(lifetime);
          if (!this.cache.isUnlocked(context.accountId)) throw new Error('LEAF_CACHE_LOCKED');
        }
      }
    } catch (error) {
      if (this.lifetime === lifetime) this.hydrated = false;
      this.failure(error, lifetime, failureStage);
      throw error;
    }
  }

  write(lease: ComposerLease, state: LeafComposerState, terminal = false): Promise<void> {
    if (!this.isCurrent(lease)) return Promise.reject(new Error('LEAF_COMPOSER_RETIRED'));
    if (!terminal && JSON.stringify(this.read(lease)) === JSON.stringify(state))
      return Promise.resolve();
    const local = this.recoveries.find(
      (recovery) =>
        recovery.choice === 'local' &&
        recovery.local.some(
          (record) => composerTargetKey(record) === composerTargetKey(lease.target),
        ),
    );
    const isolatedFromLegacy =
      local &&
      !local.candidates.some(
        (record) => composerTargetKey(record) === composerTargetKey(lease.target),
      );
    if (local && !isolatedFromLegacy && !this.context?.composerTabId) {
      const record = {
        ...this.records.get(composerTargetKey(lease.target))!,
        state: composerStateSchema.parse(state),
      };
      this.records.set(composerTargetKey(record), record);
      local.local = local.local.map((entry) =>
        composerTargetKey(entry) === composerTargetKey(record) ? record : entry,
      );
      if (terminal) {
        this.slotEpochs.set(composerTargetKey(lease.target), lease.slotEpoch + 1);
        this.leaseVersion += 1;
      }
      this.notify(this.conflicts.length ? 'conflict' : 'local');
      return this.schedule(() => this.persist(lease.lifetime), lease.lifetime);
    }
    if (
      this.operations.some(
        (operation) =>
          operation.kind === 'move' &&
          !this.resolvedOperations.has(operation.input.operationId) &&
          operationTargets(operation).some(
            (target) => composerTargetKey(target) === composerTargetKey(lease.target),
          ),
      )
    )
      return Promise.reject(new Error('LEAF_COMPOSER_MOVE_PENDING'));
    const input = composerMutationSchema.parse({
      ...lease.target,
      state: composerStateSchema.parse(state),
      expectedRevision: this.ensureTargetRecord(lease.target).revision,
      operationId: crypto.randomUUID(),
    });
    if (this.operations.length >= 1000) throw new Error('LEAF_COMPOSER_OUTBOX_FULL');
    const operation: Operation = { kind: 'save', input };
    this.operations.push(operation);
    this.apply(operation);
    for (const recovery of this.recoveries)
      if (recovery.choice === 'local')
        recovery.local = recovery.local.map((record) =>
          composerTargetKey(record) === composerTargetKey(lease.target)
            ? this.records.get(composerTargetKey(lease.target))!
            : record,
        );
    if (terminal) this.slotEpochs.set(composerTargetKey(lease.target), lease.slotEpoch + 1);
    if (terminal) this.leaseVersion += 1;
    this.notify('pending');
    return this.schedule(async () => {
      await this.persist(lease.lifetime);
      await this.drain(lease.lifetime, [lease.target]);
    }, lease.lifetime);
  }

  move(from: ComposerLease, to: ComposerLease): Promise<void> {
    if (!this.isCurrent(from) || !this.isCurrent(to))
      return Promise.reject(new Error('LEAF_COMPOSER_RETIRED'));
    if (
      this.recoveries.some(
        (recovery) =>
          recovery.choice === 'local' &&
          recovery.local.some(
            (record) =>
              !record.clientId &&
              [composerTargetKey(from.target), composerTargetKey(to.target)].includes(
                composerTargetKey(record),
              ),
          ),
      )
    )
      return Promise.reject(new Error('LEAF_COMPOSER_LOCAL_MOVE_BLOCKED'));
    if (
      JSON.stringify(from.target.room) !== JSON.stringify(to.target.room) ||
      composerTargetKey(from.target) === composerTargetKey(to.target)
    )
      return Promise.reject(new Error('LEAF_COMPOSER_MOVE_SCOPE_CONFLICT'));
    const input = composerMoveSchema.parse({
      operationId: crypto.randomUUID(),
      from: {
        ...from.target,
        expectedRevision: this.ensureTargetRecord(from.target).revision,
      },
      to: {
        ...to.target,
        expectedRevision: this.ensureTargetRecord(to.target).revision,
      },
    });
    if (this.operations.length >= 1000) throw new Error('LEAF_COMPOSER_OUTBOX_FULL');
    if (
      this.operations.some(
        (operation) =>
          !this.resolvedOperations.has(operation.input.operationId) &&
          operationTargets(operation).some((target) =>
            [composerTargetKey(from.target), composerTargetKey(to.target)].includes(
              composerTargetKey(target),
            ),
          ),
      )
    )
      return Promise.reject(new Error('LEAF_COMPOSER_SAVE_PENDING'));
    for (const target of [from.target, to.target]) {
      const key = composerTargetKey(target);
      if (!this.records.has(key))
        this.records.set(key, {
          ...canonicalComposerTarget(target),
          revision: 0,
          state: emptyState(),
        });
    }
    this.operations.push({ kind: 'move', input });
    // Unlike a save candidate, a move publishes neither removal nor destination before its ACK.
    this.notify('pending');
    return this.schedule(async () => {
      await this.persist(from.lifetime);
      await this.drain(from.lifetime, [from.target, to.target]);
    }, from.lifetime);
  }

  async replay(requiredTargets?: LeafComposerTarget[]): Promise<void> {
    const lifetime = this.lifetime;
    this.assertLifetime(lifetime);
    return this.schedule(() => this.drain(lifetime, requiredTargets), lifetime);
  }

  private linkedTargets(initial: LeafComposerTarget[]): Map<string, LeafComposerTarget> {
    const targets = new Map(initial.map((target) => [composerTargetKey(target), target]));
    let changed = true;
    while (changed) {
      changed = false;
      for (const pending of this.operations) {
        if (this.resolvedOperations.has(pending.input.operationId)) continue;
        const linked = operationTargets(pending);
        if (!linked.some((target) => targets.has(composerTargetKey(target)))) continue;
        for (const target of linked) {
          const key = composerTargetKey(target);
          if (!targets.has(key)) {
            targets.set(key, target);
            changed = true;
          }
        }
      }
    }
    return targets;
  }

  private blockConflict(operation: Operation, error: Error): void {
    const targets = this.linkedTargets(operationTargets(operation));
    this.conflicts = this.conflicts.filter(
      (conflict) => !conflict.targets.some((target) => targets.has(composerTargetKey(target))),
    );
    this.conflicts = [
      ...this.conflicts,
      { id: operation.input.operationId, targets: [...targets.values()] },
    ];
    for (const [key, target] of targets) {
      this.blockedTargets.add(key);
      if (!target.clientId && this.context?.composerTabId)
        this.blockedTargets.add(
          composerTargetKey({ ...target, clientId: this.context.composerTabId }),
        );
    }
    this.conflictError = error;
    this.leaseVersion += 1;
    this.notify('conflict', error);
  }

  async recoverConflict(id: string, choice: 'cloud' | 'local'): Promise<void> {
    const lifetime = this.lifetime;
    let migrationQueued = false;
    await this.schedule(async () => {
      this.assertLifetime(lifetime);
      if (!this.hydrated || !this.accountId || !this.cache.isUnlocked(this.accountId))
        throw new Error('LEAF_COMPOSER_NOT_HYDRATED');
      const context = this.context;
      if (!context) throw new Error('LEAF_COMPOSER_NOT_HYDRATED');
      const conflict = this.conflicts.find((entry) => entry.id === id);
      if (!conflict) throw new Error('LEAF_COMPOSER_CONFLICT_MISSING');
      for (const target of conflict.targets) this.authorize(target);
      const cloud = z
        .array(composerRecordSchema)
        .max(1000)
        .parse(await this.transport.list());
      this.assertLifetime(lifetime);
      for (const target of conflict.targets) this.authorize(target);
      const keys = new Set(conflict.targets.map(composerTargetKey));
      if (context.composerTabId)
        for (const target of conflict.targets)
          keys.add(composerTargetKey({ ...target, clientId: context.composerTabId }));
      const candidates = conflict.targets.map((target) => {
        const record = this.records.get(composerTargetKey(target));
        if (!record) throw new Error('LEAF_COMPOSER_CANDIDATE_MISSING');
        return record;
      });
      const current = conflict.targets.map((target) => {
        const record = cloud.find(
          (entry) => composerTargetKey(entry) === composerTargetKey(target),
        );
        if (!record) throw new Error('LEAF_COMPOSER_CLOUD_MISSING');
        return record;
      });
      const operationIds = this.operations
        .filter(
          (operation) =>
            !this.resolvedOperations.has(operation.input.operationId) &&
            operationTargets(operation).some((target) => keys.has(composerTargetKey(target))),
        )
        .map((operation) => operation.input.operationId);
      const local = candidates.map((record) => {
        if (record.clientId || !this.context?.composerTabId) return record;
        return {
          ...canonicalComposerTarget({ ...record, clientId: this.context.composerTabId }),
          revision: 0,
          state: record.state,
        };
      });
      const recovery = recoverySchema.parse({
        id,
        choice,
        operationIds,
        candidates,
        cloud: current,
        local,
      });
      const migrated = choice === 'local' && context.composerTabId ? local : [];
      if (this.operations.length + migrated.length > 1000)
        throw new Error('LEAF_COMPOSER_OUTBOX_FULL');
      this.recoveries.push(recovery);
      for (const operationId of operationIds) this.resolvedOperations.add(operationId);
      for (const record of choice === 'cloud' ? current : local)
        this.records.set(composerTargetKey(record), record);
      const migrationOperations = migrated.map(
        (record, index): Operation => ({
          kind: 'save',
          input: composerMutationSchema.parse({
            ...canonicalComposerTarget(record),
            // New tab-specific records start at zero; an already isolated record
            // advances from the server version observed during conflict recovery.
            expectedRevision: candidates[index].clientId ? current[index].revision : 0,
            operationId: crypto.randomUUID(),
            state: record.state,
          }),
        }),
      );
      if (migrationOperations.length) {
        this.operations.push(...migrationOperations);
        for (const operation of migrationOperations) this.apply(operation);
        const migratedKeys = new Set(migrated.map(composerTargetKey));
        recovery.local = recovery.local.map((record) =>
          migratedKeys.has(composerTargetKey(record))
            ? this.records.get(composerTargetKey(record))!
            : record,
        );
        migrationQueued = true;
      }
      try {
        await this.persist(lifetime);
      } catch (error) {
        if (this.lifetime === lifetime) {
          this.recoveries.pop();
          for (const operationId of operationIds) this.resolvedOperations.delete(operationId);
          const migrationIds = new Set(
            migrationOperations.map((operation) => operation.input.operationId),
          );
          this.operations = this.operations.filter(
            (operation) => !migrationIds.has(operation.input.operationId),
          );
          for (const record of local) this.records.set(composerTargetKey(record), record);
        }
        throw error;
      }
      for (const key of keys) this.blockedTargets.delete(key);
      for (const record of current) this.cloudRecords.set(composerTargetKey(record), record);
      this.conflicts = this.conflicts.filter((entry) => entry.id !== id);
      this.leaseVersion += 1;
      let status: ComposerStatus = migrationQueued ? 'pending' : 'cloud-confirmed';
      if (!migrationQueued && this.hasUnpublishedLocalRecovery()) status = 'local';
      if (this.conflicts.length) status = 'conflict';
      this.notify(status, this.conflicts.length ? this.conflictError : null);
    }, lifetime);
    if (migrationQueued) await this.replay();
  }

  private async drain(lifetime: number, requiredTargets?: LeafComposerTarget[]): Promise<void> {
    // A scoped restore must not depend on another pane's transport availability.
    // Include linked move endpoints so their preceding saves still run in outbox order.
    const scope = requiredTargets ? this.linkedTargets(requiredTargets) : undefined;
    while (true) {
      this.assertLifetime(lifetime);
      const index = this.operations.findIndex(
        (operation) =>
          !this.resolvedOperations.has(operation.input.operationId) &&
          (!scope ||
            operationTargets(operation).some((target) => scope.has(composerTargetKey(target)))) &&
          !operationTargets(operation).some((target) =>
            this.blockedTargets.has(composerTargetKey(target)),
          ),
      );
      if (index < 0) break;
      const operation = this.operations[index];
      for (const target of operationTargets(operation)) this.authorize(target);
      let raw: LeafComposerAcknowledgement;
      try {
        raw =
          operation.kind === 'save'
            ? await this.transport.save(operation.input)
            : await this.transport.move(operation.input);
      } catch (error) {
        this.assertLifetime(lifetime);
        if (!isRevisionConflict(error)) throw error;
        this.blockConflict(operation, error);
        await this.persist(lifetime);
        continue;
      }
      this.assertLifetime(lifetime);
      const acknowledgement = composerAcknowledgementSchema.parse(raw);
      const keys = new Set(operationTargets(operation).map(composerTargetKey));
      if (
        acknowledgement.operationId !== operation.input.operationId ||
        acknowledgement.records.length !== keys.size ||
        acknowledgement.records.some((record) => !keys.has(composerTargetKey(record)))
      )
        throw new Error('LEAF_COMPOSER_ACK_MISMATCH');
      for (const record of acknowledgement.records) {
        let expectedRevision: number;
        if (operation.kind === 'save') expectedRevision = operation.input.expectedRevision;
        else if (composerTargetKey(record) === composerTargetKey(operation.input.from))
          expectedRevision = operation.input.from.expectedRevision;
        else expectedRevision = operation.input.to.expectedRevision;
        if (
          record.revision !== expectedRevision + 1 ||
          (operation.kind === 'save' &&
            JSON.stringify(record.state) !== JSON.stringify(operation.input.state))
        )
          throw new Error('LEAF_COMPOSER_ACK_MISMATCH');
        const knownCloud = this.cloudRecords.get(composerTargetKey(record));
        if (
          knownCloud?.revision === record.revision &&
          JSON.stringify(knownCloud.state) !== JSON.stringify(record.state)
        )
          throw new Error('LEAF_COMPOSER_ACK_CLOUD_MISMATCH');
      }
      this.operations.splice(index, 1);
      // Later local edits remain visible; an earlier ACK must not overwrite their candidate.
      for (const record of acknowledgement.records) {
        const key = composerTargetKey(record);
        const knownCloud = this.cloudRecords.get(key);
        const current = knownCloud && knownCloud.revision > record.revision ? knownCloud : record;
        this.cloudRecords.set(key, current);
        if (
          !this.operations.some(
            (pending) =>
              !this.resolvedOperations.has(pending.input.operationId) &&
              operationTargets(pending).some(
                (target) => composerTargetKey(target) === composerTargetKey(record),
              ),
          )
        )
          this.records.set(key, current);
      }
      if (operation.kind === 'move')
        for (const target of operationTargets(operation)) {
          const key = composerTargetKey(target);
          this.slotEpochs.set(key, (this.slotEpochs.get(key) ?? 0) + 1);
        }
      if (operation.kind === 'move') this.leaseVersion += 1;
      await this.persist(lifetime);
    }
    this.assertLifetime(lifetime);
    if (this.conflicts.length && this.conflictError) {
      this.notify('conflict', this.conflictError);
      if (
        !requiredTargets ||
        requiredTargets.some((target) => this.blockedTargets.has(composerTargetKey(target)))
      )
        throw this.conflictError;
    } else
      this.notify(
        this.operations.some(
          (operation) => !this.resolvedOperations.has(operation.input.operationId),
        ) || this.hasUnpublishedLocalRecovery()
          ? 'local'
          : 'cloud-confirmed',
      );
  }
}
