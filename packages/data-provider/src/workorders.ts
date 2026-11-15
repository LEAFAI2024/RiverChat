import { z } from 'zod';

export interface WorkOrderRecord {
  id: number;
  groupId: string;
  ticketNumber?: string | null;
  severity?: string | null;
  source?: string | null;
  title: string;
  status: string;
  priority: string;
  createdBy: string;
  entryDate?: string;
  content?: string | null;
  sourceSubtaskId?: number | null;
  date?: string | null;
  dueDate?: string | null;
  categoryId?: number;
  subcategoryId?: number;
  assetId?: number | null;
  locationId?: number | null;
  scope?: string | null;
  arrivalTime?: string | null;
  deploymentDate?: string | null;
  comment?: string | null;
  summary?: string | null;
  subStatus?: string | null;
  lastUpdatedAt?: string | null;
  statusLastUpdatedAt?: string | null;
  inProgressAt?: string | null;
  inProgressByUserId?: number | null;
  acknowledgedAt?: string | null;
  acknowledgedByUserId?: number | null;
  completedAt?: string | null;
  completedByUserId?: number | null;
  resolvedAt?: string | null;
  resolvedByUserId?: number | null;
}

export interface WorkOrderListResponse {
  groupId: string;
  orders: WorkOrderRecord[];
  sourceReadAt: string;
  completeness: 'source_limited';
  /** Requested limit; PMS may return fewer rows without pagination or a total. */
  limit: number;
  returnedCount?: number;
  total?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  snapshotAt?: string;
}

export interface WorkOrderDetailResponse {
  groupId: string;
  order: WorkOrderRecord;
  sourceReadAt: string;
  completeness?: 'full';
}

/** Same bounded pagination as the existing captured Task search. */
export const workOrderSearchInputSchema = z
  .object({
    query: z.string().trim().max(200).default(''),
    assignment: z.enum(['mine', 'all']).default('mine'),
    status: z.string().trim().max(100).default(''),
    priority: z.string().trim().max(100).default(''),
    direction: z.enum(['ascending', 'descending']).default('descending'),
    limit: z.number().int().min(1).max(50).default(25),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    snapshotToken: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

export type WorkOrderSearchInput = z.input<typeof workOrderSearchInputSchema>;

export interface WorkOrderSearchResponse {
  groupId: string;
  query: string;
  assignment: 'mine' | 'all';
  status: string;
  priority: string;
  direction: 'ascending' | 'descending';
  assignmentCompleteness: 'complete' | 'not_established';
  scope: 'authorized_group_system_captures';
  completeness: 'captured_work_orders';
  sourceCompleteness: 'complete' | 'not_established';
  syncStatus: {
    lastAttemptStatus: 'running' | 'completed' | 'partial' | 'failed' | null;
    lastAttemptAt: string | null;
    lastCompletedAt: string | null;
  };
  orders: Array<WorkOrderRecord & { kind: 'work_order'; sourceReadAt: string }>;
  /** Total matches in the captured snapshot, not the PMS inventory total. */
  page: { limit: number; offset: number; total: number; hasMore: boolean; snapshotToken: string };
}

export interface WorkOrderUpdateRequest {
  title?: string;
  content?: string | null;
  status?: string;
  priority?: string;
  date?: string | null;
  due_date?: string | null;
}

export interface WorkOrderCreateRequest extends WorkOrderUpdateRequest {
  title: string;
  id_category?: number;
  sub_id_category?: number;
  photo_url?: string | null;
  photo_remark?: string | null;
  photo_name?: string | null;
  photo_mime?: string | null;
}

export interface WorkOrderInput extends WorkOrderUpdateRequest {
  id_category?: number;
  sub_id_category?: number;
  photo_url?: string;
  photo_remark?: string;
}

export interface WorkOrderMutationResponse {
  submitted: true;
  sourceMessage: string;
  workOrderId?: number;
  snapshotRefreshed?: boolean;
  snapshotRefreshError?:
    | 'WORK_ORDER_ID_NOT_RETURNED'
    | 'WORK_ORDER_SNAPSHOT_REFRESH_FAILED'
    | 'WORK_ORDER_SNAPSHOT_REFRESH_UNAVAILABLE';
}

export interface WorkOrderSubcategoryOption {
  id: number;
  mainCategoryId: number;
  groupId: string;
  name: string;
}

export interface WorkOrderCategoryOption {
  id: number;
  groupId: string;
  name: string;
  subcategories: WorkOrderSubcategoryOption[];
}

export interface WorkOrderUserOption {
  id: number;
  name: string;
  email?: string | null;
  roles: Array<{ id: number; name: string }>;
}

export interface WorkOrderCategoriesResponse {
  groupId: string;
  sourceReadAt: string;
  categories: WorkOrderCategoryOption[];
}

export interface WorkOrderUsersResponse {
  groupId: string;
  sourceReadAt: string;
  users: WorkOrderUserOption[];
  completeness: 'source_limited';
  limit: 200;
}

/** Unmapped source rows: nonempty assignment field semantics are not yet verified. */
export type WorkOrderSourceValue =
  | string
  | number
  | boolean
  | null
  | WorkOrderSourceValue[]
  | { [key: string]: WorkOrderSourceValue };
export type WorkOrderAssignee = { [key: string]: WorkOrderSourceValue };

export interface WorkOrderAssigneesResponse {
  groupId: string;
  workOrderId: number;
  sourceReadAt: string;
  assignees: WorkOrderAssignee[];
}

export interface WorkOrderAssignRequest {
  user_ids: number[];
  mode: 'replace' | 'append';
}

export interface WorkOrderErrorResponse {
  success: false;
  error_code: string;
  write_allowed: false;
  writeOutcome?: 'unknown';
  retryAllowed?: false;
  sourceMessage?: string;
  sourceErrorCode?: string;
}

export const workOrderRecordSchema: z.ZodType<WorkOrderRecord> = z.object({
  id: z.number().int().positive().safe(),
  groupId: z.string().regex(/^[1-9]\d*$/),
  ticketNumber: z.string().nullable().optional(),
  severity: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  title: z.string().min(1),
  status: z.string().min(1),
  priority: z.string().min(1),
  createdBy: z.string().min(1),
  entryDate: z.string().min(1).optional(),
  content: z.string().nullable().optional(),
  sourceSubtaskId: z.number().int().nonnegative().safe().nullable().optional(),
  date: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  categoryId: z.number().int().nonnegative().safe().optional(),
  subcategoryId: z.number().int().nonnegative().safe().optional(),
  assetId: z.number().int().nonnegative().safe().nullable().optional(),
  locationId: z.number().int().nonnegative().safe().nullable().optional(),
  scope: z.string().nullable().optional(),
  arrivalTime: z.string().nullable().optional(),
  deploymentDate: z.string().nullable().optional(),
  comment: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  subStatus: z.string().nullable().optional(),
  lastUpdatedAt: z.string().nullable().optional(),
  statusLastUpdatedAt: z.string().nullable().optional(),
  inProgressAt: z.string().nullable().optional(),
  inProgressByUserId: z.number().int().nonnegative().safe().nullable().optional(),
  acknowledgedAt: z.string().nullable().optional(),
  acknowledgedByUserId: z.number().int().nonnegative().safe().nullable().optional(),
  completedAt: z.string().nullable().optional(),
  completedByUserId: z.number().int().nonnegative().safe().nullable().optional(),
  resolvedAt: z.string().nullable().optional(),
  resolvedByUserId: z.number().int().nonnegative().safe().nullable().optional(),
});

export const workOrderListResponseSchema: z.ZodType<WorkOrderListResponse> = z.object({
  groupId: z.string().regex(/^[1-9]\d*$/),
  orders: z.array(workOrderRecordSchema),
  sourceReadAt: z.string().datetime(),
  completeness: z.literal('source_limited'),
  limit: z.number().int().positive(),
  returnedCount: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().safe().optional(),
  hasMore: z.boolean().optional(),
  nextCursor: z.string().nullable().optional(),
  snapshotAt: z.string().min(1).optional(),
});

export const workOrderDetailResponseSchema: z.ZodType<WorkOrderDetailResponse> = z.object({
  groupId: z.string().regex(/^[1-9]\d*$/),
  order: workOrderRecordSchema,
  sourceReadAt: z.string().datetime(),
  completeness: z.literal('full').optional(),
});

export const workOrderSearchResponseSchema: z.ZodType<WorkOrderSearchResponse> = z.object({
  groupId: z.string().regex(/^[1-9]\d*$/),
  query: z.string().max(200),
  assignment: z.enum(['mine', 'all']),
  status: z.string().max(100),
  priority: z.string().max(100),
  direction: z.enum(['ascending', 'descending']),
  assignmentCompleteness: z.enum(['complete', 'not_established']),
  scope: z.literal('authorized_group_system_captures'),
  completeness: z.literal('captured_work_orders'),
  sourceCompleteness: z.enum(['complete', 'not_established']),
  syncStatus: z.object({
    lastAttemptStatus: z.enum(['running', 'completed', 'partial', 'failed']).nullable(),
    lastAttemptAt: z.string().datetime().nullable(),
    lastCompletedAt: z.string().datetime().nullable(),
  }),
  orders: z
    .array(
      workOrderRecordSchema.and(
        z.object({ kind: z.literal('work_order'), sourceReadAt: z.string().datetime() }),
      ),
    )
    .max(50),
  page: z.object({
    limit: z.number().int().min(1).max(50),
    offset: z.number().int().nonnegative(),
    total: z.number().int().nonnegative().safe(),
    hasMore: z.boolean(),
    snapshotToken: z.string().regex(/^[a-f0-9]{64}$/),
  }),
});

export const workOrderMutationResponseSchema: z.ZodType<WorkOrderMutationResponse> = z.object({
  submitted: z.literal(true),
  sourceMessage: z.string().min(1),
  workOrderId: z.number().int().positive().safe().optional(),
  snapshotRefreshed: z.boolean().optional(),
  snapshotRefreshError: z
    .enum([
      'WORK_ORDER_ID_NOT_RETURNED',
      'WORK_ORDER_SNAPSHOT_REFRESH_FAILED',
      'WORK_ORDER_SNAPSHOT_REFRESH_UNAVAILABLE',
    ])
    .optional(),
});

export const workOrderCategoryOptionSchema: z.ZodType<WorkOrderCategoryOption> = z.object({
  id: z.number().int().positive().safe(),
  groupId: z.string().regex(/^(0|[1-9]\d*)$/),
  name: z.string().min(1),
  subcategories: z.array(
    z.object({
      id: z.number().int().positive().safe(),
      mainCategoryId: z.number().int().positive().safe(),
      groupId: z.string().regex(/^(0|[1-9]\d*)$/),
      name: z.string().min(1),
    }),
  ),
});

export const workOrderUserOptionSchema: z.ZodType<WorkOrderUserOption> = z.object({
  id: z.number().int().positive().safe(),
  name: z.string().min(1),
  email: z.string().nullable().optional(),
  roles: z.array(z.object({ id: z.number().int().positive().safe(), name: z.string().min(1) })),
});

export const workOrderCategoriesResponseSchema: z.ZodType<WorkOrderCategoriesResponse> = z.object({
  groupId: z.string().regex(/^[1-9]\d*$/),
  sourceReadAt: z.string().datetime(),
  categories: z.array(workOrderCategoryOptionSchema),
});

export const workOrderUsersResponseSchema: z.ZodType<WorkOrderUsersResponse> = z.object({
  groupId: z.string().regex(/^[1-9]\d*$/),
  sourceReadAt: z.string().datetime(),
  users: z.array(workOrderUserOptionSchema).max(200),
  completeness: z.literal('source_limited'),
  limit: z.literal(200),
});

export const workOrderSourceValueSchema: z.ZodType<WorkOrderSourceValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(workOrderSourceValueSchema),
    z.record(workOrderSourceValueSchema),
  ]),
);

export const workOrderAssigneesResponseSchema: z.ZodType<WorkOrderAssigneesResponse> = z.object({
  groupId: z.string().regex(/^[1-9]\d*$/),
  workOrderId: z.number().int().positive().safe(),
  sourceReadAt: z.string().datetime(),
  assignees: z.array(z.record(workOrderSourceValueSchema)),
});

export const workOrderAssignRequestSchema: z.ZodType<WorkOrderAssignRequest> = z
  .object({
    user_ids: z
      .array(z.number().int().positive().safe())
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length),
    mode: z.enum(['replace', 'append']),
  })
  .strict();
