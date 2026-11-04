import { z } from 'zod';

const validIdentityText = (value: string) =>
  value.trim() === value &&
  [...value].every((char) => {
    const code = char.codePointAt(0);
    return code !== undefined && code >= 32 && code !== 127;
  });

export type RoundcubeIdentity = {
  username: string;
  storageHost: string;
  storagePort: number;
  storageSecurity: 'ssl' | 'imaps' | 'tls';
};

export const roundcubeIdentitySchema: z.ZodType<RoundcubeIdentity> = z
  .object({
    username: z.string().min(1).max(1024).refine(validIdentityText),
    storageHost: z.string().min(1).max(255).refine(validIdentityText),
    storagePort: z.number().int().min(1).max(65535),
    storageSecurity: z.enum(['ssl', 'imaps', 'tls']),
  })
  .strict();

type Dependencies = {
  /** Reads from a server-controlled cookie jar; no cookie is returned to the user or model. */
  cookieHeader: () => string;
  updateCookies: (values: string[]) => void;
  clearCookies: () => Promise<void>;
  /** Must target the configured Roundcube identity action, reject redirects, and bound its body. */
  requestIdentity: (
    cookie: string,
  ) => Promise<{ status: number; body: unknown; setCookies: string[] }>;
  maxAttempts: number;
};

/** Returns provider-reported identity; the caller owns cookie cleanup if this fails. */
export async function readRoundcubeIdentity(deps: Dependencies): Promise<RoundcubeIdentity> {
  if (!Number.isSafeInteger(deps.maxAttempts) || deps.maxAttempts < 1 || deps.maxAttempts > 5) {
    throw new Error('EMAIL_IDENTITY_CONFIGURATION_INVALID');
  }
  for (let attempt = 0; attempt < deps.maxAttempts; attempt += 1) {
    const cookie = deps.cookieHeader();
    if (!cookie || /[\r\n]/.test(cookie)) throw new Error('EMAIL_SESSION_REQUIRED');
    const response = await deps.requestIdentity(cookie);
    const actual = roundcubeIdentitySchema.safeParse(response.body);
    if (
      response.status !== 200 ||
      !actual.success ||
      !Array.isArray(response.setCookies) ||
      response.setCookies.some((value) => typeof value !== 'string' || /[\r\n]/.test(value))
    ) {
      throw new Error('EMAIL_IDENTITY_UNAVAILABLE');
    }
    deps.updateCookies(response.setCookies);
    if (deps.cookieHeader() === cookie) return actual.data;
  }
  throw new Error('EMAIL_SESSION_ROTATION_UNSTABLE');
}

/** Compare against provider-verified stored identity, not an email supplied by the caller. */
export async function verifyRoundcubeIdentity(
  expected: RoundcubeIdentity,
  deps: Dependencies,
): Promise<void> {
  try {
    const parsedExpected = roundcubeIdentitySchema.safeParse(expected);
    if (!parsedExpected.success) {
      throw new Error('EMAIL_IDENTITY_CONFIGURATION_INVALID');
    }
    const actual = await readRoundcubeIdentity(deps);
    if (
      actual.username !== parsedExpected.data.username ||
      actual.storageHost.toLowerCase() !== parsedExpected.data.storageHost.toLowerCase() ||
      actual.storagePort !== parsedExpected.data.storagePort ||
      actual.storageSecurity !== parsedExpected.data.storageSecurity
    ) {
      throw new Error('EMAIL_IDENTITY_MISMATCH');
    }
  } catch (error) {
    try {
      await deps.clearCookies();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'EMAIL_SESSION_CLEANUP_FAILED');
    }
    throw error;
  }
}
