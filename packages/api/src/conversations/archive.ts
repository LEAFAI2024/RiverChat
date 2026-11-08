import { logger } from '@librechat/data-schemas';

import type { ConversationMethods } from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { ServerRequest } from '~/types';

type ArchiveAllHandlerDependencies = Pick<ConversationMethods, 'archiveAllConvos'>;

/** A fixed assistant's history must survive ordinary chat deletion actions. */
export function protectLeafAssistantFromDeletion(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  if (req.user?.provider !== 'leaf') return next();
  if (typeof res.locals.leafMasterConversation !== 'boolean') {
    res.status(503).json({ error: 'MASTER_BINDING_UNAVAILABLE' });
    return;
  }
  if (res.locals.leafMasterConversation || res.locals.leafSpecialAgentId) {
    res.status(403).json({ error: 'ASSISTANT_DELETE_FORBIDDEN' });
    return;
  }
  next();
}

/** Fixed assistant conversations cannot be archived by a user. */
export function protectLeafMasterFromArchive(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  const body = req.body as { arg?: { isArchived?: boolean } } | undefined;
  if (req.user?.provider !== 'leaf' || body?.arg?.isArchived !== true) {
    next();
    return;
  }
  if (typeof res.locals.leafMasterConversation !== 'boolean') {
    res.status(503).json({ error: 'MASTER_BINDING_UNAVAILABLE' });
    return;
  }
  if (res.locals.leafMasterConversation) {
    res.status(403).json({ error: 'MASTER_ARCHIVE_FORBIDDEN' });
    return;
  }
  if (typeof res.locals.leafSpecialAgentId === 'string' && res.locals.leafSpecialAgentId) {
    res.status(403).json({ error: 'SPECIAL_AGENT_ARCHIVE_FORBIDDEN' });
    return;
  }
  next();
}

export function createArchiveAllHandler(
  deps: ArchiveAllHandlerDependencies,
): (req: ServerRequest, res: Response) => Promise<Response> {
  return async function archiveAllHandler(req: ServerRequest, res: Response): Promise<Response> {
    try {
      const result = await deps.archiveAllConvos(req.user!.id);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('Error archiving all conversations', error);
      return res.status(500).send('Error archiving all conversations');
    }
  };
}
