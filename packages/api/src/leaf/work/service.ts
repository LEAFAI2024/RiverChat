import { z } from 'zod';
import type { LeafWorkObject } from 'librechat-data-provider';
import type { LeafSystemWorkSync, SystemWorkSummary } from './system-sync';
import type { LeafWorkOrderReadPort } from './work-order-reader';
import type { AuthContext } from '../foundation/types';
import type { LeafWorkClient } from './client';
import {
  LeafWorkStore,
  type ExactWorkOrderCapture,
  type LeafGroupSyncCheckpoint,
  type LeafGroupSyncStatus,
} from './store';
import { FoundationError } from '../foundation/types';
import { isWorkCalendarDate } from './dates';
import { sourceDate } from './system-sync';

function isFullWorkOrder(source: ExactWorkOrderCapture): boolean {
  if (source.sourceTool !== 'get_work_orders' || typeof source.sourcePayload !== 'string')
    return false;
  try {
    const parsed = z
      .object({
        item: z.object({
          id_work_order: z.number().int().positive().safe(),
          id_group: z.number().int().positive().safe(),
          title: z.string(),
          content: z.string().nullable(),
          entry_date: z.string(),
        }),
      })
      .safeParse(JSON.parse(source.sourcePayload));
    return (
      parsed.success &&
      String(parsed.data.item.id_work_order) === source.requestedWorkOrderId &&
      String(parsed.data.item.id_group) === source.requestedGroupId
    );
  } catch {
    return false;
  }
}

function isAuthorizationFailure(error: unknown): boolean {
  return (
    error instanceof FoundationError &&
    [
      'WORK_SCOPE_CHANGED',
      'SESSION_INVALID',
      'PERMISSION_DENIED',
      'SNAPSHOT_NOT_USABLE',
      'GROUP_NOT_AUTHORIZED',
      'ACCESS_NO_GROUP_ACCESS',
      'ACCESS_IDENTITY_MISMATCH',
      'ACCESS_REVOKED',
    ].includes(error.code)
  );
}

// Exact capture performs source and persistence work per ID; keep each request bounded.
const maxExactTaskCaptureIds = 100;
const captureRequest = z
  .object({
    groupId: z.string().regex(/^[1-9][0-9]*$/),
    taskIds: z.array(z.number().int().positive().safe()).min(1).max(maxExactTaskCaptureIds),
  })
  .strict();
const sourceValidationErrors = new Set([
  'INVALID_WORK_SOURCE',
  'INVALID_WORK_PAYLOAD',
  'WORK_SOURCE_MISMATCH',
  'WORK_SUBTASK_MISMATCH',
]);
const maxGroupSyncItems = 10_000;

function isSourceValidationFailure(error: unknown): error is FoundationError {
  return error instanceof FoundationError && sourceValidationErrors.has(error.code);
}

type CaptureResult =
  | { taskId: number; captured: true; captureId: string; errorCode?: never }
  | {
      taskId: number;
      captured: false;
      captureId?: never;
      errorCode: 'WORK_SOURCE_NOT_VERIFIED' | 'WORK_CAPTURE_FAILED';
    };

interface CaptureResponse {
  completeness: 'bounded_exact_ids';
  results: CaptureResult[];
}

interface GroupSyncResult {
  runId: string;
  status: LeafGroupSyncStatus;
  tasks: { total: number | null; captured: number; failed: number };
  workOrders: { total: number | null; captured: number; failed: number };
}

export interface LeafWorkAssistantSummary {
  capturedTasks: number;
  verifiedTasks: number;
  assignedToCurrentUser: number;
  assignmentUnverified: number;
  urgencyLevels: { level: string; count: number }[];
  urgencyLevelMissing: number;
  urgencyScoresAvailable: number;
  urgencyDefinition: 'source_values_only';
}

export interface LeafLocalWorkDateSummary {
  scope: 'current_account_captures_only';
  sourceCompleteness: 'not_established';
  fromDate: string;
  throughDate: string;
  tasks: {
    captured: number;
    createdInWindow: number;
    missingOrInvalidEntryDate: number;
    unverified: number;
    lastSourceReadAt: string | null;
  };
  workOrders: {
    captured: number;
    referencedIdsInTasks: number;
    createdInWindow: number;
    missingOrInvalidEntryDate: number;
    unverified: number;
    lastSourceReadAt: string | null;
  };
}

function sourceEntryDate(value: LeafWorkObject | null): string | null {
  if (!value || !isWorkObject(value.ai_tasks)) return null;
  return sourceDate(value.ai_tasks.entry_date);
}

function isWorkObject(value: unknown): value is LeafWorkObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactUserId(value: unknown): string | null {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

export class LeafWorkService {
  constructor(
    private readonly store: LeafWorkStore,
    private readonly client: LeafWorkClient | null,
    private readonly workOrderReader: LeafWorkOrderReadPort | null = null,
    private readonly systemWork: LeafSystemWorkSync | null = null,
  ) {}

  async capturedTaskCountsByGroup(
    context: AuthContext,
    groupIds: string[],
  ): Promise<Map<string, number>> {
    return this.store.capturedTaskCountsByGroup(context, groupIds);
  }

  /** Explicit shared-snapshot read; never falls back to another account's captures. */
  async systemTask(context: AuthContext, groupId: string, taskId: number): Promise<object | null> {
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      !Number.isSafeInteger(Number(groupId)) ||
      !Number.isSafeInteger(taskId) ||
      taskId < 1
    )
      throw new FoundationError('INVALID_WORK_ID');
    const systemWork = this.systemWork;
    if (!systemWork) throw new FoundationError('WORK_STORE_UNAVAILABLE');
    return this.store.withAuthorizedGroupRead(context, groupId, (db) =>
      systemWork.getTaskForTenant(context.tenantId, groupId, taskId, db),
    );
  }

  async systemTasks(
    context: AuthContext,
    groupId: string,
    input: {
      query?: string;
      status?: string;
      assignment?: 'mine' | 'all';
      limit: number;
      offset: number;
    },
  ): Promise<object> {
    if (!/^[1-9]\d*$/.test(groupId) || !Number.isSafeInteger(Number(groupId)))
      throw new FoundationError('INVALID_WORK_ID');
    const systemWork = this.systemWork;
    if (!systemWork) throw new FoundationError('WORK_STORE_UNAVAILABLE');
    return this.store.withAuthorizedGroupRead(context, groupId, (db) =>
      systemWork.searchTasks(groupId, { ...input, leafUserId: context.leafUserId }, db),
    );
  }

  async systemTasksForWorkOrder(
    context: AuthContext,
    groupId: string,
    workOrderId: number,
    input: { limit: number; offset: number },
  ): Promise<object> {
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      !Number.isSafeInteger(Number(groupId)) ||
      !Number.isSafeInteger(workOrderId) ||
      workOrderId < 1
    )
      throw new FoundationError('INVALID_WORK_ID');
    const systemWork = this.systemWork;
    if (!systemWork) throw new FoundationError('WORK_STORE_UNAVAILABLE');
    return this.store.withAuthorizedGroupRead(context, groupId, (db) =>
      systemWork.tasksForWorkOrder(groupId, workOrderId, input.limit, input.offset, db),
    );
  }

  /** Backfill verified summaries for already captured Task references when Task discovery is offline. */
  async syncCapturedWorkOrders(
    context: AuthContext,
    groupId: string,
  ): Promise<{
    status: 'completed' | 'partial' | 'failed';
    scope: 'captured_references_only';
    referenced: number;
    captured: number;
    failed: number;
    completeness: 'full' | 'partial' | 'none' | 'not_applicable';
  }> {
    if (!/^[1-9][0-9]*$/.test(groupId)) throw new FoundationError('INVALID_WORK_REQUEST');
    if (!this.workOrderReader) throw new FoundationError('WORK_ORDER_SOURCE_CONTRACT_UNAVAILABLE');
    await this.store.authorize(context, groupId);
    const ids = await this.store.capturedWorkOrderIds(context, groupId);
    let captured = 0;
    let failed = 0;
    for (const workOrderId of ids) {
      let source: ExactWorkOrderCapture;
      try {
        source = await this.workOrderReader.readExact(context, groupId, workOrderId);
        if (
          source.requestedGroupId !== groupId ||
          source.requestedWorkOrderId !== String(workOrderId) ||
          String(source.sourceGroupId) !== groupId ||
          String(source.sourceWorkOrderId) !== String(workOrderId) ||
          !isFullWorkOrder(source)
        )
          throw new FoundationError('WORK_SOURCE_MISMATCH');
      } catch (error) {
        if (isAuthorizationFailure(error)) throw error;
        failed += 1;
        continue;
      }
      await this.store.captureWorkOrder(context, source);
      captured += 1;
    }
    let status: 'completed' | 'failed' | 'partial' = 'completed';
    if (failed > 0) status = captured === 0 ? 'failed' : 'partial';
    let completeness: 'not_applicable' | 'full' | 'partial' | 'none' = 'not_applicable';
    if (ids.length > 0) {
      if (captured === ids.length && failed === 0) completeness = 'full';
      else if (captured > 0) completeness = 'partial';
      else completeness = 'none';
    }
    return {
      status,
      scope: 'captured_references_only',
      referenced: ids.length,
      captured,
      failed,
      completeness,
    };
  }

  async assistantSummary(context: AuthContext, groupId: string): Promise<LeafWorkAssistantSummary> {
    const summary: LeafWorkAssistantSummary = {
      capturedTasks: 0,
      verifiedTasks: 0,
      assignedToCurrentUser: 0,
      assignmentUnverified: 0,
      urgencyLevels: [],
      urgencyLevelMissing: 0,
      urgencyScoresAvailable: 0,
      urgencyDefinition: 'source_values_only',
    };
    const urgencyLevels = new Map<string, number>();
    let offset = 0;
    while (true) {
      const page = await this.store.search(context, {
        groupId,
        limit: 50,
        offset,
      });
      summary.capturedTasks = page.page.total;
      for (const task of page.tasks) {
        if (task.payload_integrity !== 'verified' || !task.source_payload) {
          summary.assignmentUnverified += 1;
          summary.urgencyLevelMissing += 1;
          continue;
        }
        summary.verifiedTasks += 1;
        const assignedAdmin = task.source_payload.assigned_admin;
        if (assignedAdmin !== null && assignedAdmin !== undefined) {
          // Captured payloads may contain either an assigned_admin object or user ID.
          const assignedValue = isWorkObject(assignedAdmin) ? assignedAdmin.id_user : assignedAdmin;
          const assignedUserId = exactUserId(assignedValue);
          if (assignedUserId === null) summary.assignmentUnverified += 1;
          else if (assignedUserId === context.leafUserId) summary.assignedToCurrentUser += 1;
        }

        const sourceTask = task.source_payload.ai_tasks;
        if (!isWorkObject(sourceTask)) {
          summary.urgencyLevelMissing += 1;
          continue;
        }
        const level = sourceTask.clause_urgency_level;
        if (typeof level === 'string' && level.trim().length > 0) {
          urgencyLevels.set(level, (urgencyLevels.get(level) ?? 0) + 1);
        } else {
          summary.urgencyLevelMissing += 1;
        }
        const score = sourceTask.clause_urgency_score;
        if (typeof score === 'number' && Number.isInteger(score) && score >= 0 && score <= 100)
          summary.urgencyScoresAvailable += 1;
      }
      if (!page.page.hasMore) break;
      offset += page.page.limit;
    }
    summary.urgencyLevels = [...urgencyLevels]
      .map(([level, count]) => ({ level, count }))
      .sort((left, right) => left.level.localeCompare(right.level));
    return summary;
  }

  async localWorkDateSummary(
    context: AuthContext,
    groupId: string,
    fromDate: string,
    throughDate: string,
  ): Promise<LeafLocalWorkDateSummary | SystemWorkSummary> {
    if (!isWorkCalendarDate(fromDate) || !isWorkCalendarDate(throughDate) || fromDate > throughDate)
      throw new FoundationError('INVALID_WORK_SEARCH');
    const systemWork = this.systemWork;
    if (systemWork) {
      return this.store.withAuthorizedGroupRead(context, groupId, (db) =>
        systemWork.summary(groupId, fromDate, throughDate, db),
      );
    }
    const workOrders = await this.store.capturedWorkOrderInventory(context, groupId);
    const workOrderDates = await this.store.capturedWorkOrderDateCounts(
      context,
      groupId,
      fromDate,
      throughDate,
    );
    const referencedWorkOrderIds = await this.store.capturedWorkOrderIds(context, groupId);
    const tasks: LeafLocalWorkDateSummary['tasks'] = {
      captured: 0,
      createdInWindow: 0,
      missingOrInvalidEntryDate: 0,
      unverified: 0,
      lastSourceReadAt: null,
    };
    let offset = 0;
    while (true) {
      const page = await this.store.search(context, {
        groupId,
        limit: 50,
        offset,
      });
      tasks.captured = page.page.total;
      for (const task of page.tasks) {
        if (!tasks.lastSourceReadAt || task.source_read_at > tasks.lastSourceReadAt)
          tasks.lastSourceReadAt = task.source_read_at;
        if (task.payload_integrity !== 'verified') {
          tasks.unverified += 1;
          continue;
        }
        const date = sourceEntryDate(task.source_payload);
        if (!date) {
          tasks.missingOrInvalidEntryDate += 1;
          continue;
        }
        if (date >= fromDate && date <= throughDate) tasks.createdInWindow += 1;
      }
      if (!page.page.hasMore) break;
      offset += page.page.limit;
    }
    return {
      scope: 'current_account_captures_only',
      sourceCompleteness: 'not_established',
      fromDate,
      throughDate,
      tasks,
      workOrders: {
        captured: workOrders.captured,
        referencedIdsInTasks: referencedWorkOrderIds.length,
        ...workOrderDates,
        lastSourceReadAt: workOrders.lastSourceReadAt,
      },
    };
  }

  private async prepareGroupSync(context: AuthContext, groupId: string): Promise<string> {
    if (!/^[1-9][0-9]*$/.test(groupId)) throw new FoundationError('INVALID_WORK_REQUEST');
    if (!this.client) throw new FoundationError('WORK_SOURCE_UNCONFIGURED');
    await this.store.authorize(context, groupId);
    const runId = await this.store.startGroupSyncRun(context, groupId, {
      sourceTool: 'get_ai_tasks',
      sourceContract: 'leaf-module-mcp-group-cursor-v1',
    });
    return runId;
  }

  async startGroupSync(
    context: AuthContext,
    groupId: string,
  ): Promise<{
    runId: string;
    status: 'running';
    completion: Promise<GroupSyncResult>;
  }> {
    const runId = await this.prepareGroupSync(context, groupId);
    const completion = this.runGroupSync(context, groupId, runId);
    return { runId, status: 'running', completion };
  }

  async syncGroup(context: AuthContext, groupId: string): Promise<GroupSyncResult> {
    const runId = await this.prepareGroupSync(context, groupId);
    return this.runGroupSync(context, groupId, runId);
  }

  private async runGroupSync(
    context: AuthContext,
    groupId: string,
    runId: string,
  ): Promise<GroupSyncResult> {
    const client = this.client;
    const workOrderReader = this.workOrderReader;
    if (!client) throw new FoundationError('WORK_SOURCE_UNCONFIGURED');
    const state: LeafGroupSyncCheckpoint = {
      phase: 'discovering_tasks',
      taskOffset: 0,
      taskTotal: null,
      taskCaptured: 0,
      taskFailed: 0,
      taskHasMore: null,
      workOrderOffset: 0,
      workOrderTotal: null,
      workOrderCaptured: 0,
      workOrderFailed: 0,
      workOrderHasMore: null,
      lastErrorCode: null,
    };
    const checkpoint = async () =>
      this.store.checkpointGroupSyncRun(context, groupId, runId, state);
    try {
      let cursor: string | null = null;
      let snapshotAt: string | null = null;
      const seenTasks = new Set<number>();
      const seenTaskCursors = new Set<string>();
      while (true) {
        const page = await client.listTaskIds(groupId, cursor);
        if (page.total > maxGroupSyncItems) throw new FoundationError('SOURCE_PAGE_FAILED');
        if (
          (state.taskTotal !== null && state.taskTotal !== page.total) ||
          (snapshotAt !== null && snapshotAt !== page.snapshotAt) ||
          page.ids.some((id) => seenTasks.has(id)) ||
          state.taskOffset + page.ids.length > page.total ||
          (!page.hasMore && state.taskOffset + page.ids.length !== page.total)
        )
          throw new FoundationError('SOURCE_TOTAL_CHANGED');
        snapshotAt = page.snapshotAt;
        state.taskTotal = page.total;
        for (const taskId of page.ids) {
          seenTasks.add(taskId);
        }
        state.taskOffset += page.ids.length;
        await checkpoint();
        if (!page.hasMore) break;
        if (!page.nextCursor || seenTaskCursors.has(page.nextCursor))
          throw new FoundationError('SOURCE_PAGE_FAILED');
        seenTaskCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      state.phase = 'capturing_tasks';
      for (const taskId of seenTasks) {
        await this.store.authorize(context, groupId);
        let source: Awaited<ReturnType<LeafWorkClient['getTask']>>;
        try {
          source = await client.getTask(groupId, taskId);
        } catch (error) {
          if (isAuthorizationFailure(error)) throw error;
          state.taskFailed += 1;
          await this.store.recordFailure(context, groupId, taskId, 'WORK_SOURCE_NOT_VERIFIED');
          if ((state.taskCaptured + state.taskFailed) % 25 === 0) await checkpoint();
          continue;
        }
        await this.store.capture(context, groupId, taskId, source);
        state.taskCaptured += 1;
        if ((state.taskCaptured + state.taskFailed) % 25 === 0) await checkpoint();
      }
      state.taskHasMore = false;
      await checkpoint();
      state.phase = 'discovering_work_orders';
      if (!workOrderReader) {
        state.lastErrorCode = 'SOURCE_UNAVAILABLE';
        await checkpoint();
      } else {
        cursor = null;
        snapshotAt = null;
        const seenOrders = new Set<number>();
        const seenOrderCursors = new Set<string>();
        while (true) {
          const page = await workOrderReader.listIds(groupId, cursor);
          if (page.total > maxGroupSyncItems) throw new FoundationError('SOURCE_PAGE_FAILED');
          if (
            (state.workOrderTotal !== null && state.workOrderTotal !== page.total) ||
            (snapshotAt !== null && snapshotAt !== page.snapshotAt) ||
            page.ids.some((id) => seenOrders.has(id)) ||
            state.workOrderOffset + page.ids.length > page.total ||
            (!page.hasMore && state.workOrderOffset + page.ids.length !== page.total)
          )
            throw new FoundationError('SOURCE_TOTAL_CHANGED');
          snapshotAt = page.snapshotAt;
          state.workOrderTotal = page.total;
          for (const workOrderId of page.ids) seenOrders.add(workOrderId);
          state.workOrderOffset += page.ids.length;
          await checkpoint();
          if (!page.hasMore) break;
          if (!page.nextCursor || seenOrderCursors.has(page.nextCursor))
            throw new FoundationError('SOURCE_PAGE_FAILED');
          seenOrderCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }
        state.phase = 'capturing_work_orders';
        for (const workOrderId of seenOrders) {
          await this.store.authorize(context, groupId);
          let source: ExactWorkOrderCapture;
          try {
            source = await workOrderReader.readExact(context, groupId, workOrderId);
            if (
              source.requestedGroupId !== groupId ||
              source.requestedWorkOrderId !== String(workOrderId) ||
              String(source.sourceGroupId) !== groupId ||
              String(source.sourceWorkOrderId) !== String(workOrderId) ||
              !isFullWorkOrder(source)
            )
              throw new FoundationError('WORK_SOURCE_MISMATCH');
          } catch (error) {
            if (isAuthorizationFailure(error)) throw error;
            state.workOrderFailed += 1;
            if ((state.workOrderCaptured + state.workOrderFailed) % 25 === 0) await checkpoint();
            continue;
          }
          await this.store.captureWorkOrder(context, source);
          state.workOrderCaptured += 1;
          if ((state.workOrderCaptured + state.workOrderFailed) % 25 === 0) await checkpoint();
        }
        state.workOrderHasMore = false;
        await checkpoint();
      }
    } catch (error) {
      if (isAuthorizationFailure(error)) {
        await this.store.abortGroupSyncRunAfterAuthorizationLoss(context, groupId, runId);
        throw error;
      }
      const sourceFailure =
        error instanceof FoundationError &&
        [
          'SOURCE_TOTAL_CHANGED',
          'SOURCE_PAGE_FAILED',
          'WORK_SOURCE_TRANSPORT_FAILED',
          'WORK_SOURCE_HTTP_FAILED',
          'WORK_SOURCE_TIMEOUT',
          'INVALID_WORK_ENVELOPE',
          'INVALID_WORK_RESPONSE',
          'WORK_SOURCE_MISMATCH',
          'WORK_ORDER_SOURCE_CONTRACT_UNAVAILABLE',
        ].includes(error.code);
      state.lastErrorCode = 'PERSISTENCE_FAILED';
      if (sourceFailure) state.lastErrorCode = 'SOURCE_PAGE_FAILED';
      if (
        error instanceof FoundationError &&
        error.code === 'WORK_ORDER_SOURCE_CONTRACT_UNAVAILABLE'
      )
        state.lastErrorCode = 'SOURCE_UNAVAILABLE';
      if (error instanceof FoundationError && error.code === 'SOURCE_TOTAL_CHANGED')
        state.lastErrorCode = 'SOURCE_TOTAL_CHANGED';
      await checkpoint();
    }
    const status = await this.store.finishGroupSyncRun(context, groupId, runId);
    return {
      runId,
      status,
      tasks: {
        total: state.taskTotal,
        captured: state.taskCaptured,
        failed: state.taskFailed,
      },
      workOrders: {
        total: state.workOrderTotal,
        captured: state.workOrderCaptured,
        failed: state.workOrderFailed,
      },
    };
  }

  async captureExactIds(context: AuthContext, input: unknown): Promise<CaptureResponse> {
    const request = captureRequest.safeParse(input);
    if (!request.success || new Set(request.data.taskIds).size !== request.data.taskIds.length)
      throw new FoundationError('INVALID_WORK_REQUEST');
    if (!this.client) throw new FoundationError('WORK_SOURCE_UNCONFIGURED');
    const { groupId, taskIds } = request.data;
    await this.store.authorize(context, groupId);
    const results: CaptureResult[] = [];
    for (const taskId of taskIds) {
      let source;
      try {
        source = await this.client.getTask(groupId, taskId);
      } catch (error) {
        if (isAuthorizationFailure(error)) throw error;
        await this.store.recordFailure(context, groupId, taskId, 'WORK_SOURCE_NOT_VERIFIED');
        results.push({
          taskId,
          captured: false,
          errorCode: 'WORK_SOURCE_NOT_VERIFIED',
        });
        continue;
      }

      let captureId: string;
      try {
        captureId = await this.store.capture(context, groupId, taskId, source);
      } catch (error) {
        if (isSourceValidationFailure(error)) {
          await this.store.recordFailure(context, groupId, taskId, 'WORK_SOURCE_NOT_VERIFIED');
          results.push({
            taskId,
            captured: false,
            errorCode: 'WORK_SOURCE_NOT_VERIFIED',
          });
          continue;
        }
        if (error instanceof FoundationError) throw error;
        results.push({
          taskId,
          captured: false,
          errorCode: 'WORK_CAPTURE_FAILED',
        });
        continue;
      }
      results.push({ taskId, captured: true, captureId });
    }
    return { completeness: 'bounded_exact_ids', results };
  }
}
