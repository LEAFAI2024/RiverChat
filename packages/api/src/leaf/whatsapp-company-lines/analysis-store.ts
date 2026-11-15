import { randomUUID } from 'node:crypto';
import type {
  WhatsAppCompanyLineAnalysisWorkItem,
  WhatsAppCompanyLineAnalysisWorkInput,
} from './analysis';
import type { PostgresPool } from './postgres';
import { createWhatsAppCompanyLineAnalysisWorkItem } from './analysis';
import { WhatsAppCompanyLineError } from './types';

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const workItemIdPattern = /^[\da-f]{64}$/;
const maxPostgresBigint = 9_223_372_036_854_775_807n;

const analysisErrorCodes = [
  'SOURCE_UNAVAILABLE',
  'SOURCE_REVISION_CONFLICT',
  'ANALYSIS_PROVIDER_UNAVAILABLE',
  'ANALYSIS_OUTPUT_INVALID',
  'CHECKPOINT_CONFLICT',
  'ANALYSIS_FAILED',
] as const;

export type WhatsAppCompanyLineAnalysisErrorCode = (typeof analysisErrorCodes)[number];

export interface ClaimedWhatsAppCompanyLineAnalysisWorkItem
  extends WhatsAppCompanyLineAnalysisWorkItem {
  readonly attemptCount: number;
  readonly leaseWorkerId: string;
  readonly leaseToken: string;
  readonly leaseExpiresAt: string;
}

export interface WhatsAppCompanyLineAnalysisLease {
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly workItemId: string;
  readonly leaseToken: string;
}

export interface WhatsAppCompanyLineFailedAnalysisWorkItem {
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly workItemId: string;
  readonly attemptCount: number;
  readonly lastErrorCode: WhatsAppCompanyLineAnalysisErrorCode;
}

export interface WhatsAppCompanyLineAnalysisCheckpointKey {
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly pipelineId: string;
}

export interface WhatsAppCompanyLineAnalysisCheckpoint
  extends WhatsAppCompanyLineAnalysisCheckpointKey {
  readonly checkpointVersion: string;
  readonly sourceCursor: string | null;
  readonly coverageStartedAt: string | null;
  readonly coverageThrough: string | null;
  readonly processedWorkCount: string;
}

export interface WhatsAppCompanyLineAnalysisCheckpointUpdate
  extends WhatsAppCompanyLineAnalysisCheckpointKey {
  readonly expectedVersion: string;
  readonly sourceCursor: string;
  readonly coverageStartedAt: string;
  readonly coverageThrough: string;
  readonly processedWorkCountDelta: string;
}

interface AnalysisWorkRow {
  readonly tenant_id: string;
  readonly line_id: string;
  readonly identity_generation: number;
  readonly work_item_id: string;
  readonly pipeline_id: string;
  readonly source_kind: string;
  readonly source_id: string;
  readonly source_revision: string;
  readonly operation: string;
  readonly source_observed_at: Date | string;
  readonly attempt_count: number;
  readonly lease_worker_id: string;
  readonly lease_token: string;
  readonly lease_expires_at: Date | string;
}

interface CheckpointRow {
  readonly tenant_id: string;
  readonly line_id: string;
  readonly identity_generation: number;
  readonly pipeline_id: string;
  readonly checkpoint_version: string;
  readonly source_cursor: string | null;
  readonly coverage_started_at: Date | string | null;
  readonly coverage_through: Date | string | null;
  readonly processed_work_count: string;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isOpaqueIdentifier(value: unknown, maxLength = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !hasControlCharacter(value)
  );
}

function isCanonicalTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(Date.parse(value)).toISOString() === value
  );
}

function isCanonicalInt8(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 19 || !/^(0|[1-9]\d*)$/.test(value)) {
    return false;
  }
  return BigInt(value) <= maxPostgresBigint;
}

function requireTenantId(tenantId: unknown): asserts tenantId is string {
  if (!isOpaqueIdentifier(tenantId)) {
    throw new WhatsAppCompanyLineError('INVALID_TENANT_ID');
  }
}

function requireCheckpointKey(key: WhatsAppCompanyLineAnalysisCheckpointKey): void {
  requireTenantId(key?.tenantId);
  if (typeof key !== 'object' || key === null || !uuidPattern.test(key.lineId)) {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
  if (!Number.isSafeInteger(key.identityGeneration) || key.identityGeneration <= 0) {
    throw new WhatsAppCompanyLineError('INVALID_IDENTITY_GENERATION');
  }
  if (!isOpaqueIdentifier(key.pipelineId, 128)) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
}

function requireLease(lease: WhatsAppCompanyLineAnalysisLease): void {
  if (typeof lease !== 'object' || lease === null) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
  requireTenantId(lease.tenantId);
  if (!uuidPattern.test(lease.lineId)) {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
  if (!Number.isSafeInteger(lease.identityGeneration) || lease.identityGeneration <= 0) {
    throw new WhatsAppCompanyLineError('INVALID_IDENTITY_GENERATION');
  }
  if (!workItemIdPattern.test(lease.workItemId) || !uuidPattern.test(lease.leaseToken)) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
}

function sanitizeAnalysisErrorCode(value: unknown): WhatsAppCompanyLineAnalysisErrorCode {
  if (typeof value === 'string' && analysisErrorCodes.some((code) => code === value)) {
    return value as WhatsAppCompanyLineAnalysisErrorCode;
  }
  return 'ANALYSIS_FAILED';
}

function requireFailedWorkItem(item: WhatsAppCompanyLineFailedAnalysisWorkItem): void {
  if (typeof item !== 'object' || item === null) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
  requireTenantId(item.tenantId);
  if (!uuidPattern.test(item.lineId)) {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
  if (!Number.isSafeInteger(item.identityGeneration) || item.identityGeneration <= 0) {
    throw new WhatsAppCompanyLineError('INVALID_IDENTITY_GENERATION');
  }
  if (
    !workItemIdPattern.test(item.workItemId) ||
    !Number.isSafeInteger(item.attemptCount) ||
    item.attemptCount <= 0 ||
    item.attemptCount > 2_147_483_647 ||
    !analysisErrorCodes.some((code) => code === item.lastErrorCode)
  ) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
}

function toIsoTimestamp(value: Date | string | null): string | null {
  if (value === null) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

function mapCheckpoint(
  row: CheckpointRow,
  expectedKey: WhatsAppCompanyLineAnalysisCheckpointKey,
): WhatsAppCompanyLineAnalysisCheckpoint {
  const coverageStartedAt = toIsoTimestamp(row.coverage_started_at);
  const coverageThrough = toIsoTimestamp(row.coverage_through);
  if (
    !isOpaqueIdentifier(row.tenant_id) ||
    !uuidPattern.test(row.line_id) ||
    !Number.isSafeInteger(row.identity_generation) ||
    row.identity_generation <= 0 ||
    !isOpaqueIdentifier(row.pipeline_id, 128) ||
    !isCanonicalInt8(row.checkpoint_version) ||
    row.tenant_id !== expectedKey.tenantId ||
    row.line_id !== expectedKey.lineId ||
    row.identity_generation !== expectedKey.identityGeneration ||
    row.pipeline_id !== expectedKey.pipelineId ||
    (row.source_cursor !== null && !isOpaqueIdentifier(row.source_cursor, 4096)) ||
    (row.coverage_started_at !== null && coverageStartedAt === null) ||
    (row.coverage_through !== null && coverageThrough === null) ||
    !isCanonicalInt8(row.processed_work_count)
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  if (
    coverageStartedAt !== null &&
    coverageThrough !== null &&
    Date.parse(coverageThrough) < Date.parse(coverageStartedAt)
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }

  return {
    tenantId: row.tenant_id,
    lineId: row.line_id,
    identityGeneration: row.identity_generation,
    pipelineId: row.pipeline_id,
    checkpointVersion: row.checkpoint_version,
    sourceCursor: row.source_cursor,
    coverageStartedAt,
    coverageThrough,
    processedWorkCount: row.processed_work_count,
  };
}

function mapClaimedWork(
  row: AnalysisWorkRow,
  expectedTenantId: string,
  expectedWorkerId: string,
  expectedLeaseToken: string,
): ClaimedWhatsAppCompanyLineAnalysisWorkItem {
  const sourceObservedAt = toIsoTimestamp(row.source_observed_at);
  const leaseExpiresAt = toIsoTimestamp(row.lease_expires_at);
  if (
    !isOpaqueIdentifier(row.tenant_id) ||
    row.tenant_id !== expectedTenantId ||
    !uuidPattern.test(row.line_id) ||
    !Number.isSafeInteger(row.identity_generation) ||
    row.identity_generation <= 0 ||
    !workItemIdPattern.test(row.work_item_id) ||
    !isOpaqueIdentifier(row.pipeline_id, 128) ||
    (row.source_kind !== 'message' && row.source_kind !== 'active_matter') ||
    !isOpaqueIdentifier(row.source_id, 1024) ||
    !isOpaqueIdentifier(row.source_revision, 256) ||
    (row.operation !== 'upsert' && row.operation !== 'remove') ||
    sourceObservedAt === null ||
    !Number.isSafeInteger(row.attempt_count) ||
    row.attempt_count <= 0 ||
    !isOpaqueIdentifier(row.lease_worker_id) ||
    row.lease_worker_id !== expectedWorkerId ||
    row.lease_token !== expectedLeaseToken ||
    leaseExpiresAt === null
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }

  return {
    workItemId: row.work_item_id,
    tenantId: row.tenant_id,
    lineId: row.line_id,
    identityGeneration: row.identity_generation,
    pipelineId: row.pipeline_id,
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    sourceRevision: row.source_revision,
    operation: row.operation,
    sourceObservedAt,
    attemptCount: row.attempt_count,
    leaseWorkerId: row.lease_worker_id,
    leaseToken: row.lease_token,
    leaseExpiresAt,
  };
}

function requireUpdatedRow(rowCount: number | null, rowsLength: number): void {
  if (rowsLength !== 1 || (rowCount !== null && rowCount !== 1)) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_LEASE_CONFLICT');
  }
}

function requireCheckpointUpdate(input: WhatsAppCompanyLineAnalysisCheckpointUpdate): void {
  requireCheckpointKey(input);
  if (
    !isCanonicalInt8(input.expectedVersion) ||
    BigInt(input.expectedVersion) >= maxPostgresBigint ||
    !isOpaqueIdentifier(input.sourceCursor, 4096) ||
    !isCanonicalTimestamp(input.coverageStartedAt) ||
    !isCanonicalTimestamp(input.coverageThrough) ||
    Date.parse(input.coverageThrough) < Date.parse(input.coverageStartedAt) ||
    !isCanonicalInt8(input.processedWorkCountDelta)
  ) {
    throw new WhatsAppCompanyLineError('ANALYSIS_CHECKPOINT_INVALID');
  }
}

/** Tenant-scoped work queue and checkpoint storage; it stores metadata only, never message bodies. */
export class WhatsAppCompanyLineAnalysisStore {
  constructor(private readonly pool: PostgresPool) {}

  async enqueue(
    tenantId: string,
    input: WhatsAppCompanyLineAnalysisWorkInput,
  ): Promise<'inserted' | 'already_exists'> {
    requireTenantId(tenantId);
    const workItem = createWhatsAppCompanyLineAnalysisWorkItem(input);
    if (workItem.tenantId !== tenantId) {
      throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
    }

    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        readonly eligible: boolean;
        readonly work_item_id: string | null;
      }>(
        `WITH eligible AS MATERIALIZED (
          SELECT 1 FROM leaf_whatsapp_company.lines
          WHERE tenant_id=$1 AND line_id=$2 AND number_type='company' FOR SHARE
        ), inserted AS (
        INSERT INTO leaf_whatsapp_company.analysis_work_items (
          tenant_id, line_id, identity_generation, work_item_id, pipeline_id, source_kind,
          source_id, source_revision, operation, source_observed_at
        ) SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz FROM eligible WHERE true
        ON CONFLICT (tenant_id, line_id, identity_generation, work_item_id) DO NOTHING
        RETURNING work_item_id
        ) SELECT EXISTS (SELECT 1 FROM eligible) AS eligible,
          (SELECT work_item_id FROM inserted) AS work_item_id`,
        [
          workItem.tenantId,
          workItem.lineId,
          workItem.identityGeneration,
          workItem.workItemId,
          workItem.pipelineId,
          workItem.sourceKind,
          workItem.sourceId,
          workItem.sourceRevision,
          workItem.operation,
          workItem.sourceObservedAt,
        ],
      );
      if (result.rows.length !== 1 || typeof result.rows[0]?.eligible !== 'boolean') {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      if (!result.rows[0].eligible) throw new WhatsAppCompanyLineError('COMPANY_LINE_NOT_FOUND');
      return result.rows[0].work_item_id ? 'inserted' : 'already_exists';
    } finally {
      client.release();
    }
  }

  async claimNext(
    tenantId: string,
    workerId: string,
    leaseDurationMs: number,
  ): Promise<ClaimedWhatsAppCompanyLineAnalysisWorkItem | null> {
    requireTenantId(tenantId);
    if (
      !isOpaqueIdentifier(workerId) ||
      !Number.isSafeInteger(leaseDurationMs) ||
      leaseDurationMs <= 0
    ) {
      throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
    }

    const leaseToken = randomUUID();
    const client = await this.pool.connect();
    try {
      const result = await client.query<AnalysisWorkRow>(
        `WITH candidate AS (
          SELECT tenant_id, line_id, identity_generation, work_item_id
          FROM leaf_whatsapp_company.analysis_work_items
          WHERE tenant_id = $1
            AND EXISTS (SELECT 1 FROM leaf_whatsapp_company.lines line
              WHERE line.tenant_id=analysis_work_items.tenant_id
                AND line.line_id=analysis_work_items.line_id AND line.number_type='company')
            AND (
              (state = 'queued' AND available_at <= clock_timestamp())
              OR (state = 'processing' AND lease_expires_at <= clock_timestamp())
            )
          ORDER BY available_at, created_at, line_id, identity_generation, work_item_id
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        ), eligible AS MATERIALIZED (
          SELECT line.tenant_id,line.line_id FROM leaf_whatsapp_company.lines line
          JOIN candidate ON candidate.tenant_id=line.tenant_id AND candidate.line_id=line.line_id
          WHERE line.number_type='company' FOR SHARE OF line SKIP LOCKED
        )
        UPDATE leaf_whatsapp_company.analysis_work_items AS item
        SET state = 'processing', attempt_count = item.attempt_count + 1,
            lease_worker_id = $2, lease_token = $3::uuid,
            lease_expires_at = clock_timestamp() + ($4 * interval '1 millisecond'),
            completed_at = NULL, updated_at = clock_timestamp()
        FROM candidate, eligible
        WHERE item.tenant_id = candidate.tenant_id
          AND item.line_id = candidate.line_id
          AND eligible.tenant_id = item.tenant_id AND eligible.line_id = item.line_id
          AND item.identity_generation = candidate.identity_generation
          AND item.work_item_id = candidate.work_item_id
        RETURNING item.tenant_id, item.line_id, item.identity_generation, item.work_item_id,
          item.pipeline_id, item.source_kind, item.source_id, item.source_revision,
          item.operation, item.source_observed_at, item.attempt_count,
          item.lease_worker_id, item.lease_token, item.lease_expires_at`,
        [tenantId, workerId, leaseToken, leaseDurationMs],
      );
      if (result.rows.length === 0) {
        return null;
      }
      if (result.rows.length !== 1) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      return mapClaimedWork(result.rows[0], tenantId, workerId, leaseToken);
    } finally {
      client.release();
    }
  }

  async complete(lease: WhatsAppCompanyLineAnalysisLease): Promise<void> {
    requireLease(lease);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ readonly work_item_id: string }>(
        `UPDATE leaf_whatsapp_company.analysis_work_items
        SET state = 'completed', completed_at = clock_timestamp(),
            lease_worker_id = NULL, lease_token = NULL, lease_expires_at = NULL,
            last_error_code = NULL, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND line_id = $2 AND identity_generation = $3
          AND work_item_id = $4 AND state = 'processing' AND lease_token = $5::uuid
          AND lease_expires_at > clock_timestamp()
        RETURNING work_item_id`,
        [
          lease.tenantId,
          lease.lineId,
          lease.identityGeneration,
          lease.workItemId,
          lease.leaseToken,
        ],
      );
      requireUpdatedRow(result.rowCount, result.rows.length);
    } finally {
      client.release();
    }
  }

  async fail(lease: WhatsAppCompanyLineAnalysisLease, errorCode: unknown): Promise<void> {
    requireLease(lease);
    const safeErrorCode = sanitizeAnalysisErrorCode(errorCode);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ readonly work_item_id: string }>(
        `UPDATE leaf_whatsapp_company.analysis_work_items
        SET state = 'failed', completed_at = NULL,
            lease_worker_id = NULL, lease_token = NULL, lease_expires_at = NULL,
            last_error_code = $6, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND line_id = $2 AND identity_generation = $3
          AND work_item_id = $4 AND state = 'processing' AND lease_token = $5::uuid
          AND lease_expires_at > clock_timestamp()
        RETURNING work_item_id`,
        [
          lease.tenantId,
          lease.lineId,
          lease.identityGeneration,
          lease.workItemId,
          lease.leaseToken,
          safeErrorCode,
        ],
      );
      requireUpdatedRow(result.rowCount, result.rows.length);
    } finally {
      client.release();
    }
  }

  async retry(
    lease: WhatsAppCompanyLineAnalysisLease,
    availableAt: string,
    errorCode: unknown,
  ): Promise<void> {
    requireLease(lease);
    if (!isCanonicalTimestamp(availableAt)) {
      throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
    }
    const safeErrorCode = sanitizeAnalysisErrorCode(errorCode);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ readonly work_item_id: string }>(
        `UPDATE leaf_whatsapp_company.analysis_work_items
        SET state = 'queued', available_at = $6::timestamptz, completed_at = NULL,
            lease_worker_id = NULL, lease_token = NULL, lease_expires_at = NULL,
            last_error_code = $7, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND line_id = $2 AND identity_generation = $3
          AND work_item_id = $4 AND state = 'processing' AND lease_token = $5::uuid
          AND lease_expires_at > clock_timestamp()
        RETURNING work_item_id`,
        [
          lease.tenantId,
          lease.lineId,
          lease.identityGeneration,
          lease.workItemId,
          lease.leaseToken,
          availableAt,
          safeErrorCode,
        ],
      );
      requireUpdatedRow(result.rowCount, result.rows.length);
    } finally {
      client.release();
    }
  }

  /** Explicit CAS retry for terminal failures; no failed item is requeued implicitly. */
  async retryFailed(
    item: WhatsAppCompanyLineFailedAnalysisWorkItem,
    availableAt: string,
  ): Promise<void> {
    requireFailedWorkItem(item);
    if (!isCanonicalTimestamp(availableAt)) {
      throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ readonly work_item_id: string }>(
        `UPDATE leaf_whatsapp_company.analysis_work_items
        SET state = 'queued', available_at = $5::timestamptz, completed_at = NULL,
            lease_worker_id = NULL, lease_token = NULL, lease_expires_at = NULL,
            last_error_code = NULL, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND line_id = $2 AND identity_generation = $3
          AND work_item_id = $4 AND state = 'failed' AND attempt_count = $6
          AND last_error_code = $7
        RETURNING work_item_id`,
        [
          item.tenantId,
          item.lineId,
          item.identityGeneration,
          item.workItemId,
          availableAt,
          item.attemptCount,
          item.lastErrorCode,
        ],
      );
      requireUpdatedRow(result.rowCount, result.rows.length);
    } finally {
      client.release();
    }
  }

  async getCheckpoint(
    key: WhatsAppCompanyLineAnalysisCheckpointKey,
  ): Promise<WhatsAppCompanyLineAnalysisCheckpoint | null> {
    requireCheckpointKey(key);
    const client = await this.pool.connect();
    try {
      const result = await client.query<CheckpointRow>(
        `SELECT tenant_id, line_id, identity_generation, pipeline_id,
          checkpoint_version::text AS checkpoint_version, source_cursor,
          coverage_started_at, coverage_through,
          processed_work_count::text AS processed_work_count
        FROM leaf_whatsapp_company.analysis_checkpoints
        WHERE tenant_id = $1 AND line_id = $2 AND identity_generation = $3 AND pipeline_id = $4`,
        [key.tenantId, key.lineId, key.identityGeneration, key.pipelineId],
      );
      if (result.rows.length === 0) {
        return null;
      }
      if (result.rows.length !== 1) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      return mapCheckpoint(result.rows[0], key);
    } finally {
      client.release();
    }
  }

  async compareAndSetCheckpoint(
    input: WhatsAppCompanyLineAnalysisCheckpointUpdate,
  ): Promise<WhatsAppCompanyLineAnalysisCheckpoint> {
    requireCheckpointUpdate(input);
    const client = await this.pool.connect();
    try {
      const result = await client.query<CheckpointRow>(
        `INSERT INTO leaf_whatsapp_company.analysis_checkpoints (
          tenant_id, line_id, identity_generation, pipeline_id, checkpoint_version,
          source_cursor, coverage_started_at, coverage_through, processed_work_count
        )
        SELECT $1, $2, $3, $4, $5::bigint + 1, $6, $7::timestamptz, $8::timestamptz, $9::bigint
        WHERE $5::bigint = 0
        ON CONFLICT (tenant_id, line_id, identity_generation, pipeline_id) DO UPDATE
        SET checkpoint_version = leaf_whatsapp_company.analysis_checkpoints.checkpoint_version + 1,
            source_cursor = EXCLUDED.source_cursor,
            coverage_started_at = EXCLUDED.coverage_started_at,
            coverage_through = EXCLUDED.coverage_through,
            processed_work_count =
              leaf_whatsapp_company.analysis_checkpoints.processed_work_count +
              EXCLUDED.processed_work_count,
            updated_at = clock_timestamp()
        WHERE leaf_whatsapp_company.analysis_checkpoints.checkpoint_version = $5::bigint
        RETURNING tenant_id, line_id, identity_generation, pipeline_id,
          checkpoint_version::text AS checkpoint_version, source_cursor,
          coverage_started_at, coverage_through,
          processed_work_count::text AS processed_work_count`,
        [
          input.tenantId,
          input.lineId,
          input.identityGeneration,
          input.pipelineId,
          input.expectedVersion,
          input.sourceCursor,
          input.coverageStartedAt,
          input.coverageThrough,
          input.processedWorkCountDelta,
        ],
      );
      if (result.rows.length === 0) {
        throw new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT');
      }
      if (result.rows.length !== 1) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      return mapCheckpoint(result.rows[0], input);
    } finally {
      client.release();
    }
  }
}
