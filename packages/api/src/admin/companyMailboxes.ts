import { z } from 'zod';
import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import type {
  CompanyMailboxAdminRecord,
  CompanyMailboxGroup,
  CompanyMailboxGroupDetails,
  CompanyMailboxGroupMember,
  CompanyMailboxGrantDTO,
  CompanyMailboxGrantEventDTO,
  CreateCompanyMailboxInput,
  UpdateCompanyMailboxInput,
} from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { RoundcubeIdentity } from '../leaf/email/identity';
import type { ServerRequest } from '~/types/http';
import type { RecordAuditEntry } from './audit';
import { createCompanyMailboxCryptography } from './companyMailboxCrypto';
import { getSafeErrorMetadata } from '~/utils/errors';
import { createAdminAuditEmitter } from './audit';

const idSchema = z.string().regex(/^[\da-f]{24}$/i);
const groupGrantSchema = z.object({
  groupId: idSchema,
  userIds: z.array(idSchema).max(100),
});
const mailboxFieldsSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  emailAddress: z.string().trim().email().max(320),
  authUsername: z.string().trim().min(1).max(1024).optional(),
});
const createBodySchema = mailboxFieldsSchema.extend({
  authSecret: z.string().min(1).max(4096),
  reason: z.string().trim().min(1).max(1000),
  grants: z.array(groupGrantSchema).max(100).default([]),
});
const updateBodySchema = mailboxFieldsSchema.partial().extend({
  authSecret: z.string().min(1).max(4096).optional(),
  grants: z.array(groupGrantSchema).max(100).optional(),
  active: z.boolean().optional(),
  expectedRevision: z.number().int().positive(),
  reason: z.string().trim().min(1).max(1000),
});

type MailboxSummary = CompanyMailboxAdminRecord;

export interface AdminCompanyMailboxDeps {
  withTenantContext: (tenantId: string, next: NextFunction) => unknown;
  createCompanyMailbox: (input: CreateCompanyMailboxInput) => Promise<CompanyMailboxAdminRecord>;
  listCompanyMailboxes: (tenantId: string) => Promise<CompanyMailboxAdminRecord[]>;
  findCompanyMailboxById: (
    id: string,
    tenantId: string,
  ) => Promise<CompanyMailboxAdminRecord | null>;
  updateCompanyMailbox: (
    input: UpdateCompanyMailboxInput,
  ) => Promise<CompanyMailboxAdminRecord | null>;
  listCompanyMailboxGroups: (filter: {
    tenantId: string;
    limit: number;
    offset: number;
  }) => Promise<CompanyMailboxGroup[]>;
  countCompanyMailboxGroups: (filter: { tenantId: string }) => Promise<number>;
  findCompanyMailboxGroupById: (
    id: string,
    tenantId: string,
  ) => Promise<CompanyMailboxGroupDetails | null>;
  findCompanyMailboxGroupMembers: (
    tenantId: string,
    memberIds: string[],
  ) => Promise<CompanyMailboxGroupMember[]>;
  encryptSecret: (plaintext: string) => string;
  verifyCredentials: (
    emailAddress: string,
    password: string,
    loginUsername?: string,
  ) => Promise<
    { ok: true; identity: RoundcubeIdentity } | { ok: false; code: 'EMAIL_CREDENTIAL_REJECTED' }
  >;
  newMailboxId: () => string;
  recordAuditEntry?: RecordAuditEntry;
  auditFailClosed?: boolean;
}

export interface AdminCompanyMailboxHandlers {
  tenantContext: (req: ServerRequest, res: Response, next: NextFunction) => unknown;
  list: (req: ServerRequest, res: Response) => Promise<unknown>;
  listGroups: (req: ServerRequest, res: Response) => Promise<unknown>;
  listGroupMembers: (req: ServerRequest, res: Response) => Promise<unknown>;
  create: (req: ServerRequest, res: Response) => Promise<unknown>;
  update: (req: ServerRequest, res: Response) => Promise<unknown>;
}

function getTenantId(req: ServerRequest): string | undefined {
  const value = req.user?.tenantId;
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function getActorId(req: ServerRequest): string | undefined {
  const value = req.user?._id?.toString() ?? req.user?.id;
  return value && isValidObjectIdString(value) ? value : undefined;
}

function serializeMailbox(mailbox: CompanyMailboxAdminRecord): MailboxSummary {
  return mailbox;
}

function fail(res: Response, status: number, errorCode: string) {
  return res.status(status).json({ success: false, error_code: errorCode });
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function emailProviderFailure(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (error.message === 'EMAIL_LOGIN_USERNAME_INVALID') return 'COMPANY_MAILBOX_USERNAME_INVALID';
  if (
    error.message === 'EMAIL_IDENTITY_MISMATCH' ||
    error.message === 'EMAIL_LOGIN_IDENTITY_MISMATCH'
  ) {
    return 'COMPANY_MAILBOX_IDENTITY_MISMATCH';
  }
  if (error.message.startsWith('EMAIL_')) return 'COMPANY_MAILBOX_PROVIDER_UNAVAILABLE';
  return undefined;
}

export function createAdminCompanyMailboxHandlers(
  deps: AdminCompanyMailboxDeps,
): AdminCompanyMailboxHandlers {
  const emitAudit = createAdminAuditEmitter({
    recordAuditEntry: deps.recordAuditEntry,
    failClosed: true,
    logPrefix: '[adminCompanyMailboxes]',
  });

  async function validateGrants(
    grants: Array<z.infer<typeof groupGrantSchema>>,
    tenantId: string,
  ): Promise<{ ok: true; value: CompanyMailboxGrantDTO[] } | { ok: false }> {
    const normalized = new Map<string, Set<string>>();
    for (const grant of grants) {
      if (
        !isValidObjectIdString(grant.groupId) ||
        grant.userIds.some((id) => !isValidObjectIdString(id))
      ) {
        return { ok: false };
      }
      const group = await deps.findCompanyMailboxGroupById(grant.groupId, tenantId);
      if (!group || group.tenantId !== tenantId) {
        return { ok: false };
      }
      const memberIds = [...new Set(group.memberIds ?? [])];
      const users = await deps.findCompanyMailboxGroupMembers(tenantId, memberIds);
      const eligible = new Set(users.map((user) => user.id));
      if (grant.userIds.some((id) => !eligible.has(id))) {
        return { ok: false };
      }
      if (normalized.has(grant.groupId)) return { ok: false };
      normalized.set(grant.groupId, new Set(grant.userIds));
    }
    return {
      ok: true,
      value: [...normalized].map(([groupId, userIds]) => ({ groupId, userIds: [...userIds] })),
    };
  }

  async function list(req: ServerRequest, res: Response) {
    const tenantId = getTenantId(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    try {
      const mailboxes = await deps.listCompanyMailboxes(tenantId);
      return res.status(200).json({ mailboxes: mailboxes.map(serializeMailbox) });
    } catch (error) {
      logger.error('[adminCompanyMailboxes] list failed', getSafeErrorMetadata(error));
      return fail(res, 500, 'COMPANY_MAILBOX_LIST_FAILED');
    }
  }

  function tenantContext(req: ServerRequest, res: Response, next: NextFunction) {
    const tenantId = getTenantId(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    return deps.withTenantContext(tenantId, next);
  }

  async function listGroups(req: ServerRequest, res: Response) {
    const tenantId = getTenantId(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    try {
      const [groups, total] = await Promise.all([
        deps.listCompanyMailboxGroups({ tenantId, limit, offset }),
        deps.countCompanyMailboxGroups({ tenantId }),
      ]);
      return res.status(200).json({
        groups,
        total,
        limit,
        offset,
      });
    } catch (error) {
      logger.error('[adminCompanyMailboxes] group list failed', getSafeErrorMetadata(error));
      return fail(res, 500, 'COMPANY_MAILBOX_GROUP_LIST_FAILED');
    }
  }

  async function listGroupMembers(req: ServerRequest, res: Response) {
    const tenantId = getTenantId(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    const groupId = (req.params as { id?: unknown }).id;
    if (typeof groupId !== 'string' || !isValidObjectIdString(groupId)) {
      return fail(res, 400, 'COMPANY_MAILBOX_GROUP_ID_INVALID');
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    try {
      const group = await deps.findCompanyMailboxGroupById(groupId, tenantId);
      if (!group || group.tenantId !== tenantId) {
        return fail(res, 404, 'COMPANY_MAILBOX_GROUP_NOT_FOUND');
      }
      const allMemberIds = [...new Set(group.memberIds ?? [])];
      const memberIds = allMemberIds.slice(offset, offset + limit);
      const users = memberIds.length
        ? await deps.findCompanyMailboxGroupMembers(tenantId, memberIds)
        : [];
      const byMemberId = new Map<string, CompanyMailboxGroupMember>();
      for (const user of users) {
        if (user.sourceId) byMemberId.set(user.sourceId, user);
        byMemberId.set(user.id, user);
      }
      const seen = new Set<string>();
      const members = memberIds.flatMap((memberId) => {
        const user = byMemberId.get(memberId);
        if (!user?.id) return [];
        const userId = user.id;
        if (seen.has(userId)) return [];
        seen.add(userId);
        return [{ userId, name: user.name ?? '', email: user.email ?? '' }];
      });
      return res.status(200).json({ members, total: allMemberIds.length, limit, offset });
    } catch (error) {
      logger.error('[adminCompanyMailboxes] group members failed', getSafeErrorMetadata(error));
      return fail(res, 500, 'COMPANY_MAILBOX_GROUP_MEMBERS_FAILED');
    }
  }

  async function create(req: ServerRequest, res: Response) {
    const parsed = createBodySchema.safeParse(req.body);
    const tenantId = getTenantId(req);
    const actorId = getActorId(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    if (!actorId) return fail(res, 401, 'AUTHENTICATED_ACTOR_REQUIRED');
    if (!parsed.success) return fail(res, 400, 'COMPANY_MAILBOX_INPUT_INVALID');
    try {
      const { authSecret, reason, ...fields } = parsed.data;
      const emailAddress = fields.emailAddress.toLowerCase();
      const authUsername = fields.authUsername ?? emailAddress;
      const verified = await deps.verifyCredentials(emailAddress, authSecret, authUsername);
      if (!verified.ok) return fail(res, 422, 'COMPANY_MAILBOX_CREDENTIALS_REJECTED');
      const id = deps.newMailboxId();
      if (!/^[a-f0-9]{24}$/.test(id)) {
        return fail(res, 503, 'COMPANY_MAILBOX_CONFIGURATION_UNAVAILABLE');
      }
      const validated = await validateGrants(fields.grants ?? [], tenantId);
      if (!validated.ok) return fail(res, 400, 'COMPANY_MAILBOX_GRANT_INVALID');
      if (deps.auditFailClosed && !deps.recordAuditEntry) {
        return fail(res, 503, 'COMPANY_MAILBOX_AUDIT_UNAVAILABLE');
      }
      const occurredAt = new Date();
      const mailbox = await deps.createCompanyMailbox({
        ...fields,
        id,
        emailAddress,
        authUsername,
        tenantId,
        encryptedAuthSecret: deps.encryptSecret(
          JSON.stringify({
            version: 1,
            emailAddress,
            authUsername,
            password: authSecret,
            identity: verified.identity,
          }),
        ),
        credentialPresent: true,
        connectionIdentity: verified.identity,
        connectionVerified: true,
        roundcubeConfigVersion: 1,
        grants: validated.value,
        grantHistory: validated.value.map((grant) => ({
          groupId: grant.groupId,
          addedUserIds: grant.userIds,
          removedUserIds: [],
          changedBy: actorId,
          reason,
          occurredAt: occurredAt.toISOString(),
        })),
        revision: 1,
        active: true,
        createdBy: actorId,
        updatedBy: actorId,
      });
      let auditWarning = !deps.recordAuditEntry;
      try {
        await emitAudit(req, {
          action: 'company_mailbox.created',
          target: { type: 'company_mailbox', id: mailbox.id, name: mailbox.displayName },
          metadata: {
            emailAddress: mailbox.emailAddress,
            assignedGroupCount: validated.value.length,
            assignedUserCount: validated.value.reduce(
              (count, grant) => count + grant.userIds.length,
              0,
            ),
          },
        });
      } catch (error) {
        auditWarning = true;
        logger.error(
          '[adminCompanyMailboxes] create audit failed after mailbox was saved',
          getSafeErrorMetadata(error),
        );
      }
      if (auditWarning) {
        return res.status(503).json({
          success: false,
          error_code: 'COMPANY_MAILBOX_AUDIT_FAILED_AFTER_COMMIT',
          committed: true,
          mailbox: serializeMailbox(mailbox),
        });
      }
      return res.status(201).json({ mailbox: serializeMailbox(mailbox) });
    } catch (error) {
      logger.error('[adminCompanyMailboxes] create failed', getSafeErrorMetadata(error));
      const providerFailure = emailProviderFailure(error);
      if (providerFailure) return fail(res, 503, providerFailure);
      if (isDuplicateKeyError(error) || hasErrorCode(error, 'COMPANY_MAILBOX_ADDRESS_CONFLICT')) {
        return fail(res, 409, 'COMPANY_MAILBOX_EMAIL_EXISTS');
      }
      if (hasErrorCode(error, 'MAILBOX_WRITE_FENCE_UNAVAILABLE')) {
        return fail(res, 503, 'COMPANY_MAILBOX_WRITE_UNAVAILABLE');
      }
      return fail(res, 500, 'COMPANY_MAILBOX_CREATE_FAILED');
    }
  }

  async function update(req: ServerRequest, res: Response) {
    const parsed = updateBodySchema.safeParse(req.body);
    const tenantId = getTenantId(req);
    const actorId = getActorId(req);
    const { id } = req.params as { id?: string };
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    if (!actorId) return fail(res, 401, 'AUTHENTICATED_ACTOR_REQUIRED');
    if (!id || !isValidObjectIdString(id)) return fail(res, 400, 'COMPANY_MAILBOX_ID_INVALID');
    if (!parsed.success) return fail(res, 400, 'COMPANY_MAILBOX_INPUT_INVALID');

    try {
      const current = await deps.findCompanyMailboxById(id, tenantId);
      if (!current) return fail(res, 404, 'COMPANY_MAILBOX_NOT_FOUND');
      if (current.revision !== parsed.data.expectedRevision) {
        return fail(res, 409, 'COMPANY_MAILBOX_REVISION_CONFLICT');
      }
      const {
        authSecret,
        authUsername,
        grants: rawGrants,
        expectedRevision,
        reason,
        ...rest
      } = parsed.data;
      const emailAddress = rest.emailAddress?.toLowerCase() ?? current.emailAddress;
      const nextAuthUsername = authUsername ?? current.authUsername ?? emailAddress;
      const connectionIdentityChanged =
        emailAddress !== current.emailAddress || nextAuthUsername !== current.authUsername;
      if (connectionIdentityChanged && authSecret === undefined) {
        return fail(res, 400, 'COMPANY_MAILBOX_CREDENTIALS_REQUIRED');
      }
      if (deps.auditFailClosed && !deps.recordAuditEntry) {
        return fail(res, 503, 'COMPANY_MAILBOX_AUDIT_UNAVAILABLE');
      }
      const fields: UpdateCompanyMailboxInput['fields'] = {
        ...rest,
        ...(rest.emailAddress !== undefined ? { emailAddress } : {}),
      };
      if (authSecret !== undefined) {
        const verified = await deps.verifyCredentials(emailAddress, authSecret, nextAuthUsername);
        if (!verified.ok) return fail(res, 422, 'COMPANY_MAILBOX_CREDENTIALS_REJECTED');
        fields.authUsername = nextAuthUsername;
        fields.connectionIdentity = verified.identity;
        fields.connectionVerified = true;
        fields.roundcubeConfigVersion = 1;
        fields.encryptedAuthSecret = deps.encryptSecret(
          JSON.stringify({
            version: 1,
            emailAddress,
            authUsername: nextAuthUsername,
            password: authSecret,
            identity: verified.identity,
          }),
        );
        fields.credentialPresent = true;
      }
      let grantEvents: CompanyMailboxGrantEventDTO[] | undefined;
      if (rawGrants !== undefined) {
        const validated = await validateGrants(rawGrants, tenantId);
        if (!validated.ok) return fail(res, 400, 'COMPANY_MAILBOX_GRANT_INVALID');
        const before = new Map(
          current.grants.map((grant) => [grant.groupId, new Set(grant.userIds)]),
        );
        const after = new Map(
          validated.value.map((grant) => [grant.groupId, new Set(grant.userIds)]),
        );
        const groupIds = new Set([...before.keys(), ...after.keys()]);
        const occurredAt = new Date();
        grantEvents = [];
        for (const groupId of groupIds) {
          const oldUsers = before.get(groupId) ?? new Set<string>();
          const newUsers = after.get(groupId) ?? new Set<string>();
          const added = [...newUsers].filter((userId) => !oldUsers.has(userId));
          const removed = [...oldUsers].filter((userId) => !newUsers.has(userId));
          if (added.length || removed.length) {
            grantEvents.push({
              groupId,
              addedUserIds: added,
              removedUserIds: removed,
              changedBy: actorId,
              reason,
              occurredAt: occurredAt.toISOString(),
            });
          }
        }
        fields.grants = validated.value;
      }
      const mailbox = await deps.updateCompanyMailbox({
        id,
        tenantId,
        expectedRevision,
        updatedBy: actorId,
        fields,
        grantEvents,
      });
      if (!mailbox) return fail(res, 409, 'COMPANY_MAILBOX_REVISION_CONFLICT');
      let auditWarning = !deps.recordAuditEntry;
      try {
        await emitAudit(req, {
          action: grantEvents?.length
            ? 'company_mailbox.grants_changed'
            : 'company_mailbox.updated',
          target: { type: 'company_mailbox', id, name: mailbox.displayName },
          metadata: {
            changedGrantCount: grantEvents?.length ?? 0,
            credentialsUpdated: authSecret !== undefined,
          },
        });
      } catch (error) {
        auditWarning = true;
        logger.error(
          '[adminCompanyMailboxes] update audit failed after mailbox was saved',
          getSafeErrorMetadata(error),
        );
      }
      if (auditWarning) {
        return res.status(503).json({
          success: false,
          error_code: 'COMPANY_MAILBOX_AUDIT_FAILED_AFTER_COMMIT',
          committed: true,
          mailbox: serializeMailbox(mailbox),
        });
      }
      return res.status(200).json({ mailbox: serializeMailbox(mailbox) });
    } catch (error) {
      logger.error('[adminCompanyMailboxes] update failed', getSafeErrorMetadata(error));
      const providerFailure = emailProviderFailure(error);
      if (providerFailure) return fail(res, 503, providerFailure);
      if (isDuplicateKeyError(error) || hasErrorCode(error, 'COMPANY_MAILBOX_ADDRESS_CONFLICT')) {
        return fail(res, 409, 'COMPANY_MAILBOX_EMAIL_EXISTS');
      }
      if (hasErrorCode(error, 'MAILBOX_WRITE_FENCE_UNAVAILABLE')) {
        return fail(res, 503, 'COMPANY_MAILBOX_WRITE_UNAVAILABLE');
      }
      return fail(res, 500, 'COMPANY_MAILBOX_UPDATE_FAILED');
    }
  }

  return { tenantContext, list, listGroups, listGroupMembers, create, update };
}

export function createAdminCompanyMailboxRuntime(
  deps: Omit<AdminCompanyMailboxDeps, 'encryptSecret' | 'auditFailClosed'>,
  env: Pick<NodeJS.ProcessEnv, 'CREDS_KEY' | 'AUDIT_LOG_FAIL_CLOSED'>,
): AdminCompanyMailboxHandlers {
  const cryptography = createCompanyMailboxCryptography(env.CREDS_KEY ?? '');
  return createAdminCompanyMailboxHandlers({
    ...deps,
    encryptSecret: cryptography.encrypt,
    auditFailClosed: env.AUDIT_LOG_FAIL_CLOSED !== 'false',
  });
}
