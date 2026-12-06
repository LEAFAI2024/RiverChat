import { z } from 'zod';
import type { TConversation } from './schemas';
import type { TModelSpec } from './models';
import {
  leafPrivateEmailDraftPreview,
  leafPrivateEmailDraftReview,
  leafPrivateEmailManualReview,
  leafPrivateEmailManualSend,
  leafPrivateEmailManualReceipts,
  leafPrivateEmailReviewMode,
  leafPrivateEmailSourceDetail,
  leafPrivateEmailSourceAttachments,
} from './api-endpoints';
import { Time } from './config';
import request from './request';

export const privateEmailReviewModeSchema = z.enum(['risk_policy', 'manual_review']);
export type PrivateEmailReviewMode = z.infer<typeof privateEmailReviewModeSchema>;
const reviewModeResponseSchema = z.strictObject({
  mode: privateEmailReviewModeSchema,
});

export async function getPrivateEmailReviewMode(mailboxId: string) {
  return reviewModeResponseSchema.parse(await request.get(leafPrivateEmailReviewMode(mailboxId)));
}

export async function updatePrivateEmailReviewMode(
  mailboxId: string,
  mode: PrivateEmailReviewMode,
) {
  return reviewModeResponseSchema.parse(
    await request.patch(leafPrivateEmailReviewMode(mailboxId), { mode }),
  );
}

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

export type PrivateEmailSentReference = {
  folder: string;
  uid: string;
  uidValidity: string;
};

const sentImapId = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((id) => Number(id) <= 0xffffffff);

const sentReferenceShape = {
  folder: z
    .string()
    .min(1)
    .max(255)
    .refine((folder) => !/\p{Cc}/u.test(folder)),
  uid: sentImapId,
  uidValidity: sentImapId,
};

export const privateEmailSentReferenceSchema: z.ZodType<PrivateEmailSentReference> =
  z.strictObject(sentReferenceShape);

export type PrivateEmailSentPreview = PrivateEmailSentReference & {
  mailboxId: string;
  mailboxRevision: number;
};

export const privateEmailSentPreviewSchema: z.ZodType<PrivateEmailSentPreview> = z.strictObject({
  ...sentReferenceShape,
  mailboxId: z.string().regex(/^[a-f0-9]{24}$/),
  mailboxRevision: z.number().int().positive().safe(),
});

const sentMarker = 'EMAIL_SENT_REFERENCE ';
const sentFragment = '#sent=';
const sourceFragment = '#source=';

export type PrivateEmailDraftPreview = {
  folder: string;
  mailboxId: string;
  mailboxRevision: number;
  projectId: string | null;
  conversationId: string;
  uid: number;
  uidValidity: number;
};

export const privateEmailDraftPreviewSchema: z.ZodType<PrivateEmailDraftPreview> = z.strictObject({
  folder: z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => !/\p{Cc}/u.test(value)),
  mailboxId: z.string().regex(/^[a-f0-9]{24}$/),
  mailboxRevision: z.number().int().positive().safe(),
  projectId: z.string().min(1).max(256).nullable(),
  conversationId: z.string().min(1).max(256),
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
});

export type PrivateEmailDraftPreviewContent = {
  subject: string;
  to: string;
  cc: string;
  text: string;
  revision: string;
  attachments: { filename: string; contentType: string; size: number }[];
};

export type PrivateEmailDraftEdit = {
  to: string[];
  cc: string[];
  subject: string;
  text: string;
};

export type PrivateEmailDraftReview = {
  sourceRevision: string;
  editedRevision: string;
};

export async function reviewPrivateEmailDraft(input: {
  draft: PrivateEmailDraftPreview;
  revision: string;
  edit: PrivateEmailDraftEdit;
}): Promise<PrivateEmailDraftReview> {
  const response: unknown = await request.post(leafPrivateEmailDraftReview(), input);
  const parsed = z
    .strictObject({
      sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
      editedRevision: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(response);
  if (parsed.sourceRevision !== input.revision) throw new Error('EMAIL_DRAFT_STALE');
  return parsed;
}

export async function prepareManualEmailDraft(input: {
  draft: PrivateEmailDraftPreview;
  revision: string;
  edit: PrivateEmailDraftEdit;
}): Promise<{ ticket: string }> {
  const response: unknown = await request.post(leafPrivateEmailManualReview(), input);
  return z
    .strictObject({
      ticket: z
        .string()
        .min(1)
        .max(512 * 1024),
    })
    .parse(response);
}

export async function sendManualEmailDraft(ticket: string): Promise<{
  status: 'accepted';
  sent?: PrivateEmailSentPreview;
}> {
  const response: unknown = await request.post(leafPrivateEmailManualSend(), {
    ticket,
  });
  return z
    .strictObject({
      status: z.literal('accepted'),
      sent: privateEmailSentPreviewSchema.optional(),
    })
    .parse(response);
}

export async function getManualEmailDraftReceipts(
  draft: PrivateEmailDraftPreview,
): Promise<PrivateEmailSentPreview[]> {
  const response: unknown = await request.post(leafPrivateEmailManualReceipts(), draft);
  return z.strictObject({ sent: z.array(privateEmailSentPreviewSchema).max(100) }).parse(response)
    .sent;
}

export function parsePrivateEmailDraftPreview(
  value: string,
  fromTool = false,
): PrivateEmailDraftPreview | undefined {
  if (value.length > 8192) return;
  try {
    const data = JSON.parse(value);
    if (fromTool && !data?.preview) return;
    const input = fromTool
      ? { ...data.preview, uid: data.uid, uidValidity: data.uidValidity }
      : data;
    const parsed = privateEmailDraftPreviewSchema.safeParse(input);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function getPrivateEmailDraftPreview(
  input: PrivateEmailDraftPreview,
): Promise<PrivateEmailDraftPreviewContent> {
  return request.post(leafPrivateEmailDraftPreview(), input);
}

export function formatPrivateEmailSentResult(preview: PrivateEmailSentPreview): string {
  return sentMarker + JSON.stringify(privateEmailSentPreviewSchema.parse(preview));
}

export function parsePrivateEmailSentResult(output: string): PrivateEmailSentPreview | undefined {
  const lines = output.split('\n');
  if (!['EMAIL_SEND_ACCEPTED', 'EMAIL_SEND_ACCEPTED_CLEANUP_FAILED'].includes(lines[0])) return;
  const reference = lines.find((line) => line.startsWith(sentMarker));
  if (reference) return parseSentPreview(reference.slice(sentMarker.length));
}

export function privateEmailSentPreviewUrl(preview: PrivateEmailSentPreview): string {
  return '/email' + sentFragment + encodeURIComponent(JSON.stringify(preview));
}

/** Build a direct RiverChat link that reopens the exact authorized source email in Roundcube. */
export function privateEmailSourcePreviewUrl(preview: PrivateEmailSentPreview): string {
  return (
    '/email' +
    sourceFragment +
    encodeURIComponent(JSON.stringify(privateEmailSentPreviewSchema.parse(preview)))
  );
}

export function readPrivateEmailSourcePreview(hash: string): PrivateEmailSentPreview | undefined {
  if (!hash.startsWith(sourceFragment) || hash.length > 4096) return;
  try {
    return parseSentPreview(decodeURIComponent(hash.slice(sourceFragment.length)));
  } catch {
    return undefined;
  }
}

export function readPrivateEmailSentPreview(hash: string): PrivateEmailSentPreview | undefined {
  if (!hash.startsWith(sentFragment) || hash.length > 4096) return;
  try {
    return parseSentPreview(decodeURIComponent(hash.slice(sentFragment.length)));
  } catch {
    return undefined;
  }
}

function parseSentPreview(value: string): PrivateEmailSentPreview | undefined {
  if (value.length > 1024) return;
  try {
    const parsed = privateEmailSentPreviewSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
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
    attachments: { partId?: string; filename: string; mimeType: string; size: number | null }[];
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
          partId: z.string().min(1).max(64).optional(),
          filename: z.string(),
          mimeType: z.string(),
          size: z.number().int().nonnegative().nullable(),
        }),
      ),
      attachmentsTruncated: z.boolean(),
    }),
    source: z.strictObject({
      sourceId: z.string(),
      sourceRevision: z.string(),
    }),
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

const privateEmailSourceAttachmentResponse = z.strictObject({
  data: z.strictObject({
    partId: z.string().min(1).max(64),
    filename: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(127),
    size: z.number().int().nonnegative().max(512_000),
    contentBase64: z.string().min(1).max(700_000),
  }),
});

export async function getPrivateEmailSourceAttachment(
  input: { handle: string; partId: string },
  mailboxId: string,
  signal?: AbortSignal,
) {
  const response: unknown = await request.post(leafPrivateEmailSourceAttachments(), input, {
    signal,
    timeout: Time.THIRTY_SECONDS,
    headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId },
  });
  return privateEmailSourceAttachmentResponse.parse(response).data;
}

export type PrivateEmailMailboxSummary = {
  id: string;
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  active: true;
  revision: number;
};

export type PrivateEmailMailboxListResponse = {
  mailboxes: PrivateEmailMailboxSummary[];
};
export type PrivateEmailStatusResponse = { configured: boolean };
export type PrivateEmailConnectRequest = {
  emailAddress: string;
  password: string;
  authUsername?: string;
};
export type PrivateEmailConnectResponse = { id: string };
export type PrivateEmailSignInTicketRequest = { mailboxId: string };
export type PrivateEmailSignInTicketResponse = {
  ticket: string;
  expiresInSeconds: 60;
};
