import { z } from 'zod';

export const whatsappRecipientIdSchema = z
  .string()
  .regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/);

/** Accept an exact WhatsApp ID or a phone number supplied by the user. */
export const whatsappRecipientInputSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value, context) => {
    const recipient = value.trim();
    if (whatsappRecipientIdSchema.safeParse(recipient).success) return recipient;
    if (!/^\+?[0-9][0-9\s().-]*$/.test(recipient)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid WhatsApp recipient' });
      return z.NEVER;
    }
    const digits = recipient.replace(/[\s().-]/g, '').replace(/^\+/, '');
    if (!/^\d{5,20}$/.test(digits)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid WhatsApp recipient' });
      return z.NEVER;
    }
    return `${digits}@s.whatsapp.net`;
  });
