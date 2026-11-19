import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { PrivateEmailSendToolInput } from './sendMcp';
import type { ManifestItem } from './draftFiles';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const email = z
  .string()
  .max(254)
  .email()
  .regex(/^[\x21-\x7e]+$/);
const attachment = z.strictObject({
  fileId: id,
  version: id,
  filename: id,
  contentType: id,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative().safe(),
});

/** Exact server-resolved content and scope to bind to a human approval receipt. */
export type PrivateEmailSendContent = Omit<PrivateEmailSendToolInput, 'attachments'> & {
  tenantId: string;
  userId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  mailboxRevision: number;
  envelopeFrom: string;
  envelopeRecipients: string[];
  from: string;
  attachments: ManifestItem[];
};
const approvalContent: z.ZodType<PrivateEmailSendContent> = z
  .strictObject({
    tenantId: id,
    userId: id,
    projectId: id.nullable(),
    conversationId: id,
    mailboxId: id,
    mailboxRevision: z.number().int().positive().safe(),
    envelopeFrom: email,
    envelopeRecipients: z.array(email).min(1).max(150),
    action: z.enum(['send', 'reply', 'forward']),
    sourceMessage: z
      .strictObject({
        folder: id,
        uid: z.number().int().min(1).max(0xffffffff),
        uidValidity: z.number().int().min(1).max(0xffffffff),
      })
      .optional(),
    from: email,
    to: z.array(email).min(1).max(50),
    cc: z.array(email).max(50),
    bcc: z.array(email).max(50),
    subject: z
      .string()
      .max(998)
      .refine((value) => !/\p{Cc}/u.test(value)),
    text: z
      .string()
      .max(64 * 1024)
      .refine((value) => !value.includes('\0') && Buffer.byteLength(value, 'utf8') <= 64 * 1024),
    attachments: z
      .array(attachment)
      .max(10)
      .refine((items) => new Set(items.map((item) => item.fileId)).size === items.length),
  })
  .refine(({ action, sourceMessage }) => (action === 'send' ? !sourceMessage : !!sourceMessage))
  .refine(({ envelopeFrom, from }) => envelopeFrom === from)
  .refine(({ envelopeRecipients, to, cc, bcc }) => {
    const visibleRecipients = [...to, ...cc, ...bcc];
    const envelopeSet = new Set(envelopeRecipients);
    const visibleSet = new Set(visibleRecipients);
    return (
      envelopeSet.size === envelopeRecipients.length &&
      visibleSet.size === visibleRecipients.length &&
      envelopeSet.size === visibleSet.size &&
      [...envelopeSet].every((recipient) => visibleSet.has(recipient))
    );
  });

export function parsePrivateEmailSendContent(input: unknown): PrivateEmailSendContent {
  return approvalContent.parse(input);
}

/**
 * Hashes a prepared MIME and server-resolved scope. The caller must build the MIME from
 * the approved content, preserve its bytes through dispatch, and revalidate ownership;
 * this digest alone does not verify that the content describes the supplied MIME.
 */
export function digestPrivateEmailSendApproval(input: unknown, mime: Buffer): string {
  if (!Buffer.isBuffer(mime) || mime.length === 0) throw new Error('EMAIL_SEND_MIME_INVALID');
  return digestActionApprovalArguments({
    purpose: 'private-email-send-approval-v1',
    content: parsePrivateEmailSendContent(input),
    mimeSha256: createHash('sha256').update(mime).digest('hex'),
    mimeSize: mime.length,
  });
}

/** Stable identity of the content given to CRS, independent of generated MIME headers. */
export function digestPrivateEmailCrsProposal(input: unknown): string {
  return digestActionApprovalArguments({
    purpose: 'private-email-crs-proposal-v1',
    content: parsePrivateEmailSendContent(input),
  });
}
