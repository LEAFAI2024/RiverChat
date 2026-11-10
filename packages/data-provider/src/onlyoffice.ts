import { apiBaseUrl } from './api-endpoints';
import request from './request';
import { z } from 'zod';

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

export function createOnlyOfficeSession(input: {
  fileId: string;
  conversationId: string;
}): Promise<OnlyOfficeSessionResponse> {
  return request
    .post(`${apiBaseUrl()}/api/onlyoffice/sessions`, input)
    .then((response) => sessionResponseSchema.parse(response));
}

export function getOnlyOfficeSession(sessionId: string): Promise<OnlyOfficeSessionStatus> {
  return request
    .get(
      `${apiBaseUrl()}/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}`,
    )
    .then((response) => sessionStatusSchema.parse(response));
}
