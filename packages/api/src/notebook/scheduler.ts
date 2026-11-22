import { logger, runAsSystem, tenantStorage, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import {
  notebookDailyLogScheduleSchema,
  leafFeaturePermissionsSchema,
  PermissionTypes,
} from 'librechat-data-provider';
import type { NativeDataScope, NotebookDailyOwner } from '@librechat/data-schemas';
import type { TNotebookDailyLogScheduleConfig } from 'librechat-data-provider';
import type { LeafNativeNamespaceAuthority } from '../leaf/login/namespace';
import type { DailyLogInput, DailyLogResult } from './daily';
import { getSafeErrorMetadata } from '~/utils/errors';
import { registerShutdownTask } from '~/app/shutdown';

const POLL_INTERVAL_MS = 60_000;
const OWNER_ID_PATTERN = /^[a-f\d]{24}$/i;

export type { NotebookDailyOwner } from '@librechat/data-schemas';

export interface NotebookDailySchedulerDependencies {
  resolveNativeDataScope?: LeafNativeNamespaceAuthority['resolve'];
  processPendingDailyLogRevocations?: () => Promise<{ complete: boolean; processed: number }>;
  listOwners: (afterId: string | undefined, limit: number) => Promise<NotebookDailyOwner[]>;
  getRole: (
    roleName: string,
  ) => Promise<{ permissions?: Record<string, unknown> } | null | undefined>;
  generate: (input: DailyLogInput) => Promise<DailyLogResult>;
}

export interface NotebookDailyScheduler {
  stop: () => Promise<void>;
}

export interface NotebookDailyRunResult {
  ownersScanned: number;
  ownersAuthorized: number;
  snapshotsCreated: number;
  snapshotsExisting: number;
  emptyDays: number;
  failedOwners: number;
  complete: boolean;
}

function localDateAndMinute(date: Date, timezone: string): { day: string; minute: number } {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((value) => value.type === type)?.value;
  const year = part('year');
  const month = part('month');
  const day = part('day');
  const hour = Number(part('hour'));
  const minute = Number(part('minute'));
  if (!year || !month || !day || !Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new Error('NOTEBOOK_DAILY_CLOCK_INVALID');
  }
  return { day: `${year}-${month}-${day}`, minute: hour * 60 + minute };
}

function previousDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function isAuthorized(role: { permissions?: Record<string, unknown> } | null | undefined): boolean {
  const parsed = leafFeaturePermissionsSchema.safeParse(
    role?.permissions?.[PermissionTypes.LEAF_NOTEBOOK],
  );
  return (
    parsed.success &&
    parsed.data.USE === true &&
    parsed.data.READ === true &&
    parsed.data.CREATE === true
  );
}

/**
 * Creates an immutable daily journal for every current user whose role permits Notebook use and
 * creation. User pages and each owner execution run under explicit system/tenant/user contexts;
 * role lookup or source-write failures are surfaced in the result so the scheduler retries.
 */
export async function captureNotebookDailyLogs(
  input: { day: string; timezone: string; batchSize: number; signal?: AbortSignal },
  deps: NotebookDailySchedulerDependencies,
): Promise<NotebookDailyRunResult> {
  const result: NotebookDailyRunResult = {
    ownersScanned: 0,
    ownersAuthorized: 0,
    snapshotsCreated: 0,
    snapshotsExisting: 0,
    emptyDays: 0,
    failedOwners: 0,
    complete: true,
  };
  let afterId: string | undefined;
  const roleCache = new Map<
    string,
    Promise<Awaited<ReturnType<NotebookDailySchedulerDependencies['getRole']>>>
  >();

  while (!input.signal?.aborted) {
    let owners: NotebookDailyOwner[];
    try {
      owners = await runAsSystem(async () => deps.listOwners(afterId, input.batchSize));
    } catch (error) {
      logger.error(
        '[notebook/daily] Could not load the next owner page:',
        getSafeErrorMetadata(error),
      );
      result.complete = false;
      return result;
    }
    if (owners.length > input.batchSize) {
      logger.error('[notebook/daily] Owner page exceeded its configured bound.');
      result.complete = false;
      return result;
    }
    if (owners.length === 0) break;
    result.ownersScanned += owners.length;

    for (const owner of owners) {
      if (input.signal?.aborted) break;
      if (
        !OWNER_ID_PATTERN.test(owner.id) ||
        typeof owner.role !== 'string' ||
        !owner.role.trim() ||
        owner.tenantId === SYSTEM_TENANT_ID
      ) {
        logger.error('[notebook/daily] Skipped an owner with invalid identity context.');
        result.failedOwners += 1;
        result.complete = false;
        continue;
      }

      let nativeDataScope: NativeDataScope | undefined;
      try {
        nativeDataScope = await tenantStorage.run(
          {
            ...(typeof owner.tenantId === 'string' ? { tenantId: owner.tenantId } : {}),
            userId: owner.id,
          },
          async () =>
            deps.resolveNativeDataScope?.({
              nativeUserId: owner.id,
              ...(Object.prototype.hasOwnProperty.call(owner, 'tenantId')
                ? { tenantId: owner.tenantId }
                : {}),
              provider: owner.provider,
              idOnTheSource: owner.idOnTheSource,
              createdAt: owner.createdAt,
            }),
        );
        if (
          Object.prototype.hasOwnProperty.call(owner, 'tenantId') &&
          (typeof owner.tenantId !== 'string' ||
            owner.tenantId.trim() !== owner.tenantId ||
            !owner.tenantId)
        ) {
          throw new Error('NOTEBOOK_DAILY_OWNER_TENANT_INVALID');
        }
      } catch {
        logger.error('[notebook/daily] Native namespace authority failed for an owner.');
        result.failedOwners += 1;
        result.complete = false;
        continue;
      }

      const roleCacheKey = JSON.stringify([owner.tenantId ?? null, owner.role]);
      let rolePromise = roleCache.get(roleCacheKey);
      if (!rolePromise) {
        rolePromise = tenantStorage.run(
          owner.tenantId ? { tenantId: owner.tenantId } : {},
          async () => deps.getRole(owner.role),
        );
        roleCache.set(roleCacheKey, rolePromise);
      }
      try {
        const role = await rolePromise;
        if (!isAuthorized(role)) continue;
      } catch (error) {
        logger.error('[notebook/daily] Notebook role lookup failed:', getSafeErrorMetadata(error));
        result.failedOwners += 1;
        result.complete = false;
        continue;
      }
      result.ownersAuthorized += 1;

      try {
        const generated = await tenantStorage.run(
          {
            ...(owner.tenantId ? { tenantId: owner.tenantId } : {}),
            userId: owner.id,
            nativeDataScope,
          },
          async () =>
            deps.generate({ ownerId: owner.id, day: input.day, timezone: input.timezone }),
        );
        if (generated.status === 'created') result.snapshotsCreated += 1;
        else if (generated.status === 'existing') result.snapshotsExisting += 1;
        else if (generated.status === 'empty') result.emptyDays += 1;
        else throw new Error('DAILY_LOG_RESULT_INVALID');
      } catch (error) {
        logger.error('[notebook/daily] Snapshot failed for owner:', {
          ownerId: owner.id,
          ...getSafeErrorMetadata(error),
        });
        result.failedOwners += 1;
        result.complete = false;
      }
    }
    if (owners.length < input.batchSize) break;
    const nextAfterId = owners[owners.length - 1]?.id;
    if (!nextAfterId || (afterId && nextAfterId <= afterId)) {
      logger.error('[notebook/daily] Owner pagination did not advance.');
      result.complete = false;
      return result;
    }
    afterId = nextAfterId;
  }

  if (input.signal?.aborted) result.complete = false;
  return result;
}

/** Starts a server-owned daily scheduler; users do not have to open Notebook or press a button. */
export function startNotebookDailyScheduler(params: {
  config?: Partial<TNotebookDailyLogScheduleConfig> | null;
  runDay: (input: { day: string; timezone: string; signal: AbortSignal }) => Promise<boolean>;
  now?: () => Date;
}): NotebookDailyScheduler {
  const parsed = notebookDailyLogScheduleSchema.safeParse(params.config ?? {});
  if (!parsed.success) {
    logger.error(
      '[notebook/daily] Invalid schedule configuration; automatic generation is disabled.',
    );
    return { stop: async () => {} };
  }
  const schedule = parsed.data;
  if (!schedule.enabled) {
    logger.info('[notebook/daily] Automatic generation is disabled by configuration.');
    return { stop: async () => {} };
  }

  let timezone: string;
  try {
    timezone = new Intl.DateTimeFormat('en', { timeZone: schedule.timezone }).resolvedOptions()
      .timeZone;
  } catch {
    logger.error('[notebook/daily] Invalid schedule timezone; automatic generation is disabled.');
    return { stop: async () => {} };
  }

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<boolean> | undefined;
  let activeController: AbortController | undefined;
  let lastCompletedScheduleDay: string | undefined;
  let pendingScheduleDay: string | undefined;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let stopPromise: Promise<void> | undefined;
  const now = params.now ?? (() => new Date());
  const scheduledMinute = schedule.hour * 60 + schedule.minute;

  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      const current = now();
      const local = localDateAndMinute(current, timezone);
      const nextScheduleDay = lastCompletedScheduleDay
        ? nextDay(lastCompletedScheduleDay)
        : local.day;
      const hasReachedScheduleDay =
        nextScheduleDay < local.day ||
        (nextScheduleDay === local.day && local.minute >= scheduledMinute);
      if (pendingScheduleDay === undefined && hasReachedScheduleDay) {
        pendingScheduleDay = nextScheduleDay;
      }
      if (
        pendingScheduleDay !== undefined &&
        !activeRun &&
        current.getTime() - lastAttemptAt >= schedule.retryIntervalMs
      ) {
        const scheduleDay = pendingScheduleDay;
        lastAttemptAt = current.getTime();
        const controller = new AbortController();
        activeController = controller;
        const run = Promise.resolve().then(() =>
          params.runDay({ day: previousDay(scheduleDay), timezone, signal: controller.signal }),
        );
        activeRun = run;
        try {
          if (await run) {
            lastCompletedScheduleDay = scheduleDay;
            pendingScheduleDay = undefined;
            logger.info(
              `[notebook/daily] Automatic snapshot pass completed for ${previousDay(scheduleDay)}.`,
            );
          } else {
            logger.warn(
              `[notebook/daily] Automatic snapshot pass was incomplete for ${previousDay(scheduleDay)}; it will retry.`,
            );
          }
        } catch (error) {
          logger.error('[notebook/daily] Automatic snapshot pass failed; it will retry.', {
            code:
              typeof error === 'object' && error !== null && 'code' in error
                ? String(error.code)
                : 'DAILY_LOG_SCHEDULE_FAILED',
          });
        } finally {
          if (activeRun === run) activeRun = undefined;
          if (activeController === controller) activeController = undefined;
        }
      }
    } catch (error) {
      logger.error('[notebook/daily] Scheduler tick failed; it will retry.', {
        code:
          typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : 'DAILY_LOG_SCHEDULER_TICK_FAILED',
      });
    }
    if (!stopped) {
      timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
      timer.unref?.();
    }
  };

  void tick();
  const scheduler: NotebookDailyScheduler = {
    stop: () => {
      if (stopPromise) return stopPromise;
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      activeController?.abort(new Error('Notebook daily scheduler stopped during shutdown'));
      stopPromise = (async () => {
        await activeRun;
      })();
      return stopPromise;
    },
  };
  registerShutdownTask('Notebook daily log scheduler', () => scheduler.stop());
  return scheduler;
}

/** Retries durable source-revocation cleanup even when Daily Log generation is disabled. */
export function startNotebookDailyRevocationWorker(
  processPending: () => Promise<{ complete: boolean; processed: number }>,
): NotebookDailyScheduler {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;

  const tick = (): void => {
    if (stopped) return;
    const run = Promise.resolve()
      .then(() => runAsSystem(processPending))
      .then((result) => {
        if (!result.complete) {
          logger.warn('[notebook/daily] Revocation cleanup remains pending; it will retry.');
        }
      })
      .catch((error) => {
        logger.error(
          '[notebook/daily] Revocation outbox processing failed:',
          getSafeErrorMetadata(error),
        );
      })
      .finally(() => {
        if (activeRun === run) activeRun = undefined;
        if (!stopped) {
          timer = setTimeout(tick, POLL_INTERVAL_MS);
          timer.unref?.();
        }
      });
    activeRun = run;
  };

  tick();
  const worker: NotebookDailyScheduler = {
    stop: () => {
      if (stopPromise) return stopPromise;
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      stopPromise = (async () => {
        await activeRun;
      })();
      return stopPromise;
    },
  };
  registerShutdownTask('Notebook daily log revocation worker', () => worker.stop());
  return worker;
}

/** Shared run adapter for hosts that provide their own database-backed owner and model methods. */
export function createNotebookDailyRunDay(
  config: TNotebookDailyLogScheduleConfig,
  deps: NotebookDailySchedulerDependencies,
): (input: { day: string; timezone: string; signal: AbortSignal }) => Promise<boolean> {
  return async ({ day, timezone, signal }) => {
    const result = await captureNotebookDailyLogs(
      { day, timezone, batchSize: config.batchSize, signal },
      deps,
    );
    logger.info('[notebook/daily] Daily capture results:', {
      day,
      timezone,
      ownersScanned: result.ownersScanned,
      ownersAuthorized: result.ownersAuthorized,
      snapshotsCreated: result.snapshotsCreated,
      snapshotsExisting: result.snapshotsExisting,
      emptyDays: result.emptyDays,
      failedOwners: result.failedOwners,
      complete: result.complete,
    });
    return result.complete;
  };
}
