import { z } from 'zod';
import { Agent } from 'undici';
import { configSchema, Permissions, PermissionTypes } from 'librechat-data-provider';
import type { NextFunction, Request, Response } from 'express';
import { hasControlCharacters, isSafeNextcloudPath } from './nextcloudFilesPath';
import { createSSRFSafeUndiciConnect } from '~/auth/agent';
import { getSafeErrorMetadata } from '~/utils/errors';
import { resolveHostnameSSRF } from '~/auth/domain';

type ActorRequest = Request & {
  user?: { _id?: { toString(): string }; tenantId?: string; role?: string };
};
type FilexConfig = z.infer<typeof configSchema.shape.filex>;

export interface FilexDependencies {
  withTenantContext: (tenantId: string, next: NextFunction) => unknown;
  getConfig: () => Promise<FilexConfig>;
  getSecret: (name: string) => string | undefined;
  getRoleByName: (role: string) => Promise<{
    permissions?: Partial<Record<PermissionTypes, Partial<Record<Permissions, boolean>>>>;
  } | null>;
  isProjectMember: (
    req: ActorRequest,
    tenantId: string,
    groupId: string,
    actorId: string,
  ) => Promise<boolean>;
  logError: (message: string, metadata: ReturnType<typeof getSafeErrorMetadata>) => void;
  fetcher?: typeof fetch;
}

const identitySchema = z.object({
  user: z.object({ id: z.number().int().positive().safe(), role: z.enum(['user', 'viewer']) }),
  realm: z.string().min(1),
});
const listingSchema = z.object({
  dirname: z.string().min(1),
  files: z.array(
    z.object({
      path: z.string().min(1),
      basename: z.string().min(1),
      type: z.enum(['file', 'dir']),
      size: z.number().finite().nonnegative().optional(),
      last_modified: z.number().finite().optional(),
      mime_type: z.string().optional(),
    }),
  ),
});

function rootParts(root: string) {
  const match = /^([^:/\\]+):\/\/(.*)$/.exec(root);
  if (!match || !isSafeNextcloudPath(match[2])) throw new Error('FILEX_ROOT_INVALID');
  return { storage: match[1], path: match[2].replace(/\/$/, '') };
}

function scopedPath(root: string, path: string) {
  const parts = rootParts(root);
  return `${parts.storage}://${[parts.path, path].filter(Boolean).join('/')}`;
}

function relativePath(root: string, path: string) {
  const base = scopedPath(root, '');
  if (path === base || path === `${base}/`) return '';
  const prefix = `${base.replace(/\/$/, '')}/`;
  if (!path.startsWith(prefix)) throw new Error('FILEX_PATH_OUTSIDE_ROOT');
  const relative = path.slice(prefix.length).replace(/\/$/, '');
  if (!relative || !isSafeNextcloudPath(relative)) throw new Error('FILEX_PATH_INVALID');
  return relative;
}

async function boundedBytes(response: globalThis.Response, limit: number) {
  if (!response.body) throw new Error('FILEX_RESPONSE_MISSING');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('FILEX_RESPONSE_TOO_LARGE');
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export function createFilexHandlers(deps: FilexDependencies) {
  async function authorized(req: ActorRequest, groupId: string) {
    const actorId = req.user?._id?.toString();
    const tenantId = req.user?.tenantId;
    const roleName = req.user?.role;
    if (!actorId || !tenantId || !roleName) return false;
    const role = await deps.getRoleByName(roleName);
    // During migration both file providers share the existing Files access policy.
    const permission = role?.permissions?.[PermissionTypes.NEXTCLOUD_FILES];
    return (
      permission?.[Permissions.USE] === true &&
      permission[Permissions.READ] === true &&
      (await deps.isProjectMember(req, tenantId, groupId, actorId))
    );
  }

  async function handle(req: ActorRequest, res: Response, content: boolean) {
    res.setHeader('Cache-Control', 'no-store');
    const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    if (!/^[1-9]\d{0,15}$/.test(groupId) || !isSafeNextcloudPath(path) || (content && !path))
      return res.status(400).json({ success: false, error_code: 'FILEX_INVALID_REQUEST' });
    if (!req.user?._id || !req.user.tenantId)
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    let dispatcher: Agent | undefined;
    try {
      if (!(await authorized(req, groupId)))
        return res.status(403).json({ success: false, error_code: 'FILEX_ACCESS_DENIED' });
      const config = await deps.getConfig();
      const resource = config.resources.find(
        (entry) => entry.tenantId === req.user?.tenantId && entry.groupId === groupId,
      );
      if (!resource)
        return res.status(404).json({ success: false, error_code: 'FILEX_RESOURCE_UNASSIGNED' });
      const resourceId = `${resource.id}:${resource.revision}`;
      if (content && req.query.resourceId !== resourceId)
        return res.status(409).json({ success: false, error_code: 'FILEX_RESOURCE_CHANGED' });
      const binding = resource.identities.find(
        (identity) => identity.riverUserId === req.user?._id?.toString(),
      );
      if (!binding)
        return res.status(403).json({ success: false, error_code: 'FILEX_IDENTITY_UNASSIGNED' });
      rootParts(resource.rootPath);
      const token = deps.getSecret(binding.tokenEnv);
      if (!token || hasControlCharacters(token)) throw new Error('FILEX_CREDENTIAL_MISSING');
      const base = new URL(resource.serverUrl);
      if (base.username || base.password || base.search || base.hash)
        throw new Error('FILEX_URL_INVALID');
      const port = base.port || (base.protocol === 'https:' ? '443' : '80');
      const trustedLocal = config.allowedAddresses.includes(`${base.hostname}:${port}`);
      if (base.protocol !== 'https:' && !(base.protocol === 'http:' && trustedLocal))
        throw new Error('FILEX_URL_INVALID');
      if (await resolveHostnameSSRF(base.hostname, config.allowedAddresses, port))
        throw new Error('FILEX_URL_INVALID');
      dispatcher = new Agent({
        connect: createSSRFSafeUndiciConnect(config.allowedAddresses, port),
      });
      const request = async (endpoint: string, params?: Record<string, string>) => {
        const url = new URL(`${base.pathname.replace(/\/$/, '')}${endpoint}`, base.origin);
        for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
        return (deps.fetcher ?? fetch)(url, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(config.requestTimeoutMs),
          headers: { Authorization: `Bearer ${token}`, 'X-Filex-Root': resource.rootPath },
          dispatcher,
        } as RequestInit & { dispatcher: Agent });
      };
      const identityResponse = await request('/api/auth/me');
      if (!identityResponse.ok) throw new Error('FILEX_IDENTITY_FAILED');
      const identity = identitySchema.parse(
        JSON.parse(
          (await boundedBytes(identityResponse, config.maxDirectoryResponseBytes)).toString('utf8'),
        ),
      );
      if (identity.realm !== resource.realm || identity.user.id !== binding.filexUserId)
        throw new Error('FILEX_REALM_MISMATCH');
      const response = await request('/api/files/manager', {
        action: content ? 'preview' : 'index',
        path: scopedPath(resource.rootPath, path),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return res
          .status(response.status === 403 ? 403 : 502)
          .json({ success: false, error_code: 'FILEX_READ_FAILED' });
      }
      const bytes = await boundedBytes(
        response,
        content ? config.maxFileBytes : config.maxDirectoryResponseBytes,
      );
      if (!(await authorized(req, groupId)))
        return res.status(403).json({ success: false, error_code: 'FILEX_ACCESS_DENIED' });
      const latest = (await deps.getConfig()).resources.find((entry) => entry.id === resource.id);
      if (
        !latest ||
        JSON.stringify(latest) !== JSON.stringify(resource) ||
        deps.getSecret(binding.tokenEnv) !== token
      )
        return res.status(409).json({ success: false, error_code: 'FILEX_RESOURCE_CHANGED' });
      if (content) {
        res.setHeader(
          'Content-Type',
          response.headers.get('content-type') ?? 'application/octet-stream',
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', 'attachment');
        return res.status(200).send(bytes);
      }
      const listing = listingSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (relativePath(resource.rootPath, listing.dirname) !== path)
        throw new Error('FILEX_DIRECTORY_MISMATCH');
      const seen = new Set<string>();
      const entries = listing.files.map((file) => {
        const relative = relativePath(resource.rootPath, file.path);
        const parent = relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '';
        if (
          parent !== path ||
          seen.has(relative) ||
          relative.split('/').slice(-1)[0] !== file.basename
        )
          throw new Error('FILEX_ENTRY_INVALID');
        seen.add(relative);
        return {
          name: file.basename,
          path: relative,
          directory: file.type === 'dir',
          modified:
            file.last_modified === undefined ? null : new Date(file.last_modified).toISOString(),
          size: file.size ?? null,
          contentType: file.mime_type ?? null,
          unsupported: false,
        };
      });
      return res.status(200).json({
        resource: { id: resourceId, projectId: groupId, displayName: resource.displayName },
        path,
        entries,
      });
    } catch (error) {
      deps.logError('[filex] Read failed', getSafeErrorMetadata(error));
      const large = error instanceof Error && error.message === 'FILEX_RESPONSE_TOO_LARGE';
      return res.status(large ? 413 : 503).json({
        success: false,
        error_code: large ? 'FILEX_RESPONSE_TOO_LARGE' : 'FILEX_UNAVAILABLE',
      });
    } finally {
      await dispatcher?.close();
    }
  }
  return {
    tenantContext: (req: ActorRequest, res: Response, next: NextFunction): unknown => {
      if (!req.user?.tenantId)
        return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
      return deps.withTenantContext(req.user.tenantId, next);
    },
    listEntries: (req: ActorRequest, res: Response): Promise<unknown> => handle(req, res, false),
    readFile: (req: ActorRequest, res: Response): Promise<unknown> => handle(req, res, true),
  };
}
