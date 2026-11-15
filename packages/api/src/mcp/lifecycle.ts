import type { CapabilityRunEndReason } from './capabilityHub';

type Cleanup = (reason: CapabilityRunEndReason) => Promise<void>;
type JobCleanups = {
  callbacks: Set<Cleanup>;
  onAbort: () => void;
  finishing?: Promise<void>;
  reason?: CapabilityRunEndReason;
};
const cleanups = new WeakMap<AbortSignal, JobCleanups>();
const sealed = new WeakSet<AbortSignal>();

/** No new runtime may attach once terminal cleanup has started. */
export function isCapabilityHubJobSealed(signal: AbortSignal): boolean {
  return sealed.has(signal);
}

/** Register process-local Browser cleanup against the job-owned abort signal. */
export function registerCapabilityHubJobCleanup(signal: AbortSignal, cleanup: Cleanup): () => void {
  if (sealed.has(signal)) throw new Error('CAPABILITY_RUN_REVOKED');
  let entry = cleanups.get(signal);
  if (!entry) {
    const onAbort = () => {
      const reason = signal.reason?.name === 'TimeoutError' ? 'timed_out' : 'cancelled';
      void finishCapabilityHubJob(signal, reason).catch(() => {});
    };
    entry = { callbacks: new Set(), onAbort };
    cleanups.set(signal, entry);
    signal.addEventListener('abort', onAbort, { once: true });
  }
  if (entry.finishing) throw new Error('CAPABILITY_RUN_REVOKED');
  entry.callbacks.add(cleanup);
  if (signal.aborted) entry.onAbort();
  const registered = entry;
  return () => registered.callbacks.delete(cleanup);
}

/** Drain run cleanup once; serialize owners because Browser close grants are single-use. */
export function finishCapabilityHubJob(
  signal: AbortSignal,
  reason: CapabilityRunEndReason,
): Promise<void> {
  sealed.add(signal);
  const entry = cleanups.get(signal);
  if (!entry) return Promise.resolve();
  if (entry.reason && entry.reason !== reason)
    return Promise.reject(new Error('CAPABILITY_CLEANUP_FAILED'));
  entry.reason = reason;
  if (entry.finishing) return entry.finishing;
  const callbacks = [...entry.callbacks];
  entry.finishing = Promise.resolve()
    .then(async () => {
      let failed = false;
      for (const callback of callbacks) {
        try {
          await callback(reason);
          entry.callbacks.delete(callback);
        } catch {
          failed = true;
        }
      }
      if (failed) throw new Error('CAPABILITY_CLEANUP_FAILED');
    })
    .then(
      () => {
        if (cleanups.get(signal) === entry) cleanups.delete(signal);
        signal.removeEventListener('abort', entry.onAbort);
      },
      (error: unknown) => {
        entry.finishing = undefined;
        throw error;
      },
    );
  return entry.finishing;
}
