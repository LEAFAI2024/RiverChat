import { z } from 'zod';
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

export function createOnlyOfficeSession(input: {
  fileId: string;
  conversationId: string;
  mode?: 'view' | 'edit';
}): Promise<OnlyOfficeSessionResponse> {
  return request
    .post(`${apiBaseUrl()}/api/onlyoffice/sessions`, input)
    .then((response) => sessionResponseSchema.parse(response));
}

export function getOnlyOfficeSession(sessionId: string): Promise<OnlyOfficeSessionStatus> {
  return request
    .get(`${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}`)
    .then((response) => sessionStatusSchema.parse(response));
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
