import { z } from 'zod';

export const PRIVATE_DRAFT_MIME_MAX_BYTES = 120_000;

const address = z
  .string()
  .max(254)
  .email()
  .regex(/^[\x21-\x7e]+$/);
const inputSchema = z.strictObject({
  from: address,
  to: z.array(address).max(20),
  cc: z.array(address).max(20),
  subject: z
    .string()
    .max(998)
    .refine((value) => !/[\p{Cc}\uD800-\uDFFF]/u.test(value)),
  text: z
    .string()
    .max(64 * 1024)
    .refine(
      (value) =>
        Buffer.byteLength(value, 'utf8') <= 64 * 1024 &&
        !value.includes('\0') &&
        !/[\uD800-\uDFFF]/u.test(value),
    ),
  operationId: z.string().uuid(),
  attachments: z
    .array(
      z.strictObject({
        filename: z
          .string()
          .min(1)
          .max(60)
          .refine((value) => !/[\p{Cc}\x2f\\\uD800-\uDFFF]/u.test(value)),
        contentType: z
          .string()
          .max(127)
          .regex(/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/),
        content: z
          .instanceof(Buffer)
          .refine((value) => value.length <= PRIVATE_DRAFT_MIME_MAX_BYTES),
      }),
    )
    .max(10)
    .optional(),
});

/** Builds a MIME draft from an already verified sender and server-authorized file bytes. */
export function buildPrivateDraftMime(input: unknown): Buffer {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error('EMAIL_DRAFT_INVALID');
  const { from, to, cc, subject, text, operationId, attachments = [] } = parsed.data;
  if (
    attachments.reduce((total, file) => total + file.content.length, 0) >
    PRIVATE_DRAFT_MIME_MAX_BYTES
  )
    throw new Error('EMAIL_DRAFT_INVALID');
  const encoded = (value: string) => Buffer.from(value, 'utf8').toString('base64');
  const words: string[] = [];
  let word = '';
  for (const character of subject) {
    if (Buffer.byteLength(word + character, 'utf8') > 42) {
      words.push(`=?UTF-8?B?${encoded(word)}?=`);
      word = '';
    }
    word += character;
  }
  if (word) words.push(`=?UTF-8?B?${encoded(word)}?=`);
  const foldedBase64 = (value: string | Buffer) =>
    Buffer.from(value)
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '';
  const body = foldedBase64(text);
  const headers = [
    `From: ${from}`,
    `To: ${to.join(',\r\n ')}`,
    `Cc: ${cc.join(',\r\n ')}`,
    `Subject: ${words.join('\r\n ')}`,
    `Message-ID: <${operationId.toLowerCase()}@riverchat.invalid>`,
    'MIME-Version: 1.0',
  ];
  let mime: Buffer;
  if (attachments.length === 0) {
    mime = Buffer.from(
      [
        ...headers,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        body,
        '',
      ].join('\r\n'),
      'utf8',
    );
  } else {
    const boundary = `leaf-draft-${operationId.toLowerCase()}`;
    const parts = [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
    ];
    for (const attachment of attachments) {
      const filename = encodeURIComponent(attachment.filename).replace(
        /[!'()*]/g,
        (value) => `%${value.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      parts.push(
        `--${boundary}`,
        `Content-Type: ${attachment.contentType}`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename*=UTF-8''${filename}`,
        '',
        foldedBase64(attachment.content),
      );
    }
    parts.push(`--${boundary}--`, '');
    mime = Buffer.from(parts.join('\r\n'), 'utf8');
  }
  if (mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES) throw new Error('EMAIL_DRAFT_INVALID');
  return mime;
}
