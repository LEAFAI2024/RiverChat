import { normalizeServerName } from 'librechat-data-provider';
import { createHash, generateKeyPairSync, randomUUID, sign as rsaSign } from 'node:crypto';
import type {
  BrowserTransportDecision,
  CapabilityAuthorizationRequest,
  CapabilityBinding,
  CapabilityCleanupEvidence,
  CapabilityDecision,
  CapabilityExecutionContext,
  CapabilityExecutionControl,
  CapabilityHubPort,
  CapabilityHubBrowserViewerTicketRequest,
  CapabilityHubSourceRevisionResolver,
  CapabilityOutcome,
  CapabilityRunEndReason,
  CapabilitySourceIdentity,
} from './capabilityHub';
import type { ParsedServerConfig } from '~/mcp/types';
import {
  BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY,
  BROWSER_VIEWER_TICKET_CAPABILITY,
  CAPABILITY_ERROR_CODES,
  CapabilityHubError,
  assertCapabilityBindingSource,
  browserViewerTicketCapability,
} from './capabilityHub';

export const CAPABILITY_HUB_LOCAL_TEST_ISSUER = 'urn:riverchat:capability-hub:local-test';
export const CAPABILITY_HUB_LOCAL_POC_ISSUER = 'urn:riverchat:capability-hub:local-poc';
export const CAPABILITY_HUB_BROWSER_AUDIENCE = 'riverchat-browser-session-mcp';
export const CAPABILITY_HUB_BROWSER_VIEWER_AUDIENCE = 'riverchat-browser-viewer';
export const CAPABILITY_HUB_BROWSER_VIEWER_TOKEN_USE = 'browser_viewer_ticket';
export { BROWSER_VIEWER_TICKET_CAPABILITY as CAPABILITY_HUB_BROWSER_VIEWER_TICKET_CAPABILITY_ID };
export const CAPABILITY_HUB_BROWSER_TRANSPORT_AUDIENCE = 'riverchat-browser-session-mcp-transport';
export const CAPABILITY_HUB_BROWSER_TRANSPORT_TOKEN_USE = 'browser_mcp_transport';
export const CAPABILITY_HUB_JWKS_PATH = '/.well-known/capability-hub/jwks.json';
export const CAPABILITY_HUB_LOCAL_TEST_POLICY_REVISION = 'capability-hub-local-test-v1';
export const CAPABILITY_HUB_LOCAL_POC_POLICY_REVISION = 'capability-hub-local-poc-v1';
const CAPABILITY_HUB_SOURCE_REF_PATTERN = /^rcs_[a-f0-9]{32}$/;
const CAPABILITY_GRANT_LIFETIME_SECONDS = 60;
const CAPABILITY_HUB_BROWSER_TRANSPORT_LIFETIME_SECONDS = 300;
const BROWSER_OPEN_OPERATION = 'browser_open';
const BROWSER_CLOSE_OPERATION = 'browser_close';
const BROWSER_CLOSE_CAPABILITY_ID = 'rc.browser.session.close';

type RuntimeMode = 'development' | 'test' | 'production';

/** Process-owned configuration only; never read from a browser/tool request. */
export type CapabilityHubLocalDependencies = {
  now?: () => number;
};

export type CapabilityHubLocalTestSettings = {
  enabled: boolean;
  maxOutcomeRecords: number;
  runtimeMode: RuntimeMode;
};

export type CapabilityHubLocalPocSettings = {
  enabled: boolean;
  profile: 'single-process-local';
  maxOutcomeRecords: number;
};

export type CapabilityHubLocalSourceRegistration = {
  tenantId: string;
  sourceRef: string;
  sourceRevision: string;
  sourceIdentity: Omit<CapabilitySourceIdentity, 'sourceRevision'>;
  enabled: boolean;
  bindings: readonly CapabilityBinding[];
};

export type CapabilityHubBrowserBindingSource = {
  sourceRef: string;
  sourceRevision: string;
  sourceIdentity: Omit<CapabilitySourceIdentity, 'sourceRevision'>;
};

/** Generate a Hub-owned opaque source reference once when creating an operator registration. */
export function createCapabilityHubSourceRef(): string {
  return `rcs_${randomUUID().replaceAll('-', '')}`;
}

export type CapabilityHubLocalOutcomeRecord = CapabilityOutcome & {
  requestId: string;
  tenantId: string;
  actor: CapabilityExecutionContext['actor'];
  runId: string;
  recordedAt: string;
};

type StoredSourceRegistration = CapabilityHubLocalSourceRegistration & {
  bindings: CapabilityBinding[];
};

type BrowserRunSource = {
  registration: StoredSourceRegistration;
  actor: CapabilityExecutionContext['actor'];
  source: CapabilityExecutionContext['source'];
  runId: string;
  openAuthorized: boolean;
  openOutcome?: 'success' | 'failure' | 'cancelled';
  sessionId?: string;
  ended: boolean;
  closed: boolean;
};

type PendingAuthorization = {
  authorizationId: string;
  sourceRef?: string;
  capabilityId: string;
  action: string;
  recoveryOnly?: boolean;
  sourceRevision?: string;
  sessionCleanupIssued?: boolean;
};

type CapabilityHubRSAJWK = {
  kty: 'RSA';
  use: 'sig';
  alg: 'RS256';
  kid: string;
  n: string;
  e: string;
};

export type CapabilityHubJWKSet = {
  keys: CapabilityHubRSAJWK[];
};

const BROWSER_CAPABILITY_DEFINITIONS: ReadonlyArray<
  Pick<CapabilityBinding, 'id' | 'operation'> & { actionMap?: Record<string, string> }
> = [
  { id: 'rc.browser.session.open', operation: 'browser_open' },
  { id: 'rc.browser.session.status.read', operation: 'browser_status' },
  { id: 'rc.browser.page.snapshot.read', operation: 'browser_snapshot' },
  { id: 'rc.browser.page.frame.read', operation: 'browser_frame' },
  {
    id: 'rc.browser.page.navigate',
    operation: 'browser_act',
    actionMap: {
      navigate: 'rc.browser.page.navigate',
      click: 'rc.browser.page.click',
      type: 'rc.browser.page.type',
      press: 'rc.browser.page.press',
      scroll: 'rc.browser.page.scroll',
    },
  },
  {
    id: 'rc.browser.session.control.claim',
    operation: 'browser_control',
    actionMap: {
      claim: 'rc.browser.session.control.claim',
      release: 'rc.browser.session.control.release',
    },
  },
  {
    id: BROWSER_VIEWER_TICKET_CAPABILITY,
    operation: 'browser_viewer_ticket',
    actionMap: { issue: BROWSER_VIEWER_TICKET_CAPABILITY },
  },
  {
    id: BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY,
    operation: 'browser_viewer_ticket',
    actionMap: { issue: BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY },
  },
  { id: 'rc.browser.session.close', operation: 'browser_close' },
];

function isViewerTicketCapability(capabilityId: string): boolean {
  return (
    capabilityId === BROWSER_VIEWER_TICKET_CAPABILITY ||
    capabilityId === BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY
  );
}

/**
 * Builds the approved v1 Browser bindings around an operator-verified source identity.
 * It never supplies or guesses the tenant, opaque sourceRef, implementation revision,
 * or effective config generation.
 */
export function createCapabilityHubBrowserBindings(
  source: CapabilityHubBrowserBindingSource,
): CapabilityBinding[] {
  if (
    source == null ||
    typeof source.sourceRef !== 'string' ||
    !CAPABILITY_HUB_SOURCE_REF_PATTERN.test(source.sourceRef) ||
    typeof source.sourceRevision !== 'string' ||
    !source.sourceRevision.trim() ||
    source.sourceIdentity == null ||
    (source.sourceIdentity.source !== 'yaml' && source.sourceIdentity.source !== 'config')
  ) {
    throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
  }

  const sourceRef = source.sourceRef.trim();
  const sourceRevision = source.sourceRevision.trim();
  const sourceIdentity = { ...source.sourceIdentity };
  const currentIdentity: CapabilitySourceIdentity = { ...sourceIdentity, sourceRevision };
  return BROWSER_CAPABILITY_DEFINITIONS.map((definition) => {
    const binding: CapabilityBinding = {
      id: definition.id,
      revision: '1',
      sourceKind: 'mcp',
      sourceRef,
      sourceRevision,
      sourceIdentity: { ...sourceIdentity },
      operation: definition.operation,
      ...(definition.actionMap != null && { actionMap: { ...definition.actionMap } }),
      availability: 'platform',
    };
    assertCapabilityBindingSource(binding, currentIdentity);
    return binding;
  });
}

export type CapabilityHubLocalTestProvider = {
  issuer: string;
  jwksPath: typeof CAPABILITY_HUB_JWKS_PATH;
  port: CapabilityHubPort;
  resolveSourceRevision: CapabilityHubSourceRevisionResolver;
  registerSource(input: CapabilityHubLocalSourceRegistration): string;
  setSourceEnabled(tenantId: string, sourceRef: string, enabled: boolean): string;
  getRegistryRevision(): string;
  getJwks(): CapabilityHubJWKSet;
  getOutcomes(tenantId: string): CapabilityHubLocalOutcomeRecord[];
};

export type CapabilityHubJwksResponse = {
  setHeader(name: string, value: string): unknown;
  status(code: number): CapabilityHubJwksResponse;
  json(value: unknown): unknown;
};

function sourceKey(tenantId: string, sourceRef: string): string {
  return JSON.stringify([tenantId, sourceRef]);
}

function runSourceKey(
  context: Pick<CapabilityExecutionContext, 'tenantId' | 'actor' | 'runId'>,
  sourceRef: string,
): string {
  return JSON.stringify([
    context.tenantId,
    context.actor.kind,
    context.actor.id,
    context.runId,
    sourceRef,
  ]);
}

function runIdentityKey(
  context: Pick<CapabilityExecutionContext, 'tenantId' | 'actor' | 'runId'>,
): string {
  return JSON.stringify([context.tenantId, context.actor.kind, context.actor.id, context.runId]);
}

function authorizationKey(
  context: CapabilityExecutionContext,
  capabilityId: string,
  action: string,
): string {
  return JSON.stringify([
    context.requestId,
    context.tenantId,
    context.actor.kind,
    context.actor.id,
    context.runId,
    capabilityId,
    action,
  ]);
}

function cloneBinding(binding: CapabilityBinding): CapabilityBinding {
  return {
    ...binding,
    sourceIdentity: { ...binding.sourceIdentity },
    ...(binding.actionMap != null && { actionMap: { ...binding.actionMap } }),
  };
}

function cloneRegistration(
  registration: CapabilityHubLocalSourceRegistration,
): StoredSourceRegistration {
  return {
    ...registration,
    sourceIdentity: { ...registration.sourceIdentity },
    bindings: registration.bindings.map(cloneBinding),
  };
}

function validateContext(
  context: CapabilityExecutionContext,
  control: CapabilityExecutionControl,
  now: () => number,
): void {
  if (control.signal.aborted) {
    control.signal.throwIfAborted();
  }
  if (
    typeof context.requestId !== 'string' ||
    !context.requestId.trim() ||
    typeof context.tenantId !== 'string' ||
    !context.tenantId.trim() ||
    context.actor == null ||
    (context.actor.kind !== 'user' && context.actor.kind !== 'service') ||
    typeof context.actor.id !== 'string' ||
    !context.actor.id.trim() ||
    typeof context.runId !== 'string' ||
    !context.runId.trim() ||
    !['chat', 'delegated', 'scheduled', 'browser_ui'].includes(context.source)
  ) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
  if (
    (context.source === 'browser_ui' &&
      context.actor.kind === 'user' &&
      context.sessionLifetime !== 'until_closed') ||
    (context.sessionLifetime != null &&
      (context.sessionLifetime !== 'until_closed' ||
        context.source !== 'browser_ui' ||
        context.actor.kind !== 'user' ||
        context.deadlineAt != null ||
        control.deadlineAt != null))
  ) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
  const deadlineAt = control.deadlineAt ?? context.deadlineAt;
  if (deadlineAt != null) {
    const deadline = Date.parse(deadlineAt);
    if (!Number.isFinite(deadline)) {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    if (deadline <= now()) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
  }
}

function validateAuthorizationRequest(
  context: CapabilityExecutionContext,
  request: CapabilityAuthorizationRequest,
): void {
  const required = [
    request.sourceRef,
    request.sourceRevision,
    request.capabilityId,
    request.capabilityRevision,
    request.action,
    request.runId,
  ];
  if (
    required.some((value) => typeof value !== 'string' || !value.trim()) ||
    request.runId !== context.runId ||
    (request.viewerAccessRevision != null &&
      (!Number.isSafeInteger(request.viewerAccessRevision) || request.viewerAccessRevision < 1)) ||
    (context.source === 'browser_ui' &&
      isViewerTicketCapability(request.capabilityId) &&
      request.viewerAccessRevision == null) ||
    (request.resourceRef != null &&
      (typeof request.resourceRef !== 'string' || !request.resourceRef.trim())) ||
    (request.sessionId != null &&
      (typeof request.sessionId !== 'string' || !request.sessionId.trim()))
  ) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
}

function validateRegistration(
  input: CapabilityHubLocalSourceRegistration,
): StoredSourceRegistration {
  if (
    typeof input.tenantId !== 'string' ||
    !input.tenantId.trim() ||
    typeof input.sourceRef !== 'string' ||
    !CAPABILITY_HUB_SOURCE_REF_PATTERN.test(input.sourceRef) ||
    typeof input.sourceRevision !== 'string' ||
    !input.sourceRevision.trim() ||
    typeof input.enabled !== 'boolean' ||
    !Array.isArray(input.bindings) ||
    input.bindings.length === 0
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  const identity = input.sourceIdentity;
  if (
    identity == null ||
    typeof identity.source !== 'string' ||
    typeof identity.normalizedServerName !== 'string' ||
    !identity.normalizedServerName.trim() ||
    normalizeServerName(identity.normalizedServerName) !== identity.normalizedServerName ||
    typeof identity.serverGeneration !== 'string' ||
    !identity.serverGeneration.trim() ||
    (identity.dbId != null && (!identity.dbId.trim() || !identity.ownerId?.trim())) ||
    (identity.dbId == null && identity.ownerId != null)
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  if (input.bindings.some((binding) => binding.sourceRef !== input.sourceRef)) {
    throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
  }
  const currentIdentity: CapabilitySourceIdentity = {
    ...identity,
    sourceRevision: input.sourceRevision,
  };
  const bindings = input.bindings.map((binding) => {
    assertCapabilityBindingSource(binding, currentIdentity);
    return cloneBinding(binding);
  });
  const browserBindings = bindings.filter(
    (binding) =>
      binding.id.startsWith('rc.browser.') ||
      Object.values(binding.actionMap ?? {}).some((id) => id.startsWith('rc.browser.')),
  );
  if (browserBindings.length > 0) {
    const hasOpen = browserBindings.some(
      (binding) =>
        binding.operation === BROWSER_OPEN_OPERATION && binding.id === 'rc.browser.session.open',
    );
    const hasClose = browserBindings.some(
      (binding) =>
        binding.operation === BROWSER_CLOSE_OPERATION && binding.id === BROWSER_CLOSE_CAPABILITY_ID,
    );
    if (identity.source !== 'yaml' && identity.source !== 'config') {
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    }
    if (!hasOpen || !hasClose) {
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    }
  }
  return {
    ...input,
    tenantId: input.tenantId.trim(),
    sourceRef: input.sourceRef.trim(),
    sourceRevision: input.sourceRevision.trim(),
    sourceIdentity: { ...identity },
    bindings,
  };
}

function bindingMapsRequest(
  binding: CapabilityBinding,
  request: CapabilityAuthorizationRequest,
): boolean {
  if (binding.revision !== request.capabilityRevision) {
    return false;
  }
  if (binding.actionMap != null) {
    return binding.actionMap[request.action] === request.capabilityId;
  }
  if (binding.id !== request.capabilityId) {
    return false;
  }
  const browserAction = {
    browser_open: 'open',
    browser_status: 'read',
    browser_snapshot: 'read',
    browser_frame: 'read',
    browser_close: 'close',
  }[binding.operation];
  return request.action === (browserAction ?? binding.operation);
}

function isBrowserBinding(binding: CapabilityBinding): boolean {
  return (
    binding.id.startsWith('rc.browser.') ||
    Object.values(binding.actionMap ?? {}).some((id) => id.startsWith('rc.browser.'))
  );
}

function isVerifiedCleanup(cleanup: CapabilityCleanupEvidence | undefined): boolean {
  return (
    cleanup != null &&
    cleanup.verified === true &&
    cleanup.contextClosed === true &&
    cleanup.profileRemoved === true &&
    cleanup.processExitVerified === true &&
    Array.isArray(cleanup.remainingPids) &&
    cleanup.remainingPids.length === 0
  );
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function resolveOpenOutcome(
  outcome: CapabilityOutcome['outcome'],
): BrowserRunSource['openOutcome'] {
  switch (outcome) {
    case 'success':
      return 'success';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'failure';
  }
}

function cloneOutcomeRecord(
  record: CapabilityHubLocalOutcomeRecord,
): CapabilityHubLocalOutcomeRecord {
  return {
    ...record,
    actor: { ...record.actor },
    ...(record.cleanup != null && {
      cleanup: {
        ...record.cleanup,
        ...(record.cleanup.remainingPids != null && {
          remainingPids: [...record.cleanup.remainingPids],
        }),
      },
    }),
  };
}

function createEphemeralSigner(issuer: string): {
  signViewerRevocation(
    context: CapabilityExecutionContext,
    request: CapabilityHubBrowserViewerTicketRequest & { viewerAccessRevision: number },
    policyRevision: string,
    now: number,
  ): string;
  jwk: CapabilityHubRSAJWK;
  signCleanupLifecycle(
    context: CapabilityExecutionContext,
    request: CapabilityAuthorizationRequest,
    policyRevision: string,
    now: number,
  ): string;
  signRunCancelLifecycle(
    context: CapabilityExecutionContext,
    request: CapabilityAuthorizationRequest,
    policyRevision: string,
    now: number,
    ownerCloseRecovery?: boolean,
  ): string;
  signBrowserTransport(
    context: CapabilityExecutionContext,
    request: { sourceRef: string; sourceRevision: string },
    issuedAt: number,
    expiresAt: number,
    jti: string,
  ): string;
  signGrant(
    context: CapabilityExecutionContext,
    request: CapabilityAuthorizationRequest,
    policyRevision: string,
    now: number,
  ): string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicExponent: 0x10001,
  });
  const publicJwk = publicKey.export({ format: 'jwk' });
  if (
    publicJwk.kty !== 'RSA' ||
    typeof publicJwk.n !== 'string' ||
    typeof publicJwk.e !== 'string'
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  const thumbprint = JSON.stringify({
    e: publicJwk.e,
    kty: publicJwk.kty,
    n: publicJwk.n,
  });
  const kid = createHash('sha256').update(thumbprint).digest('base64url');
  const jwk: CapabilityHubRSAJWK = {
    kty: 'RSA',
    use: 'sig',
    alg: 'RS256',
    kid,
    n: publicJwk.n,
    e: publicJwk.e,
  };
  const sign = (claims: Record<string, unknown>): string => {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString(
      'base64url',
    );
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const input = header + '.' + payload;
    const signature = rsaSign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
    return input + '.' + signature;
  };

  return {
    jwk,
    signViewerRevocation(context, request, policyRevision, now) {
      const issuedAt = Math.floor(now / 1000);
      return sign({
        iss: issuer,
        aud: 'riverchat-browser-session-lifecycle',
        token_use: 'browser_viewer_access_revoke_v1',
        sub: context.runId,
        tid: context.tenantId,
        actor: context.actor,
        run_id: context.runId,
        session_id: request.sessionId,
        run_source: 'browser_ui',
        session_lifetime: 'until_closed',
        viewer_access_revision: request.viewerAccessRevision,
        source_ref: request.sourceRef,
        source_revision: request.sourceRevision,
        capability_id: 'rc.browser.viewer.access.revoke',
        capability_revision: '1',
        action: 'revoke',
        scope: 'rc.browser.viewer.access.revoke',
        request_id: context.requestId,
        policy_revision: policyRevision,
        jti: randomUUID(),
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + CAPABILITY_GRANT_LIFETIME_SECONDS,
      });
    },
    signRunCancelLifecycle(context, request, policyRevision, now, ownerCloseRecovery = false) {
      const issuedAt = Math.floor(now / 1000);
      return sign({
        iss: issuer,
        aud: 'riverchat-browser-session-lifecycle',
        token_use: 'browser_run_cancel_v1',
        ...(ownerCloseRecovery && { cleanup_intent: 'owner_close_recovery' }),
        sub: context.runId,
        tid: context.tenantId,
        actor: context.actor,
        run_id: context.runId,
        run_source: 'browser_ui',
        source_ref: request.sourceRef,
        source_revision: request.sourceRevision,
        capability_id: request.capabilityId,
        capability_revision: request.capabilityRevision,
        action: 'close',
        scope: request.capabilityId,
        request_id: context.requestId,
        policy_revision: policyRevision,
        jti: randomUUID(),
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + CAPABILITY_GRANT_LIFETIME_SECONDS,
      });
    },
    signCleanupLifecycle(context, request, policyRevision, now) {
      const issuedAt = Math.floor(now / 1000);
      return sign({
        iss: issuer,
        aud: 'riverchat-browser-session-lifecycle',
        token_use: 'browser_session_review_close',
        sub: context.runId,
        tid: context.tenantId,
        actor: context.actor,
        run_id: context.runId,
        session_id: request.sessionId,
        source_ref: request.sourceRef,
        source_revision: request.sourceRevision,
        capability_id: request.capabilityId,
        capability_revision: request.capabilityRevision,
        action: 'close',
        scope: request.capabilityId,
        request_id: context.requestId,
        policy_revision: policyRevision,
        jti: randomUUID(),
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + CAPABILITY_GRANT_LIFETIME_SECONDS,
      });
    },
    signBrowserTransport(context, request, issuedAt, expiresAt, jti) {
      return sign({
        iss: issuer,
        aud: CAPABILITY_HUB_BROWSER_TRANSPORT_AUDIENCE,
        token_use: CAPABILITY_HUB_BROWSER_TRANSPORT_TOKEN_USE,
        sub: context.actor.id,
        tid: context.tenantId,
        actor: context.actor,
        source_ref: request.sourceRef,
        source_revision: request.sourceRevision,
        run_id: context.runId,
        run_source: context.source,
        ...(context.sessionLifetime === 'until_closed' && {
          session_lifetime: 'until_closed',
        }),
        jti,
        iat: issuedAt,
        nbf: issuedAt,
        exp: expiresAt,
      });
    },
    signGrant(context, request, policyRevision, now) {
      const issuedAt = Math.floor(now / 1000);
      if (isViewerTicketCapability(request.capabilityId) && request.action === 'issue') {
        return sign({
          iss: issuer,
          aud: CAPABILITY_HUB_BROWSER_VIEWER_AUDIENCE,
          token_use: CAPABILITY_HUB_BROWSER_VIEWER_TOKEN_USE,
          sub: context.runId,
          tid: context.tenantId,
          actor: context.actor,
          capability_id: request.capabilityId,
          capability_revision: request.capabilityRevision,
          action: request.action,
          scope: request.capabilityId,
          request_id: context.requestId,
          run_id: request.runId,
          session_id: request.sessionId,
          ...(request.viewerAccessRevision != null && {
            viewer_access_revision: request.viewerAccessRevision,
          }),
          ...(context.sessionLifetime === 'until_closed' && {
            session_lifetime: 'until_closed',
            run_source: 'browser_ui',
          }),
          policy_revision: policyRevision,
          jti: randomUUID(),
          iat: issuedAt,
          nbf: issuedAt,
          exp: issuedAt + CAPABILITY_GRANT_LIFETIME_SECONDS,
        });
      }
      return sign({
        iss: issuer,
        aud: CAPABILITY_HUB_BROWSER_AUDIENCE,
        sub: context.runId,
        tid: context.tenantId,
        actor: context.actor,
        ...(context.agent != null && { agent: context.agent }),
        ...(context.skill != null && { skill: context.skill }),
        ...(context.communityId != null && { community_id: context.communityId }),
        ...(context.groupId != null && { group_id: context.groupId }),
        ...(context.projectId != null && { project_id: context.projectId }),
        capability_id: request.capabilityId,
        capability_revision: request.capabilityRevision,
        action: request.action,
        scope: request.capabilityId,
        request_id: context.requestId,
        run_id: request.runId,
        ...(request.sessionId != null && { session_id: request.sessionId }),
        ...(context.sessionLifetime === 'until_closed' && {
          session_lifetime: 'until_closed',
          run_source: 'browser_ui',
        }),
        policy_revision: policyRevision,
        jti: randomUUID(),
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + CAPABILITY_GRANT_LIFETIME_SECONDS,
      });
    },
  };
}

/**
 * Creates an explicitly enabled, single-process provider for local Browser POC only.
 * It has no default registrations; operator-verified source bindings must be registered.
 */
export function createCapabilityHubLocalTestProvider(
  settings: CapabilityHubLocalTestSettings,
  dependencies: CapabilityHubLocalDependencies = {},
): CapabilityHubLocalTestProvider {
  if (
    settings == null ||
    settings.enabled !== true ||
    (settings.runtimeMode !== 'development' && settings.runtimeMode !== 'test') ||
    !Number.isSafeInteger(settings.maxOutcomeRecords) ||
    settings.maxOutcomeRecords < 1 ||
    settings.maxOutcomeRecords > 10_000
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }

  return createCapabilityHubProvider(
    settings,
    {
      issuer: CAPABILITY_HUB_LOCAL_TEST_ISSUER,
      policyRevision: CAPABILITY_HUB_LOCAL_TEST_POLICY_REVISION,
    },
    dependencies,
  );
}

/**
 * Creates the explicitly configured, process-local Hub authority used by the local Browser POC.
 * Unlike localTest this profile can run in the production-mode API container, but it remains an
 * ephemeral, single-process fixture: restart rotates its key and clears its registrations.
 */
export function createCapabilityHubLocalPocProvider(
  settings: CapabilityHubLocalPocSettings,
  dependencies: CapabilityHubLocalDependencies = {},
): CapabilityHubLocalTestProvider {
  if (
    settings == null ||
    settings.enabled !== true ||
    settings.profile !== 'single-process-local' ||
    !Number.isSafeInteger(settings.maxOutcomeRecords) ||
    settings.maxOutcomeRecords < 1 ||
    settings.maxOutcomeRecords > 10_000
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }

  return createCapabilityHubProvider(
    settings,
    {
      issuer: CAPABILITY_HUB_LOCAL_POC_ISSUER,
      policyRevision: CAPABILITY_HUB_LOCAL_POC_POLICY_REVISION,
    },
    dependencies,
  );
}

function createCapabilityHubProvider(
  settings: { maxOutcomeRecords: number },
  authority: { issuer: string; policyRevision: string },
  dependencies: CapabilityHubLocalDependencies,
): CapabilityHubLocalTestProvider {
  const signer = createEphemeralSigner(authority.issuer);
  const now = dependencies.now ?? Date.now;
  const sources = new Map<string, StoredSourceRegistration>();
  const browserRuns = new Map<string, BrowserRunSource>();
  const endedBrowserRuns = new Set<string>();
  const browserRunIdentities = new Map<
    string,
    {
      scope: string;
      runId: string;
      tenantId: string;
      actorId: string;
      conversationId?: string;
      conversationBinding?: {
        conversationId: string;
        policyRevision: string;
      };
    }
  >();
  const pendingAuthorizations = new Map<string, PendingAuthorization[]>();
  const outcomes: CapabilityHubLocalOutcomeRecord[] = [];

  const getRegistryRevision = (): string => {
    const snapshot = [...sources.values()]
      .sort((left, right) =>
        sourceKey(left.tenantId, left.sourceRef).localeCompare(
          sourceKey(right.tenantId, right.sourceRef),
        ),
      )
      .map((source) => ({
        tenantId: source.tenantId,
        sourceRef: source.sourceRef,
        sourceRevision: source.sourceRevision,
        sourceIdentity: source.sourceIdentity,
        enabled: source.enabled,
        bindings: [...source.bindings]
          .sort((left, right) =>
            JSON.stringify([left.operation, left.id, left.revision]).localeCompare(
              JSON.stringify([right.operation, right.id, right.revision]),
            ),
          )
          .map((binding) => ({
            id: binding.id,
            revision: binding.revision,
            sourceKind: binding.sourceKind,
            sourceRef: binding.sourceRef,
            sourceRevision: binding.sourceRevision,
            sourceIdentity: binding.sourceIdentity,
            operation: binding.operation,
            actionMap: binding.actionMap ?? null,
            availability: binding.availability,
          })),
      }));
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  };

  const recordPendingAuthorization = (
    context: CapabilityExecutionContext,
    request: CapabilityAuthorizationRequest,
    sourceRef?: string,
    recoveryOnly = false,
  ): string => {
    const key = authorizationKey(context, request.capabilityId, request.action);
    const pending = pendingAuthorizations.get(key) ?? [];
    const authorizationId = randomUUID();
    pending.push({
      authorizationId,
      ...(sourceRef != null && { sourceRef }),
      sourceRevision: request.sourceRevision,
      capabilityId: request.capabilityId,
      action: request.action,
      ...(recoveryOnly && { recoveryOnly: true }),
    });
    pendingAuthorizations.set(key, pending);
    return authorizationId;
  };

  const port: CapabilityHubPort = {
    async recoverBrowserRunCleanup(context, request, control) {
      validateContext(context, control, now);
      if (
        context.source !== 'browser_ui' ||
        context.actor.kind !== 'user' ||
        context.sessionLifetime !== 'until_closed' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          context.runId,
        ) ||
        [
          context.requestId,
          context.tenantId,
          context.actor.id,
          request.sourceRef,
          request.sourceRevision,
        ].some((value) => typeof value !== 'string' || !value.trim() || hasControlCharacters(value))
      )
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      const registration = sources.get(sourceKey(context.tenantId, request.sourceRef));
      if (!registration) throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
      if (registration.sourceRevision !== request.sourceRevision)
        throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
      const closeBinding = registration.bindings.find(
        (binding) =>
          binding.operation === BROWSER_CLOSE_OPERATION &&
          binding.id === BROWSER_CLOSE_CAPABILITY_ID,
      );
      if (!closeBinding) throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
      const knownForeignRun = [...browserRuns.values()].some(
        (state) =>
          state.registration.tenantId === context.tenantId &&
          state.runId === context.runId &&
          (state.actor.kind !== context.actor.kind || state.actor.id !== context.actor.id),
      );
      if (knownForeignRun) throw new CapabilityHubError('CAPABILITY_DENIED');
      const cancelRequest: CapabilityAuthorizationRequest = {
        sourceRef: registration.sourceRef,
        sourceRevision: registration.sourceRevision,
        capabilityId: closeBinding.id,
        capabilityRevision: closeBinding.revision,
        action: 'close',
        runId: context.runId,
      };
      // Disabled normal capabilities must not prevent owner cleanup. Engine remains the owner fence.
      // Do not create active run state or mark it closed merely because a grant was issued.
      return {
        cleanupRequired: true,
        cleanupRunLifecycleGrant: signer.signRunCancelLifecycle(
          context,
          cancelRequest,
          authority.policyRevision,
          now(),
          true,
        ),
        cleanupAuthorizationId: recordPendingAuthorization(
          context,
          cancelRequest,
          registration.sourceRef,
          true,
        ),
        policyRevision: authority.policyRevision,
      };
    },
    async recoverBrowserSessionCleanup(context, request, control) {
      validateContext(context, control, now);
      if (
        context.source !== 'browser_ui' ||
        context.actor.kind !== 'user' ||
        context.sessionLifetime !== 'until_closed' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          request.sessionId,
        )
      )
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      const registration = sources.get(sourceKey(context.tenantId, request.sourceRef));
      if (!registration) throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
      if (registration.sourceRevision !== request.sourceRevision)
        throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
      const key = authorizationKey(context, BROWSER_CLOSE_CAPABILITY_ID, 'close');
      const pending = pendingAuthorizations
        .get(key)
        ?.find(
          (candidate) =>
            candidate.authorizationId === request.cleanupAuthorizationId &&
            candidate.sourceRef === request.sourceRef &&
            candidate.sourceRevision === request.sourceRevision &&
            candidate.recoveryOnly === true &&
            !candidate.sessionCleanupIssued,
        );
      if (!pending) throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      const binding = registration.bindings.find(
        (candidate) =>
          candidate.operation === BROWSER_CLOSE_OPERATION && candidate.id === pending.capabilityId,
      );
      if (!binding) throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
      pending.sessionCleanupIssued = true;
      return {
        grant: signer.signCleanupLifecycle(
          context,
          {
            sourceRef: request.sourceRef,
            sourceRevision: request.sourceRevision,
            capabilityId: binding.id,
            capabilityRevision: binding.revision,
            action: 'close',
            runId: context.runId,
            sessionId: request.sessionId,
          },
          authority.policyRevision,
          now(),
        ),
      };
    },
    async beginRun(request, control) {
      if (control.signal.aborted) control.signal.throwIfAborted();
      const scope = JSON.stringify([
        request?.tenantId,
        request?.actor?.kind,
        request?.actor?.id,
        request?.conversationId,
        request?.agent,
        request?.skill,
        request?.communityId,
        request?.groupId,
        request?.projectId,
        request?.deadlineAt,
      ]);
      if (
        !request ||
        typeof request.requestId !== 'string' ||
        !request.requestId.trim() ||
        typeof request.tenantId !== 'string' ||
        !request.tenantId.trim() ||
        request.actor?.kind !== 'user' ||
        typeof request.actor.id !== 'string' ||
        !request.actor.id.trim()
      ) {
        return { decision: 'deny', code: 'CAPABILITY_CONTEXT_REQUIRED' };
      }
      const key = JSON.stringify([
        request.tenantId,
        request.actor.kind,
        request.actor.id,
        request.requestId,
      ]);
      const existing = browserRunIdentities.get(key);
      if (existing) {
        if (
          existing.scope !== scope ||
          endedBrowserRuns.has(
            JSON.stringify([existing.tenantId, 'user', existing.actorId, existing.runId]),
          )
        ) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_RUN_REVOKED',
            policyRevision: authority.policyRevision,
          };
        }
        return {
          decision: 'allow',
          runId: existing.runId,
          source: 'browser_ui',
          sessionLifetime: 'until_closed',
          policyRevision: authority.policyRevision,
        };
      }
      const hasBrowserSource = [...sources.values()].some(
        (source) =>
          source.tenantId === request.tenantId &&
          source.enabled &&
          source.bindings.some(
            (binding) => binding.sourceKind === 'mcp' && isBrowserBinding(binding),
          ),
      );
      if (!hasBrowserSource) {
        return {
          decision: 'deny',
          code: 'CAPABILITY_NOT_REGISTERED',
          policyRevision: authority.policyRevision,
        };
      }
      if (request.deadlineAt != null) {
        return {
          decision: 'deny',
          code: 'CAPABILITY_CONTEXT_REQUIRED',
          policyRevision: authority.policyRevision,
        };
      }
      const lease = {
        scope,
        runId: randomUUID(),
        tenantId: request.tenantId,
        actorId: request.actor.id,
        conversationId: request.conversationId,
      };
      browserRunIdentities.set(key, lease);
      return {
        decision: 'allow',
        runId: lease.runId,
        source: 'browser_ui',
        sessionLifetime: 'until_closed',
        policyRevision: authority.policyRevision,
      };
    },
    async bindBrowserRunConversation(context, request, control) {
      validateContext(context, control, now);
      const deny = (code: 'CAPABILITY_CONTEXT_REQUIRED' | 'CAPABILITY_RUN_REVOKED') => ({
        decision: 'deny' as const,
        code,
        policyRevision: authority.policyRevision,
      });
      if (
        context.source !== 'browser_ui' ||
        context.actor.kind !== 'user' ||
        request.version !== 1 ||
        request.expectedConversationId !== null ||
        typeof request.conversationId !== 'string' ||
        !request.conversationId.trim() ||
        request.conversationId !== request.conversationId.trim() ||
        request.conversationId.length > 256 ||
        context.conversationId !== request.conversationId ||
        request.expectedPolicyRevision !== authority.policyRevision
      ) {
        return deny('CAPABILITY_CONTEXT_REQUIRED');
      }
      const runIdentity = [...browserRunIdentities.values()].find(
        (candidate) =>
          candidate.runId === context.runId &&
          candidate.tenantId === context.tenantId &&
          candidate.actorId === context.actor.id,
      );
      if (!runIdentity || endedBrowserRuns.has(runIdentityKey(context)))
        return deny('CAPABILITY_RUN_REVOKED');
      const hasLiveSource = [...browserRuns.values()].some(
        (state) =>
          state.registration.tenantId === context.tenantId &&
          state.actor.kind === context.actor.kind &&
          state.actor.id === context.actor.id &&
          state.runId === context.runId &&
          state.source === 'browser_ui' &&
          state.openOutcome === 'success' &&
          !state.ended &&
          !state.closed &&
          sources.get(sourceKey(context.tenantId, state.registration.sourceRef))?.enabled === true,
      );
      if (!hasLiveSource) return deny('CAPABILITY_RUN_REVOKED');
      if (runIdentity.conversationId != null) {
        const receipt = runIdentity.conversationBinding;
        if (
          runIdentity.conversationId !== request.conversationId ||
          !receipt ||
          receipt.conversationId !== request.conversationId ||
          receipt.policyRevision !== request.expectedPolicyRevision
        )
          return deny('CAPABILITY_CONTEXT_REQUIRED');
      } else {
        // Update the same begin-request index's scope too. An old unbound begin retry
        // must not recover this run as though it were still unbound.
        const scope: unknown[] = JSON.parse(runIdentity.scope);
        scope[3] = request.conversationId;
        runIdentity.scope = JSON.stringify(scope);
        runIdentity.conversationId = request.conversationId;
        runIdentity.conversationBinding = {
          conversationId: request.conversationId,
          policyRevision: authority.policyRevision,
        };
      }
      return {
        decision: 'allow',
        version: 1,
        runId: context.runId,
        conversationId: runIdentity.conversationId,
        policyRevision: authority.policyRevision,
      };
    },
    async listAvailable(context, control) {
      validateContext(context, control, now);
      return {
        registryRevision: getRegistryRevision(),
        capabilities: [...sources.values()]
          .filter((source) => source.enabled && source.tenantId === context.tenantId)
          .flatMap((source) =>
            source.bindings
              .filter((binding) => !isViewerTicketCapability(binding.id))
              .map(cloneBinding),
          ),
      };
    },

    async issueBrowserTransport(
      context: CapabilityExecutionContext,
      request: { sourceRef: string; sourceRevision: string },
      control: CapabilityExecutionControl,
    ): Promise<BrowserTransportDecision> {
      if (control.signal.aborted) {
        control.signal.throwIfAborted();
      }
      try {
        const issuedAtMs = now();
        validateContext(context, control, () => issuedAtMs);
        if (endedBrowserRuns.has(runIdentityKey(context))) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_RUN_REVOKED',
            policyRevision: authority.policyRevision,
          };
        }
        if (
          typeof request?.sourceRef !== 'string' ||
          !request.sourceRef.trim() ||
          typeof request.sourceRevision !== 'string' ||
          !request.sourceRevision.trim()
        ) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_CONTEXT_REQUIRED',
            policyRevision: CAPABILITY_HUB_LOCAL_TEST_POLICY_REVISION,
          };
        }
        const registration = sources.get(sourceKey(context.tenantId, request.sourceRef));
        if (
          !registration ||
          !registration.bindings.some(
            (binding) => binding.sourceKind === 'mcp' && isBrowserBinding(binding),
          )
        ) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_NOT_REGISTERED',
            policyRevision: authority.policyRevision,
          };
        }
        if (request.sourceRevision !== registration.sourceRevision) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_REVISION_MISMATCH',
            policyRevision: CAPABILITY_HUB_LOCAL_TEST_POLICY_REVISION,
          };
        }
        if (!registration.enabled) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_DISABLED',
            policyRevision: authority.policyRevision,
          };
        }
        const issuedAt = Math.floor(issuedAtMs / 1000);
        const deadlineValues = [control.deadlineAt, context.deadlineAt].filter(
          (deadline): deadline is string => deadline != null,
        );
        const deadlines = deadlineValues.map(Date.parse);
        if (deadlines.some((deadline) => !Number.isFinite(deadline))) {
          throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
        }
        const deadlineAt = deadlines.length > 0 ? Math.min(...deadlines) : undefined;
        const expiresAt = Math.min(
          issuedAt + CAPABILITY_HUB_BROWSER_TRANSPORT_LIFETIME_SECONDS,
          deadlineAt == null ? Number.POSITIVE_INFINITY : Math.floor(deadlineAt / 1000),
        );
        if (expiresAt <= issuedAt) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_RUN_REVOKED',
            policyRevision: authority.policyRevision,
          };
        }
        const jti = randomUUID();
        return {
          decision: 'allow',
          token: signer.signBrowserTransport(context, request, issuedAt, expiresAt, jti),
          jti,
          expiresAt: new Date(expiresAt * 1000).toISOString(),
          policyRevision: authority.policyRevision,
        };
      } catch (error) {
        if (control.signal.aborted) {
          control.signal.throwIfAborted();
        }
        if (error instanceof CapabilityHubError) {
          return {
            decision: 'deny',
            code: error.code,
            policyRevision: authority.policyRevision,
          };
        }
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
    },
    async issueBrowserViewerRevocationGrant(context, request, control) {
      validateContext(context, control, now);
      control.signal.throwIfAborted();
      const state = browserRuns.get(runSourceKey(context, request.sourceRef));
      if (
        context.source !== 'browser_ui' ||
        context.actor.kind !== 'user' ||
        context.sessionLifetime !== 'until_closed' ||
        !state ||
        state.closed ||
        state.sessionId !== request.sessionId ||
        state.registration.sourceRevision !== request.sourceRevision ||
        !Number.isSafeInteger(request.viewerAccessRevision) ||
        request.viewerAccessRevision < 1
      ) {
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
      return {
        grant: signer.signViewerRevocation(context, request, authority.policyRevision, now()),
      };
    },
    issueBrowserViewerTicketGrant(
      context,
      request: CapabilityHubBrowserViewerTicketRequest,
      control,
    ) {
      return port.authorize(
        context,
        {
          sourceRef: request.sourceRef,
          sourceRevision: request.sourceRevision,
          capabilityId: browserViewerTicketCapability(context.source),
          capabilityRevision: '1',
          action: 'issue',
          runId: context.runId,
          sessionId: request.sessionId,
          viewerAccessRevision: request.viewerAccessRevision,
        },
        control,
      );
    },
    async authorize(context, request, control): Promise<CapabilityDecision> {
      if (control.signal.aborted) {
        control.signal.throwIfAborted();
      }
      try {
        validateContext(context, control, now);
        validateAuthorizationRequest(context, request);
        if (endedBrowserRuns.has(runIdentityKey(context))) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_RUN_REVOKED',
            policyRevision: authority.policyRevision,
          };
        }
        const registration = sources.get(sourceKey(context.tenantId, request.sourceRef));
        if (!registration) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_NOT_REGISTERED',
            policyRevision: authority.policyRevision,
          };
        }
        if (request.sourceRevision !== registration.sourceRevision) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_REVISION_MISMATCH',
            policyRevision: authority.policyRevision,
          };
        }
        const matchingBindings = registration.bindings.filter((binding) =>
          bindingMapsRequest(binding, request),
        );
        if (matchingBindings.length !== 1) {
          return {
            decision: 'deny',
            code:
              matchingBindings.length > 1
                ? 'CAPABILITY_AUTHORITY_UNAVAILABLE'
                : 'CAPABILITY_NOT_REGISTERED',
            policyRevision: authority.policyRevision,
          };
        }
        const binding = matchingBindings[0];
        const browser = isBrowserBinding(binding);
        const stateKey = runSourceKey(context, registration.sourceRef);
        let runState = browserRuns.get(stateKey);
        if (
          request.capabilityId === BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY &&
          (context.source !== 'browser_ui' ||
            context.actor.kind !== 'user' ||
            runState?.source !== 'browser_ui')
        ) {
          return {
            decision: 'deny',
            code: 'CAPABILITY_DENIED',
            policyRevision: authority.policyRevision,
          };
        }
        const grant = browser
          ? signer.signGrant(context, request, authority.policyRevision, now())
          : undefined;
        if (!registration.enabled) {
          const cleanupOnly =
            request.action === 'close' && runState?.openAuthorized === true && !runState.closed;
          if (!cleanupOnly) {
            return {
              decision: 'deny',
              code: 'CAPABILITY_DISABLED',
              policyRevision: authority.policyRevision,
            };
          }
        }
        if (browser) {
          if (request.action === 'open') {
            const replayUnconfirmed =
              context.source === 'browser_ui' &&
              runState?.source === 'browser_ui' &&
              !runState.ended &&
              !runState.closed &&
              runState.sessionId == null &&
              runState.openOutcome !== 'success';
            if (
              request.sessionId != null ||
              (runState != null && !runState.closed && !replayUnconfirmed)
            ) {
              return {
                decision: 'deny',
                code: 'CAPABILITY_DENIED',
                policyRevision: authority.policyRevision,
              };
            }
            const closeBinding = registration.bindings.find(
              (candidate) =>
                candidate.operation === BROWSER_CLOSE_OPERATION &&
                candidate.id === BROWSER_CLOSE_CAPABILITY_ID,
            );
            if (!closeBinding) {
              return {
                decision: 'deny',
                code: 'CAPABILITY_CLEANUP_FAILED',
                policyRevision: authority.policyRevision,
              };
            }
            if (!replayUnconfirmed)
              runState = {
                registration: cloneRegistration(registration),
                actor: { ...context.actor },
                source: context.source,
                runId: context.runId,
                openAuthorized: true,
                ended: false,
                closed: false,
              };
          } else {
            if (
              !runState ||
              !runState.openAuthorized ||
              (runState.ended && request.action !== 'close') ||
              runState.closed ||
              runState.actor.kind !== context.actor.kind ||
              runState.actor.id !== context.actor.id ||
              request.sessionId == null
            ) {
              return {
                decision: 'deny',
                code: 'CAPABILITY_CONTEXT_REQUIRED',
                policyRevision: authority.policyRevision,
              };
            }
            if (runState.sessionId != null && runState.sessionId !== request.sessionId) {
              return {
                decision: 'deny',
                code: 'CAPABILITY_CONTEXT_REQUIRED',
                policyRevision: authority.policyRevision,
              };
            }
            if (request.action !== 'close' && runState.openOutcome !== 'success') {
              return {
                decision: 'deny',
                code: 'CAPABILITY_DENIED',
                policyRevision: authority.policyRevision,
              };
            }
            runState.sessionId ??= request.sessionId;
            if (request.action === 'close' && (!registration.enabled || runState.ended)) {
              runState.ended = true;
            }
          }
        }
        if (browser && request.action === 'open' && runState != null) {
          browserRuns.set(stateKey, runState);
        }
        const authorizationId = recordPendingAuthorization(
          context,
          request,
          registration.sourceRef,
        );
        return {
          decision: 'allow',
          authorizationId,
          policyRevision: authority.policyRevision,
          ...(grant != null && { grant }),
        };
      } catch (error) {
        if (control.signal.aborted) {
          control.signal.throwIfAborted();
        }
        if (error instanceof CapabilityHubError) {
          return {
            decision: 'deny',
            code: error.code,
            policyRevision: authority.policyRevision,
          };
        }
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
    },

    async endRun(
      context,
      request: { reason: CapabilityRunEndReason; sourceRef?: string; sessionId?: string },
      control,
    ) {
      validateContext(context, control, now);
      if (
        !['completed', 'cancelled', 'failed', 'timed_out', 'revoked', 'lease_expired'].includes(
          request.reason,
        ) ||
        (context.sessionLifetime === 'until_closed' && request.reason === 'lease_expired')
      ) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      const runStates = [...browserRuns.values()].filter(
        (candidate) =>
          candidate.registration.tenantId === context.tenantId &&
          candidate.actor.kind === context.actor.kind &&
          candidate.actor.id === context.actor.id &&
          candidate.runId === context.runId &&
          !candidate.closed,
      );
      let matchingStates: BrowserRunSource[];
      if (request.sourceRef != null) {
        if (
          typeof request.sourceRef !== 'string' ||
          !request.sourceRef.trim() ||
          !sources.has(sourceKey(context.tenantId, request.sourceRef))
        ) {
          throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
        }
        matchingStates = runStates.filter(
          (candidate) => candidate.registration.sourceRef === request.sourceRef,
        );
      } else {
        if (
          request.sessionId != null &&
          runStates.some(
            (candidate) => candidate.sessionId != null && candidate.sessionId !== request.sessionId,
          )
        ) {
          throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
        }
        matchingStates = runStates.filter(
          (candidate) =>
            request.sessionId == null ||
            candidate.sessionId == null ||
            candidate.sessionId === request.sessionId,
        );
      }
      if (matchingStates.length > 1) {
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
      if (
        request.sourceRef != null &&
        request.sessionId != null &&
        matchingStates[0]?.sessionId != null &&
        matchingStates[0].sessionId !== request.sessionId
      ) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      // Keep terminal identity after Browser session state is removed by verified cleanup.
      endedBrowserRuns.add(runIdentityKey(context));
      const state = matchingStates[0];
      if (!state) {
        return {
          cleanupRequired: false,
          policyRevision: authority.policyRevision,
        };
      }
      if (state.runId !== context.runId || state.actor.id !== context.actor.id) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      state.ended = true;
      if (state.closed) {
        return {
          cleanupRequired: false,
          policyRevision: authority.policyRevision,
        };
      }
      if (request.sessionId != null) {
        state.sessionId ??= request.sessionId;
      }
      const sessionId = state.sessionId;
      if (!sessionId) {
        const closeBinding = state.registration.bindings.find(
          (binding) =>
            binding.operation === BROWSER_CLOSE_OPERATION &&
            binding.id === BROWSER_CLOSE_CAPABILITY_ID,
        );
        if (context.source !== 'browser_ui' || context.actor.kind !== 'user' || !closeBinding) {
          return { cleanupRequired: true, policyRevision: authority.policyRevision };
        }
        const cancelRequest: CapabilityAuthorizationRequest = {
          sourceRef: state.registration.sourceRef,
          sourceRevision: state.registration.sourceRevision,
          capabilityId: closeBinding.id,
          capabilityRevision: closeBinding.revision,
          action: 'close',
          runId: context.runId,
        };
        return {
          cleanupRequired: true,
          cleanupRunLifecycleGrant: signer.signRunCancelLifecycle(
            context,
            cancelRequest,
            authority.policyRevision,
            now(),
          ),
          cleanupAuthorizationId: recordPendingAuthorization(
            context,
            cancelRequest,
            state.registration.sourceRef,
          ),
          policyRevision: authority.policyRevision,
        };
      }
      const closeBinding = state.registration.bindings.find(
        (binding) =>
          binding.operation === BROWSER_CLOSE_OPERATION &&
          binding.id === BROWSER_CLOSE_CAPABILITY_ID,
      );
      if (!closeBinding) {
        throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
      }
      const cleanupRequest: CapabilityAuthorizationRequest = {
        sourceRef: state.registration.sourceRef,
        sourceRevision: state.registration.sourceRevision,
        capabilityId: closeBinding.id,
        capabilityRevision: closeBinding.revision,
        action: 'close',
        runId: context.runId,
        sessionId,
      };
      // Every dispatch attempt has fresh replay-protected grants and its own audit identity.
      const cleanupAuthorizationId = recordPendingAuthorization(
        context,
        cleanupRequest,
        state.registration.sourceRef,
      );
      return {
        cleanupRequired: true,
        cleanupGrant: signer.signGrant(context, cleanupRequest, authority.policyRevision, now()),
        cleanupLifecycleGrant: signer.signCleanupLifecycle(
          context,
          cleanupRequest,
          authority.policyRevision,
          now(),
        ),
        cleanupAuthorizationId,
        policyRevision: authority.policyRevision,
      };
    },

    async recordOutcome(context, outcome, control: CapabilityExecutionControl): Promise<void> {
      validateContext(context, control, now);
      if (
        outcome == null ||
        (outcome.sourceRef != null &&
          (typeof outcome.sourceRef !== 'string' ||
            !outcome.sourceRef.trim() ||
            hasControlCharacters(outcome.sourceRef))) ||
        typeof outcome.capabilityId !== 'string' ||
        !outcome.capabilityId.trim() ||
        typeof outcome.action !== 'string' ||
        !outcome.action.trim() ||
        (outcome.decision !== 'allow' && outcome.decision !== 'deny') ||
        !['success', 'failure', 'cancelled', 'cleanup_failure'].includes(outcome.outcome) ||
        (outcome.decision === 'deny' && outcome.outcome === 'success') ||
        (outcome.openedSessionId != null &&
          (typeof outcome.openedSessionId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              outcome.openedSessionId,
            ) ||
            outcome.capabilityId !== 'rc.browser.session.open' ||
            outcome.action !== 'open' ||
            outcome.decision !== 'allow' ||
            outcome.outcome !== 'success' ||
            !outcome.sourceRef ||
            !outcome.authorizationId)) ||
        (outcome.authorizationId != null &&
          (typeof outcome.authorizationId !== 'string' || !outcome.authorizationId.trim())) ||
        (outcome.safeCode != null && !CAPABILITY_ERROR_CODES.includes(outcome.safeCode)) ||
        (outcome.durationMs != null &&
          (!Number.isSafeInteger(outcome.durationMs) || outcome.durationMs < 0)) ||
        (outcome.costEstimate != null &&
          (!Number.isFinite(outcome.costEstimate) || outcome.costEstimate < 0)) ||
        (outcome.costCurrency != null && !/^[A-Z]{3}$/.test(outcome.costCurrency))
      ) {
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
      if (outcome.cleanup != null) {
        const cleanup = outcome.cleanup;
        if (
          typeof cleanup.verified !== 'boolean' ||
          typeof cleanup.contextClosed !== 'boolean' ||
          typeof cleanup.profileRemoved !== 'boolean' ||
          typeof cleanup.processExitVerified !== 'boolean' ||
          (cleanup.remainingPids != null &&
            (!Array.isArray(cleanup.remainingPids) ||
              cleanup.remainingPids.some((pid) => !Number.isSafeInteger(pid) || pid < 0))) ||
          (cleanup.reasonCode != null &&
            (typeof cleanup.reasonCode !== 'string' ||
              !/^[A-Za-z0-9_.:-]{1,128}$/.test(cleanup.reasonCode))) ||
          (cleanup.evidenceRef != null &&
            (typeof cleanup.evidenceRef !== 'string' ||
              cleanup.evidenceRef.length > 256 ||
              hasControlCharacters(cleanup.evidenceRef)))
        ) {
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        }
      }
      const cancelledBeforeStart =
        outcome.runCancellation?.status === 'cancelled_before_start' &&
        outcome.runCancellation.runId === context.runId &&
        context.source === 'browser_ui' &&
        outcome.action === 'close' &&
        outcome.decision === 'allow' &&
        outcome.outcome === 'success' &&
        outcome.cleanup == null;
      if (outcome.runCancellation != null && !cancelledBeforeStart)
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      if (
        outcome.decision === 'allow' &&
        outcome.action === 'close' &&
        outcome.outcome === 'success' &&
        !isVerifiedCleanup(outcome.cleanup) &&
        !cancelledBeforeStart
      ) {
        throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
      }

      const key = authorizationKey(context, outcome.capabilityId, outcome.action);
      let pending: PendingAuthorization | undefined;
      if (outcome.decision === 'allow') {
        const queue = pendingAuthorizations.get(key);
        const matchingIndexes = (queue ?? [])
          .map((candidate, index) => ({ candidate, index }))
          .filter(
            ({ candidate }) =>
              (outcome.sourceRef == null || candidate.sourceRef === outcome.sourceRef) &&
              (outcome.authorizationId == null ||
                candidate.authorizationId === outcome.authorizationId),
          );
        if (matchingIndexes.length !== 1) {
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        }
        const matching = matchingIndexes[0];
        const candidate = queue?.[matching.index];
        if (candidate?.recoveryOnly && (!outcome.authorizationId || !outcome.sourceRef))
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        if (outcome.openedSessionId != null) {
          const state =
            candidate?.sourceRef && browserRuns.get(runSourceKey(context, candidate.sourceRef));
          if (
            !state ||
            state.closed ||
            state.ended ||
            !state.openAuthorized ||
            (state.sessionId != null && state.sessionId !== outcome.openedSessionId)
          ) {
            throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
          }
        }
        if (cancelledBeforeStart) {
          const state =
            candidate?.sourceRef && browserRuns.get(runSourceKey(context, candidate.sourceRef));
          if (
            !candidate?.recoveryOnly &&
            (!state || state.source !== 'browser_ui' || !state.ended || state.sessionId)
          )
            throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
        }
        pending = queue?.splice(matching.index, 1)[0];
        if (!pending) {
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        }
        if (queue?.length === 0) {
          pendingAuthorizations.delete(key);
        }
      }

      const record: CapabilityHubLocalOutcomeRecord = {
        requestId: context.requestId,
        tenantId: context.tenantId,
        actor: { ...context.actor },
        runId: context.runId,
        capabilityId: outcome.capabilityId,
        action: outcome.action,
        decision: outcome.decision,
        outcome: outcome.outcome,
        recordedAt: new Date(now()).toISOString(),
        ...(outcome.safeCode != null && { safeCode: outcome.safeCode }),
        ...(outcome.durationMs != null && { durationMs: outcome.durationMs }),
        ...(outcome.costEstimate != null && { costEstimate: outcome.costEstimate }),
        ...(outcome.costCurrency != null && { costCurrency: outcome.costCurrency }),
        ...(cancelledBeforeStart && { runCancellation: outcome.runCancellation }),
        ...(outcome.cleanup != null && {
          cleanup: {
            ...outcome.cleanup,
            ...(outcome.cleanup.remainingPids != null && {
              remainingPids: [...outcome.cleanup.remainingPids],
            }),
          },
        }),
      };
      outcomes.push(record);
      while (outcomes.length > settings.maxOutcomeRecords) {
        outcomes.shift();
      }

      if (pending?.sourceRef != null) {
        if (
          pending.recoveryOnly &&
          outcome.action === 'close' &&
          outcome.outcome === 'success' &&
          (isVerifiedCleanup(outcome.cleanup) || cancelledBeforeStart)
        )
          endedBrowserRuns.add(runIdentityKey(context));
        const state = browserRuns.get(runSourceKey(context, pending.sourceRef));
        if (state && outcome.action === 'open') {
          if (outcome.openedSessionId != null) state.sessionId = outcome.openedSessionId;
          if (state.source !== 'browser_ui' || state.openOutcome !== 'success') {
            state.openOutcome = resolveOpenOutcome(outcome.outcome);
          }
        }
        if (state && outcome.action === 'close') {
          if (
            outcome.outcome === 'success' &&
            (isVerifiedCleanup(outcome.cleanup) || cancelledBeforeStart)
          ) {
            state.closed = true;
            browserRuns.delete(runSourceKey(context, pending.sourceRef));
          }
        }
      }
    },
  };

  const resolveSourceRevision: CapabilityHubSourceRevisionResolver = ({
    tenantId,
    serverName,
    config,
  }: {
    tenantId: string;
    serverName: string;
    config: ParsedServerConfig;
  }) => {
    if (typeof serverName !== 'string' || !serverName.trim() || !config.source) {
      return undefined;
    }
    const normalizedServerName = normalizeServerName(serverName);
    const matches = [...sources.values()]
      .filter(
        (source) =>
          source.enabled &&
          source.tenantId === tenantId &&
          source.sourceIdentity.source === config.source &&
          source.sourceIdentity.normalizedServerName === normalizedServerName &&
          source.sourceIdentity.dbId === config.dbId?.trim(),
      )
      .map((source) => ({
        sourceRevision: source.sourceRevision,
        ...(source.sourceIdentity.ownerId != null && {
          ownerId: source.sourceIdentity.ownerId,
        }),
      }));
    if (matches.length === 0) {
      return undefined;
    }
    const revisions = new Set(matches.map((match) => match.sourceRevision));
    const owners = new Set(matches.map((match) => match.ownerId ?? ''));
    if (revisions.size !== 1 || owners.size !== 1) {
      return undefined;
    }
    return matches[0];
  };

  return {
    issuer: authority.issuer,
    jwksPath: CAPABILITY_HUB_JWKS_PATH,
    port,
    resolveSourceRevision,
    registerSource(input) {
      const registration = validateRegistration(input);
      const currentKey = sourceKey(registration.tenantId, registration.sourceRef);
      if (sources.has(currentKey)) {
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
      for (const existing of sources.values()) {
        if (
          existing.sourceRef === registration.sourceRef &&
          existing.tenantId !== registration.tenantId
        ) {
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        }
        if (existing.tenantId !== registration.tenantId) {
          continue;
        }
        const sameSourceIdentity =
          JSON.stringify(existing.sourceIdentity) === JSON.stringify(registration.sourceIdentity);
        if (!sameSourceIdentity) {
          continue;
        }
        const overlappingOperations = new Set(
          existing.bindings.map((binding) => binding.operation),
        );
        if (registration.bindings.some((binding) => overlappingOperations.has(binding.operation))) {
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        }
      }
      sources.set(currentKey, registration);
      return getRegistryRevision();
    },
    setSourceEnabled(tenantId, sourceRef, enabled) {
      const key = sourceKey(tenantId, sourceRef);
      const registration = sources.get(key);
      if (!registration) {
        throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
      }
      sources.set(key, { ...registration, enabled });
      return getRegistryRevision();
    },
    getRegistryRevision,
    getJwks() {
      return { keys: [{ ...signer.jwk }] };
    },
    getOutcomes(tenantId) {
      if (typeof tenantId !== 'string' || !tenantId.trim()) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      return outcomes.filter((outcome) => outcome.tenantId === tenantId).map(cloneOutcomeRecord);
    },
  };
}

/** Handler for D4 to mount at CAPABILITY_HUB_JWKS_PATH. */
export function createCapabilityHubJwksHandler(
  provider: Pick<CapabilityHubLocalTestProvider, 'getJwks'>,
): (request: { method?: string }, response: CapabilityHubJwksResponse) => void {
  return (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (request.method !== 'GET') {
      response.status(405).json({ code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    response.status(200).json(provider.getJwks());
  };
}
