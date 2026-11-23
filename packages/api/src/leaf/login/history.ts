import { randomUUID } from 'node:crypto';
import { getRequestId } from '@librechat/data-schemas';
import type { Request, RequestHandler, Response } from 'express';
import type { LeafConversationStore } from './conversations';
import type { AuthContext } from '../foundation/types';
import type { LeafLoginBridge } from './bridge';
import { FoundationError } from '../foundation/types';
import { getLeafRequestSessionId } from './session';

interface HistoryLease {
  context: AuthContext;
  nativeUserId: string;
  conversationIds: string[];
  scopeKey: string;
  fixedIds: Set<string>;
  storageBindings: { conversationId: string; storageOwnerId: string }[];
}

type HistoryConversation = {
  conversationId?: string | null;
  user?: string;
  leafFixedAssistant?: boolean;
};

type PresentableConversation<T extends HistoryConversation> = T & { toObject?: () => T };

export interface LeafHistory {
  present: <T extends HistoryConversation>(
    res: Response,
    conversation: PresentableConversation<T>,
  ) => T;
  /** Request-scoped visibility for non-history consumers; undefined is native, [] is no access. */
  readableIds?: (req: Request) => Promise<string[] | undefined>;
  prepare: RequestHandler;
  ids: (res: Response) => string[] | undefined;
  listIds: (
    req: Request,
    res: Response,
    groupIds?: string[],
  ) => Promise<string[] | undefined | null>;
  storageBindings: (
    res: Response,
  ) => { conversationId: string; storageOwnerId: string }[] | undefined;
  storageOwnerId: (req: Request, res: Response, conversationId: string) => string | undefined;
  permits: (req: Request, res: Response, conversationId: string) => boolean;
  verify: (req: Request, res: Response) => Promise<boolean>;
}

interface HistoryOptions {
  ready: Promise<void>;
  bridge: Pick<LeafLoginBridge, 'context'>;
  conversations: Pick<LeafConversationStore, 'readableIds' | 'fixedConversationIds'>;
  /** Optional additional request-scoped restriction, never an authorization grant. */
  restrictIds?: (
    req: Request,
    context: AuthContext,
  ) => Promise<{
    ids: string[];
    scopeKey: string;
    mode: 'include' | 'exclude';
    storageBindings?: { conversationId: string; storageOwnerId: string }[];
  }>;
  getNativeUserId: (req: Request) => string;
  isLeafUser: (req: Request) => boolean;
  reportFailure: (
    code: string,
    diagnostic?: {
      subsystem: string;
      phase: string;
      request_id: string;
      request_method: string;
      request_path: string;
    },
  ) => void;
}

const leases = new WeakMap<Response, HistoryLease>();

function reject(res: Response, code: string): false {
  let status = 403;
  if (code === 'SESSION_INVALID' || code === 'AUTH_REAUTH_REQUIRED') status = 401;
  else if (code === 'LEAF_HISTORY_FAILED') status = 503;
  res.status(status).json({
    success: false,
    error_code: code,
    write_allowed: false,
  });
  return false;
}

function reportFailureSafely(options: HistoryOptions, code: string, req: Request): void {
  try {
    const requestPath =
      req.baseUrl === '/api/convos' || req.baseUrl === '/api/messages' ? req.baseUrl : 'unknown';
    options.reportFailure(code, {
      subsystem: 'conversation_history',
      phase: 'session_validation',
      request_id: getRequestId() ?? randomUUID(),
      request_method: req.method === 'GET' ? 'GET' : 'OTHER',
      // Allow only the fixed router mounts; never include dynamic route segments or query values.
      request_path: requestPath,
    });
  } catch (error) {
    try {
      console.error(
        '[leaf-integration-diagnostic]',
        JSON.stringify({ kind: error instanceof Error ? error.name : typeof error }),
      );
    } catch {
      // A diagnostic sink failure must not replace the original history failure.
    }
  }
}

export function createLeafHistory(options: HistoryOptions): LeafHistory {
  const read = async (req: Request): Promise<HistoryLease> => {
    await options.ready;
    const sessionId = getLeafRequestSessionId(req);
    if (typeof sessionId !== 'string') throw new FoundationError('SESSION_INVALID');
    const nativeUserId = options.getNativeUserId(req);
    const context = await options.bridge.context(nativeUserId, sessionId);
    const [groupIds, restricted, fixedIds] = await Promise.all([
      options.conversations.readableIds(context),
      options.restrictIds?.(req, context),
      options.conversations.fixedConversationIds(context),
    ]);
    if (options.getNativeUserId(req) !== nativeUserId) throw new FoundationError('SESSION_INVALID');
    if (!options.restrictIds)
      return {
        context,
        nativeUserId,
        conversationIds: groupIds,
        scopeKey: 'legacy',
        fixedIds: new Set(fixedIds),
        storageBindings: [],
      };
    if (
      !restricted ||
      !restricted.scopeKey ||
      !Array.isArray(restricted.ids) ||
      !['include', 'exclude'].includes(restricted.mode)
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const allBindings = restricted.storageBindings ?? [];
    const foreignIds = new Set(
      allBindings
        .filter(({ storageOwnerId }) => storageOwnerId !== nativeUserId)
        .map(({ conversationId }) => conversationId),
    );
    const allowed = new Set(restricted.ids.filter((id) => !foreignIds.has(id)));
    const storageBindings = allBindings.filter(
      ({ storageOwnerId }) => storageOwnerId === nativeUserId,
    );
    const authorizedIds = new Set(storageBindings.map(({ conversationId }) => conversationId));
    const conversationIds = groupIds.filter(
      (id) =>
        !foreignIds.has(id) && (restricted.mode === 'include' ? allowed.has(id) : !allowed.has(id)),
    );
    if (restricted.mode === 'include') {
      for (const id of allowed) {
        if (authorizedIds.has(id) && !conversationIds.includes(id)) conversationIds.push(id);
      }
    }
    return {
      context,
      nativeUserId,
      conversationIds,
      scopeKey: restricted.scopeKey,
      fixedIds: new Set(fixedIds),
      storageBindings,
    };
  };
  const failure = (req: Request, res: Response, error: Error): false => {
    const code = error instanceof FoundationError ? error.code : 'LEAF_HISTORY_FAILED';
    reportFailureSafely(options, code, req);
    return reject(res, code);
  };
  return {
    present: (res, conversation) => {
      const lease = leases.get(res);
      if (!lease) return conversation;
      const visible = conversation.toObject ? conversation.toObject() : { ...conversation };
      // Never trust a stored/client-submitted marker as assistant identity.
      visible.leafFixedAssistant = lease.fixedIds.has(conversation.conversationId ?? '');
      return visible;
    },
    readableIds: async (req) =>
      options.isLeafUser(req) ? (await read(req)).conversationIds : undefined,
    prepare: async (req, res, next) => {
      if (req.method !== 'GET' || !options.isLeafUser(req)) {
        next();
        return;
      }
      try {
        leases.set(res, await read(req));
        next();
      } catch (error) {
        failure(req, res, error instanceof Error ? error : new Error('LEAF_HISTORY_FAILED'));
      }
    },
    ids: (res) => leases.get(res)?.conversationIds,
    listIds: async (req, res, groupIds) => {
      if (!options.isLeafUser(req)) return undefined;
      const lease = leases.get(res);
      if (!lease) {
        reject(res, 'HISTORY_SCOPE_REQUIRED');
        return null;
      }
      if (!groupIds) return lease.conversationIds.filter((id) => !lease.fixedIds.has(id));
      try {
        const readable = await options.conversations.readableIds(lease.context, groupIds);
        const scoped = new Set(readable);
        return lease.conversationIds.filter((id) => scoped.has(id) && !lease.fixedIds.has(id));
      } catch (error) {
        failure(req, res, error instanceof Error ? error : new Error('LEAF_HISTORY_FAILED'));
        return null;
      }
    },
    storageBindings: (res) => leases.get(res)?.storageBindings,
    storageOwnerId: (req, res, conversationId) => {
      if (!options.isLeafUser(req)) return options.getNativeUserId(req);
      const lease = leases.get(res);
      if (!lease || !lease.conversationIds.includes(conversationId)) return undefined;
      return (
        lease.storageBindings.find((binding) => binding.conversationId === conversationId)
          ?.storageOwnerId ?? lease.nativeUserId
      );
    },
    permits: (req, res, conversationId) => {
      if (!options.isLeafUser(req)) return true;
      const lease = leases.get(res);
      if (!lease) return reject(res, 'HISTORY_SCOPE_REQUIRED');
      return lease.conversationIds.includes(conversationId)
        ? true
        : reject(res, 'CONVERSATION_SCOPE_NOT_USABLE');
    },
    verify: async (req, res) => {
      if (!options.isLeafUser(req)) return true;
      const lease = leases.get(res);
      if (!lease) return reject(res, 'HISTORY_SCOPE_REQUIRED');
      try {
        const current = await read(req);
        if (
          JSON.stringify(current.context) !== JSON.stringify(lease.context) ||
          current.nativeUserId !== lease.nativeUserId ||
          current.scopeKey !== lease.scopeKey ||
          JSON.stringify(current.conversationIds) !== JSON.stringify(lease.conversationIds)
        ) {
          return reject(res, 'HISTORY_SCOPE_CHANGED');
        }
        return true;
      } catch (error) {
        return failure(req, res, error instanceof Error ? error : new Error('LEAF_HISTORY_FAILED'));
      }
    },
  };
}
