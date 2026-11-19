import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const address = z
  .string()
  .max(254)
  .email()
  .regex(/^[\x21-\x7e]+$/);

const emailDraftSchema = z
  .strictObject({
    action: z.enum(['send', 'reply', 'forward']),
    sourceMessage: z
      .strictObject({
        folder: id,
        uid: z.number().int().min(1).max(0xffffffff),
        uidValidity: z.number().int().min(1).max(0xffffffff),
      })
      .optional(),
    to: z.array(address).min(1).max(50),
    cc: z.array(address).max(50).default([]),
    bcc: z.array(address).max(50).default([]),
    subject: z
      .string()
      .max(998)
      .refine((value) => !/\p{Cc}/u.test(value)),
    text: z
      .string()
      .max(64 * 1024)
      .refine(
        (value) => !value.includes('\0') && new TextEncoder().encode(value).length <= 64 * 1024,
      ),
    attachments: z
      .array(z.strictObject({ fileId: id, version: id }))
      .max(10)
      .refine((items) => new Set(items.map((item) => item.fileId)).size === items.length)
      .default([]),
  })
  .refine(({ action, sourceMessage }) => (action === 'send' ? !sourceMessage : !!sourceMessage));

const emailDraftEditSchema = z.strictObject({
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  text: z.string(),
});

export type PrivateEmailDraft = z.infer<typeof emailDraftSchema>;

export function isPrivateEmailSendTool(name: string | undefined): boolean {
  return name === 'leaf_private_email_send';
}

export function isPrivateEmailSendBatch(requests: readonly { name: string }[]): boolean {
  return requests.length === 1 && requests.every((request) => isPrivateEmailSendTool(request.name));
}

export function emailSurfaceKey(
  actionId: string,
  requests: readonly { tool_call_id: string }[],
): string {
  return JSON.stringify([
    'email-draft',
    actionId,
    ...requests.map((request) => request.tool_call_id),
  ]);
}

export function parsePrivateEmailDraft(
  toolName: string | undefined,
  args: string | Record<string, unknown> | undefined,
): PrivateEmailDraft | null {
  if (!isPrivateEmailSendTool(toolName) || args == null) return null;
  let value: unknown = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const parsed = emailDraftSchema.safeParse(value);
  if (!parsed.success) return null;
  const recipients = [...parsed.data.to, ...parsed.data.cc, ...parsed.data.bcc];
  return new Set(recipients).size === recipients.length ? parsed.data : null;
}

export function parsePrivateEmailDraftEdit(
  value: string | undefined,
): Pick<PrivateEmailDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'text'> | null {
  if (value == null || value.length > 80 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    const result = emailDraftEditSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function validPrivateEmailDraft(draft: PrivateEmailDraft): boolean {
  return parsePrivateEmailDraft('leaf_private_email_send', draft) != null;
}
