import type { AppConfig } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { GetAppConfigOptions } from '~/app/service';
import { resolveMessagePageSize, sendMessageListError } from './list';

type Message = {
  messageId: string;
  conversationId: string;
  isCreatedByUser?: boolean;
  endpoint?: string;
  iconURL?: string;
  [field: string]: unknown;
};

type Conversation = { title?: string; model?: string; subagentThread?: unknown };
type ListRequest = Request & { user: { id: string } };
type MessageFilter = {
  user: string;
  conversationId?: string | { $in: string[] };
  messageId?: string | { $in: string[] };
};
type ReadResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

function settled<T>(value: Promise<T>): Promise<ReadResult<T>> {
  return Promise.resolve(value).then(
    (result) => ({ ok: true, value: result }),
    (error: unknown) => ({ ok: false, error }),
  );
}

export interface MessageListDeps {
  getAppConfig: (options: GetAppConfigOptions) => Promise<AppConfig | undefined>;
  getAppConfigOptionsFromUser: (user: ListRequest['user']) => GetAppConfigOptions;
  getConvoOwnership: (user: string, conversationId: string) => Promise<Conversation | null>;
  getMessages: (filter: MessageFilter, select: string) => Promise<Message[]>;
  getMessagesByCursor: (
    filter: MessageFilter,
    options: {
      sortField: string;
      sortOrder: 1 | -1;
      limit: number;
      cursor: string | null;
      select: string;
    },
  ) => Promise<{
    messages: Message[];
    nextCursor: string | null;
    oppositeCursor?: string | null;
  }>;
  searchMessages: (
    search: string,
    options: { filter: string; limit: number },
    hydrate: boolean,
  ) => Promise<{ hits?: Message[] }>;
  getConvosQueried: (
    user: string,
    messages: Message[],
    cursor: string | null,
    pageSize: number,
    allowedIds?: string[],
  ) => Promise<{ convoMap: Record<string, Conversation>; nextCursor: unknown }>;
  canReadActiveJobConversation: (req: ListRequest, conversationId: string) => Promise<boolean>;
  prepareToolCallPreviews: (
    req: ListRequest,
    deps: { getAppConfig: MessageListDeps['getAppConfig'] },
  ) => (messages: Message[]) => Promise<Message[]>;
  stripPrivateMessageFields: (message: Message) => Message;
  leafHistory: {
    permits: (req: ListRequest, res: Response, conversationId: string) => boolean;
    verify: (req: ListRequest, res: Response) => Promise<boolean>;
    ids: (res: Response) => string[] | undefined;
  };
  select: string;
  searchLimit: number;
  logError: (label: string, error: unknown) => void;
}

/** The CJS router supplies infrastructure; authorization and request policy live here. */
export function createMessageListHandler(deps: MessageListDeps) {
  return async (req: ListRequest, res: Response): Promise<void> => {
    try {
      const user = req.user.id;
      const { conversationId, messageId, search } = req.query;
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
      const sortBy = req.query.sortBy;
      const sortDirection = req.query.sortDirection;
      const pageSizeRaw = req.query.pageSize;
      const parsedPageSize = typeof pageSizeRaw === 'string' ? parseInt(pageSizeRaw, 10) : NaN;
      let pageSize = Number.isFinite(parsedPageSize) && parsedPageSize > 0 ? parsedPageSize : 25;
      if (conversationId && !deps.leafHistory.permits(req, res, String(conversationId))) return;

      const sortField =
        typeof sortBy === 'string' && ['endpoint', 'createdAt', 'updatedAt'].includes(sortBy)
          ? sortBy
          : 'createdAt';
      const sortOrder: 1 | -1 = sortDirection === 'asc' ? 1 : -1;
      const previewToolCalls = deps.prepareToolCallPreviews(req, {
        getAppConfig: deps.getAppConfig,
      });
      let response: {
        messages: Message[];
        nextCursor: string | null;
        oppositeCursor?: string | null;
      };

      if (typeof conversationId === 'string') {
        const ownershipRead = settled(deps.getConvoOwnership(user, conversationId));
        const pageSizeResult = !messageId
          ? await settled(
              resolveMessagePageSize(
                pageSizeRaw,
                deps.getAppConfigOptionsFromUser(req.user),
                deps.getAppConfig,
              ),
            )
          : null;
        if (pageSizeResult?.ok) pageSize = pageSizeResult.value;

        /** Reads remain user-scoped and never expose server-private fields. */
        let directRead: Promise<ReadResult<Message[]>> | null = null;
        let pageRead: Promise<
          ReadResult<{
            messages: Message[];
            nextCursor: string | null;
            oppositeCursor?: string | null;
          }>
        > | null = null;
        if (typeof messageId === 'string') {
          directRead = settled(deps.getMessages({ conversationId, messageId, user }, deps.select));
        } else if (pageSizeResult?.ok) {
          pageRead = settled(
            deps.getMessagesByCursor(
              { conversationId, user },
              { sortField, sortOrder, limit: pageSize, cursor, select: deps.select },
            ),
          );
        }

        const ownership = await ownershipRead;
        if (!ownership.ok) throw ownership.error;
        const conversation = ownership.value;
        const canReadActiveJob =
          conversation == null &&
          !messageId &&
          (await deps.canReadActiveJobConversation(req, conversationId));
        if ((!conversation && !canReadActiveJob) || conversation?.subagentThread != null) {
          res.status(404).json({ error: 'Conversation not found' });
          return;
        }
        if (pageSizeResult && !pageSizeResult.ok) {
          if (!(await deps.leafHistory.verify(req, res))) return;
          throw pageSizeResult.error;
        }
        if (typeof messageId === 'string') {
          if (!directRead) throw new Error('Message read unavailable');
          const messagesResult = await directRead;
          if (!messagesResult.ok) throw messagesResult.error;
          const messages = messagesResult.value;
          response = {
            messages: await previewToolCalls(messages.length ? [messages[0]] : []),
            nextCursor: null,
          };
        } else {
          if (!pageRead) throw new Error('Message page read unavailable');
          const pageResult = await pageRead;
          if (!pageResult.ok) throw pageResult.error;
          const page = pageResult.value;
          response = { ...page, messages: await previewToolCalls(page.messages) };
        }
      } else if (conversationId) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      } else if (typeof search === 'string' && search !== '') {
        const searchResults = await deps.searchMessages(
          search,
          { filter: `user = "${user}"`, limit: Math.min(pageSize, deps.searchLimit) },
          true,
        );
        const messages = searchResults.hits ?? [];
        const allowedIds = deps.leafHistory.ids(res);
        const result = await deps.getConvosQueried(user, messages, cursor, pageSize, allowedIds);
        const messageIds: string[] = [];
        const cleanedMessages: Message[] = [];
        for (const message of messages) {
          if (result.convoMap[message.conversationId]) {
            messageIds.push(message.messageId);
            cleanedMessages.push(message);
          }
        }
        const dbMessages = await deps.getMessages(
          {
            user,
            messageId: { $in: messageIds },
            ...(allowedIds !== undefined && {
              conversationId: { $in: Object.keys(result.convoMap) },
            }),
          },
          deps.select,
        );
        const dbMessageMap: Record<string, Message> = {};
        for (const message of dbMessages) dbMessageMap[message.messageId] = message;
        const activeMessages: Message[] = [];
        for (const message of cleanedMessages) {
          const convo = result.convoMap[message.conversationId];
          const dbMessage = dbMessageMap[message.messageId];
          if (
            allowedIds !== undefined &&
            (!dbMessage || dbMessage.conversationId !== message.conversationId)
          ) {
            continue;
          }
          activeMessages.push({
            ...deps.stripPrivateMessageFields(message),
            title: convo.title,
            conversationId: message.conversationId,
            model: convo.model,
            isCreatedByUser: dbMessage?.isCreatedByUser,
            endpoint: dbMessage?.endpoint,
            iconURL: dbMessage?.iconURL,
          });
        }
        let nextCursor: string | null = null;
        if (allowedIds !== undefined) {
          if (result.nextCursor !== null && typeof result.nextCursor !== 'string') {
            throw new Error('Invalid authorized search cursor');
          }
          nextCursor = result.nextCursor;
        }
        response = {
          messages: activeMessages,
          nextCursor,
        };
      } else {
        response = { messages: [], nextCursor: null };
      }

      if (!(await deps.leafHistory.verify(req, res))) return;
      res.status(200).json(response);
    } catch (error) {
      sendMessageListError(res, error, deps.logError);
    }
  };
}
