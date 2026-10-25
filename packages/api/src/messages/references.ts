import { z } from 'zod';
import { parseWorkReferenceResult } from 'librechat-data-provider';

const positiveId = z.number().int().positive().safe();
const reference = z
  .object({
    kind: z.enum(['task', 'subtask', 'work_order']),
    groupId: z.string().regex(/^[1-9]\d*$/),
    id: positiveId,
    taskId: positiveId.optional(),
    sourceId: z.string().startsWith('system:').max(256),
    label: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
  })
  .refine((item) => item.kind !== 'subtask' || item.taskId !== undefined);
const envelope = z
  .object({
    success: z.boolean(),
    code: z.string().optional(),
    data: z.object({
      scope: z.literal('authorized_group_system_captures'),
      groupId: z.string().regex(/^[1-9]\d*$/),
      selectableReferences: z.array(reference).max(100),
    }),
  })
  .refine((value) => value.success || value.code === 'WORK_SQL_RESULT_TOO_LARGE')
  .refine((value) => Number.isSafeInteger(Number(value.data.groupId)))
  .refine((value) =>
    value.data.selectableReferences.every((item) => item.groupId === value.data.groupId),
  );

/** Preserve source identities separately from clipped rows; never derive links from prose. */
export function workReferenceOutput(name: string | undefined, output: string): string | undefined {
  if (name !== 'leaf_query_local_work_sql') return undefined;
  const parsed = parseWorkReferenceResult(output);
  const result = envelope.safeParse(parsed);
  if (!result.success) return undefined;
  return JSON.stringify(result.data);
}
