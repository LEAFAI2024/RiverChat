import { z } from 'zod';
import { raw } from 'express';
import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { FilexDependencies, FilexActorRequest, FilexSession } from '../filex';
import { createFilexAccess, FilexAccessError, filexRelativePath, readFilexBytes } from '../filex';
import { getSafeErrorMetadata } from '~/utils/errors';
import { isSafeFilexPath } from './path';

const listingSchema = z.object({
  dirname: z.string(),
  files: z.array(z.object({ path: z.string(), type: z.enum(['file', 'dir']).optional() })),
});

function safeRelativePath(value: string): boolean {
  return Boolean(value) && isSafeFilexPath(value) && value.split('/').every(Boolean);
}

async function readListing(session: FilexSession, path: string, signal: AbortSignal) {
  const response = await session.request(
    '/api/files/manager',
    { action: 'index', path },
    {
      method: 'GET',
      signal,
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
  }
  const listing = listingSchema.parse(
    JSON.parse(
      (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString('utf8'),
    ),
  );
  filexRelativePath(session.resource.rootPath, listing.dirname);
  for (const entry of listing.files) filexRelativePath(session.resource.rootPath, entry.path);
  return listing;
}

async function ensureDirectories(
  session: FilexSession,
  directoryPath: string,
  signal: AbortSignal,
): Promise<void> {
  const segments = directoryPath ? directoryPath.split('/') : [];
  let parent = session.resource.rootPath.replace(/\/$/, '');
  for (const segment of segments) {
    const listing = await readListing(session, parent, signal);
    const childPath = `${parent}/${segment}`;
    const existing = listing.files.find((entry) => entry.path === childPath);
    if (existing) {
      if (existing.type !== 'dir') throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 409);
      parent = childPath;
      continue;
    }

    const allowed = await session.request(
      '/api/files/manager',
      { action: 'allowed' },
      {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ permissions: ['files.create'], items: [{ path: parent }] }),
        signal,
      },
    );
    if (!allowed.ok) {
      await allowed.body?.cancel();
      throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
    }
    const permission = z
      .object({ allowed: z.array(z.array(z.string())).length(1) })
      .parse(
        JSON.parse(
          (await readFilexBytes(allowed, session.config.maxDirectoryResponseBytes)).toString(
            'utf8',
          ),
        ),
      );
    if (!permission.allowed[0].includes('files.create'))
      throw new FilexAccessError('FILEX_UPLOAD_DENIED', 403);

    const created = await session.request(
      '/api/files/manager',
      { action: 'newfolder' },
      {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ path: parent, name: segment }),
        signal,
      },
    );
    if (created.status !== 200) {
      await created.body?.cancel();
      throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
    }
    const createdListing = listingSchema.parse(
      JSON.parse(
        (await readFilexBytes(created, session.config.maxDirectoryResponseBytes)).toString('utf8'),
      ),
    );
    filexRelativePath(session.resource.rootPath, createdListing.dirname);
    for (const entry of createdListing.files)
      filexRelativePath(session.resource.rootPath, entry.path);
    if (
      createdListing.dirname.replace(/\/$/, '') !== parent ||
      !createdListing.files.some((entry) => entry.path === childPath && entry.type === 'dir')
    )
      throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
    parent = childPath;
  }
}

export async function filexUploadAllowed(session: FilexSession): Promise<boolean> {
  const response = await session.request(
    '/api/files/manager',
    { action: 'allowed' },
    {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({
        permissions: ['files.create'],
        items: [{ path: session.resource.rootPath }],
      }),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new FilexAccessError('FILEX_UPLOAD_UNAVAILABLE', 502);
  }
  const result = z
    .object({ allowed: z.array(z.array(z.string())).length(1) })
    .parse(
      JSON.parse(
        (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString('utf8'),
      ),
    );
  return result.allowed[0].includes('files.create');
}

/** The host confirms single-shot uploads by reading the stored bytes back. */
export function createFilexUploadHandlers(deps: FilexDependencies): {
  multipart: RequestHandler;
  native: RequestHandler;
  capability: RequestHandler;
} {
  const access = createFilexAccess(deps, 'upload');
  const capability: RequestHandler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
      const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
      if (!resourceId) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
      const result = await access(
        req as FilexActorRequest,
        groupId,
        async (session) => {
          if (!(await filexUploadAllowed(session))) return { status: 'disabled' as const };
          return {
            status: 'ready' as const,
            resourceId,
            maxUploadBytes: session.config.maxFileBytes,
          };
        },
        resourceId,
      );
      res.json(result);
    } catch (error) {
      if (
        error instanceof FilexAccessError &&
        [
          'FILEX_UPLOAD_DISABLED',
          'FILEX_UPLOAD_DENIED',
          'FILEX_PROJECT_SERVICE_DISABLED',
          'FILEX_ACCESS_DENIED',
        ].includes(error.code)
      ) {
        res.json({ status: 'disabled' });
        return;
      }
      deps.logError('[filex] Upload capability failed', getSafeErrorMetadata(error));
      res.status(error instanceof FilexAccessError ? error.status : 503).json({
        success: false,
        error_code: error instanceof FilexAccessError ? error.code : 'FILEX_UPLOAD_UNAVAILABLE',
      });
    }
  };
  const multipart =
    (native: boolean): RequestHandler =>
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const controller = new AbortController();
      const abort = () => controller.abort();
      const closed = () => {
        if (!res.writableEnded) abort();
      };
      req.once('aborted', abort);
      res.once('close', closed);
      try {
        const groupId = native ? req.params[0] : req.query.projectId;
        if (typeof groupId !== 'string') throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
        if (!resourceId) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        const result = await access(
          req as FilexActorRequest,
          groupId,
          async (session) => {
            if (!(await filexUploadAllowed(session)))
              throw new FilexAccessError('FILEX_UPLOAD_DENIED', 403);
            // Identity, membership and resource revision precede body buffering.
            await new Promise<void>((resolve, reject) => {
              raw({ type: 'multipart/form-data', limit: session.config.maxUploadRequestBytes })(
                req,
                res,
                (error) =>
                  error
                    ? reject(new FilexAccessError('FILEX_UPLOAD_BODY_INVALID', 413))
                    : resolve(),
              );
            });
            if (!Buffer.isBuffer(req.body))
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            const form = await new globalThis.Response(new Uint8Array(req.body).buffer, {
              headers: { 'Content-Type': req.get('content-type') ?? '' },
            }).formData();
            const allowedFields = native
              ? ['file[]', 'name[]', 'path']
              : [
                  'file[]',
                  'name[]',
                  'relativePath[]',
                  'onlyOfficeOperationId',
                  'onlyOfficeSessionId',
                  'onlyOfficeCurrentSessionId',
                ];
            if ([...form.keys()].some((key) => !allowedFields.includes(key)))
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            const files = form.getAll('file[]');
            const names = form.getAll('name[]');
            const paths = form.getAll('relativePath[]');
            const operationIds = form.getAll('onlyOfficeOperationId');
            const officeSessionIds = form.getAll('onlyOfficeSessionId');
            const officeCurrentSessionIds = form.getAll('onlyOfficeCurrentSessionId');
            let nativeParent = '';
            if (native) {
              const values = form.getAll('path');
              if (values.length !== 1 || typeof values[0] !== 'string')
                throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
              const storage = session.resource.rootPath.slice(
                0,
                session.resource.rootPath.indexOf('://'),
              );
              const prefix = `brf://${storage}/`;
              const selected = values[0].startsWith(prefix)
                ? `${storage}://${values[0].slice(prefix.length)}`
                : values[0];
              try {
                nativeParent = filexRelativePath(session.resource.rootPath, selected);
              } catch (error) {
                if (
                  error instanceof Error &&
                  ['FILEX_PATH_OUTSIDE_ROOT', 'FILEX_PATH_INVALID'].includes(error.message)
                )
                  throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
                throw error;
              }
            }
            if (
              files.length !== 1 ||
              names.length !== 1 ||
              (paths.length !== 0 && paths.length !== 1) ||
              operationIds.length > 1 ||
              officeSessionIds.length > 1 ||
              officeCurrentSessionIds.length > 1 ||
              (operationIds.length === 1) !==
                (officeSessionIds.length === 1 && officeCurrentSessionIds.length === 1)
            )
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            const normalized = files.map((file, index) => {
              const name = names[index];
              let relativePath = paths.length ? paths[index] : name;
              if (native && typeof name === 'string' && nativeParent)
                relativePath = `${nativeParent}/${name}`;
              if (
                typeof file === 'string' ||
                typeof name !== 'string' ||
                !name ||
                name.includes('/') ||
                name.includes('\\') ||
                !isSafeFilexPath(name) ||
                typeof relativePath !== 'string' ||
                !safeRelativePath(relativePath) ||
                relativePath.split('/').pop() !== name
              )
                throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
              return { file, name, relativePath };
            });
            if (normalized.some(({ file }) => file.size > session.config.maxFileBytes))
              throw new FilexAccessError('FILEX_UPLOAD_TOO_LARGE', 413);

            const [{ file, name, relativePath }] = normalized;
            const officeOperationId = operationIds[0];
            const officeSessionId = officeSessionIds[0];
            const officeCurrentSessionId = officeCurrentSessionIds[0];
            if (
              (officeOperationId !== undefined &&
                (typeof officeOperationId !== 'string' ||
                  !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                    officeOperationId,
                  ))) ||
              (officeSessionId !== undefined &&
                (typeof officeSessionId !== 'string' ||
                  !/^[a-f0-9-]{36}$/i.test(officeSessionId))) ||
              (officeCurrentSessionId !== undefined &&
                (typeof officeCurrentSessionId !== 'string' ||
                  !/^[a-f0-9-]{36}$/i.test(officeCurrentSessionId)))
            )
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            if (controller.signal.aborted)
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 499);
            const parentPath = relativePath.split('/').slice(0, -1).join('/');
            const digest = createHash('sha256')
              .update(Buffer.from(await file.arrayBuffer()))
              .digest('hex');
            const absolutePath = `${session.resource.rootPath.replace(/\/$/, '')}/${relativePath}`;
            const officeUserId = session.userId;
            const officeTenantId = (req as FilexActorRequest).user?.tenantId?.toString();
            const officeAccessScopeId = officeTenantId ?? officeUserId;
            if (officeOperationId && (!officeUserId || !officeAccessScopeId)) {
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 403);
            }
            if (officeOperationId && (!officeSessionId || !officeCurrentSessionId)) {
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            }
            const officeEvidence =
              officeOperationId && officeSessionId && officeCurrentSessionId
                ? {
                    userId: officeUserId,
                    ...(officeTenantId ? { tenantId: officeTenantId } : {}),
                    accessScopeId: officeAccessScopeId,
                    filexProjectId: groupId,
                    filexResourceId: `${session.resource.id}:${session.resource.revision}`,
                    sessionId: officeSessionId,
                    currentSessionId: officeCurrentSessionId,
                    operationId: officeOperationId,
                    destinationPath: relativePath,
                    sha256: digest,
                    bytes: file.size,
                  }
                : undefined;
            if (officeEvidence) {
              if (
                !deps.getOnlyOfficeFilexSaveOperation ||
                !deps.completeOnlyOfficeFilexSaveOperation
              )
                throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 503);
              const operation = await deps.getOnlyOfficeFilexSaveOperation(officeEvidence);
              if (!operation) throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 409);
              if (operation.status === 'complete')
                return { name, path: relativePath, size: file.size, sha256: digest };
            }
            await ensureDirectories(session, parentPath, controller.signal);
            const uploadForm = new FormData();
            uploadForm.append('file[]', file, name);
            uploadForm.append('name[]', name);
            uploadForm.set(
              'path',
              parentPath
                ? `${session.resource.rootPath.replace(/\/$/, '')}/${parentPath}`
                : session.resource.rootPath,
            );
            // New documents only: retries never overwrite a previously stored file.
            uploadForm.set('expect', 'none');
            const response = await session.request(
              '/api/files/manager',
              { action: 'upload' },
              { method: 'POST', body: uploadForm, signal: controller.signal },
            );
            if (response.status !== 200) {
              await response.body?.cancel();
              if (officeEvidence && [409, 412].includes(response.status)) {
                const listing = await readListing(
                  session,
                  `${session.resource.rootPath.replace(/\/$/, '')}/${parentPath}`,
                  controller.signal,
                );
                if (
                  listing.files.some((entry) => entry.path === absolutePath && entry.type !== 'dir')
                ) {
                  const readback = await session.request(
                    '/api/files/manager',
                    { action: 'preview', path: absolutePath },
                    { method: 'GET', signal: controller.signal },
                  );
                  if (readback.ok) {
                    const bytes = await readFilexBytes(readback, session.config.maxFileBytes);
                    if (
                      bytes.length === file.size &&
                      createHash('sha256').update(bytes).digest('hex') === digest
                    ) {
                      await deps.completeOnlyOfficeFilexSaveOperation!(officeEvidence);
                      return { name, path: relativePath, size: bytes.length, sha256: digest };
                    }
                  } else {
                    await readback.body?.cancel();
                  }
                }
                throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', response.status);
              }
              throw new FilexAccessError(
                'FILEX_UPLOAD_UNCONFIRMED',
                [400, 401, 403, 409, 412, 413, 422, 507].includes(response.status)
                  ? response.status
                  : 502,
              );
            }
            const listing = listingSchema.parse(
              JSON.parse(
                (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString(
                  'utf8',
                ),
              ),
            );
            if (filexRelativePath(session.resource.rootPath, listing.dirname) !== parentPath)
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
            for (const entry of listing.files)
              filexRelativePath(session.resource.rootPath, entry.path);
            if (!listing.files.some((entry) => entry.path === absolutePath))
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
            const readback = await session.request(
              '/api/files/manager',
              { action: 'preview', path: absolutePath },
              { method: 'GET', signal: controller.signal },
            );
            if (!readback.ok) {
              await readback.body?.cancel();
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
            }
            const bytes = await readFilexBytes(readback, session.config.maxFileBytes);
            if (
              bytes.length !== file.size ||
              createHash('sha256').update(bytes).digest('hex') !== digest
            )
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
            if (officeEvidence) {
              await deps.completeOnlyOfficeFilexSaveOperation!(officeEvidence);
            }
            return native
              ? { dirname: listing.dirname, files: listing.files }
              : { name, path: relativePath, size: bytes.length, sha256: digest };
          },
          resourceId,
        );
        if (!res.destroyed) res.json(result);
      } catch (error) {
        const reason = error instanceof FilexAccessError ? ` (${error.code})` : '';
        deps.logError(`[filex] Upload failed${reason}`, getSafeErrorMetadata(error));
        if (res.destroyed) return;
        res.status(error instanceof FilexAccessError ? error.status : 503).json({
          success: false,
          error_code: error instanceof FilexAccessError ? error.code : 'FILEX_UPLOAD_UNCONFIRMED',
        });
      } finally {
        req.off('aborted', abort);
        res.off('close', closed);
      }
    };
  return { capability, multipart: multipart(false), native: multipart(true) };
}
