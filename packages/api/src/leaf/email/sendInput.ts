import { z } from 'zod';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';

/** Supplied only by the authenticated WorkSession adapter after attempt admission. */
export type PrivateEmailSendWorkSession = Omit<
  NonNullable<PrivateEmailSendReservation['workSessionBinding']>,
  'workScope'
> & {
  workId: string;
  argumentsDigest: string;
  beforeDispatch(): Promise<void>;
};

const address = z
  .string()
  .max(254)
  .email()
  .regex(/^[\x21-\x7e]+$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
export type PrivateEmailSendToolInput = {
  action: 'send' | 'reply' | 'forward';
  sourceMessage?: { folder: string; uid: number; uidValidity: number };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  attachments: { fileId: string; version: string }[];
};
export const privateEmailSendInputSchema: z.ZodType<PrivateEmailSendToolInput> = z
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
      .refine((value) => !value.includes('\0') && Buffer.byteLength(value, 'utf8') <= 64 * 1024),
    attachments: z
      .array(z.strictObject({ fileId: id, version: id }))
      .max(10)
      .default([]),
  })
  .refine(({ action, sourceMessage }) => (action === 'send' ? !sourceMessage : !!sourceMessage));
