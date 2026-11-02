import { z } from 'zod';

export const whatsappCompanyPolicySchema = z
  .object({
    receivingEnabled: z.boolean(),
    dailySummaryEnabled: z.boolean(),
    timeZone: z
      .string()
      .min(1)
      .max(128)
      .refine((timeZone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone });
          return true;
        } catch {
          return false;
        }
      }),
    revision: z.number().int().positive(),
  })
  .strict();

export type WhatsAppCompanyPolicy = z.infer<typeof whatsappCompanyPolicySchema>;

export const whatsappCompanySetupSchema = z
  .object({
    lines: z.array(
      z
        .object({
          lineId: z.string().uuid(),
          accountId: z.string().uuid(),
          numberType: z.enum(['private', 'company']),
          phoneNumber: z.string().regex(/^\+[1-9]\d{1,14}$/),
          identity: z.enum(['pending', 'verified']),
          canPair: z.boolean(),
          policy: whatsappCompanyPolicySchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export type WhatsAppCompanySetup = z.infer<typeof whatsappCompanySetupSchema>;
export type WhatsAppCompanySetupLine = WhatsAppCompanySetup['lines'][number];
