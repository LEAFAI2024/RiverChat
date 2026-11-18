import { z } from 'zod';
import type { FilexActorRequest, FilexDependencies, FilexSession } from '../filex';
import {
  createFilexAccess,
  FilexAccessError,
  filexScopedPath,
  parseFilexListing,
  readFilexBytes,
} from '../filex';
import { isSafeFilexPath } from './path';

export type FilexOperationKind = 'copy' | 'move' | 'delete' | 'newfolder';
type Entry = ReturnType<typeof parseFilexListing>[number];
type Pending = {
  source: string;
  target: string;
  type: Entry['type'];
  operation: 'copy' | 'move' | 'delete';
  resourceId: string;
  expiresAt: number;
};
export type FilexOperationOutcome =
  | {
      status: 'done';
      path: string;
      type: 'file' | 'dir';
      resourceId: string;
      verification: 'directory_entry' | 'trashed';
    }
  | { status: 'pending'; operationId: number }
  | { status: 'error'; code: string };

export interface FilexOperations {
  execute: (
    req: FilexActorRequest,
    groupId: string,
    operation: FilexOperationKind,
    input: { path: string; target?: string; name?: string },
  ) => Promise<FilexOperationOutcome>;
  status: (
    req: FilexActorRequest,
    groupId: string,
    operationId: number,
  ) => Promise<FilexOperationOutcome>;
}

/** FileX writes use the same principal, project admission and provider ACL as Explorer. */
export function createFilexOperations(deps: FilexDependencies): FilexOperations {
  const access = createFilexAccess(deps, 'upload');
  // IDs are accepted only when this process observed their creation for this actor and scope.
  const pending = new Map<string, Pending>();
  let reservations = 0;
  const expire = () => {
    const now = Date.now();
    for (const [id, operation] of pending) if (operation.expiresAt <= now) pending.delete(id);
  };
  const key = (userId: string, groupId: string, operationId: number) =>
    JSON.stringify([userId, groupId, operationId]);
  const validPath = (value: string, nonempty = false) => {
    if (typeof value !== 'string' || !isSafeFilexPath(value) || (nonempty && !value))
      throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
    return value;
  };
  const parentOf = (path: string) =>
    path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const write = async (
    session: FilexSession,
    endpoint: string,
    params: Record<string, string>,
    body: unknown,
  ) => {
    try {
      return await session.request(endpoint, params, {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof FilexAccessError) throw error;
      throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
    }
  };
  const readDirectory = async (session: FilexSession, path: string) => {
    const response = await session.request('/api/files/manager', {
      action: 'index',
      path: filexScopedPath(session.resource.rootPath, path),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new FilexAccessError('FILEX_READ_FAILED', response.status === 403 ? 403 : 502);
    }
    return parseFilexListing(
      session.resource.rootPath,
      path,
      JSON.parse(
        (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString('utf8'),
      ),
    );
  };
  const lookup = async (session: FilexSession, path: string): Promise<Entry> => {
    const found = (await readDirectory(session, parentOf(path))).find((file) => file.path === path);
    if (!found) throw new FilexAccessError('FILEX_ENTRY_NOT_FOUND', 404);
    if (found.unavailable || found.encrypted)
      throw new FilexAccessError('FILEX_CONTENT_UNAVAILABLE', 409);
    return found;
  };
  const assertDirectory = async (session: FilexSession, path: string) => {
    if (path && (await lookup(session, path)).type !== 'dir')
      throw new FilexAccessError('FILEX_DESTINATION_INVALID', 400);
  };
  const verify = async (
    session: FilexSession,
    source: string,
    target: string,
    type: Entry['type'],
    moved: boolean,
  ) => {
    const destination = [target, basename(source)].filter(Boolean).join('/');
    const found = (await readDirectory(session, target)).find((file) => file.path === destination);
    if (!found || found.type !== type) throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
    if (
      moved &&
      (await readDirectory(session, parentOf(source))).some((file) => file.path === source)
    )
      throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
    return {
      status: 'done' as const,
      path: destination,
      type: found.type,
      resourceId: `${session.resource.id}:${session.resource.revision}`,
      verification: 'directory_entry' as const,
    };
  };
  const verifyDeleted = async (session: FilexSession, source: string, type: Entry['type']) => {
    if ((await readDirectory(session, parentOf(source))).some((file) => file.path === source))
      throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
    return {
      status: 'done' as const,
      path: source,
      type,
      resourceId: `${session.resource.id}:${session.resource.revision}`,
      verification: 'trashed' as const,
    };
  };
  const execute = async (
    req: FilexActorRequest,
    groupId: string,
    operation: FilexOperationKind,
    input: { path: string; target?: string; name?: string },
  ): Promise<FilexOperationOutcome> =>
    access(req, groupId, async (session) => {
      if (!['copy', 'move', 'delete', 'newfolder'].includes(operation))
        throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
      const source = validPath(input.path, operation !== 'newfolder');
      if (operation === 'newfolder') {
        const name = validPath(input.name ?? '', true);
        if (name.includes('/') || name.length > 255)
          throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
        await assertDirectory(session, source);
        const destination = [source, name].filter(Boolean).join('/');
        if ((await readDirectory(session, source)).some((entry) => entry.path === destination))
          throw new FilexAccessError('FILEX_DESTINATION_EXISTS', 409);
        const response = await write(
          session,
          '/api/files/manager',
          { action: 'newfolder' },
          { path: filexScopedPath(session.resource.rootPath, source), name },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
        }
        await response.body?.cancel();
        return verify(session, destination, source, 'dir', false);
      }
      if (operation === 'delete') {
        const entry = await lookup(session, source);
        expire();
        if (pending.size + reservations >= session.config.assistantPendingOperationLimit)
          throw new FilexAccessError('FILEX_OPERATION_LIMIT', 429);
        reservations++;
        try {
          const response = await write(
            session,
            '/api/files/delete',
            {},
            { source: [filexScopedPath(session.resource.rootPath, source)] },
          );
          if (!response.ok) {
            await response.body?.cancel();
            throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
          }
          let op: { id: number; kind: string; status: string };
          try {
            op = z
              .object({
                op: z.object({
                  id: z.number().int().positive(),
                  kind: z.string(),
                  status: z.string(),
                }),
              })
              .parse(
                JSON.parse(
                  (
                    await readFilexBytes(response, session.config.maxDirectoryResponseBytes)
                  ).toString('utf8'),
                ),
              ).op;
          } catch {
            throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
          }
          if (op.kind !== 'delete') throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
          if (['error', 'failed', 'cancelled', 'partial'].includes(op.status))
            return { status: 'error', code: 'FILEX_DELETE_FAILED' };
          if (op.status === 'ok') return verifyDeleted(session, source, entry.type);
          if (!['pending', 'running', 'cancelling'].includes(op.status))
            throw new FilexAccessError('FILEX_PROVIDER_RESPONSE_INVALID', 502);
          const pendingKey = key(session.userId, groupId, op.id);
          if (pending.has(pendingKey)) throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
          pending.set(pendingKey, {
            source,
            target: '',
            type: entry.type,
            operation,
            resourceId: `${session.resource.id}:${session.resource.revision}`,
            expiresAt: Date.now() + session.config.assistantPendingOperationTtlMs,
          });
          return { status: 'pending', operationId: op.id };
        } finally {
          reservations--;
        }
      }
      if (input.target === undefined) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
      const target = validPath(input.target);
      if (target === source || target.startsWith(`${source}/`) || target === parentOf(source))
        throw new FilexAccessError('FILEX_DESTINATION_INVALID', 400);
      const entry = await lookup(session, source);
      await assertDirectory(session, target);
      const destination = [target, basename(source)].filter(Boolean).join('/');
      if ((await readDirectory(session, target)).some((file) => file.path === destination))
        throw new FilexAccessError('FILEX_DESTINATION_EXISTS', 409);
      const root = session.resource.rootPath;
      const absoluteSource = filexScopedPath(root, source);
      const absoluteTarget = filexScopedPath(root, target);
      {
        expire();
        if (pending.size + reservations >= session.config.assistantPendingOperationLimit)
          throw new FilexAccessError('FILEX_OPERATION_LIMIT', 429);
        reservations++;
      }
      try {
        const response = await write(
          session,
          operation === 'copy' ? '/api/files/copy' : '/api/files/move',
          {},
          {
            source: [absoluteSource],
            target: absoluteTarget,
            sourceDir: filexScopedPath(root, parentOf(source)),
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
        }
        let body;
        try {
          body = z
            .object({
              op: z.object({
                id: z.number().int().positive(),
                kind: z.enum(['copy', 'move']),
                status: z.enum([
                  'pending',
                  'running',
                  'ok',
                  'error',
                  'failed',
                  'cancelled',
                  'cancelling',
                ]),
              }),
            })
            .parse(
              JSON.parse(
                (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString(
                  'utf8',
                ),
              ),
            );
        } catch {
          throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
        }
        if (body.op.kind !== operation) throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
        if (body.op.status === 'ok')
          return verify(session, source, target, entry.type, operation === 'move');
        if (['error', 'failed', 'cancelled'].includes(body.op.status))
          return {
            status: 'error',
            code: operation === 'copy' ? 'FILEX_COPY_FAILED' : 'FILEX_MOVE_FAILED',
          };
        const pendingKey = key(session.userId, groupId, body.op.id);
        if (pending.has(pendingKey)) throw new FilexAccessError('FILEX_WRITE_UNCONFIRMED', 502);
        pending.set(pendingKey, {
          source,
          target,
          type: entry.type,
          operation,
          resourceId: `${session.resource.id}:${session.resource.revision}`,
          expiresAt: Date.now() + session.config.assistantPendingOperationTtlMs,
        });
        return { status: 'pending', operationId: body.op.id };
      } finally {
        reservations--;
      }
    });
  const status = async (
    req: FilexActorRequest,
    groupId: string,
    operationId: number,
  ): Promise<FilexOperationOutcome> => {
    if (!Number.isSafeInteger(operationId) || operationId < 1 || !req.user?._id)
      throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
    expire();
    const operationKey = key(req.user._id.toString(), groupId, operationId);
    const saved = pending.get(operationKey);
    if (!saved) throw new FilexAccessError('FILEX_OPERATION_NOT_FOUND', 404);
    const result = await access<FilexOperationOutcome>(
      req,
      groupId,
      async (session) => {
        const response = await session.request('/api/files/ops');
        if (!response.ok) {
          await response.body?.cancel();
          throw new FilexAccessError('FILEX_READ_FAILED', 502);
        }
        const body = z
          .object({
            ops: z.array(
              z
                .object({
                  id: z.number().int().positive(),
                  kind: z.string(),
                  status: z.string(),
                })
                .passthrough(),
            ),
          })
          .parse(
            JSON.parse(
              (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString(
                'utf8',
              ),
            ),
          );
        const op = body.ops.find(
          (entry) => entry.id === operationId && entry.kind === saved.operation,
        );
        if (!op) throw new FilexAccessError('FILEX_OPERATION_NOT_FOUND', 404);
        if (['error', 'failed', 'cancelled', 'partial'].includes(op.status)) {
          let failureCode = 'FILEX_DELETE_FAILED';
          if (saved.operation === 'copy') failureCode = 'FILEX_COPY_FAILED';
          else if (saved.operation === 'move') failureCode = 'FILEX_MOVE_FAILED';
          return {
            status: 'error',
            code: failureCode,
          };
        }
        if (['pending', 'running', 'cancelling'].includes(op.status))
          return { status: 'pending', operationId };
        if (op.status !== 'ok') throw new FilexAccessError('FILEX_PROVIDER_RESPONSE_INVALID', 502);
        const result =
          saved.operation === 'delete'
            ? await verifyDeleted(session, saved.source, saved.type)
            : await verify(
                session,
                saved.source,
                saved.target,
                saved.type,
                saved.operation === 'move',
              );
        return result;
      },
      saved.resourceId,
    );
    if (result.status !== 'pending') pending.delete(operationKey);
    return result;
  };
  return { execute, status };
}
