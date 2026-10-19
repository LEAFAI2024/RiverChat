import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { FoundationError } from '../foundation/types';

const querySchema = z
  .object({
    groupId: z.string().regex(/^[1-9][0-9]*$/),
    sources: z
      .array(z.enum(['tasks', 'work_orders']))
      .min(1)
      .max(2)
      .refine((items) => new Set(items).size === items.length),
    sql: z.string().trim().min(1).max(4000),
    refresh: z
      .boolean()
      .optional()
      .describe(
        'Set true only for an explicit request for current/latest data or a count through the present (such as today or the current month). This attempts a full Group sync before the local query. Omit for ordinary or historical queries.',
      ),
  })
  .strict();

export type LeafWorkSqlInput = z.infer<typeof querySchema>;
export type LeafWorkToolPort = (input: LeafWorkSqlInput) => Promise<unknown>;
export function createLeafWorkAssistantTools(invoke: LeafWorkToolPort) {
  return [
    tool(
      async (input) => {
        try {
          const result = await invoke(querySchema.parse(input));
          if (result == null)
            return JSON.stringify({ success: false, code: 'WORK_SQL_EMPTY_RESULT' });
          return JSON.stringify({ success: true, data: result });
        } catch (error) {
          return JSON.stringify({
            success: false,
            code: error instanceof FoundationError ? error.code : 'WORK_SQL_UNAVAILABLE',
          });
        }
      },
      {
        name: 'leaf_query_local_work_sql',
        description:
          'Run read-only SQLite SELECT SQL on a one-request snapshot of authorized locally stored LEAF work records. Request sources tasks and/or work_orders. The tasks source includes subtasks(id,task_id,work_order_id,group_id,status,source_json). Tasks and work_orders have id,group_id,house_id,subtask_id,entry_date,title,status,source_read_at,source_json; work_orders also has assignment_complete (1=verified source assignee list, 0=not captured). For selectable chat references in detail/list queries, SELECT the actual record ID AS leaf_ref_id and a literal leaf_ref_kind of task, subtask, or work_order; for a subtask also SELECT its task_id AS leaf_ref_task_id. The server verifies each ID against the authorized snapshot before offering a selection. Do not add reference columns to aggregate-only rows. With the separate PMS ASSIGN_USER read right, work_orders also exposes work_order_assignees(work_order_id,group_id,name,is_current_user); without that right this table is unavailable. The server computes is_current_user from its authenticated LEAF session, never from chat text or tool arguments; query WHERE is_current_user=1 to answer "mine" and COUNT(DISTINCT work_order_id) for a count. Never ask the user for their own ID or name to resolve "mine"; if the server cannot verify the session identity, say it cannot be verified and do not use a supplied, guessed, or cached identity. The assignment source name is not proof of the logged-in user display name; do not claim a verified self name without trusted session data. A coworker name is only a search condition, never the authenticated principal. Query coworkers by name within the authorized Group; do not infer identity when names are ambiguous. Missing assignment capture is unknown, not zero. Source zero IDs become NULL because they are not links. Join tasks to subtasks by task_id, then work_orders by BOTH work_orders.id=subtasks.work_order_id AND work_orders.subtask_id=subtasks.id when both source links exist. The result includes workOrderSubtaskLinks when both sources are authorized; unmatched links are not verified relationships. Use positive house_id to compare records for a known House ID. This snapshot does not include a House directory, Unit labels or contacts. Source fields vary: inspect JSON with json_extract/json_each or search source_json with LIKE. Use SQL for detail, counts, joins and percentages. Maximum 100 result rows; check truncated and sourceCompleteness before claiming complete totals. No live PMS call and no writes.',
        schema: querySchema,
      },
    ),
  ];
}
