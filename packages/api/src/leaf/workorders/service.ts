import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { workOrderAssignRequestSchema, workOrderSourceValueSchema } from 'librechat-data-provider';
import type {
  WorkOrderDetailResponse,
  WorkOrderMutationResponse,
  WorkOrderListResponse,
  WorkOrderRecord,
  WorkOrderCategoryOption,
  WorkOrderUserOption,
  WorkOrderCategoriesResponse,
  WorkOrderUsersResponse,
  WorkOrderAssigneesResponse,
  WorkOrderSourceValue,
  WorkOrderAssignee,
} from 'librechat-data-provider';
import type { LeafRemoteClient, RemoteInput } from '../mcp/tools';
import type { LeafFoundation } from '../foundation/service';
import type { LeafLoginBridge } from '../login/bridge';
import type { AuthContext } from '../foundation/types';
import { authorizeWorkOrderSubmit, workOrderReadPermission } from './permissions';
import { validateLosslessJsonNumbers } from '../work/payload';
import { FoundationError } from '../foundation/types';
import { remoteDefinitions } from '../mcp/tools';

export const workOrderIdSchema: z.ZodEffects<z.ZodString, string, string> = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const text = z.string().refine((value) => value.trim().length > 0);
const date = z
  .string()
  .refine(
    (value) =>
      value === '' ||
      (/^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value),
  )
  .nullable();
const updateSchema = z
  .object({
    title: text.optional(),
    content: z.string().nullable().optional(),
    status: text.optional(),
    priority: text.optional(),
    date: date.optional(),
    due_date: date.optional(),
  })
  .strict();
const createSchema = updateSchema
  .extend({
    title: text,
    id_category: z.number().int().nonnegative().safe().optional(),
    sub_id_category: z.number().int().nonnegative().safe().optional(),
    photo_url: z
      .string()
      .url()
      .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol))
      .nullable()
      .optional(),
    photo_remark: z.string().nullable().optional(),
    photo_name: z.string().nullable().optional(),
    photo_mime: z.string().nullable().optional(),
  })
  .strict();
const filtersSchema = z
  .object({
    status: text.optional(),
    priority: text.optional(),
    cursor: z.string().min(1).max(4096).nullable().optional(),
  })
  .strict();
const resultSchema = z.object({
  sourceTool: z.string(),
  groupId: z.string(),
  observedAt: z.string().datetime(),
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1),
  }),
});
const positiveId = z.number().int().positive().safe();
const sourceGroupId = z.number().int().nonnegative().safe();
const subcategorySchema = z.object({
  id_sub_category: positiveId,
  id_main_category: positiveId,
  id_group: sourceGroupId,
  category_name: text,
  is_obsolete: z.literal(0),
});
const categorySchema = z.object({
  id_main_category: positiveId,
  id_group: sourceGroupId,
  category_name: text,
  is_obsolete: z.literal(0),
  subcategories: z.array(subcategorySchema),
});
const userSchema = z.object({
  id_user: positiveId,
  legalname: text,
  email: z.string().nullable().optional(),
  roles: z.array(z.object({ id_role: positiveId, role_name: text })),
});

function parseSourceJson(messages: string[]): unknown {
  try {
    if (messages.length !== 1) throw new Error('multiple source blocks');
    validateLosslessJsonNumbers(messages[0], 'WORK_ORDER_SOURCE_INVALID');
    return JSON.parse(messages[0]);
  } catch {
    throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  }
}

export function parseWorkOrderCategories(
  messages: string[],
  groupId: string,
): WorkOrderCategoryOption[] {
  const parsed = z.array(categorySchema).safeParse(parseSourceJson(messages));
  if (!parsed.success) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  const mainIds = new Set<number>();
  const subIds = new Set<number>();
  return parsed.data.map((category) => {
    if (mainIds.has(category.id_main_category))
      throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
    mainIds.add(category.id_main_category);
    if (![groupId, '0'].includes(String(category.id_group)))
      throw new FoundationError('WORK_ORDER_SOURCE_MISMATCH');
    return {
      id: category.id_main_category,
      groupId: String(category.id_group),
      name: category.category_name,
      subcategories: category.subcategories.map((sub) => {
        if (subIds.has(sub.id_sub_category)) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
        subIds.add(sub.id_sub_category);
        if (
          sub.id_main_category !== category.id_main_category ||
          ![groupId, '0'].includes(String(sub.id_group))
        )
          throw new FoundationError('WORK_ORDER_SOURCE_MISMATCH');
        return {
          id: sub.id_sub_category,
          mainCategoryId: sub.id_main_category,
          groupId: String(sub.id_group),
          name: sub.category_name,
        };
      }),
    };
  });
}

export function parseWorkOrderUsers(messages: string[]): WorkOrderUserOption[] {
  const parsed = z.array(userSchema).max(200).safeParse(parseSourceJson(messages));
  if (!parsed.success) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  const ids = new Set<number>();
  return parsed.data.map((user) => {
    if (ids.has(user.id_user)) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
    ids.add(user.id_user);
    return {
      id: user.id_user,
      name: user.legalname,
      ...(user.email !== undefined ? { email: user.email } : {}),
      roles: user.roles.map((role) => ({ id: role.id_role, name: role.role_name })),
    };
  });
}

function verifyAssignmentIdentities(
  value: WorkOrderSourceValue,
  groupId: string,
  workOrderId: number,
): void {
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (
      ((key === 'id_group' || key === 'group_id') && String(child) !== groupId) ||
      (key === 'id_work_order' && child !== workOrderId)
    )
      throw new FoundationError('WORK_ORDER_SOURCE_MISMATCH');
    verifyAssignmentIdentities(child, groupId, workOrderId);
  }
}

export function parseWorkOrderAssignees(
  messages: string[],
  groupId: string,
  workOrderId: number,
): WorkOrderAssignee[] {
  const parsed = z
    .object({
      status: z.literal('success'),
      status_code: z.literal(200),
      message: z.string(),
      success: z.literal(true).optional(),
      ok: z.literal(true).optional(),
      isError: z.literal(false).optional(),
      data: z.object({
        id_work_order: z.literal(workOrderId),
        include_deleted: z.literal(false),
        assignees: z.array(z.record(workOrderSourceValueSchema)),
      }),
    })
    .safeParse(parseSourceJson(messages));
  if (!parsed.success) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  for (const row of parsed.data.data.assignees)
    verifyAssignmentIdentities(row, groupId, workOrderId);
  return parsed.data.data.assignees;
}

export class WorkOrderError extends FoundationError {
  constructor(
    code: string,
    public readonly sourceMessage?: string,
    public readonly sourceErrorCode?: string,
  ) {
    super(code);
  }
}

const sourceOrder = z.object({
  id_work_order: positiveId,
  id_group: positiveId,
  title: text,
  status: text,
  priority: text,
  created_by_name: text,
  entry_date: text.optional(),
  date: z.string().nullable().optional(),
  due_date: z.string().nullable().optional(),
});
const sourceFullOrder = sourceOrder.extend({
  ai_subtasks_id: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  ticket_number: z.union([z.string(), z.number().int().safe()]).nullable().optional(),
  severity: z.union([z.string(), z.number().int().safe()]).nullable().optional(),
  source: z.string().nullable().optional(),
  content: z.string().nullable(),
  entry_date: text,
  date: z.string().nullable().optional(),
  due_date: z.string().nullable().optional(),
  id_category: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  sub_id_category: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  id_asset: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  id_location: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  scope: z.string().nullable().optional(),
  arrival_time: z.string().nullable().optional(),
  deployment_date: z.string().nullable().optional(),
  comment: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  sub_status: z.string().nullable().optional(),
  lastupdate: z.string().nullable().optional(),
  status_last_update: z.string().nullable().optional(),
  in_progress_date: z.string().nullable().optional(),
  in_progress_by_id_user: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  acknowledged_date: z.string().nullable().optional(),
  acknowledged_by_id_user: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  completed_date: z.string().nullable().optional(),
  completed_by_id_user: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
  resolved_date: z.string().nullable().optional(),
  resolved_by_id_user: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .nullable()
    .optional(),
});

function toRecord(source: z.infer<typeof sourceOrder>, groupId: string): WorkOrderRecord {
  if (String(source.id_group) !== groupId) throw new FoundationError('WORK_ORDER_SOURCE_MISMATCH');
  return {
    id: source.id_work_order,
    groupId,
    title: source.title,
    status: source.status,
    priority: source.priority,
    createdBy: source.created_by_name,
    ...(source.entry_date !== undefined ? { entryDate: source.entry_date } : {}),
    ...(source.date !== undefined ? { date: source.date } : {}),
    ...(source.due_date !== undefined ? { dueDate: source.due_date } : {}),
  };
}

export function parseWorkOrderList(
  messages: string[],
  groupId: string,
): {
  orders: WorkOrderRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
  snapshotAt: string;
} {
  const parsed = z
    .object({
      items: z.array(sourceOrder).max(5000),
      next_cursor: z.string().nullable(),
      has_more: z.boolean(),
      snapshot_at: text,
      total: z.number().int().nonnegative().safe(),
    })
    .safeParse(parseSourceJson(messages));
  if (
    !parsed.success ||
    (parsed.data.has_more ? !parsed.data.next_cursor : parsed.data.next_cursor !== null) ||
    parsed.data.items.length > parsed.data.total
  )
    throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  const seen = new Set<number>();
  const orders = parsed.data.items.map((item) => {
    const order = toRecord(item, groupId);
    if (seen.has(order.id)) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
    seen.add(order.id);
    return order;
  });
  return {
    orders,
    nextCursor: parsed.data.next_cursor,
    hasMore: parsed.data.has_more,
    total: parsed.data.total,
    snapshotAt: parsed.data.snapshot_at,
  };
}

export function parseWorkOrderDetail(
  source: string,
  groupId: string,
  workOrderId: number,
): WorkOrderRecord {
  const parsed = z.object({ item: sourceFullOrder }).safeParse(parseSourceJson([source]));
  if (!parsed.success) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  const item = parsed.data.item;
  if (item.id_work_order !== workOrderId || String(item.id_group) !== groupId)
    throw new FoundationError('WORK_ORDER_SOURCE_MISMATCH');
  const categoryId = item.id_category == null ? undefined : Number(item.id_category);
  const subcategoryId = item.sub_id_category == null ? undefined : Number(item.sub_id_category);
  const assetId = item.id_asset == null ? item.id_asset : Number(item.id_asset);
  const locationId = item.id_location == null ? item.id_location : Number(item.id_location);
  const sourceSubtaskId =
    item.ai_subtasks_id == null ? item.ai_subtasks_id : Number(item.ai_subtasks_id);
  const actorIds = [
    item.in_progress_by_id_user,
    item.acknowledged_by_id_user,
    item.completed_by_id_user,
    item.resolved_by_id_user,
  ].map((id) => (id == null ? id : Number(id)));
  if (
    (categoryId !== undefined && !Number.isSafeInteger(categoryId)) ||
    (subcategoryId !== undefined && !Number.isSafeInteger(subcategoryId)) ||
    (assetId != null && !Number.isSafeInteger(assetId)) ||
    (locationId != null && !Number.isSafeInteger(locationId)) ||
    (sourceSubtaskId != null && !Number.isSafeInteger(sourceSubtaskId)) ||
    actorIds.some((id) => id != null && !Number.isSafeInteger(id))
  )
    throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  return {
    ...toRecord(item, groupId),
    ...(item.ticket_number !== undefined
      ? { ticketNumber: item.ticket_number == null ? null : String(item.ticket_number) }
      : {}),
    ...(item.severity !== undefined
      ? { severity: item.severity == null ? null : String(item.severity) }
      : {}),
    ...(item.source !== undefined ? { source: item.source } : {}),
    content: item.content,
    ...(item.ai_subtasks_id !== undefined ? { sourceSubtaskId } : {}),
    ...(item.date !== undefined ? { date: item.date } : {}),
    ...(item.due_date !== undefined ? { dueDate: item.due_date } : {}),
    ...(categoryId !== undefined ? { categoryId } : {}),
    ...(subcategoryId !== undefined ? { subcategoryId } : {}),
    ...(item.id_asset !== undefined ? { assetId } : {}),
    ...(item.id_location !== undefined ? { locationId } : {}),
    ...(item.scope !== undefined ? { scope: item.scope } : {}),
    ...(item.arrival_time !== undefined ? { arrivalTime: item.arrival_time } : {}),
    ...(item.deployment_date !== undefined ? { deploymentDate: item.deployment_date } : {}),
    entryDate: item.entry_date,
    ...(item.comment !== undefined ? { comment: item.comment } : {}),
    ...(item.summary !== undefined ? { summary: item.summary } : {}),
    ...(item.sub_status !== undefined ? { subStatus: item.sub_status } : {}),
    ...(item.lastupdate !== undefined ? { lastUpdatedAt: item.lastupdate } : {}),
    ...(item.status_last_update !== undefined
      ? { statusLastUpdatedAt: item.status_last_update }
      : {}),
    ...(item.in_progress_date !== undefined ? { inProgressAt: item.in_progress_date } : {}),
    ...(item.in_progress_by_id_user !== undefined ? { inProgressByUserId: actorIds[0] } : {}),
    ...(item.acknowledged_date !== undefined ? { acknowledgedAt: item.acknowledged_date } : {}),
    ...(item.acknowledged_by_id_user !== undefined ? { acknowledgedByUserId: actorIds[1] } : {}),
    ...(item.completed_date !== undefined ? { completedAt: item.completed_date } : {}),
    ...(item.completed_by_id_user !== undefined ? { completedByUserId: actorIds[2] } : {}),
    ...(item.resolved_date !== undefined ? { resolvedAt: item.resolved_date } : {}),
    ...(item.resolved_by_id_user !== undefined ? { resolvedByUserId: actorIds[3] } : {}),
  };
}

function verifiedResult(value: unknown, groupId: string, tool: string) {
  const parsed = resultSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.groupId !== groupId ||
    parsed.data.sourceTool !== tool ||
    parsed.data.result.isError
  )
    throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
  return parsed.data;
}

/** Explicit semantic success is required; arbitrary text never constitutes success. */
export function parseWorkOrderMutation(
  messages: string[],
  expectedId?: number,
): Omit<WorkOrderMutationResponse, 'snapshotRefreshed' | 'snapshotRefreshError'> {
  const sourceMessage = 'Work Order change was confirmed by the source.';
  const success = z
    .object({
      success: z.literal(true),
      id_work_order: z.number().int().positive().safe().optional(),
      ok: z.literal(true).optional(),
      isError: z.literal(false).optional(),
      error: z.union([z.null(), z.literal(false), z.literal('')]).optional(),
      errors: z.array(z.never()).optional(),
    })
    .passthrough();
  let evidence: z.infer<typeof success>;
  try {
    if (messages.length !== 1) throw new Error('multiple results');
    evidence = success.parse(JSON.parse(messages[0]));
  } catch {
    throw new WorkOrderError(
      'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
      'The source response could not be verified.',
    );
  }
  if (
    expectedId !== undefined &&
    evidence.id_work_order !== undefined &&
    evidence.id_work_order !== expectedId
  )
    throw new WorkOrderError(
      'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
      'The source response could not be verified.',
    );
  return {
    submitted: true,
    sourceMessage,
    ...(evidence.id_work_order !== undefined ? { workOrderId: evidence.id_work_order } : {}),
  };
}

export class WorkOrderService {
  constructor(
    private readonly remote: Pick<LeafRemoteClient, 'call'> | null,
    private readonly foundation: Pick<LeafFoundation, 'createScope' | 'listGroups'>,
    private readonly bridge: Pick<LeafLoginBridge, 'refresh' | 'context'>,
    private readonly refreshSnapshot?: (
      owner: AuthContext,
      groupId: string,
      workOrderId: number,
    ) => Promise<boolean>,
  ) {}

  private async readAuthority(
    owner: AuthContext,
    groupId: string,
    featureCode = workOrderReadPermission.featureCode,
  ): Promise<void> {
    if (!workOrderIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WORK_ID');
    await this.foundation.createScope(owner, {
      type: 'single',
      groupIds: [groupId],
      permission: { ...workOrderReadPermission, featureCode },
    });
  }

  async categories(owner: AuthContext, groupId: string): Promise<WorkOrderCategoriesResponse> {
    await this.readAuthority(
      owner,
      groupId,
      'FEATURE__PMS__MANAGE_WORK_ORDER__WORK_ORDER_CATEGORY',
    );
    const categories = verifiedResult(
      await this.call(owner, groupId, 'get_main_category', {
        id_group: Number(groupId),
        include_global: true,
        include_obsolete: false,
      }),
      groupId,
      'get_main_category',
    );
    return {
      groupId,
      sourceReadAt: categories.observedAt,
      categories: parseWorkOrderCategories(
        categories.result.content.map((part) => part.text),
        groupId,
      ),
    };
  }

  async users(owner: AuthContext, groupId: string): Promise<WorkOrderUsersResponse> {
    await this.readAuthority(owner, groupId);
    const users = verifiedResult(
      await this.call(owner, groupId, 'get_users_by_group', {
        id_group: Number(groupId),
        for_work_order_assignee: 1,
        limit: 200,
      }),
      groupId,
      'get_users_by_group',
    );
    return {
      groupId,
      sourceReadAt: users.observedAt,
      users: parseWorkOrderUsers(users.result.content.map((part) => part.text)),
      completeness: 'source_limited',
      limit: 200,
    };
  }

  async assignees(
    owner: AuthContext,
    groupId: string,
    workOrderId: string,
  ): Promise<WorkOrderAssigneesResponse> {
    if (!workOrderIdSchema.safeParse(workOrderId).success)
      throw new FoundationError('INVALID_WORK_ID');
    await this.readAuthority(owner, groupId);
    const result = verifiedResult(
      await this.call(owner, groupId, 'get_work_order_assignees', {
        id_work_order: Number(workOrderId),
        include_deleted: false,
      }),
      groupId,
      'get_work_order_assignees',
    );
    return {
      groupId,
      workOrderId: Number(workOrderId),
      sourceReadAt: result.observedAt,
      assignees: parseWorkOrderAssignees(
        result.result.content.map((part) => part.text),
        groupId,
        Number(workOrderId),
      ),
    };
  }

  async assign(
    owner: AuthContext,
    groupId: string,
    workOrderId: string,
    body: unknown,
  ): Promise<WorkOrderMutationResponse> {
    if (!workOrderIdSchema.safeParse(workOrderId).success)
      throw new FoundationError('INVALID_WORK_ID');
    const parsed = workOrderAssignRequestSchema.safeParse(body);
    if (!parsed.success) throw new FoundationError('WORK_ORDER_INVALID_INPUT');
    return this.mutate(
      owner,
      groupId,
      'assign',
      ['user_ids'],
      'assign_work_order_assignees',
      { id_work_order: Number(workOrderId), ...parsed.data },
      Number(workOrderId),
    );
  }

  private call(owner: AuthContext, groupId: string, tool: string, args: RemoteInput['arguments']) {
    if (!this.remote) throw new FoundationError('WORK_ORDER_SOURCE_UNAVAILABLE');
    const definition = remoteDefinitions.find((item) => item.remote === tool && !item.wiki);
    if (!definition) throw new FoundationError('MCP_TOOL_NOT_ALLOWED');
    const toolArguments = { ...args };
    if (toolArguments.id_group !== undefined) {
      if (String(toolArguments.id_group) !== groupId)
        throw new FoundationError('GROUP_NOT_AUTHORIZED');
      delete toolArguments.id_group;
    }
    const input = definition.schema.safeParse({ groupId, arguments: toolArguments });
    if (!input.success) throw new FoundationError('WORK_ORDER_INVALID_INPUT');
    return this.remote.call(definition.name, { groupId, arguments: toolArguments }, owner);
  }

  async list(
    owner: AuthContext,
    groupId: string,
    filters: unknown,
  ): Promise<WorkOrderListResponse> {
    const parsed = filtersSchema.safeParse(filters);
    if (!parsed.success) throw new FoundationError('WORK_ORDER_INVALID_FILTERS');
    await this.readAuthority(owner, groupId);
    const result = verifiedResult(
      await this.call(owner, groupId, 'get_work_orders', { ...parsed.data, limit: 5000 }),
      groupId,
      'get_work_orders',
    );
    const page = parseWorkOrderList(
      result.result.content.map((part) => part.text),
      groupId,
    );
    if (page.hasMore && page.nextCursor === parsed.data.cursor)
      throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
    return {
      groupId,
      orders: page.orders,
      sourceReadAt: result.observedAt,
      completeness: 'source_limited',
      limit: 5000,
      returnedCount: page.orders.length,
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      snapshotAt: page.snapshotAt,
    };
  }

  async get(
    owner: AuthContext,
    groupId: string,
    workOrderId: string,
  ): Promise<WorkOrderDetailResponse> {
    if (!workOrderIdSchema.safeParse(workOrderId).success)
      throw new FoundationError('INVALID_WORK_ID');
    await this.readAuthority(owner, groupId);
    const result = z
      .object({
        requestedGroupId: z.literal(groupId),
        requestedWorkOrderId: z.literal(workOrderId),
        sourceGroupId: z.literal(Number(groupId)),
        sourceWorkOrderId: z.literal(Number(workOrderId)),
        sourceTool: z.literal('get_work_orders'),
        sourceReadAt: z.date(),
        sourcePayload: z.string(),
      })
      .safeParse(
        await this.call(owner, groupId, 'get_work_orders', {
          id_group: Number(groupId),
          work_order_id: Number(workOrderId),
          limit: 1,
          include_total: false,
          detail_level: 'full',
        }),
      );
    if (!result.success) throw new FoundationError('WORK_ORDER_SOURCE_INVALID');
    const order = parseWorkOrderDetail(result.data.sourcePayload, groupId, Number(workOrderId));
    return {
      groupId,
      order,
      sourceReadAt: result.data.sourceReadAt.toISOString(),
      completeness: 'full',
    };
  }

  async submit(
    owner: AuthContext,
    groupId: string,
    body: unknown,
    workOrderId?: string,
  ): Promise<WorkOrderMutationResponse> {
    const action = workOrderId === undefined ? 'create' : 'update';
    const parsed = (action === 'create' ? createSchema : updateSchema).safeParse(body);
    if (!parsed.success) {
      const unsupported = parsed.error.issues.some((issue) => issue.code === 'unrecognized_keys');
      throw new FoundationError(
        unsupported ? 'WORK_ORDER_UNSUPPORTED_FIELD' : 'WORK_ORDER_INVALID_INPUT',
      );
    }
    if (parsed.data.date && parsed.data.due_date && parsed.data.due_date < parsed.data.date)
      throw new FoundationError('WORK_ORDER_INVALID_INPUT');
    if (Object.keys(parsed.data).length === 0) throw new FoundationError('WORK_ORDER_EMPTY_UPDATE');
    if (workOrderId !== undefined && !workOrderIdSchema.safeParse(workOrderId).success)
      throw new FoundationError('INVALID_WORK_ID');
    const tool = action === 'create' ? 'create_work_order' : 'update_work_order';
    const args = {
      ...parsed.data,
      ...(workOrderId !== undefined
        ? { id_work_order: workOrderId }
        : { id_group: Number(groupId) }),
    };
    return this.mutate(
      owner,
      groupId,
      action,
      Object.keys(parsed.data),
      tool,
      args,
      workOrderId === undefined ? undefined : Number(workOrderId),
    );
  }

  private async mutate(
    owner: AuthContext,
    groupId: string,
    action: 'create' | 'update' | 'assign',
    fields: string[],
    tool: string,
    args: RemoteInput['arguments'],
    expectedId?: number,
  ): Promise<WorkOrderMutationResponse> {
    if (!this.remote) throw new FoundationError('WORK_ORDER_SOURCE_UNAVAILABLE');
    await this.readAuthority(owner, groupId);
    const refresh = await this.bridge.refresh(owner, 'high-risk', randomUUID());
    const refreshed = refresh.groups.filter((group) => group.groupId === groupId);
    if (refreshed.length !== 1 || !refreshed[0].success || !refreshed[0].version)
      throw new FoundationError('WORK_ORDER_AUTH_REFRESH_FAILED');
    const current = await this.bridge.context(owner.riverUserId, owner.sessionId);
    if (current.tenantId !== owner.tenantId || current.leafUserId !== owner.leafUserId)
      throw new FoundationError('SESSION_INVALID');
    const groups = (await this.foundation.listGroups(current)).filter(
      (group) => group.groupId === groupId,
    );
    const group = groups[0];
    if (
      groups.length !== 1 ||
      group.state !== 'FRESH' ||
      !group.snapshot ||
      group.snapshot.version !== refreshed[0].version
    )
      throw new FoundationError('WORK_ORDER_AUTH_REFRESH_FAILED');
    authorizeWorkOrderSubmit(group.snapshot.payload, current.leafUserId, groupId, action, fields);
    let response: unknown;
    try {
      response = await this.call(current, groupId, tool, args);
    } catch (error) {
      if (
        error instanceof FoundationError &&
        [
          'WORK_SOURCE_MISMATCH',
          'INVALID_WORK_RESPONSE',
          'INVALID_WORK_ENVELOPE',
          'WORK_SOURCE_HTTP_FAILED',
          'WORK_SOURCE_TRANSPORT_FAILED',
          'WORK_CATEGORY_PARENT_REQUIRED',
          'WORK_CATEGORY_SCOPE_NOT_VERIFIED',
          'WORK_SUBCATEGORY_SCOPE_NOT_VERIFIED',
          'WORK_ASSIGNEE_SCOPE_NOT_VERIFIED',
          'ASSIGNMENT_PARENT_SCOPE_NOT_VERIFIED',
          'MCP_ACTOR_MISMATCH',
          'MCP_ARGUMENTS_INVALID',
          'WORK_ORDER_INVALID_INPUT',
        ].includes(error.code)
      )
        throw error;
      throw new WorkOrderError(
        'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
        undefined,
        error instanceof FoundationError ? error.code : 'MCP_RESPONSE_INVALID',
      );
    }
    let result: ReturnType<typeof verifiedResult>;
    try {
      result = verifiedResult(response, groupId, tool);
    } catch {
      throw new WorkOrderError('WORK_ORDER_WRITE_OUTCOME_UNKNOWN');
    }
    const mutation = parseWorkOrderMutation(
      result.result.content.map((part) => part.text),
      expectedId,
    );
    const workOrderId = mutation.workOrderId ?? expectedId;
    if (workOrderId === undefined) {
      return {
        ...mutation,
        snapshotRefreshed: false,
        snapshotRefreshError: 'WORK_ORDER_ID_NOT_RETURNED',
      };
    }
    if (!this.refreshSnapshot) {
      return {
        ...mutation,
        workOrderId,
        snapshotRefreshed: false,
        snapshotRefreshError: 'WORK_ORDER_SNAPSHOT_REFRESH_UNAVAILABLE',
      };
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        if (await this.refreshSnapshot(owner, groupId, workOrderId)) {
          return { ...mutation, workOrderId, snapshotRefreshed: true };
        }
      } catch {
        // Retry the idempotent exact read once; never repeat the confirmed PMS mutation.
      }
    }
    return {
      ...mutation,
      workOrderId,
      snapshotRefreshed: false,
      snapshotRefreshError: 'WORK_ORDER_SNAPSHOT_REFRESH_FAILED',
    };
  }
}
