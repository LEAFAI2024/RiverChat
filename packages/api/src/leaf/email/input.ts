import { z } from 'zod';

const safeText = (maxBytes: number) =>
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
};

export const privateEmailReadSchema: z.ZodType<PrivateEmailToolInput> = z
  .object({
    operation: z.enum(['folders', 'list', 'search', 'read']),
    folder: safeText(255).optional(),
    query: safeText(256).optional(),
    uid: z
      .string()
      .regex(/^[1-9]\d{0,9}$/)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const valid =
      (value.operation === 'folders' && !value.folder && !value.query && !value.uid) ||
      (value.operation === 'list' && value.folder && !value.query && !value.uid) ||
      (value.operation === 'search' && value.folder && value.query && !value.uid) ||
      (value.operation === 'read' && value.folder && value.uid && !value.query);
    if (!valid) ctx.addIssue({ code: 'custom', message: 'Invalid email operation arguments' });
  });

const header = z
  .object({
    uid: z.string().min(1),
    subject: z.string(),
    from: z.string(),
    to: z.string(),
    cc: z.string(),
    date: z.string(),
    size: z.number().int().nonnegative().nullable(),
    flags: z.array(z.string()),
  })
  .strict();

export const privateEmailResponses: Record<PrivateEmailToolInput['operation'], z.ZodType> = {
  folders: z.object({ folders: z.array(z.string()) }).strict(),
  list: z
    .object({
      messages: z.array(header),
      page: z.number().int().positive(),
      limit: z.number().int().positive(),
    })
    .strict(),
  search: z.object({ messages: z.array(header), truncated: z.boolean() }).strict(),
  read: z
    .object({
      message: header,
      body: z.string(),
      bodyTruncated: z.boolean(),
      bodyUnavailable: z.boolean(),
      attachments: z.array(
        z
          .object({
            filename: z.string(),
            mimeType: z.string(),
            size: z.number().int().nonnegative().nullable(),
          })
          .strict(),
      ),
      attachmentsTruncated: z.boolean(),
    })
    .strict(),
};
