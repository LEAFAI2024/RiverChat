import { z } from 'zod';
import type { TConversation } from './schemas';
import type { TModelSpec } from './models';
import { leafPrivateEmailSourceDetail } from './api-endpoints';
import { Time } from './config';
import request from './request';

/** Client routing eligibility only. The server must independently authorize the private turn. */
export function isPrivateEmailOpenAISelection(
  provider: string | undefined,
  modelSpecs: { enforce?: boolean; list?: TModelSpec[] } | undefined,
  selection: Pick<TConversation, 'endpoint' | 'model' | 'spec'> | null | undefined,
): boolean {
  if (provider !== 'leaf' || modelSpecs?.enforce !== true || modelSpecs.list?.length !== 1) {
    return false;
  }
  const spec = modelSpecs.list[0];
  return (
    spec.name === 'leaf-assistant' &&
    spec.preset.endpoint === 'openAI' &&
    spec.preset.agent_id === undefined &&
    typeof spec.preset.model === 'string' &&
    spec.preset.model.length > 0 &&
    selection?.endpoint === 'openAI' &&
    selection.spec === spec.name &&
    selection.model === spec.preset.model
  );
}

export type PrivateEmailSourceDetailRequest = { handle: string };
export type PrivateEmailSourceDetailResponse = {
  data: {
    message: {
      uid: string;
      subject: string;
      from: string;
      to: string;
      cc: string;
      date: string;
      size: number | null;
      flags: string[];
    };
    body: string;
    bodyTruncated: boolean;
    bodyUnavailable: boolean;
    attachments: { filename: string; mimeType: string; size: number | null }[];
    attachmentsTruncated: boolean;
  };
  source: { sourceId: string; sourceRevision: string };
};

export const privateEmailSourceDetailResponseSchema: z.ZodType<PrivateEmailSourceDetailResponse> =
  z.strictObject({
    data: z.strictObject({
      message: z.strictObject({
        uid: z.string(),
        subject: z.string(),
        from: z.string(),
        to: z.string(),
        cc: z.string(),
        date: z.string(),
        size: z.number().int().nonnegative().nullable(),
        flags: z.array(z.string()),
      }),
      body: z.string(),
      bodyTruncated: z.boolean(),
      bodyUnavailable: z.boolean(),
      attachments: z.array(
        z.strictObject({
          filename: z.string(),
          mimeType: z.string(),
          size: z.number().int().nonnegative().nullable(),
        }),
      ),
      attachmentsTruncated: z.boolean(),
    }),
    source: z.strictObject({ sourceId: z.string(), sourceRevision: z.string() }),
  });

/** Uses an authenticated, signed reference; callers must render the returned body as text. */
export async function getPrivateEmailSourceDetail(
  input: PrivateEmailSourceDetailRequest,
  mailboxId: string,
  signal?: AbortSignal,
): Promise<PrivateEmailSourceDetailResponse> {
  const response: unknown = await request.post(leafPrivateEmailSourceDetail(), input, {
    signal,
    timeout: Time.THIRTY_SECONDS,
    headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId },
  });
  const parsed = privateEmailSourceDetailResponseSchema.safeParse(response);
  if (!parsed.success) throw new Error('EMAIL_RESPONSE_INVALID');
  return parsed.data;
}

export type PrivateEmailMailboxSummary = {
  id: string;
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  active: true;
  revision: number;
};

export type PrivateEmailMailboxListResponse = { mailboxes: PrivateEmailMailboxSummary[] };
export type PrivateEmailStatusResponse = { configured: boolean };
export type PrivateEmailConnectRequest = {
  emailAddress: string;
  password: string;
  authUsername?: string;
};
export type PrivateEmailConnectResponse = { id: string };
export type PrivateEmailSignInTicketRequest = { mailboxId: string };
export type PrivateEmailSignInTicketResponse = { ticket: string; expiresInSeconds: 60 };
