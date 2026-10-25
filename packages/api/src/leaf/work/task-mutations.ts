import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { LeafTaskMutationResponse } from 'librechat-data-provider';
import type { LeafFoundation } from '../foundation/service';
import type { LeafLoginBridge } from '../login/bridge';
import type { AuthContext } from '../foundation/types';
import type { LeafRemoteClient } from '../mcp/tools';
import { parseAccess } from '../foundation/permissions';
import { FoundationError } from '../foundation/types';

const groupIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(+value));
const taskIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(+value));
const taskPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(10000).optional(),
    status: z.enum(['pending', 'inprogress', 'completed', 'failed']).optional(),
    priority: z.enum(['high', 'medium', 'low']).optional(),
    source: z.string().max(5000).optional(),
    entry_date: z.string().max(100).optional(),
    assigned_admin: z.number().int().positive().safe().optional(),
    sop_reference: z.string().max(2000).optional(),
    sop_files: z.array(z.string().max(2000)).max(100).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);
const subtaskPatchSchema = z
  .object({
    action: z.string().max(10000).optional(),
    status: z.enum(['pending', 'inprogress', 'require_approval', 'completed', 'failed']).optional(),
    priority: z.enum(['high', 'medium', 'low']).optional(),
    approval: z.enum(['review', 'approved', 'rejected']).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

function confirmWrite(
  value: unknown,
  groupId: string,
  sourceTool: 'update_ai_task' | 'update_ai_subtask',
): LeafTaskMutationResponse {
  const envelope = z
    .object({
      groupId: z.literal(groupId),
      sourceTool: z.literal(sourceTool),
      result: z.object({
        isError: z.boolean().optional(),
        content: z.array(z.object({ type: z.literal('text'), text: z.string() })).length(1),
      }),
    })
    .safeParse(value);
  if (!envelope.success || envelope.data.result.isError)
    throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
  const result = envelope.data.result;
  try {
    const body: unknown = JSON.parse(result.content[0].text);
    if (!z.object({ ok: z.literal(true), updated_rows: z.literal(1) }).safeParse(body).success)
      throw new Error('source did not confirm success');
  } catch {
    throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
  }
  return { submitted: true, sourceTool, snapshotRefreshed: false };
}

export class LeafTaskMutationService {
  constructor(
    private readonly remote: Pick<LeafRemoteClient, 'call'> | null,
    private readonly foundation: Pick<LeafFoundation, 'createScope' | 'listGroups'>,
    private readonly bridge: Pick<LeafLoginBridge, 'refresh' | 'context'>,
    private readonly refreshSnapshot?: (
      owner: AuthContext,
      groupId: string,
      taskId: string,
    ) => Promise<boolean>,
  ) {}

  private async call(...args: Parameters<LeafRemoteClient['call']>): Promise<unknown> {
    if (!this.remote) throw new FoundationError('LEAF_TASK_SOURCE_UNAVAILABLE');
    try {
      return await this.remote.call(...args);
    } catch (error) {
      if (error instanceof FoundationError && error.code !== 'MCP_WRITE_OUTCOME_UNKNOWN')
        throw error;
      throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
    }
  }

  private async authorize(owner: AuthContext, groupId: string) {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WORK_ID');
    await this.foundation.createScope(owner, {
      type: 'single',
      groupIds: [groupId],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    if (!this.remote) throw new FoundationError('LEAF_TASK_SOURCE_UNAVAILABLE');
    const refreshed = await this.bridge.refresh(owner, 'high-risk', randomUUID());
    const matches = refreshed.groups.filter((group) => group.groupId === groupId);
    if (matches.length !== 1 || !matches[0].success || !matches[0].version)
      throw new FoundationError('LEAF_TASK_AUTH_REFRESH_FAILED');
    const current = await this.bridge.context(owner.riverUserId, owner.sessionId);
    if (
      current.tenantId !== owner.tenantId ||
      current.leafUserId !== owner.leafUserId ||
      current.riverUserId !== owner.riverUserId ||
      current.sessionId !== owner.sessionId
    )
      throw new FoundationError('SESSION_INVALID');
    const groups = (await this.foundation.listGroups(current)).filter(
      (group) => group.groupId === groupId,
    );
    if (
      groups.length !== 1 ||
      groups[0].state !== 'FRESH' ||
      !groups[0].snapshot ||
      groups[0].snapshot.version !== matches[0].version
    )
      throw new FoundationError('LEAF_TASK_AUTH_REFRESH_FAILED');
    const access = parseAccess(groups[0].snapshot.payload, current.leafUserId, groupId);
    // The discovered Task mutation contract is MODULE__PMS scoped. Native
    // LEAF_TASKS UPDATE is checked by the HTTP/tool feature gate before this service.
    const modules = access.packages.flatMap((pkg) =>
      pkg.modules.filter((mod) => mod.code === 'MODULE__PMS'),
    );
    if (
      modules.length !== 1 ||
      modules.some(
        (mod) =>
          mod.actions.disabled === 'submit' ||
          (Array.isArray(mod.actions.disabled) && mod.actions.disabled.length > 0),
      )
    )
      throw new FoundationError('LEAF_AUTHORIZATION_FAILED');
    return current;
  }

  private async refreshedResult(
    result: LeafTaskMutationResponse,
    owner: AuthContext,
    groupId: string,
    taskId: string,
  ): Promise<LeafTaskMutationResponse> {
    if (!this.refreshSnapshot)
      return { ...result, snapshotRefreshError: 'TASK_SNAPSHOT_REFRESH_UNAVAILABLE' };
    try {
      const snapshotRefreshed = await this.refreshSnapshot(owner, groupId, taskId);
      return {
        ...result,
        snapshotRefreshed,
        ...(snapshotRefreshed
          ? {}
          : { snapshotRefreshError: 'TASK_SNAPSHOT_REFRESH_FAILED' as const }),
      };
    } catch {
      // The write is already source-confirmed. Report the separate refresh failure
      // explicitly so callers never retry a successful PMS mutation as a refresh.
      return { ...result, snapshotRefreshError: 'TASK_SNAPSHOT_REFRESH_FAILED' };
    }
  }

  async updateTask(
    owner: AuthContext,
    groupId: string,
    taskId: string,
    patch: unknown,
  ): Promise<LeafTaskMutationResponse> {
    if (!taskIdSchema.safeParse(taskId).success) throw new FoundationError('INVALID_WORK_ID');
    const data = taskPatchSchema.safeParse(patch);
    if (!data.success) throw new FoundationError('INVALID_TASK_UPDATE');
    const current = await this.authorize(owner, groupId);
    const result = await this.call(
      'leaf_pms_update_ai_task',
      { groupId, arguments: { ai_tasks_id: taskId, ...data.data } },
      current,
    );
    return this.refreshedResult(
      confirmWrite(result, groupId, 'update_ai_task'),
      current,
      groupId,
      taskId,
    );
  }

  async updateSubtask(
    owner: AuthContext,
    groupId: string,
    taskId: string,
    subtaskId: string,
    patch: unknown,
  ): Promise<LeafTaskMutationResponse> {
    if (!taskIdSchema.safeParse(taskId).success || !taskIdSchema.safeParse(subtaskId).success)
      throw new FoundationError('INVALID_WORK_ID');
    const data = subtaskPatchSchema.safeParse(patch);
    if (!data.success) throw new FoundationError('INVALID_TASK_UPDATE');
    const current = await this.authorize(owner, groupId);
    const result = await this.call(
      'leaf_pms_update_ai_subtask',
      {
        groupId,
        arguments: {
          ai_subtasks_id: subtaskId,
          parent_ai_tasks_id: taskId,
          ...data.data,
        },
      },
      current,
    );
    return this.refreshedResult(
      confirmWrite(result, groupId, 'update_ai_subtask'),
      current,
      groupId,
      taskId,
    );
  }
}
