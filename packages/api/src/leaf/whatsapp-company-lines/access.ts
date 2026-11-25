import { z } from 'zod';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { WhatsAppTenantPlatformIdentityBinding } from '@librechat/data-schemas';

export type BrowserAccessCheckResult<ReasonCode extends string> =
  | { readonly result: 'pass' }
  | { readonly result: 'fail'; readonly reasonCode: ReasonCode }
  | { readonly result: 'unavailable'; readonly reasonCode: ReasonCode };

export type BrowserIdentityReasonCode =
  | 'IDENTITY_MISSING'
  | 'IDENTITY_AMBIGUOUS'
  | 'RIVERCHAT_USER_MISSING'
  | 'IDENTITY_UNAVAILABLE'
  | 'IDENTITY_CHANGED';

export type BrowserUseReasonCode =
  | 'BROWSER_USE_DENIED'
  | 'BROWSER_ROLE_UNAVAILABLE'
  | 'BROWSER_USE_UNAVAILABLE';

export type BrowserProjectAccessReasonCode =
  | 'PMS_PROJECT_ACCESS_DENIED'
  | 'PMS_ACCESS_UNAVAILABLE'
  | 'PROJECT_UNAVAILABLE'
  | 'IDENTITY_REQUIRED'
  | 'IDENTITY_CHANGED';

export type BrowserProjectSettingReasonCode =
  | 'PROJECT_BROWSER_DISABLED'
  | 'PROJECT_BROWSER_UNAVAILABLE';

const checkResultSchema = <ReasonCode extends readonly [string, ...string[]]>(
  reasonCodes: ReasonCode,
) =>
  z.discriminatedUnion('result', [
    z.object({ result: z.literal('pass') }).strict(),
    z.object({ result: z.literal('fail'), reasonCode: z.enum(reasonCodes) }).strict(),
    z.object({ result: z.literal('unavailable'), reasonCode: z.enum(reasonCodes) }).strict(),
  ]);

const browserAccessDiagnosticsSchemaInternal = z
  .object({
    platformUserId: z.string().min(1).max(256),
    groupId: z.string().min(1).max(256),
    checks: z
      .object({
        identityBinding: checkResultSchema([
          'IDENTITY_MISSING',
          'IDENTITY_AMBIGUOUS',
          'RIVERCHAT_USER_MISSING',
          'IDENTITY_UNAVAILABLE',
          'IDENTITY_CHANGED',
        ]),
        browserUse: checkResultSchema([
          'BROWSER_USE_DENIED',
          'BROWSER_ROLE_UNAVAILABLE',
          'BROWSER_USE_UNAVAILABLE',
        ]),
        projectAccessRight: checkResultSchema([
          'PMS_PROJECT_ACCESS_DENIED',
          'PMS_ACCESS_UNAVAILABLE',
          'PROJECT_UNAVAILABLE',
          'IDENTITY_REQUIRED',
          'IDENTITY_CHANGED',
        ]),
        projectBrowserEnabled: checkResultSchema([
          'PROJECT_BROWSER_DISABLED',
          'PROJECT_BROWSER_UNAVAILABLE',
        ]),
      })
      .strict(),
    overall: z.enum(['available', 'denied', 'indeterminate']),
  })
  .strict();

export interface BrowserAccessDiagnostics {
  readonly platformUserId: string;
  readonly groupId: string;
  readonly checks: {
    readonly identityBinding: BrowserAccessCheckResult<BrowserIdentityReasonCode>;
    readonly browserUse: BrowserAccessCheckResult<BrowserUseReasonCode>;
    readonly projectAccessRight: BrowserAccessCheckResult<BrowserProjectAccessReasonCode>;
    readonly projectBrowserEnabled: BrowserAccessCheckResult<BrowserProjectSettingReasonCode>;
  };
  readonly overall: 'available' | 'denied' | 'indeterminate';
}

export const browserAccessDiagnosticsSchema: z.ZodType<BrowserAccessDiagnostics> =
  browserAccessDiagnosticsSchemaInternal;

export interface BrowserAccessDiagnosticUser {
  readonly id: string;
  readonly provider: string;
  readonly leafUserId?: string;
  readonly tenantId?: string;
  readonly role?: string;
}

export interface BrowserAccessDiagnosticDependencies {
  readonly resolveIdentityBinding: (
    tenantId: string,
    platformUserId: string,
  ) => Promise<WhatsAppTenantPlatformIdentityBinding | null>;
  readonly findUser: (platformUserId: string) => Promise<BrowserAccessDiagnosticUser | null>;
  readonly hasBrowserUse: (tenantId: string, roleName: string) => Promise<boolean | null>;
  readonly isProjectObserved: (tenantId: string, groupId: string) => Promise<boolean>;
  readonly isBrowserEnabled: (tenantId: string, groupId: string) => Promise<boolean>;
  readonly verifyProjectAccess: (input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
    groupId: string;
    requireIdentity: true;
  }) => Promise<boolean>;
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

function isExactIdentity(
  tenantId: string,
  platformUserId: string,
  identity: WhatsAppTenantPlatformIdentityBinding,
  user: BrowserAccessDiagnosticUser,
): boolean {
  return (
    identity.riverUserId === platformUserId &&
    user.id === platformUserId &&
    user.provider === 'leaf' &&
    user.leafUserId === identity.leafUserId &&
    user.tenantId === tenantId
  );
}

function isTenantRiverchatUser(
  tenantId: string,
  platformUserId: string,
  user: BrowserAccessDiagnosticUser,
): boolean {
  return user.id === platformUserId && user.provider === 'leaf' && user.tenantId === tenantId;
}

function overallResult(
  checks: BrowserAccessDiagnostics['checks'],
): BrowserAccessDiagnostics['overall'] {
  const results = Object.values(checks).map(({ result }) => result);
  if (results.includes('fail')) return 'denied';
  if (results.includes('unavailable')) return 'indeterminate';
  return 'available';
}

export async function diagnoseBrowserAccess(
  input: { tenantId: string; platformUserId: string; groupId: string },
  dependencies: BrowserAccessDiagnosticDependencies,
): Promise<BrowserAccessDiagnostics> {
  const { tenantId, platformUserId, groupId } = input;
  const [identityOutcome, userOutcome, projectOutcome, enabledOutcome] = await Promise.allSettled([
    dependencies.resolveIdentityBinding(tenantId, platformUserId),
    dependencies.findUser(platformUserId),
    dependencies.isProjectObserved(tenantId, groupId),
    dependencies.isBrowserEnabled(tenantId, groupId),
  ]);

  let identityBinding: BrowserAccessDiagnostics['checks']['identityBinding'];
  let identity: WhatsAppTenantPlatformIdentityBinding | null = null;
  let user: BrowserAccessDiagnosticUser | null = null;

  if (identityOutcome.status === 'rejected') {
    identityBinding =
      errorCode(identityOutcome.reason) === 'WHATSAPP_REGISTRY_IDENTITY_AMBIGUOUS'
        ? { result: 'fail', reasonCode: 'IDENTITY_AMBIGUOUS' }
        : { result: 'unavailable', reasonCode: 'IDENTITY_UNAVAILABLE' };
  } else if (identityOutcome.value === null) {
    identityBinding = { result: 'fail', reasonCode: 'IDENTITY_MISSING' };
  } else {
    identity = identityOutcome.value;
    if (userOutcome.status === 'rejected') {
      identityBinding = { result: 'unavailable', reasonCode: 'IDENTITY_UNAVAILABLE' };
    } else if (userOutcome.value === null) {
      identityBinding = { result: 'fail', reasonCode: 'RIVERCHAT_USER_MISSING' };
    } else {
      user = userOutcome.value;
      identityBinding = isExactIdentity(tenantId, platformUserId, identity, user)
        ? { result: 'pass' }
        : { result: 'fail', reasonCode: 'IDENTITY_CHANGED' };
    }
  }

  let browserUse: BrowserAccessDiagnostics['checks']['browserUse'];
  if (userOutcome.status === 'rejected') {
    browserUse = { result: 'unavailable', reasonCode: 'BROWSER_USE_UNAVAILABLE' };
  } else if (
    !userOutcome.value ||
    !isTenantRiverchatUser(tenantId, platformUserId, userOutcome.value) ||
    typeof userOutcome.value.role !== 'string' ||
    userOutcome.value.role.trim().length === 0
  ) {
    browserUse = { result: 'unavailable', reasonCode: 'BROWSER_ROLE_UNAVAILABLE' };
  } else {
    try {
      const allowed = await dependencies.hasBrowserUse(tenantId, userOutcome.value.role);
      if (allowed === null) {
        browserUse = { result: 'unavailable', reasonCode: 'BROWSER_ROLE_UNAVAILABLE' };
      } else if (allowed) {
        browserUse = { result: 'pass' };
      } else {
        browserUse = { result: 'fail', reasonCode: 'BROWSER_USE_DENIED' };
      }
    } catch {
      browserUse = { result: 'unavailable', reasonCode: 'BROWSER_USE_UNAVAILABLE' };
    }
  }

  let projectAccessRight: BrowserAccessDiagnostics['checks']['projectAccessRight'];
  if (identityBinding.result === 'fail') {
    projectAccessRight = { result: 'unavailable', reasonCode: 'IDENTITY_REQUIRED' };
  } else if (identityBinding.result === 'unavailable' || !identity || !user) {
    projectAccessRight = {
      result: 'unavailable',
      reasonCode:
        identityBinding.result === 'unavailable' &&
        identityBinding.reasonCode === 'IDENTITY_CHANGED'
          ? 'IDENTITY_CHANGED'
          : 'IDENTITY_REQUIRED',
    };
  } else if (projectOutcome.status === 'rejected') {
    projectAccessRight = { result: 'unavailable', reasonCode: 'PROJECT_UNAVAILABLE' };
  } else if (!projectOutcome.value) {
    projectAccessRight = { result: 'unavailable', reasonCode: 'PROJECT_UNAVAILABLE' };
  } else {
    try {
      const allowed = await dependencies.verifyProjectAccess({
        tenantId,
        riverUserId: platformUserId,
        leafUserId: identity.leafUserId,
        groupId,
        requireIdentity: true,
      });
      projectAccessRight = allowed
        ? { result: 'pass' }
        : { result: 'fail', reasonCode: 'PMS_PROJECT_ACCESS_DENIED' };
    } catch (error) {
      const code = errorCode(error);
      if (code === 'CONTACTS_IDENTITY_MISSING') {
        identityBinding = { result: 'fail', reasonCode: 'IDENTITY_MISSING' };
        projectAccessRight = { result: 'unavailable', reasonCode: 'IDENTITY_REQUIRED' };
      } else if (code === 'AMBIGUOUS_IDENTITY') {
        identityBinding = { result: 'fail', reasonCode: 'IDENTITY_AMBIGUOUS' };
        projectAccessRight = { result: 'unavailable', reasonCode: 'IDENTITY_REQUIRED' };
      } else if (code === 'IDENTITY_CHANGED') {
        identityBinding = { result: 'unavailable', reasonCode: 'IDENTITY_CHANGED' };
        projectAccessRight = { result: 'unavailable', reasonCode: 'IDENTITY_CHANGED' };
      } else {
        projectAccessRight = { result: 'unavailable', reasonCode: 'PMS_ACCESS_UNAVAILABLE' };
      }
    }
  }

  let projectBrowserEnabled: BrowserAccessDiagnostics['checks']['projectBrowserEnabled'];
  if (projectOutcome.status === 'rejected' || enabledOutcome.status === 'rejected') {
    projectBrowserEnabled = { result: 'unavailable', reasonCode: 'PROJECT_BROWSER_UNAVAILABLE' };
  } else if (!projectOutcome.value) {
    projectBrowserEnabled = { result: 'unavailable', reasonCode: 'PROJECT_BROWSER_UNAVAILABLE' };
  } else if (!enabledOutcome.value) {
    projectBrowserEnabled = { result: 'fail', reasonCode: 'PROJECT_BROWSER_DISABLED' };
  } else {
    projectBrowserEnabled = { result: 'pass' };
  }

  const checks = { identityBinding, browserUse, projectAccessRight, projectBrowserEnabled };
  return { platformUserId, groupId, checks, overall: overallResult(checks) };
}

export function browserRoleAllowsUse(
  role: {
    permissions?: Partial<Record<string, Partial<Record<string, boolean>>>>;
  } | null,
): boolean | null {
  if (role === null) return null;
  return role.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] === true;
}
