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
  files: z.array(z.object({ path: z.string() })),
});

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
  capability: RequestHandler;
} {
  const access = createFilexAccess(deps, 'upload');
  return {
    capability: async (req, res) => {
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
          ['FILEX_UPLOAD_DISABLED', 'FILEX_UPLOAD_DENIED'].includes(error.code)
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
    },
    multipart: async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const controller = new AbortController();
      const abort = () => controller.abort();
      const closed = () => {
        if (!res.writableEnded) abort();
      };
      req.once('aborted', abort);
      res.once('close', closed);
      try {
        const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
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
            if ([...form.keys()].some((key) => !['file[]', 'name[]'].includes(key)))
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            const files = form.getAll('file[]');
            const names = form.getAll('name[]');
            if (files.length !== 1 || names.length !== 1)
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            const file = files[0];
            const name = names[0];
            if (
              typeof file === 'string' ||
              typeof name !== 'string' ||
              !name ||
              name.includes('/') ||
              !isSafeFilexPath(name)
            )
              throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
            if (file.size > session.config.maxFileBytes)
              throw new FilexAccessError('FILEX_UPLOAD_TOO_LARGE', 413);
            const digest = createHash('sha256')
              .update(Buffer.from(await file.arrayBuffer()))
              .digest('hex');
            form.set('path', session.resource.rootPath);
            // New documents only: retries never overwrite a previously stored file.
            form.set('expect', 'none');
            const response = await session.request(
              '/api/files/manager',
              { action: 'upload' },
              {
                method: 'POST',
                body: form,
                signal: controller.signal,
              },
            );
            if (response.status !== 200) {
              await response.body?.cancel();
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
            if (filexRelativePath(session.resource.rootPath, listing.dirname) !== '')
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
            for (const entry of listing.files)
              filexRelativePath(session.resource.rootPath, entry.path);
            const path = `${session.resource.rootPath.replace(/\/$/, '')}/${name}`;
            if (!listing.files.some((entry) => entry.path === path))
              throw new FilexAccessError('FILEX_UPLOAD_UNCONFIRMED', 502);
            const readback = await session.request(
              '/api/files/manager',
              { action: 'preview', path },
              {
                method: 'GET',
                signal: controller.signal,
              },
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
            return { name, path: name, size: bytes.length, sha256: digest };
          },
          resourceId,
        );
        if (!res.destroyed) res.json(result);
      } catch (error) {
        deps.logError('[filex] Upload failed', getSafeErrorMetadata(error));
        if (res.destroyed) return;
        res.status(error instanceof FilexAccessError ? error.status : 503).json({
          success: false,
          error_code: error instanceof FilexAccessError ? error.code : 'FILEX_UPLOAD_UNCONFIRMED',
        });
      } finally {
        req.off('aborted', abort);
        res.off('close', closed);
      }
    },
  };
}
