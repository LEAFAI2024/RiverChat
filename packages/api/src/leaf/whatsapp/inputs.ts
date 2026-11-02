import { z } from 'zod';

/** The server must independently authorize an image ID against the user's exact instruction. */
export const whatsappSendActionSchema: z.ZodType<WhatsAppSendAction> = z
  .object({
    groupId: z.string().regex(/^[1-9][0-9]*$/),
    accountId: z.string().uuid(),
    policyVersion: z.number().int().positive().safe().optional(),
    chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/),
    text: z
      .string()
      .max(65536)
      .refine((value) => !value.includes('\0')),
    imageFileId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value === value.trim() && !value.includes('\0'))
      .optional(),
  })
  .strict()
  .refine((value) => value.text.trim().length > 0 || value.imageFileId !== undefined);

export type WhatsAppSendAction = {
  groupId: string;
  accountId: string;
  chatId: string;
  text: string;
  imageFileId?: string;
  policyVersion?: number;
};
