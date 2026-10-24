import type { AnyBulkWriteOperation, Model, MongooseBulkWriteOptions } from 'mongoose';
import type { BulkWriteResult } from 'mongodb';
import type { TenantScope, TenantUpdate } from '~/tenant/policy';
import {
  resolveTenantScope,
  scopeReplacement,
  stampTenantOnDocument,
  resetTenantStrictCache,
  sanitizeTenantMutation,
  isTenantIsolationStrict,
  assertNativeUpsertFilter,
} from '~/tenant/policy';
import { getTenantDomain } from '~/models/plugins/tenantIsolation';
import logger from '~/config/winston';

/** Resets the cached strict-mode flag. Exposed for test teardown only. */
export function _resetBulkWriteStrictCache(): void {
  resetTenantStrictCache();
}

/**
 * Tenant-safe wrapper around Mongoose `Model.bulkWrite()`.
 *
 * Mongoose's `bulkWrite` does not trigger schema-level middleware hooks, so the
 * `applyTenantIsolation` plugin cannot intercept it. This wrapper:
 *
 * 1. **Sanitizes** every update document by stripping `tenantId` unconditionally
 *    (both top-level and inside `$set`/`$unset`/`$setOnInsert`/`$rename`).
 * 2. **Injects** `tenantId` into operation filters and insert documents when a
 *    tenant context is active.
 *
 * The legacy identity domain retains its existing stripping behavior. Explicit
 * native authority instead rejects namespace mutation during preparation, before
 * any operation is dispatched. Both paths share the model's immutable domain marker.
 *
 * Behavior:
 * - **Explicit native absence**: exact missing-field filters; namespace writes rejected.
 * - **tenantId present** (normal request): sanitize + inject into filters/documents.
 * - **SYSTEM_TENANT_ID**: sanitize only, skip injection (cross-tenant system op).
 * - **No tenantId + strict mode**: throws (fail-closed, same as the plugin).
 * - **No tenantId + non-strict**: sanitize only, no injection (backward compat).
 */
export async function tenantSafeBulkWrite<T>(
  model: Model<T>,
  ops: AnyBulkWriteOperation[],
  options?: MongooseBulkWriteOptions,
): Promise<BulkWriteResult> {
  const scope = resolveTenantScope(
    `bulkWrite on ${model.modelName}`,
    getTenantDomain(model.schema),
  );

  // Validate the entire batch before dispatch; no invalid tail can leave earlier inserts behind.
  const sanitized = ops
    .map((op) => sanitizeBulkOp(op, scope))
    .filter((op): op is AnyBulkWriteOperation => op != null);

  const prepared = sanitized.map((op) => scopeBulkOp(op, scope));

  return prepared.length > 0 ? model.bulkWrite(prepared, options) : EMPTY_BULK_RESULT;
}

/** Returned when all ops are dropped after sanitization. Single shared instance. */
const EMPTY_BULK_RESULT = Object.freeze({
  insertedCount: 0,
  matchedCount: 0,
  modifiedCount: 0,
  deletedCount: 0,
  upsertedCount: 0,
  upsertedIds: {},
  insertedIds: {},
}) as unknown as BulkWriteResult;

/** Validate upsert filters before stripping updates, including operations that become empty. */
function sanitizeBulkOp(
  op: AnyBulkWriteOperation,
  scope: TenantScope,
): AnyBulkWriteOperation | null {
  if ('updateOne' in op) {
    const { update, ...rest } = op.updateOne;
    assertNativeUpsertFilter(scope, rest.filter, rest.upsert);
    const result = sanitizeTenantMutation(scope, update as TenantUpdate, 'strip');
    return result.emptied ? null : { updateOne: { ...rest, update: result.update } };
  }

  if ('updateMany' in op) {
    const { update, ...rest } = op.updateMany;
    assertNativeUpsertFilter(scope, rest.filter, rest.upsert);
    const result = sanitizeTenantMutation(scope, update as TenantUpdate, 'strip');
    return result.emptied ? null : { updateMany: { ...rest, update: result.update } };
  }

  if ('replaceOne' in op)
    assertNativeUpsertFilter(scope, op.replaceOne.filter, op.replaceOne.upsert);
  return op;
}

function scopeBulkOp(op: AnyBulkWriteOperation, scope: TenantScope): AnyBulkWriteOperation {
  if (scope.kind === 'absent') return scopeAbsentBulkOp(op);
  if (scope.kind !== 'scoped') return op;
  if (scope.enforced && 'insertOne' in op) {
    stampTenantOnDocument(scope, { ...op.insertOne.document });
  }
  if (scope.enforced && 'replaceOne' in op) {
    scopeReplacement(scope, op.replaceOne.replacement);
  }
  return injectTenantId(op, scope.tenantId);
}

function scopeAbsentBulkOp(op: AnyBulkWriteOperation): AnyBulkWriteOperation {
  if ('insertOne' in op) {
    const document = { ...op.insertOne.document };
    stampTenantOnDocument({ kind: 'absent' }, document);
    delete document.tenantId;
    return { insertOne: { ...op.insertOne, document } };
  }
  if ('replaceOne' in op) {
    const { filter, replacement, ...rest } = op.replaceOne;
    const scoped = scopeReplacement({ kind: 'absent' }, replacement);
    if (!scoped.replacement) throw new Error('NATIVE_REPLACEMENT_REQUIRED');
    return {
      replaceOne: {
        ...rest,
        filter: { $and: [filter, { tenantId: { $exists: false } }] },
        replacement: scoped.replacement,
      },
    };
  }
  if ('updateOne' in op)
    return {
      updateOne: {
        ...op.updateOne,
        filter: { $and: [op.updateOne.filter, { tenantId: { $exists: false } }] },
      },
    };
  if ('updateMany' in op)
    return {
      updateMany: {
        ...op.updateMany,
        filter: { $and: [op.updateMany.filter, { tenantId: { $exists: false } }] },
      },
    };
  if ('deleteOne' in op)
    return {
      deleteOne: {
        ...op.deleteOne,
        filter: { $and: [op.deleteOne.filter, { tenantId: { $exists: false } }] },
      },
    };
  if ('deleteMany' in op)
    return {
      deleteMany: {
        ...op.deleteMany,
        filter: { $and: [op.deleteMany.filter, { tenantId: { $exists: false } }] },
      },
    };
  throw new Error('NATIVE_BULK_OPERATION_UNSUPPORTED');
}

/**
 * Injects tenantId into every operation's filter and document.
 * Assumes update payloads have already been sanitized by `sanitizeBulkOp`.
 * Returns a new operation object — does not mutate the original.
 */
function injectTenantId(op: AnyBulkWriteOperation, tenantId: string): AnyBulkWriteOperation {
  if ('insertOne' in op) {
    return { insertOne: { document: { ...op.insertOne.document, tenantId } } };
  }

  if ('updateOne' in op) {
    const { filter, ...rest } = op.updateOne;
    return { updateOne: { ...rest, filter: { ...filter, tenantId } } };
  }

  if ('updateMany' in op) {
    const { filter, ...rest } = op.updateMany;
    return { updateMany: { ...rest, filter: { ...filter, tenantId } } };
  }

  if ('deleteOne' in op) {
    const { filter, ...rest } = op.deleteOne;
    return { deleteOne: { ...rest, filter: { ...filter, tenantId } } };
  }

  if ('deleteMany' in op) {
    const { filter, ...rest } = op.deleteMany;
    return { deleteMany: { ...rest, filter: { ...filter, tenantId } } };
  }

  if ('replaceOne' in op) {
    const { filter, replacement, ...rest } = op.replaceOne;
    return {
      replaceOne: {
        ...rest,
        filter: { ...filter, tenantId },
        replacement: { ...replacement, tenantId },
      },
    };
  }

  if (isTenantIsolationStrict()) {
    throw new Error(
      '[TenantIsolation] Unknown bulkWrite operation type in strict mode — refusing to pass through without tenant injection',
    );
  }
  logger.warn(
    '[tenantSafeBulkWrite] Unknown bulk op type, passing through without tenant injection',
  );
  return op;
}
