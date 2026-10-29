import { Agent } from 'undici';
import { DOMParser } from '@xmldom/xmldom';
import { configSchema, Permissions, PermissionTypes } from 'librechat-data-provider';
import type { NextcloudFileResourceRecord } from '@librechat/data-schemas';
import type { NextFunction, Request, Response } from 'express';
import { hasControlCharacters, isSafeNextcloudPath } from './nextcloudFilesPath';
import { createSSRFSafeUndiciConnect } from '~/auth/agent';
import { getSafeErrorMetadata } from '~/utils/errors';
import { FoundationError } from './foundation/types';
import { resolveHostnameSSRF } from '~/auth/domain';

const projectIdPattern = /^[1-9]\d{0,15}$/;
type NextcloudFilesConfig = {
  requestTimeoutMs: number;
  maxDirectoryResponseBytes: number;
  maxFileBytes: number;
  allowedAddresses?: string[];
};

export function resolveNextcloudFilesConfig(appConfig: {
  config?: { nextcloudFiles?: unknown };
}): NextcloudFilesConfig {
  return configSchema.shape.nextcloudFiles.parse(appConfig.config?.nextcloudFiles);
}

type RequestWithUser = Request & {
  user?: { _id?: { toString(): string }; tenantId?: string; role?: string };
};
type Role = {
  permissions?: Partial<Record<PermissionTypes, Partial<Record<Permissions, boolean>>>>;
} | null;
type FilesResource = Pick<
  NextcloudFileResourceRecord,
  'id' | 'projectId' | 'serverUrl' | 'displayName' | 'username' | 'rootPath' | 'revision'
> & {
  encryptedAppPassword: string;
};
type DavEntry = {
  name: string;
  path: string;
  directory: boolean;
  modified: string | null;
  size: number | null;
  contentType: string | null;
  unsupported: boolean;
};
type NextcloudFilesHandlers = {
  noStore: (req: Request, res: Response, next: NextFunction) => void;
  tenantContext: (req: RequestWithUser, res: Response, next: NextFunction) => unknown;
  checkReadAccess: (req: RequestWithUser, res: Response, next: NextFunction) => Promise<unknown>;
  listEntries: (req: RequestWithUser, res: Response) => Promise<unknown>;
  readFile: (req: RequestWithUser, res: Response) => Promise<unknown>;
};

export interface NextcloudFilesDeps {
  withTenantContext: (tenantId: string, next: NextFunction) => unknown;
  getRoleByName: (roleName: string) => Promise<Role>;
  findNextcloudFileResourceForProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<FilesResource | null>;
  getConfig: () => Promise<NextcloudFilesConfig>;
  decryptSecret: (ciphertext: string) => string;
  isProjectMember: (
    req: RequestWithUser,
    tenantId: string,
    projectId: string,
    riverUserId: string,
  ) => Promise<boolean>;
  fetcher?: typeof fetch;
  logError: (message: string, metadata?: ReturnType<typeof getSafeErrorMetadata>) => void;
}

function validRelativePath(value: string): boolean {
  return isSafeNextcloudPath(value);
}

function validRootPath(value: string): boolean {
  return isSafeNextcloudPath(value, true);
}

function davChildren(parent: Element, name: string): Element[] {
  return Array.from(parent.childNodes).filter(
    (node): node is Element =>
      node.nodeType === 1 &&
      (node as Element).namespaceURI === 'DAV:' &&
      (node as Element).localName === name,
  );
}

function davText(parent: Element, name: string): string | null {
  return davChildren(parent, name)[0]?.textContent?.trim() || null;
}

function isSuccessfulStatus(value: string | null): boolean {
  return value != null && /^HTTP\/\d(?:\.\d)?\s+2\d\d(?:\s|$)/i.test(value);
}

function parseDavEntries(xml: string, requestUrl: URL, davRoot: URL): DavEntry[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('NEXTCLOUD_FILES_INVALID_DAV');
  function fail(): never {
    throw new Error('NEXTCLOUD_FILES_INVALID_DAV');
  }
  const document = new DOMParser({
    errorHandler: { warning: fail, error: fail, fatalError: fail },
  }).parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (!root || root.namespaceURI !== 'DAV:' || root.localName !== 'multistatus') fail();
  const entries: DavEntry[] = [];
  const paths = new Set<string>();
  const canonicalPath = (path: string) =>
    path.split('/').map((segment) => encodeURIComponent(decodeURIComponent(segment))).join('/');
  const rootPath = `${canonicalPath(davRoot.pathname).replace(/\/+$/, '')}/`;
  const requestPath = `${canonicalPath(requestUrl.pathname).replace(/\/+$/, '')}/`;
  let foundDirectory = false;
  const responses = davChildren(root, 'response');
  if (responses.length === 0) fail();
  for (const response of responses) {
    if (davChildren(response, 'href').length !== 1) fail();
    const href = davText(response, 'href');
    if (!href) fail();
    const responseStatuses = davChildren(response, 'status');
    if (responseStatuses.length > 1) fail();
    const responseStatus = davText(response, 'status');
    if (responseStatuses.length && !isSuccessfulStatus(responseStatus)) fail();
    const properties: Element[] = [];
    for (const propstat of davChildren(response, 'propstat')) {
      const statuses = davChildren(propstat, 'status');
      const props = davChildren(propstat, 'prop');
      const status = davText(propstat, 'status');
      if (
        statuses.length !== 1 ||
        props.length !== 1 ||
        !status ||
        !/^HTTP\/\d(?:\.\d)?\s+\d{3}(?:\s|$)/i.test(status)
      )
        fail();
      if (isSuccessfulStatus(status)) properties.push(props[0]);
    }
    const resourceTypes = properties.flatMap((prop) => davChildren(prop, 'resourcetype'));
    if (resourceTypes.length !== 1) fail();
    const entryUrl = new URL(href, requestUrl);
    if (entryUrl.origin !== requestUrl.origin) fail();
    const canonicalEntry = canonicalPath(entryUrl.pathname);
    const entryPath = `${canonicalEntry.replace(/\/+$/, '')}/`;
    if (entryPath === requestPath) {
      if (foundDirectory) fail();
      if (
        !properties.some((prop) =>
          davChildren(prop, 'resourcetype').some(
            (type) => davChildren(type, 'collection').length > 0,
          ),
        )
      )
        fail();
      foundDirectory = true;
      continue;
    }
    if (!canonicalEntry.startsWith(requestPath) || !canonicalEntry.startsWith(rootPath))
      fail();
    if (canonicalEntry.slice(requestPath.length).replace(/\/+$/, '').includes('/')) fail();
    const relativeEncoded = canonicalEntry.slice(rootPath.length).replace(/^\/+|\/+$/g, '');
    if (!relativeEncoded) continue;
    const segments = relativeEncoded.split('/').map(decodeURIComponent);
    if (
      segments.some(
        (segment) =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          /[\\/]/.test(segment) ||
          hasControlCharacters(segment),
      )
    )
      fail();
    const relativePath = segments.join('/');
    const unsupported = !validRelativePath(relativePath);
    if (paths.has(relativePath)) fail();
    paths.add(relativePath);
    const getProperty = (name: string) =>
      properties.map((prop) => davText(prop, name)).find(Boolean) ?? null;
    const name = getProperty('displayname') || segments[segments.length - 1] || '';
    const length = getProperty('getcontentlength');
    entries.push({
      name,
      path: relativePath,
      directory: properties.some((prop) =>
        davChildren(prop, 'resourcetype').some(
          (type) => davChildren(type, 'collection').length > 0,
        ),
      ),
      modified: getProperty('getlastmodified'),
      size: length && /^\d+$/.test(length) ? Number(length) : null,
      contentType: getProperty('getcontenttype'),
      unsupported,
    });
  }
  if (!foundDirectory) fail();
  return entries.sort(
    (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
  );
}

async function readBoundedText(response: globalThis.Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('NEXTCLOUD_FILES_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

async function readBoundedBytes(response: globalThis.Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('NEXTCLOUD_FILES_FILE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

const inlineContentTypes = new Set([
  'application/pdf',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
]);

function getDavUrl(base: URL, username: string, rootPath: string, relativePath: string): URL {
  const user = encodeURIComponent(username);
  const root = rootPath.split('/').filter(Boolean).map(encodeURIComponent);
  const relative = relativePath ? relativePath.split('/').map(encodeURIComponent) : [];
  const path = ['remote.php', 'dav', 'files', user, ...root, ...relative].join('/');
  const basePath = base.pathname.replace(/\/+$/, '');
  return new URL(`${basePath}/${path}/`, base.origin);
}

export function createNextcloudFilesHandlers(deps: NextcloudFilesDeps): NextcloudFilesHandlers {
  function noStore(_req: Request, res: Response, next: NextFunction) {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }

  function tenantContext(req: RequestWithUser, res: Response, next: NextFunction) {
    const tenantId = req.user?.tenantId;
    if (typeof tenantId !== 'string' || !tenantId.trim())
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    return deps.withTenantContext(tenantId, next);
  }

  async function checkReadAccess(req: RequestWithUser, res: Response, next: NextFunction) {
    const roleName = req.user?.role;
    if (!roleName)
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    try {
      const role = await deps.getRoleByName(roleName);
      const permission = role?.permissions?.[PermissionTypes.NEXTCLOUD_FILES];
      if (permission?.[Permissions.USE] === true && permission[Permissions.READ] === true)
        return next();
      return res.status(403).json({ success: false, error_code: 'NEXTCLOUD_FILES_ACCESS_DENIED' });
    } catch (error) {
      deps.logError('[nextcloudFiles] Role lookup failed', getSafeErrorMetadata(error));
      return res
        .status(500)
        .json({ success: false, error_code: 'NEXTCLOUD_FILES_ROLE_LOOKUP_FAILED' });
    }
  }

  async function checkProjectMembership(
    req: RequestWithUser,
    res: Response,
    tenantId: string,
    projectId: string,
    actorId: string,
  ): Promise<boolean> {
    try {
      if (await deps.isProjectMember(req, tenantId, projectId, actorId)) return true;
      res.status(403).json({ success: false, error_code: 'NEXTCLOUD_FILES_PROJECT_ACCESS_DENIED' });
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
        res.status(401).json({ success: false, error_code: 'LEAF_SESSION_REQUIRED' });
      } else if (
        error instanceof FoundationError &&
        ['LEAF_PROJECT_DIRECTORY_UNAVAILABLE', 'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED'].includes(
          error.code,
        )
      ) {
        res.status(503).json({ success: false, error_code: error.code });
      } else {
        deps.logError(
          '[nextcloudFiles] Project membership validation failed',
          getSafeErrorMetadata(error),
        );
        res.status(503).json({ success: false, error_code: 'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED' });
      }
    }
    return false;
  }

  async function listEntries(req: RequestWithUser, res: Response) {
    const tenantId = req.user?.tenantId;
    const actorId = req.user?._id?.toString();
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    if (!tenantId || !actorId)
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    if (!projectIdPattern.test(projectId))
      return res
        .status(400)
        .json({ success: false, error_code: 'NEXTCLOUD_FILES_PROJECT_REQUIRED' });
    if (!validRelativePath(path))
      return res.status(400).json({ success: false, error_code: 'NEXTCLOUD_FILES_PATH_INVALID' });
    try {
      if (!(await checkProjectMembership(req, res, tenantId, projectId, actorId))) return;
      const [resource, config] = await Promise.all([
        deps.findNextcloudFileResourceForProject(tenantId, projectId),
        deps.getConfig(),
      ]);
      if (!resource)
        return res
          .status(404)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_UNASSIGNED' });
      if (
        !validRootPath(resource.rootPath) ||
        !resource.username ||
        resource.username.includes(':') ||
        hasControlCharacters(resource.username)
      )
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_INVALID' });
      const base = new URL(resource.serverUrl);
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash)
        return res.status(503).json({ success: false, error_code: 'NEXTCLOUD_FILES_URL_INVALID' });
      const port = base.port || '443';
      if (await resolveHostnameSSRF(base.hostname, config.allowedAddresses, port))
        return res.status(503).json({ success: false, error_code: 'NEXTCLOUD_FILES_URL_INVALID' });
      const davUrl = getDavUrl(base, resource.username, resource.rootPath, path);
      const davRoot = getDavUrl(base, resource.username, resource.rootPath, '');
      const password = deps.decryptSecret(resource.encryptedAppPassword);
      const dispatcher = new Agent({
        connect: createSSRFSafeUndiciConnect(config.allowedAddresses, port),
      });
      let body: string;
      try {
        const response = await (deps.fetcher ?? fetch)(davUrl, {
          method: 'PROPFIND',
          redirect: 'error',
          signal: AbortSignal.timeout(config.requestTimeoutMs),
          headers: {
            Authorization: `Basic ${Buffer.from(`${resource.username}:${password}`).toString('base64')}`,
            Depth: '1',
            'Content-Type': 'application/xml; charset=utf-8',
            'User-Agent': 'RiverChat-Nextcloud-Files/1.0',
          },
          body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:getcontentlength/><d:getlastmodified/><d:getcontenttype/><d:resourcetype/></d:prop></d:propfind>',
          dispatcher,
        } as RequestInit & { dispatcher: Agent });
        if (response.status !== 207) {
          await response.body?.cancel().catch(() => undefined);
          let errorCode = 'NEXTCLOUD_FILES_PROVIDER_FAILED';
          if (response.status === 401) errorCode = 'NEXTCLOUD_FILES_CREDENTIAL_INVALID';
          else if (response.status === 403) errorCode = 'NEXTCLOUD_FILES_PROVIDER_ACCESS_DENIED';
          return res.status(502).json({ success: false, error_code: errorCode });
        }
        body = await readBoundedText(response, config.maxDirectoryResponseBytes);
      } finally {
        await dispatcher.close();
      }
      const entries = parseDavEntries(body, davUrl, davRoot);
      let roleAllowed = false;
      await checkReadAccess(req, res, () => {
        roleAllowed = true;
      });
      if (!roleAllowed) return;
      if (!(await checkProjectMembership(req, res, tenantId, projectId, actorId))) return;
      const latest = await deps.findNextcloudFileResourceForProject(tenantId, projectId);
      if (!latest || latest.id !== resource.id || latest.revision !== resource.revision)
        return res
          .status(409)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_CHANGED' });
      return res.status(200).json({
        resource: {
          id: resource.id,
          projectId: resource.projectId,
          displayName: resource.displayName,
        },
        path,
        entries,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'NEXTCLOUD_FILES_RESPONSE_TOO_LARGE') {
        return res
          .status(502)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESPONSE_TOO_LARGE' });
      }
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID')
        return res.status(401).json({ success: false, error_code: 'LEAF_SESSION_REQUIRED' });
      if (
        error instanceof FoundationError &&
        ['LEAF_PROJECT_DIRECTORY_UNAVAILABLE', 'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED'].includes(
          error.code,
        )
      )
        return res.status(503).json({ success: false, error_code: error.code });
      deps.logError('[nextcloudFiles] File listing failed', getSafeErrorMetadata(error));
      return res
        .status(502)
        .json({ success: false, error_code: 'NEXTCLOUD_FILES_PROVIDER_FAILED' });
    }
  }

  async function readFile(req: RequestWithUser, res: Response) {
    const tenantId = req.user?.tenantId;
    const actorId = req.user?._id?.toString();
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
    if (!tenantId || !actorId)
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    if (!projectIdPattern.test(projectId))
      return res
        .status(400)
        .json({ success: false, error_code: 'NEXTCLOUD_FILES_PROJECT_REQUIRED' });
    if (!validRelativePath(path) || !path)
      return res.status(400).json({ success: false, error_code: 'NEXTCLOUD_FILES_PATH_INVALID' });
    if (!resourceId || resourceId.length > 128 || hasControlCharacters(resourceId))
      return res
        .status(400)
        .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_REQUIRED' });
    try {
      if (!(await checkProjectMembership(req, res, tenantId, projectId, actorId))) return;
      const [resource, config] = await Promise.all([
        deps.findNextcloudFileResourceForProject(tenantId, projectId),
        deps.getConfig(),
      ]);
      if (!resource)
        return res
          .status(404)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_UNASSIGNED' });
      if (resource.id !== resourceId)
        return res
          .status(409)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_CHANGED' });
      if (
        !validRootPath(resource.rootPath) ||
        !resource.username ||
        resource.username.includes(':') ||
        hasControlCharacters(resource.username)
      )
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_INVALID' });
      const base = new URL(resource.serverUrl);
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash)
        return res.status(503).json({ success: false, error_code: 'NEXTCLOUD_FILES_URL_INVALID' });
      const port = base.port || '443';
      if (await resolveHostnameSSRF(base.hostname, config.allowedAddresses, port))
        return res.status(503).json({ success: false, error_code: 'NEXTCLOUD_FILES_URL_INVALID' });
      const fileUrl = getDavUrl(base, resource.username, resource.rootPath, path);
      fileUrl.pathname = fileUrl.pathname.replace(/\/+$/, '');
      const dispatcher = new Agent({
        connect: createSSRFSafeUndiciConnect(config.allowedAddresses, port),
      });
      let response: globalThis.Response;
      try {
        response = await (deps.fetcher ?? fetch)(fileUrl, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(config.requestTimeoutMs),
          headers: {
            Authorization: `Basic ${Buffer.from(`${resource.username}:${deps.decryptSecret(resource.encryptedAppPassword)}`).toString('base64')}`,
            'User-Agent': 'RiverChat-Nextcloud-Files/1.0',
          },
          dispatcher,
        } as RequestInit & { dispatcher: Agent });
      } catch (error) {
        await dispatcher.close();
        throw error;
      }
      let bytes: Buffer;
      try {
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          let errorCode = 'NEXTCLOUD_FILES_PROVIDER_FAILED';
          if (response.status === 401) errorCode = 'NEXTCLOUD_FILES_CREDENTIAL_INVALID';
          else if (response.status === 403) errorCode = 'NEXTCLOUD_FILES_PROVIDER_ACCESS_DENIED';
          return res.status(502).json({ success: false, error_code: errorCode });
        }
        const declaredLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength > config.maxFileBytes) {
          await response.body?.cancel().catch(() => undefined);
          return res
            .status(413)
            .json({ success: false, error_code: 'NEXTCLOUD_FILES_FILE_TOO_LARGE' });
        }
        bytes = await readBoundedBytes(response, config.maxFileBytes);
      } finally {
        await dispatcher.close();
      }
      const contentType = (response.headers.get('content-type') ?? '')
        .split(';', 1)[0]
        .trim()
        .toLowerCase();
      let roleAllowed = false;
      await checkReadAccess(req, res, () => {
        roleAllowed = true;
      });
      if (!roleAllowed) return;
      if (!(await checkProjectMembership(req, res, tenantId, projectId, actorId))) return;
      const latest = await deps.findNextcloudFileResourceForProject(tenantId, projectId);
      if (!latest || latest.id !== resource.id || latest.revision !== resource.revision)
        return res
          .status(409)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_RESOURCE_CHANGED' });
      const inline = inlineContentTypes.has(contentType);
      const filename = path.split('/').pop() ?? 'file';
      res.setHeader('Content-Type', inline ? contentType : 'application/octet-stream');
      const encodedFilename = encodeURIComponent(filename).replace(
        /[!'()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodedFilename}`,
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(bytes);
    } catch (error) {
      if (error instanceof Error && error.message === 'NEXTCLOUD_FILES_FILE_TOO_LARGE')
        return res
          .status(413)
          .json({ success: false, error_code: 'NEXTCLOUD_FILES_FILE_TOO_LARGE' });
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID')
        return res.status(401).json({ success: false, error_code: 'LEAF_SESSION_REQUIRED' });
      if (
        error instanceof FoundationError &&
        ['LEAF_PROJECT_DIRECTORY_UNAVAILABLE', 'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED'].includes(
          error.code,
        )
      )
        return res.status(503).json({ success: false, error_code: error.code });
      deps.logError('[nextcloudFiles] File read failed', getSafeErrorMetadata(error));
      return res
        .status(502)
        .json({ success: false, error_code: 'NEXTCLOUD_FILES_PROVIDER_FAILED' });
    }
  }

  return { noStore, tenantContext, checkReadAccess, listEntries, readFile };
}
