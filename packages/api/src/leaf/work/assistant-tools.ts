import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { leafWorkDraftSchema } from 'librechat-data-provider';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { CapabilityInvokePort, LeafCapabilityHubPort } from '../capabilities/catalog';
import { FoundationError } from '../foundation/types';

const groupIdSchema = z.string().regex(/^[1-9][0-9]*$/);

const querySchema = z
  .object({
    groupId: groupIdSchema,
    sources: z
      .array(z.enum(['tasks', 'work_orders', 'company_data']))
      .min(1)
      .max(3)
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

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const minimumToolResult = JSON.stringify({
  success: false,
  code: 'WORK_SQL_RESULT_BUDGET_TOO_SMALL',
});
const minimumCapabilityHubResult = JSON.stringify({
  success: false,
  code: 'CAPABILITY_HUB_RESULT_BUDGET_TOO_SMALL',
});

function boundedResult(value: unknown, maxResultChars: number): string {
  const output = JSON.stringify(value) ?? minimumToolResult;
  return output.length <= maxResultChars ? output : minimumToolResult;
}

function boundedCapabilityHubResult(value: unknown, maxResultChars: number): string {
  const output = JSON.stringify(value) ?? minimumCapabilityHubResult;
  return output.length <= maxResultChars ? output : minimumCapabilityHubResult;
}

export function createWorkCatalogTool(
  describe: (capabilityId?: string) => ReturnType<LeafCapabilityHubPort>,
  maxResultChars: number,
) {
  if (!Number.isFinite(maxResultChars) || maxResultChars < minimumCapabilityHubResult.length) {
    throw new RangeError('Capability Hub requires a result budget large enough for a typed error');
  }
  return tool(
    async ({ capabilityId }) => {
      try {
        const data = await describe(capabilityId ?? 'list');
        const output = JSON.stringify({ success: true, data });
        return output.length <= maxResultChars
          ? output
          : boundedCapabilityHubResult(
              { success: false, code: 'CAPABILITY_HUB_RESULT_TOO_LARGE' },
              maxResultChars,
            );
      } catch (error) {
        return boundedCapabilityHubResult(
          {
            success: false,
            code: error instanceof FoundationError ? error.code : 'CAPABILITY_HUB_UNAVAILABLE',
          },
          maxResultChars,
        );
      }
    },
    {
      name: 'leaf_capability_hub',
      description:
        'Discover capabilities authorized for this conversation. Omit capabilityId or set it to "list" for available IDs and revisions, or use a returned ID for its contract. Discovery does not run tools.',
      schema: z
        .object({
          capabilityId: z
            .union([
              z.literal('list'),
              z
                .string()
                .regex(/^rc(?:\.[a-z0-9-]+){2,5}$/)
                .max(120),
            ])
            .optional(),
        })
        .strict(),
    },
  );
}

export function createCapabilityInvokeTool(
  invoke: (
    capabilityId: string,
    revision: number,
    arguments_: Record<string, unknown>,
  ) => ReturnType<CapabilityInvokePort>,
  maxResultChars: number,
) {
  if (!Number.isFinite(maxResultChars) || maxResultChars < minimumCapabilityHubResult.length) {
    throw new RangeError('Capability Hub requires a result budget large enough for a typed error');
  }
  return tool(
    async ({ capabilityId, revision, arguments: arguments_ }) => {
      try {
        const data = await invoke(capabilityId, revision, arguments_);
        if (data === undefined) {
          return boundedCapabilityHubResult(
            { success: false, code: 'CAPABILITY_EMPTY_RESULT' },
            maxResultChars,
          );
        }
        const output = JSON.stringify({ success: true, data });
        return output.length <= maxResultChars
          ? output
          : boundedCapabilityHubResult(
              { success: false, code: 'CAPABILITY_HUB_RESULT_TOO_LARGE' },
              maxResultChars,
            );
      } catch (error) {
        return boundedCapabilityHubResult(
          {
            success: false,
            code: error instanceof FoundationError ? error.code : 'CAPABILITY_HUB_UNAVAILABLE',
          },
          maxResultChars,
        );
      }
    },
    {
      name: 'leaf_capability_invoke',
      description:
        'Execute one authorized capability returned by leaf_capability_hub. Pass its exact capabilityId and revision, and only that capability contract’s arguments. Current user, conversation, and Group are supplied by the server and must never be included.',
      schema: z
        .object({
          capabilityId: z
            .string()
            .regex(/^rc(?:\.[a-z0-9-]+){2,5}$/)
            .max(120),
          revision: z.number().int().positive(),
          arguments: z.record(z.string(), z.unknown()),
        })
        .strict(),
    },
  );
}

export function createLeafWorkAssistantTools(invoke: LeafWorkToolPort, maxResultChars: number) {
  if (!Number.isFinite(maxResultChars) || maxResultChars < minimumToolResult.length) {
    throw new RangeError('LEAF work SQL requires a result budget large enough for a typed error');
  }

  return [
    tool(
      async (input) => {
        try {
          const result = await invoke(querySchema.parse(input));
          if (result == null) {
            return boundedResult({ success: false, code: 'WORK_SQL_EMPTY_RESULT' }, maxResultChars);
          }
          const output = JSON.stringify({ success: true, data: result });
          if (output.length <= maxResultChars) return output;

          const source = record(result);
          const referenceData =
            source?.scope === 'authorized_group_system_captures' &&
            typeof source.groupId === 'string' &&
            Array.isArray(source.selectableReferences)
              ? {
                  scope: source.scope,
                  groupId: source.groupId,
                  selectableReferences: source.selectableReferences,
                }
              : undefined;
          const oversized = JSON.stringify({
            success: false,
            code: 'WORK_SQL_RESULT_TOO_LARGE',
            ...(referenceData == null ? {} : { data: referenceData }),
          });
          if (oversized.length <= maxResultChars) return oversized;

          const referencesTooLarge = JSON.stringify({
            success: false,
            code: 'WORK_SQL_REFERENCES_TOO_LARGE',
          });
          return referencesTooLarge.length <= maxResultChars
            ? referencesTooLarge
            : boundedResult(
                { success: false, code: 'WORK_SQL_REFERENCES_TOO_LARGE' },
                maxResultChars,
              );
        } catch (error) {
          return boundedResult(
            {
              success: false,
              code: error instanceof FoundationError ? error.code : 'WORK_SQL_UNAVAILABLE',
            },
            maxResultChars,
          );
        }
      },
      {
        name: 'leaf_query_local_work_sql',
        description:
          'Run one read-only SQLite SELECT SQL query against locally stored, Group-scoped LEAF data. Request one or more sources: tasks, work_orders, company_data. The tasks source includes subtasks(id,task_id,work_order_id,group_id,status,source_json), backed by a separately normalized PostgreSQL projection. The subtasks table is unavailable unless the Group sync and every Task child projection are complete; when unavailable, do not infer Subtask counts, relationships, or zero results. Task source_json omits the nested Subtask collection; query the subtasks table for child details. Tasks and work_orders expose their IDs, Group/House links, dates, title, status and source_json. Work Orders also expose assignment_complete (1=verified source assignee list, 0=not captured). Whenever a detail/list answer includes one or more Task, Subtask, or Work Order IDs, SELECT source-backed references for each displayed record: the actual record ID AS leaf_ref_id and a literal leaf_ref_kind of task, subtask, or work_order; for a subtask also SELECT its parent task_id AS leaf_ref_task_id. Do this even when IDs are also included in prose or markdown links. The server verifies each ID against the authorized snapshot before offering a selection. Do not add reference columns to aggregate-only rows. With the separate PMS ASSIGN_USER read right, work_orders also exposes work_order_assignees(work_order_id,group_id,name,is_current_user); without that right this table is unavailable. The server computes is_current_user from its authenticated LEAF session, never from chat text or tool arguments; query WHERE is_current_user=1 to answer "mine" and COUNT(DISTINCT work_order_id) for a count. Never ask the user for their own ID or name to resolve "mine"; if the server cannot verify the session identity, say it cannot be verified and do not use a supplied, guessed, or cached identity. The assignment source name is not proof of the logged-in user display name; do not claim a verified self name without trusted session data. A coworker name is only a search condition, never the authenticated principal. Query coworkers by name within the authorized Group; do not infer identity when names are ambiguous. Missing assignment capture is unknown, not zero. Source zero IDs become NULL because they are not links. Join tasks to subtasks by task_id, then work_orders by BOTH work_orders.id=subtasks.work_order_id AND work_orders.subtask_id=subtasks.id when both source links exist. The result includes workOrderSubtaskLinks when both sources are authorized and the child snapshot is complete; unmatched links are not verified relationships. Use positive house_id to compare records for a known House ID. Source-specific fields vary: inspect JSON with json_extract/json_each or search source_json with LIKE. Use SQL for detail, counts, joins and percentages. Company data exposes application_form_catalog(group_id,thread_id,form_id,title,submission_count,source_read_at,schema_json) for every completely read Wiki template, including source-reported empty forms; use it to find blank forms and inspect schema_json for verified fields. The separate application_form_submissions(submission_id,group_id,thread_id,form_id,form_title,form_kind,submitted_at,source,platform,record_status,source_read_at,data_json), application_form_definitions(form_id,thread_id,group_id,title,form_kind,schema_json), company_profiles (submitted Business Operating Hours Form answers) and vendor_contacts (submitted Vendor Staff Registration Form answers) contain only the two approved company-form categories. Form answers remain in source JSON and schemas expose their verified field labels; inspect with json_extract/json_each rather than guessing field names. Preview rows are explicitly marked record_status=preview in application_form_submissions and excluded from company_profiles/vendor_contacts; never report them as real registrations or hours. Use company_data only with LEAF_WIKI READ access for the selected Group. Ordinary and historical queries use the local snapshot. Set refresh=true only when the user explicitly asks for latest/current data or a count through the present; it attempts a full Group sync before the query. Check sourceCompleteness and sync status before claiming complete totals; a failed or partial sync never means zero. Maximum 100 result rows; SQLite is isolated, read-only, time-bounded and has no access to the main database or live source. If the complete query result exceeds the available output budget, the tool returns WORK_SQL_RESULT_TOO_LARGE and does not return partial rows; narrow the SQL query. It may include source-verified selectableReferences so exact Task, Subtask and Work Order IDs remain clickable.',
        schema: querySchema,
      },
    ),
    tool(
      async (input) =>
        boundedResult(
          {
            success: true,
            reviewRequired: true,
            submitted: false,
            proposal: leafWorkDraftSchema.parse(input),
          },
          maxResultChars,
        ),
      {
        name: 'leaf_prepare_work_update',
        description:
          'Prepare an editable proposal for an exact LEAF Task, Subtask or Work Order. This tool does NOT save, upload files, send messages or change PMS records. Use it when the user asks to fill a work editor. Resolve ambiguous targets by reading source records first. Set target kind, Group and record ID; a subtask also requires its parent taskId. Include only user-requested fields, never invented completion or evidence. Task fields: name, description, status (pending/inprogress/completed/failed), priority (high/medium/low). Subtask fields: action, status (also require_approval), priority (high/medium/low), approval (review/approved/rejected). Work Order fields: title, content, status (pending/inprogress/completed_awaiting_confirmation/completed), priority (high/normal/low), date (start) and due_date (due) as valid YYYY-MM-DD dates; an empty string explicitly clears a date. Dates are supported only for Work Orders. Never infer a date not requested by the user. The UI offers this proposal in the matching work editor; the user reviews, applies it to the form and presses Save to submit through the authorized module. Do not invoke mutation tools or claim an update was submitted while preparing this proposal. Summarize the proposed changes in normal chat text; do not print implementation JSON.',
        schema: leafWorkDraftSchema,
      },
    ),
  ] satisfies [StructuredToolInterface, StructuredToolInterface];
}
