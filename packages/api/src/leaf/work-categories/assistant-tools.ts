import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { WorkCategorySearchInput, WorkCategorySearchResult } from './catalog';
import { FoundationError } from '../foundation/types';

const searchSchema = z
  .object({
    groupId: z.string().regex(/^[1-9]\d*$/),
    query: z.string().trim().min(2).max(256),
  })
  .strict();

export const workCategorySearchCapabilityId = 'rc.pms.category.search';

export type WorkCategorySearchPort = (
  input: WorkCategorySearchInput,
) => Promise<WorkCategorySearchResult>;

function errorCode(error: unknown): string {
  return error instanceof FoundationError ? error.code : 'WORK_CATEGORY_LOOKUP_FAILED';
}

function bounded(value: unknown, maxResultChars: number): string {
  const encoded = JSON.stringify(value);
  if (encoded.length <= maxResultChars) return encoded;
  return JSON.stringify({ success: false, code: 'WORK_CATEGORY_RESULT_TOO_LARGE' });
}

export function createWorkCategoryAssistantTools(
  invoke: WorkCategorySearchPort,
  maxResultChars: number,
): StructuredToolInterface[] {
  if (!Number.isSafeInteger(maxResultChars) || maxResultChars < 128)
    throw new RangeError(
      'Work category tools require a result budget large enough for a typed error',
    );

  return [
    tool(
      async (input) => {
        try {
          const result = await invoke(searchSchema.parse(input));
          return bounded({ success: true, data: result }, maxResultChars);
        } catch (error) {
          return bounded({ success: false, code: errorCode(error) }, maxResultChars);
        }
      },
      {
        name: 'leaf_search_work_categories',
        description:
          'Search the verified local PostgreSQL mirror of PMS Work Order main categories and subcategories for the current authorized Group. Use this before proposing a Task or Work Order classification. Returns every matching non-obsolete entry, not a top-N subset, with exact source names, PMS category IDs, source read time, source hash, and API revision numbers. A stale result explicitly includes the failed refresh code; never present stale data as current. If the complete result exceeds the response budget, the tool returns an explicit error instead of a truncated list. This lookup does not create or modify PMS records. SOP/APP-A mapping is not included.',
        schema: searchSchema,
      },
    ),
  ];
}
