import type { Request, RequestHandler, Response } from 'express';

type Binding = { agentId: string; conversationId: string };
type Conversation = {
  user?: unknown;
  tenantId?: string | null;
  agent_id?: string;
  isArchived?: boolean;
};

export function createSocialMasterRecipientsHandler(deps: {
  capture: (req: Request, res: Response, id: string) => Promise<boolean>;
  list: (req: Request, res: Response) => Promise<Binding[]>;
  userId: () => string | undefined;
  tenantId: () => string | undefined;
  getConversation: (userId: string, id: string) => Promise<Conversation | null>;
  reportFailure: () => void;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const userId = deps.userId();
      const tenantId = deps.tenantId();
      if (!userId || !tenantId) {
        res.status(403).json({ error: 'SOCIAL_IDENTITY_CONTEXT_REQUIRED' });
        return;
      }
      if (!(await deps.capture(req, res, req.params.conversationId))) return;
      const bindings = await deps.list(req, res);
      const conversations = await Promise.all(
        bindings.map((binding) => deps.getConversation(userId, binding.conversationId)),
      );
      res.json({
        agents: bindings.flatMap((binding, index) => {
          const conversation = conversations[index];
          if (
            !conversation ||
            conversation.isArchived ||
            String(conversation.user) !== userId ||
            conversation.tenantId !== tenantId ||
            conversation.agent_id !== binding.agentId
          )
            return [];
          return [{ agentId: binding.agentId }];
        }),
      });
    } catch {
      deps.reportFailure();
      res.status(503).json({ error: 'SOCIAL_MASTER_UNAVAILABLE' });
    }
  };
}
