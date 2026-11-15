import { z } from 'zod';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';

const address = z
  .string()
  .email()
  .max(254)
  .regex(/^[\x21-\x7e]+$/);
const contentType = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/;

export type PrivateDraftAttachment = { filename: string; contentType: string; content: Buffer };
export type PrivateDraftContents = {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  operationId: string;
  attachments: PrivateDraftAttachment[];
};

/** Reads only the exact plain-text MIME format written by buildPrivateDraftMime. */
export function parsePrivateDraftMime(mime: Buffer): PrivateDraftContents | undefined {
  if (!Buffer.isBuffer(mime) || !mime.length || mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES) return;
  const raw = mime.toString('utf8');
  if (!Buffer.from(raw, 'utf8').equals(mime) || /(?<!\r)\n|\r(?!\n)/.test(raw)) return;
  const split = raw.indexOf('\r\n\r\n');
  if (split < 0) return;
  const lines = raw
    .slice(0, split)
    .replace(/\r\n[ \t]+/g, ' ')
    .split('\r\n');
  const header = new Map<string, string>();
  for (const line of lines) {
    const match = /^([A-Za-z0-9-]+):(?: (.*))?$/.exec(line);
    if (!match) return;
    const key = match[1].toLowerCase();
    if (header.has(key)) return;
    header.set(key, match[2] ?? '');
  }
  const allowed = new Set([
    'from',
    'to',
    'cc',
    'subject',
    'message-id',
    'mime-version',
    'content-type',
    'content-transfer-encoding',
  ]);
  if ([...header.keys()].some((key) => !allowed.has(key))) return;
  const from = header.get('from');
  const msgId = /^<([a-f0-9-]{36})@riverchat\.invalid>$/.exec(header.get('message-id') ?? '');
  if (
    !from ||
    !address.safeParse(from).success ||
    !msgId ||
    !z.string().uuid().safeParse(msgId[1]).success ||
    header.get('mime-version') !== '1.0'
  )
    return;
  const addresses = (value: string | undefined) => {
    if (value === undefined) return;
    if (!value.trim()) return [];
    const values = value.split(',').map((part) => part.trim());
    return values.length <= 20 && values.every((item) => address.safeParse(item).success)
      ? values
      : undefined;
  };
  const to = addresses(header.get('to'));
  const cc = addresses(header.get('cc'));
  if (!to || !cc) return;
  const encodedSubject = header.get('subject');
  if (encodedSubject === undefined) return;
  const subjectWords = encodedSubject ? encodedSubject.split(' ') : [];
  const utf8 = (bytes: Buffer): string | undefined => {
    const text = bytes.toString('utf8');
    return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
  };
  const decode = (value: string): Buffer | undefined => {
    const encoded = value.replace(/\r\n/g, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return;
    const bytes = Buffer.from(encoded, 'base64');
    return bytes.toString('base64') === encoded ? bytes : undefined;
  };
  const parts = subjectWords.map((word) => /^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/.exec(word));
  if (parts.some((word) => !word)) return;
  const decodedWords = parts.map((word) => decode(word![1]));
  if (decodedWords.some((word) => !word)) return;
  const subject = utf8(Buffer.concat(decodedWords as Buffer[]));
  if (subject === undefined || subject.length > 998 || /[\p{Cc}\uD800-\uDFFF]/u.test(subject))
    return;
  const type = header.get('content-type');
  const boundary = `leaf-draft-${msgId[1]}`;
  let encodedText: string;
  const attachments: PrivateDraftAttachment[] = [];
  const body = raw.slice(split + 4);
  if (type === 'text/plain; charset=utf-8') {
    if (header.get('content-transfer-encoding') !== 'base64') return;
    encodedText = body;
  } else if (type === `multipart/mixed; boundary="${boundary}"`) {
    if (header.has('content-transfer-encoding')) return;
    const marker = `--${boundary}`;
    if (!body.startsWith(marker + '\r\n') || !body.endsWith(marker + '--\r\n')) return;
    const sections = body
      .slice(marker.length + 2, -(marker.length + 4))
      .split('\r\n' + marker + '\r\n');
    if (!sections.length || sections.length > 11) return;
    const prefix =
      'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n';
    if (!sections[0].startsWith(prefix)) return;
    encodedText = sections[0].slice(prefix.length).replace(/\r\n$/, '');
    for (const section of sections.slice(1)) {
      const part =
        /^Content-Type: ([^\r\n]+)\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename\*=UTF-8''([^\r\n]*)\r\n\r\n([A-Za-z0-9+/=\r\n]*)$/.exec(
          section.replace(/\r\n$/, ''),
        );
      if (!part || !contentType.test(part[1])) return;
      let filename: string;
      try {
        filename = decodeURIComponent(part[2]);
      } catch {
        return;
      }
      const content = decode(part[3]);
      if (
        !content ||
        !filename ||
        filename.length > 60 ||
        /[\p{Cc}\x2f\\\uD800-\uDFFF]/u.test(filename)
      )
        return;
      attachments.push({ filename, contentType: part[1], content });
    }
  } else return;
  const bytes = decode(encodedText);
  if (!bytes || bytes.length > 65536) return;
  const text = utf8(bytes);
  if (text === undefined || text.includes('\0') || /[\uD800-\uDFFF]/u.test(text)) return;
  return { from, to, cc, subject, text, operationId: msgId[1], attachments };
}
