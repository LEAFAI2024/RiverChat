import { z } from 'zod';
import type { Request, Response } from 'express';
import type { FilexDependencies, FilexActorRequest } from '../filex';
import { createFilexAccess, FilexAccessError, filexRelativePath, readFilexBytes } from '../filex';
import { getSafeErrorMetadata } from '~/utils/errors';
import { isSafeFilexPath } from './path';

const routes = new Set([
  '/api/auth/me',
  '/api/files/capabilities',
  '/api/files/limits',
  '/api/files/manager',
  '/api/files/share',
  '/api/files/search',
  '/api/files/permissions',
  '/api/files/comments',
  '/api/files/activity',
  '/api/files/tags',
  '/api/files/quota/me',
  '/api/files/quota/storages',
]);
// FileX 0.59.0 DELETE /api/files/share/{id} takes the numeric share id.
const shareIdPattern = '[1-9]\\d{0,18}';

/** Only the native Explorer's read surface is exposed; identity and root stay server-owned. */
export function createFilexNativeHandlers(deps: FilexDependencies): {
  session: (req: Request, res: Response) => Promise<unknown>;
  pluginActions: (req: Request, res: Response) => Promise<unknown>;
  read: (req: Request, res: Response) => Promise<unknown>;
  write: (req: Request, res: Response) => Promise<unknown>;
  operations: (req: Request, res: Response) => Promise<unknown>;
} {
  const access = createFilexAccess(deps);
  const writeAccess = createFilexAccess(deps, 'upload');
  const copyOperations = new Map<string, Set<number>>();
  const failure = (res: Response, error: unknown): unknown => {
    deps.logError('[filex] Native operation failed', getSafeErrorMetadata(error));
    return res.status(error instanceof FilexAccessError ? error.status : 503).json({
      success: false,
      error_code: error instanceof FilexAccessError ? error.code : 'FILEX_UNAVAILABLE',
    });
  };
  return {
    operations: async (req, res): Promise<unknown> => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const groupId = req.params[0];
        const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
        if (!resourceId) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        const userId = (req as FilexActorRequest).user?._id?.toString();
        if (!userId) throw new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401);
        const operationKey = `${userId}:${groupId}:${resourceId}`;
        if (!copyOperations.has(operationKey)) return res.json({ ops: [] });
        const result = await writeAccess(
          req as FilexActorRequest,
          groupId,
          async ({ resource, config, request }) => {
            const key = `${userId}:${groupId}:${resource.id}:${resource.revision}`;
            const ids = copyOperations.get(key) ?? new Set<number>();
            if (!ids.size) return [];
            const response = await request('/api/files/ops');
            if (!response.ok) {
              await response.body?.cancel();
              throw new FilexAccessError('FILEX_WRITE_FAILED', 502);
            }
            const data = z
              .object({
                ops: z.array(
                  z
                    .object({
                      id: z.number().int().positive(),
                      status: z.string(),
                      op_type: z.string(),
                      progress_total: z.number().int().nonnegative().optional(),
                      progress_done: z.number().int().nonnegative().optional(),
                    })
                    .passthrough(),
                ),
              })
              .parse(
                JSON.parse(
                  (await readFilexBytes(response, config.maxDirectoryResponseBytes)).toString(
                    'utf8',
                  ),
                ),
              );
            return data.ops
              .filter((op) => ids.has(op.id) && op.op_type === 'copy')
              .map((op) => ({
                id: op.id,
                status: op.status,
                op_type: op.op_type,
                ...(op.progress_total !== undefined ? { progress_total: op.progress_total } : {}),
                ...(op.progress_done !== undefined ? { progress_done: op.progress_done } : {}),
              }));
          },
          resourceId,
        );
        return res.json({ ops: result });
      } catch (error) {
        return failure(res, error);
      }
    },
    write: async (req, res): Promise<unknown> => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const groupId = req.params[0];
        const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
        if (!resourceId) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        const endpoint = `/${req.params[1]}`;
        const shareDelete = new RegExp(`^/api/files/share/${shareIdPattern}$`, 'i').test(endpoint);
        const action = typeof req.query.action === 'string' ? req.query.action : '';
        if (
          (endpoint !== '/api/files/manager' ||
            !['allowed', 'newfolder', 'rename', 'delete', 'move'].includes(action)) &&
          endpoint !== '/api/files/copy' &&
          endpoint !== '/api/files/share' &&
          !shareDelete
        ) {
          throw new FilexAccessError('FILEX_OPERATION_NOT_ALLOWED', 403);
        }
        if (
          (shareDelete && req.method !== 'DELETE') ||
          (!shareDelete && req.method !== 'POST')
        ) {
          throw new FilexAccessError('FILEX_OPERATION_NOT_ALLOWED', 403);
        }
        const pathValue = z.string().min(1).max(2048);
        const nameValue = z
          .string()
          .min(1)
          .max(255)
          .refine((name) => isSafeFilexPath(name) && !name.includes('/') && !name.includes('\\'));
        const result = await writeAccess(
          req as FilexActorRequest,
          groupId,
          async ({ resource, config, request, permissions }) => {
            const storage = resource.rootPath.slice(0, resource.rootPath.indexOf('://'));
            const translate = (value: string): string => {
              const prefix = `brf://${storage}/`;
              const path = value.startsWith(prefix)
                ? `${storage}://${value.slice(prefix.length)}`
                : value;
              filexRelativePath(resource.rootPath, path);
              return path;
            };
            if (shareDelete) {
              if (!permissions?.includes('share.links'))
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              const response = await request(endpoint, {}, { method: 'DELETE' });
              if (!response.ok) {
                await response.body?.cancel();
                throw new FilexAccessError(
                  'FILEX_WRITE_FAILED',
                  [400, 401, 403, 404, 409].includes(response.status) ? response.status : 502,
                );
              }
              return readFilexBytes(response, config.maxDirectoryResponseBytes);
            }
            let translated: Record<string, unknown>;
            let permissionQuery: { permissions: string[]; items: { path: string }[] } | undefined;
            if (endpoint === '/api/files/share') {
              if (!permissions?.includes('share.links'))
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              const shareBody = z
                .object({
                  path: pathValue,
                  password: z.union([z.string().max(256), z.literal(true)]).optional().nullable(),
                  expires_in: z
                    .number()
                    .int()
                    .positive()
                    .max(3650 * 24 * 60 * 60)
                    .optional()
                    .nullable(),
                  max_downloads: z.number().int().positive().max(1000000).optional().nullable(),
                })
                .strict()
                .safeParse(req.body);
              if (!shareBody.success) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
              const body = shareBody.data;
              translated = {
                ...body,
                path: translate(body.path),
              };
            } else if (endpoint === '/api/files/copy') {
              const body = z
                .object({ source: z.array(pathValue).min(1).max(100), target: pathValue })
                .strict()
                .parse(req.body);
              const source = body.source.map(translate);
              if (source.some((path) => !filexRelativePath(resource.rootPath, path))) {
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              }
              translated = { source, target: translate(body.target) };
            } else if (action === 'allowed') {
              const body = z
                .object({
                  permissions: z
                    .array(
                      z.enum(['files.create', 'files.rename', 'files.delete', 'share.links']),
                    )
                    .min(1)
                    .max(4),
                  items: z
                    .array(z.object({ path: pathValue }).strict())
                    .min(1)
                    .max(1000),
                })
                .strict()
                .parse(req.body);
              permissionQuery = {
                permissions: body.permissions,
                items: body.items.map(({ path }) => ({ path: translate(path) })),
              };
              translated = permissionQuery;
            } else if (action === 'newfolder') {
              const body = z.object({ path: pathValue, name: nameValue }).strict().parse(req.body);
              translated = { path: translate(body.path), name: body.name };
            } else if (action === 'rename') {
              const body = z
                .object({ path: pathValue, item: pathValue, name: nameValue })
                .strict()
                .parse(req.body);
              const path = translate(body.path);
              const item = translate(body.item);
              if (!item.startsWith(`${path.replace(/\/$/, '')}/`))
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              translated = { path, item, name: body.name };
            } else if (action === 'move') {
              const body = z
                .object({
                  path: pathValue,
                  item: pathValue,
                  items: z
                    .array(z.object({ path: pathValue }).strict())
                    .min(1)
                    .max(100),
                })
                .strict()
                .parse(req.body);
              const path = translate(body.path);
              const item = translate(body.item);
              const items = body.items.map(({ path: source }) => ({ path: translate(source) }));
              const destination = item.replace(/\/+$/, '');
              const currentFolder = path.replace(/\/+$/, '');
              if (
                items.some(({ path: source }) => {
                  const relative = filexRelativePath(resource.rootPath, source);
                  const normalizedSource = source.replace(/\/+$/, '');
                  const parent = normalizedSource.slice(0, normalizedSource.lastIndexOf('/'));
                  return (
                    !relative ||
                    parent !== currentFolder ||
                    destination === normalizedSource ||
                    destination.startsWith(`${normalizedSource}/`) ||
                    destination === parent
                  );
                })
              )
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              translated = { path, item, items };
            } else {
              const body = z
                .object({
                  path: pathValue,
                  items: z
                    .array(z.object({ path: pathValue }).strict())
                    .min(1)
                    .max(100),
                })
                .strict()
                .parse(req.body);
              const path = translate(body.path);
              const items = body.items.map((item) => ({ path: translate(item.path) }));
              if (items.some((item) => !item.path.startsWith(`${path.replace(/\/$/, '')}/`)))
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              translated = { path, items };
            }
            const response = await request(
              endpoint,
              endpoint === '/api/files/copy' || endpoint === '/api/files/share' ? {} : { action },
              {
                method: 'POST',
                contentType: 'application/json',
                body: JSON.stringify(translated),
              },
            );
            if (!response.ok) {
              await response.body?.cancel();
              throw new FilexAccessError(
                'FILEX_WRITE_FAILED',
                [400, 401, 403, 404, 409].includes(response.status) ? response.status : 502,
              );
            }
            const bytes = await readFilexBytes(response, config.maxDirectoryResponseBytes);
            if (permissionQuery) {
              const requested = new Set(permissionQuery.permissions);
              const { allowed } = z
                .object({
                  allowed: z.array(z.array(z.string())).length(permissionQuery.items.length),
                })
                .parse(JSON.parse(bytes.toString('utf8')));
              return Buffer.from(
                JSON.stringify({
                  allowed: allowed.map((item) => item.filter((p) => requested.has(p))),
                }),
              );
            }
            if (endpoint !== '/api/files/copy') return bytes;
            const data = z
              .object({
                op: z
                  .object({
                    id: z.number().int().positive(),
                    status: z.enum([
                      'pending',
                      'running',
                      'done',
                      'error',
                      'cancelled',
                      'cancelling',
                    ]),
                  })
                  .passthrough(),
              })
              .parse(JSON.parse(bytes.toString('utf8')));
            const userId = (req as FilexActorRequest).user?._id?.toString();
            if (!userId) throw new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401);
            const key = `${userId}:${groupId}:${resource.id}:${resource.revision}`;
            const ids = copyOperations.get(key) ?? new Set<number>();
            ids.add(data.op.id);
            copyOperations.set(key, ids);
            return Buffer.from(
              JSON.stringify({ op: { id: data.op.id, status: data.op.status, op_type: 'copy' } }),
            );
          },
          resourceId,
        );
        res.setHeader('Content-Type', 'application/json');
        return res.send(result);
      } catch (error) {
        return failure(res, error);
      }
    },
    session: async (req, res): Promise<unknown> => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const groupId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
        const result = await access(
          req as FilexActorRequest,
          groupId,
          async ({ resource, permissions }) => ({
            status: 'ready' as const,
            resourceId: `${resource.id}:${resource.revision}`,
            groupId,
            rootPath: resource.rootPath,
            displayName: resource.displayName,
            canShareLinks: permissions?.includes('share.links') === true,
          }),
        );
        return res.json(result);
      } catch (error) {
        return failure(res, error);
      }
    },
    pluginActions: async (req, res): Promise<unknown> => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const groupId = req.params[0];
        const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
        if (!resourceId) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        const result = await access(
          req as FilexActorRequest,
          groupId,
          async () => ({
            actions: [
              {
                plugin: 'riverchat',
                id: 'share-with-ai',
                key: 'plugin:riverchat/share-with-ai',
                label: { en: 'Share with AI' },
                icon: 'share',
                applies: { kind: 'file', multi: false, min: 1, max: 1 },
                view: 'share-with-ai',
                view_placement: 'page',
                min_role: 'viewer',
                output_mode: 'none',
                read_only_ok: true,
              },
            ],
            views: [],
          }),
          resourceId,
        );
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
        if (!routes.has(endpoint) && !/^\/api\/files\/thumb\/[1-9]\d*$/.test(endpoint))
          throw new FilexAccessError('FILEX_OPERATION_NOT_ALLOWED', 403);
        const parsedParams = z.record(z.string()).safeParse(req.query);
        if (!parsedParams.success) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        const params = parsedParams.data;
        const uiBase = params.uiBase;
        const resourceId = params.resourceId;
        delete params.uiBase;
        delete params.resourceId;
        const listingRequest =
          endpoint === '/api/files/manager' && ['index', 'search'].includes(params.action);
        if (endpoint === '/api/files/share' && !params.path)
          throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        if (
          listingRequest &&
          (!uiBase ||
            !isSafeFilexPath(uiBase, true) ||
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
          async ({ request, config, resource, permissions }) => {
            const upstreamParams = { ...params };
            // The published Explorer uses brf://name/path internally, while this
            // server's confined manager accepts name://path. Translate only the
            // configured storage and verify the resulting path against the same root.
            const storage = resource.rootPath.slice(0, resource.rootPath.indexOf('://'));
            if (endpoint === '/api/files/share') {
              if (!permissions?.includes('share.links'))
                throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
              const path = upstreamParams.path;
              if (!path) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
              const prefix = `brf://${storage}/`;
              const translated = path.startsWith(prefix)
                ? `${storage}://${path.slice(prefix.length)}`
                : path;
              filexRelativePath(resource.rootPath, translated);
              upstreamParams.path = translated;
            }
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
            delete capabilities.pdf_preview;
            return { bytes: Buffer.from(JSON.stringify(capabilities)), mime: 'application/json' };
          },
          resourceId,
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
