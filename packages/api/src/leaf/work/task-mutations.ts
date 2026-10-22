import { z } from 'zod';
import type { LeafTaskMutationRequest, LeafTaskMutationResponse } from 'librechat-data-provider';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import type { LeafRemoteClient } from '../mcp/tools';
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

function confirmWrite(value: unknown): LeafTaskMutationResponse {
  if (!value || typeof value !== 'object' || !('result' in value))
    throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
  const result = (value as { result?: { content?: { text?: string }[]; isError?: boolean } })
    .result;
  if (result?.isError || !Array.isArray(result?.content) || result.content.length !== 1)
    throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
  try {
    const body: unknown = JSON.parse(result.content[0].text ?? '');
    if (
      !body ||
      typeof body !== 'object' ||
      (body as { ok?: unknown }).ok !== true ||
      !Number.isSafeInteger((body as { updated_rows?: unknown }).updated_rows) ||
      Number((body as { updated_rows?: unknown }).updated_rows) < 1
    )
      throw new Error('source did not confirm success');
  } catch {
    throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
  }
  const sourceTool = (value as { sourceTool?: unknown }).sourceTool;
  if (sourceTool !== 'update_ai_task' && sourceTool !== 'update_ai_subtask')
    throw new FoundationError('LEAF_TASK_WRITE_OUTCOME_UNKNOWN');
  return { submitted: true, sourceTool, snapshotRefreshed: false };
}

export class LeafTaskMutationService {
  constructor(
    private readonly remote: Pick<LeafRemoteClient, 'call'> | null,
    private readonly foundation: Pick<LeafFoundation, 'createScope'>,
  ) {}

  private async authorize(owner: AuthContext, groupId: string) {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WORK_ID');
    await this.foundation.createScope(owner, {
      type: 'single',
      groupIds: [groupId],
      permission: { moduleCode: 'MODULE__PMS', capability: 'execute' },
    });
    if (!this.remote) throw new FoundationError('LEAF_TASK_SOURCE_UNAVAILABLE');
  }

  async updateTask(
    owner: AuthContext,
    groupId: string,
    taskId: string,
    patch: LeafTaskMutationRequest,
  ) {
    await this.authorize(owner, groupId);
    if (!taskIdSchema.safeParse(taskId).success) throw new FoundationError('INVALID_WORK_ID');
    const data = taskPatchSchema.safeParse(patch);
    if (!data.success) throw new FoundationError('INVALID_TASK_UPDATE');
    const result = await this.remote!.call(
      'leaf_pms_update_ai_task',
      { groupId, arguments: { ai_tasks_id: taskId, ...data.data } },
      owner,
    );
    return confirmWrite(result);
  }

  async updateSubtask(
    owner: AuthContext,
    groupId: string,
    taskId: string,
    subtaskId: string,
    patch: LeafTaskMutationRequest,
  ) {
    await this.authorize(owner, groupId);
    if (!taskIdSchema.safeParse(taskId).success || !taskIdSchema.safeParse(subtaskId).success)
      throw new FoundationError('INVALID_WORK_ID');
    const data = subtaskPatchSchema.safeParse(patch);
    if (!data.success) throw new FoundationError('INVALID_TASK_UPDATE');
    const result = await this.remote!.call(
      'leaf_pms_update_ai_subtask',
      {
        groupId,
        arguments: {
          ai_subtasks_id: subtaskId,
          parent_ai_tasks_id: taskId,
          ...data.data,
        },
      },
      owner,
    );
    return confirmWrite(result);
  }
}
