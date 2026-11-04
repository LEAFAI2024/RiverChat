import { z } from 'zod';
import { canonicalizeMailboxAddress } from './mailboxAddressClaim';

type MailboxBase = { tenantId: string; mailboxId: string; emailAddress: string; active: boolean };
export type MailboxBackfillClaim = MailboxBase &
  ({ kind: 'company' } | { kind: 'private'; ownerUserId: string });

const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((char) => {
        const code = char.codePointAt(0);
        return code !== undefined && code >= 32 && code !== 127;
      }),
  );
// Use the exact claim canonicalizer; it does not identify provider aliases.
const address = z.string().transform((value, context) => {
  try {
    return canonicalizeMailboxAddress(value);
  } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid mailbox address' });
    return z.NEVER;
  }
});
const rowSchema: z.ZodType<MailboxBackfillClaim> = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('company'),
      tenantId: identifier,
      mailboxId: identifier,
      emailAddress: address,
      active: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('private'),
      tenantId: identifier,
      mailboxId: identifier,
      ownerUserId: identifier,
      emailAddress: address,
      active: z.boolean(),
    })
    .strict(),
]);

type Issue = {
  code: 'INVALID_RECORD' | 'DUPLICATE_MAILBOX' | 'ADDRESS_CONFLICT';
  indices: number[];
};
type Result =
  | { ok: true; claims: MailboxBackfillClaim[] }
  | { ok: false; code: 'INCOMPLETE_INVENTORY' | 'CONFLICTS'; issues: Issue[] };

/**
 * Pure dry-run only. The caller must prove a complete, consistent inventory and prevent
 * concurrent mailbox changes through the eventual cutover; this does not write claims.
 */
export function planMailboxBackfill(rows: readonly unknown[], inventoryComplete: boolean): Result {
  if (inventoryComplete !== true || !Array.isArray(rows)) {
    return { ok: false, code: 'INCOMPLETE_INVENTORY', issues: [] };
  }
  const parsedRows: Array<{ index: number; row: MailboxBackfillClaim }> = [];
  const issues: Issue[] = [];
  rows.forEach((row, index) => {
    const parsed = rowSchema.safeParse(row);
    if (!parsed.success) {
      issues.push({ code: 'INVALID_RECORD', indices: [index] });
      return;
    }
    parsedRows.push({ index, row: parsed.data });
  });
  const byMailbox = new Map<string, number[]>();
  const byAddress = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, index: number) => {
    const indices = map.get(key);
    if (indices) indices.push(index);
    else map.set(key, [index]);
  };
  for (const { index, row } of parsedRows) {
    const mailboxKey = JSON.stringify([row.tenantId, row.kind, row.mailboxId]);
    const addressKey = JSON.stringify([row.tenantId, row.emailAddress]);
    add(byMailbox, mailboxKey, index);
    add(byAddress, addressKey, index);
  }
  for (const indices of byMailbox.values()) {
    if (indices.length > 1) issues.push({ code: 'DUPLICATE_MAILBOX', indices });
  }
  for (const indices of byAddress.values()) {
    if (indices.length > 1) issues.push({ code: 'ADDRESS_CONFLICT', indices });
  }
  if (issues.length) return { ok: false, code: 'CONFLICTS', issues };
  return { ok: true, claims: parsedRows.map(({ row }) => row) };
}
