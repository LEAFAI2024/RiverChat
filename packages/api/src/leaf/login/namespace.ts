import { z } from 'zod';
import { constants, promises as fs } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { NativeDataScope } from '@librechat/data-schemas';

const maximumBytes = 1024 * 1024;
const maximumEntries = 1000;
const authorityPath =
  /^(?:\/app\/native-namespace|\/app\/data\/\.native-namespace)\/[A-Za-z0-9][A-Za-z0-9_-]*\.json$/;
const nativeId = /^[a-f0-9]{24}$/;
const sha256 = /^[a-f0-9]{64}$/;
const exactString = z
  .string()
  .min(1)
  .refine((value) => value.trim() === value && !value.includes('\0'));
const isoTimestamp = z.string().refine((value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
});
const authoritySchema = z
  .object({
    version: z.literal(1),
    kind: z.literal('leaf-native-namespace-authority'),
    businessTenantId: exactString,
    entries: z
      .array(
        z
          .object({
            nativeUserId: z.string().regex(nativeId),
            expectedIdentityTenantId: exactString,
            bindingDigest: z.string().regex(sha256),
            originalUserCreatedAt: isoTimestamp,
            dataScope: z.object({ kind: z.literal('absent') }).strict(),
            sourceProofPins: z
              .object({
                receiptSha256: z.string().regex(sha256),
                sourceUserProofSha256: z.string().regex(sha256),
              })
              .strict(),
          })
          .strict(),
      )
      .max(maximumEntries),
  })
  .strict();
const configuredAuthoritySchema = z
  .object({
    authorityFile: z.string().regex(authorityPath),
    authoritySha256: z.string().regex(sha256),
  })
  .strict();
const loadedConfigSchema = z
  .object({
    config: z
      .object({ leafNativeNamespaces: configuredAuthoritySchema.optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

type AuthorityDocument = z.infer<typeof authoritySchema>;
export type { NativeDataScope } from '@librechat/data-schemas';
export interface LeafNativeNamespacePrincipal {
  readonly nativeUserId: string;
  readonly provider?: string | null;
  readonly idOnTheSource?: string | null;
  readonly tenantId?: string | null;
  readonly createdAt?: Date | string;
}
export interface LeafNativeNamespaceAuthorityOptions {
  readonly businessTenantId?: string;
  readonly loadConfig: () => Promise<{
    config?: { leafNativeNamespaces?: { authorityFile: string; authoritySha256: string } };
  }>;
  /** Inject the secure reader below in production; arbitrary filesystem readers do not enforce its path contract. */
  readonly readAuthority: (path: string) => Promise<Uint8Array>;
}
export interface LeafNativeNamespaceAuthority {
  resolve(principal: LeafNativeNamespacePrincipal): Promise<NativeDataScope | undefined>;
}
export class NativeNamespaceAuthorityError extends Error {
  constructor(
    readonly code: 'NATIVE_NAMESPACE_AUTHORITY_INVALID' | 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'NativeNamespaceAuthorityError';
  }
}
function invalid(): never {
  throw new NativeNamespaceAuthorityError('NATIVE_NAMESPACE_AUTHORITY_INVALID');
}
function unavailable(): never {
  throw new NativeNamespaceAuthorityError('NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE');
}
function timestamp(value: Date | string | undefined): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && isoTimestamp.safeParse(value).success) return value;
  return invalid();
}
function capturePrincipal(input: LeafNativeNamespacePrincipal): LeafNativeNamespacePrincipal {
  if (!input || typeof input !== 'object' || !exactString.safeParse(input.nativeUserId).success)
    invalid();
  const hasTenant = Object.prototype.hasOwnProperty.call(input, 'tenantId');
  if (hasTenant && !exactString.safeParse(input.tenantId).success) invalid();
  return Object.freeze({
    nativeUserId: input.nativeUserId,
    provider: input.provider,
    idOnTheSource: input.idOnTheSource,
    createdAt:
      input.createdAt instanceof Date ? new Date(input.createdAt.getTime()) : input.createdAt,
    ...(hasTenant ? { tenantId: input.tenantId } : {}),
  });
}
function assertLeafPrincipal(principal: LeafNativeNamespacePrincipal): string {
  if (
    !nativeId.test(principal.nativeUserId) ||
    principal.provider !== 'leaf' ||
    typeof principal.idOnTheSource !== 'string' ||
    !principal.idOnTheSource.trim() ||
    principal.idOnTheSource.includes('\0')
  )
    invalid();
  return timestamp(principal.createdAt);
}
function bindingDigest(principal: LeafNativeNamespacePrincipal): string {
  return createHash('sha256')
    .update(
      JSON.stringify([principal.nativeUserId, principal.provider, principal.idOnTheSource]),
      'utf8',
    )
    .digest('hex');
}
function parseAuthority(bytes: Uint8Array, expectedSha: string): AuthorityDocument {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maximumBytes) invalid();
  const ownedBytes = Buffer.from(bytes);
  const actual = createHash('sha256').update(ownedBytes).digest();
  if (!timingSafeEqual(actual, Buffer.from(expectedSha, 'hex'))) invalid();
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(ownedBytes);
    value = JSON.parse(text);
  } catch {
    return invalid();
  }
  // Bound parsing work before Zod traverses the array, not merely after it reports a size issue.
  if (
    typeof value !== 'object' ||
    value === null ||
    !('entries' in value) ||
    !Array.isArray(value.entries) ||
    value.entries.length > maximumEntries
  )
    invalid();
  const parsed = authoritySchema.safeParse(value);
  if (!parsed.success) invalid();
  // The strict schema fixes nesting depth before serialization; compact JSON also rejects duplicate keys.
  if (JSON.stringify(value) !== text) invalid();
  const ids = new Set(parsed.data.entries.map((entry) => entry.nativeUserId));
  if (ids.size !== parsed.data.entries.length) invalid();
  return parsed.data;
}

/** No history lookup or namespace guessing: only operator-pinned proof or the verified current leaf document. */
export function createLeafNativeNamespaceAuthority(
  options: LeafNativeNamespaceAuthorityOptions,
): LeafNativeNamespaceAuthority {
  const pending = new Map<string, Promise<AuthorityDocument>>();
  let cached: { key: string; document: AuthorityDocument } | undefined;
  const load = (file: string, pin: string): Promise<AuthorityDocument> => {
    const key = JSON.stringify([file, pin]);
    if (cached?.key === key) return Promise.resolve(cached.document);
    const active = pending.get(key);
    if (active) return active;
    const promise = Promise.resolve().then(async (): Promise<AuthorityDocument> => {
      try {
        const document = parseAuthority(await options.readAuthority(file), pin);
        cached = { key, document };
        return document;
      } catch (error) {
        if (error instanceof NativeNamespaceAuthorityError) throw error;
        return unavailable();
      } finally {
        pending.delete(key);
      }
    });
    pending.set(key, promise);
    return promise;
  };
  return {
    async resolve(principal: LeafNativeNamespacePrincipal): Promise<NativeDataScope | undefined> {
      const captured = capturePrincipal(principal);
      const hasTenant = Object.prototype.hasOwnProperty.call(captured, 'tenantId');
      let raw: unknown;
      try {
        raw = await options.loadConfig();
      } catch {
        return unavailable();
      }
      const loaded = loadedConfigSchema.safeParse(raw);
      if (!loaded.success) invalid();
      let document: AuthorityDocument | undefined;
      const configured = loaded.data.config?.leafNativeNamespaces;
      if (configured !== undefined) {
        const parsed = configuredAuthoritySchema.safeParse(configured);
        if (!parsed.success || !exactString.safeParse(options.businessTenantId).success) invalid();
        document = await load(parsed.data.authorityFile, parsed.data.authoritySha256);
        if (document.businessTenantId !== options.businessTenantId) invalid();
      }
      const entry = document?.entries.find((item) => item.nativeUserId === captured.nativeUserId);
      if (entry) {
        const createdAt = assertLeafPrincipal(captured);
        if (
          !hasTenant ||
          captured.tenantId !== entry.expectedIdentityTenantId ||
          createdAt !== entry.originalUserCreatedAt ||
          bindingDigest(captured) !== entry.bindingDigest
        )
          invalid();
        return Object.freeze({ kind: 'absent' });
      }
      if (!hasTenant && captured.provider === 'leaf') {
        assertLeafPrincipal(captured);
        return Object.freeze({ kind: 'absent' });
      }
      return undefined;
    },
  };
}

/** Uses existing private data storage without a new mount. The operator-only config byte pin is the authority anchor. */
export async function readLeafNativeNamespaceAuthorityFile(path: string): Promise<Uint8Array> {
  if (!authorityPath.test(path)) invalid();
  if (typeof constants.O_NOFOLLOW !== 'number') unavailable();
  try {
    const segments = path.slice(1).split('/');
    let current = '';
    let leaf: BigIntStats | undefined;
    for (const [index, segment] of segments.entries()) {
      current += '/' + segment;
      const stat = await fs.lstat(current, { bigint: true });
      if (stat.isSymbolicLink() || (await fs.realpath(current)) !== current) invalid();
      if (index < segments.length - 1 ? !stat.isDirectory() : !stat.isFile()) invalid();
      leaf = stat;
    }
    if (!leaf || leaf.size > BigInt(maximumBytes)) invalid();
    const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat({ bigint: true });
      if (
        !opened.isFile() ||
        opened.size > BigInt(maximumBytes) ||
        opened.dev !== leaf.dev ||
        opened.ino !== leaf.ino
      )
        invalid();
      const buffer = Buffer.alloc(maximumBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const result = await handle.read(buffer, length, buffer.length - length, length);
        if (!result.bytesRead) break;
        length += result.bytesRead;
      }
      if (length > maximumBytes || (await fs.realpath(path)) !== path) invalid();
      return buffer.subarray(0, length);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof NativeNamespaceAuthorityError) throw error;
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ELOOP') invalid();
    return unavailable();
  }
}
