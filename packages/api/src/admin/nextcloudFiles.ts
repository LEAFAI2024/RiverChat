import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import type {
  NextcloudFileResourceRecord,
  NextcloudFileResourceInput,
} from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { RecordAuditEntry } from './audit';
import { hasControlCharacters, isSafeNextcloudPath } from '~/leaf/nextcloudFilesPath';
import { createNextcloudFilesCryptography } from './nextcloudFilesCrypto';
import { getSafeErrorMetadata } from '~/utils/errors';
import { createAdminAuditEmitter } from './audit';

const projectIdSchema = z.string().regex(/^[1-9]\d{0,15}$/);
const objectIdSchema = z.string().regex(/^[\da-f]{24}$/i);
const rootPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine((value) => isSafeNextcloudPath(value, true));
const fieldsSchema = z.object({
  projectId: projectIdSchema,
  serverUrl: z
    .string()
    .trim()
    .url()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
        );
      } catch {
        return false;
      }
    }),
  displayName: z.string().trim().min(1).max(120),
  username: z
    .string()
    .trim()
    .min(1)
    .max(320)
    .refine((value) => !value.includes(':') && !hasControlCharacters(value)),
  rootPath: rootPathSchema,
});
const createSchema = fieldsSchema.extend({
  appPassword: z.string().min(1).max(4096),
  reason: z.string().trim().min(1).max(1000),
});
const updateSchema = fieldsSchema.partial().extend({
  appPassword: z.string().min(1).max(4096).optional(),
  active: z.boolean().optional(),
  expectedRevision: z.number().int().positive(),
  reason: z.string().trim().min(1).max(1000),
});

type Project = { groupId: string; name: string };
type AdminNextcloudFilesHandlers = {
  tenantContext: (req: ServerRequest, res: Response, next: NextFunction) => unknown;
  list: (req: ServerRequest, res: Response) => Promise<unknown>;
  listProjects: (req: ServerRequest, res: Response) => Promise<unknown>;
  create: (req: ServerRequest, res: Response) => Promise<unknown>;
  update: (req: ServerRequest, res: Response) => Promise<unknown>;
};

export interface AdminNextcloudFilesDeps {
  withTenantContext: (tenantId: string, next: NextFunction) => unknown;
  createNextcloudFileResource: (
    input: NextcloudFileResourceInput,
  ) => Promise<NextcloudFileResourceRecord>;
  listNextcloudFileResources: (tenantId: string) => Promise<NextcloudFileResourceRecord[]>;
  findNextcloudFileResourceById: (
    tenantId: string,
    id: string,
  ) => Promise<NextcloudFileResourceRecord | null>;
  updateNextcloudFileResource: (input: {
    id: string;
    tenantId: string;
    expectedRevision: number;
    updatedBy: string;
    fields: Partial<
      Pick<
        NextcloudFileResourceRecord,
        | 'projectId'
        | 'serverUrl'
        | 'displayName'
        | 'username'
        | 'rootPath'
        | 'credentialPresent'
        | 'active'
      >
    > & { encryptedAppPassword?: string };
  }) => Promise<NextcloudFileResourceRecord | null>;
  listLeafProjects: (tenantId: string) => Promise<Project[]>;
  recordAuditEntry?: RecordAuditEntry;
}

function tenantIdOf(req: ServerRequest): string | undefined {
  const id = req.user?.tenantId;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

function actorIdOf(req: ServerRequest): string | undefined {
  const id = req.user?._id?.toString() ?? req.user?.id;
  return id && objectIdSchema.safeParse(id).success ? id : undefined;
}

function fail(res: Response, status: number, code: string) {
  return res.status(status).json({ success: false, error_code: code });
}

export function createAdminNextcloudFilesHandlers(
  deps: AdminNextcloudFilesDeps,
  env: Pick<NodeJS.ProcessEnv, 'CREDS_KEY'>,
): AdminNextcloudFilesHandlers {
  const emitAudit = createAdminAuditEmitter({
    recordAuditEntry: deps.recordAuditEntry,
    failClosed: true,
    logPrefix: '[adminNextcloudFiles]',
  });

  function tenantContext(req: ServerRequest, res: Response, next: NextFunction) {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    return deps.withTenantContext(tenantId, next);
  }

  async function list(req: ServerRequest, res: Response) {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    try {
      const resources = await deps.listNextcloudFileResources(tenantId);
      return res.status(200).json({ resources });
    } catch (error) {
      logger.error('[adminNextcloudFiles] list failed', getSafeErrorMetadata(error));
      return fail(res, 500, 'NEXTCLOUD_FILES_RESOURCE_LIST_FAILED');
    }
  }

  async function listProjects(req: ServerRequest, res: Response) {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    try {
      const projects = await deps.listLeafProjects(tenantId);
      return res.status(200).json({
        projects: projects.slice(offset, offset + limit),
        total: projects.length,
        limit,
        offset,
      });
    } catch (error) {
      logger.error('[adminNextcloudFiles] Project list failed', getSafeErrorMetadata(error));
      return fail(res, 503, 'NEXTCLOUD_FILES_PROJECT_LIST_FAILED');
    }
  }

  async function create(req: ServerRequest, res: Response) {
    const parsed = createSchema.safeParse(req.body);
    const tenantId = tenantIdOf(req);
    const actorId = actorIdOf(req);
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    if (!actorId) return fail(res, 401, 'AUTHENTICATED_ACTOR_REQUIRED');
    if (!parsed.success) return fail(res, 400, 'NEXTCLOUD_FILES_RESOURCE_INPUT_INVALID');
    if (!deps.recordAuditEntry) return fail(res, 503, 'NEXTCLOUD_FILES_AUDIT_UNAVAILABLE');
    try {
      const projects = await deps.listLeafProjects(tenantId);
      if (!projects.some(({ groupId }) => groupId === parsed.data.projectId)) {
        return fail(res, 400, 'NEXTCLOUD_FILES_PROJECT_INVALID');
      }
      const { appPassword, reason, ...fields } = parsed.data;
      const resource = await deps.createNextcloudFileResource({
        ...fields,
        tenantId,
        encryptedAppPassword: createNextcloudFilesCryptography(env.CREDS_KEY ?? '').encrypt(
          appPassword,
        ),
        active: true,
        revision: 1,
        createdBy: actorId,
        updatedBy: actorId,
      });
      try {
        await emitAudit(req, {
          action: 'nextcloud_files_resource.created',
          target: { type: 'nextcloud_files_resource', id: resource.id, name: resource.displayName },
          metadata: { projectId: resource.projectId, credentialRegistered: true, reason },
        });
      } catch (error) {
        logger.error(
          '[adminNextcloudFiles] create audit failed after commit',
          getSafeErrorMetadata(error),
        );
        return res.status(503).json({
          success: false,
          error_code: 'NEXTCLOUD_FILES_AUDIT_FAILED_AFTER_COMMIT',
          committed: true,
          resource,
        });
      }
      return res.status(201).json({ resource });
    } catch (error) {
      logger.error('[adminNextcloudFiles] create failed', getSafeErrorMetadata(error));
      return fail(
        res,
        isDuplicate(error) ? 409 : 500,
        isDuplicate(error)
          ? 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED'
          : 'NEXTCLOUD_FILES_RESOURCE_CREATE_FAILED',
      );
    }
  }

  async function update(req: ServerRequest, res: Response) {
    const parsed = updateSchema.safeParse(req.body);
    const tenantId = tenantIdOf(req);
    const actorId = actorIdOf(req);
    const id = (req.params as { id?: string }).id;
    if (!tenantId) return fail(res, 403, 'TENANT_CONTEXT_REQUIRED');
    if (!actorId) return fail(res, 401, 'AUTHENTICATED_ACTOR_REQUIRED');
    if (typeof id !== 'string' || !objectIdSchema.safeParse(id).success)
      return fail(res, 400, 'NEXTCLOUD_FILES_RESOURCE_ID_INVALID');
    if (!parsed.success) return fail(res, 400, 'NEXTCLOUD_FILES_RESOURCE_INPUT_INVALID');
    if (!deps.recordAuditEntry) return fail(res, 503, 'NEXTCLOUD_FILES_AUDIT_UNAVAILABLE');
    try {
      const current = await deps.findNextcloudFileResourceById(tenantId, id);
      if (!current) return fail(res, 404, 'NEXTCLOUD_FILES_RESOURCE_NOT_FOUND');
      if (current.revision !== parsed.data.expectedRevision)
        return fail(res, 409, 'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT');
      const { appPassword, expectedRevision, reason, ...fields } = parsed.data;
      if (fields.serverUrl && fields.serverUrl !== current.serverUrl && !appPassword) {
        return fail(res, 400, 'NEXTCLOUD_FILES_SERVER_PASSWORD_REQUIRED');
      }
      if (fields.projectId && fields.projectId !== current.projectId) {
        const projects = await deps.listLeafProjects(tenantId);
        if (!projects.some(({ groupId }) => groupId === fields.projectId))
          return fail(res, 400, 'NEXTCLOUD_FILES_PROJECT_INVALID');
      }
      const updated = await deps.updateNextcloudFileResource({
        id,
        tenantId,
        expectedRevision,
        updatedBy: actorId,
        fields: {
          ...fields,
          ...(appPassword
            ? {
                encryptedAppPassword: createNextcloudFilesCryptography(env.CREDS_KEY ?? '').encrypt(
                  appPassword,
                ),
                credentialPresent: true,
              }
            : {}),
        },
      });
      if (!updated) return fail(res, 409, 'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT');
      try {
        await emitAudit(req, {
          action: 'nextcloud_files_resource.updated',
          target: { type: 'nextcloud_files_resource', id: updated.id, name: updated.displayName },
          metadata: { projectId: updated.projectId, credentialUpdated: !!appPassword, reason },
        });
      } catch (error) {
        logger.error(
          '[adminNextcloudFiles] update audit failed after commit',
          getSafeErrorMetadata(error),
        );
        return res.status(503).json({
          success: false,
          error_code: 'NEXTCLOUD_FILES_AUDIT_FAILED_AFTER_COMMIT',
          committed: true,
          resource: updated,
        });
      }
      return res.status(200).json({ resource: updated });
    } catch (error) {
      logger.error('[adminNextcloudFiles] update failed', getSafeErrorMetadata(error));
      return fail(
        res,
        isDuplicate(error) ? 409 : 500,
        isDuplicate(error)
          ? 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED'
          : 'NEXTCLOUD_FILES_RESOURCE_UPDATE_FAILED',
      );
    }
  }

  return { tenantContext, list, listProjects, create, update };
}

function isDuplicate(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
