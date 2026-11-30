import { z } from 'zod';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import {
  WhatsAppAccessError,
  WhatsAppCompanyPolicyError,
  WhatsAppRegistryError,
  WhatsAppNumberNameError,
  ProjectServicesError,
} from '@librechat/data-schemas';
import type {
  WhatsAppCompanyPolicyStore,
  WhatsAppAccessStore,
  WhatsAppRegistryStore,
  ProjectServicesStore,
  WhatsAppLineEnrollment,
  WhatsAppTenantPlatformIdentity,
} from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type {
  LegacyWhatsAppMigrationLedgerReviewItem,
  LegacyWhatsAppMigrationLedgerSnapshot,
  PersistedLegacyWhatsAppMigrationLedgerSnapshot,
} from './migration-store';
import type {
  ProjectAssistantAssignmentEvent,
  ProjectAssistantAssignmentStore,
  ProjectAssistantMember,
} from '../foundation/projectAssistantAssignments';
import type {
  CompanyLineAuditInput,
  CreateCompanyLineInput,
  WhatsAppCompanyLineStore,
} from './store';
import type {
  LegacyWhatsAppInventoryRecord,
  LegacyWhatsAppMigrationLedgerEntry,
} from './migration';
import type { PendingWhatsAppCompanyLine, VerifiedPhoneIdentityEvidence } from './types';
import type { BrowserAccessDiagnostics } from './access';
import { ProjectAssistantAssignmentError } from '../foundation/projectAssistantAssignments';
import { buildLegacyWhatsAppMigrationLedger } from './migration';
import { verifyWhatsAppCompanyLineIdentity } from './domain';
import { browserAccessDiagnosticsSchema } from './access';
import { WhatsAppCompanyLineError } from './types';

export interface WhatsAppCompanyLineAdminContext {
  readonly tenantId: string;
  readonly actorUserId: string;
}

export type WhatsAppCompanyLineAdminPermission = 'read' | 'manage';

export type WhatsAppCompanyLineAdminMutationAction =
  | 'migration.inventory'
  | 'line.create_pending'
  | 'line.confirm_identity'
  | 'company.create'
  | 'company.rename'
  | 'line.display_name.rename'
  | 'number.type'
  | 'company.number_link'
  | 'project.company_link'
  | 'project.filex_service'
  | 'project.riverchat_service'
  | 'project.browser_service';

export interface WhatsAppCompanyLineAdminAuditIntent extends CompanyLineAuditInput {
  readonly action: WhatsAppCompanyLineAdminMutationAction;
  readonly tenantId: string;
  readonly resourceId: string;
}

export interface WhatsAppCompanyLineIdentityConfirmationInput {
  readonly context: WhatsAppCompanyLineAdminContext;
  readonly pendingLine: PendingWhatsAppCompanyLine;
  readonly providerAccountId: string;
  readonly confirmedPhoneNumber: string;
  readonly auditId: string;
  readonly reason: string;
}

export interface WhatsAppCompanyLineProviderAccount {
  readonly accountId: string;
  readonly label: string;
}

export interface WhatsAppCompanyLineAdminPlatformUser {
  readonly platformUserId: string;
  readonly displayName: string;
  readonly role: string | null;
}

export interface WhatsAppCompanyLineAdminUserQuery {
  readonly search: string | null;
  readonly offset: number;
  readonly limit: number;
}

interface AdminMigrationInventorySource {
  readonly ledgerEntryId: string;
  readonly snapshotId: string;
  readonly snapshotInserted: boolean;
  readonly sourceScope: LegacyWhatsAppMigrationLedgerEntry['sourceScope'];
  readonly sourceRecordCounts: LegacyWhatsAppMigrationLedgerEntry['sourceRecordCounts'];
  readonly inventoryGaps: NonNullable<LegacyWhatsAppInventoryRecord['inventoryGaps']>;
  readonly inventoryCompleteness: LegacyWhatsAppMigrationLedgerEntry['inventoryCompleteness'];
  readonly disposition: LegacyWhatsAppMigrationLedgerEntry['disposition'];
  readonly quarantineReasons: LegacyWhatsAppMigrationLedgerEntry['quarantineReasons'];
  readonly migrationWriteAuthorized: false;
}

type AdminStore = Pick<
  WhatsAppCompanyLineStore,
  'listLines' | 'inventoryLegacySources' | 'createLine' | 'getLine' | 'verifyIdentity'
>;

export interface WhatsAppCompanyLineAdminOptions {
  readonly store: AdminStore;
  readonly policyStore: Pick<WhatsAppCompanyPolicyStore, 'get' | 'set'>;
  readonly registryStore: Pick<
    WhatsAppRegistryStore,
    | 'getNumberName'
    | 'updateNumberName'
    | 'getNumberType'
    | 'setNumberType'
    | 'listCompanies'
    | 'listCompanyNumbers'
    | 'listNumberUserAssignments'
    | 'listTenantPlatformIdentities'
    | 'getTenantPlatformIdentityBinding'
    | 'listProjects'
    | 'listProjectCompanies'
    | 'createCompany'
    | 'renameCompany'
    | 'setCompanyNumber'
    | 'setProjectCompany'
    | 'assignNumberToUser'
  >;
  readonly projectServices: Pick<
    ProjectServicesStore,
    | 'listFilexSettings'
    | 'setFilexEnabled'
    | 'setFilexResource'
    | 'listRiverchatSettings'
    | 'setRiverchatEnabled'
    | 'listBrowserSettings'
    | 'isBrowserEnabled'
    | 'setBrowserEnabled'
  >;
  readonly projectAssistantAssignments?: Pick<
    ProjectAssistantAssignmentStore,
    'listMembers' | 'listAssignments' | 'listEvents' | 'setAssignment'
  >;
  readonly listProjectAssistantCandidates?: (
    tenantId: string,
  ) => Promise<readonly { assistantId: string; name: string }[]>;
  readonly resolveProjectAssistant?: (
    tenantId: string,
    assistantId: string,
  ) => Promise<{ assistantId: string; name: string; resourceId: string } | null>;
  readonly getProjectAssistantPermissions?: (input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
    assistantId: string;
  }) => Promise<{
    view: boolean;
    use: boolean;
    assistantAvailable: boolean;
    identityResolved: boolean;
  }>;
  readonly verifyProjectAssistantMembership?: (input: {
    tenantId: string;
    groupId: string;
    riverUserId: string;
    leafUserId: string;
  }) => Promise<boolean>;
  readonly authorizeProjectAssistantAssignments?: (
    request: Request,
    context: WhatsAppCompanyLineAdminContext,
    permission: WhatsAppCompanyLineAdminPermission,
  ) => Promise<boolean>;
  readonly accessStore: Pick<WhatsAppAccessStore, 'listProjectLines' | 'configure'>;
  readonly listEnrollments: (tenantId: string) => Promise<readonly WhatsAppLineEnrollment[]>;
  readonly enrollLine: (input: {
    context: WhatsAppCompanyLineAdminContext;
    lineId: string;
    phoneNumber: string;
    expectedAccountId: string | null;
    timeZone?: string;
    reason: string;
  }) => Promise<WhatsAppLineEnrollment>;
  readonly ensureReady?: () => Promise<void>;
  readonly resolveTrustedContext: (
    request: Request,
  ) => Promise<WhatsAppCompanyLineAdminContext | null>;
  readonly authorize: (
    request: Request,
    context: WhatsAppCompanyLineAdminContext,
    permission: WhatsAppCompanyLineAdminPermission,
  ) => Promise<boolean>;
  readonly isEligiblePlatformUser: (
    context: WhatsAppCompanyLineAdminContext,
    identity: WhatsAppTenantPlatformIdentity,
  ) => Promise<boolean>;
  readonly listEligiblePlatformUsers: (
    context: WhatsAppCompanyLineAdminContext,
    identities: readonly WhatsAppTenantPlatformIdentity[],
    query: WhatsAppCompanyLineAdminUserQuery,
  ) => Promise<readonly WhatsAppCompanyLineAdminPlatformUser[]>;
  readonly diagnoseBrowserAccess: (
    context: WhatsAppCompanyLineAdminContext,
    input: { readonly platformUserId: string; readonly groupId: string },
  ) => Promise<BrowserAccessDiagnostics>;
  readonly listProviderAccounts: (
    context: WhatsAppCompanyLineAdminContext,
  ) => Promise<readonly WhatsAppCompanyLineProviderAccount[]>;
  readonly persistMigrationSnapshot: (
    snapshot: LegacyWhatsAppMigrationLedgerSnapshot,
  ) => Promise<PersistedLegacyWhatsAppMigrationLedgerSnapshot>;
  readonly listMigrationLedger: (
    tenantId: string,
  ) => Promise<readonly LegacyWhatsAppMigrationLedgerReviewItem[]>;
  /** Must persist the reasoned intent before a write and reject if it cannot be recorded. */
  readonly recordMutationIntent: (intent: WhatsAppCompanyLineAdminAuditIntent) => Promise<void>;
  readonly resolveIdentityConfirmation: (
    input: WhatsAppCompanyLineIdentityConfirmationInput,
  ) => Promise<VerifiedPhoneIdentityEvidence>;
}

class AdminHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'AdminHttpError';
  }
}

const uuidSchema = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
function hasAsciiControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

function projectServiceStatus(setting: { enabled: boolean } | undefined) {
  if (!setting) return 'not_configured' as const;
  return setting.enabled ? ('enabled' as const) : ('disabled' as const);
}

const tenantIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value);
const actorIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value);
const trustedContextSchema = z
  .object({ tenantId: tenantIdSchema, actorUserId: actorIdSchema })
  .passthrough();
const reasonSchema = z
  .string()
  .min(1)
  .max(2000)
  .refine((value) => value.trim() === value);
const phoneSchema = z.string().regex(/^\+[1-9]\d{1,14}$/);
const emptyQuerySchema = z.object({}).strict();
const projectLineBodySchema = z
  .object({
    enabled: z.boolean(),
    isDefault: z.boolean(),
    expectedRevision: z.number().int().min(0).max(2147483646),
    reason: reasonSchema,
  })
  .strict();
const filexResourceBodySchema = z
  .object({
    serverUrl: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .url()
      .refine((value) => {
        const url = new URL(value);
        return !url.username && !url.password && !url.search && !url.hash;
      }),
    realm: z.string().trim().min(1).max(256),
    rootPath: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine((value) => {
        const [storage, path, extra] = value.split('://');
        return (
          storage !== undefined &&
          /^[^:/\\]+$/.test(storage) &&
          path !== undefined &&
          extra === undefined &&
          path.length <= 1024 &&
          !path.startsWith('/') &&
          !path.includes('//') &&
          !path.includes('\\') &&
          !hasAsciiControlCharacters(path) &&
          path.split('/').every((part) => {
            try {
              return decodeURIComponent(part) !== '.' && decodeURIComponent(part) !== '..';
            } catch {
              return false;
            }
          })
        );
      }),
    displayName: z.string().trim().min(1).max(200),
  })
  .strict();
const platformUserQuerySchema = z
  .object({
    search: z.string().trim().min(1).max(100).optional(),
    userId: actorIdSchema.optional(),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

const createLineBodySchema = z
  .object({
    displayName: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim() === value)
      .optional(),
    reason: reasonSchema.optional(),
  })
  .strict();
const migrationInventoryBodySchema = z.object({ reason: reasonSchema }).strict();

const numberUserAssignmentBodySchema = z
  .object({
    userId: actorIdSchema.nullable(),
    expectedRevision: z.number().int().min(0).max(2147483646),
    reason: reasonSchema.optional(),
  })
  .strict();

const projectAssistantAssignmentBodySchema = z
  .object({
    assigned: z.boolean(),
    enabled: z.boolean(),
    expectedRevision: z.number().int().min(0).max(2147483646),
    reason: reasonSchema,
  })
  .strict()
  .refine((value) => !value.enabled || value.assigned);
const riverUserIdSchema = z.string().regex(/^[a-f\d]{24}$/i);
const assistantIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !value.includes('\0'));

const identityConfirmationBodySchema = z
  .object({
    providerAccountId: uuidSchema,
    confirmedPhoneNumber: phoneSchema,
    reason: reasonSchema,
  })
  .strict();
const companyCreateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    reason: reasonSchema,
  })
  .strict();
const companyRenameBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().min(1).max(2147483646),
    reason: reasonSchema,
  })
  .strict();
const registryLinkBodySchema = z
  .object({
    enabled: z.boolean(),
    expectedRevision: z.number().int().min(0).max(2147483646),
    reason: reasonSchema,
  })
  .strict();
const policyBodySchema = z
  .object({
    receivingEnabled: z.boolean(),
    dailySummaryEnabled: z.boolean(),
    timeZone: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return value.trim() === value;
        } catch {
          return false;
        }
      }),
    expectedRevision: z.number().int().nonnegative().safe(),
    reason: reasonSchema,
  })
  .strict();

function isTrustedContext(value: unknown): value is WhatsAppCompanyLineAdminContext {
  return trustedContextSchema.safeParse(value).success;
}

function requestInvalid(): AdminHttpError {
  return new AdminHttpError(400, 'WHATSAPP_COMPANY_LINE_ADMIN_REQUEST_INVALID');
}

function statusForDomainError(code: WhatsAppCompanyLineError['code']): number {
  if (
    code === 'COMPANY_LINE_NOT_FOUND' ||
    code === 'COMPANY_LINE_GENERATION_NOT_FOUND' ||
    code === 'UNKNOWN_STAFF_PROFILE'
  ) {
    return 404;
  }
  if (
    code === 'DATABASE_WRITE_CONFLICT' ||
    code === 'INVALID_LIFECYCLE_TRANSITION' ||
    code === 'IDENTITY_GENERATION_CHANGE_REQUIRED' ||
    code === 'IDENTITY_GENERATION_EXHAUSTED' ||
    code === 'DUPLICATE_AUDIT_ID' ||
    code === 'AMBIGUOUS_STAFF_PROFILE' ||
    code === 'STAFF_PROFILE_INACTIVE' ||
    code === 'PLATFORM_USER_OFFBOARDED' ||
    code === 'STAFF_PROFILE_TENANT_MISMATCH' ||
    code === 'PHONE_NUMBER_MISMATCH' ||
    code === 'IDENTITY_EVIDENCE_SCOPE_MISMATCH' ||
    code === 'IDENTITY_EVIDENCE_AMBIGUOUS'
  ) {
    return 409;
  }
  if (
    code === 'PROVIDER_STATUS_INVALID' ||
    code === 'PROVIDER_NOT_AUTHENTICATED' ||
    code === 'PHONE_IDENTITY_UNAVAILABLE' ||
    code === 'PROVIDER_ACCOUNT_REFERENCE_INVALID'
  ) {
    return 503;
  }
  if (
    code.startsWith('INVALID_') ||
    code.startsWith('IDENTITY_EVIDENCE_') ||
    code === 'PHONE_NUMBER_INVALID' ||
    code === 'LINE_IDENTITY_NOT_VERIFIED' ||
    code === 'ASSIGNMENT_SCOPE_MISMATCH' ||
    code === 'ASSIGNMENT_HISTORY_DISCONTINUOUS' ||
    code === 'ASSIGNMENT_TIMESTAMP_DECREASED' ||
    code === 'PHONE_IDENTITY_AMBIGUOUS' ||
    code === 'OBSERVATION_TIMESTAMP_INVALID' ||
    code === 'INVALID_SOURCE_PROVENANCE'
  ) {
    return 400;
  }
  return 503;
}

function sendFailure(response: Response, error: unknown): void {
  if (error instanceof ProjectAssistantAssignmentError) {
    const status = error.code === 'ASSIGNMENT_REVISION_CONFLICT' ? 409 : 403;
    response.status(status).json({ success: false, error_code: error.code, write_allowed: false });
    return;
  }
  if (error instanceof WhatsAppNumberNameError) {
    let status = 503;
    if (error.code === 'COMPANY_LINE_NOT_FOUND') status = 404;
    if (error.code === 'DATABASE_WRITE_CONFLICT') status = 409;
    if (error.code === 'NUMBER_NAME_INVALID') status = 400;
    response.status(status).json({ success: false, error_code: error.code, write_allowed: false });
    return;
  }
  if (error instanceof WhatsAppRegistryError) {
    let status = 503;
    if (error.code === 'WHATSAPP_REGISTRY_INVALID') status = 400;
    if (error.code === 'WHATSAPP_REGISTRY_NOT_FOUND') status = 404;
    if (error.code === 'WHATSAPP_REGISTRY_CONFLICT') status = 409;
    response.status(status).json({ success: false, error_code: error.code, write_allowed: false });
    return;
  }
  if (error instanceof WhatsAppAccessError) {
    let status = 503;
    if (error.code === 'WHATSAPP_ACCESS_INVALID') status = 400;
    if (error.code === 'WHATSAPP_ACCESS_CONFLICT') status = 409;
    if (error.code === 'WHATSAPP_ACCESS_DENIED') status = 403;
    response.status(status).json({ success: false, error_code: error.code, write_allowed: false });
    return;
  }
  if (error instanceof AdminHttpError) {
    response.status(error.status).json({
      success: false,
      error_code: error.code,
      write_allowed: false,
    });
    return;
  }
  if (error instanceof WhatsAppCompanyLineError) {
    response.status(statusForDomainError(error.code)).json({
      success: false,
      error_code: error.code,
      write_allowed: false,
    });
    return;
  }
  if (error instanceof WhatsAppCompanyPolicyError) {
    let status = 503;
    if (error.code === 'COMPANY_LINE_NOT_FOUND') status = 404;
    if (error.code === 'POLICY_REVISION_CONFLICT' || error.code === 'POLICY_AUDIT_CONFLICT')
      status = 409;
    if (error.code === 'POLICY_INVALID') status = 400;
    response.status(status).json({
      success: false,
      error_code: error.code,
      write_allowed: false,
    });
    return;
  }
  if (error instanceof ProjectServicesError) {
    let status = 503;
    if (error.code === 'PROJECT_SERVICE_PROJECT_NOT_FOUND') status = 404;
    else if (
      error.code === 'PROJECT_SERVICE_IDENTIFIER_INVALID' ||
      error.code === 'PROJECT_SERVICE_SETTING_INVALID' ||
      error.code === 'PROJECT_SERVICE_RESOURCE_INVALID'
    )
      status = 400;
    response.status(status).json({
      success: false,
      error_code: error.code,
      write_allowed: false,
    });
    return;
  }
  response.status(503).json({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_UNAVAILABLE',
    write_allowed: false,
  });
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw requestInvalid();
  return parsed.data;
}

function parseEmptyQuery(query: unknown): void {
  if (!emptyQuerySchema.safeParse(query).success) throw requestInvalid();
}

function parseLineId(value: unknown): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) throw requestInvalid();
  return parsed.data;
}

function parseCompanyId(value: unknown): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) throw requestInvalid();
  return parsed.data;
}

function parseProjectId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    value.trim() !== value ||
    value.includes('\0')
  )
    throw requestInvalid();
  return value;
}

function parseProjectAssistantMembers(value: unknown): ProjectAssistantMember[] {
  if (!Array.isArray(value)) {
    throw new AdminHttpError(503, 'PROJECT_ASSISTANT_ASSIGNMENTS_UNAVAILABLE');
  }
  const members = value as ProjectAssistantMember[];
  const riverUserIds = new Set<string>();
  const leafUserIds = new Set<string>();
  for (const member of members) {
    if (
      !riverUserIdSchema.safeParse(member?.riverUserId).success ||
      typeof member.leafUserId !== 'string' ||
      !member.leafUserId.trim() ||
      member.leafUserId.trim() !== member.leafUserId ||
      typeof member.displayName !== 'string'
    ) {
      throw new AdminHttpError(503, 'PROJECT_ASSISTANT_IDENTITY_UNAVAILABLE');
    }
    if (riverUserIds.has(member.riverUserId) || leafUserIds.has(member.leafUserId)) {
      throw new AdminHttpError(503, 'PROJECT_ASSISTANT_IDENTITY_AMBIGUOUS');
    }
    riverUserIds.add(member.riverUserId);
    leafUserIds.add(member.leafUserId);
  }
  return members;
}

function requireProjectAssistantOptions(options: WhatsAppCompanyLineAdminOptions) {
  if (
    !options.projectAssistantAssignments ||
    !options.listProjectAssistantCandidates ||
    !options.resolveProjectAssistant ||
    !options.getProjectAssistantPermissions ||
    !options.verifyProjectAssistantMembership ||
    !options.authorizeProjectAssistantAssignments
  ) {
    throw new AdminHttpError(503, 'PROJECT_ASSISTANT_ASSIGNMENTS_UNAVAILABLE');
  }
  return {
    assignments: options.projectAssistantAssignments,
    listCandidates: options.listProjectAssistantCandidates,
    resolveAssistant: options.resolveProjectAssistant,
    getPermissions: options.getProjectAssistantPermissions,
    verifyMembership: options.verifyProjectAssistantMembership,
    authorize: options.authorizeProjectAssistantAssignments,
  };
}

function auditIntent(
  context: WhatsAppCompanyLineAdminContext,
  action: WhatsAppCompanyLineAdminMutationAction,
  resourceId: string,
  reason: string,
): WhatsAppCompanyLineAdminAuditIntent {
  return {
    auditId: randomUUID(),
    action,
    tenantId: context.tenantId,
    resourceId,
    changedByUserId: context.actorUserId,
    reason,
    occurredAt: new Date().toISOString(),
  };
}

/**
 * Routine number administration does not ask an administrator to write a motive.
 * The audit schema still requires a non-empty note, so record the action itself
 * without implying why the administrator chose it.
 */
function systemAuditNote(
  action: WhatsAppCompanyLineAdminMutationAction | 'number.user_assignment',
): string {
  return `Administrator action recorded: ${action}`;
}

/** Creates an admin API surface; tenant, actor, and identity evidence come only from injected server callbacks. */
export function createWhatsAppCompanyLineAdminRouter(
  options: WhatsAppCompanyLineAdminOptions,
): Router {
  const router = Router();
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });

  async function execute(
    request: Request,
    response: Response,
    permission: WhatsAppCompanyLineAdminPermission,
    run: (context: WhatsAppCompanyLineAdminContext) => Promise<void>,
  ): Promise<void> {
    try {
      await options.ensureReady?.();
      const context = await options.resolveTrustedContext(request);
      if (context === null)
        throw new AdminHttpError(401, 'WHATSAPP_COMPANY_LINE_ADMIN_UNAUTHENTICATED');
      if (!isTrustedContext(context)) {
        throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_ADMIN_CONTEXT_INVALID');
      }
      if (!(await options.authorize(request, context, permission))) {
        throw new AdminHttpError(403, 'WHATSAPP_COMPANY_LINE_ADMIN_FORBIDDEN');
      }
      await run(context);
    } catch (error) {
      sendFailure(response, error);
    }
  }

  async function updateRiverchatProjectService(
    request: Request,
    response: Response,
  ): Promise<void> {
    await execute(request, response, 'manage', async (context) => {
      const groupId = parseProjectId(request.params.groupId);
      const input = parseBody(z.object({ enabled: z.boolean() }).strict(), request.body);
      await options.recordMutationIntent(
        auditIntent(
          context,
          'project.riverchat_service',
          groupId,
          systemAuditNote('project.riverchat_service'),
        ),
      );
      const setting = await options.projectServices.setRiverchatEnabled({
        tenantId: context.tenantId,
        groupId,
        enabled: input.enabled,
        actorUserId: context.actorUserId,
      });
      response.json({ setting });
    });
  }

  async function updateBrowserProjectService(request: Request, response: Response): Promise<void> {
    await execute(request, response, 'manage', async (context) => {
      const groupId = parseProjectId(request.params.groupId);
      const input = parseBody(z.object({ enabled: z.boolean() }).strict(), request.body);
      await options.recordMutationIntent(
        auditIntent(
          context,
          'project.browser_service',
          groupId,
          systemAuditNote('project.browser_service'),
        ),
      );
      const setting = await options.projectServices.setBrowserEnabled({
        tenantId: context.tenantId,
        groupId,
        enabled: input.enabled,
        actorUserId: context.actorUserId,
      });
      response.json({ setting });
    });
  }

  router.get('/lines', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json(await options.store.listLines(context.tenantId));
    });
  });

  router.get('/lines/:lineId/display-name', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      response.json(await options.registryStore.getNumberName(context.tenantId, lineId));
    });
  });

  router.get('/lines/:lineId/privacy', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      response.json(await options.registryStore.getNumberType(context.tenantId, lineId));
    });
  });

  router.put('/lines/:lineId/privacy', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(
        z
          .object({
            numberType: z.enum(['private', 'company']),
            expectedRevision: z.number().int().min(0).max(2147483646),
            reason: reasonSchema.optional(),
          })
          .strict(),
        request.body,
      );
      const reason = input.reason ?? systemAuditNote('number.type');
      const intent = auditIntent(context, 'number.type', lineId, reason);
      await options.recordMutationIntent(intent);
      const result = await options.registryStore.setNumberType({
        tenantId: context.tenantId,
        lineId,
        numberType: input.numberType,
        expectedRevision: input.expectedRevision,
        auditId: intent.auditId,
        actorUserId: context.actorUserId,
        reason,
      });
      response.json(result);
    });
  });

  router.put('/lines/:lineId/display-name', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(
        z
          .object({
            displayName: z
              .string()
              .trim()
              .min(1)
              .max(200)
              .refine((value) => !value.includes('\0')),
            expectedRevision: z.number().int().min(1).max(2147483646),
            reason: reasonSchema.optional(),
          })
          .strict(),
        request.body,
      );
      const reason = input.reason ?? systemAuditNote('line.display_name.rename');
      const intent = auditIntent(context, 'line.display_name.rename', lineId, reason);
      await options.recordMutationIntent(intent);
      const displayName = await options.registryStore.updateNumberName({
        tenantId: context.tenantId,
        lineId,
        displayName: input.displayName,
        expectedRevision: input.expectedRevision,
        auditId: intent.auditId,
        actorUserId: context.actorUserId,
        reason,
      });
      response.json({ displayName, auditId: intent.auditId });
    });
  });

  router.get('/companies', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        companies: await options.registryStore.listCompanies(context.tenantId),
      });
    });
  });

  router.get('/company-numbers', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        links: await options.registryStore.listCompanyNumbers(context.tenantId),
      });
    });
  });

  router.get('/number-assignments', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        assignments: await options.registryStore.listNumberUserAssignments(context.tenantId),
      });
    });
  });

  router.get('/projects', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const [projects, settings, riverchatSettings] = await Promise.all([
        options.registryStore.listProjects(context.tenantId),
        options.projectServices.listFilexSettings(context.tenantId),
        options.projectServices.listRiverchatSettings(context.tenantId),
      ]);
      const enabledByProject = new Map(
        settings.map((setting) => [setting.groupId, setting.enabled]),
      );
      const settingByProject = new Map(settings.map((setting) => [setting.groupId, setting]));
      const riverchatByProject = new Map(
        riverchatSettings.map((setting) => [setting.groupId, setting]),
      );
      response.json({
        projects: projects.map((project) => ({
          ...project,
          filexEnabled: enabledByProject.get(project.groupId) === true,
          filexResource: settingByProject.get(project.groupId)?.resource ?? null,
          services: {
            riverchat: (() => {
              const setting = riverchatByProject.get(project.groupId);
              return {
                status: projectServiceStatus(setting),
                enabled: setting?.enabled ?? false,
                updatedByUserId: setting?.updatedByUserId ?? null,
                updatedAt: setting?.updatedAt ?? null,
              };
            })(),
          },
        })),
        sourceCoverage: 'verified_user_membership_observations',
      });
    });
  });

  router.get('/projects/:groupId/assistant-assignments', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      const feature = requireProjectAssistantOptions(options);
      if (!(await feature.authorize(request, context, 'read')))
        throw new AdminHttpError(403, 'PROJECT_ASSISTANT_ASSIGNMENTS_FORBIDDEN');
      parseEmptyQuery(request.query);
      const groupId = parseProjectId(request.params.groupId);
      const [members, assignments, candidates] = await Promise.all([
        feature.assignments.listMembers(context.tenantId, groupId),
        feature.assignments.listAssignments(context.tenantId, groupId),
        feature.listCandidates(context.tenantId),
      ]);
      const safeMembers = parseProjectAssistantMembers(members);
      if (!Array.isArray(assignments) || !Array.isArray(candidates))
        throw new AdminHttpError(503, 'PROJECT_ASSISTANT_ASSIGNMENTS_UNAVAILABLE');
      const activeMemberByUserId = new Map(
        safeMembers.map((member) => [member.riverUserId, member]),
      );
      const activeUserIds = new Set(activeMemberByUserId.keys());
      const visibleAssignments = assignments.filter(({ riverUserId }) =>
        activeUserIds.has(riverUserId),
      );
      const assistantRows = await Promise.all(
        visibleAssignments.map(async (assignment) => {
          const member = activeMemberByUserId.get(assignment.riverUserId);
          if (!member) throw new AdminHttpError(503, 'PROJECT_ASSISTANT_IDENTITY_UNAVAILABLE');
          const permission = await feature.getPermissions({
            tenantId: context.tenantId,
            riverUserId: assignment.riverUserId,
            leafUserId: member.leafUserId,
            assistantId: assignment.assistantId,
          });
          return { ...assignment, permission };
        }),
      );
      const byUser = new Map<string, typeof assistantRows>();
      for (const assistant of assistantRows) {
        const rows = byUser.get(assistant.riverUserId) ?? [];
        rows.push(assistant);
        byUser.set(assistant.riverUserId, rows);
      }
      const safeCandidates = candidates.map((assistant) => {
        if (
          !assistantIdSchema.safeParse(assistant.assistantId).success ||
          typeof assistant.name !== 'string' ||
          !assistant.name.trim()
        ) {
          throw new AdminHttpError(503, 'PROJECT_ASSISTANT_ASSIGNMENTS_UNAVAILABLE');
        }
        return { assistantId: assistant.assistantId, name: assistant.name };
      });
      response.json({
        groupId,
        members: safeMembers.map((member) => ({
          ...member,
          assistants: byUser.get(member.riverUserId) ?? [],
        })),
        candidates: safeCandidates,
        sourceCoverage: 'verified_foundation_identity_and_active_membership',
      });
    });
  });

  router.put(
    '/projects/:groupId/users/:riverUserId/assistants/:assistantId',
    async (request, response) => {
      await execute(request, response, 'manage', async (context) => {
        const feature = requireProjectAssistantOptions(options);
        if (!(await feature.authorize(request, context, 'manage')))
          throw new AdminHttpError(403, 'PROJECT_ASSISTANT_ASSIGNMENTS_FORBIDDEN');
        const groupId = parseProjectId(request.params.groupId);
        const riverUserId = riverUserIdSchema.safeParse(request.params.riverUserId);
        const assistantId = assistantIdSchema.safeParse(request.params.assistantId);
        if (!riverUserId.success || !assistantId.success) throw requestInvalid();
        const input = parseBody(projectAssistantAssignmentBodySchema, request.body);
        const members = parseProjectAssistantMembers(
          await feature.assignments.listMembers(context.tenantId, groupId),
        );
        const member = members.find(({ riverUserId: id }) => id === riverUserId.data);
        if (!member) throw new ProjectAssistantAssignmentError('PROJECT_MEMBERSHIP_REQUIRED');
        const verified = await feature.verifyMembership({
          tenantId: context.tenantId,
          groupId,
          riverUserId: riverUserId.data,
          leafUserId: member.leafUserId,
        });
        if (!verified) throw new ProjectAssistantAssignmentError('PROJECT_MEMBERSHIP_REQUIRED');
        if (input.assigned) {
          const assistant = await feature.resolveAssistant(context.tenantId, assistantId.data);
          if (!assistant || assistant.assistantId !== assistantId.data)
            throw new AdminHttpError(404, 'PROJECT_ASSISTANT_NOT_FOUND');
          if (input.enabled) {
            const permission = await feature.getPermissions({
              tenantId: context.tenantId,
              riverUserId: riverUserId.data,
              leafUserId: member.leafUserId,
              assistantId: assistantId.data,
            });
            if (!permission.assistantAvailable)
              throw new AdminHttpError(404, 'PROJECT_ASSISTANT_NOT_FOUND');
            if (!permission.identityResolved)
              throw new AdminHttpError(503, 'PROJECT_ASSISTANT_IDENTITY_UNAVAILABLE');
            if (!permission.view || !permission.use)
              throw new AdminHttpError(403, 'PROJECT_ASSISTANT_USER_PERMISSION_REQUIRED');
          }
        }
        const assignment = await feature.assignments.setAssignment({
          tenantId: context.tenantId,
          groupId,
          riverUserId: riverUserId.data,
          assistantId: assistantId.data,
          assigned: input.assigned,
          enabled: input.enabled,
          expectedRevision: input.expectedRevision,
          changedByUserId: context.actorUserId,
          reason: input.reason,
          eventId: randomUUID(),
        });
        response.json({ assignment, auditRecorded: true });
      });
    },
  );

  router.get('/projects/:groupId/assistant-assignment-events', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      const feature = requireProjectAssistantOptions(options);
      if (!(await feature.authorize(request, context, 'read')))
        throw new AdminHttpError(403, 'PROJECT_ASSISTANT_ASSIGNMENTS_FORBIDDEN');
      const query = z
        .object({
          riverUserId: riverUserIdSchema.optional(),
          assistantId: assistantIdSchema.optional(),
          limit: z.coerce.number().int().min(1).max(200).default(100),
        })
        .strict()
        .safeParse(request.query);
      if (!query.success) throw requestInvalid();
      const groupId = parseProjectId(request.params.groupId);
      const events: ProjectAssistantAssignmentEvent[] = await feature.assignments.listEvents({
        tenantId: context.tenantId,
        groupId,
        riverUserId: query.data.riverUserId,
        assistantId: query.data.assistantId,
        limit: query.data.limit,
      });
      response.json({ events });
    });
  });

  router.get('/v2/projects/services/riverchat', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const [projects, riverchatSettings] = await Promise.all([
        options.registryStore.listProjects(context.tenantId),
        options.projectServices.listRiverchatSettings(context.tenantId),
      ]);
      const settingByProject = new Map(
        riverchatSettings.map((setting) => [setting.groupId, setting]),
      );
      response.json({
        projects: projects.map((project) => {
          const setting = settingByProject.get(project.groupId);
          return {
            groupId: project.groupId,
            service: {
              status: projectServiceStatus(setting),
              enabled: setting?.enabled ?? false,
              updatedByUserId: setting?.updatedByUserId ?? null,
              updatedAt: setting?.updatedAt ?? null,
            },
          };
        }),
        sourceCoverage: 'verified_user_membership_observations',
      });
    });
  });

  router.put('/projects/:groupId/services/riverchat', updateRiverchatProjectService);
  router.put('/v2/projects/:groupId/services/riverchat', updateRiverchatProjectService);

  router.get('/v2/projects/services/browser', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const [projects, settings] = await Promise.all([
        options.registryStore.listProjects(context.tenantId),
        options.projectServices.listBrowserSettings(context.tenantId),
      ]);
      const settingByProject = new Map(settings.map((setting) => [setting.groupId, setting]));
      response.json({
        projects: projects.map((project) => {
          const setting = settingByProject.get(project.groupId);
          return {
            groupId: project.groupId,
            name: project.name,
            service: {
              status: projectServiceStatus(setting),
              enabled: setting?.enabled ?? false,
              updatedByUserId: setting?.updatedByUserId ?? null,
              updatedAt: setting?.updatedAt ?? null,
            },
          };
        }),
        sourceCoverage: 'verified_user_membership_observations',
      });
    });
  });
  router.put('/projects/:groupId/services/browser', updateBrowserProjectService);
  router.put('/v2/projects/:groupId/services/browser', updateBrowserProjectService);

  router.post('/v2/browser-access/diagnostics', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const input = parseBody(
        z
          .object({
            platformUserId: actorIdSchema,
            groupId: z.string().min(1).max(256),
          })
          .strict(),
        request.body,
      );
      const groupId = parseProjectId(input.groupId);
      const diagnostics = await options.diagnoseBrowserAccess(context, {
        platformUserId: input.platformUserId,
        groupId,
      });
      const parsedDiagnostics = browserAccessDiagnosticsSchema.safeParse(diagnostics);
      if (
        !parsedDiagnostics.success ||
        parsedDiagnostics.data.platformUserId !== input.platformUserId ||
        parsedDiagnostics.data.groupId !== groupId
      ) {
        throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_BROWSER_DIAGNOSTICS_UNAVAILABLE');
      }
      response.json(parsedDiagnostics.data);
    });
  });

  router.put('/projects/:groupId/filex', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const groupId = parseProjectId(request.params.groupId);
      const input = parseBody(z.object({ enabled: z.boolean() }).strict(), request.body);
      await options.recordMutationIntent(
        auditIntent(
          context,
          'project.filex_service',
          groupId,
          systemAuditNote('project.filex_service'),
        ),
      );
      const setting = await options.projectServices.setFilexEnabled({
        tenantId: context.tenantId,
        groupId,
        enabled: input.enabled,
        actorUserId: context.actorUserId,
      });
      response.json({ setting });
    });
  });

  router.put('/projects/:groupId/filex/resource', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const groupId = parseProjectId(request.params.groupId);
      const input = parseBody(filexResourceBodySchema, request.body);
      await options.recordMutationIntent(
        auditIntent(
          context,
          'project.filex_service',
          groupId,
          systemAuditNote('project.filex_service'),
        ),
      );
      const setting = await options.projectServices.setFilexResource({
        tenantId: context.tenantId,
        groupId,
        resource: input,
        actorUserId: context.actorUserId,
      });
      response.json({ setting });
    });
  });

  router.post('/companies', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const input = parseBody(companyCreateBodySchema, request.body);
      const intent = auditIntent(context, 'company.create', randomUUID(), input.reason);
      const company = await options.registryStore.createCompany({
        tenantId: context.tenantId,
        companyId: intent.resourceId,
        name: input.name,
        auditId: intent.auditId,
        actorUserId: context.actorUserId,
        reason: input.reason,
      });
      response.status(201).json({ company, auditId: intent.auditId });
    });
  });

  router.put('/companies/:companyId', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const companyId = parseCompanyId(request.params.companyId);
      const input = parseBody(companyRenameBodySchema, request.body);
      const intent = auditIntent(context, 'company.rename', companyId, input.reason);
      const company = await options.registryStore.renameCompany({
        tenantId: context.tenantId,
        companyId,
        name: input.name,
        expectedRevision: input.expectedRevision,
        auditId: intent.auditId,
        actorUserId: context.actorUserId,
        reason: input.reason,
      });
      response.json({ company, auditId: intent.auditId });
    });
  });

  router.put('/companies/:companyId/numbers/:lineId', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const companyId = parseCompanyId(request.params.companyId);
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(registryLinkBodySchema, request.body);
      const intent = auditIntent(
        context,
        'company.number_link',
        JSON.stringify([companyId, lineId]),
        input.reason,
      );
      await options.registryStore.setCompanyNumber({
        tenantId: context.tenantId,
        companyId,
        lineId,
        enabled: input.enabled,
        expectedRevision: input.expectedRevision,
        auditId: intent.auditId,
        actorUserId: context.actorUserId,
        reason: input.reason,
      });
      response.json({ auditId: intent.auditId });
    });
  });

  router.get('/project-companies', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        links: await options.registryStore.listProjectCompanies(context.tenantId),
      });
    });
  });

  router.put('/projects/:groupId/companies/:companyId', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const groupId = parseBody(actorIdSchema, request.params.groupId);
      const companyId = parseCompanyId(request.params.companyId);
      const input = parseBody(registryLinkBodySchema, request.body);
      const intent = auditIntent(
        context,
        'project.company_link',
        JSON.stringify([groupId, companyId]),
        input.reason,
      );
      const link = await options.registryStore.setProjectCompany({
        tenantId: context.tenantId,
        groupId,
        companyId,
        enabled: input.enabled,
        expectedRevision: input.expectedRevision,
        auditId: intent.auditId,
        actorUserId: context.actorUserId,
        reason: input.reason,
      });
      response.json({ link, auditId: intent.auditId });
    });
  });

  router.get('/lines/:lineId/policy', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      if (!(await options.store.getLine(context.tenantId, lineId))) {
        throw new AdminHttpError(404, 'COMPANY_LINE_NOT_FOUND');
      }
      response.json({
        policy: await options.policyStore.get(context.tenantId, lineId),
      });
    });
  });

  router.get('/enrollments', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        enrollments: await options.listEnrollments(context.tenantId),
      });
    });
  });

  router.post('/lines/:lineId/enrollment', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      const number = await options.registryStore.getNumberType(context.tenantId, lineId);
      if (!number.hasActiveUser) {
        throw new AdminHttpError(409, 'WHATSAPP_COMPANY_LINE_ADMIN_ASSIGNMENT_REQUIRED');
      }
      const input = parseBody(
        z
          .object({
            phoneNumber: phoneSchema,
            expectedAccountId: uuidSchema.nullable(),
            timeZone: z
              .string()
              .min(1)
              .max(128)
              .refine((timeZone) => {
                try {
                  new Intl.DateTimeFormat('en', { timeZone });
                  return true;
                } catch {
                  return false;
                }
              })
              .optional(),
            reason: reasonSchema,
          })
          .strict(),
        request.body,
      );
      response.status(201).json({
        enrollment: await options.enrollLine({ context, lineId, ...input }),
      });
    });
  });

  router.get('/project-lines', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        projectLines: await options.accessStore.listProjectLines(context.tenantId),
      });
    });
  });

  router.put('/projects/:groupId/numbers/:lineId', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      parseEmptyQuery(request.query);
      const groupId = parseBody(actorIdSchema, request.params.groupId);
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(projectLineBodySchema, request.body);
      const projectLine = await options.accessStore.configure({
        ...input,
        groupId,
        lineId,
        tenantId: context.tenantId,
        actorUserId: context.actorUserId,
        auditId: randomUUID(),
      });
      response.json({ projectLine });
    });
  });

  router.put('/lines/:lineId/policy', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      parseEmptyQuery(request.query);
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(policyBodySchema, request.body);
      const policy = await options.policyStore.set({
        tenantId: context.tenantId,
        lineId,
        ...input,
        auditId: randomUUID(),
        changedByUserId: context.actorUserId,
        occurredAt: new Date().toISOString(),
      });
      response.json({ policy });
    });
  });

  router.post('/migration/inventory', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      parseEmptyQuery(request.query);
      const input = parseBody(migrationInventoryBodySchema, request.body);
      const intent = auditIntent(context, 'migration.inventory', randomUUID(), input.reason);
      await options.recordMutationIntent(intent);
      const inventory = await options.store.inventoryLegacySources(context.tenantId);
      const sources: AdminMigrationInventorySource[] = [];
      const observedAt = new Date().toISOString();
      for (const record of inventory) {
        const [decision] = buildLegacyWhatsAppMigrationLedger([record]);
        if (!decision) {
          throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
        }
        const snapshot = await options.persistMigrationSnapshot({
          entry: decision,
          inventoriedByUserId: context.actorUserId,
          observedAt,
        });
        sources.push({
          ledgerEntryId: decision.ledgerEntryId,
          snapshotId: snapshot.snapshotId,
          snapshotInserted: snapshot.inserted,
          sourceScope: record.sourceScope,
          sourceRecordCounts: record.sourceRecordCounts,
          inventoryGaps: decision.inventoryGaps,
          inventoryCompleteness: record.inventoryCompleteness,
          disposition: decision.disposition,
          quarantineReasons:
            decision.disposition === 'quarantined' ? decision.quarantineReasons : [],
          migrationWriteAuthorized: false,
        });
      }
      response.json({
        sources,
        sourceDataMutated: false,
        ledgerSnapshotsPersisted: true,
      });
    });
  });

  router.get('/migration/ledger', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      response.json({
        entries: await options.listMigrationLedger(context.tenantId),
      });
    });
  });

  router.post('/lines', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const input = parseBody(createLineBodySchema, request.body);
      const lineId = randomUUID();
      const reason = input.reason ?? systemAuditNote('line.create_pending');
      const intent = auditIntent(context, 'line.create_pending', lineId, reason);
      await options.recordMutationIntent(intent);
      const createInput: CreateCompanyLineInput = {
        tenantId: context.tenantId,
        lineId,
        createdByUserId: context.actorUserId,
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
      };
      const line = await options.store.createLine(createInput);
      response.status(201).json({ line, auditId: intent.auditId });
    });
  });

  router.get('/provider-accounts', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      parseEmptyQuery(request.query);
      const accounts = await options.listProviderAccounts(context);
      if (!Array.isArray(accounts) || accounts.length > 1000) {
        throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_PROVIDER_ACCOUNTS_UNAVAILABLE');
      }
      const seen = new Set<string>();
      const safeAccounts = accounts.map((account) => {
        if (
          !account ||
          !uuidSchema.safeParse(account.accountId).success ||
          !reasonSchema.safeParse(account.label).success ||
          seen.has(account.accountId)
        ) {
          throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_PROVIDER_ACCOUNTS_UNAVAILABLE');
        }
        seen.add(account.accountId);
        return { accountId: account.accountId, label: account.label };
      });
      response.json({ accounts: safeAccounts });
    });
  });

  router.get('/users', async (request, response) => {
    await execute(request, response, 'read', async (context) => {
      const parsed = platformUserQuerySchema.safeParse(request.query);
      if (!parsed.success) throw requestInvalid();
      const query = {
        search: parsed.data.search ?? null,
        offset: parsed.data.offset,
        limit: parsed.data.limit,
      };
      const identities = await options.registryStore.listTenantPlatformIdentities(context.tenantId);
      const scopedIdentities = parsed.data.userId
        ? identities.filter((identity) => identity.riverUserId === parsed.data.userId)
        : identities;
      const users = await options.listEligiblePlatformUsers(context, scopedIdentities, {
        ...query,
        limit: query.limit + 1,
      });
      if (!Array.isArray(users)) {
        throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USERS_UNAVAILABLE');
      }
      const safeUsers = users.map((user) => {
        if (
          !user ||
          typeof user.platformUserId !== 'string' ||
          !actorIdSchema.safeParse(user.platformUserId).success ||
          typeof user.displayName !== 'string' ||
          !reasonSchema.safeParse(user.displayName).success ||
          (user.role !== null &&
            (typeof user.role !== 'string' || !reasonSchema.safeParse(user.role).success))
        ) {
          throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USERS_UNAVAILABLE');
        }
        return {
          platformUserId: user.platformUserId,
          displayName: user.displayName,
          role: user.role,
        };
      });
      if (safeUsers.length > query.limit + 1) {
        throw new AdminHttpError(503, 'WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USERS_UNAVAILABLE');
      }
      const hasMore = safeUsers.length > query.limit;
      response.json({
        users: hasMore ? safeUsers.slice(0, query.limit) : safeUsers,
        offset: query.offset,
        limit: query.limit,
        hasMore,
      });
    });
  });

  router.put('/numbers/:lineId/assignment', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(numberUserAssignmentBodySchema, request.body);
      if (input.userId !== null) {
        const identities = await options.registryStore.listTenantPlatformIdentities(
          context.tenantId,
        );
        const identity = identities.find(({ riverUserId }) => riverUserId === input.userId);
        if (identity === undefined || !(await options.isEligiblePlatformUser(context, identity))) {
          throw new AdminHttpError(404, 'WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USER_NOT_FOUND');
        }
      }
      const assignment = await options.registryStore.assignNumberToUser({
        tenantId: context.tenantId,
        lineId,
        userId: input.userId,
        expectedRevision: input.expectedRevision,
        auditId: randomUUID(),
        actorUserId: context.actorUserId,
        reason: input.reason ?? systemAuditNote('number.user_assignment'),
      });
      response.json({ assignment });
    });
  });

  router.post('/lines/:lineId/identity/confirm', async (request, response) => {
    await execute(request, response, 'manage', async (context) => {
      const lineId = parseLineId(request.params.lineId);
      const input = parseBody(identityConfirmationBodySchema, request.body);
      const lineSummary = await options.store.getLine(context.tenantId, lineId);
      if (!lineSummary) throw new WhatsAppCompanyLineError('COMPANY_LINE_NOT_FOUND');
      if (lineSummary.line.lifecycle !== 'pending_verification') {
        throw new WhatsAppCompanyLineError('INVALID_LIFECYCLE_TRANSITION');
      }
      const pendingLine: PendingWhatsAppCompanyLine = lineSummary.line;
      const intent = auditIntent(context, 'line.confirm_identity', lineId, input.reason);
      await options.recordMutationIntent(intent);
      const evidence = await options.resolveIdentityConfirmation({
        context,
        pendingLine,
        providerAccountId: input.providerAccountId,
        confirmedPhoneNumber: input.confirmedPhoneNumber,
        auditId: intent.auditId,
        reason: input.reason,
      });
      if (evidence.providerAccountReference !== input.providerAccountId) {
        throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
      }
      if (evidence.observedPhoneNumber !== input.confirmedPhoneNumber) {
        throw new WhatsAppCompanyLineError('PHONE_NUMBER_MISMATCH');
      }
      verifyWhatsAppCompanyLineIdentity(pendingLine, evidence);
      if (evidence.verifiedByUserId !== context.actorUserId) {
        throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_INVALID');
      }
      const line = await options.store.verifyIdentity(
        { tenantId: context.tenantId, lineId },
        evidence,
      );
      response.json({ line, auditId: intent.auditId });
    });
  });

  return router;
}
