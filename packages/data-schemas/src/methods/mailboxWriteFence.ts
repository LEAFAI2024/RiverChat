import { randomBytes } from 'node:crypto';
import { createMailboxWriteFenceModel } from '~/models/mailboxWriteFence';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export class MailboxWriteFenceUnavailableError extends Error {
  readonly code = 'MAILBOX_WRITE_FENCE_UNAVAILABLE';
  constructor() {
    super('MAILBOX_WRITE_FENCE_UNAVAILABLE');
  }
}

class MailboxWriteFenceReleaseError extends Error {
  readonly code = 'MAILBOX_WRITE_FENCE_RELEASE_FAILED';
  constructor(
    readonly operationError: unknown,
    readonly releaseError: unknown,
  ) {
    super('MAILBOX_WRITE_FENCE_RELEASE_FAILED');
  }
}

/** Serializes writers only when every active version uses this same fence. */
function createFenceInfrastructure(mongoose: typeof import('mongoose')) {
  const Fence: ReturnType<typeof createMailboxWriteFenceModel> =
    createMailboxWriteFenceModel(mongoose);
  let indexReady: Promise<void> | undefined;
  async function ensureIndex(): Promise<void> {
    indexReady ??= (async () => {
      await Fence.init();
      const indexes = await Fence.listIndexes();
      const valid = indexes.some(
        (index) =>
          index.unique === true &&
          index.sparse !== true &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          index.key.tenantId === 1 &&
          Object.keys(index.key).length === 1,
      );
      if (!valid) throw new Error('MAILBOX_WRITE_FENCE_INDEX_MISSING');
    })();
    try {
      await indexReady;
    } catch (error) {
      indexReady = undefined;
      throw error;
    }
  }

  async function validate(tenantId: string): Promise<void> {
    const activeTenantId = getTenantId();
    if (!activeTenantId || activeTenantId === SYSTEM_TENANT_ID || activeTenantId !== tenantId) {
      throw new Error('MAILBOX_WRITE_FENCE_CONTEXT_INVALID');
    }
    await ensureIndex();
  }
  return { Fence, validate };
}

export function createMailboxWriteFence(mongoose: typeof import('mongoose')) {
  const { Fence, validate } = createFenceInfrastructure(mongoose);
  return async <T>(tenantId: string, operation: () => Promise<T>): Promise<T> => {
    await validate(tenantId);
    const token = randomBytes(32).toString('base64url');
    const acquired = await Fence.findOneAndUpdate(
      { tenantId, state: 'ready', lockToken: { $exists: false } },
      { $set: { lockToken: token } },
      { new: true },
    )
      .select('_id')
      .exec();
    if (!acquired) throw new MailboxWriteFenceUnavailableError();
    let operationOutcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      operationOutcome = { ok: true, value: await operation() };
    } catch (error) {
      operationOutcome = { ok: false, error };
    }
    let releaseOutcome: { ok: true } | { ok: false; error: unknown };
    try {
      const released = await Fence.updateOne(
        { tenantId, state: 'ready', lockToken: token },
        { $unset: { lockToken: 1 } },
      ).exec();
      releaseOutcome =
        released.modifiedCount === 1
          ? { ok: true }
          : { ok: false, error: new Error('MAILBOX_WRITE_FENCE_RELEASE_FAILED') };
    } catch (error) {
      releaseOutcome = { ok: false, error };
    }
    if (!releaseOutcome.ok) {
      if (!operationOutcome.ok) {
        throw new MailboxWriteFenceReleaseError(operationOutcome.error, releaseOutcome.error);
      }
      throw releaseOutcome.error;
    }
    if (!operationOutcome.ok) throw operationOutcome.error;
    return operationOutcome.value;
  };
}

/** Internal cutover primitive: establish a blocked fence; old writers must already be stopped. */
export function createMailboxWriteBlocker(mongoose: typeof import('mongoose')) {
  const { Fence, validate } = createFenceInfrastructure(mongoose);
  return async (tenantId: string): Promise<void> => {
    await validate(tenantId);
    const current = await Fence.findOne({ tenantId }).select('state +lockToken').lean().exec();
    if (!current) {
      try {
        await Fence.create({ tenantId, state: 'blocked' });
        return;
      } catch (error) {
        const duplicateKey =
          typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
        if (!duplicateKey) throw error;
        const raced = await Fence.findOne({ tenantId }).select('state +lockToken').lean().exec();
        if (raced?.state === 'blocked' && !Object.prototype.hasOwnProperty.call(raced, 'lockToken'))
          return;
        if (!raced) throw error;
        throw new MailboxWriteFenceUnavailableError();
      }
    }
    if (current.state === 'blocked' && !Object.prototype.hasOwnProperty.call(current, 'lockToken'))
      return;
    if (current.state !== 'ready' || Object.prototype.hasOwnProperty.call(current, 'lockToken')) {
      throw new MailboxWriteFenceUnavailableError();
    }
    const result = await Fence.updateOne(
      { tenantId, state: 'ready', lockToken: { $exists: false } },
      { $set: { state: 'blocked' } },
    ).exec();
    if (result.modifiedCount === 1) return;
    const raced = await Fence.findOne({ tenantId }).select('state +lockToken').lean().exec();
    if (raced?.state === 'blocked' && !Object.prototype.hasOwnProperty.call(raced, 'lockToken'))
      return;
    throw new MailboxWriteFenceUnavailableError();
  };
}
