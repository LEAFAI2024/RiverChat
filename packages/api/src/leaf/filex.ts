import { z } from 'zod';
import { Agent } from 'undici';
import { configSchema } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import { hasControlCharacters, isSafeFilexPath } from './filex/path';
import { createSSRFSafeUndiciConnect } from '~/auth/agent';
import { getSafeErrorMetadata } from '~/utils/errors';
import { resolveHostnameSSRF } from '~/auth/domain';

export type FilexActorRequest = Request & {
  user?: { _id?: { toString(): string }; tenantId?: string; role?: string; email?: string };
};
type FilexConfig = z.infer<typeof configSchema.shape.filex>;
export type FilexPrincipal = { tenantId: string; riverUserId: string; email: string };

export interface FilexDependencies {
  resolvePrincipal: (req: FilexActorRequest) => Promise<FilexPrincipal>;
  getConfig: (req: FilexActorRequest, principal?: FilexPrincipal) => Promise<FilexConfig>;
  /** Reads the authenticated actor's FileX role grant in the trusted tenant. */
  authorizeFilexRole: (
    req: FilexActorRequest,
    tenantId: string,
    riverUserId: string,
  ) => Promise<boolean>;
  /** Returns true only when this project's FileX service is enabled. */
  isFilexProjectEnabled: (
    tenantId: string,
    groupId: string,
    configured: boolean,
  ) => Promise<boolean>;
  isProjectMember: (
    req: FilexActorRequest,
    tenantId: string,
    groupId: string,
    actorId: string,
  ) => Promise<boolean>;
  logError: (message: string, metadata: ReturnType<typeof getSafeErrorMetadata>) => void;
  getOnlyOfficeFilexSaveOperation?: (input: {
    userId: string;
    tenantId?: string;
    accessScopeId: string;
    filexProjectId: string;
    filexResourceId: string;
    sessionId: string;
    currentSessionId: string;
    operationId: string;
    destinationPath: string;
    sha256: string;
    bytes: number;
  }) => Promise<{ status: 'pending' | 'complete' } | null>;
  completeOnlyOfficeFilexSaveOperation?: (input: {
    userId: string;
    tenantId?: string;
    accessScopeId: string;
    filexProjectId: string;
    filexResourceId: string;
    sessionId: string;
    operationId: string;
    destinationPath: string;
    sha256: string;
    bytes: number;
  }) => Promise<unknown>;
  fetcher?: typeof fetch;
}

const identitySchema = z.object({
  user: z.object({ email: z.string().email() }),
  realm: z.string().min(1),
  permissions: z.array(z.string()).optional(),
});
interface FilexListingEntry {
  path: string;
  basename: string;
  type: 'file' | 'dir';
  size?: number;
  last_modified?: number;
  mime_type?: string;
  encrypted?: boolean;
  unavailable?: boolean;
}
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
      encrypted: z.boolean().optional(),
      unavailable: z.boolean().optional(),
    }),
  ),
});
const filexSearchSchema = z.object({
  results: z.array(
    z.object({
      storage: z.string().min(1),
      path: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(['file', 'dir']),
    }),
  ),
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

/** Verify native provider entries before exposing any reference outside its assigned root. */
export function parseFilexListing(root: string, path: string, value: unknown): FilexListingEntry[] {
  const parsed = listingSchema.safeParse(value);
  if (!parsed.success) throw new Error('FILEX_LISTING_INVALID');
  const listing = parsed.data;
  if (filexRelativePath(root, listing.dirname) !== path)
    throw new Error('FILEX_DIRECTORY_MISMATCH');
  const seen = new Set<string>();
  return listing.files.map((file) => {
    const relative = filexRelativePath(root, file.path);
    const parent = relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '';
    if (parent !== path || seen.has(relative) || relative.split('/').slice(-1)[0] !== file.basename)
      throw new Error('FILEX_ENTRY_INVALID');
    seen.add(relative);
    return { ...file, path: relative };
  });
}

function rootParts(root: string) {
  const match = /^([^:/\\]+):\/\/(.*)$/.exec(root);
  if (!match || !isSafeFilexPath(match[2])) throw new Error('FILEX_ROOT_INVALID');
  return { storage: match[1], path: match[2].replace(/\/$/, '') };
}

export function filexScopedPath(root: string, path: string) {
  const parts = rootParts(root);
  return `${parts.storage}://${[parts.path, path].filter(Boolean).join('/')}`;
}

export function filexRelativePath(root: string, path: string): string {
  const base = filexScopedPath(root, '');
  if (path === base || path === `${base}/`) return '';
  const prefix = `${base.replace(/\/$/, '')}/`;
  if (!path.startsWith(prefix)) throw new Error('FILEX_PATH_OUTSIDE_ROOT');
  const relative = path.slice(prefix.length).replace(/\/$/, '');
  if (!relative || !isSafeFilexPath(relative)) throw new Error('FILEX_PATH_INVALID');
  return relative;
}

export async function readFilexBytes(
  response: globalThis.Response,
  limit: number,
): Promise<Buffer> {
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

export class FilexAccessError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
    this.name = 'FilexAccessError';
  }
}

export function canOpenOnlyOfficeFilex(input: {
  isProjectMember: boolean;
  isProjectEnabled: boolean;
  hasRole: boolean;
}): boolean {
  return input.isProjectMember && input.isProjectEnabled && input.hasRole;
}

export interface FilexSession {
  resource: FilexConfig['resources'][number];
  config: FilexConfig;
  permissions?: string[];
  userId: string;
  tenantId: string;
  request: (
    endpoint: string,
    params?: Record<string, string>,
    upload?: {
      method: 'GET' | 'POST';
      body?: BodyInit;
      contentType?: string;
      signal?: AbortSignal;
    },
  ) => Promise<globalThis.Response>;
  revalidate: () => Promise<void>;
}

export type FilexAccess = <T>(
  req: FilexActorRequest,
  groupId: string,
  run: (session: FilexSession) => Promise<T>,
  expectedResourceId?: string,
) => Promise<T>;

type FilexResource = FilexConfig['resources'][number];
type AuthorizedFilexProject = {
  config: FilexConfig;
  resource: FilexResource;
  principal: FilexPrincipal;
};

export function findFilexResource(
  config: FilexConfig,
  tenantId: string,
  groupId: string,
): FilexResource | undefined {
  const matches = config.resources.filter(
    (resource) => resource.tenantId === tenantId && resource.groupId === groupId,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Resolve project authority without changing the authenticated user's native scope. */
export async function authorizeFilexProject(
  deps: FilexDependencies,
  req: FilexActorRequest,
  groupId: string,
  expectedResourceId?: string,
): Promise<AuthorizedFilexProject> {
  if (!/^[1-9]\d{0,15}$/.test(groupId)) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
  if (!req.user?._id) throw new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401);
  const principal = await deps.resolvePrincipal(req);
  const { tenantId, riverUserId } = principal;
  const config = await deps.getConfig(req, principal);
  const resources = config.resources.filter(
    (resource) => resource.tenantId === tenantId && resource.groupId === groupId,
  );
  if (!(await deps.isFilexProjectEnabled(tenantId, groupId, resources.length > 0)))
    throw new FilexAccessError('FILEX_PROJECT_SERVICE_DISABLED', 403);
  if (!(await deps.authorizeFilexRole(req, tenantId, riverUserId)))
    throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
  if (!(await deps.isProjectMember(req, tenantId, groupId, riverUserId)))
    throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
  if (!resources.length) throw new FilexAccessError('FILEX_RESOURCE_UNASSIGNED', 404);
  if (resources.length > 1) throw new FilexAccessError('FILEX_PROJECT_CONFIGURATION_INVALID', 503);
  if (!principal.email || hasControlCharacters(principal.email) || !principal.email.includes('@'))
    throw new FilexAccessError('FILEX_IDENTITY_UNASSIGNED', 403);
  const resource = resources[0];
  const currentResourceId = `${resource.id}:${resource.revision}`;
  if (expectedResourceId && expectedResourceId !== currentResourceId) {
    const expectedId = expectedResourceId.slice(0, expectedResourceId.lastIndexOf(':'));
    if (expectedId === resource.id) throw new FilexAccessError('FILEX_RESOURCE_CHANGED', 409);
    throw new FilexAccessError('FILEX_RESOURCE_UNASSIGNED', 404);
  }
  return { config, resource, principal };
}

export function createFilexAccess(
  deps: FilexDependencies,
  purpose: 'read' | 'upload' = 'read',
): FilexAccess {
  return async function withFilexAccess<T>(
    req: FilexActorRequest,
    groupId: string,
    run: (session: FilexSession) => Promise<T>,
    expectedResourceId?: string,
  ): Promise<T> {
    if (!/^[1-9]\d{0,15}$/.test(groupId)) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
    if (!req.user?._id) throw new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401);
    let dispatcher: Agent | undefined;
    let stage = 'project authorization';
    try {
      const { config, resource, principal } = await authorizeFilexProject(
        deps,
        req,
        groupId,
        expectedResourceId,
      );
      if (expectedResourceId && expectedResourceId !== `${resource.id}:${resource.revision}`)
        throw new FilexAccessError('FILEX_RESOURCE_CHANGED', 409);
      rootParts(resource.rootPath);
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
      const request: FilexSession['request'] = async (endpoint, params, upload) => {
        if (upload && upload.method !== 'GET' && purpose !== 'upload')
          throw new FilexAccessError('FILEX_OPERATION_NOT_ALLOWED', 403);
        if (upload) await revalidate();
        const url = new URL(`${base.pathname.replace(/\/$/, '')}${endpoint}`, base.origin);
        for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
        return (deps.fetcher ?? fetch)(url, {
          method: upload?.method ?? 'GET',
          body: upload?.body,
          redirect: 'error',
          signal: upload?.signal
            ? AbortSignal.any([upload.signal, AbortSignal.timeout(config.requestTimeoutMs)])
            : AbortSignal.timeout(config.requestTimeoutMs),
          headers: {
            'X-Auth-User': principal.riverUserId,
            [config.proxyAuthEmailHeader]: principal.email.trim().toLowerCase(),
            'X-Filex-Root': resource.rootPath,
            ...(upload?.contentType ? { 'Content-Type': upload.contentType } : {}),
          },
          dispatcher,
        } as RequestInit & { dispatcher: Agent });
      };
      stage = 'provider identity';
      const identityResponse = await request('/api/auth/me');
      if (!identityResponse.ok) {
        await identityResponse.body?.cancel();
        throw Object.assign(new Error('FILEX_IDENTITY_FAILED'), {
          status: identityResponse.status,
        });
      }
      const identity = identitySchema.parse(
        JSON.parse(
          (await readFilexBytes(identityResponse, config.maxDirectoryResponseBytes)).toString(
            'utf8',
          ),
        ),
      );
      if (
        identity.realm !== resource.realm ||
        identity.user.email.trim().toLowerCase() !== principal.email.trim().toLowerCase()
      )
        throw new Error('FILEX_REALM_MISMATCH');

      const revalidate = async (): Promise<void> => {
        const latest = await authorizeFilexProject(deps, req, groupId, expectedResourceId);
        if (
          latest.principal.riverUserId !== principal.riverUserId ||
          latest.principal.email.trim().toLowerCase() !== principal.email.trim().toLowerCase() ||
          JSON.stringify(latest.resource) !== JSON.stringify(resource) ||
          latest.config.proxyAuthEmailHeader !== config.proxyAuthEmailHeader
        )
          throw new FilexAccessError('FILEX_RESOURCE_CHANGED', 409);
      };
      stage = 'provider operation';
      const userId = req.user._id?.toString();
      if (!userId) throw new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401);
      const value = await run({
        resource,
        config,
        permissions: identity.permissions,
        userId,
        tenantId: resource.tenantId,
        request,
        revalidate,
      });
      stage = 'authorization recheck';
      await revalidate();
      return value;
    } catch (error) {
      if (!(error instanceof FilexAccessError))
        deps.logError(`[filex] Access failed during ${stage}`, getSafeErrorMetadata(error));
      throw error;
    } finally {
      await dispatcher?.close();
    }
  };
}

/**
 * Provision or recognize a FileX login identity for each project the caller may enter.
 * This deliberately performs only FileX's authenticated identity request; it never
 * writes FileX groups, folder permissions, or document ACLs.
 */
export function createFilexIdentitySynchronizer(
  deps: FilexDependencies,
): (req: FilexActorRequest, projectIds: readonly string[]) => Promise<void> {
  const access = createFilexAccess(deps);
  return async (req, projectIds) => {
    const projects = [...new Set(projectIds)];
    const outcomes = await Promise.allSettled(
      projects.map(async (groupId) => {
        await access(req, groupId, async () => undefined);
      }),
    );
    const failed = outcomes.find((outcome) => outcome.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  };
}

export function createFilexHandlers(deps: FilexDependencies) {
  const access = createFilexAccess(deps);

  async function search(req: FilexActorRequest, res: Response): Promise<unknown> {
    res.setHeader('Cache-Control', 'no-store');
    const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    const query = typeof req.query.query === 'string' ? req.query.query.trim() : '';
    const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
    if (
      !/^[1-9]\d{0,15}$/.test(groupId) ||
      !resourceId ||
      !isSafeFilexPath(path) ||
      !query ||
      query.length > 256 ||
      hasControlCharacters(query)
    ) {
      return res.status(400).json({ success: false, error_code: 'FILEX_INVALID_REQUEST' });
    }
    if (!req.user?._id)
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    try {
      const page = await access(
        req,
        groupId,
        async ({ resource, config, request }) => {
          const response = await request('/api/files/search', {
            q: query,
            scope: 'name',
            under: filexScopedPath(resource.rootPath, path),
          });
          if (!response.ok) {
            await response.body?.cancel();
            throw new FilexAccessError('FILEX_SEARCH_FAILED', response.status === 403 ? 403 : 502);
          }
          const parsed = filexSearchSchema.safeParse(
            JSON.parse(
              (await readFilexBytes(response, config.maxDirectoryResponseBytes)).toString('utf8'),
            ),
          );
          if (!parsed.success || parsed.data.total < parsed.data.results.length)
            throw new FilexAccessError('FILEX_SEARCH_RESPONSE_INVALID', 502);

          const seen = new Set<string>();
          const candidates = parsed.data.results.map((hit) => {
            if (!isSafeFilexPath(hit.path, true))
              throw new FilexAccessError('FILEX_SEARCH_RESPONSE_INVALID', 502);
            const relative = filexRelativePath(
              resource.rootPath,
              `${hit.storage}://${hit.path.slice(1)}`,
            );
            if (
              !relative ||
              (path && !relative.startsWith(`${path}/`)) ||
              relative.split('/').at(-1) !== hit.name ||
              seen.has(relative)
            ) {
              throw new FilexAccessError('FILEX_SEARCH_RESPONSE_INVALID', 502);
            }
            seen.add(relative);
            return {
              path: relative,
              name: hit.name,
              directory: hit.type === 'dir',
              parent: relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '',
            };
          });

          // Search indexes can retain stale or newly inaccessible paths. Verify each
          // result against the same authorized directory listing before returning it.
          const selected = candidates.slice(0, 100);
          const parents = [...new Set(selected.map((item) => item.parent))];
          const verified = new Map<string, ReturnType<typeof parseFilexListing>[number]>();
          for (let start = 0; start < parents.length; start += 5) {
            const outcomes = await Promise.allSettled(
              parents.slice(start, start + 5).map(async (parent) => {
                const listingResponse = await request('/api/files/manager', {
                  action: 'index',
                  path: filexScopedPath(resource.rootPath, parent),
                });
                if (!listingResponse.ok) {
                  await listingResponse.body?.cancel();
                  throw new FilexAccessError(
                    'FILEX_SEARCH_VERIFY_FAILED',
                    listingResponse.status === 403 ? 403 : 502,
                  );
                }
                const listing = parseFilexListing(
                  resource.rootPath,
                  parent,
                  JSON.parse(
                    (
                      await readFilexBytes(listingResponse, config.maxDirectoryResponseBytes)
                    ).toString('utf8'),
                  ),
                );
                const wanted = new Set(
                  selected.filter((item) => item.parent === parent).map((item) => item.path),
                );
                for (const item of listing) {
                  if (wanted.has(item.path)) verified.set(item.path, item);
                }
              }),
            );
            const failed = outcomes.find((outcome) => outcome.status === 'rejected');
            if (failed?.status === 'rejected') throw failed.reason;
          }
          const entries = selected.map((candidate) => {
            const item = verified.get(candidate.path);
            if (!item || (item.type === 'dir') !== candidate.directory)
              throw new FilexAccessError('FILEX_SEARCH_ENTRY_UNAVAILABLE', 409);
            return {
              name: item.basename,
              path: item.path,
              directory: item.type === 'dir',
              modified:
                item.last_modified === undefined
                  ? null
                  : new Date(item.last_modified).toISOString(),
              size: item.size ?? null,
              contentType: item.mime_type ?? null,
              unsupported: false,
            };
          });
          return {
            resource: {
              id: `${resource.id}:${resource.revision}`,
              projectId: groupId,
              displayName: resource.displayName,
            },
            path,
            entries,
            total: parsed.data.total,
            truncated: parsed.data.truncated || entries.length < parsed.data.total,
          };
        },
        resourceId,
      );
      return res.status(200).json(page);
    } catch (error) {
      deps.logError('[filex] Search failed', getSafeErrorMetadata(error));
      if (error instanceof FilexAccessError)
        return res.status(error.status).json({ success: false, error_code: error.code });
      const large = error instanceof Error && error.message === 'FILEX_RESPONSE_TOO_LARGE';
      return res.status(large ? 413 : 503).json({
        success: false,
        error_code: large ? 'FILEX_RESPONSE_TOO_LARGE' : 'FILEX_UNAVAILABLE',
      });
    }
  }

  async function handle(req: FilexActorRequest, res: Response, content: boolean) {
    res.setHeader('Cache-Control', 'no-store');
    const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    if (!/^[1-9]\d{0,15}$/.test(groupId) || !isSafeFilexPath(path) || (content && !path))
      return res.status(400).json({ success: false, error_code: 'FILEX_INVALID_REQUEST' });
    if (!req.user?._id)
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    try {
      const result = await access(
        req,
        groupId,
        async ({ resource, config, request }) => {
          const resourceId = `${resource.id}:${resource.revision}`;
          if (content && req.query.resourceId !== resourceId)
            throw new FilexAccessError('FILEX_RESOURCE_CHANGED', 409);
          const response = await request('/api/files/manager', {
            action: content ? 'preview' : 'index',
            path: filexScopedPath(resource.rootPath, path),
          });
          if (!response.ok) {
            await response.body?.cancel();
            throw new FilexAccessError('FILEX_READ_FAILED', response.status === 403 ? 403 : 502);
          }
          const bytes = await readFilexBytes(
            response,
            content ? config.maxFileBytes : config.maxDirectoryResponseBytes,
          );

          if (content) return { content: bytes, contentType: response.headers.get('content-type') };
          const entries = parseFilexListing(
            resource.rootPath,
            path,
            JSON.parse(bytes.toString('utf8')),
          ).map((file) => {
            return {
              name: file.basename,
              path: file.path,
              directory: file.type === 'dir',
              modified:
                file.last_modified === undefined
                  ? null
                  : new Date(file.last_modified).toISOString(),
              size: file.size ?? null,
              contentType: file.mime_type ?? null,
              unsupported: false,
            };
          });
          return {
            page: {
              resource: { id: resourceId, projectId: groupId, displayName: resource.displayName },
              path,
              entries,
            },
          };
        },
        typeof req.query.resourceId === 'string' ? req.query.resourceId : undefined,
      );
      if ('content' in result) {
        res.setHeader('Content-Type', result.contentType ?? 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', 'attachment');
        return res.status(200).send(result.content);
      }
      return res.status(200).json(result.page);
    } catch (error) {
      deps.logError('[filex] Read failed', getSafeErrorMetadata(error));
      if (error instanceof FilexAccessError)
        return res.status(error.status).json({ success: false, error_code: error.code });
      const large = error instanceof Error && error.message === 'FILEX_RESPONSE_TOO_LARGE';
      return res.status(large ? 413 : 503).json({
        success: false,
        error_code: large ? 'FILEX_RESPONSE_TOO_LARGE' : 'FILEX_UNAVAILABLE',
      });
    }
  }
  return {
    listEntries: (req: FilexActorRequest, res: Response): Promise<unknown> =>
      handle(req, res, false),
    searchEntries: (req: FilexActorRequest, res: Response): Promise<unknown> => search(req, res),
    readFile: (req: FilexActorRequest, res: Response): Promise<unknown> => handle(req, res, true),
  };
}
