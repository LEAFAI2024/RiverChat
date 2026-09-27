import crypto from 'node:crypto';
import {
  assertCapabilityRequest,
  clone,
  FoundationError,
  optionalStringArray,
  requireCapabilityPolicies,
  requireDate,
  requireString,
  requireStringArray,
} from './contracts.mjs';
import { EncryptedTokenLocker } from './crypto.mjs';

function userKey(tenantId, riverChatUserId) {
  return `${encodeURIComponent(tenantId)}:${encodeURIComponent(riverChatUserId)}`;
}

function createUserState() {
  return { identity: undefined, sessions: {}, memberships: {}, snapshots: {} };
}

function getUserState(state, tenantId, riverChatUserId, create = false) {
  const key = userKey(tenantId, riverChatUserId);
  if (!state.users[key] && create) {
    state.users[key] = createUserState();
  }
  return state.users[key];
}

function assertBindingAvailable(state, namespace, tenantId, riverChatUserId, leafUserId) {
  const current = state.users[namespace]?.identity;
  if (current && current.leafUserId !== leafUserId) {
    throw new FoundationError('BINDING_CONFLICT', 'River Chat user is already bound to another LEAF identity');
  }
  for (const [otherNamespace, otherState] of Object.entries(state.users)) {
    if (otherNamespace !== namespace && otherState.identity?.tenantId === tenantId && otherState.identity?.leafUserId === leafUserId && otherState.identity?.riverChatUserId !== riverChatUserId) {
      throw new FoundationError('BINDING_CONFLICT', 'LEAF identity is already bound to another River Chat user');
    }
  }
}

function nowIso(now) {
  return requireDate(now, 'now').toISOString();
}

function isFresh(snapshot, now, maxAgeMs) {
  return snapshot.freshnessStatus === 'fresh' && new Date(snapshot.capturedAt).getTime() + maxAgeMs > now.getTime();
}

function safeIdentity(identity) {
  return identity ? clone(identity) : undefined;
}

function safeSession(session) {
  if (!session) {
    return undefined;
  }
  const { encryptedSessionToken: _encryptedSessionToken, ...metadata } = session;
  return clone(metadata);
}

function safeContext(context) {
  return context ? clone(context) : undefined;
}

function deny(request, reasonCode, snapshotVersion) {
  return {
    allowed: false,
    reasonCode,
    contextId: request.contextId,
    leafGroupId: request.leafGroupId,
    capabilityType: request.capabilityType,
    capabilityClass: request.capabilityClass,
    capabilityKey: request.capabilityKey,
    ...(snapshotVersion ? { snapshotVersion } : {}),
  };
}

function revokeUserContexts(state, tenantId, riverChatUserId, status, occurredAt) {
  for (const context of Object.values(state.contexts)) {
    if (context.tenantId !== tenantId || context.riverChatUserId !== riverChatUserId || context.status !== 'active') {
      continue;
    }
    context.status = status;
    state.audit.push({
      tenantId,
      leafUserId: context.leafUserId,
      riverChatUserId,
      contextId: context.contextId,
      action: 'scope_expired',
      outcome: 'recorded',
      reasonCode: status === 'expired' ? 'SESSION_EXPIRED' : 'SESSION_REVOKED',
      occurredAt,
    });
  }
}

function recordDenial(state, request, decision, context, now) {
  state.audit.push({
    tenantId: requireString(request.tenantId, 'tenantId'),
    ...(context?.leafUserId ? { leafUserId: context.leafUserId } : {}),
    riverChatUserId: requireString(request.riverChatUserId, 'riverChatUserId'),
    contextId: request.contextId,
    action: 'capability_denied',
    outcome: 'denied',
    reasonCode: decision.reasonCode,
    leafGroupIds: [request.leafGroupId],
    capabilityType: request.capabilityType,
    capabilityClass: request.capabilityClass,
    capabilityKey: request.capabilityKey,
    ...(decision.snapshotVersion ? { snapshotVersions: { [request.leafGroupId]: decision.snapshotVersion } } : {}),
    occurredAt: nowIso(now),
  });
}

export class LeafFoundation {
  constructor({ store, apiClient, accessSource, lockerKey, keyVersion = 'leaf-locker-v1', sessionTtlMs, scopeTtlMs, maxSnapshotAgeMs, now = () => new Date() }) {
    if (!store || typeof store.load !== 'function' || typeof store.save !== 'function' || typeof store.transact !== 'function') {
      throw new FoundationError('STORE_UNAVAILABLE', 'foundation store is required');
    }
    if (!apiClient || typeof apiClient.login !== 'function') {
      throw new FoundationError('LEAF_API_UNAVAILABLE', 'LEAF API client is required');
    }
    if (!accessSource || typeof accessSource.getGroupAccess !== 'function') {
      throw new FoundationError('ACCESS_SOURCE_UNAVAILABLE', 'access source is required');
    }
    this.store = store;
    this.apiClient = apiClient;
    this.accessSource = accessSource;
    this.now = now;
    this.sessionTtlMs = sessionTtlMs;
    this.scopeTtlMs = scopeTtlMs;
    this.maxSnapshotAgeMs = maxSnapshotAgeMs;
    this.locker = new EncryptedTokenLocker({ key: lockerKey, keyVersion, now });
  }

  requireActiveUser(state, tenantId, riverChatUserId) {
    const userState = getUserState(state, tenantId, riverChatUserId);
    const identity = userState?.identity;
    if (!identity || identity.bindingStatus !== 'active') {
      throw new FoundationError('IDENTITY_CONTEXT_MISSING', 'LEAF identity binding is not active');
    }
    const session = userState.sessions[identity.leafUserId];
    const now = this.now();
    if (!session || session.tokenStatus !== 'active') {
      throw new FoundationError('SESSION_NOT_ACTIVE', 'LEAF session is not active');
    }
    if (new Date(session.expiresAt) <= now) {
      this.locker.invalidate(userState, identity.leafUserId, 'expired');
      const occurredAt = nowIso(now);
      state.audit.push({ tenantId, leafUserId: identity.leafUserId, riverChatUserId, action: 'token_expired', outcome: 'recorded', occurredAt });
      revokeUserContexts(state, tenantId, riverChatUserId, 'expired', occurredAt);
      throw new FoundationError('SESSION_EXPIRED', 'LEAF session has expired');
    }
    return { userState, identity, session };
  }

  async recordLoginFailure({ tenantId, riverChatUserId, leafUserId, error, stagedSession }) {
    await this.store.transact((state) => {
      const occurredAt = nowIso(this.now());
      state.audit.push({
        tenantId,
        ...(leafUserId ? { leafUserId } : {}),
        riverChatUserId,
        action: 'login_failed',
        outcome: 'denied',
        reasonCode: error?.code ?? 'LOGIN_FAILED',
        occurredAt,
      });
      if (stagedSession) {
        state.audit.push({
          tenantId,
          ...(leafUserId ? { leafUserId } : {}),
          riverChatUserId,
          action: 'session_revoked',
          outcome: 'recorded',
          reasonCode: 'LOGIN_ROLLBACK',
          occurredAt,
        });
      }
    });
  }

  async login({ tenantId, riverChatUserId, userEmail, userPassword }) {
    const tenant = requireString(tenantId, 'tenantId');
    const riverUser = requireString(riverChatUserId, 'riverChatUserId');
    let auth;
    let stagedUserState;
    try {
      auth = await this.apiClient.login({ userEmail, userPassword });
      const namespace = userKey(tenant, riverUser);
      const initialState = await this.store.load();
      assertBindingAvailable(initialState, namespace, tenant, riverUser, auth.leafUserId);
      const existing = initialState.users[namespace]?.identity;
      stagedUserState = createUserState();
      this.locker.put(stagedUserState, { tenantId: tenant, leafUserId: auth.leafUserId, token: auth.sessionToken, issuedAt: this.now(), ttlMs: this.sessionTtlMs });

      const verified = await this.locker.withToken(stagedUserState, auth.leafUserId, (token) => this.apiClient.view(token));
      if (verified.leafUserId !== auth.leafUserId) {
        throw new FoundationError('IDENTITY_MISMATCH', 'LEAF verified identity does not match login identity');
      }
      const groups = await this.locker.withToken(stagedUserState, auth.leafUserId, (token) => this.apiClient.groups(token));
      const verifiedAt = this.now();
      stagedUserState.identity = {
        tenantId: tenant,
        leafUserId: auth.leafUserId,
        riverChatUserId: riverUser,
        bindingStatus: 'active',
        lastVerifiedAt: verifiedAt.toISOString(),
        createdAt: existing?.createdAt ?? verifiedAt.toISOString(),
        updatedAt: verifiedAt.toISOString(),
      };
      for (const group of groups) {
        const roles = verified.rolesByGroup[group.leafGroupId];
        if (!roles || roles.length === 0) {
          throw new FoundationError('ROLE_CONTEXT_MISSING', `LEAF role context is missing for group ${group.leafGroupId}`);
        }
        const source = await this.accessSource.getGroupAccess({
          tenantId: tenant,
          leafUserId: auth.leafUserId,
          group,
          roleCodes: roles,
          withSessionToken: (callback) => this.locker.withToken(stagedUserState, auth.leafUserId, callback),
        });
        const capturedAt = this.now();
        if (!source || typeof source !== 'object') {
          throw new FoundationError('ACCESS_SNAPSHOT_MISSING', `access snapshot is missing for group ${group.leafGroupId}`);
        }
        const positionCode = requireString(source.positionCode, `positionCode.${group.leafGroupId}`);
        const snapshotVersion = requireString(source.snapshotVersion, `snapshotVersion.${group.leafGroupId}`);
        const sourceUpdatedAt = requireDate(source.sourceUpdatedAt, `sourceUpdatedAt.${group.leafGroupId}`);
        const capabilityPolicies = requireCapabilityPolicies(source.capabilityPolicies, `capabilityPolicies.${group.leafGroupId}`);
        stagedUserState.memberships[group.leafGroupId] = {
          tenantId: tenant,
          leafUserId: auth.leafUserId,
          leafGroupId: group.leafGroupId,
          groupName: group.groupName,
          membershipStatus: 'active',
          effectiveFrom: group.effectiveFrom.toISOString(),
          ...(group.sourceUpdatedAt ? { sourceUpdatedAt: group.sourceUpdatedAt.toISOString() } : {}),
          snapshotVersion,
        };
        stagedUserState.snapshots[group.leafGroupId] = {
          tenantId: tenant,
          leafUserId: auth.leafUserId,
          leafGroupId: group.leafGroupId,
          roleCodes: requireStringArray(roles, `roleCodes.${group.leafGroupId}`),
          positionCode,
          allowedModules: optionalStringArray(source.allowedModules, `allowedModules.${group.leafGroupId}`),
          allowedTools: optionalStringArray(source.allowedTools, `allowedTools.${group.leafGroupId}`),
          allowedDocuments: optionalStringArray(source.allowedDocuments, `allowedDocuments.${group.leafGroupId}`),
          allowedActions: optionalStringArray(source.allowedActions, `allowedActions.${group.leafGroupId}`),
          capabilityPolicies,
          effectiveFrom: group.effectiveFrom.toISOString(),
          sourceUpdatedAt: sourceUpdatedAt.toISOString(),
          capturedAt: capturedAt.toISOString(),
          snapshotVersion,
          freshnessStatus: 'fresh',
        };
      }

      return await this.store.transact((state) => {
        assertBindingAvailable(state, namespace, tenant, riverUser, auth.leafUserId);
        state.users[namespace] = stagedUserState;
        revokeUserContexts(state, tenant, riverUser, 'revoked', nowIso(this.now()));
        const occurredAt = nowIso(this.now());
        state.audit.push(
          { tenantId: tenant, leafUserId: auth.leafUserId, riverChatUserId: riverUser, action: 'login_validated', outcome: 'recorded', occurredAt },
          { tenantId: tenant, leafUserId: auth.leafUserId, riverChatUserId: riverUser, action: 'binding_created', outcome: 'recorded', occurredAt },
          { tenantId: tenant, leafUserId: auth.leafUserId, riverChatUserId: riverUser, action: 'membership_refreshed', outcome: 'recorded', leafGroupIds: Object.keys(stagedUserState.memberships), occurredAt },
          { tenantId: tenant, leafUserId: auth.leafUserId, riverChatUserId: riverUser, action: 'snapshot_refreshed', outcome: 'recorded', leafGroupIds: Object.keys(stagedUserState.snapshots), snapshotVersions: Object.fromEntries(Object.entries(stagedUserState.snapshots).map(([id, snapshot]) => [id, snapshot.snapshotVersion])), occurredAt },
        );
        return { identity: safeIdentity(stagedUserState.identity), session: safeSession(stagedUserState.sessions[auth.leafUserId]), memberships: clone(Object.values(stagedUserState.memberships)), snapshots: clone(Object.values(stagedUserState.snapshots)) };
      });
    } catch (error) {
      if (stagedUserState && auth?.leafUserId) {
        this.locker.invalidate(stagedUserState, auth.leafUserId, 'revoked');
      }
      try {
        await this.recordLoginFailure({ tenantId: tenant, riverChatUserId: riverUser, leafUserId: auth?.leafUserId, error, stagedSession: Boolean(stagedUserState) });
      } catch (auditError) {
        error.loginFailureAuditCode = auditError?.code ?? 'LOGIN_FAILURE_AUDIT_FAILED';
      }
      throw error;
    }
  }

  async selectScope({ contextId = crypto.randomUUID(), tenantId, riverChatUserId, selectedGroupIds }) {
    const tenant = requireString(tenantId, 'tenantId');
    const riverUser = requireString(riverChatUserId, 'riverChatUserId');
    const groups = requireStringArray(selectedGroupIds, 'selectedGroupIds');
    return this.store.transact(async (state) => {
    const { userState, identity } = this.requireActiveUser(state, tenant, riverUser);
    const selectedRoleContext = groups.map((leafGroupId) => {
      const snapshot = userState.snapshots[leafGroupId];
      const membership = userState.memberships[leafGroupId];
      if (!membership || membership.membershipStatus !== 'active') {
        throw new FoundationError('GROUP_OUT_OF_SCOPE', `group ${leafGroupId} is not an active membership`);
      }
      if (!snapshot || !isFresh(snapshot, this.now(), this.maxSnapshotAgeMs)) {
        throw new FoundationError('SNAPSHOT_STALE', `group ${leafGroupId} does not have a fresh access snapshot`);
      }
      return { leafGroupId, roleCodes: clone(snapshot.roleCodes), positionCode: snapshot.positionCode, snapshotVersion: snapshot.snapshotVersion };
    });
    const normalizedContextId = requireString(contextId, 'contextId');
    if (state.contexts[normalizedContextId]) {
      throw new FoundationError('CONTEXT_CONFLICT', 'contextId is already in use');
    }
    const createdAt = this.now();
    const context = { contextId: normalizedContextId, tenantId: tenant, leafUserId: identity.leafUserId, riverChatUserId: riverUser, selectedGroupIds: groups, selectedRoleContext, snapshotVersions: Object.fromEntries(selectedRoleContext.map((entry) => [entry.leafGroupId, entry.snapshotVersion])), createdAt: createdAt.toISOString(), expiresAt: new Date(createdAt.getTime() + this.scopeTtlMs).toISOString(), status: 'active' };
    state.contexts[context.contextId] = context;
    state.audit.push({ tenantId: tenant, leafUserId: identity.leafUserId, riverChatUserId: riverUser, contextId: context.contextId, action: 'scope_selected', outcome: 'recorded', leafGroupIds: groups, snapshotVersions: context.snapshotVersions, occurredAt: createdAt.toISOString() });
    return safeContext(context);
    });
  }

  async getScopeContext({ contextId, tenantId, riverChatUserId }) {
    const tenant = requireString(tenantId, 'tenantId');
    const riverUser = requireString(riverChatUserId, 'riverChatUserId');
    return this.store.transact(async (state) => {
    const context = state.contexts[requireString(contextId, 'contextId')];
    if (!context || context.tenantId !== tenant || context.riverChatUserId !== riverUser) {
      throw new FoundationError('CONTEXT_MISSING', 'foundation scope context is missing');
    }
    this.requireActiveUser(state, tenant, riverUser);
    if (context.status !== 'active' || new Date(context.expiresAt) <= this.now()) {
      context.status = 'expired';
      state.audit.push({ tenantId: context.tenantId, leafUserId: context.leafUserId, riverChatUserId: context.riverChatUserId, contextId: context.contextId, action: 'scope_expired', outcome: 'recorded', reasonCode: 'CONTEXT_EXPIRED', occurredAt: nowIso(this.now()) });
      throw new FoundationError('CONTEXT_EXPIRED', 'foundation scope context has expired');
    }
    return safeContext(context);
    });
  }

  async authorize(request) {
    assertCapabilityRequest(request);
    return this.store.transact(async (state) => {
    let context;
    try {
      const tenant = requireString(request.tenantId, 'tenantId');
      const riverUser = requireString(request.riverChatUserId, 'riverChatUserId');
      context = state.contexts[requireString(request.contextId, 'contextId')];
      if (!context || context.tenantId !== tenant || context.riverChatUserId !== riverUser) {
        throw new FoundationError('CONTEXT_MISSING', 'foundation scope context is missing');
      }
      this.requireActiveUser(state, tenant, riverUser);
      if (context.status !== 'active' || new Date(context.expiresAt) <= this.now()) {
        context.status = 'expired';
        state.audit.push({ tenantId: context.tenantId, leafUserId: context.leafUserId, riverChatUserId: context.riverChatUserId, contextId: context.contextId, action: 'scope_expired', outcome: 'recorded', reasonCode: 'CONTEXT_EXPIRED', occurredAt: nowIso(this.now()) });
        throw new FoundationError('CONTEXT_EXPIRED', 'foundation scope context has expired');
      }
    } catch (error) {
      const decision = deny(request, ['CONTEXT_EXPIRED', 'SESSION_EXPIRED'].includes(error.code) ? 'context_expired' : 'missing_context');
      recordDenial(state, request, decision, undefined, this.now());
      return decision;
    }
    const userState = getUserState(state, context.tenantId, context.riverChatUserId);
    if (!context.selectedGroupIds.includes(request.leafGroupId)) {
      const decision = deny(request, 'group_out_of_scope');
      recordDenial(state, request, decision, context, this.now());
      return decision;
    }
    const snapshot = userState?.snapshots[request.leafGroupId];
    if (!snapshot) {
      const decision = deny(request, 'snapshot_missing');
      recordDenial(state, request, decision, context, this.now());
      return decision;
    }
    const freshRequired = request.requireFreshSnapshot === true || (request.requireFreshSnapshot === undefined && ['submit', 'approve', 'execute'].includes(request.capabilityClass));
    if (freshRequired && !isFresh(snapshot, this.now(), this.maxSnapshotAgeMs)) {
      const decision = deny(request, 'snapshot_stale', snapshot.snapshotVersion);
      recordDenial(state, request, decision, context, this.now());
      return decision;
    }
    const allowed = snapshot.capabilityPolicies?.[request.capabilityClass]?.[request.capabilityType]?.includes(request.capabilityKey) === true;
    const decision = allowed ? { allowed: true, reasonCode: 'allowed', contextId: request.contextId, leafGroupId: request.leafGroupId, capabilityType: request.capabilityType, capabilityClass: request.capabilityClass, capabilityKey: request.capabilityKey, snapshotVersion: snapshot.snapshotVersion } : deny(request, 'capability_missing', snapshot.snapshotVersion);
    state.audit.push({ tenantId: context.tenantId, leafUserId: context.leafUserId, riverChatUserId: context.riverChatUserId, contextId: context.contextId, action: allowed ? 'capability_allowed' : 'capability_denied', outcome: allowed ? 'allowed' : 'denied', reasonCode: decision.reasonCode, leafGroupIds: [request.leafGroupId], capabilityType: request.capabilityType, capabilityClass: request.capabilityClass, capabilityKey: request.capabilityKey, snapshotVersions: { [request.leafGroupId]: snapshot.snapshotVersion }, occurredAt: nowIso(this.now()) });
    return decision;
    });
  }

  async resetToken({ tenantId, riverChatUserId }) {
    const tenant = requireString(tenantId, 'tenantId');
    const riverUser = requireString(riverChatUserId, 'riverChatUserId');
    return this.store.transact(async (state) => {
    const { userState, identity } = this.requireActiveUser(state, tenant, riverUser);
    let newToken;
    try {
      newToken = await this.locker.withToken(userState, identity.leafUserId, (token) => this.apiClient.resetToken(token));
      const verified = await this.apiClient.view(newToken);
      if (verified.leafUserId !== identity.leafUserId) {
        throw new FoundationError('IDENTITY_MISMATCH', 'LEAF reset token identity does not match binding');
      }
    } catch (error) {
      if (newToken !== undefined) {
        this.locker.invalidate(userState, identity.leafUserId, 'reset');
        revokeUserContexts(state, tenant, riverUser, 'revoked', nowIso(this.now()));
        state.audit.push({ tenantId: tenant, leafUserId: identity.leafUserId, riverChatUserId: riverUser, action: 'session_revoked', outcome: 'recorded', reasonCode: 'RESET_TOKEN_VALIDATION_FAILED', occurredAt: nowIso(this.now()) });
      }
      throw error;
    }
    this.locker.put(userState, { tenantId: tenant, leafUserId: identity.leafUserId, token: newToken, issuedAt: this.now(), ttlMs: this.sessionTtlMs });
    revokeUserContexts(state, tenant, riverUser, 'revoked', nowIso(this.now()));
    state.audit.push({ tenantId: tenant, leafUserId: identity.leafUserId, riverChatUserId: riverUser, action: 'token_reset', outcome: 'recorded', occurredAt: nowIso(this.now()) });
    return { session: safeSession(userState.sessions[identity.leafUserId]) };
    });
  }

  async logout({ tenantId, riverChatUserId }) {
    const tenant = requireString(tenantId, 'tenantId');
    const riverUser = requireString(riverChatUserId, 'riverChatUserId');
    return this.store.transact(async (state) => {
    const userState = getUserState(state, tenant, riverUser);
    const identity = userState?.identity;
    if (!identity) {
      throw new FoundationError('IDENTITY_CONTEXT_MISSING', 'LEAF identity binding is not active');
    }
    this.locker.invalidate(userState, identity.leafUserId, 'logged_out');
    identity.bindingStatus = 'revoked';
    revokeUserContexts(state, tenant, riverUser, 'revoked', nowIso(this.now()));
    state.audit.push({ tenantId: tenant, leafUserId: identity.leafUserId, riverChatUserId: riverUser, action: 'logout', outcome: 'recorded', occurredAt: nowIso(this.now()) });
    });
  }

  async status({ tenantId, riverChatUserId }) {
    const tenant = requireString(tenantId, 'tenantId');
    const riverUser = requireString(riverChatUserId, 'riverChatUserId');
    const state = await this.store.load();
    const userState = getUserState(state, tenant, riverUser);
    const identity = safeIdentity(userState?.identity);
    const session = identity ? safeSession(userState.sessions[identity.leafUserId]) : undefined;
    const contexts = Object.values(state.contexts).filter((context) => context.tenantId === tenant && context.riverChatUserId === riverUser).map(safeContext);
    return { identity, session, contexts };
  }
}

export function createFileAccessSource() {
  return {
    async getGroupAccess() {
      throw new FoundationError('ACCESS_SOURCE_NOT_CONFIGURED', 'Access Right MCP adapter is not configured');
    },
  };
}
