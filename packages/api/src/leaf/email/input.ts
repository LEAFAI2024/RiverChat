import { z } from 'zod';

export const safeText = (maxBytes: number): z.ZodType<string> =>
  z
    .string()
    .min(1)
    .max(maxBytes)
    .refine(
      (value) =>
        value.trim().length > 0 &&
        Buffer.byteLength(value, 'utf8') <= maxBytes &&
        [...value].every((char) => {
          const code = char.codePointAt(0);
          return code !== undefined && code >= 32 && code !== 127;
        }),
      'Invalid text',
    );

export type PrivateEmailToolInput = {
  operation: 'folders' | 'list' | 'search' | 'read' | 'read_many';
  folder?: string;
  query?: string;
  since?: string;
  before?: string;
  uid?: string;
  uids?: string[];
  bodyMaxBytes?: number;
  uidValidity?: string;
  includeSourceIdentity?: true;
};

export const imapIdentity: z.ZodType<string> = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .refine((value) => Number(value) <= 0xffffffff);

/** Calendar dates for IMAP SINCE (inclusive) and BEFORE (exclusive). */
export const emailSearchDate: z.ZodType<string> = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });

export const privateEmailReadSchema: z.ZodType<PrivateEmailToolInput> = z
  .object({
    operation: z.enum(['folders', 'list', 'search', 'read', 'read_many']),
    folder: safeText(255).optional(),
    query: safeText(256).optional(),
    since: emailSearchDate.optional(),
    before: emailSearchDate.optional(),
    includeSourceIdentity: z.literal(true).optional(),
    uid: imapIdentity.optional(),
    // Bound batch excerpts so a multi-message tool result stays compact.
    uids: z.array(imapIdentity).min(1).max(10).optional(),
    bodyMaxBytes: z.number().int().min(1).max(1024).optional(),
    uidValidity: imapIdentity.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const valid =
      (value.operation === 'folders' && !value.folder && !value.query && !value.uid) ||
      (value.operation === 'list' && value.folder && !value.query && !value.uid) ||
      (value.operation === 'search' &&
        value.folder &&
        (value.query || value.since || value.before) &&
        !value.uid) ||
      (value.operation === 'read' && value.folder && value.uid && !value.query) ||
      (value.operation === 'read_many' &&
        value.folder &&
        value.uids &&
        value.uidValidity &&
        !value.uid &&
        !value.query);
    if (
      !valid ||
      (value.includeSourceIdentity && value.operation !== 'search') ||
      ((value.since || value.before) && value.operation !== 'search') ||
      ((value.uids || value.bodyMaxBytes !== undefined) && value.operation !== 'read_many') ||
      (value.uidValidity !== undefined && !['read', 'read_many'].includes(value.operation)) ||
      (value.uids && new Set(value.uids).size !== value.uids.length) ||
      (value.since && value.before && value.since >= value.before)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid email operation arguments' });
  });

type SourceSelection = { folder: string; uid: string; uidValidity: string };
const sourceSelectionFields = {
  folder: safeText(255),
  uid: imapIdentity,
  uidValidity: imapIdentity,
};
export const privateEmailSourceSelection: z.ZodType<SourceSelection> =
  z.strictObject(sourceSelectionFields);
export const privateEmailSourceDetailRequest: z.ZodType<{ handle: string }> = z.strictObject({
  handle: z.string().min(1).max(4096),
});

export type PrivateEmailProviderInput =
  | PrivateEmailToolInput
  | (SourceSelection & {
      operation: 'source';
    });
export const privateEmailProviderInput: z.ZodType<PrivateEmailProviderInput> = z.union([
  privateEmailReadSchema,
  z.strictObject({ ...sourceSelectionFields, operation: z.literal('source') }),
]);

const header = z
  .object({
    uid: imapIdentity,
    subject: z.string(),
    from: z.string(),
    to: z.string(),
    cc: z.string(),
    date: z.string(),
    size: z.number().int().nonnegative().nullable(),
    flags: z.array(z.string()),
  })
  .strict();

const messageBody = z.strictObject({
  message: header,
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
});

const batchMessageBody = z.strictObject({
  message: z.strictObject({
    uid: imapIdentity,
    subject: z.string().max(256),
    from: z.string().max(256),
    date: z.string().max(128),
  }),
  body: z.string(),
  bodyTruncated: z.boolean(),
  bodyUnavailable: z.boolean(),
  attachmentsOmitted: z.literal(true),
});

type SourceResponse = {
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
  uidValidity: string;
  messageId?: string;
};
export const privateEmailSourceResponse: z.ZodType<SourceResponse> = messageBody.extend({
  uidValidity: imapIdentity,
  messageId: z
    .string()
    .max(254)
    .regex(/^<[A-Za-z0-9.!#$%&'*+\-/=?^_`{|}~]+@[A-Za-z0-9.-]+>$/)
    .optional(),
});

export const privateEmailResponses: Record<PrivateEmailToolInput['operation'], z.ZodType> = {
  folders: z.object({ folders: z.array(z.string()) }).strict(),
  list: z
    .object({
      messages: z.array(header),
      page: z.number().int().positive(),
      limit: z.number().int().positive(),
    })
    .strict(),
  search: z
    .object({
      messages: z.array(header),
      truncated: z.boolean(),
      uidValidity: imapIdentity.optional(),
    })
    .strict(),
  read: messageBody.extend({ uidValidity: imapIdentity.optional() }),
  read_many: z.strictObject({
    messages: z.array(batchMessageBody).min(1).max(10),
    uidValidity: imapIdentity,
  }),
};
