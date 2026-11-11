import { createHash, randomUUID } from 'node:crypto';
import { createResourceLockMethods } from './resourceLock';

export interface PrivateEmailMemoryLockScope {
  tenantId?: string;
  userId: string;
  conversationId: string;
}

const LOCK_TTL_MS = 120_000;
const LOCK_WAIT_MS = 15_000;
const LOCK_POLL_MS = 50;

/** The same owner/conversation key serializes email protection and automatic Memory delivery. */
function lockKey(scope: PrivateEmailMemoryLockScope): string {
  const identity = JSON.stringify([scope.tenantId ?? null, scope.userId, scope.conversationId]);
  return `memory-source:${createHash('sha256').update(identity).digest('hex')}`;
}

/**
 * Keeps private-email classification ordered before reading email content and sending Memory
 * sources. The persistent lease lets independent API processes participate in the same fence.
 */
export async function withPrivateEmailMemoryLock<T>(
  mongoose: typeof import('mongoose'),
  scope: PrivateEmailMemoryLockScope,
  operation: (fence: () => Promise<void>, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const locks = createResourceLockMethods(mongoose);
  const lock = { key: lockKey(scope), ownerId: randomUUID() };
  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = false;

  while (!acquired) {
    acquired = await locks.acquireResourceLock({
      ...lock,
      ttlMs: LOCK_TTL_MS,
      readyWaitMs: Math.max(0, deadline - Date.now()),
    });
    if (acquired) break;
    if (Date.now() >= deadline) throw new Error('PRIVATE_EMAIL_MEMORY_LOCK_BUSY');
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }

  let lost = false;
  const controller = new AbortController();
  const renew = async () => {
    if (lost || !(await locks.renewResourceLock({ ...lock, ttlMs: LOCK_TTL_MS }))) {
      lost = true;
      controller.abort(new Error('PRIVATE_EMAIL_MEMORY_LOCK_LOST'));
      throw new Error('PRIVATE_EMAIL_MEMORY_LOCK_LOST');
    }
  };
  const heartbeat = setInterval(() => {
    void renew().catch(() => {
      lost = true;
      controller.abort(new Error('PRIVATE_EMAIL_MEMORY_LOCK_LOST'));
    });
  }, LOCK_TTL_MS / 3);

  try {
    const result = await operation(renew, controller.signal);
    if (lost) throw new Error('PRIVATE_EMAIL_MEMORY_LOCK_LOST');
    return result;
  } finally {
    clearInterval(heartbeat);
    await locks.releaseResourceLock(lock);
  }
}
