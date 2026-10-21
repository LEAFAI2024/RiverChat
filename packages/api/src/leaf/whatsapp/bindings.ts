import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import { FoundationError } from '../foundation/types';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const bindingSchema = z
  .object({
    tenantId: id,
    riverUserId: id,
    accountId: z.string().uuid(),
    label: id,
    storePath: z.string().min(1).refine(isAbsolute),
    timeZone: z
      .string()
      .min(1)
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }),
  })
  .strict();

/** Operator-owned bindings only: no request-body paths or machine-global default account. */
export function parseWhatsAppBindings(input: string | undefined): WhatsAppBinding[] {
  if (input === undefined) return [];
  let parsed: z.infer<typeof bindingSchema>[];
  try {
    parsed = z.array(bindingSchema).parse(JSON.parse(input));
  } catch {
    throw new FoundationError('WHATSAPP_BINDINGS_INVALID');
  }
  const paths = new Set<string>();
  const accountIds = new Set<string>();
  for (const binding of parsed) {
    const absolute = resolve(binding.storePath);
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    if (paths.has(key) || accountIds.has(binding.accountId))
      throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    paths.add(key);
    accountIds.add(binding.accountId);
  }
  return parsed;
}

/** Capture resolves only the target; PostgreSQL permanently owns this reference. */
export function canonicalWhatsAppSource(binding: WhatsAppBinding): string {
  return canonicalWhatsAppSourcePath(join(binding.storePath, 'wacli.db'));
}

export function canonicalWhatsAppSourcePath(sourceFile: string): string {
  if (!isAbsolute(sourceFile)) throw new FoundationError('WHATSAPP_SOURCE_PATH_INVALID');
  let canonical: string;
  try {
    canonical = realpathSync(sourceFile);
    if (!statSync(canonical).isFile()) throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export function ownedWhatsAppBinding(
  bindings: readonly WhatsAppBinding[],
  owner: WhatsAppOwner,
  accountId: string,
): WhatsAppBinding {
  const binding = bindings.find(
    (item) =>
      item.accountId === accountId &&
      item.tenantId === owner.tenantId &&
      item.riverUserId === owner.riverUserId,
  );
  if (!binding) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
  return binding;
}
