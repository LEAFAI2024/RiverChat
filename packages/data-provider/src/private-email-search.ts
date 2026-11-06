import { z } from 'zod';
import { apiBaseUrl } from './api-endpoints';
import request from './request';

const base = () => `${apiBaseUrl()}/api/auth/leaf/email/private`;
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
  return mailboxes.parse(await request.get(`${base()}/mailboxes`, { signal })).mailboxes;
}

export async function listPrivateEmailSearchFolders(mailboxId: string, signal?: AbortSignal) {
  const result: unknown = await request.post(
    `${base()}/read`,
    { operation: 'folders' },
    { headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId }, signal },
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
    { operation: 'search', folder, query },
    { headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId }, signal },
  );
  return results.parse(result).data;
}
