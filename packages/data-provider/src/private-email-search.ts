import { z } from 'zod';
import { apiBaseUrl } from './api-endpoints';
import { Time } from './config';
import request from './request';

const base = () => `${apiBaseUrl()}/api/auth/leaf/email/private`;
// Bound client waiting independently of the mail host's per-request timeouts.
// An HTTP timeout does not imply the server's upstream read has been cancelled.
const mailboxes = z.object({
  mailboxes: z
    .array(
      z.object({
        id: z.string().regex(/^[a-f0-9]{24}$/),
        emailAddress: z.string().email(),
        active: z.literal(true),
        revision: z.number().int().positive(),
      }),
    )
    .max(25),
});
const folders = z.object({ data: z.object({ folders: z.array(z.string().min(1)) }) });
const results = z.object({
  data: z.object({
    messages: z.array(
      z.object({
        uid: z.string().regex(/^[1-9]\d{0,9}$/),
        subject: z.string(),
        from: z.string(),
        date: z.string(),
      }),
    ),
    truncated: z.boolean(),
    uidValidity: z.string().regex(/^[1-9]\d{0,9}$/),
  }),
});

export function canSearchPrivateEmail(query: string): boolean {
  return (
    query.length > 0 &&
    new TextEncoder().encode(query).length <= 256 &&
    [...query].every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
  );
}

export async function listPrivateEmailSearchMailboxes(signal?: AbortSignal) {
  return mailboxes.parse(
    await request.get(`${base()}/mailboxes`, { signal, timeout: Time.THIRTY_SECONDS }),
  ).mailboxes;
}

export async function listPrivateEmailSearchFolders(mailboxId: string, signal?: AbortSignal) {
  const result: unknown = await request.post(
    `${base()}/read`,
    { operation: 'folders' },
    { headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId }, signal, timeout: Time.THIRTY_SECONDS },
  );
  return folders.parse(result).data.folders;
}

export async function searchPrivateEmail(
  mailboxId: string,
  folder: string,
  query: string,
  signal?: AbortSignal,
) {
  const result: unknown = await request.post(
    `${base()}/read`,
    { operation: 'search', folder, query, includeSourceIdentity: true },
    { headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId }, signal, timeout: Time.THIRTY_SECONDS },
  );
  return results.parse(result).data;
}

const sourceReference = z.strictObject({
  handle: z.string().min(1),
  sourceId: z.string().min(1),
  sourceRevision: z.string().min(1),
});

export async function issuePrivateEmailSearchReference(
  mailboxId: string,
  input: { folder: string; uid: string; uidValidity: string; mailboxRevision?: number },
  signal?: AbortSignal,
) {
  const response: unknown = await request.post(`${base()}/source-references`, input, {
    headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId },
    signal,
    timeout: Time.THIRTY_SECONDS,
  });
  return sourceReference.parse(response);
}
