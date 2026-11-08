import { z } from 'zod';
import { createHash } from 'node:crypto';
import { parsePrivateEmailSendContent } from './sendApproval';

const messageId = /^<[A-Za-z0-9.!#$%&'*+\-/=?^_`{|}~]+@[A-Za-z0-9.-]+>$/;

/** Builds the exact bytes to approve and send from independently authorized file bytes. */
export function buildPrivateEmailSendMime(
  input: unknown,
  options: {
    operationId: string;
    sourceMessageId?: string;
    files: ReadonlyArray<{ fileId: string; version: string; bytes: Buffer }>;
    maxBytes: number;
  },
): Buffer {
  const content = parsePrivateEmailSendContent(input);
  const operation = z.string().uuid().safeParse(options.operationId);
  if (
    !operation.success ||
    !Number.isSafeInteger(options.maxBytes) ||
    options.maxBytes <= 0 ||
    /[\uD800-\uDFFF]/u.test(content.subject + content.text) ||
    (content.action === 'reply' &&
      (!options.sourceMessageId || !messageId.test(options.sourceMessageId))) ||
    (options.sourceMessageId !== undefined &&
      (options.sourceMessageId.length > 254 || !messageId.test(options.sourceMessageId))) ||
    options.files.length !== content.attachments.length
  )
    throw new Error('EMAIL_SEND_MIME_INVALID');

  const files = content.attachments.map((attachment) => {
    const matches = options.files.filter(
      (file) => file.fileId === attachment.fileId && file.version === attachment.version,
    );
    if (matches.length !== 1 || !Buffer.isBuffer(matches[0].bytes))
      throw new Error('EMAIL_SEND_MIME_INVALID');
    const bytes = Buffer.from(matches[0].bytes);
    if (
      bytes.length !== attachment.size ||
      createHash('sha256').update(bytes).digest('hex') !== attachment.sha256 ||
      attachment.contentType.length > 127 ||
      attachment.filename.length > 60 ||
      !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(attachment.contentType) ||
      /[\p{Cc}/\\\uD800-\uDFFF]/u.test(attachment.filename)
    )
      throw new Error('EMAIL_SEND_MIME_INVALID');
    return { attachment, bytes };
  });
  if (files.reduce((sum, file) => sum + file.bytes.length, 0) > options.maxBytes)
    throw new Error('EMAIL_SEND_MIME_INVALID');
  const base64 = (value: string | Buffer) =>
    Buffer.from(value)
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '';
  const words: string[] = [];
  let word = '';
  for (const character of content.subject) {
    if (Buffer.byteLength(word + character, 'utf8') > 42) {
      words.push(`=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`);
      word = '';
    }
    word += character;
  }
  if (word) words.push(`=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`);
  const headers = [
    `From: ${content.from}`,
    `To: ${content.to.join(',\r\n ')}`,
    ...(content.cc.length ? [`Cc: ${content.cc.join(',\r\n ')}`] : []),
    `Subject: ${words.join('\r\n ')}`,
    `Message-ID: <${operation.data.toLowerCase()}@${content.from.split('@')[1]}>`,
    ...(content.action === 'reply' ? [`In-Reply-To: ${options.sourceMessageId}`] : []),
    'MIME-Version: 1.0',
  ];
  const body = base64(content.text);
  const boundary = `leaf-send-${operation.data.toLowerCase()}`;
  const textPart = [
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ];
  const parts = files.length
    ? [
        ...headers,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        ...textPart,
        ...files.flatMap(({ attachment, bytes }) => {
          const filename = encodeURIComponent(attachment.filename).replace(
            /[!'()*]/g,
            (value) => `%${value.charCodeAt(0).toString(16).toUpperCase()}`,
          );
          return [
            `--${boundary}`,
            `Content-Type: ${attachment.contentType}`,
            'Content-Transfer-Encoding: base64',
            `Content-Disposition: attachment; filename*=UTF-8''${filename}`,
            '',
            base64(bytes),
          ];
        }),
        `--${boundary}--`,
        '',
      ]
    : [...headers, ...textPart, ''];
  const mime = Buffer.from(parts.join('\r\n'), 'utf8');
  if (mime.length > options.maxBytes) throw new Error('EMAIL_SEND_MIME_INVALID');
  return mime;
}
