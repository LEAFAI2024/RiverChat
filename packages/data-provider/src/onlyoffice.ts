import { z } from 'zod';
import axios from 'axios';
import { apiBaseUrl } from './api-endpoints';
import request from './request';

const sessionResponseSchema = z.object({
  sessionId: z.string().min(1),
  documentServerUrl: z.string().url(),
  editorConfig: z.record(z.unknown()),
});
const sessionStatusSchema = z.object({
  state: z.enum(['open', 'saved', 'revoked']),
  resultFileId: z.string().optional(),
  filename: z.string(),
});
const editedCopiesSchema = z.object({
  files: z.array(
    z.object({
      fileId: z.string().min(1),
      filename: z.string(),
      type: z.string(),
      bytes: z.number().nonnegative(),
      updatedAt: z.union([z.string(), z.date()]).optional(),
    }),
  ),
});
const filexOperationSchema = z.object({
  sessionId: z.string().min(1),
  operationId: z.string().uuid(),
  resultFileId: z.string().min(1),
  destinationPath: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  status: z.enum(['pending', 'complete']),
});
const filexOperationStartSchema = z.object({
  operationId: z.string().uuid(),
  destinationPath: z.string().min(1),
  status: z.enum(['pending', 'complete']),
});

export type OnlyOfficeFilexOperation = z.infer<typeof filexOperationSchema>;

export async function getPendingOnlyOfficeFilexSave(
  sessionId: string,
  signal?: AbortSignal,
): Promise<OnlyOfficeFilexOperation | null> {
  const response = await request.getResponse(
    `${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}/filex-save-operations/pending`,
    { signal },
  );
  if (response.status === 204) return null;
  return filexOperationSchema.parse(response.data);
}

export async function acknowledgeOnlyOfficeFilexSave(
  sessionId: string,
  operationId: string,
  signal?: AbortSignal,
): Promise<void> {
  const response = await axios.post(
    `${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}/filex-save-operations/${encodeURIComponent(operationId)}/acknowledge`,
    undefined,
    { signal },
  );
  if (response.status !== 204) throw new Error('ONLYOFFICE_FILEX_SAVE_ACK_UNCONFIRMED');
}

export function beginOnlyOfficeFilexSave(
  sessionId: string,
  input: Omit<OnlyOfficeFilexOperation, 'status' | 'sessionId'>,
  signal?: AbortSignal,
): Promise<z.infer<typeof filexOperationStartSchema>> {
  return request
    .post(
      `${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}/filex-save-operations`,
      input,
      { signal },
    )
    .then((response) => filexOperationStartSchema.parse(response));
}

export interface OnlyOfficeSessionResponse {
  sessionId: string;
  documentServerUrl: string;
  editorConfig: Record<string, unknown>;
}

export interface OnlyOfficeSessionStatus {
  state: 'open' | 'saved' | 'revoked';
  resultFileId?: string;
  filename: string;
}

export type OnlyOfficeEditedCopy = z.infer<typeof editedCopiesSchema>['files'][number];

export type CreateOnlyOfficeSessionInput =
  | { sourceKind: 'attachment'; fileId: string; conversationId: string; mode?: 'view' | 'edit' }
  | {
      sourceKind: 'filex';
      projectId: string;
      path: string;
      resourceId: string;
      conversationId?: string;
      mode?: 'view' | 'edit';
    };

export function createOnlyOfficeSession(
  input: CreateOnlyOfficeSessionInput,
): Promise<OnlyOfficeSessionResponse> {
  return request
    .post(`${apiBaseUrl()}/api/onlyoffice/sessions`, input)
    .then((response) => sessionResponseSchema.parse(response));
}

export function getOnlyOfficeSession(sessionId: string): Promise<OnlyOfficeSessionStatus> {
  return request
    .get(`${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}`)
    .then((response) => sessionStatusSchema.parse(response));
}

export class OnlyOfficeForceSaveNoChangesError extends Error {
  constructor() {
    super('ONLYOFFICE_FORCE_SAVE_NO_CHANGES');
  }
}

export function saveOnlyOfficeSession(
  sessionId: string,
): Promise<{ saved: true; resultFileId: string }> {
  return request
    .post(`${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}/force-save`)
    .then((response) =>
      z
        .object({ saved: z.literal(true), resultFileId: z.string().min(1).max(256) })
        .parse(response),
    )
    .catch((error: unknown) => {
      if (
        axios.isAxiosError<{ error_code?: string }>(error) &&
        error.response?.status === 409 &&
        error.response.data?.error_code === 'ONLYOFFICE_FORCE_SAVE_NO_CHANGES'
      ) {
        throw new OnlyOfficeForceSaveNoChangesError();
      }
      throw error;
    });
}

export function getOnlyOfficeEditedCopies(
  sourceFileId: string,
  conversationId: string,
): Promise<{ files: OnlyOfficeEditedCopy[] }> {
  return request
    .get(`${apiBaseUrl()}/api/onlyoffice/files/${encodeURIComponent(sourceFileId)}/edited-copies`, {
      params: { conversationId },
    })
    .then((response) => editedCopiesSchema.parse(response));
}
