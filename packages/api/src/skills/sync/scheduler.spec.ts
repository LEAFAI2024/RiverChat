import type { SkillSyncConfig } from 'librechat-data-provider';
import { logger } from '@librechat/data-schemas';
import type { GitHubSkillSyncRunner } from './github';
import { SKILL_SYNC_MAX_TIMER_INTERVAL_MINUTES, startGitHubSkillSyncScheduler } from './scheduler';
import { __resetShutdownStateForTests } from '~/app/shutdown';

const source = {
  id: 'librechat-skills',
  owner: 'LibreChat',
  repo: 'skills',
  ref: 'main',
  paths: ['skills'],
  credentialKey: 'github-skills-prod',
};

function config(intervalMinutes: number, enabled = true) {
  return {
    github: {
      enabled,
      intervalMinutes,
      runOnStartup: false,
      sources: [source],
    },
  } satisfies SkillSyncConfig;
}

function runner(): GitHubSkillSyncRunner {
  return {
    getStatus: jest.fn(),
    runOnce: jest.fn(async () => ({ status: 'completed', sources: [] })),
  } as unknown as GitHubSkillSyncRunner;
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('startGitHubSkillSyncScheduler', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    __resetShutdownStateForTests();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    __resetShutdownStateForTests();
  });

  it('clamps oversized intervals before scheduling a timer', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const scheduler = startGitHubSkillSyncScheduler({
      getConfig: () => config(Number.MAX_SAFE_INTEGER),
      runner: runner(),
    });

    await flushPromises();

    expect(setTimeoutSpy).toHaveBeenLastCalledWith(
      expect.any(Function),
      SKILL_SYNC_MAX_TIMER_INTERVAL_MINUTES * 60 * 1000,
    );
    scheduler.stop();
  });

  it('uses fresh config when scheduling the next run', async () => {
    let intervalMinutes = 5;
    const skillRunner = runner();
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const scheduler = startGitHubSkillSyncScheduler({
      getConfig: () => config(intervalMinutes),
      runner: skillRunner,
    });
    await flushPromises();

    intervalMinutes = 10;
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
    await flushPromises();

    expect(skillRunner.runOnce).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), 10 * 60 * 1000);
    scheduler.stop();
  });

  it('waits for pending startup configuration and does not schedule or run after stop', async () => {
    let resolveConfig: (value: SkillSyncConfig) => void = () => undefined;
    const pendingConfig = new Promise<SkillSyncConfig>((resolve) => {
      resolveConfig = resolve;
    });
    const skillRunner = runner();
    const scheduler = startGitHubSkillSyncScheduler({
      getConfig: () => pendingConfig,
      runner: skillRunner,
    });
    let stopResolved = false;
    const stopping = scheduler.stop().then(() => {
      stopResolved = true;
    });

    await flushPromises();
    expect(stopResolved).toBe(false);

    resolveConfig({
      github: {
        ...config(5).github,
        runOnStartup: true,
      },
    });
    await stopping;

    expect(skillRunner.runOnce).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('aborts and awaits a single in-flight startup run before stopping', async () => {
    const timerCountBeforeStart = jest.getTimerCount();
    let observedSignal: AbortSignal | undefined;
    const skillRunner: GitHubSkillSyncRunner = {
      getStatus: jest.fn(),
      runOnce: jest.fn((options?: { signal?: AbortSignal }) => {
        const { signal } = options ?? {};
        observedSignal = signal;
        return new Promise((_, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(signal.reason),
            { once: true },
          );
        });
      }),
    };
    const scheduler = startGitHubSkillSyncScheduler({
      getConfig: () => ({
        github: {
          ...config(5).github,
          runOnStartup: true,
        },
      }),
      runner: skillRunner,
    });

    await flushPromises();
    expect(skillRunner.runOnce).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(5 * 60 * 1000);
    await flushPromises();
    expect(skillRunner.runOnce).toHaveBeenCalledTimes(1);

    let stopResolved = false;
    const stopping = scheduler.stop().then(() => {
      stopResolved = true;
    });
    expect(observedSignal?.aborted).toBe(true);
    await stopping;

    expect(stopResolved).toBe(true);
    expect(jest.getTimerCount()).toBe(timerCountBeforeStart);
  });

  it('propagates a cleanup failure that rejects after shutdown aborts the startup run', async () => {
    const timerCountBeforeStart = jest.getTimerCount();
    const cleanupError = new Error('releaseLock failed');
    const skillRunner: GitHubSkillSyncRunner = {
      getStatus: jest.fn(),
      runOnce: jest.fn((options?: { signal?: AbortSignal }) => {
        const signal = options?.signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(cleanupError), { once: true });
        });
      }),
    };
    const scheduler = startGitHubSkillSyncScheduler({
      getConfig: () => ({
        github: {
          ...config(5).github,
          runOnStartup: true,
        },
      }),
      runner: skillRunner,
    });

    await flushPromises();
    expect(skillRunner.runOnce).toHaveBeenCalledTimes(1);

    const stopping = scheduler.stop();

    await expect(stopping).rejects.toBe(cleanupError);
    expect(jest.getTimerCount()).toBe(timerCountBeforeStart);
  });

  it('observes a timer tick rejection while stop still receives its cleanup failure', async () => {
    const cleanupError = new Error('timer run cleanup failed');
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
    const loggerError = jest.spyOn(logger, 'error');
    const skillRunner: GitHubSkillSyncRunner = {
      getStatus: jest.fn(),
      runOnce: jest.fn((options?: { signal?: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(cleanupError), { once: true });
        });
      }),
    };
    const scheduler = startGitHubSkillSyncScheduler({
      getConfig: () => config(5),
      runner: skillRunner,
    });

    await flushPromises();
    expect(skillRunner.runOnce).not.toHaveBeenCalled();
    const schedulerTimerIndex = setTimeoutSpy.mock.calls.findIndex(
      ([, delay]) => delay === 5 * 60 * 1000,
    );
    expect(schedulerTimerIndex).toBeGreaterThanOrEqual(0);
    const schedulerTimer = setTimeoutSpy.mock.results[schedulerTimerIndex]?.value;
    jest.advanceTimersByTime(5 * 60 * 1000);
    await flushPromises();
    expect(skillRunner.runOnce).toHaveBeenCalledTimes(1);

    await expect(scheduler.stop()).rejects.toBe(cleanupError);
    await flushPromises();

    expect(loggerError).toHaveBeenCalledWith(
      '[GitHubSkillSync] Scheduled tick failed:',
      cleanupError,
    );
    expect(clearTimeoutSpy).toHaveBeenCalledWith(schedulerTimer);
  });
});
