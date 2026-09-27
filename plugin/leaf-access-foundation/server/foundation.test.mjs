import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LeafFoundation } from './foundation.mjs';
import { decryptToken, encryptToken, EncryptedTokenLocker } from './crypto.mjs';
import { FoundationError } from './contracts.mjs';
import { emptyState, FileFoundationStore, InMemoryFoundationStore } from './store.mjs';
import { buildPluginHealth } from './health.mjs';

const key = crypto.randomBytes(32);

function clock(start = '2026-09-27T00:00:00.000Z') {
  let current = new Date(start);
  return {
    now: () => new Date(current),
    advance: (milliseconds) => {
      current = new Date(current.getTime() + milliseconds);
    },
  };
}

function policies() {
  return {
    read: { module: ['tasks'], tool: ['task.read'], document: ['task'], action: [] },
    analyze: { module: [], tool: [], document: [], action: [] },
    draft: { module: [], tool: [], document: [], action: [] },
    submit: { module: [], tool: [], document: [], action: [] },
    approve: { module: [], tool: [], document: [], action: [] },
    execute: { module: [], tool: [], document: [], action: ['task.submit'] },
  };
}

function fakeApi({ leafUserId = 'leaf-1' } = {}) {
  return {
    async login() {
      return { leafUserId, userEmail: 'user@example.com', userName: 'user', userFullname: 'User', sessionToken: `opaque-session-${leafUserId}` };
    },
    async view() {
      return { leafUserId, userEmail: 'user@example.com', userName: 'user', userFullname: 'User', rolesByGroup: { 'group-a': ['manager'], 'group-b': ['committee'] } };
    },
    async groups() {
      return [
        { leafGroupId: 'group-a', groupName: 'A', effectiveFrom: new Date('2026-01-01T00:00:00Z') },
        { leafGroupId: 'group-b', groupName: 'B', effectiveFrom: new Date('2026-01-02T00:00:00Z') },
      ];
    },
    async resetToken() {
      return `new-opaque-session-${leafUserId}`;
    },
  };
}

function accessSource() {
  return {
    async getGroupAccess({ group }) {
      return {
        positionCode: group.leafGroupId === 'group-a' ? 'manager' : 'committee',
        snapshotVersion: `snapshot-${group.leafGroupId}-1`,
        sourceUpdatedAt: new Date('2026-09-26T00:00:00Z'),
        allowedModules: ['tasks'],
        allowedTools: group.leafGroupId === 'group-a' ? ['task.read'] : [],
        allowedDocuments: ['task'],
        allowedActions: group.leafGroupId === 'group-a' ? ['task.submit'] : [],
        capabilityPolicies: policies(),
      };
    },
  };
}

function createFoundation(options = {}) {
  const time = options.time ?? clock();
  const store = options.store ?? new InMemoryFoundationStore();
  return {
    time,
    store,
    foundation: new LeafFoundation({
      store,
      apiClient: fakeApi({ leafUserId: options.leafUserId }),
      accessSource: Object.hasOwn(options, 'accessSource') ? options.accessSource : accessSource(),
      lockerKey: key,
      sessionTtlMs: options.sessionTtlMs ?? 60_000,
      scopeTtlMs: options.scopeTtlMs ?? 60_000,
      maxSnapshotAgeMs: options.maxSnapshotAgeMs ?? 86_400_000,
      now: time.now,
    }),
  };
}

async function identityLogin(foundation, tenantId = 'tenant-1', riverChatUserId = 'river-1') {
  return foundation.login({ tenantId, riverChatUserId, userEmail: 'user@example.com', userPassword: 'password' });
}

async function login(foundation, tenantId = 'tenant-1', riverChatUserId = 'river-1') {
  const identity = await identityLogin(foundation, tenantId, riverChatUserId);
  const access = await foundation.refreshAccess({ tenantId, riverChatUserId });
  return { ...identity, ...access };
}

test('encrypts tokens and never returns plaintext from locker metadata', () => {
  const encrypted = encryptToken('opaque-session-token', key);
  assert.notEqual(encrypted, 'opaque-session-token');
  assert.equal(decryptToken(encrypted, key), 'opaque-session-token');
  const locker = new EncryptedTokenLocker({ key, now: () => new Date('2026-09-27T00:00:00Z') });
  const state = { sessions: {} };
  const metadata = locker.put(state, { tenantId: 'tenant-1', leafUserId: 'leaf-1', token: 'opaque-session-token', issuedAt: new Date('2026-09-27T00:00:00Z'), ttlMs: 60000 });
  assert.equal(metadata.encryptedSessionToken, undefined);
  assert.match(state.sessions['leaf-1'].encryptedSessionToken, /^leaf-locker-v1:/);
});

test('encrypts the complete foundation state in PLUGIN_DATA', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'leaf-access-foundation-'));
  try {
    const store = new FileFoundationStore(directory, { key });
    const state = emptyState();
    state.users['tenant-1:river-1'] = { identity: { tenantId: 'tenant-1', leafUserId: 'leaf-1', riverChatUserId: 'river-1', bindingStatus: 'active' }, sessions: {}, memberships: {}, snapshots: {} };
    await store.save(state);
    const raw = await fs.readFile(path.join(directory, 'foundation-state.json'), 'utf8');
    assert.equal(raw.includes('tenant-1'), false);
    assert.deepEqual(await store.load(), { ...state, revision: 1 });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('serializes concurrent file transactions without ENOENT or lost audit rows', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'leaf-access-foundation-concurrency-'));
  try {
    const store = new FileFoundationStore(directory, { key });
    const results = await Promise.allSettled(Array.from({ length: 32 }, (_, index) => store.transact((state) => {
      state.audit.push({ action: 'scope_selected', outcome: 'recorded', tenantId: 'tenant-1', leafGroupIds: [`group-${index}`], occurredAt: new Date().toISOString() });
    })));
    assert.equal(results.every((result) => result.status === 'fulfilled'), true);
    const finalState = await store.load();
    assert.equal(finalState.audit.length, 32);
    assert.equal(finalState.revision, 32);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('rejects stale direct saves instead of overwriting a newer revision', async () => {
  const store = new InMemoryFoundationStore();
  const first = await store.load();
  const second = await store.load();
  first.audit.push({ action: 'scope_selected', outcome: 'recorded', tenantId: 'tenant-1', occurredAt: new Date().toISOString() });
  await store.save(first);
  second.audit.push({ action: 'logout', outcome: 'recorded', tenantId: 'tenant-1', occurredAt: new Date().toISOString() });
  await assert.rejects(() => store.save(second), (error) => error instanceof FoundationError && error.code === 'STORE_CONFLICT');
});

test('login binds identity, persists group snapshots, and does not expose token', async () => {
  const setup = createFoundation();
  const result = await login(setup.foundation);
  assert.equal(result.identity.leafUserId, 'leaf-1');
  assert.equal(result.memberships.length, 2);
  assert.equal(result.session.tokenStatus, 'active');
  assert.equal(JSON.stringify(result).includes('opaque-session-token'), false);
  const stored = await setup.store.load();
  assert.equal(JSON.stringify(stored).includes('opaque-session-leaf-1'), false);
  assert.equal(stored.users['tenant-1:river-1'].snapshots['group-a'].positionCode, 'manager');
});

test('identity bootstrap succeeds with access pending until refresh', async () => {
  const setup = createFoundation();
  const result = await identityLogin(setup.foundation);
  assert.equal(result.identity.leafUserId, 'leaf-1');
  assert.equal(result.access.status, 'pending');
  assert.equal(result.snapshots.length, 0);
  assert.equal((await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' })).access.status, 'pending');
  await assert.rejects(() => setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] }), (error) => error.code === 'ACCESS_NOT_READY');
  const refreshed = await setup.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  assert.equal(refreshed.access.status, 'ready');
  assert.equal(refreshed.snapshots.length, 2);
});

test('requires explicit scope and isolates groups', async () => {
  const setup = createFoundation();
  await login(setup.foundation);
  const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] });
  const allowed = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'tool', capabilityClass: 'read', capabilityKey: 'task.read' });
  assert.equal(allowed.allowed, true);
  const denied = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-b', capabilityType: 'tool', capabilityClass: 'read', capabilityKey: 'task.read' });
  assert.equal(denied.reasonCode, 'group_out_of_scope');
  const audit = await setup.store.load();
  assert.equal(audit.audit.some((entry) => entry.reasonCode === 'group_out_of_scope'), true);
});

test('binds capability class to snapshot policy and denies class mismatch', async () => {
  const setup = createFoundation();
  await login(setup.foundation);
  const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] });
  const mismatch = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'action', capabilityClass: 'read', capabilityKey: 'task.submit' });
  assert.equal(mismatch.reasonCode, 'capability_missing');
  const reverseMismatch = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'tool', capabilityClass: 'execute', capabilityKey: 'task.read' });
  assert.equal(reverseMismatch.reasonCode, 'capability_missing');
});

test('supports explicit multi-group scope without merging role contexts', async () => {
  const setup = createFoundation();
  await login(setup.foundation);
  const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a', 'group-b'] });
  assert.deepEqual(context.selectedRoleContext.map((entry) => entry.positionCode), ['manager', 'committee']);
  assert.notEqual(context.snapshotVersions['group-a'], context.snapshotVersions['group-b']);
});

test('session expiry denies authorization even when scope TTL is longer', async () => {
  const setup = createFoundation({ sessionTtlMs: 1000, scopeTtlMs: 60_000 });
  await login(setup.foundation);
  const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] });
  setup.time.advance(1001);
  const decision = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'tool', capabilityClass: 'read', capabilityKey: 'task.read' });
  assert.equal(decision.reasonCode, 'context_expired');
  const status = await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  assert.equal(status.session.tokenStatus, 'expired');
  assert.equal(status.contexts[0].status, 'expired');
  const stored = await setup.store.load();
  assert.equal(stored.audit.some((entry) => entry.action === 'token_expired'), true);
});

test('expired session during access refresh persists expiry and pending access', async () => {
  const setup = createFoundation({ sessionTtlMs: 1000, scopeTtlMs: 60_000 });
  await login(setup.foundation);
  const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] });
  setup.time.advance(1001);

  await assert.rejects(() => setup.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error.code === 'SESSION_EXPIRED');
  const status = await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  assert.equal(status.identity.bindingStatus, 'active');
  assert.equal(status.session.tokenStatus, 'expired');
  assert.equal(status.access.status, 'pending');
  assert.equal(status.access.reasonCode, 'SESSION_EXPIRED');
  assert.equal(status.contexts[0].status, 'revoked');

  const state = await setup.store.load();
  const storedUser = state.users['tenant-1:river-1'];
  assert.equal(storedUser.sessions['leaf-1'].tokenStatus, 'expired');
  assert.equal(storedUser.sessions['leaf-1'].encryptedSessionToken, undefined);
  assert.deepEqual(storedUser.snapshots, {});
  assert.equal(state.audit.some((entry) => entry.action === 'token_expired'), true);
  assert.equal(state.audit.some((entry) => entry.action === 'access_pending' && entry.reasonCode === 'SESSION_EXPIRED'), true);

  await assert.rejects(() => setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] }), (error) => error.code === 'SESSION_NOT_ACTIVE');
  const decision = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'tool', capabilityClass: 'read', capabilityKey: 'task.read' });
  assert.equal(decision.allowed, false);
});

test('fails closed on stale snapshots, missing context, reset, and logout', async () => {
  const setup = createFoundation({ maxSnapshotAgeMs: 100 });
  await login(setup.foundation);
  const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] });
  setup.time.advance(101);
  const stale = await setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'action', capabilityClass: 'execute', capabilityKey: 'task.submit' });
  assert.equal(stale.reasonCode, 'snapshot_stale');
  assert.equal((await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' })).access.reasonCode, 'SNAPSHOT_STALE');
  await assert.rejects(() => setup.foundation.getScopeContext({ contextId: 'missing', tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error instanceof FoundationError && error.code === 'CONTEXT_MISSING');
  await setup.foundation.resetToken({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  await setup.foundation.logout({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  const status = await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  assert.equal(status.identity.bindingStatus, 'revoked');
  assert.equal(status.session.tokenStatus, 'logged_out');
});

test('isolates two tenant/user namespaces in one encrypted store', async () => {
  const store = new InMemoryFoundationStore();
  const first = createFoundation({ store, leafUserId: 'leaf-a' });
  const second = createFoundation({ store, leafUserId: 'leaf-b' });
  await login(first.foundation, 'tenant-a', 'river-a');
  await login(second.foundation, 'tenant-b', 'river-b');
  const firstContext = await first.foundation.selectScope({ tenantId: 'tenant-a', riverChatUserId: 'river-a', selectedGroupIds: ['group-a'] });
  const secondContext = await second.foundation.selectScope({ tenantId: 'tenant-b', riverChatUserId: 'river-b', selectedGroupIds: ['group-a'] });
  const firstStatus = await first.foundation.status({ tenantId: 'tenant-a', riverChatUserId: 'river-a' });
  const secondStatus = await second.foundation.status({ tenantId: 'tenant-b', riverChatUserId: 'river-b' });
  assert.equal(firstStatus.identity.leafUserId, 'leaf-a');
  assert.equal(secondStatus.identity.leafUserId, 'leaf-b');
  assert.equal(JSON.stringify(secondStatus).includes('leaf-a'), false);
  const crossTenant = await second.foundation.authorize({ contextId: firstContext.contextId, tenantId: 'tenant-b', riverChatUserId: 'river-b', leafGroupId: 'group-a', capabilityType: 'tool', capabilityClass: 'read', capabilityKey: 'task.read' });
  assert.equal(crossTenant.reasonCode, 'missing_context');
  assert.notEqual(firstContext.contextId, secondContext.contextId);
});

test('serializes concurrent namespace logins without losing either binding', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'leaf-access-foundation-login-'));
  try {
    const store = new FileFoundationStore(directory, { key });
    const first = createFoundation({ store, leafUserId: 'leaf-a' });
    const second = createFoundation({ store, leafUserId: 'leaf-b' });
    const results = await Promise.all([login(first.foundation, 'tenant-a', 'river-a'), login(second.foundation, 'tenant-b', 'river-b')]);
    assert.deepEqual(results.map((result) => result.identity.leafUserId).sort(), ['leaf-a', 'leaf-b']);
    const finalState = await store.load();
    assert.equal(Object.keys(finalState.users).length, 2);
    assert.equal(finalState.audit.filter((entry) => entry.action === 'login_validated').length, 2);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('concurrent expiry and logout preserve revoke state and both audit paths', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'leaf-access-foundation-revoke-'));
  try {
    const store = new FileFoundationStore(directory, { key });
    const setup = createFoundation({ store, sessionTtlMs: 1000, scopeTtlMs: 60_000 });
    await login(setup.foundation);
    const context = await setup.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] });
    setup.time.advance(1001);
    const results = await Promise.all([
      setup.foundation.authorize({ contextId: context.contextId, tenantId: 'tenant-1', riverChatUserId: 'river-1', leafGroupId: 'group-a', capabilityType: 'tool', capabilityClass: 'read', capabilityKey: 'task.read' }),
      setup.foundation.logout({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }),
    ]);
    assert.equal(results[0].allowed, false);
    const finalStatus = await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
    assert.equal(finalStatus.identity.bindingStatus, 'revoked');
    assert.equal(['expired', 'revoked'].includes(finalStatus.contexts[0].status), true);
    const finalState = await store.load();
    assert.equal(finalState.audit.some((entry) => entry.action === 'logout'), true);
    assert.equal(finalState.audit.some((entry) => entry.action === 'capability_denied'), true);
    assert.equal(finalState.audit.some((entry) => entry.action === 'scope_expired'), true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('missing Access Right adapter or class policy keeps identity pending and blocks scope', async () => {
  const unconfigured = createFoundation({ accessSource: undefined });
  await identityLogin(unconfigured.foundation);
  assert.equal((await unconfigured.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' })).access.reasonCode, 'ACCESS_SOURCE_UNAVAILABLE');
  await assert.rejects(() => unconfigured.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error.code === 'ACCESS_SOURCE_NOT_CONFIGURED');

  const missingAdapter = createFoundation({ accessSource: { getGroupAccess: async () => { throw new FoundationError('ACCESS_SOURCE_NOT_CONFIGURED', 'not configured'); } } });
  await identityLogin(missingAdapter.foundation);
  assert.equal((await missingAdapter.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' })).access.status, 'pending');
  await assert.rejects(() => missingAdapter.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error.code === 'ACCESS_SOURCE_NOT_CONFIGURED');
  await assert.rejects(() => missingAdapter.foundation.selectScope({ tenantId: 'tenant-1', riverChatUserId: 'river-1', selectedGroupIds: ['group-a'] }), (error) => error.code === 'ACCESS_NOT_READY');

  const missingPolicy = createFoundation({ accessSource: { getGroupAccess: async () => ({ positionCode: 'manager', snapshotVersion: 'snapshot-1', sourceUpdatedAt: new Date() }) } });
  await identityLogin(missingPolicy.foundation);
  await assert.rejects(() => missingPolicy.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error.code === 'ACCESS_POLICY_MISSING');
  assert.equal((await missingPolicy.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' })).access.status, 'pending');
});

test('failed multi-group access refresh keeps identity but commits no partial snapshots', async () => {
  const baseSource = accessSource();
  const setup = createFoundation({
    accessSource: {
      async getGroupAccess(args) {
        if (args.group.leafGroupId === 'group-b') {
          throw new FoundationError('ACCESS_SOURCE_FAILED', 'second group access lookup failed');
        }
        return baseSource.getGroupAccess(args);
      },
    },
  });

  await identityLogin(setup.foundation);
  await assert.rejects(() => setup.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error.code === 'ACCESS_SOURCE_FAILED');
  const status = await setup.foundation.status({ tenantId: 'tenant-1', riverChatUserId: 'river-1' });
  assert.equal(status.identity.leafUserId, 'leaf-1');
  assert.equal(status.session.tokenStatus, 'active');
  assert.equal(status.access.status, 'pending');
  assert.deepEqual(status.contexts, []);
  const state = await setup.store.load();
  assert.deepEqual(state.users['tenant-1:river-1'].snapshots, {});
  assert.equal(state.audit.some((entry) => entry.action === 'access_refresh_failed' && entry.reasonCode === 'ACCESS_SOURCE_FAILED'), true);
});

test('failed access refresh clears previously ready snapshots atomically', async () => {
  const baseSource = accessSource();
  let failSecondGroup = false;
  const setup = createFoundation({
    accessSource: {
      async getGroupAccess(args) {
        if (failSecondGroup && args.group.leafGroupId === 'group-b') {
          throw new FoundationError('ACCESS_SOURCE_FAILED', 'second group access lookup failed');
        }
        return baseSource.getGroupAccess(args);
      },
    },
  });

  await login(setup.foundation);
  const readyState = await setup.store.load();
  assert.equal(Object.keys(readyState.users['tenant-1:river-1'].snapshots).length, 2);
  failSecondGroup = true;
  await assert.rejects(() => setup.foundation.refreshAccess({ tenantId: 'tenant-1', riverChatUserId: 'river-1' }), (error) => error.code === 'ACCESS_SOURCE_FAILED');
  const failedState = await setup.store.load();
  assert.deepEqual(failedState.users['tenant-1:river-1'].snapshots, {});
  assert.equal(failedState.users['tenant-1:river-1'].access.status, 'pending');
});

test('app-shared MCP health contains no user or tenant metadata', () => {
  const health = buildPluginHealth();
  assert.deepEqual(health, { ok: true, code: 'PLUGIN_READY', plugin: 'leaf-access-foundation', stateEncrypted: true, callerBindingRequired: true, userMetadataIncluded: false });
  assert.equal(JSON.stringify(health).includes('tenantId'), false);
  assert.equal(JSON.stringify(health).includes('riverChatUserId'), false);
});
