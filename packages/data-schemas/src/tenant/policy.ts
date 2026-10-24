import { getTenantId, getNativeDataScope, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import logger from '~/config/winston';

/**
 * Engine-neutral tenant-isolation policy.
 *
 * Every rule that decides what tenant scoping means lives here as a pure
 * function over plain objects. Storage engines bind these rules to their own
 * query surface (see `~/models/plugins/tenantIsolation` for the Mongoose
 * binding); no rule in this module may reference an engine's types.
 */

/** Resolved tenant scope for the current async context. */
export type TenantScope =
  | { readonly kind: 'scoped'; readonly tenantId: string; readonly enforced?: true }
  | { readonly kind: 'absent' }
  | { readonly kind: 'system' }
  | { readonly kind: 'unscoped' };

export type TenantDomain = 'identity' | 'native';
export type TenantPredicate = {
  tenantId: string | { $exists: false } | { $in: [string, null, ''] };
};

/** A document-shaped payload the policy may stamp or inspect. */
export type TenantDocument = Record<string, unknown> & { tenantId?: unknown };

/** An update payload expressed with MongoDB-style mutation operators. */
export type TenantUpdate = Record<string, unknown>;

/**
 * How a payload carrying `tenantId` is handled.
 *
 * - `guard` — a cross-tenant value throws; a matching value is stripped.
 * - `strip` — every value is stripped silently, never throws.
 */
export type TenantMutationMode = 'guard' | 'strip';

export class TenantIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantIsolationError';
  }
}

const SYSTEM_SCOPE: TenantScope = { kind: 'system' };
const UNSCOPED: TenantScope = { kind: 'unscoped' };

const VALUE_OPERATORS = ['$set', '$setOnInsert'] as const;
const STRIP_OPERATORS = ['$unset', '$rename'] as const;

let strictMode: boolean | undefined;

/** True when `TENANT_ISOLATION_STRICT=true`, i.e. missing context fails closed. */
export function isTenantIsolationStrict(): boolean {
  return (strictMode ??= process.env.TENANT_ISOLATION_STRICT === 'true');
}

/** Resets the cached strict-mode flag. Exposed for test teardown only. */
export function resetTenantStrictCache(): void {
  strictMode = undefined;
}

export function warnOnInvalidStrictSetting(): void {
  const raw = process.env.TENANT_ISOLATION_STRICT;
  if (raw && raw !== 'true' && raw !== 'false') {
    logger.warn(
      `[TenantIsolation] TENANT_ISOLATION_STRICT="${raw}" ` +
        'is not "true" or "false"; defaulting to non-strict mode.',
    );
  }
}

/**
 * Reads the tenant scope without enforcing strict mode.
 * Use for guards that run after a scoping check has already fired.
 */
export function currentTenantScope(domain: TenantDomain = 'identity'): TenantScope {
  const tenantId = getTenantId();
  if (tenantId === SYSTEM_TENANT_ID) return SYSTEM_SCOPE;
  if (domain === 'native') {
    const native = getNativeDataScope();
    if (native?.kind === 'absent') return { kind: 'absent' };
    if (native !== undefined) {
      if (
        native?.kind !== 'tenant' ||
        !native.tenantId ||
        native.tenantId.trim() !== native.tenantId ||
        native.tenantId === SYSTEM_TENANT_ID
      ) {
        throw new TenantIsolationError('NATIVE_DATA_SCOPE_INVALID');
      }
      return { kind: 'scoped', tenantId: native.tenantId, enforced: true };
    }
  }
  if (!tenantId) {
    return UNSCOPED;
  }
  return { kind: 'scoped', tenantId };
}

/**
 * Reads the tenant scope, failing closed when strict mode is on and no
 * context is active. `operation` names the caller in the thrown message.
 */
export function resolveTenantScope(
  operation: string,
  domain: TenantDomain = 'identity',
): TenantScope {
  const scope = currentTenantScope(domain);
  if (scope.kind === 'unscoped' && isTenantIsolationStrict()) {
    throw new TenantIsolationError(
      `[TenantIsolation] ${operation} attempted without tenant context in strict mode`,
    );
  }
  return scope;
}

/** The filter fragment that restricts reads and writes to the active tenant. */
export function tenantFilter(scope: TenantScope): TenantPredicate | undefined {
  if (scope.kind === 'absent') return { tenantId: { $exists: false } };
  return scope.kind === 'scoped' ? { tenantId: scope.tenantId } : undefined;
}

/**
 * MongoDB upserts copy filter equalities into inserted documents, outside update guards.
 * Explicit absence permits no tenant constraint or an exact missing-field predicate;
 * preserve caller/owner filters rather than silently rewriting their meaning.
 */
export function assertNativeUpsertFilter(
  scope: TenantScope,
  filter: Readonly<Record<string, unknown>>,
  upsert: boolean | undefined,
): void {
  if (scope.kind !== 'absent' || !upsert) return;
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const inspect = (value: Readonly<Record<string, unknown>>): void => {
    for (const [key, condition] of Object.entries(value)) {
      if (key === 'tenantId' || key.startsWith('tenantId.')) {
        if (
          key !== 'tenantId' ||
          !isRecord(condition) ||
          Object.keys(condition).length !== 1 ||
          condition.$exists !== false
        )
          throw new TenantIsolationError('NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN');
      }
      if (key === '$and' || key === '$or' || key === '$nor') {
        if (!Array.isArray(condition))
          throw new TenantIsolationError('NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN');
        for (const child of condition) {
          if (!isRecord(child))
            throw new TenantIsolationError('NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN');
          inspect(child);
        }
      }
    }
  };
  inspect(filter);
}

/** Result of sanitizing an update payload against the active scope. */
export interface TenantMutationResult {
  /** The payload to send to the engine — the input itself when nothing changed. */
  readonly update: TenantUpdate;
  /** True when sanitizing removed every remaining instruction. */
  readonly emptied: boolean;
  /** True when the payload differs from the input and must be written back. */
  readonly changed: boolean;
}

/** Explicit native authority rejects tenant mutations rather than silently dropping them. */
function assertNativeUpdate(scope: TenantScope, update: TenantUpdate): void {
  if (Array.isArray(update)) throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
  const tenantPath = (key: string): boolean => key === 'tenantId' || key.startsWith('tenantId.');
  const allowed = (operator: string, key: string, value: unknown): boolean => {
    if (key !== 'tenantId' || !['$set', '$setOnInsert', 'tenantId'].includes(operator))
      return false;
    // Undefined has no stored BSON field; normalization below removes the assignment.
    if (scope.kind === 'absent') return value === undefined;
    return scope.kind === 'scoped' && value === scope.tenantId;
  };
  for (const [operator, payload] of Object.entries(update)) {
    if (tenantPath(operator) && !allowed(operator, operator, payload)) {
      throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
    }
    if (payload === null || typeof payload !== 'object') continue;
    for (const [key, value] of Object.entries(payload)) {
      if (
        (tenantPath(key) && !allowed(operator, key, value)) ||
        (operator === '$rename' && typeof value === 'string' && tenantPath(value))
      ) {
        throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
      }
    }
  }
}

/**
 * Removes caller-supplied `tenantId` from an update payload — top level and
 * inside mutation operators. Application code never controls `tenantId`.
 *
 * `guard` mode leaves system-scoped payloads untouched: a deliberate
 * cross-tenant operation is the one caller allowed to set `tenantId`.
 * `strip` mode ignores the scope and always strips.
 *
 * Copy-on-write: the input is never mutated, and the same reference is
 * returned when there was nothing to strip.
 */
export function sanitizeTenantMutation(
  scope: TenantScope,
  update: TenantUpdate | null | undefined,
  mode: TenantMutationMode,
): TenantMutationResult {
  if (update && (scope.kind === 'absent' || (scope.kind === 'scoped' && scope.enforced))) {
    assertNativeUpdate(scope, update);
  }
  if (!update) {
    return { update: {}, emptied: false, changed: false };
  }

  if (mode === 'guard' && scope.kind === 'system') {
    return { update, emptied: false, changed: false };
  }

  let next: TenantUpdate | null = null;
  const draft = (): TenantUpdate => (next ??= { ...update });

  for (const operator of VALUE_OPERATORS) {
    const payload = update[operator] as Record<string, unknown> | undefined;
    if (!payload || !('tenantId' in payload)) {
      continue;
    }
    assertSameTenant(scope, payload.tenantId, mode);
    const { tenantId: _stripped, ...rest } = payload;
    writeOperator(draft(), operator, rest);
  }

  for (const operator of STRIP_OPERATORS) {
    const payload = update[operator] as Record<string, unknown> | undefined;
    if (!payload || !('tenantId' in payload)) {
      continue;
    }
    const { tenantId: _stripped, ...rest } = payload;
    writeOperator(draft(), operator, rest);
  }

  if ('tenantId' in update) {
    assertSameTenant(scope, update.tenantId, mode);
    delete draft().tenantId;
  }

  const result = next ?? update;
  return {
    update: result,
    emptied: Object.keys(result).length === 0,
    changed: next != null,
  };
}

function writeOperator(
  target: TenantUpdate,
  operator: string,
  rest: Record<string, unknown>,
): void {
  if (Object.keys(rest).length === 0) {
    delete target[operator];
    return;
  }
  target[operator] = rest;
}

function assertSameTenant(scope: TenantScope, value: unknown, mode: TenantMutationMode): void {
  if (mode === 'strip') {
    return;
  }
  if (scope.kind === 'scoped' && value !== scope.tenantId) {
    throw new TenantIsolationError(
      '[TenantIsolation] Cross-tenant tenantId mutation is not allowed',
    );
  }
}

/**
 * Validates a whole-document replacement and stamps the active tenant onto it.
 *
 * Copy-on-write, like `sanitizeTenantMutation`. A replacement that names any
 * tenant other than the active one is refused — including when no context is
 * active, where no `tenantId` may be asserted at all.
 */
export function scopeReplacement(
  scope: TenantScope,
  replacement: TenantDocument | null | undefined,
): { readonly replacement: TenantDocument | null; readonly changed: boolean } {
  if (!replacement || scope.kind === 'system') {
    return { replacement: replacement ?? null, changed: false };
  }

  if (scope.kind === 'absent') {
    if (replacement.tenantId !== undefined)
      throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
    if ('tenantId' in replacement) {
      const { tenantId: _tenantId, ...rest } = replacement;
      return { replacement: rest, changed: true };
    }
    return { replacement, changed: false };
  }
  const tenantId = scope.kind === 'scoped' ? scope.tenantId : undefined;

  if ('tenantId' in replacement && replacement.tenantId !== tenantId) {
    throw new TenantIsolationError(
      '[TenantIsolation] Modifying tenantId via replacement is not allowed',
    );
  }

  if (tenantId && !('tenantId' in replacement)) {
    return { replacement: { ...replacement, tenantId }, changed: true };
  }

  return { replacement, changed: false };
}

/**
 * The predicate a `save()` must carry for an already-persisted document, which
 * would otherwise be filtered on identity alone.
 *
 * The legacy alternatives make pre-tenancy rows claimable while keeping the
 * claim atomic: once one tenant stamps the row, another tenant's save no longer
 * matches. `tenantIdModified` reflects caller changes before the save hook
 * stamps a legacy row.
 */
export function tenantWritePredicate(
  scope: TenantScope,
  tenantIdModified: boolean,
  tenantId: unknown,
): TenantPredicate | undefined {
  if (scope.kind === 'absent') {
    if (tenantId !== undefined) throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
    return { tenantId: { $exists: false } };
  }
  if (
    tenantIdModified &&
    scope.kind !== 'system' &&
    (scope.kind !== 'scoped' || tenantId !== scope.tenantId)
  ) {
    throw new TenantIsolationError(
      '[TenantIsolation] Cross-tenant tenantId mutation is not allowed',
    );
  }
  if (scope.kind !== 'scoped') {
    return undefined;
  }
  return scope.enforced
    ? { tenantId: scope.tenantId }
    : { tenantId: { $in: [scope.tenantId, null, ''] } };
}

/**
 * Stamps the active tenant onto a document being inserted.
 *
 * A document that already names a different tenant is refused in strict mode
 * and passed through otherwise, preserving pre-tenancy backfill behaviour.
 * Mutates in place — insert paths own the documents they hand us.
 */
export function stampTenantOnDocument(scope: TenantScope, document: TenantDocument): void {
  if (scope.kind === 'absent') {
    if (document.tenantId !== undefined)
      throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
    return;
  }
  if (scope.kind !== 'scoped') {
    return;
  }
  if (scope.enforced && document.tenantId !== undefined && document.tenantId !== scope.tenantId)
    throw new TenantIsolationError('NATIVE_TENANT_MUTATION_FORBIDDEN');
  if (!document.tenantId) {
    document.tenantId = scope.tenantId;
    return;
  }
  if (isTenantIsolationStrict() && document.tenantId !== scope.tenantId) {
    throw new TenantIsolationError(
      '[TenantIsolation] Document tenantId does not match current tenant context',
    );
  }
}
