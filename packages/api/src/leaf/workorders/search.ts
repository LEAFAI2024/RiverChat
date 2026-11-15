import { z } from 'zod';
import { createHash } from 'node:crypto';
import { workOrderSearchInputSchema, workOrderSearchResponseSchema } from 'librechat-data-provider';
import type { WorkOrderSearchResponse } from 'librechat-data-provider';
import type { SystemWorkSyncStatus, WorkSqlRow } from '../work/system-sync';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import { workOrderReadPermission } from './permissions';
import { FoundationError } from '../foundation/types';
import { parseWorkOrderDetail } from './service';

export interface WorkOrderSearchSnapshot {
  rows: WorkSqlRow[];
  sourceCompleteness: 'complete' | 'not_established';
  syncStatus: SystemWorkSyncStatus;
}

/** Reads only verified, shared Group Work Order captures; never Task references. */
export class WorkOrderSearchService {
  constructor(
    private readonly foundation: Pick<LeafFoundation, 'createScope'>,
    private readonly read: (
      owner: AuthContext,
      groupId: string,
      authorizedVersion: string,
      exactWorkOrderId?: number,
      includeAssignees?: boolean,
    ) => Promise<WorkOrderSearchSnapshot>,
  ) {}

  async search(
    owner: AuthContext,
    groupId: string,
    input: object,
  ): Promise<WorkOrderSearchResponse> {
    if (!/^[1-9]\d*$/.test(groupId) || !Number.isSafeInteger(Number(groupId)))
      throw new FoundationError('INVALID_WORK_ID');
    const parsed = workOrderSearchInputSchema.safeParse(input);
    if (!parsed.success) throw new FoundationError('WORK_ORDER_INVALID_FILTERS');
    const scope = await this.foundation.createScope(owner, {
      type: 'single',
      groupIds: [groupId],
      permission: workOrderReadPermission,
    });
    if (scope.snapshotVersions.length !== 1 || scope.snapshotVersions[0].groupId !== groupId)
      throw new FoundationError('WORK_SCOPE_CHANGED');
    if (parsed.data.assignment === 'mine' && !/^[1-9]\d*$/.test(owner.leafUserId))
      throw new FoundationError('INVALID_WORK_REQUEST');
    const numberQuery = /^[1-9]\d*$/.test(parsed.data.query)
      ? Number(parsed.data.query)
      : undefined;
    if (numberQuery !== undefined && !Number.isSafeInteger(numberQuery))
      throw new FoundationError('WORK_ORDER_INVALID_FILTERS');
    const snapshot = await this.read(
      owner,
      groupId,
      scope.snapshotVersions[0].version,
      numberQuery,
      parsed.data.assignment === 'mine',
    );
    const query = parsed.data.query.toLowerCase();
    const status = parsed.data.status.toLowerCase();
    const priority = parsed.data.priority.toLowerCase();
    const ids = new Set<number>();
    const matched: WorkOrderSearchResponse['orders'] = [];
    for (const row of snapshot.rows) {
      if (
        row.source !== 'work_orders' ||
        row.groupId !== groupId ||
        !Number.isSafeInteger(row.id) ||
        row.id < 1 ||
        ids.has(row.id) ||
        !z.string().datetime().safeParse(row.sourceReadAt).success
      )
        throw new FoundationError('WORK_ORDER_SEARCH_ROW_INVALID');
      ids.add(row.id);
      let order: ReturnType<typeof parseWorkOrderDetail>;
      try {
        order = parseWorkOrderDetail(row.sourceJson, groupId, row.id);
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'WORK_ORDER_SOURCE_INVALID')
          throw new FoundationError('WORK_ORDER_SEARCH_DETAIL_INVALID');
        throw error;
      }
      if (order.title !== row.title || order.status !== row.status)
        throw new FoundationError('WORK_ORDER_SEARCH_ROW_MISMATCH');
      if (
        numberQuery !== undefined
          ? order.id !== numberQuery
          : !order.title.toLowerCase().includes(query) &&
            !(typeof order.content === 'string' && order.content.toLowerCase().includes(query))
      )
        continue;
      if (
        (status && order.status.toLowerCase() !== status) ||
        (priority && order.priority.toLowerCase() !== priority)
      )
        continue;
      if (parsed.data.assignment === 'mine') {
        const assigned = row.assignees?.some(
          (assignee) => String(assignee.userId) === owner.leafUserId,
        );
        if (
          !assigned ||
          ['completed', 'closed', 'cancelled', 'canceled', 'resolved', 'wontfix'].includes(
            order.status.toLowerCase(),
          )
        )
          continue;
      }
      matched.push({
        kind: 'work_order',
        id: order.id,
        groupId,
        title: order.title,
        status: order.status,
        priority: order.priority,
        createdBy: order.createdBy,
        ...(order.sourceSubtaskId !== undefined ? { sourceSubtaskId: order.sourceSubtaskId } : {}),
        ...(order.entryDate !== undefined ? { entryDate: order.entryDate } : {}),
        sourceReadAt: row.sourceReadAt,
      });
    }
    // A stable ID order keeps offset pages deterministic for an unchanged snapshot.
    matched.sort((left, right) =>
      parsed.data.direction === 'ascending' ? left.id - right.id : right.id - left.id,
    );
    const { limit, offset } = parsed.data;
    const snapshotToken = createHash('sha256')
      .update(
        JSON.stringify([
          groupId,
          query,
          parsed.data.assignment,
          status,
          priority,
          parsed.data.direction,
          owner.leafUserId,
          snapshot.sourceCompleteness,
          snapshot.syncStatus,
          snapshot.rows.map((row) => [
            row.id,
            row.sourceReadAt,
            row.sourceJson,
            parsed.data.assignment === 'mine'
              ? ((row.assignees ?? null)?.map((assignee) => [
                  assignee.assignmentId,
                  assignee.userId,
                ]) ?? null)
              : undefined,
          ]),
        ]),
      )
      .digest('hex');
    if (offset > 0 && parsed.data.snapshotToken !== snapshotToken)
      throw new FoundationError('WORK_ORDER_SEARCH_SNAPSHOT_CHANGED');
    const response = workOrderSearchResponseSchema.safeParse({
      groupId,
      query: parsed.data.query,
      assignment: parsed.data.assignment,
      status: parsed.data.status,
      priority: parsed.data.priority,
      direction: parsed.data.direction,
      assignmentCompleteness:
        parsed.data.assignment === 'mine' &&
        snapshot.sourceCompleteness === 'complete' &&
        snapshot.rows.every((row) => row.assignees != null)
          ? 'complete'
          : 'not_established',
      scope: 'authorized_group_system_captures',
      completeness: 'captured_work_orders',
      sourceCompleteness: snapshot.sourceCompleteness,
      syncStatus: snapshot.syncStatus,
      orders: matched.slice(offset, offset + limit),
      page: {
        limit,
        offset,
        total: matched.length,
        hasMore: offset + limit < matched.length,
        snapshotToken,
      },
    });
    if (!response.success) throw new FoundationError('WORK_ORDER_SEARCH_RESPONSE_INVALID');
    return response.data;
  }
}
