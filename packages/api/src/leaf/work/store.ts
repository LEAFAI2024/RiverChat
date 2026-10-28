import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  LeafStoredWorkOrderSnapshot,
  LeafWorkObject,
  LeafWorkPage,
  LeafWorkTask,
} from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../foundation/types';
import {
  maxWorkCapturePayloadBytes,
  maxWorkPayloadDepth,
  maxWorkPayloadProperties,
  maxWorkResponseBytes,
} from './limits';
import { hash, MAX_CACHE_AGE_MS, type LeafFoundation } from '../foundation/service';
import { preflightWorkJson, validateLosslessJsonNumbers } from './payload';
import { FoundationError, requireId } from '../foundation/types';
import { isWorkCalendarDate } from './dates';

const sourceId = z.number().int().positive();
const positiveId = z
  .string()
  .max(16)
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const maxWorkOrderPayloadBytes = maxWorkCapturePayloadBytes;
const maxWorkOrderSourceIdentityBytes = 256;
const maxWorkOrderSourceToolBytes = 128;
const maxCapturedPayloadBytes = maxWorkCapturePayloadBytes;
const groupSyncErrorCodes = [
  'SOURCE_UNAVAILABLE',
  'SOURCE_PAGE_FAILED',
  'SOURCE_SCOPE_MISMATCH',
  'SOURCE_TOTAL_CHANGED',
  'PERSISTENCE_FAILED',
  'AUTHORIZATION_CHANGED',
] as const;
const groupSyncPhases = [
  'discovering_tasks',
  'capturing_tasks',
  'discovering_work_orders',
  'capturing_work_orders',
] as const;
const optionalSourceId = z.number().int().nonnegative().nullable().optional();
const groupSyncRunIdSchema = z.string().uuid();
const groupSyncCounter = z.number().int().nonnegative().safe();
const groupSyncStartSchema = z
  .object({
    sourceTool: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/),
    sourceContract: z.string().trim().min(1).max(128),
  })
  .strict();
const groupSyncCheckpointSchema = z
  .object({
    phase: z.enum(groupSyncPhases),
    taskOffset: groupSyncCounter,
    taskTotal: groupSyncCounter.nullable(),
    taskCaptured: groupSyncCounter,
    taskFailed: groupSyncCounter,
    taskHasMore: z.boolean().nullable(),
    workOrderOffset: groupSyncCounter,
    workOrderTotal: groupSyncCounter.nullable(),
    workOrderCaptured: groupSyncCounter,
    workOrderFailed: groupSyncCounter,
    workOrderHasMore: z.boolean().nullable(),
    lastErrorCode: z.enum(groupSyncErrorCodes).nullable(),
  })
  .strict();
const taskSchema = z
  .object({
    ai_tasks_id: sourceId,
    id_group: sourceId,
    name: z.string().min(1),
    status: z.string().min(1),
    id_house: optionalSourceId,
    primary_ai_complaints_id: optionalSourceId,
  })
  .passthrough();
const subtaskSchema = z
  .object({
    ai_subtasks_id: sourceId,
    ai_tasks_id: sourceId,
    id_work_order: optionalSourceId,
  })
  .passthrough();
const subtaskOrderSql = `CASE
  WHEN jsonb_typeof(s.payload->'step_index') IN ('number','string')
    AND s.payload->>'step_index' ~ '^[0-9]{1,9}$'
  THEN (s.payload->>'step_index')::numeric
  ELSE NULL
END NULLS LAST, s.source_order ASC NULLS LAST, s.subtask_id ASC`;

export interface ExactTaskCapture {
  /** Entire exact-ID MCP detail object, including top-level assigned_admin. */
  sourcePayload: unknown;
  /** Original MCP task object, without dropping source columns. */
  task: unknown;
  /** Original MCP subtask objects, assembled from every verified detail page. */
  subtasks: unknown;
  sourceTool: 'get_ai_task_details' | 'list_tasks';
  /** True only when every get_ai_task_details subtask page was read and validated. */
  subtasksComplete?: boolean;
  sourceReadAt: Date;
}

/**
 * An opaque Work Order detail supplied by a trusted service layer. Identity values are separate
 * from the raw payload because no official Group-scoped detail payload contract is established.
 */
export interface ExactWorkOrderCapture {
  requestedGroupId: string;
  requestedWorkOrderId: string;
  sourceGroupId: string | number;
  sourceWorkOrderId: string | number;
  sourceIdentity: string;
  sourceTool: string;
  /** Serialized JSON text; kept unknown at this trust boundary and validated at runtime. */
  sourcePayload: unknown;
  sourceReadAt: Date;
}

export type LeafGroupSyncStatus = 'running' | 'completed' | 'partial' | 'failed';
export type LeafGroupSyncPhase = (typeof groupSyncPhases)[number];
export type LeafGroupSyncErrorCode = (typeof groupSyncErrorCodes)[number];

export interface LeafGroupSyncStart {
  sourceTool: string;
  sourceContract: string;
}

export interface LeafGroupSyncCheckpoint {
  phase: LeafGroupSyncPhase;
  taskOffset: number;
  taskTotal: number | null;
  taskCaptured: number;
  taskFailed: number;
  taskHasMore: boolean | null;
  workOrderOffset: number;
  workOrderTotal: number | null;
  workOrderCaptured: number;
  workOrderFailed: number;
  workOrderHasMore: boolean | null;
  lastErrorCode: LeafGroupSyncErrorCode | null;
}

export interface LeafGroupSyncRun extends LeafGroupSyncCheckpoint {
  runId: string;
  groupId: string;
  sourceTool: string;
  sourceContract: string;
  status: LeafGroupSyncStatus;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface LeafGroupSyncRunPage {
  runs: LeafGroupSyncRun[];
  page: { limit: number; offset: number; total: number; hasMore: boolean };
}

export interface WorkSearch {
  groupId: string;
  query?: string;
  status?: string;
  fromDate?: string;
  throughDate?: string;
  limit?: number;
  offset?: number;
}

export interface WorkPageRequest {
  limit: number;
  offset: number;
}

export interface LeafTaskConversationPage {
  page: {
    unit: 'conversations';
    limit: number;
    offset: number;
    total: number;
    hasMore: boolean;
  };
  conversations: { conversation_id: string; linked_at: string }[];
}

type LeafJsonValue = string | number | boolean | null | LeafJsonValue[] | LeafJsonObject;
interface LeafJsonObject {
  [key: string]: LeafJsonValue;
}
interface CapturedSubtaskRow {
  subtask_id: string | number;
  work_order_id: string | number | null;
  source_order: string | number | null;
  payload?: LeafJsonObject;
  payload_json?: string;
  source_payload_hash?: string | null;
  payload_integrity?: 'verified' | 'unverified_legacy';
}
interface CapturedTaskRow {
  capture_id: string;
  group_id: string;
  task_id: string | number;
  name: string;
  status: string;
  house_id: string | number | null;
  complaint_id: string | number | null;
  task_payload?: LeafJsonObject;
  task_payload_json?: string;
  source_payload?: LeafJsonObject | null;
  source_payload_json?: string | null;
  source_payload_hash?: string | null;
  source_tool: string;
  source_read_at: Date | string;
  captured_at: Date | string;
  completeness: string;
  subtask_count: number;
  subtasks_may_be_truncated: boolean;
  subtasks: CapturedSubtaskRow[];
}

interface CapturedWorkOrderRow {
  capture_id: string;
  group_id: string;
  work_order_id: string | number;
  source_identity: string | null;
  source_tool: string | null;
  source_payload_json: string | null;
  source_payload_bytes: number;
  source_payload_hash: string;
  source_read_at: Date | string;
  captured_at: Date | string;
  subtask_references: {
    task_capture_id: string;
    task_id: string | number;
    task_source_read_at: Date | string;
    task_payload_json: string;
    task_source_payload_json: string | null;
    task_source_payload_hash: string | null;
    subtask_id: string | number;
    subtask_payload_json: string;
    subtask_payload_hash: string | null;
  }[];
  reference_total: string | number;
}

interface CapturedWorkOrderTaskRow
  extends Omit<CapturedTaskRow, 'task_payload' | 'source_payload' | 'subtasks'> {
  task_payload_json: string;
  source_payload_json: string | null;
}

interface CapturedWorkOrderSubtaskRow extends Omit<CapturedSubtaskRow, 'payload'> {
  capture_id: string;
  payload_json: string;
}

interface GroupSyncRunRow {
  run_id: string;
  group_id: string;
  source_tool: string;
  source_contract: string;
  status: string;
  phase: string;
  task_offset: string | number;
  task_total: string | number | null;
  task_captured: string | number;
  task_failed: string | number;
  task_has_more: boolean | null;
  work_order_offset: string | number;
  work_order_total: string | number | null;
  work_order_captured: string | number;
  work_order_failed: string | number;
  work_order_has_more: boolean | null;
  last_error_code: string | null;
  started_at: Date | string;
  updated_at: Date | string;
  finished_at: Date | string | null;
}

function normalizeGroupSyncRun(row: GroupSyncRunRow): LeafGroupSyncRun {
  const status = z.enum(['running', 'completed', 'partial', 'failed']).safeParse(row.status);
  const phase = z.enum(groupSyncPhases).safeParse(row.phase);
  const lastErrorCode =
    row.last_error_code === null ? null : z.enum(groupSyncErrorCodes).parse(row.last_error_code);
  if (!status.success || !phase.success) throw new FoundationError('INVALID_STORED_WORK_SYNC_RUN');
  return {
    runId: row.run_id,
    groupId: row.group_id,
    sourceTool: row.source_tool,
    sourceContract: row.source_contract,
    status: status.data,
    phase: phase.data,
    taskOffset: parseStoredCount(row.task_offset),
    taskTotal: row.task_total === null ? null : parseStoredCount(row.task_total),
    taskCaptured: parseStoredCount(row.task_captured),
    taskFailed: parseStoredCount(row.task_failed),
    taskHasMore: row.task_has_more,
    workOrderOffset: parseStoredCount(row.work_order_offset),
    workOrderTotal: row.work_order_total === null ? null : parseStoredCount(row.work_order_total),
    workOrderCaptured: parseStoredCount(row.work_order_captured),
    workOrderFailed: parseStoredCount(row.work_order_failed),
    workOrderHasMore: row.work_order_has_more,
    lastErrorCode,
    startedAt: parseStoredTimestamp(row.started_at),
    updatedAt: parseStoredTimestamp(row.updated_at),
    finishedAt: row.finished_at === null ? null : parseStoredTimestamp(row.finished_at),
  };
}

function parseStoredId(value: string | number, minimum: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum)
    throw new FoundationError('INVALID_STORED_WORK_ID');
  return parsed;
}

function parseStoredCount(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new FoundationError('INVALID_STORED_WORK_COUNT');
  return parsed;
}

function parseStoredTimestamp(value: Date | string): string {
  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.getTime()))
    throw new FoundationError('INVALID_STORED_WORK_TIMESTAMP');
  return timestamp.toISOString();
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new FoundationError('INVALID_WORK_SOURCE');
    return serialized;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

function validateWorkObject(
  value: unknown,
  errorCode: string,
  maxBytes: number | null = maxCapturedPayloadBytes,
  serializedValue?: string,
): LeafWorkObject {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
      throw new Error('not_object');
    preflightWorkJson(value, errorCode, maxBytes ?? Number.MAX_SAFE_INTEGER);
    const json = serializedValue ?? JSON.stringify(value);
    if (json === undefined || (maxBytes !== null && Buffer.byteLength(json, 'utf8') > maxBytes))
      throw new Error('invalid_size');
    const parsed = JSON.parse(json) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('not_object');
    let propertyCount = 0;
    const pending: { value: unknown; depth: number }[] = [{ value: parsed, depth: 1 }];
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current) continue;
      if (current.depth > maxWorkPayloadDepth) throw new Error('too_deep');
      if (current.value === null || typeof current.value !== 'object') continue;
      if (Array.isArray(current.value)) {
        propertyCount += current.value.length;
        if (propertyCount > maxWorkPayloadProperties) throw new Error('too_many_properties');
        for (let index = 0; index < current.value.length; index += 1)
          pending.push({ value: current.value[index], depth: current.depth + 1 });
        continue;
      }
      const record = current.value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        propertyCount += 1;
        if (propertyCount > maxWorkPayloadProperties) throw new Error('too_many_properties');
        pending.push({ value: record[key], depth: current.depth + 1 });
      }
    }
    if (!isDeepStrictEqual(value, parsed)) throw new Error('not_json');
    return parsed as LeafWorkObject;
  } catch {
    throw new FoundationError(errorCode);
  }
}

function validateWorkPage(page: WorkPageRequest): void {
  if (
    !Number.isSafeInteger(page.limit) ||
    page.limit < 1 ||
    !Number.isSafeInteger(page.offset) ||
    page.offset < 0
  )
    throw new FoundationError('INVALID_WORK_SEARCH');
}

function createWorkPage<TUnit extends LeafWorkPage['unit']>(
  unit: TUnit,
  limit: number,
  offset: number,
  total: number,
): LeafWorkPage & { unit: TUnit } {
  return { unit, limit, offset, total, hasMore: offset + limit < total };
}

function exactPositiveId(value: unknown): string | null {
  if (typeof value === 'string') return positiveId.safeParse(value).success ? value : null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

function getWorkOrderSourceSubtaskId(
  payload: LeafWorkObject,
  groupId: string,
  workOrderId: number,
): number | null {
  const parsed = z
    .object({
      item: z
        .object({
          id_group: z.number().int().positive().safe(),
          id_work_order: z.number().int().positive().safe(),
          ai_subtasks_id: z.number().int().nonnegative().safe().nullable().optional(),
        })
        .passthrough(),
    })
    .passthrough()
    .safeParse(payload);
  if (
    !parsed.success ||
    String(parsed.data.item.id_group) !== groupId ||
    parsed.data.item.id_work_order !== workOrderId ||
    !parsed.data.item.ai_subtasks_id
  )
    return null;
  return parsed.data.item.ai_subtasks_id;
}

function exactTaskSubtaskSourceMatchSql(taskAlias: string, subtaskAlias: string): string {
  return `${taskAlias}.source_payload IS NOT NULL
    AND jsonb_typeof(${taskAlias}.source_payload->'ai_subtasks')='array'
    AND jsonb_typeof(${taskAlias}.source_payload #> '{ai_tasks,ai_tasks_id}')='number'
    AND ${taskAlias}.source_payload #>> '{ai_tasks,ai_tasks_id}'=${taskAlias}.task_id::text
    AND jsonb_typeof(${taskAlias}.source_payload #> '{ai_tasks,id_group}')='number'
    AND ${taskAlias}.source_payload #>> '{ai_tasks,id_group}'=${taskAlias}.group_id
    AND jsonb_typeof(${subtaskAlias}.payload->'ai_subtasks_id')='number'
    AND ${subtaskAlias}.payload->>'ai_subtasks_id'=${subtaskAlias}.subtask_id::text
    AND jsonb_typeof(${subtaskAlias}.payload->'ai_tasks_id')='number'
    AND ${subtaskAlias}.payload->>'ai_tasks_id'=${taskAlias}.task_id::text
    AND jsonb_typeof(${subtaskAlias}.payload->'id_work_order')='number'
    AND ${subtaskAlias}.payload->>'id_work_order'=${subtaskAlias}.work_order_id::text
    AND (
      SELECT COUNT(*)=1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(${taskAlias}.source_payload->'ai_subtasks')='array'
          THEN ${taskAlias}.source_payload->'ai_subtasks' ELSE '[]'::jsonb END
      ) AS source_subtask(value)
      WHERE jsonb_typeof(source_subtask.value->'ai_subtasks_id')='number'
        AND source_subtask.value->>'ai_subtasks_id'=${subtaskAlias}.subtask_id::text
        AND jsonb_typeof(source_subtask.value->'ai_tasks_id')='number'
        AND source_subtask.value->>'ai_tasks_id'=${taskAlias}.task_id::text
        AND jsonb_typeof(source_subtask.value->'id_work_order')='number'
        AND source_subtask.value->>'id_work_order'=${subtaskAlias}.work_order_id::text
    )`;
}

function exactWorkOrderSourceSubtaskMatchSql(workOrderAlias: string, subtaskAlias: string): string {
  return `jsonb_typeof(${workOrderAlias}.source_payload #> '{item,id_group}')='number'
    AND ${workOrderAlias}.source_payload #>> '{item,id_group}'=${workOrderAlias}.group_id
    AND jsonb_typeof(${workOrderAlias}.source_payload #> '{item,id_work_order}')='number'
    AND ${workOrderAlias}.source_payload #>> '{item,id_work_order}'=${workOrderAlias}.work_order_id::text
    AND jsonb_typeof(${workOrderAlias}.source_payload #> '{item,ai_subtasks_id}')='number'
    AND ${workOrderAlias}.source_payload #>> '{item,ai_subtasks_id}'=${subtaskAlias}.subtask_id::text`;
}

function validateWorkOrderSourceMetadata(
  sourceIdentity: unknown,
  sourceTool: unknown,
  errorCode: string,
): { sourceIdentity: string; sourceTool: string } {
  if (
    typeof sourceIdentity !== 'string' ||
    sourceIdentity.trim().length === 0 ||
    Buffer.byteLength(sourceIdentity, 'utf8') > maxWorkOrderSourceIdentityBytes ||
    typeof sourceTool !== 'string' ||
    sourceTool.trim().length === 0 ||
    Buffer.byteLength(sourceTool, 'utf8') > maxWorkOrderSourceToolBytes
  )
    throw new FoundationError(errorCode);
  return { sourceIdentity, sourceTool };
}

function validateParsedWorkOrderPayload(
  value: unknown,
  errorCode: string,
  oversizedCode: string,
): LeafWorkObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new FoundationError(errorCode);

  let propertyCount = 0;
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 1 }];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    if (current.depth > maxWorkPayloadDepth) throw new FoundationError(errorCode);
    const item = current.value;
    if (item === null || typeof item !== 'object') {
      if (typeof item === 'number' && (!Number.isFinite(item) || Object.is(item, -0)))
        throw new FoundationError(errorCode);
      continue;
    }

    if (Array.isArray(item)) {
      if (item.length > maxWorkPayloadProperties) throw new FoundationError(oversizedCode);
      propertyCount += item.length;
      if (propertyCount > maxWorkPayloadProperties) throw new FoundationError(oversizedCode);
      for (let index = 0; index < item.length; index += 1)
        pending.push({ value: item[index], depth: current.depth + 1 });
      continue;
    }

    if (Object.getPrototypeOf(item) !== Object.prototype) throw new FoundationError(errorCode);
    const record = item as Record<string, unknown>;
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      propertyCount += 1;
      if (propertyCount > maxWorkPayloadProperties) throw new FoundationError(oversizedCode);
      pending.push({ value: record[key], depth: current.depth + 1 });
    }
  }
  return value as LeafWorkObject;
}

function parseSerializedWorkOrderPayload(
  value: unknown,
  errorCode = 'INVALID_WORK_SOURCE',
  oversizedCode = 'WORK_PAYLOAD_TOO_LARGE',
): { json: string; canonical: string; value: LeafWorkObject } {
  if (typeof value !== 'string') throw new FoundationError(errorCode);
  if (Buffer.byteLength(value, 'utf8') > maxWorkOrderPayloadBytes)
    throw new FoundationError(oversizedCode);
  validateLosslessJsonNumbers(value, errorCode);

  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new FoundationError(errorCode);
  }
  const object = validateParsedWorkOrderPayload(parsed, errorCode, oversizedCode);
  let canonical: string;
  try {
    canonical = canonicalJson(object);
  } catch {
    throw new FoundationError(errorCode);
  }
  if (Buffer.byteLength(canonical, 'utf8') > maxWorkOrderPayloadBytes)
    throw new FoundationError(oversizedCode);
  return { json: canonical, canonical, value: object };
}

async function assertJsonbPayloadSizes(
  db: PoolClient,
  payloads: string[],
  errorCode: string,
  maxBytes: number,
): Promise<void> {
  if (payloads.length === 0) return;
  const result = await db.query<{ payload_bytes: number }>(
    `SELECT octet_length(payload.value::jsonb::text)::int AS payload_bytes
     FROM unnest($1::text[]) WITH ORDINALITY AS payload(value, position)
     ORDER BY payload.position`,
    [payloads],
  );
  if (
    result.rows.length !== payloads.length ||
    result.rows.some(
      (row) => !Number.isSafeInteger(row.payload_bytes) || row.payload_bytes > maxBytes,
    )
  )
    throw new FoundationError(errorCode);
}

function validateWorkReferenceIdentity(
  taskPayload: LeafWorkObject,
  taskSourcePayload: LeafWorkObject | null,
  taskId: number,
  groupId: string,
  subtaskPayload: LeafWorkObject,
  subtaskId: number,
  workOrderId: number,
): void {
  const task = taskSchema.safeParse(taskPayload);
  const subtask = subtaskSchema.safeParse(subtaskPayload);
  if (
    !task.success ||
    task.data.ai_tasks_id !== taskId ||
    String(task.data.id_group) !== groupId ||
    !subtask.success ||
    subtask.data.ai_tasks_id !== taskId ||
    subtask.data.ai_subtasks_id !== subtaskId ||
    exactPositiveId(subtask.data.id_work_order) !== String(workOrderId)
  )
    throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');

  if (taskSourcePayload === null) return;
  const source = z
    .object({
      ai_tasks: taskSchema,
      ai_subtasks: z.array(subtaskSchema),
    })
    .passthrough()
    .safeParse(taskSourcePayload);
  if (
    !source.success ||
    source.data.ai_tasks.ai_tasks_id !== taskId ||
    String(source.data.ai_tasks.id_group) !== groupId ||
    !isDeepStrictEqual(source.data.ai_tasks, taskPayload)
  )
    throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
  const matchingSubtasks = source.data.ai_subtasks.filter(
    (item) => item.ai_subtasks_id === subtaskId,
  );
  if (matchingSubtasks.length !== 1 || !isDeepStrictEqual(matchingSubtasks[0], subtaskPayload))
    throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
}

function normalizeCapturedTask(
  row: CapturedTaskRow,
  subtaskSelection: 'complete' | 'reference_subset' = 'complete',
): LeafWorkTask {
  const completeness = row.completeness;
  if (completeness !== 'bounded_exact_id' && completeness !== 'legacy_incomplete_source')
    throw new FoundationError('INVALID_STORED_WORK_COMPLETENESS');
  const taskId = parseStoredId(row.task_id, 1);
  const taskPayload =
    row.task_payload_json !== undefined
      ? parseSerializedWorkOrderPayload(
          row.task_payload_json,
          'INVALID_STORED_WORK_PAYLOAD',
          'STORED_WORK_PAYLOAD_TOO_LARGE',
        ).value
      : validateWorkObject(row.task_payload, 'INVALID_STORED_WORK_PAYLOAD');
  const parsedTask = taskSchema.safeParse(taskPayload);
  const houseId = row.house_id === null ? null : parseStoredId(row.house_id, 0);
  const complaintId = row.complaint_id === null ? null : parseStoredId(row.complaint_id, 0);
  if (
    !parsedTask.success ||
    parsedTask.data.ai_tasks_id !== taskId ||
    String(parsedTask.data.id_group) !== row.group_id ||
    parsedTask.data.name !== row.name ||
    parsedTask.data.status !== row.status ||
    (parsedTask.data.id_house ?? null) !== houseId ||
    (parsedTask.data.primary_ai_complaints_id ?? null) !== complaintId
  )
    throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');

  let sourcePayload: LeafJsonObject | null;
  if (row.source_payload_json !== undefined) {
    sourcePayload =
      row.source_payload_json === null
        ? null
        : parseSerializedWorkOrderPayload(
            row.source_payload_json,
            'INVALID_STORED_WORK_PAYLOAD',
            'STORED_WORK_PAYLOAD_TOO_LARGE',
          ).value;
  } else if (row.source_payload === null || row.source_payload === undefined) {
    sourcePayload = null;
  } else {
    sourcePayload = validateWorkObject(row.source_payload, 'INVALID_STORED_WORK_PAYLOAD');
  }
  const sourcePayloadHash = row.source_payload_hash ?? null;
  if (sourcePayload === null && sourcePayloadHash !== null)
    throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
  const parsedSource = sourcePayload
    ? z
        .object({
          ai_tasks: taskSchema,
          ai_subtasks: z.array(subtaskSchema),
        })
        .passthrough()
        .safeParse(sourcePayload)
    : null;
  if (
    parsedSource !== null &&
    (!parsedSource.success ||
      !Object.prototype.hasOwnProperty.call(sourcePayload, 'assigned_admin'))
  )
    throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
  if (
    parsedSource?.success &&
    (parsedSource.data.ai_tasks.ai_tasks_id !== taskId ||
      String(parsedSource.data.ai_tasks.id_group) !== row.group_id ||
      !isDeepStrictEqual(parsedSource.data.ai_tasks, parsedTask.data))
  )
    throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
  const sourcePayloadVerified = sourcePayload !== null && sourcePayloadHash !== null;
  if (sourcePayloadVerified && hash(canonicalJson(sourcePayload)) !== sourcePayloadHash)
    throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');

  const sourceSubtasks = new Map<number, z.infer<typeof subtaskSchema>>();
  if (parsedSource?.success) {
    for (const sourceSubtask of parsedSource.data.ai_subtasks) {
      if (sourceSubtasks.has(sourceSubtask.ai_subtasks_id))
        throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
      sourceSubtasks.set(sourceSubtask.ai_subtasks_id, sourceSubtask);
    }
  }

  const seenSubtaskIds = new Set<number>();
  const subtasks = row.subtasks.map((subtask) => {
    const subtaskId = parseStoredId(subtask.subtask_id, 1);
    const workOrderId =
      subtask.work_order_id === null ? null : parseStoredId(subtask.work_order_id, 0);
    const sourceOrder =
      subtask.source_order == null ? null : parseStoredId(subtask.source_order, 0);
    const payload =
      subtask.payload_json !== undefined
        ? parseSerializedWorkOrderPayload(
            subtask.payload_json,
            'INVALID_STORED_WORK_PAYLOAD',
            'STORED_WORK_PAYLOAD_TOO_LARGE',
          ).value
        : validateWorkObject(subtask.payload, 'INVALID_STORED_WORK_PAYLOAD');
    const parsedSubtask = subtaskSchema.safeParse(payload);
    if (
      !parsedSubtask.success ||
      parsedSubtask.data.ai_subtasks_id !== subtaskId ||
      parsedSubtask.data.ai_tasks_id !== taskId ||
      (parsedSubtask.data.id_work_order ?? null) !== workOrderId ||
      seenSubtaskIds.has(subtaskId)
    )
      throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
    seenSubtaskIds.add(subtaskId);

    const sourceSubtask = sourceSubtasks.get(subtaskId);
    if (
      sourcePayload !== null &&
      (!sourceSubtask || !isDeepStrictEqual(sourceSubtask, parsedSubtask.data))
    )
      throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');

    const subtaskPayloadHash = subtask.source_payload_hash ?? null;
    const subtaskHashVerified = subtaskPayloadHash !== null;
    if (subtaskHashVerified && hash(canonicalJson(payload)) !== subtaskPayloadHash)
      throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');

    const {
      source_payload_hash: _sourceHash,
      payload_integrity: _storedIntegrity,
      payload_json: _payloadJson,
      ...subtaskRow
    } = subtask;
    return {
      ...subtaskRow,
      subtask_id: subtaskId,
      work_order_id: workOrderId,
      source_order: sourceOrder,
      payload,
      payload_integrity:
        sourcePayloadVerified || subtaskHashVerified
          ? ('verified' as const)
          : ('unverified_legacy' as const),
    };
  });

  const storedSubtaskCount = parseStoredCount(row.subtask_count);
  if (sourcePayload !== null && sourceSubtasks.size !== storedSubtaskCount)
    throw new FoundationError('INVALID_STORED_WORK_COUNT');
  if (subtaskSelection === 'complete') {
    if (storedSubtaskCount !== subtasks.length)
      throw new FoundationError('INVALID_STORED_WORK_COUNT');
  }

  const {
    source_payload_hash: _sourcePayloadHash,
    task_payload_json: _taskPayloadJson,
    source_payload_json: _sourcePayloadJson,
    ...taskRow
  } = row;
  return {
    ...taskRow,
    task_id: taskId,
    task_payload: taskPayload,
    source_payload: sourcePayload,
    source_read_at: parseStoredTimestamp(row.source_read_at),
    captured_at: parseStoredTimestamp(row.captured_at),
    completeness,
    house_id: houseId,
    complaint_id: complaintId,
    payload_integrity: sourcePayloadVerified ? 'verified' : 'unverified_legacy',
    subtask_count: storedSubtaskCount,
    subtasks,
  };
}

/** Stores only exact-ID, group-checked MCP captures. It never asserts group completeness. */
export class LeafWorkStore {
  constructor(
    private readonly pool: Pool,
    private readonly foundation: LeafFoundation,
  ) {}

  async bootstrap(): Promise<void> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration',0))",
      );
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_task_captures (
        capture_id uuid PRIMARY KEY,
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
        group_id text NOT NULL, task_id bigint NOT NULL,
        name text NOT NULL, status text NOT NULL,
        house_id bigint, complaint_id bigint,
        task_payload jsonb NOT NULL, source_payload jsonb, source_payload_hash text,
        source_tool text NOT NULL CHECK (source_tool = 'get_ai_task_details'),
        source_read_at timestamptz NOT NULL,
        captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        completeness text NOT NULL CHECK (completeness = 'bounded_exact_id'),
        subtask_count integer NOT NULL,
        subtasks_may_be_truncated boolean NOT NULL,
        FOREIGN KEY (tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await db.query(`ALTER TABLE leaf_foundation.work_task_captures
        DROP CONSTRAINT IF EXISTS work_task_captures_source_tool_check`);
      await db.query(`ALTER TABLE leaf_foundation.work_task_captures
        ADD CONSTRAINT work_task_captures_source_tool_check
        CHECK (source_tool IN ('get_ai_task_details','list_tasks'))`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_task_captures_lookup
        ON leaf_foundation.work_task_captures
        (tenant_id,river_user_id,group_id,task_id,captured_at DESC)`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_task_captures_source_lookup
        ON leaf_foundation.work_task_captures
        (tenant_id,river_user_id,group_id,task_id,source_read_at DESC,captured_at DESC)`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_task_captures_identity_lookup
        ON leaf_foundation.work_task_captures
        (tenant_id,river_user_id,leaf_user_id,group_id,task_id,captured_at DESC)`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_task_captures_source_identity_lookup
        ON leaf_foundation.work_task_captures
        (tenant_id,river_user_id,leaf_user_id,group_id,task_id,source_read_at DESC,captured_at DESC)`);
      await db.query(`ALTER TABLE leaf_foundation.work_task_captures
        ADD COLUMN IF NOT EXISTS source_payload jsonb`);
      await db.query(`ALTER TABLE leaf_foundation.work_task_captures
        ADD COLUMN IF NOT EXISTS source_payload_hash text`);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_subtask_captures (
        capture_id uuid NOT NULL REFERENCES leaf_foundation.work_task_captures(capture_id),
        subtask_id bigint NOT NULL, task_id bigint NOT NULL,
        work_order_id bigint, source_order integer, payload jsonb NOT NULL,
        PRIMARY KEY (capture_id,subtask_id)
      )`);
      await db.query(`ALTER TABLE leaf_foundation.work_subtask_captures
        ADD COLUMN IF NOT EXISTS source_order integer`);
      await db.query(`ALTER TABLE leaf_foundation.work_subtask_captures
        ADD COLUMN IF NOT EXISTS source_payload_hash text`);
      await db.query(`UPDATE leaf_foundation.work_task_captures
        SET subtasks_may_be_truncated=TRUE
        WHERE subtasks_may_be_truncated IS DISTINCT FROM TRUE`);
      await db.query(`UPDATE leaf_foundation.work_subtask_captures s
        SET source_order=(source_item.ordinality - 1)::integer
        FROM leaf_foundation.work_task_captures c,
          LATERAL jsonb_array_elements(CASE
            WHEN jsonb_typeof(c.source_payload->'ai_subtasks')='array'
              THEN c.source_payload->'ai_subtasks'
            ELSE '[]'::jsonb
          END)
            WITH ORDINALITY AS source_item(payload, ordinality)
        WHERE s.capture_id=c.capture_id
          AND s.source_order IS NULL
          AND s.subtask_id::text=source_item.payload->>'ai_subtasks_id'
          AND source_item.ordinality <= 2147483648`);
      await db.query(`UPDATE leaf_foundation.work_subtask_captures
        SET work_order_id=0
        WHERE work_order_id IS NULL AND payload->>'id_work_order'='0'`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_subtask_captures_order_lookup
        ON leaf_foundation.work_subtask_captures (work_order_id) WHERE work_order_id IS NOT NULL`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS work_task_captures_scope_reference
        ON leaf_foundation.work_task_captures
        (capture_id,tenant_id,river_user_id,leaf_user_id,group_id)`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS work_subtask_captures_order_reference
        ON leaf_foundation.work_subtask_captures (capture_id,subtask_id,work_order_id)`);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_order_captures (
        capture_id uuid PRIMARY KEY,
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
        group_id text NOT NULL, work_order_id bigint NOT NULL,
        source_identity text NOT NULL CHECK (length(btrim(source_identity)) > 0),
        source_tool text NOT NULL CHECK (length(btrim(source_tool)) > 0),
        source_payload jsonb NOT NULL, source_payload_hash text NOT NULL,
        source_read_at timestamptz NOT NULL,
        captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        FOREIGN KEY (tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS work_order_captures_scope_reference
        ON leaf_foundation.work_order_captures
        (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id)`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_order_captures_exact_lookup
        ON leaf_foundation.work_order_captures
        (tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
         source_read_at DESC,captured_at DESC,capture_id DESC)`);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_order_subtask_references (
        work_order_capture_id uuid NOT NULL,
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
        group_id text NOT NULL, work_order_id bigint NOT NULL,
        task_capture_id uuid NOT NULL, subtask_id bigint NOT NULL,
        linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (work_order_capture_id,task_capture_id,subtask_id),
        FOREIGN KEY (work_order_capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id)
          REFERENCES leaf_foundation.work_order_captures
            (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id),
        FOREIGN KEY (task_capture_id,tenant_id,river_user_id,leaf_user_id,group_id)
          REFERENCES leaf_foundation.work_task_captures
            (capture_id,tenant_id,river_user_id,leaf_user_id,group_id),
        FOREIGN KEY (task_capture_id,subtask_id,work_order_id)
          REFERENCES leaf_foundation.work_subtask_captures
            (capture_id,subtask_id,work_order_id)
      )`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_order_subtask_references_scope_lookup
        ON leaf_foundation.work_order_subtask_references
        (tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
         work_order_capture_id,task_capture_id,subtask_id)`);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_conversation_links (
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text,
        conversation_id uuid NOT NULL, group_id text NOT NULL, task_id bigint NOT NULL,
        linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        FOREIGN KEY (tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      // Legacy links have no reliable LEAF identity. Keep them untouched but unreadable;
      // the partial indexes allow new links to be distinct for each authenticated LEAF user.
      await db.query(`ALTER TABLE leaf_foundation.work_conversation_links
        ADD COLUMN IF NOT EXISTS leaf_user_id text`);
      await db.query(`ALTER TABLE leaf_foundation.work_conversation_links
        DROP CONSTRAINT IF EXISTS work_conversation_links_pkey`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS work_conversation_links_identity_unique
        ON leaf_foundation.work_conversation_links
        (tenant_id,river_user_id,leaf_user_id,conversation_id,group_id,task_id)
        WHERE leaf_user_id IS NOT NULL`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS work_conversation_links_legacy_unique
        ON leaf_foundation.work_conversation_links
        (tenant_id,river_user_id,conversation_id,group_id,task_id)
        WHERE leaf_user_id IS NULL`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_conversation_links_identity_task_lookup
        ON leaf_foundation.work_conversation_links
        (tenant_id,river_user_id,leaf_user_id,group_id,task_id,linked_at DESC)`);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_capture_attempts (
        attempt_id uuid PRIMARY KEY,
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text,
        group_id text NOT NULL,
        task_id bigint NOT NULL, outcome text NOT NULL CHECK (outcome IN ('captured','failed')),
        capture_id uuid, error_code text, attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        FOREIGN KEY (tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await db.query(`ALTER TABLE leaf_foundation.work_capture_attempts
        ADD COLUMN IF NOT EXISTS leaf_user_id text`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_capture_attempts_identity_lookup
        ON leaf_foundation.work_capture_attempts
        (tenant_id,river_user_id,leaf_user_id,group_id,attempted_at DESC)`);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_group_sync_runs (
        run_id uuid PRIMARY KEY,
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
        group_id text NOT NULL,
        source_tool text NOT NULL CHECK (source_tool ~ '^[a-z][a-z0-9_]{0,127}$'),
        source_contract text NOT NULL CHECK (length(btrim(source_contract)) BETWEEN 1 AND 128),
        status text NOT NULL CHECK (status IN ('running','completed','partial','failed')),
        phase text NOT NULL CHECK (phase IN (
          'discovering_tasks','capturing_tasks','discovering_work_orders','capturing_work_orders')),
        task_offset bigint NOT NULL DEFAULT 0 CHECK (task_offset >= 0),
        task_total bigint CHECK (task_total >= 0),
        task_captured bigint NOT NULL DEFAULT 0 CHECK (task_captured >= 0),
        task_failed bigint NOT NULL DEFAULT 0 CHECK (task_failed >= 0),
        task_has_more boolean,
        work_order_offset bigint NOT NULL DEFAULT 0 CHECK (work_order_offset >= 0),
        work_order_total bigint CHECK (work_order_total >= 0),
        work_order_captured bigint NOT NULL DEFAULT 0 CHECK (work_order_captured >= 0),
        work_order_failed bigint NOT NULL DEFAULT 0 CHECK (work_order_failed >= 0),
        work_order_has_more boolean,
        last_error_code text CHECK (last_error_code IS NULL OR last_error_code IN (
          'SOURCE_UNAVAILABLE','SOURCE_PAGE_FAILED','SOURCE_SCOPE_MISMATCH',
          'SOURCE_TOTAL_CHANGED','PERSISTENCE_FAILED','AUTHORIZATION_CHANGED')),
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        finished_at timestamptz,
        FOREIGN KEY (tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await db.query(`ALTER TABLE leaf_foundation.work_group_sync_runs
        DROP CONSTRAINT IF EXISTS work_group_sync_runs_last_error_code_check,
        ADD CONSTRAINT work_group_sync_runs_last_error_code_check CHECK (
          last_error_code IS NULL OR last_error_code IN (
            'SOURCE_UNAVAILABLE','SOURCE_PAGE_FAILED','SOURCE_SCOPE_MISMATCH',
            'SOURCE_TOTAL_CHANGED','PERSISTENCE_FAILED','AUTHORIZATION_CHANGED',
            'SYNC_RUN_ABANDONED'
          )
        )`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS work_group_sync_runs_one_active_scope
        ON leaf_foundation.work_group_sync_runs
        (tenant_id,river_user_id,leaf_user_id,group_id) WHERE status='running'`);
      await db.query(`CREATE INDEX IF NOT EXISTS work_group_sync_runs_history_lookup
        ON leaf_foundation.work_group_sync_runs
        (tenant_id,river_user_id,leaf_user_id,group_id,started_at DESC,run_id DESC)`);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  async authorize(context: AuthContext, groupId: string): Promise<string> {
    requireId(groupId);
    const scope = await this.foundation.createScope(context, {
      type: 'single',
      groupIds: [groupId],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    if (scope.snapshotVersions.length !== 1 || scope.snapshotVersions[0].groupId !== groupId)
      throw new FoundationError('WORK_SCOPE_CHANGED');
    return scope.snapshotVersions[0].version;
  }

  /** Keep Group/session authorization locked through a caller's local read. */
  async withAuthorizedGroupRead<T>(
    context: AuthContext,
    groupId: string,
    read: (db: PoolClient) => Promise<T>,
    authorizedVersion?: string,
  ): Promise<T> {
    return this.guarded(context, groupId, read, true, authorizedVersion);
  }

  /** Only Work Order IDs referenced by this user's latest captured Tasks in this Group. */
  async capturedWorkOrderIds(context: AuthContext, groupId: string): Promise<number[]> {
    requireId(groupId);
    return this.guarded(context, groupId, async (db) => {
      const result = await db.query<{ work_order_id: number }>(
        `WITH latest AS (
          SELECT DISTINCT ON (task_id) capture_id,source_payload_hash
          FROM leaf_foundation.work_task_captures
          WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
          ORDER BY task_id,source_read_at DESC,captured_at DESC,capture_id DESC
        )
        SELECT DISTINCT s.work_order_id
        FROM latest JOIN leaf_foundation.work_subtask_captures s USING (capture_id)
        WHERE latest.source_payload_hash IS NOT NULL AND s.source_payload_hash IS NOT NULL
          AND s.work_order_id IS NOT NULL AND s.work_order_id > 0
        ORDER BY s.work_order_id`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId],
      );
      return result.rows.map((row) => {
        const id = Number(row.work_order_id);
        if (!Number.isSafeInteger(id) || id < 1) throw new FoundationError('INVALID_WORK_ID');
        return id;
      });
    });
  }

  async capturedTaskCountsByGroup(
    context: AuthContext,
    groupIds: string[],
  ): Promise<Map<string, number>> {
    if (
      groupIds.length < 1 ||
      groupIds.length > 500 ||
      new Set(groupIds).size !== groupIds.length ||
      groupIds.some((groupId) => !positiveId.safeParse(groupId).success)
    )
      throw new FoundationError('INVALID_WORK_SEARCH');
    return this.guardedGroups(context, groupIds, async (db) => {
      const result = await db.query<{ group_id: string; total: string | number }>(
        `WITH latest AS (
          SELECT DISTINCT ON (group_id,task_id) group_id,task_id
          FROM leaf_foundation.work_task_captures
          WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
            AND group_id=ANY($4::text[])
          ORDER BY group_id,task_id,source_read_at DESC,captured_at DESC,capture_id DESC
        ) SELECT group_id,COUNT(*)::text AS total FROM latest GROUP BY group_id`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupIds],
      );
      const counts = new Map(groupIds.map((groupId) => [groupId, 0]));
      for (const row of result.rows) {
        if (!counts.has(row.group_id)) throw new FoundationError('WORK_SCOPE_CHANGED');
        counts.set(row.group_id, parseStoredCount(row.total));
      }
      return counts;
    });
  }

  async capturedWorkOrderInventory(
    context: AuthContext,
    groupId: string,
  ): Promise<{ captured: number; lastSourceReadAt: string | null }> {
    requireId(groupId);
    return this.guarded(context, groupId, async (db) => {
      const result = await db.query<{
        captured: string | number;
        last_source_read_at: Date | string | null;
      }>(
        `SELECT COUNT(DISTINCT work_order_id)::text AS captured,
          MAX(source_read_at) AS last_source_read_at
         FROM leaf_foundation.work_order_captures
         WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId],
      );
      const row = result.rows[0];
      if (!row) throw new FoundationError('INVALID_STORED_WORK_ORDER');
      return {
        captured: parseStoredCount(row.captured),
        lastSourceReadAt:
          row.last_source_read_at == null ? null : parseStoredTimestamp(row.last_source_read_at),
      };
    });
  }

  async capturedWorkOrderDateCounts(
    context: AuthContext,
    groupId: string,
    fromDate: string,
    throughDate: string,
  ): Promise<{ createdInWindow: number; missingOrInvalidEntryDate: number; unverified: number }> {
    requireId(groupId);
    if (!isWorkCalendarDate(fromDate) || !isWorkCalendarDate(throughDate) || fromDate > throughDate)
      throw new FoundationError('INVALID_WORK_SEARCH');
    return this.guarded(context, groupId, async (db) => {
      const counts = { createdInWindow: 0, missingOrInvalidEntryDate: 0, unverified: 0 };
      let afterId = 0;
      while (true) {
        const rows = await db.query<{
          work_order_id: string | number;
          source_payload_json: string | null;
          source_payload_bytes: string | number;
          source_payload_hash: string | null;
        }>(
          `SELECT work_order_id,source_payload_json,source_payload_bytes,source_payload_hash
           FROM (
             SELECT DISTINCT ON (work_order_id) work_order_id,
               CASE WHEN octet_length(source_payload::text)<=$6 THEN source_payload::text ELSE NULL END
                 AS source_payload_json,
               octet_length(source_payload::text) AS source_payload_bytes,source_payload_hash
             FROM leaf_foundation.work_order_captures
             WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
               AND group_id=$4 AND work_order_id>$5
             ORDER BY work_order_id,source_read_at DESC,captured_at DESC,capture_id DESC
           ) latest ORDER BY work_order_id LIMIT 50`,
          [
            context.tenantId,
            context.riverUserId,
            context.leafUserId,
            groupId,
            afterId,
            maxWorkOrderPayloadBytes,
          ],
        );
        for (const row of rows.rows) {
          afterId = parseStoredId(row.work_order_id, 1);
          if (parseStoredCount(row.source_payload_bytes) > maxWorkOrderPayloadBytes)
            throw new FoundationError('STORED_WORK_PAYLOAD_TOO_LARGE');
          if (!row.source_payload_hash) {
            counts.unverified += 1;
            continue;
          }
          const payload = parseSerializedWorkOrderPayload(
            row.source_payload_json,
            'INVALID_STORED_WORK_PAYLOAD',
            'STORED_WORK_PAYLOAD_TOO_LARGE',
          ).value;
          if (hash(canonicalJson(payload)) !== row.source_payload_hash)
            throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
          const detail = z
            .object({
              item: z.object({
                id_work_order: sourceId,
                id_group: sourceId,
                entry_date: z.string(),
              }),
            })
            .safeParse(payload);
          if (
            !detail.success ||
            detail.data.item.id_work_order !== afterId ||
            String(detail.data.item.id_group) !== groupId
          ) {
            counts.unverified += 1;
            continue;
          }
          const rawDate = detail.data.item.entry_date;
          const date = rawDate.slice(0, 10);
          if (
            !isWorkCalendarDate(date) ||
            !(rawDate.length === 10 || rawDate[10] === ' ' || rawDate[10] === 'T')
          ) {
            counts.missingOrInvalidEntryDate += 1;
            continue;
          }
          if (date >= fromDate && date <= throughDate) counts.createdInWindow += 1;
        }
        if (rows.rows.length < 50) break;
      }
      return counts;
    });
  }

  async startGroupSyncRun(
    context: AuthContext,
    groupId: string,
    input: LeafGroupSyncStart,
  ): Promise<string> {
    requireId(groupId);
    const start = groupSyncStartSchema.safeParse(input);
    if (!start.success) throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
    const runId = randomUUID();
    return this.guarded(context, groupId, async (db) => {
      await db.query(
        `UPDATE leaf_foundation.work_group_sync_runs
         SET status='failed',last_error_code='SYNC_RUN_ABANDONED',
             finished_at=clock_timestamp(),updated_at=clock_timestamp()
         WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
           AND group_id=$4 AND status='running'
           AND updated_at < clock_timestamp() - INTERVAL '30 minutes'`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId],
      );
      const active = await db.query(
        `SELECT run_id FROM leaf_foundation.work_group_sync_runs
        WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
          AND group_id=$4 AND status='running'
        LIMIT 1 FOR UPDATE`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId],
      );
      if (active.rows.length > 0) throw new FoundationError('WORK_SYNC_ALREADY_RUNNING');
      await db.query(
        `INSERT INTO leaf_foundation.work_group_sync_runs
          (run_id,tenant_id,river_user_id,leaf_user_id,group_id,source_tool,source_contract,
           status,phase)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'running','discovering_tasks')`,
        [
          runId,
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          start.data.sourceTool,
          start.data.sourceContract,
        ],
      );
      return runId;
    });
  }

  async checkpointGroupSyncRun(
    context: AuthContext,
    groupId: string,
    runId: string,
    input: LeafGroupSyncCheckpoint,
  ): Promise<void> {
    requireId(groupId);
    if (!groupSyncRunIdSchema.safeParse(runId).success)
      throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
    const checkpoint = groupSyncCheckpointSchema.safeParse(input);
    if (!checkpoint.success) throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
    const value = checkpoint.data;
    const taskProcessed = value.taskCaptured + value.taskFailed;
    const workOrdersProcessed = value.workOrderCaptured + value.workOrderFailed;
    if (
      !Number.isSafeInteger(taskProcessed) ||
      !Number.isSafeInteger(workOrdersProcessed) ||
      (value.taskTotal !== null && taskProcessed > value.taskTotal) ||
      (value.workOrderTotal !== null && workOrdersProcessed > value.workOrderTotal) ||
      (value.taskHasMore === false &&
        value.taskTotal !== null &&
        taskProcessed !== value.taskTotal) ||
      (value.workOrderHasMore === false &&
        value.workOrderTotal !== null &&
        workOrdersProcessed !== value.workOrderTotal)
    )
      throw new FoundationError('INVALID_WORK_SYNC_CHECKPOINT');
    await this.guarded(context, groupId, async (db) => {
      const updated = await db.query(
        `UPDATE leaf_foundation.work_group_sync_runs SET
          phase=$6,task_offset=$7,task_total=COALESCE(task_total,$8),
          task_captured=$9,task_failed=$10,task_has_more=$11::boolean,
          work_order_offset=$12,work_order_total=COALESCE(work_order_total,$13),
          work_order_captured=$14,work_order_failed=$15,work_order_has_more=$16::boolean,
          last_error_code=$17,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
          AND run_id=$5 AND status='running'
          AND task_offset <= $7 AND (task_total IS NULL OR $8::bigint IS NULL OR task_total=$8)
          AND task_captured <= $9 AND task_failed <= $10
          AND (task_has_more IS NULL OR $11::boolean IS NOT NULL)
          AND (task_has_more IS DISTINCT FROM FALSE OR $11::boolean IS FALSE)
          AND work_order_offset <= $12
          AND (work_order_total IS NULL OR $13::bigint IS NULL OR work_order_total=$13)
          AND work_order_captured <= $14 AND work_order_failed <= $15
          AND (work_order_has_more IS NULL OR $16::boolean IS NOT NULL)
          AND (work_order_has_more IS DISTINCT FROM FALSE OR $16::boolean IS FALSE)`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          runId,
          value.phase,
          value.taskOffset,
          value.taskTotal,
          value.taskCaptured,
          value.taskFailed,
          value.taskHasMore,
          value.workOrderOffset,
          value.workOrderTotal,
          value.workOrderCaptured,
          value.workOrderFailed,
          value.workOrderHasMore,
          value.lastErrorCode,
        ],
      );
      if (updated.rowCount !== 1) throw new FoundationError('WORK_SYNC_CHECKPOINT_CONFLICT');
    });
  }

  async finishGroupSyncRun(
    context: AuthContext,
    groupId: string,
    runId: string,
  ): Promise<LeafGroupSyncStatus> {
    requireId(groupId);
    if (!groupSyncRunIdSchema.safeParse(runId).success)
      throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
    return this.guarded(context, groupId, async (db) => {
      const selected = await db.query<GroupSyncRunRow>(
        `SELECT * FROM leaf_foundation.work_group_sync_runs
        WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
          AND group_id=$4 AND run_id=$5 FOR UPDATE`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId, runId],
      );
      const row = selected.rows[0];
      if (!row) throw new FoundationError('WORK_SYNC_RUN_NOT_FOUND');
      const run = normalizeGroupSyncRun(row);
      if (run.status !== 'running') return run.status;
      const tasksComplete =
        run.taskHasMore === false &&
        run.taskTotal !== null &&
        run.taskCaptured + run.taskFailed === run.taskTotal;
      const workOrdersComplete =
        run.workOrderHasMore === false &&
        run.workOrderTotal !== null &&
        run.workOrderCaptured + run.workOrderFailed === run.workOrderTotal;
      const allComplete =
        tasksComplete &&
        workOrdersComplete &&
        run.taskFailed === 0 &&
        run.workOrderFailed === 0 &&
        run.lastErrorCode === null;
      const hasProgress =
        run.taskOffset +
          run.workOrderOffset +
          run.taskCaptured +
          run.taskFailed +
          run.workOrderCaptured +
          run.workOrderFailed >
          0 ||
        (run.taskTotal ?? 0) > 0 ||
        (run.workOrderTotal ?? 0) > 0;
      let status: LeafGroupSyncStatus;
      if (allComplete) status = 'completed';
      else if (hasProgress) status = 'partial';
      else status = 'failed';
      const updated = await db.query(
        `UPDATE leaf_foundation.work_group_sync_runs
        SET status=$6,finished_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
          AND run_id=$5 AND status='running'`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId, runId, status],
      );
      if (updated.rowCount !== 1) throw new FoundationError('WORK_SYNC_CHECKPOINT_CONFLICT');
      return status;
    });
  }

  /** Finalizes this caller's own sync ledger row if access was revoked mid-run. No work data is read. */
  async abortGroupSyncRunAfterAuthorizationLoss(
    context: AuthContext,
    groupId: string,
    runId: string,
  ): Promise<void> {
    requireId(groupId);
    if (!groupSyncRunIdSchema.safeParse(runId).success)
      throw new FoundationError('INVALID_WORK_SYNC_REQUEST');
    await this.pool.query(
      `UPDATE leaf_foundation.work_group_sync_runs
       SET status='failed',last_error_code='AUTHORIZATION_CHANGED',
           finished_at=clock_timestamp(),updated_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
         AND group_id=$4 AND run_id=$5 AND status='running'`,
      [context.tenantId, context.riverUserId, context.leafUserId, groupId, runId],
    );
  }

  async groupSyncRunHistory(
    context: AuthContext,
    groupId: string,
    page: WorkPageRequest = { limit: 25, offset: 0 },
  ): Promise<LeafGroupSyncRunPage> {
    requireId(groupId);
    if (
      !Number.isSafeInteger(page.limit) ||
      page.limit < 1 ||
      !Number.isSafeInteger(page.offset) ||
      page.offset < 0
    )
      throw new FoundationError('INVALID_WORK_SEARCH');
    return this.guarded(context, groupId, async (db) => {
      const values = [context.tenantId, context.riverUserId, context.leafUserId, groupId];
      const [count, result] = await Promise.all([
        db.query<{ total: string | number }>(
          `SELECT COUNT(*)::text AS total FROM leaf_foundation.work_group_sync_runs
          WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4`,
          values,
        ),
        db.query<GroupSyncRunRow>(
          `SELECT * FROM leaf_foundation.work_group_sync_runs
          WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
          ORDER BY started_at DESC,run_id DESC LIMIT $5 OFFSET $6`,
          [...values, page.limit, page.offset],
        ),
      ]);
      const total = parseStoredCount(count.rows[0]?.total ?? 0);
      const runs = result.rows.map(normalizeGroupSyncRun);
      return {
        runs,
        page: {
          limit: page.limit,
          offset: page.offset,
          total,
          hasMore: page.offset + runs.length < total,
        },
      };
    });
  }

  private async guarded<T>(
    context: AuthContext,
    groupId: string,
    run: (db: PoolClient) => Promise<T>,
    consistentSnapshot = false,
    authorizedVersion?: string,
  ): Promise<T> {
    const version = await this.authorize(context, groupId);
    if (authorizedVersion !== undefined && authorizedVersion !== version)
      throw new FoundationError('WORK_SCOPE_CHANGED');
    const db = await this.pool.connect();
    try {
      await db.query(consistentSnapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', context.tenantId, context.riverUserId]),
      ]);
      const checked = await db.query<{
        leaf_user_id: string;
        expires_at: Date;
        session_revoked_at: Date | null;
        membership_revoked_at: Date | null;
        status: string;
        version: string;
        captured_at: Date;
      }>(
        `SELECT i.leaf_user_id,s.expires_at,s.revoked_at AS session_revoked_at,
        m.revoked_at AS membership_revoked_at,p.status,p.version,p.captured_at
        FROM leaf_foundation.identities i
        JOIN leaf_foundation.sessions s USING (tenant_id,river_user_id)
        JOIN leaf_foundation.memberships m USING (tenant_id,river_user_id)
        JOIN leaf_foundation.snapshots p USING (tenant_id,river_user_id,group_id)
        WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND s.session_hash=$3 AND m.group_id=$4
        FOR UPDATE OF i,s,m,p`,
        [context.tenantId, context.riverUserId, hash(context.sessionId), groupId],
      );
      const state = checked.rows[0];
      const now = Date.now();
      if (
        checked.rows.length !== 1 ||
        !state ||
        state.leaf_user_id !== context.leafUserId ||
        state.session_revoked_at ||
        state.membership_revoked_at ||
        state.expires_at.getTime() <= now ||
        state.status !== 'ready' ||
        state.version !== version ||
        !state.captured_at ||
        now - state.captured_at.getTime() > MAX_CACHE_AGE_MS
      )
        throw new FoundationError('WORK_SCOPE_CHANGED');
      const result = await run(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  private async guardedGroups<T>(
    context: AuthContext,
    groupIds: string[],
    run: (db: PoolClient) => Promise<T>,
  ): Promise<T> {
    const scope = await this.foundation.createScope(context, {
      type: 'all-group',
      groupIds,
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    const versions = new Map(scope.snapshotVersions.map((entry) => [entry.groupId, entry.version]));
    if (
      scope.type !== 'all-group' ||
      scope.snapshotVersions.length !== groupIds.length ||
      groupIds.some((groupId) => !versions.has(groupId))
    )
      throw new FoundationError('WORK_SCOPE_CHANGED');

    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', context.tenantId, context.riverUserId]),
      ]);
      const checked = await db.query<{
        group_id: string;
        leaf_user_id: string;
        expires_at: Date;
        session_revoked_at: Date | null;
        membership_revoked_at: Date | null;
        status: string;
        version: string;
        captured_at: Date;
      }>(
        `SELECT i.leaf_user_id,m.group_id,s.expires_at,s.revoked_at AS session_revoked_at,
          m.revoked_at AS membership_revoked_at,p.status,p.version,p.captured_at
        FROM leaf_foundation.identities i
        JOIN leaf_foundation.sessions s USING (tenant_id,river_user_id)
        JOIN leaf_foundation.memberships m USING (tenant_id,river_user_id)
        JOIN leaf_foundation.snapshots p USING (tenant_id,river_user_id,group_id)
        WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND s.session_hash=$3
          AND m.group_id=ANY($4::text[])
        FOR UPDATE OF i,s,m,p`,
        [context.tenantId, context.riverUserId, hash(context.sessionId), groupIds],
      );
      const now = Date.now();
      const states = new Map(checked.rows.map((state) => [state.group_id, state]));
      if (checked.rows.length !== groupIds.length || groupIds.some((id) => !states.has(id)))
        throw new FoundationError('WORK_SCOPE_CHANGED');
      for (const groupId of groupIds) {
        const state = states.get(groupId);
        if (
          !state ||
          state.leaf_user_id !== context.leafUserId ||
          state.session_revoked_at ||
          state.membership_revoked_at ||
          state.expires_at.getTime() <= now ||
          state.status !== 'ready' ||
          state.version !== versions.get(groupId) ||
          !state.captured_at ||
          now - state.captured_at.getTime() > MAX_CACHE_AGE_MS
        )
          throw new FoundationError('WORK_SCOPE_CHANGED');
      }
      const result = await run(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  private async linkWorkOrderCaptureToSubtasks(
    db: PoolClient,
    context: AuthContext,
    groupId: string,
    workOrderId: number,
    workOrderCaptureId: string,
  ): Promise<void> {
    await db.query(
      `INSERT INTO leaf_foundation.work_order_subtask_references
        (work_order_capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
         task_capture_id,subtask_id)
       SELECT w.capture_id,$1,$2,$3,$4,w.work_order_id,t.capture_id,s.subtask_id
       FROM leaf_foundation.work_order_captures w
       JOIN leaf_foundation.work_task_captures t
         ON t.tenant_id=w.tenant_id AND t.river_user_id=w.river_user_id
        AND t.leaf_user_id=w.leaf_user_id AND t.group_id=w.group_id
       JOIN leaf_foundation.work_subtask_captures s ON s.capture_id=t.capture_id
       WHERE w.capture_id=$6 AND w.tenant_id=$1 AND w.river_user_id=$2
         AND w.leaf_user_id=$3 AND w.group_id=$4 AND w.work_order_id=$5
         AND t.tenant_id=$1 AND t.river_user_id=$2 AND t.leaf_user_id=$3
         AND t.group_id=$4 AND s.work_order_id=w.work_order_id
         AND ${exactWorkOrderSourceSubtaskMatchSql('w', 's')}
         AND ${exactTaskSubtaskSourceMatchSql('t', 's')}
       ON CONFLICT (work_order_capture_id,task_capture_id,subtask_id) DO NOTHING`,
      [
        context.tenantId,
        context.riverUserId,
        context.leafUserId,
        groupId,
        workOrderId,
        workOrderCaptureId,
      ],
    );
  }

  private async linkTaskCaptureToWorkOrders(
    db: PoolClient,
    context: AuthContext,
    groupId: string,
    taskCaptureId: string,
  ): Promise<void> {
    await db.query(
      `INSERT INTO leaf_foundation.work_order_subtask_references
        (work_order_capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
         task_capture_id,subtask_id)
       SELECT w.capture_id,$1,$2,$3,$4,s.work_order_id,t.capture_id,s.subtask_id
       FROM leaf_foundation.work_task_captures t
       JOIN leaf_foundation.work_subtask_captures s ON s.capture_id=t.capture_id
       JOIN leaf_foundation.work_order_captures w
         ON w.tenant_id=t.tenant_id AND w.river_user_id=t.river_user_id
        AND w.leaf_user_id=t.leaf_user_id AND w.group_id=t.group_id
        AND w.work_order_id=s.work_order_id
       WHERE t.tenant_id=$1 AND t.river_user_id=$2 AND t.leaf_user_id=$3
         AND t.group_id=$4 AND t.capture_id=$5 AND s.work_order_id IS NOT NULL
         AND ${exactWorkOrderSourceSubtaskMatchSql('w', 's')}
         AND ${exactTaskSubtaskSourceMatchSql('t', 's')}
       ON CONFLICT (work_order_capture_id,task_capture_id,subtask_id) DO NOTHING`,
      [context.tenantId, context.riverUserId, context.leafUserId, groupId, taskCaptureId],
    );
  }

  async capture(
    context: AuthContext,
    groupId: string,
    expectedTaskId: number,
    input: ExactTaskCapture,
  ): Promise<string> {
    if (
      !Number.isSafeInteger(expectedTaskId) ||
      expectedTaskId < 1 ||
      !Number.isSafeInteger(Number(groupId))
    )
      throw new FoundationError('INVALID_WORK_ID');
    if (
      (input.sourceTool !== 'get_ai_task_details' && input.sourceTool !== 'list_tasks') ||
      !(input.sourceReadAt instanceof Date) ||
      !Number.isFinite(input.sourceReadAt.getTime())
    )
      throw new FoundationError('INVALID_WORK_SOURCE');
    preflightWorkJson(input.task, 'INVALID_WORK_PAYLOAD');
    preflightWorkJson(
      input.subtasks,
      'INVALID_WORK_PAYLOAD',
      maxCapturedPayloadBytes,
      maxWorkPayloadProperties,
      true,
    );
    preflightWorkJson(input.sourcePayload, 'INVALID_WORK_SOURCE');
    const task = taskSchema.safeParse(input.task);
    const subtasks = z.array(subtaskSchema).safeParse(input.subtasks);
    if (!task.success || !subtasks.success) throw new FoundationError('INVALID_WORK_PAYLOAD');
    if (task.data.ai_tasks_id !== expectedTaskId || String(task.data.id_group) !== groupId)
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    if (
      subtasks.data.some((item) => item.ai_tasks_id !== expectedTaskId) ||
      new Set(subtasks.data.map((item) => item.ai_subtasks_id)).size !== subtasks.data.length
    )
      throw new FoundationError('WORK_SUBTASK_MISMATCH');
    const source = z
      .object({
        ai_tasks: taskSchema,
        ai_subtasks: z.array(subtaskSchema),
      })
      .passthrough()
      .safeParse(input.sourcePayload);
    const registryAssignmentValid =
      input.sourceTool !== 'list_tasks' ||
      (Object.prototype.hasOwnProperty.call(input.task, 'assigned_admin') &&
        source.success &&
        isDeepStrictEqual(source.data.assigned_admin, task.data.assigned_admin));
    if (
      !source.success ||
      !Object.prototype.hasOwnProperty.call(source.data, 'assigned_admin') ||
      !registryAssignmentValid ||
      source.data.ai_tasks.ai_tasks_id !== expectedTaskId ||
      source.data.ai_tasks.id_group !== task.data.id_group ||
      !isDeepStrictEqual(source.data.ai_tasks, input.task) ||
      !isDeepStrictEqual(source.data.ai_subtasks, input.subtasks)
    )
      throw new FoundationError('INVALID_WORK_SOURCE');
    const taskPayloadObject = validateWorkObject(input.task, 'INVALID_WORK_PAYLOAD');
    const sourcePayloadObject = validateWorkObject(input.sourcePayload, 'INVALID_WORK_PAYLOAD');
    const subtaskPayloadObjects = subtasks.data.map((item) =>
      validateWorkObject(item, 'INVALID_WORK_PAYLOAD'),
    );
    const taskPayload = JSON.stringify(taskPayloadObject);
    const sourcePayload = JSON.stringify(sourcePayloadObject);
    const canonicalSourcePayload = canonicalJson(JSON.parse(sourcePayload));
    const sourcePayloadHash = hash(canonicalSourcePayload);
    const subtaskPayloads = subtaskPayloadObjects.map((item) => JSON.stringify(item));
    const subtaskPayloadHashes = subtaskPayloadObjects.map((item) => hash(canonicalJson(item)));
    return this.guarded(context, groupId, async (db) => {
      await assertJsonbPayloadSizes(
        db,
        [taskPayload, sourcePayload, ...subtaskPayloads],
        'WORK_PAYLOAD_TOO_LARGE',
        maxCapturedPayloadBytes,
      );
      const previous = await db.query<{
        capture_id: string;
        source_payload_hash: string | null;
        source_payload: unknown | null;
      }>(
        `SELECT capture_id,source_payload_hash,source_payload
        FROM leaf_foundation.work_task_captures
        WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
          AND group_id=$4 AND task_id=$5
        ORDER BY source_read_at DESC,captured_at DESC,capture_id DESC LIMIT 1 FOR UPDATE`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId, expectedTaskId],
      );
      const latest = previous.rows[0];
      const latestPayload = latest?.source_payload;
      const latestCanonicalPayload = latestPayload == null ? null : canonicalJson(latestPayload);
      const latestHash = latest?.source_payload_hash ?? null;
      if (
        latestCanonicalPayload !== null &&
        latestHash !== null &&
        hash(latestCanonicalPayload) !== latestHash
      )
        throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
      const isDuplicate =
        latest !== undefined &&
        latestCanonicalPayload === canonicalSourcePayload &&
        latestHash !== null &&
        latestHash === sourcePayloadHash;
      let captureId: string;

      if (isDuplicate && latest) {
        const refreshed = await db.query<{ capture_id: string }>(
          `UPDATE leaf_foundation.work_task_captures
          SET source_read_at=GREATEST(source_read_at,$7),
              subtasks_may_be_truncated=subtasks_may_be_truncated AND $8::boolean
          WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
            AND group_id=$4 AND task_id=$5 AND capture_id=$6
          RETURNING capture_id`,
          [
            context.tenantId,
            context.riverUserId,
            context.leafUserId,
            groupId,
            expectedTaskId,
            latest.capture_id,
            input.sourceReadAt,
            input.subtasksComplete !== true,
          ],
        );
        if (refreshed.rows.length !== 1) throw new FoundationError('WORK_CAPTURE_CHANGED');
        captureId = refreshed.rows[0].capture_id;
      } else {
        captureId = randomUUID();
        await db.query(
          `INSERT INTO leaf_foundation.work_task_captures
          (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,name,status,
           house_id,complaint_id,task_payload,source_payload,source_tool,source_read_at,completeness,
             subtask_count,subtasks_may_be_truncated,source_payload_hash)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,'bounded_exact_id',$15,$16,$17)`,
          [
            captureId,
            context.tenantId,
            context.riverUserId,
            context.leafUserId,
            groupId,
            expectedTaskId,
            task.data.name,
            task.data.status,
            task.data.id_house ?? null,
            task.data.primary_ai_complaints_id ?? null,
            taskPayload,
            sourcePayload,
            input.sourceTool,
            input.sourceReadAt,
            subtasks.data.length,
            input.subtasksComplete !== true,
            sourcePayloadHash,
          ],
        );
        for (const [sourceOrder, subtask] of subtasks.data.entries()) {
          await db.query(
            `INSERT INTO leaf_foundation.work_subtask_captures
            (capture_id,subtask_id,task_id,work_order_id,source_order,payload,source_payload_hash)
            VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
            [
              captureId,
              subtask.ai_subtasks_id,
              expectedTaskId,
              subtask.id_work_order ?? null,
              sourceOrder,
              subtaskPayloads[sourceOrder],
              subtaskPayloadHashes[sourceOrder],
            ],
          );
        }
      }
      await this.linkTaskCaptureToWorkOrders(db, context, groupId, captureId);
      await db.query(
        `INSERT INTO leaf_foundation.work_capture_attempts
        (attempt_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,outcome,capture_id,error_code)
        VALUES ($1,$2,$3,$4,$5,$6,'captured',$7,NULL)`,
        [
          randomUUID(),
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          expectedTaskId,
          captureId,
        ],
      );
      return captureId;
    });
  }

  async captureWorkOrder(context: AuthContext, input: ExactWorkOrderCapture): Promise<string> {
    if (!input || typeof input !== 'object') throw new FoundationError('INVALID_WORK_SOURCE');
    const requestedGroupId = positiveId.safeParse(input.requestedGroupId);
    const requestedWorkOrderId = positiveId.safeParse(input.requestedWorkOrderId);
    const sourceGroupId = exactPositiveId(input.sourceGroupId);
    const sourceWorkOrderId = exactPositiveId(input.sourceWorkOrderId);
    if (
      !requestedGroupId.success ||
      !requestedWorkOrderId.success ||
      !sourceGroupId ||
      !sourceWorkOrderId
    )
      throw new FoundationError('INVALID_WORK_ID');
    if (
      sourceGroupId !== input.requestedGroupId ||
      sourceWorkOrderId !== input.requestedWorkOrderId
    )
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    validateWorkOrderSourceMetadata(input.sourceIdentity, input.sourceTool, 'INVALID_WORK_SOURCE');
    if (
      !(input.sourceReadAt instanceof Date) ||
      !Number.isFinite(input.sourceReadAt.getTime()) ||
      !Object.prototype.hasOwnProperty.call(input, 'sourcePayload')
    )
      throw new FoundationError('INVALID_WORK_SOURCE');

    const payload = parseSerializedWorkOrderPayload(input.sourcePayload);
    const payloadHash = hash(payload.canonical);
    const workOrderId = Number(input.requestedWorkOrderId);
    return this.guarded(context, input.requestedGroupId, async (db) => {
      await assertJsonbPayloadSizes(
        db,
        [payload.json],
        'WORK_PAYLOAD_TOO_LARGE',
        maxWorkOrderPayloadBytes,
      );
      const previous = await db.query<{
        capture_id: string;
        source_identity: string;
        source_tool: string;
        source_payload_json: string | null;
        source_payload_bytes: string | number;
        source_payload_hash: string;
      }>(
        `SELECT capture_id,
           CASE WHEN octet_length(source_identity)<=$6 THEN source_identity ELSE NULL END
             AS source_identity,
           CASE WHEN octet_length(source_tool)<=$7 THEN source_tool ELSE NULL END AS source_tool,
           CASE WHEN octet_length(source_payload::text)<=$8
             THEN source_payload::text ELSE NULL END AS source_payload_json,
           octet_length(source_payload::text) AS source_payload_bytes,source_payload_hash
         FROM leaf_foundation.work_order_captures
         WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
           AND group_id=$4 AND work_order_id=$5
         ORDER BY source_read_at DESC,captured_at DESC,capture_id DESC LIMIT 1 FOR UPDATE`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          input.requestedGroupId,
          workOrderId,
          maxWorkOrderSourceIdentityBytes,
          maxWorkOrderSourceToolBytes,
          maxWorkOrderPayloadBytes,
        ],
      );
      const latest = previous.rows[0];
      if (latest)
        validateWorkOrderSourceMetadata(
          latest.source_identity,
          latest.source_tool,
          'INVALID_STORED_WORK_ORDER',
        );
      let latestPayload: ReturnType<typeof parseSerializedWorkOrderPayload> | null = null;
      if (latest) {
        if (Number(parseStoredCount(latest.source_payload_bytes)) > maxWorkOrderPayloadBytes)
          throw new FoundationError('STORED_WORK_PAYLOAD_TOO_LARGE');
        latestPayload = parseSerializedWorkOrderPayload(
          latest.source_payload_json,
          'INVALID_STORED_WORK_PAYLOAD',
          'STORED_WORK_PAYLOAD_TOO_LARGE',
        );
      }
      if (latestPayload !== null && hash(latestPayload.canonical) !== latest?.source_payload_hash)
        throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
      const duplicate =
        latest !== undefined &&
        latest.source_identity === input.sourceIdentity &&
        latest.source_tool === input.sourceTool &&
        latestPayload?.canonical === payload.canonical &&
        latest.source_payload_hash === payloadHash;
      let captureId: string;

      if (duplicate && latest) {
        const refreshed = await db.query<{ capture_id: string }>(
          `UPDATE leaf_foundation.work_order_captures
           SET source_read_at=GREATEST(source_read_at,$7)
           WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
             AND group_id=$4 AND work_order_id=$5 AND capture_id=$6
           RETURNING capture_id`,
          [
            context.tenantId,
            context.riverUserId,
            context.leafUserId,
            input.requestedGroupId,
            workOrderId,
            latest.capture_id,
            input.sourceReadAt,
          ],
        );
        if (refreshed.rows.length !== 1) throw new FoundationError('WORK_CAPTURE_CHANGED');
        captureId = refreshed.rows[0].capture_id;
      } else {
        captureId = randomUUID();
        await db.query(
          `INSERT INTO leaf_foundation.work_order_captures
            (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
             source_identity,source_tool,source_payload,source_payload_hash,source_read_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
          [
            captureId,
            context.tenantId,
            context.riverUserId,
            context.leafUserId,
            input.requestedGroupId,
            workOrderId,
            input.sourceIdentity,
            input.sourceTool,
            payload.json,
            payloadHash,
            input.sourceReadAt,
          ],
        );
      }

      await this.linkWorkOrderCaptureToSubtasks(
        db,
        context,
        input.requestedGroupId,
        workOrderId,
        captureId,
      );
      return captureId;
    });
  }

  async recordFailure(
    context: AuthContext,
    groupId: string,
    taskId: number,
    diagnosticCode: string,
  ): Promise<void> {
    if (!Number.isSafeInteger(taskId) || taskId < 1 || !diagnosticCode)
      throw new FoundationError('INVALID_WORK_ATTEMPT');
    await this.guarded(context, groupId, async (db) => {
      await db.query(
        `INSERT INTO leaf_foundation.work_capture_attempts
      (attempt_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,outcome,capture_id,error_code)
      VALUES ($1,$2,$3,$4,$5,$6,'failed',NULL,$7)`,
        [
          randomUUID(),
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          taskId,
          diagnosticCode,
        ],
      );
    });
  }

  async search(
    context: AuthContext,
    input: WorkSearch,
  ): Promise<{ tasks: LeafWorkTask[]; page: LeafWorkPage }> {
    const limit = input.limit ?? 25;
    const offset = input.offset ?? 0;
    if (
      (input.query !== undefined && input.query.length > 200) ||
      (input.status !== undefined && input.status.length > 100) ||
      (input.fromDate !== undefined && !isWorkCalendarDate(input.fromDate)) ||
      (input.throughDate !== undefined && !isWorkCalendarDate(input.throughDate)) ||
      (input.fromDate !== undefined &&
        input.throughDate !== undefined &&
        input.fromDate > input.throughDate)
    )
      throw new FoundationError('INVALID_WORK_SEARCH');
    validateWorkPage({ limit, offset });
    return this.guarded(context, input.groupId, async (db) => {
      const filters = `WHERE ($5::text IS NULL OR c.status=$5)
        AND ($6::text IS NULL OR c.name ILIKE '%' || $6 || '%' OR
          c.task_payload->>'description' ILIKE '%' || $6 || '%' OR
          c.task_payload->>'source_content' ILIKE '%' || $6 || '%' OR
          c.task_payload->>'remarks' ILIKE '%' || $6 || '%' OR
          c.task_payload->>'action_taken' ILIKE '%' || $6 || '%' OR
          c.task_id::text=$6 OR c.house_id::text=$6 OR c.complaint_id::text=$6 OR
          EXISTS (SELECT 1 FROM leaf_foundation.work_subtask_captures s
            WHERE s.capture_id=c.capture_id AND (s.work_order_id::text=$6 OR
              s.payload->>'action' ILIKE '%' || $6 || '%')))
        AND ($7::text IS NULL OR (c.source_payload_hash IS NOT NULL AND
          LEFT(c.source_payload #>> '{ai_tasks,entry_date}',10)>=$7))
        AND ($8::text IS NULL OR (c.source_payload_hash IS NOT NULL AND
          LEFT(c.source_payload #>> '{ai_tasks,entry_date}',10)<=$8))`;
      const values = [
        context.tenantId,
        context.riverUserId,
        context.leafUserId,
        input.groupId,
        input.status ?? null,
        input.query?.trim() || null,
        input.fromDate ?? null,
        input.throughDate ?? null,
      ];
      const count = await db.query<{ total: string | number }>(
        `WITH latest AS (
          SELECT DISTINCT ON (task_id) * FROM leaf_foundation.work_task_captures
          WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
          ORDER BY task_id,source_read_at DESC,captured_at DESC,capture_id DESC
        ) SELECT COUNT(*)::text AS total FROM latest c ${filters}`,
        values,
      );
      const countRow = count.rows[0];
      if (!countRow) throw new FoundationError('INVALID_STORED_TASK');
      const total = parseStoredCount(countRow.total);
      const result = await db.query<CapturedTaskRow>(
        `WITH latest AS (
      SELECT DISTINCT ON (task_id) * FROM leaf_foundation.work_task_captures
      WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
      ORDER BY task_id,source_read_at DESC,captured_at DESC,capture_id DESC
    )
    SELECT c.capture_id,c.group_id,c.task_id,c.name,c.status,c.house_id,c.complaint_id,
      c.task_payload::text AS task_payload_json,
      c.source_payload::text AS source_payload_json,c.source_payload_hash,
      c.source_tool,c.source_read_at,c.captured_at,
      CASE WHEN c.source_payload IS NULL THEN 'legacy_incomplete_source'
        ELSE c.completeness END AS completeness,
      c.subtask_count,c.subtasks_may_be_truncated,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'subtask_id',s.subtask_id,'work_order_id',s.work_order_id,
        'source_order',s.source_order,'payload_json',s.payload::text,
        'source_payload_hash',s.source_payload_hash)
        ORDER BY ${subtaskOrderSql}) FROM leaf_foundation.work_subtask_captures s
        WHERE s.capture_id=c.capture_id),'[]'::jsonb) AS subtasks
    FROM latest c ${filters}
    ORDER BY c.source_read_at DESC,c.captured_at DESC,c.task_id DESC LIMIT $9 OFFSET $10`,
        [...values, limit, offset],
      );
      return {
        tasks: result.rows.map((row) => normalizeCapturedTask(row)),
        page: createWorkPage('tasks', limit, offset, total),
      };
    });
  }

  async workOrderReferences(
    context: AuthContext,
    groupId: string,
    workOrderId: number,
    page: WorkPageRequest = { limit: 25, offset: 0 },
  ): Promise<{ tasks: LeafWorkTask[]; page: LeafWorkPage }> {
    if (
      !positiveId.safeParse(groupId).success ||
      !Number.isSafeInteger(workOrderId) ||
      workOrderId < 1
    )
      throw new FoundationError('INVALID_WORK_ID');
    validateWorkPage(page);
    return this.guarded(context, groupId, async (db) => {
      const sourceCapture = await db.query<{
        source_payload_json: string;
        source_payload_hash: string;
      }>(
        `SELECT source_payload::text AS source_payload_json,source_payload_hash
         FROM leaf_foundation.work_order_captures
         WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
           AND group_id=$4 AND work_order_id=$5
         ORDER BY source_read_at DESC,captured_at DESC,capture_id DESC LIMIT 1`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId, workOrderId],
      );
      const sourceRow = sourceCapture.rows[0];
      if (!sourceRow)
        return { tasks: [], page: createWorkPage('tasks', page.limit, page.offset, 0) };
      const workOrderPayload = parseSerializedWorkOrderPayload(
        sourceRow.source_payload_json,
        'INVALID_STORED_WORK_PAYLOAD',
        'STORED_WORK_PAYLOAD_TOO_LARGE',
      ).value;
      if (hash(canonicalJson(workOrderPayload)) !== sourceRow.source_payload_hash)
        throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
      const sourceSubtaskId = getWorkOrderSourceSubtaskId(workOrderPayload, groupId, workOrderId);
      if (sourceSubtaskId === null)
        return { tasks: [], page: createWorkPage('tasks', page.limit, page.offset, 0) };

      const summary = await db.query<{
        total_count: string | number;
        candidate_count: string | number;
        page_bytes: string | number;
      }>(
        `WITH candidate_capture_history AS MATERIALIZED (
          SELECT c.capture_id,c.task_id,c.source_read_at,c.captured_at
          FROM leaf_foundation.work_subtask_captures s
          JOIN leaf_foundation.work_task_captures c ON c.capture_id=s.capture_id
          WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
            AND c.group_id=$4 AND s.work_order_id=$5 AND s.subtask_id=$6
            AND ${exactTaskSubtaskSourceMatchSql('c', 's')}
        ), candidate_count AS (
          SELECT COUNT(*)::text AS candidate_count FROM candidate_capture_history
        ), candidate_tasks AS MATERIALIZED (
          SELECT DISTINCT task_id FROM candidate_capture_history
        ), latest AS MATERIALIZED (
          SELECT candidate_tasks.task_id,latest_capture.capture_id,
            latest_capture.source_read_at,latest_capture.captured_at
          FROM candidate_tasks
          CROSS JOIN LATERAL (
            SELECT c.capture_id,c.source_read_at,c.captured_at
            FROM leaf_foundation.work_task_captures c
            WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
              AND c.group_id=$4 AND c.task_id=candidate_tasks.task_id
            ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC
            LIMIT 1
          ) latest_capture
        ), matching AS MATERIALIZED (
          SELECT c.capture_id,c.task_id,c.source_read_at,c.captured_at FROM latest c
          WHERE EXISTS (SELECT 1 FROM leaf_foundation.work_subtask_captures s
            WHERE s.capture_id=c.capture_id AND s.work_order_id=$5 AND s.subtask_id=$6
              AND ${exactTaskSubtaskSourceMatchSql('c', 's')})
          ORDER BY c.source_read_at DESC,c.captured_at DESC,c.task_id DESC
        ), page AS MATERIALIZED (
          SELECT capture_id,task_id,source_read_at,captured_at FROM matching
          ORDER BY source_read_at DESC,captured_at DESC,task_id DESC LIMIT $7 OFFSET $8
        ), page_cost AS (
          SELECT p.capture_id,
            (SELECT COUNT(*)::int FROM (
              SELECT 1 FROM leaf_foundation.work_subtask_captures s
              WHERE s.capture_id=p.capture_id AND s.work_order_id=$5 AND s.subtask_id=$6
                AND ${exactTaskSubtaskSourceMatchSql('c', 's')}
            ) bounded_subtasks) AS subtask_count,
            octet_length(jsonb_build_object(
              'capture_id',c.capture_id,'group_id',c.group_id,'task_id',c.task_id,
              'name',c.name,'status',c.status,'house_id',c.house_id,
              'complaint_id',c.complaint_id,'task_payload',c.task_payload,
              'source_payload',c.source_payload,'source_tool',c.source_tool,
              'source_read_at',c.source_read_at,'captured_at',c.captured_at,
              'completeness',CASE WHEN c.source_payload IS NULL
                THEN 'legacy_incomplete_source' ELSE c.completeness END,
              'subtask_count',c.subtask_count,
              'subtasks_may_be_truncated',c.subtasks_may_be_truncated,
              'subtasks','[]'::jsonb)::text)
            + COALESCE((SELECT SUM(octet_length(jsonb_build_object(
                'subtask_id',s.subtask_id,'work_order_id',s.work_order_id,
                'source_order',s.source_order,'payload',s.payload,
                'payload_integrity','unverified_legacy')::text)+2)
              FROM (
                SELECT s.subtask_id,s.work_order_id,s.source_order,s.payload
                FROM leaf_foundation.work_subtask_captures s
                WHERE s.capture_id=p.capture_id AND s.work_order_id=$5 AND s.subtask_id=$6
                  AND ${exactTaskSubtaskSourceMatchSql('c', 's')}
              ) s),0) AS response_bytes
          FROM page p
          JOIN leaf_foundation.work_task_captures c ON c.capture_id=p.capture_id
        ), page_stats AS (
          SELECT COALESCE(SUM(response_bytes),0)::text AS page_bytes
          FROM page_cost
        )
        SELECT (SELECT COUNT(*)::text FROM matching) AS total_count,
          candidate_count.candidate_count,page_stats.page_bytes
        FROM page_stats CROSS JOIN candidate_count`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          workOrderId,
          sourceSubtaskId,
          page.limit,
          page.offset,
        ],
      );
      const totals = summary.rows[0];
      if (!totals) throw new FoundationError('INVALID_STORED_WORK_REFERENCE_COUNT');
      const total = parseStoredCount(totals.total_count);
      parseStoredCount(totals.candidate_count);
      const pageBytes = parseStoredCount(totals.page_bytes);
      if (pageBytes > maxWorkResponseBytes)
        throw new FoundationError('STORED_WORK_REFERENCES_TOO_LARGE');

      const result = await db.query<CapturedWorkOrderTaskRow>(
        `WITH candidate_capture_history AS MATERIALIZED (
          SELECT c.capture_id,c.task_id,c.source_read_at,c.captured_at
          FROM leaf_foundation.work_subtask_captures s
          JOIN leaf_foundation.work_task_captures c ON c.capture_id=s.capture_id
          WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
            AND c.group_id=$4 AND s.work_order_id=$5 AND s.subtask_id=$6
            AND ${exactTaskSubtaskSourceMatchSql('c', 's')}
        ), candidate_tasks AS MATERIALIZED (
          SELECT DISTINCT task_id FROM candidate_capture_history
        ), latest AS MATERIALIZED (
          SELECT candidate_tasks.task_id,latest_capture.capture_id,
            latest_capture.source_read_at,latest_capture.captured_at
          FROM candidate_tasks
          CROSS JOIN LATERAL (
            SELECT c.capture_id,c.source_read_at,c.captured_at
            FROM leaf_foundation.work_task_captures c
            WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
              AND c.group_id=$4 AND c.task_id=candidate_tasks.task_id
            ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC
            LIMIT 1
          ) latest_capture
        ), page AS MATERIALIZED (
          SELECT c.capture_id,c.task_id,c.source_read_at,c.captured_at FROM latest c
          WHERE EXISTS (SELECT 1 FROM leaf_foundation.work_subtask_captures s
            WHERE s.capture_id=c.capture_id AND s.work_order_id=$5 AND s.subtask_id=$6
              AND ${exactTaskSubtaskSourceMatchSql('c', 's')})
          ORDER BY c.source_read_at DESC,c.captured_at DESC,c.task_id DESC
          LIMIT $7 OFFSET $8
        )
        SELECT c.capture_id,c.group_id,c.task_id,c.name,c.status,c.house_id,c.complaint_id,
          c.task_payload::text AS task_payload_json,
          c.source_payload::text AS source_payload_json,
          c.source_payload_hash,c.source_tool,c.source_read_at,c.captured_at,
          CASE WHEN c.source_payload IS NULL THEN 'legacy_incomplete_source'
            ELSE c.completeness END AS completeness,
          c.subtask_count,c.subtasks_may_be_truncated
        FROM page p
        JOIN leaf_foundation.work_task_captures c ON c.capture_id=p.capture_id
        ORDER BY p.source_read_at DESC,p.captured_at DESC,p.task_id DESC`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          workOrderId,
          sourceSubtaskId,
          page.limit,
          page.offset,
        ],
      );
      const subtasks = await db.query<CapturedWorkOrderSubtaskRow>(
        `SELECT s.capture_id,s.subtask_id,s.work_order_id,s.source_order,
          s.payload::text AS payload_json,
          s.source_payload_hash
         FROM leaf_foundation.work_subtask_captures s
         WHERE s.capture_id=ANY($1::uuid[]) AND s.work_order_id=$2 AND s.subtask_id=$3
         ORDER BY s.capture_id,${subtaskOrderSql}`,
        [result.rows.map((row) => row.capture_id), workOrderId, sourceSubtaskId],
      );
      const subtasksByCapture = new Map<string, CapturedWorkOrderSubtaskRow[]>();
      for (const subtask of subtasks.rows) {
        const rows = subtasksByCapture.get(subtask.capture_id) ?? [];
        rows.push(subtask);
        subtasksByCapture.set(subtask.capture_id, rows);
      }
      const tasks = result.rows.map((row) => {
        const {
          source_payload_hash: taskPayloadHash,
          task_payload_json: taskPayloadJson,
          source_payload_json: taskSourcePayloadJson,
          ...taskRow
        } = row;
        const taskPayload = parseSerializedWorkOrderPayload(
          taskPayloadJson,
          'INVALID_STORED_WORK_PAYLOAD',
          'STORED_WORK_PAYLOAD_TOO_LARGE',
        ).value;
        const taskSourcePayload =
          taskSourcePayloadJson === null
            ? null
            : parseSerializedWorkOrderPayload(
                taskSourcePayloadJson,
                'INVALID_STORED_WORK_PAYLOAD',
                'STORED_WORK_PAYLOAD_TOO_LARGE',
              ).value;
        if (taskSourcePayload === null && taskPayloadHash != null)
          throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
        if (
          taskSourcePayload !== null &&
          taskPayloadHash != null &&
          hash(canonicalJson(taskSourcePayload)) !== taskPayloadHash
        )
          throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
        const linkedSubtasks = (subtasksByCapture.get(row.capture_id) ?? []).map((subtask) => {
          const {
            source_payload_hash: subtaskPayloadHash,
            payload_json: subtaskPayloadJson,
            ...subtaskRow
          } = subtask;
          const parsedSubtaskPayload = parseSerializedWorkOrderPayload(
            subtaskPayloadJson,
            'INVALID_STORED_WORK_PAYLOAD',
            'STORED_WORK_PAYLOAD_TOO_LARGE',
          ).value;
          const taskId = parseStoredId(taskRow.task_id, 1);
          const subtaskId = parseStoredId(subtask.subtask_id, 1);
          validateWorkReferenceIdentity(
            taskPayload,
            taskSourcePayload,
            taskId,
            groupId,
            parsedSubtaskPayload,
            subtaskId,
            workOrderId,
          );
          if (
            subtaskPayloadHash != null &&
            hash(canonicalJson(parsedSubtaskPayload)) !== subtaskPayloadHash
          )
            throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
          return {
            ...subtaskRow,
            payload: parsedSubtaskPayload,
            source_payload_hash: subtaskPayloadHash,
            payload_integrity:
              taskPayloadHash != null && subtaskPayloadHash != null && taskSourcePayload !== null
                ? ('verified' as const)
                : ('unverified_legacy' as const),
          };
        });
        const task = normalizeCapturedTask(
          {
            ...taskRow,
            task_payload: taskPayload,
            source_payload: taskSourcePayload,
            source_payload_hash: taskPayloadHash,
            subtasks: linkedSubtasks,
          },
          'reference_subset',
        );
        return task;
      });
      if (tasks.length > page.limit)
        throw new FoundationError('INVALID_STORED_WORK_REFERENCE_COUNT');
      return { tasks, page: createWorkPage('tasks', page.limit, page.offset, total) };
    });
  }

  async getWorkOrder(
    context: AuthContext,
    groupId: string,
    workOrderId: number,
    page: WorkPageRequest = { limit: 25, offset: 0 },
  ): Promise<LeafStoredWorkOrderSnapshot | null> {
    if (
      !positiveId.safeParse(groupId).success ||
      !Number.isSafeInteger(workOrderId) ||
      workOrderId < 1
    )
      throw new FoundationError('INVALID_WORK_ID');
    validateWorkPage(page);
    return this.guarded(context, groupId, async (db) => {
      const captures = await db.query<
        Omit<CapturedWorkOrderRow, 'subtask_references' | 'reference_total'>
      >(
        `SELECT w.capture_id,w.group_id,w.work_order_id,
          CASE WHEN octet_length(w.source_identity)<=$7
            THEN w.source_identity ELSE NULL END AS source_identity,
          CASE WHEN octet_length(w.source_tool)<=$8
            THEN w.source_tool ELSE NULL END AS source_tool,
          CASE WHEN octet_length(w.source_payload::text) <= $6
            THEN w.source_payload::text ELSE NULL END AS source_payload_json,
          octet_length(w.source_payload::text) AS source_payload_bytes,
          w.source_payload_hash,w.source_read_at,w.captured_at
         FROM leaf_foundation.work_order_captures w
         WHERE w.tenant_id=$1 AND w.river_user_id=$2 AND w.leaf_user_id=$3
           AND w.group_id=$4 AND w.work_order_id=$5
         ORDER BY w.source_read_at DESC,w.captured_at DESC,w.capture_id DESC LIMIT 1`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          workOrderId,
          maxWorkOrderPayloadBytes,
          maxWorkOrderSourceIdentityBytes,
          maxWorkOrderSourceToolBytes,
        ],
      );
      const capture = captures.rows[0];
      if (!capture) return null;
      const payloadBytes = parseStoredCount(capture.source_payload_bytes);
      if (Number(payloadBytes) > maxWorkOrderPayloadBytes)
        throw new FoundationError('STORED_WORK_PAYLOAD_TOO_LARGE');
      if (capture.group_id !== groupId || parseStoredId(capture.work_order_id, 1) !== workOrderId)
        throw new FoundationError('STORED_WORK_ORDER_SCOPE_MISMATCH');
      const { sourceIdentity, sourceTool } = validateWorkOrderSourceMetadata(
        capture.source_identity,
        capture.source_tool,
        'INVALID_STORED_WORK_ORDER',
      );
      const payload = parseSerializedWorkOrderPayload(
        capture.source_payload_json,
        'INVALID_STORED_WORK_PAYLOAD',
        'STORED_WORK_PAYLOAD_TOO_LARGE',
      ).value;
      if (hash(canonicalJson(payload)) !== capture.source_payload_hash)
        throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
      const sourceSubtaskId = getWorkOrderSourceSubtaskId(payload, groupId, workOrderId);

      const referenceSummary = await db.query<{
        reference_total: string | number;
        candidate_count: string | number;
        page_bytes: string | number;
      }>(
        `WITH candidate_reference_history AS MATERIALIZED (
          SELECT c.capture_id AS task_capture_id,c.task_id,r.subtask_id,r.work_order_id
          FROM leaf_foundation.work_order_subtask_references r
          JOIN leaf_foundation.work_task_captures c
            ON c.capture_id=r.task_capture_id AND c.tenant_id=$1
           AND c.river_user_id=$2 AND c.leaf_user_id=$3 AND c.group_id=$4
          JOIN leaf_foundation.work_subtask_captures s
            ON s.capture_id=c.capture_id AND s.subtask_id=r.subtask_id
          WHERE r.work_order_capture_id=$6 AND r.tenant_id=$1
            AND r.river_user_id=$2 AND r.leaf_user_id=$3 AND r.group_id=$4
            AND r.work_order_id=$5 AND $9::bigint IS NOT NULL AND r.subtask_id=$9
            AND s.work_order_id=r.work_order_id
            AND ${exactTaskSubtaskSourceMatchSql('c', 's')}
        ), candidate_count AS (
          SELECT COUNT(*)::text AS candidate_count FROM candidate_reference_history
        ), candidate_tasks AS MATERIALIZED (
          SELECT DISTINCT task_id FROM candidate_reference_history
        ), latest_tasks AS MATERIALIZED (
          SELECT candidate_tasks.task_id,latest_capture.capture_id,
            latest_capture.source_read_at,latest_capture.captured_at
          FROM candidate_tasks
          CROSS JOIN LATERAL (
            SELECT c.capture_id,c.source_read_at,c.captured_at
            FROM leaf_foundation.work_task_captures c
            WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
              AND c.group_id=$4 AND c.task_id=candidate_tasks.task_id
            ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC
            LIMIT 1
          ) latest_capture
        ), logical_references AS MATERIALIZED (
          SELECT DISTINCT ON (t.task_id,s.subtask_id)
            t.capture_id AS task_capture_id,t.task_id,
            t.source_read_at AS task_source_read_at,t.captured_at,s.subtask_id
          FROM candidate_reference_history r
          JOIN latest_tasks t ON t.capture_id=r.task_capture_id
          JOIN leaf_foundation.work_subtask_captures s
            ON s.capture_id=t.capture_id AND s.subtask_id=r.subtask_id
           AND s.work_order_id=r.work_order_id
          WHERE s.work_order_id=$5 AND s.subtask_id=$9
            AND ${exactTaskSubtaskSourceMatchSql('t', 's')}
          ORDER BY t.task_id,s.subtask_id
        ), page_references AS MATERIALIZED (
          SELECT task_capture_id,task_id,task_source_read_at,captured_at,subtask_id
          FROM logical_references
          ORDER BY task_source_read_at DESC,captured_at DESC,task_capture_id DESC,subtask_id
          LIMIT $7 OFFSET $8
        ), page_cost AS (
          SELECT COALESCE(SUM(octet_length(t.task_payload::text)
            + COALESCE(octet_length(t.source_payload::text),0)
            + octet_length(s.payload::text)+2048),0)::text AS page_bytes
          FROM page_references p
          JOIN leaf_foundation.work_task_captures t ON t.capture_id=p.task_capture_id
          JOIN leaf_foundation.work_subtask_captures s
            ON s.capture_id=p.task_capture_id AND s.subtask_id=p.subtask_id
           AND s.work_order_id=$5 AND s.subtask_id=$9
           AND ${exactTaskSubtaskSourceMatchSql('t', 's')}
        )
        SELECT (SELECT COUNT(*)::text FROM logical_references) AS reference_total,
          candidate_count.candidate_count,
          page_cost.page_bytes
        FROM page_cost CROSS JOIN candidate_count`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          workOrderId,
          capture.capture_id,
          page.limit,
          page.offset,
          sourceSubtaskId,
        ],
      );
      const summary = referenceSummary.rows[0];
      if (!summary) throw new FoundationError('INVALID_STORED_WORK_REFERENCE_COUNT');
      const total = parseStoredCount(summary.reference_total);
      parseStoredCount(summary.candidate_count);
      const referencePageBytes = parseStoredCount(summary.page_bytes);
      if (
        referencePageBytes +
          payloadBytes +
          maxWorkOrderSourceIdentityBytes +
          maxWorkOrderSourceToolBytes +
          4096 >
        maxWorkResponseBytes
      )
        throw new FoundationError('STORED_WORK_REFERENCES_TOO_LARGE');

      const referenceRows = await db.query<CapturedWorkOrderRow['subtask_references'][number]>(
        `WITH candidate_reference_history AS MATERIALIZED (
          SELECT c.capture_id AS task_capture_id,c.task_id,r.subtask_id,r.work_order_id
          FROM leaf_foundation.work_order_subtask_references r
          JOIN leaf_foundation.work_task_captures c
            ON c.capture_id=r.task_capture_id AND c.tenant_id=$1
           AND c.river_user_id=$2 AND c.leaf_user_id=$3 AND c.group_id=$4
          JOIN leaf_foundation.work_subtask_captures s
            ON s.capture_id=c.capture_id AND s.subtask_id=r.subtask_id
          WHERE r.work_order_capture_id=$6 AND r.tenant_id=$1
            AND r.river_user_id=$2 AND r.leaf_user_id=$3 AND r.group_id=$4
            AND r.work_order_id=$5 AND $9::bigint IS NOT NULL AND r.subtask_id=$9
            AND s.work_order_id=r.work_order_id
            AND ${exactTaskSubtaskSourceMatchSql('c', 's')}
        ), candidate_tasks AS MATERIALIZED (
          SELECT DISTINCT task_id FROM candidate_reference_history
        ), latest_tasks AS MATERIALIZED (
          SELECT candidate_tasks.task_id,latest_capture.capture_id,
            latest_capture.source_read_at,latest_capture.captured_at
          FROM candidate_tasks
          CROSS JOIN LATERAL (
            SELECT c.capture_id,c.source_read_at,c.captured_at
            FROM leaf_foundation.work_task_captures c
            WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
              AND c.group_id=$4 AND c.task_id=candidate_tasks.task_id
            ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC
            LIMIT 1
          ) latest_capture
        ), logical_references AS MATERIALIZED (
          SELECT DISTINCT ON (t.task_id,s.subtask_id)
            t.capture_id AS task_capture_id,t.task_id,t.source_read_at AS task_source_read_at,
            s.subtask_id,t.captured_at
          FROM candidate_reference_history r
          JOIN latest_tasks t ON t.capture_id=r.task_capture_id
          JOIN leaf_foundation.work_subtask_captures s
            ON s.capture_id=t.capture_id AND s.subtask_id=r.subtask_id
           AND s.work_order_id=r.work_order_id
          WHERE s.work_order_id=$5 AND s.subtask_id=$9
            AND ${exactTaskSubtaskSourceMatchSql('t', 's')}
          ORDER BY t.task_id,s.subtask_id
        ), page_references AS MATERIALIZED (
          SELECT task_capture_id,task_id,task_source_read_at,captured_at,subtask_id
          FROM logical_references
          ORDER BY task_source_read_at DESC,captured_at DESC,task_capture_id DESC,subtask_id
          LIMIT $7 OFFSET $8
        )
        SELECT p.task_capture_id,p.task_id,p.task_source_read_at,
          t.task_payload::text AS task_payload_json,
          t.source_payload::text AS task_source_payload_json,
          t.source_payload_hash AS task_source_payload_hash,
          p.subtask_id,s.payload::text AS subtask_payload_json,
          s.source_payload_hash AS subtask_payload_hash
        FROM page_references p
        JOIN leaf_foundation.work_task_captures t ON t.capture_id=p.task_capture_id
        JOIN leaf_foundation.work_subtask_captures s
          ON s.capture_id=p.task_capture_id AND s.subtask_id=p.subtask_id
         AND s.work_order_id=$5 AND s.subtask_id=$9
         AND ${exactTaskSubtaskSourceMatchSql('t', 's')}
        ORDER BY p.task_source_read_at DESC,p.captured_at DESC,p.task_capture_id DESC,p.subtask_id`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          workOrderId,
          capture.capture_id,
          page.limit,
          page.offset,
          sourceSubtaskId,
        ],
      );
      if (referenceRows.rows.length > page.limit)
        throw new FoundationError('STORED_WORK_REFERENCE_LIMIT_EXCEEDED');

      const references = referenceRows.rows.map((reference) => {
        const taskId = parseStoredId(reference.task_id, 1);
        const subtaskId = parseStoredId(reference.subtask_id, 1);
        const taskPayload = parseSerializedWorkOrderPayload(
          reference.task_payload_json,
          'INVALID_STORED_WORK_PAYLOAD',
          'STORED_WORK_PAYLOAD_TOO_LARGE',
        ).value;
        const taskSourcePayload =
          reference.task_source_payload_json === null
            ? null
            : parseSerializedWorkOrderPayload(
                reference.task_source_payload_json,
                'INVALID_STORED_WORK_PAYLOAD',
                'STORED_WORK_PAYLOAD_TOO_LARGE',
              ).value;
        const subtaskPayload = parseSerializedWorkOrderPayload(
          reference.subtask_payload_json,
          'INVALID_STORED_WORK_PAYLOAD',
          'STORED_WORK_PAYLOAD_TOO_LARGE',
        ).value;
        validateWorkReferenceIdentity(
          taskPayload,
          taskSourcePayload,
          taskId,
          groupId,
          subtaskPayload,
          subtaskId,
          workOrderId,
        );
        const hasVerifiedHashes =
          reference.task_source_payload_hash !== null &&
          reference.subtask_payload_hash !== null &&
          taskSourcePayload !== null;
        if (taskSourcePayload === null && reference.task_source_payload_hash !== null)
          throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
        if (
          taskSourcePayload !== null &&
          reference.task_source_payload_hash !== null &&
          hash(canonicalJson(taskSourcePayload)) !== reference.task_source_payload_hash
        )
          throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
        if (
          reference.subtask_payload_hash !== null &&
          hash(canonicalJson(subtaskPayload)) !== reference.subtask_payload_hash
        )
          throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
        return {
          task_capture_id: reference.task_capture_id,
          task_id: taskId,
          task_source_read_at: parseStoredTimestamp(reference.task_source_read_at),
          task_payload: taskPayload,
          task_source_payload: taskSourcePayload,
          subtask_id: subtaskId,
          subtask_payload: subtaskPayload,
          payload_integrity: hasVerifiedHashes
            ? ('verified' as const)
            : ('unverified_legacy' as const),
        };
      });
      const response: LeafStoredWorkOrderSnapshot = {
        capture_id: capture.capture_id,
        source_identity: sourceIdentity,
        source_tool: sourceTool,
        group_id: groupId,
        work_order_id: workOrderId,
        source_payload: payload,
        source_payload_hash: capture.source_payload_hash,
        source_read_at: parseStoredTimestamp(capture.source_read_at),
        captured_at: parseStoredTimestamp(capture.captured_at),
        reference_completeness: 'captured_only_unconfirmed',
        subtask_references_page: createWorkPage(
          'subtask_references',
          page.limit,
          page.offset,
          total,
        ),
        subtask_references: references,
      };
      return response;
    });
  }

  async getTask(context: AuthContext, groupId: string, taskId: number): Promise<object | null> {
    if (!positiveId.safeParse(groupId).success || !Number.isSafeInteger(taskId) || taskId < 1)
      throw new FoundationError('INVALID_WORK_ID');
    return this.guarded(context, groupId, async (db) => {
      const result = await db.query<CapturedTaskRow>(
        `SELECT c.capture_id,c.group_id,c.task_id,c.name,c.status,c.house_id,c.complaint_id,
          c.task_payload::text AS task_payload_json,
          c.source_payload::text AS source_payload_json,c.source_payload_hash,
          c.source_tool,c.source_read_at,c.captured_at,
          CASE WHEN c.source_payload IS NULL THEN 'legacy_incomplete_source'
            ELSE c.completeness END AS completeness,
          c.subtask_count,c.subtasks_may_be_truncated,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'subtask_id',s.subtask_id,'work_order_id',s.work_order_id,
            'source_order',s.source_order,'payload_json',s.payload::text,
            'source_payload_hash',s.source_payload_hash)
            ORDER BY ${subtaskOrderSql}) FROM leaf_foundation.work_subtask_captures s
            WHERE s.capture_id=c.capture_id),'[]'::jsonb) AS subtasks
        FROM leaf_foundation.work_task_captures c
        WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
          AND c.group_id=$4 AND c.task_id=$5
        ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC
        LIMIT 1`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId, taskId],
      );
      const task = result.rows[0];
      return task ? normalizeCapturedTask(task) : null;
    });
  }

  async conversationsForTask(
    context: AuthContext,
    groupId: string,
    taskId: number,
    page: WorkPageRequest = { limit: 25, offset: 0 },
  ): Promise<LeafTaskConversationPage> {
    if (!positiveId.safeParse(groupId).success || !Number.isSafeInteger(taskId) || taskId < 1)
      throw new FoundationError('INVALID_WORK_ID');
    validateWorkPage(page);
    return this.guarded(context, groupId, async (db) => {
      const result = await db.query<{
        total_count: string | number;
        conversation_id: string | null;
        linked_at: Date | string | null;
      }>(
        `WITH matching_conversations AS MATERIALIZED (
          SELECT l.conversation_id,l.linked_at
          FROM leaf_foundation.work_conversation_links l
          WHERE l.tenant_id=$1 AND l.river_user_id=$2 AND l.leaf_user_id=$3
            AND l.group_id=$4 AND l.task_id=$5
            AND EXISTS (
              SELECT 1 FROM leaf_foundation.work_task_captures c
              WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3
                AND c.group_id=$4 AND c.task_id=$5
            )
        ), page AS MATERIALIZED (
          SELECT conversation_id,linked_at FROM matching_conversations
          ORDER BY linked_at DESC,conversation_id ASC LIMIT $6 OFFSET $7
        )
        SELECT (SELECT COUNT(*)::text FROM matching_conversations) AS total_count,
          page.conversation_id,page.linked_at
        FROM (VALUES (1)) AS result(row_id)
        LEFT JOIN page ON TRUE
        ORDER BY page.linked_at DESC NULLS LAST,page.conversation_id ASC NULLS LAST`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          taskId,
          page.limit,
          page.offset,
        ],
      );
      const first = result.rows[0];
      if (!first) throw new FoundationError('INVALID_STORED_WORK_COUNT');
      const total = parseStoredCount(first.total_count);
      const conversations = result.rows.flatMap((row) => {
        if (row.conversation_id === null) {
          if (row.linked_at !== null) throw new FoundationError('INVALID_STORED_WORK_TIMESTAMP');
          return [];
        }
        if (row.linked_at === null) throw new FoundationError('INVALID_STORED_WORK_TIMESTAMP');
        return [
          {
            conversation_id: row.conversation_id,
            linked_at: parseStoredTimestamp(row.linked_at),
          },
        ];
      });
      if (conversations.length > page.limit || conversations.length > total)
        throw new FoundationError('INVALID_STORED_WORK_COUNT');
      return {
        page: {
          unit: 'conversations',
          limit: page.limit,
          offset: page.offset,
          total,
          hasMore: page.offset + page.limit < total,
        },
        conversations,
      };
    });
  }

  async linkConversationTask(
    context: AuthContext,
    conversationId: string,
    groupId: string,
    taskId: number,
  ): Promise<void> {
    if (
      !z.string().uuid().safeParse(conversationId).success ||
      !Number.isSafeInteger(taskId) ||
      taskId < 1 ||
      !Number.isSafeInteger(Number(groupId))
    )
      throw new FoundationError('INVALID_WORK_LINK');
    await this.guarded(context, groupId, async (db) => {
      const capture = await db.query<{ task_id: string }>(
        `SELECT task_id FROM leaf_foundation.work_task_captures
         WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
           AND group_id=$4 AND task_id=$5
         ORDER BY source_read_at DESC,captured_at DESC,capture_id DESC LIMIT 1`,
        [context.tenantId, context.riverUserId, context.leafUserId, groupId, taskId],
      );
      if (capture.rows.length !== 1) throw new FoundationError('WORK_CAPTURE_NOT_FOUND');
      await db.query(
        `INSERT INTO leaf_foundation.work_conversation_links
         (tenant_id,river_user_id,leaf_user_id,conversation_id,group_id,task_id)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          conversationId,
          groupId,
          taskId,
        ],
      );
    });
  }

  async unlinkConversationTask(
    context: AuthContext,
    conversationId: string,
    groupId: string,
    taskId: number,
  ): Promise<void> {
    if (
      !z.string().uuid().safeParse(conversationId).success ||
      !Number.isSafeInteger(taskId) ||
      taskId < 1 ||
      !Number.isSafeInteger(Number(groupId))
    )
      throw new FoundationError('INVALID_WORK_LINK');
    await this.guarded(context, groupId, async (db) => {
      await db.query(
        `DELETE FROM leaf_foundation.work_conversation_links
         WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
           AND conversation_id=$4 AND group_id=$5 AND task_id=$6`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          conversationId,
          groupId,
          taskId,
        ],
      );
    });
  }

  async relatedForConversation(
    context: AuthContext,
    conversationId: string,
    groupIds: string[],
  ): Promise<object[]> {
    if (
      !z.string().uuid().safeParse(conversationId).success ||
      groupIds.length < 1 ||
      groupIds.length > 500 ||
      new Set(groupIds).size !== groupIds.length ||
      groupIds.some((groupId) => !positiveId.safeParse(groupId).success)
    )
      throw new FoundationError('INVALID_WORK_LINK');
    groupIds.forEach(requireId);
    return this.guardedGroups(context, groupIds, async (db) => {
      const scope = [
        context.tenantId,
        context.riverUserId,
        context.leafUserId,
        groupIds,
        conversationId,
      ];
      const matching = `WITH latest AS MATERIALIZED (
        SELECT DISTINCT ON (group_id,task_id) * FROM leaf_foundation.work_task_captures
        WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
          AND group_id=ANY($4::text[])
        ORDER BY group_id,task_id,source_read_at DESC,captured_at DESC,capture_id DESC
      ), linked AS MATERIALIZED (
        SELECT c.* FROM latest c
        INNER JOIN leaf_foundation.work_conversation_links l
          ON l.tenant_id=$1 AND l.river_user_id=$2 AND l.leaf_user_id=$3
            AND l.conversation_id=$5 AND l.group_id=c.group_id AND l.task_id=c.task_id
      )`;
      const summary = await db.query<{
        total_count: string | number;
        response_bytes: string | number;
      }>(
        `${matching}
        SELECT COUNT(*)::text AS total_count,COALESCE(SUM(octet_length(jsonb_build_object(
          'capture_id',c.capture_id,'group_id',c.group_id,'task_id',c.task_id,
          'name',c.name,'status',c.status,'house_id',c.house_id,'complaint_id',c.complaint_id,
          'task_payload',c.task_payload,'source_payload',c.source_payload,
          'source_payload_hash',c.source_payload_hash,
          'payload_integrity',CASE WHEN c.source_payload IS NOT NULL
            AND c.source_payload_hash IS NOT NULL THEN 'verified' ELSE 'unverified_legacy' END,
          'source_tool',c.source_tool,'source_read_at',c.source_read_at,'captured_at',c.captured_at,
          'completeness',CASE WHEN c.source_payload IS NULL
            THEN 'legacy_incomplete_source' ELSE c.completeness END,
          'subtask_count',c.subtask_count,'subtasks_may_be_truncated',c.subtasks_may_be_truncated,
          'subtasks',COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'subtask_id',s.subtask_id,'work_order_id',s.work_order_id,
            'source_order',s.source_order,'payload',s.payload,
            'source_payload_hash',s.source_payload_hash,
            'payload_integrity',CASE WHEN c.source_payload IS NOT NULL
              AND c.source_payload_hash IS NOT NULL OR s.source_payload_hash IS NOT NULL
              THEN 'verified' ELSE 'unverified_legacy' END)
            ORDER BY ${subtaskOrderSql}) FROM leaf_foundation.work_subtask_captures s
            WHERE s.capture_id=c.capture_id),'[]'::jsonb))::text)),0)::text AS response_bytes
        FROM linked c`,
        scope,
      );
      const counts = summary.rows[0];
      if (!counts) throw new FoundationError('INVALID_STORED_WORK_COUNT');
      const total = parseStoredCount(counts.total_count);
      const responseBytes = parseStoredCount(counts.response_bytes);
      if (responseBytes > maxWorkResponseBytes)
        throw new FoundationError('STORED_WORK_REFERENCES_TOO_LARGE');
      if (total === 0) return [];
      const result = await db.query<CapturedTaskRow>(
        `${matching}
        SELECT c.capture_id,c.group_id,c.task_id,c.name,c.status,c.house_id,c.complaint_id,
          c.task_payload::text AS task_payload_json,
          c.source_payload::text AS source_payload_json,c.source_payload_hash,
          c.source_tool,c.source_read_at,c.captured_at,
          CASE WHEN c.source_payload IS NULL THEN 'legacy_incomplete_source'
            ELSE c.completeness END AS completeness,
          c.subtask_count,c.subtasks_may_be_truncated,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'subtask_id',s.subtask_id,'work_order_id',s.work_order_id,
            'source_order',s.source_order,'payload_json',s.payload::text,
            'source_payload_hash',s.source_payload_hash)
            ORDER BY ${subtaskOrderSql}) FROM leaf_foundation.work_subtask_captures s
            WHERE s.capture_id=c.capture_id),'[]'::jsonb) AS subtasks
        FROM linked c
        ORDER BY c.source_read_at DESC,c.captured_at DESC,c.group_id,c.task_id`,
        scope,
      );
      if (result.rows.length !== total) throw new FoundationError('INVALID_STORED_WORK_COUNT');
      return result.rows.map((row) => normalizeCapturedTask(row));
    });
  }

  async recentAttempts(context: AuthContext, groupId: string, limit?: number): Promise<object[]> {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
      throw new FoundationError('INVALID_WORK_SEARCH');
    return this.guarded(context, groupId, async (db) => {
      const result = await db.query(
        `SELECT task_id,outcome,capture_id,
        CASE WHEN outcome='failed' THEN 'WORK_SOURCE_NOT_VERIFIED' ELSE NULL END AS error_code,
        attempted_at
      FROM leaf_foundation.work_capture_attempts
      WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
      ORDER BY attempted_at DESC,attempt_id DESC${limit !== undefined ? ' LIMIT $5' : ''}`,
        [
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          groupId,
          ...(limit !== undefined ? [limit] : []),
        ],
      );
      return result.rows;
    });
  }
}
