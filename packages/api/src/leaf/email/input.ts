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
  operation: 'folders' | 'list' | 'search' | 'read';
  folder?: string;
  query?: string;
  uid?: string;
  includeSourceIdentity?: true;
};

export const imapIdentity: z.ZodType<string> = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .refine((value) => Number(value) <= 0xffffffff);

export const privateEmailReadSchema: z.ZodType<PrivateEmailToolInput> = z
  .object({
    operation: z.enum(['folders', 'list', 'search', 'read']),
    folder: safeText(255).optional(),
    query: safeText(256).optional(),
    includeSourceIdentity: z.literal(true).optional(),
    uid: imapIdentity.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const valid =
      (value.operation === 'folders' && !value.folder && !value.query && !value.uid) ||
      (value.operation === 'list' && value.folder && !value.query && !value.uid) ||
      (value.operation === 'search' && value.folder && value.query && !value.uid) ||
      (value.operation === 'read' && value.folder && value.uid && !value.query);
    if (!valid || (value.includeSourceIdentity && value.operation !== 'search'))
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
  read: messageBody,
};
