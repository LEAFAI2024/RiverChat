import { z } from 'zod';
import type { Response } from 'express';
import type { ScopedRoomInviteScope } from './members';
import type { ServerRequest } from '~/types';
import { createOpenIMClient, OpenIMError, type OpenIMClientConfig } from './openim';
import { inviteSocialRoomMembers, SocialMemberError } from './members';
import { SocialSessionError } from './session';

type SocialRequest = ServerRequest & {
  user: ServerRequest['user'] & { id: string };
  params: { roomId: string };
};

const inviteMembersBodySchema = z
  .object({
    userIds: z
      .array(z.string().regex(/^[0-9a-fA-F]{24}$/))
      .min(1)
      .max(50),
  })
  .strict();

export function createSocialRoomMembersHandler(deps: {
  db: Parameters<typeof inviteSocialRoomMembers>[0]['db'];
  getUserProfile: (
    req: SocialRequest,
    userId: string,
    scope?: Pick<ScopedRoomInviteScope, 'tenantId'>,
  ) => ReturnType<Parameters<typeof inviteSocialRoomMembers>[0]['getUserProfile']>;
  getOpenIMConfig: () => OpenIMClientConfig | undefined;
  authorizeRoom?: (
    req: SocialRequest,
    roomId: string,
    action: 'invite',
    scope?: ScopedRoomInviteScope,
  ) => Promise<boolean>;
  authorizeInvitees?: (
    req: SocialRequest,
    roomId: string,
    userIds: string[],
    scope: ScopedRoomInviteScope,
  ) => Promise<boolean>;
  withProjectMembershipLock?: <T>(
    userId: string,
    scope: ScopedRoomInviteScope,
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
  logError: (message: string) => void;
}) {
  return async (req: SocialRequest, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const parsedBody = inviteMembersBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ code: 'SOCIAL_MEMBER_REQUEST_INVALID' });
      return;
    }
    if (typeof req.user?.id !== 'string') {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    if (typeof deps.authorizeRoom !== 'function') {
      res.status(503).json({ code: 'SOCIAL_SCOPE_NOT_CONFIGURED' });
      return;
    }
    const config = deps.getOpenIMConfig();
    if (!config) {
      res.status(503).json({ code: 'SOCIAL_NOT_CONFIGURED' });
      return;
    }

    try {
      if ((await deps.authorizeRoom(req, req.params.roomId, 'invite')) !== true) {
        res.status(403).json({ code: 'SOCIAL_ROOM_ACCESS_DENIED' });
        return;
      }
      const result = await inviteSocialRoomMembers({
        roomId: req.params.roomId,
        actorUserId: req.user.id,
        invitedUserIds: parsedBody.data.userIds,
        getUserProfile: (userId, scope) => deps.getUserProfile(req, userId, scope),
        verifyInvitees: (userIds, scope) =>
          deps.authorizeInvitees?.(req, req.params.roomId, userIds, scope) ??
          Promise.resolve(false),
        revalidateRoomAccess: (scope) =>
          deps.authorizeRoom?.(req, req.params.roomId, 'invite', scope) ?? Promise.resolve(false),
        withProjectMembershipLock: deps.withProjectMembershipLock
          ? (userId, scope, operation) => deps.withProjectMembershipLock!(userId, scope, operation)
          : undefined,
        db: deps.db,
        openIM: createOpenIMClient(config),
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof SocialMemberError) {
        let status = 502;
        switch (error.code) {
          case 'SOCIAL_ROOM_NOT_FOUND':
          case 'SOCIAL_MEMBER_NOT_FOUND':
            status = 404;
            break;
          case 'SOCIAL_ROOM_ACCESS_DENIED':
            status = 403;
            break;
          case 'SOCIAL_PROFILE_INCOMPLETE':
            status = 422;
            break;
          case 'SOCIAL_MEMBER_CONFLICT':
            status = 409;
            break;
          case 'SOCIAL_SCOPED_INVITES_NOT_AVAILABLE':
            status = 503;
            break;
        }
        res.status(status).json({ code: error.code });
        return;
      }
      if (error instanceof SocialSessionError) {
        let status = 503;
        switch (error.code) {
          case 'SOCIAL_PROFILE_INCOMPLETE':
            status = 422;
            break;
          case 'SOCIAL_IDENTITY_CONFLICT':
            status = 409;
            break;
        }
        res.status(status).json({ code: error.code });
        return;
      }
      if (error instanceof OpenIMError) {
        deps.logError(`[Social] OpenIM member invitation failed: ${error.code}`);
        res.status(error.code === 'OPENIM_CONFIGURATION_INVALID' ? 503 : 502).json({
          code: 'SOCIAL_MEMBER_INVITE_FAILED',
        });
        return;
      }
      deps.logError('[Social] Member invitation persistence failed');
      res.status(500).json({ code: 'SOCIAL_MEMBER_INVITE_FAILED' });
    }
  };
}
