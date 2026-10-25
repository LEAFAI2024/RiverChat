import { z } from 'zod';

/** One technical contract for the proposed and human-confirmed text; content risk is not a send veto. */
export const whatsappSendActionSchema: z.ZodType<WhatsAppSendAction> = z
  .object({
    groupId: z.string().regex(/^[1-9][0-9]*$/),
    accountId: z.string().uuid(),
    policyVersion: z.number().int().positive().safe().optional(),
    chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/),
    text: z
      .string()
      .min(1)
      .max(65536)
      .refine((value) => !value.includes('\0') && value.trim().length > 0),
  })
  .strict();

export type WhatsAppSendAction = {
  groupId: string;
  accountId: string;
  chatId: string;
  text: string;
  policyVersion?: number;
};
