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
  /** Opaque continuation token returned by a prior search page. */
  cursor?: string;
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
    cursor: z.string().min(1).max(2048).optional(),
    uid: imapIdentity.optional(),
    // Reuse the existing provider page cap and per-message body ceiling.
    uids: z.array(imapIdentity).min(1).max(50).optional(),
    bodyMaxBytes: z.number().int().min(1).max(16384).optional(),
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
      (value.cursor && value.operation !== 'search') ||
      ((value.since || value.before) && value.operation !== 'search') ||
      ((value.uids || value.bodyMaxBytes !== undefined || value.uidValidity) &&
        value.operation !== 'read_many') ||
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
export const privateEmailSourceSelection: z.ZodType<
  SourceSelection & { mailboxRevision?: number; revision?: string }
> = z.strictObject({
  ...sourceSelectionFields,
  mailboxRevision: z.number().int().positive().safe().optional(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export const privateEmailSourceDetailRequest: z.ZodType<{ handle: string }> = z.strictObject({
  handle: z.string().min(1).max(4096),
});
export const privateEmailSourceAttachmentRequest: z.ZodType<{
  handle: string;
  partId: string;
}> = z.strictObject({
  handle: z.string().min(1).max(4096),
  partId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^(?:[1-9]\d{0,3}(?:\.[1-9]\d{0,3})*|winmail\.[1-9]\d{0,3})$/),
});
export const privateEmailSourceAttachmentResponse: z.ZodType<{
  uid: string;
  uidValidity: string;
  partId: string;
  filename: string;
  mimeType: string;
  size: number;
  contentBase64: string;
}> = z.strictObject({
  uid: imapIdentity,
  uidValidity: imapIdentity,
  partId: z.string().min(1).max(64),
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(127),
  size: z.number().int().nonnegative(),
  contentBase64: z.string().min(1).max(700_000),
});

export type PrivateEmailProviderInput =
  | PrivateEmailToolInput
  | {
      operation: 'source_attachment';
      folder: string;
      uid: string;
      uidValidity: string;
      partId: string;
    }
  | (SourceSelection & {
      operation: 'source';
    });
export const privateEmailProviderInput: z.ZodType<PrivateEmailProviderInput> = z.union([
  privateEmailReadSchema,
  z.strictObject({
    operation: z.literal('source_attachment'),
    folder: sourceSelectionFields.folder,
    uid: sourceSelectionFields.uid,
    uidValidity: sourceSelectionFields.uidValidity,
    partId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^(?:[1-9]\d{0,3}(?:\.[1-9]\d{0,3})*|winmail\.[1-9]\d{0,3})$/),
  }),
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
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const sourceHeader = header.extend({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  occurredAt: z.string().datetime({ offset: true }),
});

const messageBody = z.strictObject({
  message: header,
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
  attachmentsOmitted: z.boolean().optional(),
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
    revision: string;
    occurredAt: string;
  };
  body: string;
  bodyTruncated: boolean;
  bodyUnavailable: boolean;
  attachments: { partId?: string; filename: string; mimeType: string; size: number | null }[];
  attachmentsTruncated: boolean;
  uidValidity: string;
  messageId?: string;
};
export const privateEmailSourceResponse: z.ZodType<SourceResponse> = messageBody.extend({
  message: sourceHeader,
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
      nextCursor: z.string().min(1).max(2048).nullable(),
      uidValidity: imapIdentity,
    })
    .strict(),
  read: messageBody,
  read_many: z.strictObject({
    messages: z.array(messageBody).min(1).max(50),
    uidValidity: imapIdentity,
  }),
};
