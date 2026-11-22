import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { FilexOperationOutcome } from './operations';
import { FoundationError } from '../foundation/types';
import { FilexAccessError } from '../filex';
import { isSafeFilexPath } from './path';
import { filexOpenUrl } from './links';

const path = z.string().refine(isSafeFilexPath);
const scope = { groupId: z.string().regex(/^[1-9]\d{0,15}$/) };
const transfer = z.object({ ...scope, path: path.refine(Boolean), target: path }).strict();
const deletion = z.object({ ...scope, path: path.refine(Boolean) }).strict();
const folder = z
  .object({
    ...scope,
    path: path.default(''),
    name: path.refine((name) => !!name && name.length <= 255 && !name.includes('/')),
  })
  .strict();
const file = z
  .object({
    ...scope,
    path: path.default(''),
    name: path.refine((name) => !!name && name.length <= 255 && !name.includes('/')),
    contentBase64: z
      .string()
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  })
  .strict();
const status = z.object({ ...scope, operationId: z.number().int().positive().safe() }).strict();
export type FilexActionOperation = 'copy' | 'move' | 'delete' | 'newfolder' | 'create' | 'status';
export interface FilexActionInput {
  groupId: string;
  path?: string;
  target?: string;
  name?: string;
  contentBase64?: string;
  operationId?: number;
}
export type FilexActionPort = (
  operation: FilexActionOperation,
  input: FilexActionInput,
) => Promise<FilexOperationOutcome>;

const definitions = [
  {
    operation: 'copy',
    name: 'leaf_filex_copy',
    id: 'rc.filex.documents.copy',
    description:
      'Copy one verified file or folder within the current authorized project. path is the exact source relative path; target is an existing destination folder (empty string means assigned root). Resolve ambiguity by listing first. Requires the configured human tool approval and FileX permission. Never overwrite. Pending is not completed: poll leaf_filex_operation_status; do not repeat the write after timeout or an unconfirmed result.',
  },
  {
    operation: 'move',
    name: 'leaf_filex_move',
    id: 'rc.filex.documents.move',
    description:
      'Move one exact file or folder to an existing destination folder in the current authorized project. path and target are relative; target empty means assigned root. Requires human tool approval and FileX permission. Never overwrite or move the root. Resolve source and destination first. On an unknown outcome inspect both locations; never automatically repeat the write.',
  },
  {
    operation: 'delete',
    name: 'leaf_filex_delete',
    id: 'rc.filex.documents.delete',
    description:
      'Move one exact file or folder inside the authorized project to FileX Trash, where it can be restored. path is relative to the assigned root and must name one existing item; the project root cannot be deleted. Requires explicit human tool approval and FileX files.delete permission. Never claim deletion until the operation status says done; on timeout or unknown status do not repeat the write.',
  },
  {
    operation: 'newfolder',
    name: 'leaf_filex_create_folder',
    id: 'rc.filex.folders.create',
    description:
      'Create a folder with the user-requested exact name under path (empty means assigned root) in the current authorized project. Requires human tool approval and FileX permission. Never overwrite or invent names. On an unconfirmed result inspect the parent before any retry.',
  },
  {
    operation: 'create',
    name: 'leaf_filex_create_file',
    id: 'rc.filex.documents.create',
    description:
      'Create one new file in an existing folder in the current authorized FileX project when the user requests it. path is the destination folder relative to the assigned root (empty means root); name is a single filename with its extension; contentBase64 is the complete file bytes encoded as standard base64. Supports any format accepted by FileX, including valid Office files supplied as bytes. Requires FileX files.create permission. Never overwrites. Verify success from the returned SHA-256 and openUrl; after an unconfirmed result inspect the folder before retrying.',
  },
  {
    operation: 'status',
    name: 'leaf_filex_operation_status',
    id: 'rc.filex.operations.status',
    description:
      'Read status of a copy, move, or delete operation ID returned to this same user and project. Pending is not completed; done confirms the provider job and the destination entry or that the deleted item left its source folder. Tracking is process-local and expires; operation-not-found never means the write was undone or failed. Do not repeat a write to recover status.',
  },
] as const;

function schemaFor(operation: FilexActionOperation) {
  switch (operation) {
    case 'copy':
    case 'move':
      return transfer;
    case 'delete':
      return deletion;
    case 'newfolder':
      return folder;
    case 'create':
      return file;
    case 'status':
      return status;
  }
}

export const filexActionCapabilities: ReadonlyArray<{
  id: string;
  tool: string;
  operation: FilexActionOperation;
  source: string;
  mutation: boolean;
}> = definitions.map((item) => ({
  id: item.id,
  tool: item.name,
  operation: item.operation,
  source:
    item.operation === 'create'
      ? 'filex:v0.59.0:/api/files/manager?action=allowed,index,upload,preview'
      : 'filex:v0.59.0:/api/files/manager,/api/files/copy,/api/files/move,/api/files/delete,/api/files/ops',
  mutation: item.operation !== 'status',
}));

export function createFilexActionTools(
  invoke: FilexActionPort,
  maxResultChars: number,
): StructuredToolInterface[] {
  if (!Number.isSafeInteger(maxResultChars) || maxResultChars < 256)
    throw new RangeError('FILEX_RESULT_BUDGET_INVALID');
  return definitions.map(({ operation, name, description }) =>
    tool(
      async (input) => {
        try {
          const result = await invoke(operation, input);
          if (result.status === 'error')
            return JSON.stringify({ success: false, code: result.code });
          const data =
            result.status === 'done' && result.verification === 'directory_entry'
              ? {
                  ...result,
                  openUrl: filexOpenUrl(
                    input.groupId,
                    result.resourceId,
                    result.path,
                    result.path.split('/').slice(-1)[0],
                    result.type === 'dir',
                  ),
                }
              : result;
          const output = JSON.stringify({ success: true, data });
          if (output.length > maxResultChars)
            return JSON.stringify({ success: false, code: 'FILEX_RESULT_TOO_LARGE' });
          return output;
        } catch (error) {
          return JSON.stringify({
            success: false,
            code:
              error instanceof FilexAccessError || error instanceof FoundationError
                ? error.code
                : 'FILEX_UNAVAILABLE',
          });
        }
      },
      {
        name,
        description,
        schema: schemaFor(operation),
      },
    ),
  );
}
