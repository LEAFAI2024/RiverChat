import { z } from 'zod';

export interface WorkOrderRecord {
  id: number;
  groupId: string;
  title: string;
  status: string;
  priority: string;
  createdBy: string;
  entryDate?: string;
  content?: string | null;
  date?: string | null;
  dueDate?: string | null;
  categoryId?: number;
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
  title: z.string().min(1),
  status: z.string().min(1),
  priority: z.string().min(1),
  createdBy: z.string().min(1),
  entryDate: z.string().min(1).optional(),
  content: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  categoryId: z.number().int().nonnegative().safe().optional(),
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

export const workOrderMutationResponseSchema: z.ZodType<WorkOrderMutationResponse> = z.object({
  submitted: z.literal(true),
  sourceMessage: z.string().min(1),
  workOrderId: z.number().int().positive().safe().optional(),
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
