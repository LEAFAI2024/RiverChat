import { z } from 'zod';
import { Router } from 'express';
import type {
  RcAccount,
  RcWriteIntent,
  RcWriteRequest,
  RcWriteResult,
} from '@librechat/data-schemas';
import type { Request } from 'express';

interface Context {
  tenantId: string;
  actorUserId: string;
}
interface Dependencies {
  resolveContext(request: Request): Promise<Context | null>;
  authorizeManage(request: Request, context: Context): Promise<boolean>;
  get(tenantId: string, id: string): Promise<RcAccount | null>;
  findReceipt(input: RcWriteRequest): Promise<RcWriteResult | null>;
  getRecipientLeafId(tenantId: string, userId: string, projectId: string): Promise<string | null>;
  verifyRecipient(
    tenantId: string,
    userId: string,
    leafUserId: string,
    projectId: string,
  ): Promise<boolean>;
  write(input: RcWriteIntent): Promise<RcWriteResult>;
}

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value);
const common = {
  expectedTenantId: id,
  projectId: id,
  toUserId: id.nullable(),
  requestId: id,
  reason: id,
};
const createSchema = z.object({ ...common, accountId: id }).strict();
const assignSchema = z
  .object({
    ...common,
    toUserId: id,
    fromUserId: id.nullable(),
    expectedVersion: z.number().int().min(0).max(2147483646),
  })
  .strict();

/** Management changes only; successful receipts do not authorize content access. */
export function createRcAdminWriteRouter(deps: Dependencies): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const handler =
    (operation: 'create' | 'assign') => async (req: Request, res: import('express').Response) => {
      try {
        const contextFound = await deps.resolveContext(req);
        if (!contextFound)
          return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
        const context = Object.freeze({ ...contextFound });
        if (!id.safeParse(context.tenantId).success || !id.safeParse(context.actorUserId).success)
          return void res.status(503).json({ ok: false, error: 'RC_CONTEXT_UNAVAILABLE' });
        if (!(await deps.authorizeManage(req, context)))
          return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
        const parsed =
          operation === 'create'
            ? createSchema.safeParse(req.body)
            : assignSchema.safeParse(req.body);
        if (!parsed.success || (operation === 'assign' && !id.safeParse(req.params.id).success))
          return void res.status(400).json({ ok: false, error: 'INVALID_RC_WRITE' });
        const data = parsed.data;
        if (data.expectedTenantId !== context.tenantId)
          return void res.status(409).json({ ok: false, error: 'RC_CONTEXT_CHANGED' });
        const accountId =
          operation === 'create' && 'accountId' in data ? data.accountId : req.params.id;
        const fromUserId = 'fromUserId' in data ? data.fromUserId : null;
        const expectedVersion = 'expectedVersion' in data ? data.expectedVersion : null;
        if (operation === 'assign' && data.toUserId === fromUserId)
          return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
        const input: RcWriteRequest = {
          tenantId: context.tenantId,
          actorId: context.actorUserId,
          requestId: data.requestId,
          operation,
          accountId,
          projectId: data.projectId,
          fromUserId,
          toUserId: data.toUserId,
          expectedVersion,
          reason: data.reason,
        };
        const stillAuthorized = async () => {
          const current = await deps.resolveContext(req);
          return (
            !!current &&
            current.tenantId === context.tenantId &&
            current.actorUserId === context.actorUserId &&
            (await deps.authorizeManage(req, current))
          );
        };
        const receipt = await deps.findReceipt(input);
        if (receipt) {
          if (!(await stillAuthorized()))
            return void res.status(403).json({ ok: false, error: 'ACCESS_CHANGED' });
          return void res.status(receipt.ok ? 200 : 409).json(receipt);
        }
        if (operation === 'assign') {
          const account = await deps.get(context.tenantId, accountId);
          if (
            !account ||
            account.tenantId !== context.tenantId ||
            account.id !== accountId ||
            account.projectId !== data.projectId
          )
            return void res.status(409).json({ ok: false, error: 'STALE_ASSIGNMENT' });
        }
        let toLeafUserId: string | null = null;
        if (data.toUserId !== null) {
          toLeafUserId = await deps.getRecipientLeafId(
            context.tenantId,
            data.toUserId,
            data.projectId,
          );
          if (
            !toLeafUserId ||
            !(await deps.verifyRecipient(
              context.tenantId,
              data.toUserId,
              toLeafUserId,
              data.projectId,
            ))
          )
            return void res.status(403).json({ ok: false, error: 'RECIPIENT_UNAVAILABLE' });
        }
        if (!(await stillAuthorized()))
          return void res.status(403).json({ ok: false, error: 'ACCESS_CHANGED' });
        const result = await deps.write({ ...input, toLeafUserId });
        if (!result.ok) return void res.status(409).json(result);
        return void res.status(operation === 'create' && !result.replayed ? 201 : 200).json(result);
      } catch {
        return void res.status(503).json({ ok: false, error: 'RC_WRITE_UNAVAILABLE' });
      }
    };
  router.post('/', handler('create'));
  router.post('/:id/assignment', handler('assign'));
  return router;
}
