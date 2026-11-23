import { z } from 'zod';
import type { Request, RequestHandler } from 'express';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import type { LeafEmailPrincipal } from './leafActor';
import { LeafFeatureError, sendLeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';

const privateEmailRoutes = new Set([
  'GET /email/private/status',
  'GET /email/private/mailboxes',
  'POST /email/private/connect',
  'POST /email/private/read',
  'POST /email/private/source-references',
  'POST /email/private/source-detail',
  'POST /email/private/source-attachments',
  'POST /email/private/session-tickets',
  'POST /email/private/drafts/preview',
  'POST /email/private/drafts/preview/review',
  'POST /email/private/drafts/manual/receipts',
  'POST /email/private/drafts/manual/review',
  'POST /email/private/drafts/manual/send',
]);

const pilotSchema = z.strictObject({
  riverUserId: z.string().regex(/^[a-f0-9]{24}$/),
  leafUserId: z.string().regex(/^[1-9][0-9]*$/),
  groupId: z.string().regex(/^[1-9][0-9]*$/),
  emailAddress: z
    .string()
    .email()
    .max(320)
    .transform((value) => value.toLowerCase()),
});

type Dependencies = {
  /** Explicit USE + READ grant for one LEAF account, project, and private mailbox. */
  pilotConfig: string | undefined;
  tenantId: string;
  requireAuth: RequestHandler;
  resolveContext: (request: Request) => Promise<AuthContext>;
  foundation: Pick<LeafFoundation, 'getSavedRoom' | 'verifyUserGroupAccess'>;
};

function parsePilot(config: string) {
  try {
    return pilotSchema.parse(JSON.parse(config));
  } catch {
    throw new Error('EMAIL_PROJECT_PILOT_CONFIG_INVALID');
  }
}

export function createPrivateEmailProjectGrant(deps: Dependencies) {
  const { pilotConfig, tenantId } = deps;
  if (!pilotConfig) return undefined;
  const pilot = parsePilot(pilotConfig);

  async function authorizeProject(context: AuthContext, conversationGroupId?: string) {
    if (
      context.tenantId !== tenantId ||
      context.riverUserId !== pilot.riverUserId ||
      context.leafUserId !== pilot.leafUserId
    ) {
      throw new FoundationError('SESSION_INVALID');
    }
    if (conversationGroupId !== undefined && conversationGroupId !== pilot.groupId)
      throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
    const room = await deps.foundation.getSavedRoom(context);
    if (
      room?.type !== 'single' ||
      room.state !== 'READY' ||
      room.groupIds.length !== 1 ||
      room.groupIds[0] !== pilot.groupId
    )
      throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
    const allowed = await deps.foundation.verifyUserGroupAccess(
      {
        tenantId: context.tenantId,
        userId: context.riverUserId,
        leafUserId: context.leafUserId,
      },
      pilot.groupId,
    );
    if (!allowed) throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
  }

  function isPilot(req: Request) {
    const principal: LeafEmailPrincipal | undefined = req.user;
    return (
      principal?.provider === 'leaf' &&
      principal._id?.toString() === pilot.riverUserId &&
      principal.idOnTheSource === pilot.leafUserId
    );
  }

  async function authorizeRequest(req: Request) {
    if (!isPilot(req)) return false;
    await authorizeProject(await deps.resolveContext(req));
    return true;
  }

  const gate =
    (standardGate: RequestHandler): RequestHandler =>
    (req, res, next) => {
      const route = req.path.toLowerCase().replace(/\/$/, '');
      const reviewMode =
        /^(?:GET|PATCH) \/email\/private\/mailboxes\/[a-f0-9]{24}\/review-mode$/.test(
          `${req.method} ${route}`,
        );
      if (!privateEmailRoutes.has(`${req.method} ${route}`) && !reviewMode)
        return standardGate(req, res, next);

      return deps.requireAuth(req, res, (error) => {
        if (error) return next(error);
        if (!isPilot(req)) return standardGate(req, res, next);
        res.setHeader('Cache-Control', 'no-store');
        void authorizeRequest(req).then(
          () => next(),
          (failure: unknown) => {
            if (failure instanceof FoundationError && failure.code === 'SESSION_INVALID') {
              res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
              return;
            }
            sendLeafFeatureError(res, failure);
          },
        );
      });
    };

  return {
    gate,
    authorizeProject,
    authorizeRequest,
    mailboxAddressForOwner: (owner: { tenantId: string; userId: string }) =>
      owner.tenantId === tenantId && owner.userId === pilot.riverUserId
        ? pilot.emailAddress
        : undefined,
  };
}
