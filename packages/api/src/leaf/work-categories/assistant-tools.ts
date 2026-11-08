import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { WorkCategorySearchInput, WorkCategorySearchResult } from './catalog';
import { FoundationError } from '../foundation/types';

const searchSchema = z
  .object({
    groupId: z.string().regex(/^[1-9]\d*$/),
    query: z.string().trim().min(2).max(256).optional(),
    cursor: z.string().min(1).max(4096).optional(),
    pageSize: z.number().int().min(1).max(50).optional(),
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
          const output = JSON.stringify({ success: true, data: result });
          if (output.length <= maxResultChars) return output;
          const pageSize = typeof input.pageSize === 'number' ? input.pageSize : 25;
          return bounded(
            {
              success: false,
              code: 'WORK_CATEGORY_RESULT_TOO_LARGE',
              retryWithPageSize: Math.max(1, Math.floor(pageSize / 2)),
            },
            maxResultChars,
          );
        } catch (error) {
          return bounded({ success: false, code: errorCode(error) }, maxResultChars);
        }
      },
      {
        name: 'leaf_search_work_categories',
        description:
          'Read the verified local PostgreSQL mirror of PMS Work Order main categories and subcategories for the current authorized Group. sourceGroupId 0 means the PMS marks that category as shared/global; the requested Group ID means it is Group-scoped. Do not treat the mirror Group as the source scope. Omit query to list all categories; optionally provide a name query of at least two characters. Results are paged (25 by default, up to 50); call again with nextCursor until it is absent to read the full result set. Cursors are bound to the Group, query, and source snapshot; refresh changes invalidate old cursors. Each page returns source read time, hash, and API revision. A stale result includes the refresh error code; never present stale data as current. If a page exceeds the response budget, retry with the returned smaller page size. This read-only lookup does not modify PMS records. SOP/APP-A mapping is not included.',
        schema: searchSchema,
      },
    ),
  ];
}
