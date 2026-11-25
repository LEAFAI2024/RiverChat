import { Router } from 'express';
import { z } from 'zod';
import type { Request, RequestHandler } from 'express';
import type { MatterContext } from './context';
import type { MatterClientCall } from './client';
import { LeafFeatureError, sendLeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';

const id = z.string().uuid();
const scopeMode = z.enum(['project', 'personal']);
const list = z
  .object({
    items: z.array(
      z
        .object({
          id,
          title: z.string(),
          status: z.enum(['open', 'closed']),
          version: z.number().int().positive(),
        })
        .strict(),
    ),
    nextCursor: id.nullable(),
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
  })
  .strict()
  .refine((value) => value.open <= value.total);
const detail = z
  .object({
    id,
    title: z.string(),
    status: z.enum(['open', 'closed']),
    version: z.number().int().positive(),
    summary: z.string().nullable(),
    intentSummary: z.string().nullable(),
    sourceRef: z.string().nullable(),
    timeline: z.array(
      z
        .object({
          id,
          type: z.literal('matter_created'),
          sequence: z.number().int().positive(),
          occurredAt: z.string().datetime(),
        })
        .strict(),
    ),
  })
  .strict();

function expectedProject(req: Request, mode: 'project' | 'personal'): string | undefined {
  const headers: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    if (req.rawHeaders[i].toLowerCase() === 'x-matter-expected-project')
      headers.push(req.rawHeaders[i + 1]);
  if (mode === 'personal' && headers.length === 0) return undefined;
  if (
    mode !== 'project' ||
    headers.length !== 1 ||
    !headers[0] ||
    headers[0].length > 256 ||
    headers[0] !== headers[0].trim() ||
    /[\x00-\x20\x7f,]/u.test(headers[0])
  )
    throw new FoundationError('MATTER_SCOPE_INVALID');
  return headers[0];
}
function sameContext(left: MatterContext, right: MatterContext): boolean {
  return (
    left.owner.tenantId === right.owner.tenantId &&
    left.owner.riverUserId === right.owner.riverUserId &&
    left.owner.leafUserId === right.owner.leafUserId &&
    left.owner.sessionId === right.owner.sessionId &&
    left.scope.type === right.scope.type &&
    left.scope.id === right.scope.id &&
    (left.scope.type !== 'community' ||
      (right.scope.type === 'community' &&
        left.scope.sourceInstance === right.scope.sourceInstance))
  );
}
export function createMatterReadRouter(options: {
  requireAuth: RequestHandler;
  authorize(request: Request): Promise<void>;
  resolve(
    request: Request,
    mode: 'project' | 'personal',
    expectedProject?: string,
  ): Promise<MatterContext>;
  call(request: MatterClientCall): Promise<{ status: number; body: unknown }>;
}): Router {
  const router = Router();
  router.use(options.requireAuth);
  const read: RequestHandler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const mode = scopeMode.safeParse(req.params.mode);
      if (!mode.success || (req.params.matterId && !id.safeParse(req.params.matterId).success)) {
        res.status(400).json({ error_code: 'MATTER_INPUT_INVALID' });
        return;
      }
      const query = z.object({ cursor: id.optional() }).strict().safeParse(req.query);
      if (!query.success || (req.params.matterId && query.data.cursor)) {
        res.status(400).json({ error_code: 'MATTER_INPUT_INVALID' });
        return;
      }
      await options.authorize(req);
      const expected = expectedProject(req, mode.data);
      const context = await options.resolve(req, mode.data, expected);
      const response = await options.call({
        method: 'GET',
        context,
        ...(req.params.matterId ? { matterId: req.params.matterId } : {}),
        ...(query.data.cursor ? { cursor: query.data.cursor } : {}),
      });
      const current = await options.resolve(req, mode.data, expected);
      await options.authorize(req);
      if (!sameContext(context, current))
        throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
      if (response.status === 404) {
        res.status(404).json({ error_code: 'MATTER_NOT_FOUND' });
        return;
      }
      if (response.status !== 200) throw new FoundationError('MATTER_SERVICE_UNAVAILABLE');
      const parsed = req.params.matterId
        ? detail.safeParse(response.body)
        : list.safeParse(response.body);
      if (!parsed.success) throw new FoundationError('MATTER_SERVICE_UNAVAILABLE');
      const scope =
        context.scope.type === 'personal'
          ? { type: 'personal' }
          : { type: 'community', id: context.scope.id };
      res.json(req.params.matterId ? { scope, item: parsed.data } : { scope, ...parsed.data });
    } catch (error) {
      if (error instanceof LeafFeatureError) {
        sendLeafFeatureError(res, error);
        return;
      }
      const code = error instanceof FoundationError ? error.code : '';
      if (
        code === 'MATTER_PROJECT_CONTEXT_CHANGED' ||
        code === 'MATTER_PROJECT_CONTEXT_UNAVAILABLE'
      ) {
        res.status(409).json({ error_code: code });
        return;
      }
      if (code === 'MATTER_PROJECT_ACCESS_DENIED') {
        res.status(403).json({ error_code: code });
        return;
      }
      if (code === 'MATTER_SCOPE_INVALID') {
        res.status(400).json({ error_code: code });
        return;
      }
      if (code === 'SESSION_INVALID') {
        res.status(401).json({ error_code: code });
        return;
      }
      res.status(503).json({ error_code: 'MATTER_SERVICE_UNAVAILABLE' });
    }
  };
  router.get('/:mode', read);
  router.get('/:mode/:matterId', read);
  return router;
}
