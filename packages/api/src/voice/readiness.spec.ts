import { createVoiceReadiness } from './readiness';

afterEach(() => jest.useRealTimers());

it('retries after a transient failure, then shares the ready result', async () => {
  jest.useFakeTimers();
  const initialize = jest
    .fn()
    .mockRejectedValueOnce(new Error('db down'))
    .mockResolvedValue(undefined);
  const readiness = createVoiceReadiness(initialize);
  await expect(readiness.ensure()).rejects.toThrow('db down');
  await expect(readiness.ensure()).rejects.toThrow('VOICE_STORAGE_RETRY_PENDING');
  expect(initialize).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1000);
  await expect(readiness.ensure()).resolves.toBeUndefined();
  await expect(readiness.ensure()).resolves.toBeUndefined();
  expect(initialize).toHaveBeenCalledTimes(2);
});

it('shares one concurrent initialization between routes and cleanup', async () => {
  let finish!: () => void;
  const initialize = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const readiness = createVoiceReadiness(initialize);
  const calls = [readiness.ensure(), readiness.ensure(), readiness.ensure()];
  await Promise.resolve();
  expect(initialize).toHaveBeenCalledTimes(1);
  finish();
  await expect(Promise.all(calls)).resolves.toEqual([undefined, undefined, undefined]);
});

it('does not become ready after shutdown or start a new retry', async () => {
  let finish!: () => void;
  const initialize = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const readiness = createVoiceReadiness(initialize);
  const running = readiness.ensure();
  await Promise.resolve();
  const stopped = readiness.stop();
  finish();
  await expect(running).rejects.toThrow('VOICE_STORAGE_STOPPING');
  await stopped;
  await expect(readiness.ensure()).rejects.toThrow('VOICE_STORAGE_STOPPING');
  expect(initialize).toHaveBeenCalledTimes(1);
});

it('does not report ready when its upstream dependency continues to fail', async () => {
  jest.useFakeTimers();
  const initialize = jest.fn().mockRejectedValue(new Error('upstream unavailable'));
  const readiness = createVoiceReadiness(initialize);
  await expect(readiness.ensure()).rejects.toThrow('upstream unavailable');
  jest.advanceTimersByTime(1000);
  await expect(readiness.ensure()).rejects.toThrow('upstream unavailable');
  expect(initialize).toHaveBeenCalledTimes(2);
});
