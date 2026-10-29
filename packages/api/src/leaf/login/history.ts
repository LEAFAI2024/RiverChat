import type { Request, RequestHandler, Response } from 'express';
import type { LeafConversationStore } from './conversations';
import type { AuthContext } from '../foundation/types';
import type { LeafLoginBridge } from './bridge';
import { FoundationError } from '../foundation/types';
import { getLeafRequestSessionId } from './session';

interface HistoryLease {
  context: AuthContext;
  conversationIds: string[];
  scopeKey: string;
}

export interface LeafHistory {
  /** Request-scoped visibility for non-history consumers; undefined is native, [] is no access. */
  readableIds?: (req: Request) => Promise<string[] | undefined>;
  prepare: RequestHandler;
  ids: (res: Response) => string[] | undefined;
  permits: (req: Request, res: Response, conversationId: string) => boolean;
  verify: (req: Request, res: Response) => Promise<boolean>;
}

interface HistoryOptions {
  ready: Promise<void>;
  bridge: Pick<LeafLoginBridge, 'context'>;
  conversations: Pick<LeafConversationStore, 'readableIds'>;
  /** Optional additional request-scoped restriction, never an authorization grant. */
  restrictIds?: (
    req: Request,
    context: AuthContext,
  ) => Promise<{ ids: string[]; scopeKey: string; mode: 'include' | 'exclude' }>;
  getNativeUserId: (req: Request) => string;
  isLeafUser: (req: Request) => boolean;
  reportFailure: (code: string) => void;
}

const leases = new WeakMap<Response, HistoryLease>();

function reject(res: Response, code: string): false {
  let status = 403;
  if (code === 'SESSION_INVALID') status = 401;
  else if (code === 'LEAF_HISTORY_FAILED') status = 503;
  res.status(status).json({
    success: false,
    error_code: code,
    write_allowed: false,
  });
  return false;
}

function reportFailureSafely(options: HistoryOptions, code: string): void {
  try {
    options.reportFailure(code);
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
    const context = await options.bridge.context(options.getNativeUserId(req), sessionId);
    const [groupIds, restricted] = await Promise.all([
      options.conversations.readableIds(context),
      options.restrictIds?.(req, context),
    ]);
    if (!options.restrictIds) return { context, conversationIds: groupIds, scopeKey: 'legacy' };
    if (
      !restricted ||
      !restricted.scopeKey ||
      !Array.isArray(restricted.ids) ||
      !['include', 'exclude'].includes(restricted.mode)
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const allowed = new Set(restricted.ids);
    return {
      context,
      conversationIds: groupIds.filter((id) =>
        restricted.mode === 'include' ? allowed.has(id) : !allowed.has(id),
      ),
      scopeKey: restricted.scopeKey,
    };
  };
  const failure = (res: Response, error: Error): false => {
    const code = error instanceof FoundationError ? error.code : 'LEAF_HISTORY_FAILED';
    reportFailureSafely(options, code);
    return reject(res, code);
  };
  return {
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
        failure(res, error instanceof Error ? error : new Error('LEAF_HISTORY_FAILED'));
      }
    },
    ids: (res) => leases.get(res)?.conversationIds,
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
          current.scopeKey !== lease.scopeKey ||
          JSON.stringify(current.conversationIds) !== JSON.stringify(lease.conversationIds)
        ) {
          return reject(res, 'HISTORY_SCOPE_CHANGED');
        }
        return true;
      } catch (error) {
        return failure(res, error instanceof Error ? error : new Error('LEAF_HISTORY_FAILED'));
      }
    },
  };
}
