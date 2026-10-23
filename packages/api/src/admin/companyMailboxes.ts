import { z } from 'zod';
import { Types, type FilterQuery } from 'mongoose';
import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import type {
  CompanyMailboxGrantEvent,
  CreateCompanyMailboxInput,
  ICompanyMailbox,
  ICompanyMailboxDocument,
  IGroup,
  IUser,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { RecordAuditEntry } from './audit';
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
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535),
  imapSecure: z.boolean(),
  smtpHost: z.string().trim().min(1).max(255),
  smtpPort: z.number().int().min(1).max(65535),
  smtpSecure: z.boolean(),
  authUsername: z.string().trim().min(1).max(320),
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

type MailboxSummary = Omit<ICompanyMailbox, 'encryptedAuthSecret' | 'grantHistory'> & {
  id: string;
  credentialPresent: boolean;
  grants: Array<{ groupId: string; userIds: string[] }>;
  grantHistory: Array<{
    groupId: string;
    addedUserIds: string[];
    removedUserIds: string[];
    changedBy: string;
    reason: string;
    occurredAt: string;
  }>;
};

export interface AdminCompanyMailboxDeps {
  createCompanyMailbox: (input: CreateCompanyMailboxInput) => Promise<ICompanyMailboxDocument>;
  listCompanyMailboxes: (tenantId: string) => Promise<ICompanyMailboxDocument[]>;
  findCompanyMailboxById: (
    id: Types.ObjectId,
    tenantId: string,
  ) => Promise<ICompanyMailboxDocument | null>;
  updateCompanyMailbox: (input: {
    id: Types.ObjectId;
    tenantId: string;
    expectedRevision: number;
    updatedBy: Types.ObjectId;
    fields: Record<string, unknown>;
    grantEvents?: CompanyMailboxGrantEvent[];
  }) => Promise<ICompanyMailboxDocument | null>;
  listGroups: (filter: { tenantId: string; limit: number; offset: number }) => Promise<IGroup[]>;
  countGroups: (filter: { tenantId: string }) => Promise<number>;
  findGroupById: (
    id: string | Types.ObjectId,
    projection?: Record<string, 0 | 1>,
  ) => Promise<IGroup | null>;
  findUsers: (
    criteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IUser[]>;
  encryptSecret: (plaintext: string) => string;
  recordAuditEntry?: RecordAuditEntry;
  auditFailClosed?: boolean;
}

export interface AdminCompanyMailboxHandlers {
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

function getActorId(req: ServerRequest): Types.ObjectId | undefined {
  const value = req.user?._id?.toString() ?? req.user?.id;
  return value && isValidObjectIdString(value) ? new Types.ObjectId(value) : undefined;
}

function serializeMailbox(mailbox: ICompanyMailboxDocument): MailboxSummary {
  const raw = mailbox.toObject({ versionKey: false }) as ICompanyMailbox & { _id: Types.ObjectId };
  const { _id, encryptedAuthSecret: _secret, grants = [], grantHistory = [], ...fields } = raw;
  return {
    ...fields,
    id: String(_id),
    credentialPresent: Boolean(raw.credentialPresent),
    grants: grants.map((grant) => ({
      groupId: String(grant.groupId),
      userIds: grant.userIds.map(String),
    })),
    grantHistory: grantHistory.map((event) => ({
      groupId: String(event.groupId),
      addedUserIds: event.addedUserIds.map(String),
      removedUserIds: event.removedUserIds.map(String),
      changedBy: String(event.changedBy),
      reason: event.reason,
      occurredAt: new Date(event.occurredAt).toISOString(),
    })),
  };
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
  ): Promise<{ ok: true; value: ICompanyMailbox['grants'] } | { ok: false }> {
    const normalized = new Map<string, Set<string>>();
    for (const grant of grants) {
      if (
        !isValidObjectIdString(grant.groupId) ||
        grant.userIds.some((id) => !isValidObjectIdString(id))
      ) {
        return { ok: false };
      }
      const group = await deps.findGroupById(grant.groupId, { memberIds: 1 });
      if (!group || group.tenantId !== tenantId) {
        return { ok: false };
      }
      const memberIds = [...new Set(group.memberIds ?? [])];
      const memberObjectIds = memberIds
        .filter(isValidObjectIdString)
        .map((id) => new Types.ObjectId(id));
      const users = await deps.findUsers(
        {
          $or: [{ _id: { $in: memberObjectIds } }, { idOnTheSource: { $in: memberIds } }],
          tenantId,
        },
        '_id idOnTheSource',
      );
      const eligible = new Set(users.map((user) => user._id.toString()));
      if (grant.userIds.some((id) => !eligible.has(id))) {
        return { ok: false };
      }
      if (normalized.has(grant.groupId)) return { ok: false };
      normalized.set(grant.groupId, new Set(grant.userIds));
    }
    return {
      ok: true,
      value: [...normalized].map(([groupId, userIds]) => ({
        groupId: new Types.ObjectId(groupId),
        userIds: [...userIds].map((id) => new Types.ObjectId(id)),
      })),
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

  async function listGroups(req: ServerRequest, res: Response) {
    const tenantId = getTenantId(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    try {
      const [groups, total] = await Promise.all([
        deps.listGroups({ tenantId, limit, offset }),
        deps.countGroups({ tenantId }),
      ]);
      return res.status(200).json({
        groups: groups.map((group) => ({ id: group._id.toString(), name: group.name })),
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
    if (!isValidObjectIdString(req.params.id)) {
      return fail(res, 400, 'COMPANY_MAILBOX_GROUP_ID_INVALID');
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    try {
      const group = await deps.findGroupById(req.params.id, { memberIds: 1, tenantId: 1 });
      if (!group || group.tenantId !== tenantId) {
        return fail(res, 404, 'COMPANY_MAILBOX_GROUP_NOT_FOUND');
      }
      const allMemberIds = [...new Set(group.memberIds ?? [])];
      const memberIds = allMemberIds.slice(offset, offset + limit);
      const objectIds = memberIds.filter(isValidObjectIdString).map((id) => new Types.ObjectId(id));
      const users = memberIds.length
        ? await deps.findUsers(
            { $or: [{ _id: { $in: objectIds } }, { idOnTheSource: { $in: memberIds } }], tenantId },
            '_id name email idOnTheSource',
          )
        : [];
      const byMemberId = new Map<string, IUser>();
      for (const user of users) {
        if (user.idOnTheSource) byMemberId.set(user.idOnTheSource, user);
        if (user._id) byMemberId.set(user._id.toString(), user);
      }
      const seen = new Set<string>();
      const members = memberIds.flatMap((memberId) => {
        const user = byMemberId.get(memberId);
        if (!user?._id) return [];
        const userId = user._id.toString();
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
      const { authSecret, reason, grants: rawGrants, ...fields } = parsed.data;
      const validated = await validateGrants(rawGrants, tenantId);
      if (!validated.ok) return fail(res, 400, 'COMPANY_MAILBOX_GRANT_INVALID');
      if (deps.auditFailClosed && !deps.recordAuditEntry) {
        return fail(res, 503, 'COMPANY_MAILBOX_AUDIT_UNAVAILABLE');
      }
      const occurredAt = new Date();
      const mailbox = await deps.createCompanyMailbox({
        ...fields,
        tenantId,
        encryptedAuthSecret: deps.encryptSecret(authSecret),
        credentialPresent: true,
        grants: validated.value,
        grantHistory: validated.value.map((grant) => ({
          groupId: grant.groupId,
          addedUserIds: grant.userIds,
          removedUserIds: [],
          changedBy: actorId,
          reason,
          occurredAt,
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
          target: { type: 'company_mailbox', id: String(mailbox._id), name: mailbox.displayName },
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
      if (isDuplicateKeyError(error)) return fail(res, 409, 'COMPANY_MAILBOX_EMAIL_EXISTS');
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
      const current = await deps.findCompanyMailboxById(new Types.ObjectId(id), tenantId);
      if (!current) return fail(res, 404, 'COMPANY_MAILBOX_NOT_FOUND');
      if (current.revision !== parsed.data.expectedRevision) {
        return fail(res, 409, 'COMPANY_MAILBOX_REVISION_CONFLICT');
      }
      const { authSecret, grants: rawGrants, expectedRevision, reason, ...rest } = parsed.data;
      if (deps.auditFailClosed && !deps.recordAuditEntry) {
        return fail(res, 503, 'COMPANY_MAILBOX_AUDIT_UNAVAILABLE');
      }
      const fields: Record<string, unknown> = { ...rest };
      if (authSecret !== undefined) {
        fields.encryptedAuthSecret = deps.encryptSecret(authSecret);
        fields.credentialPresent = true;
      }
      let grantEvents: CompanyMailboxGrantEvent[] | undefined;
      if (rawGrants !== undefined) {
        const validated = await validateGrants(rawGrants, tenantId);
        if (!validated.ok) return fail(res, 400, 'COMPANY_MAILBOX_GRANT_INVALID');
        const before = new Map(
          current.grants.map((grant) => [
            String(grant.groupId),
            new Set(grant.userIds.map(String)),
          ]),
        );
        const after = new Map(
          validated.value.map((grant) => [
            String(grant.groupId),
            new Set(grant.userIds.map(String)),
          ]),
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
              groupId: new Types.ObjectId(groupId),
              addedUserIds: added.map((userId) => new Types.ObjectId(userId)),
              removedUserIds: removed.map((userId) => new Types.ObjectId(userId)),
              changedBy: actorId,
              reason,
              occurredAt,
            });
          }
        }
        fields.grants = validated.value;
      }
      const mailbox = await deps.updateCompanyMailbox({
        id: new Types.ObjectId(id),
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
      if (isDuplicateKeyError(error)) return fail(res, 409, 'COMPANY_MAILBOX_EMAIL_EXISTS');
      return fail(res, 500, 'COMPANY_MAILBOX_UPDATE_FAILED');
    }
  }

  return { list, listGroups, listGroupMembers, create, update };
}
