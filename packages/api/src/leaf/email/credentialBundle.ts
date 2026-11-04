import { z } from 'zod';
import type { PrivateEmailCredentialOwner } from './credential';
import type { RoundcubeIdentity } from './identity';
import { createPrivateEmailCredentialVault } from './credential';
import { roundcubeIdentitySchema } from './identity';

const bundleSchema = z
  .object({
    version: z.literal(1),
    emailAddress: z
      .string()
      .email()
      .max(320)
      .refine((value) => value === value.toLowerCase()),
    password: z.string().min(1),
    identity: roundcubeIdentitySchema,
  })
  .strict();

/** Bind the verified provider identity and password to the same authenticated owner envelope. */
export function sealPrivateEmailBundle(
  vault: ReturnType<typeof createPrivateEmailCredentialVault>,
  owner: PrivateEmailCredentialOwner,
  emailAddress: string,
  password: string,
  identity: RoundcubeIdentity,
): string {
  const parsed = bundleSchema.safeParse({ version: 1, emailAddress, password, identity });
  if (!parsed.success) throw new Error('EMAIL_CREDENTIAL_BUNDLE_INVALID');
  return vault.seal(owner, JSON.stringify(parsed.data));
}

export function openPrivateEmailBundle(
  vault: ReturnType<typeof createPrivateEmailCredentialVault>,
  owner: PrivateEmailCredentialOwner,
  sealed: string,
): { emailAddress: string; password: string; identity: RoundcubeIdentity } {
  const value = vault.open(owner, sealed);
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    throw new Error('EMAIL_CREDENTIAL_BUNDLE_INVALID');
  }
  const parsed = bundleSchema.safeParse(decoded);
  if (!parsed.success) throw new Error('EMAIL_CREDENTIAL_BUNDLE_INVALID');
  return {
    emailAddress: parsed.data.emailAddress,
    password: parsed.data.password,
    identity: parsed.data.identity,
  };
}
