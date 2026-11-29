import { DEFAULT_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS } from 'librechat-data-provider';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createOpenIMClient, OpenIMError, type OpenIMClientConfig } from './openim';
import { createSocialSession, SocialSessionError } from './session';

type SocialRequest = ServerRequest & {
  user: ServerRequest['user'] & {
    id: string;
    tenantId?: string;
    name?: string;
    avatar?: string;
  };
};

export function createSocialSessionHandler(deps: {
  db: Parameters<typeof createSocialSession>[0]['db'];
  getOpenIMConfig: () => OpenIMClientConfig | undefined;
  isUserBanned: (userId: string) => Promise<boolean>;
  logError: (message: string) => void;
}) {
  return async (req: SocialRequest, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const config = deps.getOpenIMConfig();
    if (!config) {
      res.status(503).json({ code: 'SOCIAL_NOT_CONFIGURED' });
      return;
    }
    if (
      typeof req.user?.id !== 'string' ||
      typeof req.user.name !== 'string' ||
      !req.user.name.trim() ||
      typeof req.user.tenantId !== 'string' ||
      !req.user.tenantId.trim()
    ) {
      res.status(422).json({ code: 'SOCIAL_PROFILE_INCOMPLETE' });
      return;
    }

    const userId = req.user.id;
    try {
      let initiallyBanned: boolean;
      try {
        initiallyBanned = await deps.isUserBanned(userId);
        if (typeof initiallyBanned !== 'boolean')
          throw new Error('SOCIAL_BAN_AUTHORITY_UNAVAILABLE');
      } catch {
        deps.logError('[Social] User ban authority unavailable');
        res.status(503).json({ code: 'SOCIAL_AUTHORITY_UNAVAILABLE' });
        return;
      }
      if (initiallyBanned || req.user?.id !== userId) {
        res.status(403).json({ code: 'SOCIAL_ACCESS_DENIED' });
        return;
      }
      const session = await createSocialSession({
        tenantId: req.user.tenantId,
        userId,
        nickname: req.user.name,
        faceURL: typeof req.user.avatar === 'string' ? req.user.avatar : '',
        db: deps.db,
        openIM: createOpenIMClient(config),
      });
      let banned: boolean;
      try {
        banned = await deps.isUserBanned(userId);
        if (typeof banned !== 'boolean') throw new Error('SOCIAL_BAN_AUTHORITY_UNAVAILABLE');
      } catch {
        deps.logError('[Social] User ban authority unavailable');
        res.status(503).json({ code: 'SOCIAL_AUTHORITY_UNAVAILABLE' });
        return;
      }
      if (banned || req.user?.id !== userId) {
        res.status(403).json({ code: 'SOCIAL_ACCESS_DENIED' });
        return;
      }
      res.status(200).json({
        ...session,
        connectionReadyTimeoutMs:
          req.config?.leafSocialRooms?.connectionReadyTimeoutMs ??
          DEFAULT_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS,
      });
    } catch (error) {
      if (error instanceof SocialSessionError) {
        const status = error.code === 'SOCIAL_PROFILE_INCOMPLETE' ? 422 : 409;
        res.status(status).json({ code: error.code });
        return;
      }
      if (error instanceof OpenIMError) {
        deps.logError(`[Social] OpenIM session request failed: ${error.code}`);
        res.status(error.code === 'OPENIM_CONFIGURATION_INVALID' ? 503 : 502).json({
          code: 'SOCIAL_SESSION_UNAVAILABLE',
        });
        return;
      }
      deps.logError('[Social] Identity persistence failed');
      res.status(500).json({ code: 'SOCIAL_SESSION_UNAVAILABLE' });
    }
  };
}
