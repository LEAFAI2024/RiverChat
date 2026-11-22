export interface VoiceReadiness {
  ensure: () => Promise<void>;
  stop: () => Promise<void>;
}

/** Retry voice-specific storage initialization without duplicating concurrent attempts. */
export function createVoiceReadiness(initialize: () => Promise<void>): VoiceReadiness {
  let ready = false;
  let stopping = false;
  let pending: Promise<void> | undefined;
  let retryAt = 0;

  const ensure = (): Promise<void> => {
    if (stopping) return Promise.reject(new Error('VOICE_STORAGE_STOPPING'));
    if (ready) return Promise.resolve();
    if (pending) return pending;
    if (Date.now() < retryAt) return Promise.reject(new Error('VOICE_STORAGE_RETRY_PENDING'));
    pending = Promise.resolve()
      .then(initialize)
      .then(() => {
        if (stopping) throw new Error('VOICE_STORAGE_STOPPING');
        ready = true;
      })
      .catch((error: unknown) => {
        retryAt = Date.now() + 1000;
        throw error;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
  const stop = async (): Promise<void> => {
    stopping = true;
    await pending?.catch(() => undefined);
  };
  return { ensure, stop };
}
