import { Buffer } from 'node:buffer';
import { z } from 'zod';
import type { CommunityContactsSnapshot } from 'librechat-data-provider';
import { FoundationError } from '../foundation/types';

const numericId = z.number().int().positive().safe();
const groupId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const timestamp = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  );
const sourceSchema = z
  .object({
    sourceTool: z.literal('get_users_by_group'),
    groupId,
    sourceReadAt: timestamp,
    completeness: z.literal('bounded_source_response'),
    limit: numericId.max(200),
    content: z.tuple([
      z.string().refine((value) => Buffer.byteLength(value, 'utf8') <= 512 * 1024),
    ]),
  })
  .strict();
const roleSchema = z.object({
  id_role: numericId,
  role_name: z.string().refine((value) => value.trim().length > 0),
});
const rowSchema = z
  .object({
    id_user: numericId,
    legalname: z.string().optional(),
    email: z.string().optional(),
    phonenumber: z.string().nullable().optional(),
    roles: z.array(roleSchema.strict()),
  })
  .strict();

export type CommunityContactsSource = z.infer<typeof sourceSchema>;

/**
 * Parses an already-authorized native Group read; coverage never asserts a full directory.
 * Missing/blank optional strings and explicit null phone are source absence, omitted from items.
 */
export function parseCommunityContacts(
  source: unknown,
  expectedGroupId: string,
): CommunityContactsSnapshot {
  if (!groupId.safeParse(expectedGroupId).success) {
    throw new FoundationError('CONTACTS_GROUP_INVALID');
  }
  const envelope = sourceSchema.safeParse(source);
  if (!envelope.success) throw new FoundationError('CONTACTS_SOURCE_INVALID');
  const data = envelope.data;
  if (data.groupId !== expectedGroupId) throw new FoundationError('CONTACTS_GROUP_MISMATCH');

  let decoded: unknown;
  try {
    decoded = JSON.parse(data.content[0]);
  } catch {
    throw new FoundationError('CONTACTS_SOURCE_INVALID');
  }
  const parsed = z.array(rowSchema).max(data.limit).safeParse(decoded);
  if (!parsed.success) throw new FoundationError('CONTACTS_SOURCE_INVALID');
  const users = new Set<number>();
  const items = parsed.data.map((row) => {
    if (users.has(row.id_user)) throw new FoundationError('CONTACTS_DUPLICATE_USER');
    users.add(row.id_user);
    const roleIds = new Set<number>();
    const roles = row.roles.map((role) => {
      if (roleIds.has(role.id_role)) throw new FoundationError('CONTACTS_DUPLICATE_ROLE');
      roleIds.add(role.id_role);
      return { roleId: String(role.id_role), name: role.role_name };
    });
    return {
      source: 'pms' as const,
      scope: 'community' as const,
      groupId: data.groupId,
      leafUserId: String(row.id_user),
      ...(row.legalname?.trim() ? { legalName: row.legalname } : {}),
      ...(row.email?.trim() ? { email: row.email } : {}),
      ...(row.phonenumber?.trim() ? { phone: row.phonenumber } : {}),
      roles,
    };
  });
  return {
    sourceTool: data.sourceTool,
    groupId: data.groupId,
    sourceReadAt: data.sourceReadAt,
    sourceLimit: data.limit,
    coverage: data.completeness,
    items,
  };
}
