import { logger } from '@librechat/data-schemas';
import type { SkillSyncConfig } from 'librechat-data-provider';
import type { GitHubSkillSyncRunner } from './github';
import { registerShutdownTask } from '~/app/shutdown';

const NODE_TIMER_MAX_MS = 2147483647;
const SKILL_SYNC_MIN_INTERVAL_MINUTES = 5;
export const SKILL_SYNC_MAX_TIMER_INTERVAL_MINUTES: number = Math.floor(NODE_TIMER_MAX_MS / 60_000);

type MaybePromise<T> = T | Promise<T>;

export type GitHubSkillSyncScheduler = {
  stop: () => Promise<void>;
};

function normalizeIntervalMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 60;
  }
  return Math.min(
    SKILL_SYNC_MAX_TIMER_INTERVAL_MINUTES,
    Math.max(SKILL_SYNC_MIN_INTERVAL_MINUTES, Math.floor(value)),
  );
}

function getSources(config: SkillSyncConfig | undefined) {
  const sources = config?.github?.sources;
  return Array.isArray(sources) ? sources : [];
}

export function startGitHubSkillSyncScheduler(params: {
  getConfig: () => MaybePromise<SkillSyncConfig | undefined>;
  runner: GitHubSkillSyncRunner;
}): GitHubSkillSyncScheduler {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void> | null = null;
  let activeRunController: AbortController | null = null;
  let activeTick: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;

  const getConfig = async (): Promise<SkillSyncConfig | undefined> => {
    try {
      return await params.getConfig();
    } catch (error) {
      logger.error('[GitHubSkillSync] Failed to load scheduler config:', error);
      return undefined;
    }
  };

  const scheduleNext = (config: SkillSyncConfig | undefined) => {
    if (stopped) {
      return;
    }
    const delayMs = normalizeIntervalMinutes(config?.github?.intervalMinutes) * 60 * 1000;
    timer = setTimeout(() => {
      void tick().catch((error) => {
        logger.error('[GitHubSkillSync] Scheduled tick failed:', error);
      });
    }, delayMs);
    timer.unref?.();
  };

  const runOnce = (failureMessage: string): Promise<void> => {
    if (activeRun) {
      return activeRun;
    }
    const controller = new AbortController();
    activeRunController = controller;
    const run = Promise.resolve()
      .then(() => params.runner.runOnce({ signal: controller.signal }))
      .then(() => undefined)
      .catch((error) => {
        if (controller.signal.aborted) {
          const isExpectedCancellation =
            error === controller.signal.reason ||
            (typeof error === 'object' &&
              error !== null &&
              (('code' in error && error.code === 'SYNC_CANCELLED') ||
                ('cause' in error && error.cause === controller.signal.reason)));
          if (isExpectedCancellation) {
            return;
          }
          throw error;
        }
        logger.error(`[GitHubSkillSync] ${failureMessage}:`, error);
      })
      .finally(() => {
        if (activeRunController === controller) {
          activeRunController = null;
        }
        if (activeRun === run) {
          activeRun = null;
        }
      });
    activeRun = run;
    return run;
  };

  const runIfEnabled = async () => {
    const config = await getConfig();
    const github = config?.github;
    if (stopped || !github?.enabled || getSources(config).length === 0) {
      return config;
    }
    await runOnce('Scheduled run failed');
    return stopped ? config : getConfig();
  };

  async function tick() {
    if (stopped) {
      return;
    }
    const work = (async () => {
      const config = await runIfEnabled();
      scheduleNext(config);
    })();
    const tracked = work.finally(() => {
      if (activeTick === tracked) {
        activeTick = null;
      }
    });
    // The timer cannot await this promise. Observe its rejection to avoid an
    // unhandled-rejection event; stop() still awaits the original promise and
    // forwards shutdown-time failures to the shutdown coordinator.
    void tracked.catch(() => undefined);
    activeTick = tracked;
    await tracked;
  }

  const initialization = (async () => {
    const config = await getConfig();
    if (stopped) {
      return;
    }
    scheduleNext(config);
    if (config?.github?.enabled && config.github.runOnStartup && getSources(config).length > 0) {
      await runOnce('Scheduled startup run failed');
    }
  })();

  const scheduler: GitHubSkillSyncScheduler = {
    stop: () => {
      if (stopPromise) {
        return stopPromise;
      }
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      activeRunController?.abort(new Error('GitHub skill sync stopped during shutdown'));
      stopPromise = (async () => {
        await initialization;
        if (activeTick) {
          await activeTick;
        }
        if (activeRun) {
          await activeRun;
        }
      })();
      return stopPromise;
    },
  };

  registerShutdownTask('github skill sync scheduler', () => scheduler.stop());

  return scheduler;
}
