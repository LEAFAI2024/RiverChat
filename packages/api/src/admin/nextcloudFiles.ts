import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import type {
  NextcloudFileResourceRecord,
  NextcloudFileResourceInput,
  NextcloudFilesAudit,
} from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { hasControlCharacters, isSafeNextcloudPath } from '~/leaf/nextcloudFilesPath';
import { createNextcloudFilesCryptography } from './nextcloudFilesCrypto';
import { getSafeErrorMetadata } from '~/utils/errors';
import { getAuditActor } from './audit';
import { buildAuditContext } from './context';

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
  createAuditedNextcloudFileResource: (
    input: NextcloudFileResourceInput,
    audit: NextcloudFilesAudit,
  ) => Promise<NextcloudFileResourceRecord>;
  listNextcloudFileResources: (tenantId: string) => Promise<NextcloudFileResourceRecord[]>;
  findNextcloudFileResourceById: (
    tenantId: string,
    id: string,
  ) => Promise<NextcloudFileResourceRecord | null>;
  updateAuditedNextcloudFileResource: (
    input: {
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
    },
    audit: NextcloudFilesAudit,
  ) => Promise<NextcloudFileResourceRecord | null>;
  listLeafProjects: (tenantId: string) => Promise<Project[]>;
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
    const actor = getAuditActor(req);
    if (!actor) return fail(res, 401, 'AUTHENTICATED_ACTOR_REQUIRED');
    let writeStarted = false;
    try {
      const projects = await deps.listLeafProjects(tenantId);
      if (!projects.some(({ groupId }) => groupId === parsed.data.projectId)) {
        return fail(res, 400, 'NEXTCLOUD_FILES_PROJECT_INVALID');
      }
      const { appPassword, reason, ...fields } = parsed.data;
      const encryptedAppPassword = createNextcloudFilesCryptography(env.CREDS_KEY ?? '').encrypt(
        appPassword,
      );
      writeStarted = true;
      const resource = await deps.createAuditedNextcloudFileResource(
        {
          ...fields,
          tenantId,
          encryptedAppPassword,
          active: true,
          revision: 1,
          createdBy: actorId,
          updatedBy: actorId,
        },
        {
          action: 'nextcloud_files_resource.created',
          actor: { type: 'user', id: actorId, name: actor.name },
          tenantId,
          context: buildAuditContext(req),
          metadata: { projectId: fields.projectId, credentialRegistered: true, reason },
        },
      );
      return res.status(201).json({ resource });
    } catch (error) {
      logger.error('[adminNextcloudFiles] create failed', getSafeErrorMetadata(error));
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED'
      ) {
        return fail(res, 409, 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED');
      }
      return fail(
        res,
        503,
        writeStarted &&
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'NEXTCLOUD_FILES_TRANSACTION_ABORTED'
          )
          ? 'NEXTCLOUD_FILES_SAVE_UNCERTAIN'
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
    const actor = getAuditActor(req);
    if (!actor) return fail(res, 401, 'AUTHENTICATED_ACTOR_REQUIRED');
    let writeStarted = false;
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
      const encryptedAppPassword = appPassword
        ? createNextcloudFilesCryptography(env.CREDS_KEY ?? '').encrypt(appPassword)
        : undefined;
      writeStarted = true;
      const updated = await deps.updateAuditedNextcloudFileResource(
        {
          id,
          tenantId,
          expectedRevision,
          updatedBy: actorId,
          fields: {
            ...fields,
            ...(encryptedAppPassword
              ? {
                  encryptedAppPassword,
                  credentialPresent: true,
                }
              : {}),
          },
        },
        {
          action: 'nextcloud_files_resource.updated',
          actor: { type: 'user', id: actorId, name: actor.name },
          tenantId,
          context: buildAuditContext(req),
          metadata: {
            projectId: fields.projectId ?? current.projectId,
            credentialUpdated: !!appPassword,
            reason,
          },
        },
      );
      if (!updated) return fail(res, 409, 'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT');
      return res.status(200).json({ resource: updated });
    } catch (error) {
      logger.error('[adminNextcloudFiles] update failed', getSafeErrorMetadata(error));
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED'
      ) {
        return fail(res, 409, 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED');
      }
      return fail(
        res,
        503,
        writeStarted &&
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'NEXTCLOUD_FILES_TRANSACTION_ABORTED'
          )
          ? 'NEXTCLOUD_FILES_SAVE_UNCERTAIN'
          : 'NEXTCLOUD_FILES_RESOURCE_UPDATE_FAILED',
      );
    }
  }

  return { tenantContext, list, listProjects, create, update };
}
