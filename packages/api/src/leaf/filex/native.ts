import { z } from 'zod';
import type { Request, Response } from 'express';
import type { FilexDependencies, FilexActorRequest } from '../filex';
import { createFilexAccess, FilexAccessError, filexRelativePath, readFilexBytes } from '../filex';
import { isSafeNextcloudPath } from '../nextcloudFilesPath';
import { getSafeErrorMetadata } from '~/utils/errors';

const routes = new Set([
  '/api/auth/me',
  '/api/files/capabilities',
  '/api/files/limits',
  '/api/files/manager',
  '/api/files/search',
  '/api/files/permissions',
  '/api/files/comments',
  '/api/files/activity',
  '/api/files/tags',
  '/api/files/quota/me',
  '/api/files/quota/storages',
]);

/** Only the native Explorer's read surface is exposed; identity and root stay server-owned. */
export function createFilexNativeHandlers(deps: FilexDependencies): {
  session: (req: Request, res: Response) => Promise<unknown>;
  read: (req: Request, res: Response) => Promise<unknown>;
} {
  const access = createFilexAccess(deps);
  const failure = (res: Response, error: unknown): unknown => {
    deps.logError('[filex] Native read failed', getSafeErrorMetadata(error));
    return res.status(error instanceof FilexAccessError ? error.status : 503).json({
      success: false,
      error_code: error instanceof FilexAccessError ? error.code : 'FILEX_UNAVAILABLE',
    });
  };
  return {
    session: async (req, res): Promise<unknown> => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
        const result = await access(req as FilexActorRequest, groupId, async ({ resource }) => ({
          resourceId: `${resource.id}:${resource.revision}`,
          groupId,
          rootPath: resource.rootPath,
          displayName: resource.displayName,
        }));
        return res.json(result);
      } catch (error) {
        return failure(res, error);
      }
    },
    read: async (req, res): Promise<unknown> => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const groupId = req.params[0];
        const endpoint = `/${req.params[1]}`;
        if (
          !routes.has(endpoint) &&
          !/^\/api\/files\/pdf\/[^/]+$/.test(endpoint) &&
          !/^\/api\/files\/thumb\/[1-9]\d*$/.test(endpoint)
        )
          throw new FilexAccessError('FILEX_OPERATION_NOT_ALLOWED', 403);
        const params = z.record(z.string()).parse(req.query);
        const uiBase = params.uiBase;
        delete params.uiBase;
        const listingRequest =
          endpoint === '/api/files/manager' && ['index', 'search'].includes(params.action);
        if (
          listingRequest &&
          (!uiBase ||
            !isSafeNextcloudPath(uiBase, true) ||
            /[?#]/.test(uiBase) ||
            !uiBase.endsWith(`/api/filex/native/${groupId}`))
        )
          throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        if (
          endpoint === '/api/files/manager' &&
          !['index', 'search', 'preview', 'download'].includes(params.action)
        )
          throw new FilexAccessError('FILEX_OPERATION_NOT_ALLOWED', 403);
        const result = await access(
          req as FilexActorRequest,
          groupId,
          async ({ request, config, resource }) => {
            const upstreamParams = { ...params };
            // The published Explorer uses brf://name/path internally, while this
            // server's confined manager accepts name://path. Translate only the
            // configured storage and verify the resulting path against the same root.
            const storage = resource.rootPath.slice(0, resource.rootPath.indexOf('://'));
            for (const key of ['path', 'under', 'not_under']) {
              const path = upstreamParams[key];
              if (!path?.startsWith('brf://')) continue;
              const prefix = `brf://${storage}/`;
              if (!path.startsWith(prefix)) throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              const translated = `${storage}://${path.slice(prefix.length)}`;
              filexRelativePath(resource.rootPath, translated);
              upstreamParams[key] = translated;
            }
            const response = await request(endpoint, upstreamParams);
            if (!response.ok) {
              await response.body?.cancel();
              throw new FilexAccessError(
                'FILEX_READ_FAILED',
                [401, 403, 404].includes(response.status) ? response.status : 502,
              );
            }
            const binary =
              endpoint.startsWith('/api/files/pdf/') ||
              endpoint.startsWith('/api/files/thumb/') ||
              (endpoint === '/api/files/manager' &&
                ['preview', 'download'].includes(params.action));
            const bytes = await readFilexBytes(
              response,
              binary ? config.maxFileBytes : config.maxDirectoryResponseBytes,
            );
            if (listingRequest) {
              const thumbnail = z.object({ thumb_url: z.string().nullish() }).passthrough();
              const listing = z
                .object({
                  files: z.array(thumbnail.extend({ preview: z.array(thumbnail).nullish() })),
                })
                .passthrough()
                .parse(JSON.parse(bytes.toString('utf8')));
              const rewrite = (item: { thumb_url?: string | null }): void => {
                if (item.thumb_url == null) return;
                if (!/^\/api\/files\/thumb\/[1-9]\d*\?/.test(item.thumb_url))
                  throw new Error('FILEX_THUMB_URL_INVALID');
                item.thumb_url = `${uiBase}${item.thumb_url}`;
              };
              for (const file of listing.files) {
                rewrite(file);
                for (const item of file.preview ?? []) rewrite(item);
              }
              return { bytes: Buffer.from(JSON.stringify(listing)), mime: 'application/json' };
            }
            if (endpoint === '/api/files/quota/storages') {
              const usage = z
                .object({ storages: z.array(z.object({ name: z.string() }).passthrough()) })
                .parse(JSON.parse(bytes.toString('utf8')));
              // Preserve provider measurements only for this assigned drive.
              usage.storages = usage.storages.filter((item) => item.name === storage);
              return { bytes: Buffer.from(JSON.stringify(usage)), mime: 'application/json' };
            }
            if (endpoint !== '/api/files/capabilities')
              return { bytes, mime: response.headers.get('content-type') };
            const capabilities = z.record(z.unknown()).parse(JSON.parse(bytes.toString('utf8')));
            // v0.59 exposes global storage IDs here even to a confined viewer.
            // They are not required for the confined Explorer and must not cross the company boundary.
            delete capabilities.storage;
            delete capabilities.storage_drivers;
            delete capabilities.public_url;
            return { bytes: Buffer.from(JSON.stringify(capabilities)), mime: 'application/json' };
          },
        );
        res.setHeader('Content-Type', result.mime ?? 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.send(result.bytes);
      } catch (error) {
        return failure(res, error);
      }
    },
  };
}
