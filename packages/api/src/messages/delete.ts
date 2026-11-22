import type { Request, Response } from 'express';
import { getSafeErrorMetadata } from '../utils/errors';

export type MessageDeleteFilter = {
  user: string;
  conversationId: string;
  messageId: string;
};

export type MessageDeleteResult =
  | { ok: true; deleted: boolean }
  | { ok: false; code: 'DAILY_LOG_REVOCATION_PURGE_FAILED' };

export interface MessageDeleteDependencies {
  getMessages: (filter: MessageDeleteFilter, select: string) => Promise<readonly unknown[]>;
  deleteMessages: (filter: MessageDeleteFilter) => Promise<unknown>;
  revokeDailyLogsForConversations: (
    userId: string,
    conversations: readonly { conversationId: string; tenantId?: string }[],
  ) => Promise<{ ok: true } | { ok: false }>;
}

/** Purge cached Daily Logs before removing a message that may be one of their sources. */
export async function revokeDailyLogsThenDeleteMessage(
  input: MessageDeleteFilter & { tenantId?: string },
  dependencies: MessageDeleteDependencies,
): Promise<MessageDeleteResult> {
  const { tenantId, ...filter } = input;
  const messages = await dependencies.getMessages(filter, 'messageId');
  if (messages.length === 0) return { ok: true, deleted: false };

  const revocation = await dependencies.revokeDailyLogsForConversations(input.user, [
    { conversationId: input.conversationId, ...(tenantId !== undefined && { tenantId }) },
  ]);
  if (!revocation.ok) return { ok: false, code: 'DAILY_LOG_REVOCATION_PURGE_FAILED' };

  await dependencies.deleteMessages(filter);
  return { ok: true, deleted: true };
}

type DeleteRequest = Request & {
  user: { id: string };
  params: Request['params'] & { conversationId: string; messageId: string };
};

export interface MessageDeleteHandlerDependencies extends MessageDeleteDependencies {
  getTenantId: (req: DeleteRequest) => string | undefined;
  rejectSubagentThreadWrite: (
    req: DeleteRequest,
    res: Response,
    conversationId: string,
  ) => Promise<boolean>;
  logError: (label: string, metadata: unknown) => void;
}

/** The Express route supplies infrastructure; deletion ordering and failure handling live here. */
export function createMessageDeleteHandler(dependencies: MessageDeleteHandlerDependencies) {
  return async (req: DeleteRequest, res: Response): Promise<void> => {
    try {
      const { conversationId, messageId } = req.params;
      if (await dependencies.rejectSubagentThreadWrite(req, res, conversationId)) return;

      const authorizedOwner = res.locals.leafMessageStorageOwnerId;
      const user = typeof authorizedOwner === 'string' ? authorizedOwner : req.user.id;
      const result = await revokeDailyLogsThenDeleteMessage(
        {
          user,
          conversationId,
          messageId,
          tenantId: dependencies.getTenantId(req),
        },
        dependencies,
      );
      if (!result.ok) {
        dependencies.logError('Daily Log revocation blocked message deletion', {
          code: result.code,
        });
        res.status(500).json({ error: 'Internal server error' });
        return;
      }
      res.status(204).send();
    } catch (error) {
      dependencies.logError('Error deleting message:', getSafeErrorMetadata(error));
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}
