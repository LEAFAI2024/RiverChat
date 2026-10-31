/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import type { LeafRefreshReason, LeafRefreshResponse } from 'librechat-data-provider';
import { dailyDue, lockRefresh, refreshAccount } from './lifecycle';

const response = (requestId: string): LeafRefreshResponse => ({
  requestId,
  reason: 'open',
  success: true,
  groups: [],
});
describe('account refresh coordination', () => {
  test('concurrent foreground/open share a single network attempt', async () => {
    const account = randomUUID();
    let finish!: (value: LeafRefreshResponse) => void;
    const send = jest.fn(
      () =>
        new Promise<LeafRefreshResponse>((resolve) => {
          finish = resolve;
        }),
    );
    const a = refreshAccount(account, 'open', send, 0);
    const b = refreshAccount(account, 'foreground', send, 0);
    expect(a).toBe(b);
    finish(response('fixed'));
    await a;
    expect(send).toHaveBeenCalledTimes(1);
    expect(dailyDue(account, 12 * 3600000 - 1)).toBe(false);
    expect(dailyDue(account, 12 * 3600000)).toBe(true);
  });
  test('failed attempts do not advance daily successful verification', async () => {
    const account = randomUUID();
    await expect(
      refreshAccount(account, 'manual', async () => ({ ...response('fixed'), success: false }), 10),
    ).rejects.toThrow('LEAF_REFRESH_FAILED');
    expect(dailyDue(account, 20)).toBe(true);
  });
  test('fully failed automatic refreshes retry after a short cooldown instead of twelve hours', async () => {
    const account = randomUUID();
    const failed = jest.fn(async (request: { reason: LeafRefreshReason; requestId: string }) => ({
      ...response(request.requestId),
      reason: request.reason,
      success: false,
      groups: [],
    }));
    await expect(refreshAccount(account, 'open', failed, 0)).rejects.toThrow('LEAF_REFRESH_FAILED');
    await expect(refreshAccount(account, 'daily', failed, 4 * 60 * 1000)).rejects.toThrow(
      'LEAF_REFRESH_COOLDOWN',
    );
    await expect(refreshAccount(account, 'daily', failed, 5 * 60 * 1000)).rejects.toThrow(
      'LEAF_REFRESH_FAILED',
    );
    expect(failed).toHaveBeenCalledTimes(2);
    lockRefresh(account);
  });
  test('completed mixed Group checks expose failure and automatic retries share the cooldown', async () => {
    const account = randomUUID();
    const send = jest.fn(async (request: { reason: LeafRefreshReason; requestId: string }) => ({
      ...response(request.requestId),
      reason: request.reason,
      success: false,
      groups: [
        { groupId: '764', success: true, version: 'AR-synthetic' },
        { groupId: '20', success: false, errorCode: 'ACCESS_IDENTITY_MISMATCH' },
      ],
    }));
    await expect(refreshAccount(account, 'open', send, 0)).rejects.toThrow('LEAF_REFRESH_FAILED');
    expect(dailyDue(account, 60000)).toBe(false);
    expect(dailyDue(account, 12 * 3600000)).toBe(true);
    await expect(refreshAccount(account, 'manual', send, 6000)).rejects.toThrow(
      'LEAF_REFRESH_FAILED',
    );
    for (const reason of ['reconnect', 'foreground'] as const)
      await expect(refreshAccount(account, reason, send, 12000)).rejects.toThrow(
        'LEAF_REFRESH_COOLDOWN',
      );
    expect(send).toHaveBeenCalledTimes(2);
    lockRefresh(account);
    expect(dailyDue(account, 6001)).toBe(true);
  });
  test('open, foreground, and reconnect share a twelve-hour automatic cooldown', async () => {
    const account = randomUUID();
    const send = jest.fn(async (request: { reason: LeafRefreshReason; requestId: string }) => ({
      ...response(request.requestId),
      reason: request.reason,
    }));
    await refreshAccount(account, 'open', send, 0);
    await expect(refreshAccount(account, 'reconnect', send, 11 * 60 * 60 * 1000)).rejects.toThrow(
      'LEAF_REFRESH_COOLDOWN',
    );
    await refreshAccount(account, 'foreground', send, 12 * 60 * 60 * 1000);
    expect(send).toHaveBeenCalledTimes(2);
    lockRefresh(account);
  });
  test('manual refresh reports transport error and can be retried immediately', async () => {
    const account = randomUUID();
    await expect(
      refreshAccount(
        account,
        'manual',
        async () => {
          throw new Error('network failed');
        },
        0,
      ),
    ).rejects.toThrow('network failed');
    expect((await refreshAccount(account, 'manual', async () => response('new'), 0)).success).toBe(
      true,
    );
  });
  test('logout invalidates an old refresh result', async () => {
    const account = randomUUID();
    let finish!: (value: LeafRefreshResponse) => void;
    const pending = refreshAccount(
      account,
      'open',
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      0,
    );
    lockRefresh(account);
    finish(response('old'));
    await expect(pending).rejects.toThrow('LEAF_CACHE_LOCKED');
    expect(dailyDue(account, 100)).toBe(true);
  });
  test('a failed request from a locked session cannot restore its retry cooldown', async () => {
    const account = randomUUID();
    let reject!: (error: Error) => void;
    const pending = refreshAccount(
      account,
      'open',
      () =>
        new Promise<LeafRefreshResponse>((_resolve, rejectRequest) => {
          reject = rejectRequest;
        }),
      0,
    );
    lockRefresh(account);
    reject(new Error('stale request failed'));
    await expect(pending).rejects.toThrow('stale request failed');
    const send = jest.fn(async () => response('fresh'));
    await expect(refreshAccount(account, 'open', send, 1)).resolves.toMatchObject({
      success: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    lockRefresh(account);
  });
  test('high-risk verification cannot borrow an ordinary running refresh', async () => {
    const account = randomUUID();
    let finish!: (value: LeafRefreshResponse) => void;
    const ordinary = refreshAccount(
      account,
      'open',
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      0,
    );
    const send = jest.fn(async (request: { reason: LeafRefreshReason; requestId: string }) => ({
      ...response(request.requestId),
      reason: request.reason,
    }));
    const verified = refreshAccount(account, 'high-risk', send, 1);
    expect(verified).not.toBe(ordinary);
    await expect(verified).resolves.toMatchObject({ reason: 'high-risk' });
    expect(send).toHaveBeenCalledTimes(1);
    finish(response('ordinary'));
    await ordinary;
    lockRefresh(account);
  });
  test('high-risk verification bypasses throttling and never coalesces with another high-risk attempt', async () => {
    const account = randomUUID();
    await refreshAccount(account, 'open', async () => response('ordinary'), 0);
    const send = jest.fn(async (request: { reason: string; requestId: string }) => ({
      ...response(request.requestId),
      reason: 'high-risk' as const,
    }));
    const first = refreshAccount(account, 'high-risk', send, 1);
    const second = refreshAccount(account, 'high-risk', send, 1);
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { reason: 'high-risk' },
      { reason: 'high-risk' },
    ]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].requestId).not.toBe(send.mock.calls[1][0].requestId);
    lockRefresh(account);
  });
  test.each(['reason', 'requestId'] as const)(
    'high-risk rejects a mismatched response %s',
    async (field) => {
      const account = randomUUID();
      await expect(
        refreshAccount(
          account,
          'high-risk',
          async (request) => ({
            ...response(request.requestId),
            reason: field === 'reason' ? 'open' : request.reason,
            requestId: field === 'requestId' ? 'other' : request.requestId,
          }),
          0,
        ),
      ).rejects.toThrow('LEAF_REFRESH_RESPONSE_MISMATCH');
      expect(dailyDue(account, 1)).toBe(true);
      lockRefresh(account);
    },
  );
  test('logout invalidates high-risk verification without an ordinary active request', async () => {
    const account = randomUUID();
    let finish!: () => void;
    const pending = refreshAccount(
      account,
      'high-risk',
      (request) =>
        new Promise((resolve) => {
          finish = () => resolve({ ...response(request.requestId), reason: request.reason });
        }),
      0,
    );
    lockRefresh(account);
    finish();
    await expect(pending).rejects.toThrow('LEAF_CACHE_LOCKED');
    expect(dailyDue(account, 1)).toBe(true);
  });
});
