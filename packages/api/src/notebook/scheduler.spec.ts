import { Permissions, PermissionTypes } from 'librechat-data-provider';
import { getTenantId, getUserId, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import { createLeafNativeScopeResolver } from '../leaf/login/scopeResolution';
import { getNativeDataScope } from '@librechat/data-schemas';
import type { DailyLogInput } from './daily';
import {
  captureNotebookDailyLogs,
  startNotebookDailyRevocationWorker,
  startNotebookDailyScheduler,
} from './scheduler';
import { __resetShutdownStateForTests } from '~/app/shutdown';

const TENANT_A = 'tenant-a';
const OWNER_A = '64b000000000000000000001';
const OWNER_B = '64b000000000000000000002';
const OWNER_C = '64b000000000000000000003';

describe('Notebook automatic daily logs', () => {
  beforeEach(() => {
    __resetShutdownStateForTests();
  });

  afterEach(() => {
    jest.useRealTimers();
    __resetShutdownStateForTests();
  });

  it('generates only for users whose current role can use, read, and create Notebook records', async () => {
    const observedRoleTenants: Array<string | undefined> = [];
    const generatedContexts: Array<{
      id: string;
      tenantId: string | undefined;
      userId: string | undefined;
    }> = [];
    const listOwners = jest
      .fn()
      .mockImplementation(async (afterId: string | undefined, limit: number) => {
        expect(getTenantId()).toBe(SYSTEM_TENANT_ID);
        expect(limit).toBe(2);
        if (afterId === undefined) {
          return [
            { id: OWNER_A, role: 'EDITOR', tenantId: TENANT_A },
            { id: OWNER_B, role: 'VIEWER', tenantId: TENANT_A },
          ];
        }
        if (afterId === OWNER_B) return [{ id: OWNER_C, role: 'EDITOR' }];
        return [];
      });
    const getRole = jest.fn(async (roleName: string) => {
      observedRoleTenants.push(getTenantId());
      return {
        permissions: {
          [PermissionTypes.LEAF_NOTEBOOK]:
            roleName === 'EDITOR'
              ? {
                  [Permissions.USE]: true,
                  [Permissions.READ]: true,
                  [Permissions.CREATE]: true,
                }
              : { [Permissions.USE]: true, [Permissions.READ]: true, [Permissions.CREATE]: false },
        },
      };
    });
    const generate = jest.fn(async (input: DailyLogInput) => {
      generatedContexts.push({
        id: input.ownerId,
        tenantId: getTenantId(),
        userId: getUserId(),
      });
      if (input.ownerId === OWNER_C) {
        throw Object.assign(new Error('private diagnostic'), { code: 'DAILY_LOG_WRITE_FAILED' });
      }
      return {
        status: 'empty' as const,
        day: input.day,
        timezone: input.timezone,
        capturedAt: '2026-10-19T00:05:00.000Z',
      };
    });

    const result = await captureNotebookDailyLogs(
      { day: '2026-10-18', timezone: 'Asia/Singapore', batchSize: 2 },
      { listOwners, getRole, generate },
    );

    expect(result).toMatchObject({
      ownersScanned: 3,
      ownersAuthorized: 2,
      emptyDays: 1,
      failedOwners: 1,
      complete: false,
    });
    expect(observedRoleTenants).toEqual([TENANT_A, TENANT_A, undefined]);
    expect(generatedContexts).toEqual([
      { id: OWNER_A, tenantId: TENANT_A, userId: OWNER_A },
      { id: OWNER_C, tenantId: undefined, userId: OWNER_C },
    ]);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('retries durable Daily Log revocations under system scope while generation is disabled', async () => {
    jest.useFakeTimers();
    const processPendingDailyLogRevocations = jest.fn().mockImplementation(async () => {
      expect(getTenantId()).toBe(SYSTEM_TENANT_ID);
      return { complete: false, processed: 1 };
    });
    const worker = startNotebookDailyRevocationWorker(processPendingDailyLogRevocations);
    await jest.advanceTimersByTimeAsync(0);
    expect(processPendingDailyLogRevocations).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(processPendingDailyLogRevocations).toHaveBeenCalledTimes(2);
    await worker.stop();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('runs the previous local day once after the configured time and retries incomplete runs', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-18T16:04:00.000Z'));
    const runDay = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const scheduler = startNotebookDailyScheduler({
      config: {
        enabled: true,
        timezone: 'Asia/Singapore',
        hour: 0,
        minute: 5,
        retryIntervalMs: 300_000,
        batchSize: 10,
      },
      runDay,
    });

    await jest.advanceTimersByTimeAsync(60_000);
    expect(runDay).toHaveBeenCalledTimes(1);
    expect(runDay).toHaveBeenLastCalledWith({
      day: '2026-10-18',
      timezone: 'Asia/Singapore',
      signal: expect.any(AbortSignal),
    });

    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(runDay).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(runDay).toHaveBeenCalledTimes(2);

    await scheduler.stop();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('retries the unfinished scheduled day before advancing after midnight', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-18T16:04:00.000Z'));
    const runDay = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const scheduler = startNotebookDailyScheduler({
      config: {
        enabled: true,
        timezone: 'Asia/Singapore',
        hour: 0,
        minute: 5,
        retryIntervalMs: 300_000,
        batchSize: 10,
      },
      runDay,
    });

    await jest.advanceTimersByTimeAsync(60_000);
    expect(runDay).toHaveBeenCalledTimes(1);
    jest.setSystemTime(new Date('2026-10-20T16:05:00.000Z'));
    await jest.advanceTimersByTimeAsync(60_000);

    expect(runDay).toHaveBeenCalledTimes(2);
    expect(runDay.mock.calls.map(([input]) => input.day)).toEqual(['2026-10-18', '2026-10-18']);
    await scheduler.stop();
  });

  it('does not start when explicitly disabled', async () => {
    jest.useFakeTimers();
    const runDay = jest.fn();
    const scheduler = startNotebookDailyScheduler({
      config: { enabled: false },
      runDay,
    });

    await jest.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(runDay).not.toHaveBeenCalled();
    await scheduler.stop();
  });
});

describe('shared DB rollout resolver in Notebook background work', () => {
  it.each(['registered', 'unregistered', 'pending-identity', 'failure'] as const)(
    'uses the same authority and fail-closed result as requests (%s)',
    async (state) => {
      const legacy = { resolve: jest.fn(async () => undefined) };
      const authority = createLeafNativeScopeResolver({
        mode: 'registered-first',
        legacy,
        lookup: async () => {
          if (state === 'failure') throw new Error('DB_UNAVAILABLE');
          if (state === 'registered') return { state, scope: { kind: 'absent' } };
          return { state };
        },
      });
      const generate = jest.fn(async (input: DailyLogInput) => {
        expect(getTenantId()).toBe(TENANT_A);
        expect(getUserId()).toBe(OWNER_A);
        expect(getNativeDataScope()).toEqual(
          state === 'registered' ? { kind: 'absent' } : { kind: 'tenant', tenantId: TENANT_A },
        );
        return {
          status: 'empty' as const,
          day: input.day,
          timezone: input.timezone,
          capturedAt: '2026-10-19T00:05:00.000Z',
        };
      });
      const result = await captureNotebookDailyLogs(
        { day: '2026-10-18', timezone: 'UTC', batchSize: 2 },
        {
          listOwners: async (after) =>
            after
              ? []
              : [
                  {
                    id: OWNER_A,
                    role: 'EDITOR',
                    tenantId: TENANT_A,
                    provider: 'leaf',
                    idOnTheSource: 'verified-source',
                    createdAt: new Date('2026-01-01T00:00:00.000Z'),
                  },
                ],
          getRole: async () => ({
            permissions: {
              [PermissionTypes.LEAF_NOTEBOOK]: {
                USE: true,
                READ: true,
                CREATE: true,
              },
            },
          }),
          resolveNativeDataScope: authority.resolve,
          generate,
        },
      );
      const allowed = state === 'registered' || state === 'unregistered';
      expect(result.complete).toBe(allowed);
      expect(result.failedOwners).toBe(allowed ? 0 : 1);
      expect(generate).toHaveBeenCalledTimes(allowed ? 1 : 0);
      expect(legacy.resolve).toHaveBeenCalledTimes(state === 'unregistered' ? 1 : 0);
    },
  );
});
