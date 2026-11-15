import type { RcConnection } from '@librechat/data-schemas';
import {
  FRESH_AGE_MS,
  MAX_CACHE_AGE_MS,
  LeafFoundation,
  payloadHash,
  snapshotGroup,
} from './service';
import { accessFixture } from './fixtures';

const capturedAt = new Date('2026-09-28T00:00:00Z');
function row(groupId: string) {
  const payload = accessFixture('1', groupId);
  return {
    group_id: groupId,
    name: `Group ${groupId}`,
    roles: ['ROLE_COMMUNITY_MANAGER'],
    membership_revoked_at: null,
    payload,
    payload_hash: payloadHash(payload),
    version: 'AR-test',
    captured_at: capturedAt,
    status: 'ready',
    last_error: null,
  };
}

describe('persisted group snapshot isolation', () => {
  test('transactional RC snapshot check uses the configured expiry and integrity rules', async () => {
    let current = row('1');
    const connection: RcConnection = {
      query: jest.fn(async () => ({ rows: [current] })) as RcConnection['query'],
      release: jest.fn(),
    };
    const foundation = new LeafFoundation({
      pool: { connect: jest.fn() },
      accessClient: { getUserAccess: jest.fn() },
      now: () => new Date(+capturedAt + 1000),
      cacheMaxAgeMs: 2000,
    });
    const actor = { tenantId: 't', riverUserId: 'r', leafUserId: '1' };
    expect(await foundation.selectedSnapshotUsable(connection, actor, '1')).toBe(true);
    current = { ...row('1'), payload_hash: 'corrupt' };
    expect(await foundation.selectedSnapshotUsable(connection, actor, '1')).toBe(false);
    current = { ...row('1'), captured_at: new Date(+capturedAt - 1000) };
    expect(await foundation.selectedSnapshotUsable(connection, actor, '1')).toBe(false);
  });
  test('a corrupt unselected group does not prevent reading a valid group', () => {
    const groups = [row('1'), { ...row('2'), payload_hash: 'corrupt' }].map((entry) =>
      snapshotGroup(entry, '1', capturedAt, MAX_CACHE_AGE_MS),
    );
    expect(groups[0].state).toBe('FRESH');
    expect(groups[0].snapshot?.payload.group_id).toBe('1');
    expect(groups[1].state).toBe('INVALID');
    expect(groups[1].lastError).toBe('SNAPSHOT_INTEGRITY_FAILED');
    expect(groups[1].snapshot).toBeUndefined();
  });

  test('mismatched identity is denied without publishing a snapshot', () => {
    const entry = row('2');
    entry.payload.user_id = 'another-user';
    entry.payload_hash = payloadHash(entry.payload);
    const result = snapshotGroup(entry, '1', capturedAt, MAX_CACHE_AGE_MS);
    expect(result.state).toBe('INVALID');
    expect(result.lastError).toBe('ACCESS_IDENTITY_MISMATCH');
    expect(result.snapshot).toBeUndefined();
  });

  test('an empty package response is invalid even with a matching hash', () => {
    const entry = row('2');
    entry.payload.packages = [];
    entry.payload_hash = payloadHash(entry.payload);
    expect(snapshotGroup(entry, '1', capturedAt, MAX_CACHE_AGE_MS)).toMatchObject({
      state: 'INVALID',
      lastError: 'ACCESS_NO_GROUP_ACCESS',
    });
  });

  test.each(['payload', 'payload_hash', 'version', 'captured_at'] as const)(
    'a ready snapshot missing %s cannot be treated as synchronized',
    (field) => {
      const entry = { ...row('2'), [field]: null };
      const result = snapshotGroup(entry, '1', capturedAt, MAX_CACHE_AGE_MS);
      expect(result.state).toBe('INVALID');
      expect(result.snapshot).toBeUndefined();
    },
  );

  test('revocation wins over stored valid payload', () => {
    expect(
      snapshotGroup({ ...row('2'), status: 'revoked' }, '1', capturedAt, MAX_CACHE_AGE_MS),
    ).toMatchObject({ state: 'REVOKED' });
  });

  test('age boundaries retain their original capture time', () => {
    const cached = snapshotGroup(
      row('1'),
      '1',
      new Date(+capturedAt + FRESH_AGE_MS),
      MAX_CACHE_AGE_MS,
    );
    const stale = snapshotGroup(
      row('1'),
      '1',
      new Date(+capturedAt + MAX_CACHE_AGE_MS),
      MAX_CACHE_AGE_MS,
    );
    expect(cached.state).toBe('CACHED');
    expect(stale.state).toBe('STALE');
    expect(stale.snapshot?.capturedAt).toBe(capturedAt.toISOString());
  });

  test('an invalid stored capture date fails closed', () => {
    const result = snapshotGroup(
      { ...row('1'), captured_at: new Date('invalid') },
      '1',
      capturedAt,
      MAX_CACHE_AGE_MS,
    );
    expect(result.state).toBe('INVALID');
    expect(result.snapshot).toBeUndefined();
  });
});
