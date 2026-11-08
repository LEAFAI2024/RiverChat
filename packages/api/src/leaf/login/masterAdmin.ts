import { z } from 'zod';
import type { Request, RequestHandler } from 'express';

const bodySchema = z.object({ agentId: z.string().trim().min(1).max(256) }).strict();

export interface MasterAdminDependencies {
  read: () => Promise<string | null>;
  save: (agentId: string) => Promise<void>;
  canManageSettings: (req: Request) => boolean;
  canConfigureAgent: (req: Request, agentId: string) => Promise<boolean>;
  reportFailure: () => void;
}

/** Authentication and management capability are enforced by the mounting admin route. */
export function createMasterAdminHandlers(deps: MasterAdminDependencies): {
  read: RequestHandler;
  save: RequestHandler;
} {
  return {
    read: async (req, res) => {
      try {
        if (!deps.canManageSettings(req)) {
          res.sendStatus(403);
          return;
        }
        res.set('Cache-Control', 'private, no-store');
        res.json({ agentId: await deps.read() });
      } catch {
        deps.reportFailure();
        res.status(503).json({ error_code: 'MASTER_SETTINGS_UNAVAILABLE' });
      }
    },
    save: async (req, res) => {
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success || parsed.data.agentId !== req.body.agentId) {
        res.status(400).json({ error_code: 'MASTER_SETTINGS_INVALID' });
        return;
      }
      try {
        if (!deps.canManageSettings(req)) {
          res.sendStatus(403);
          return;
        }
        if (!(await deps.canConfigureAgent(req, parsed.data.agentId))) {
          res.status(404).json({ error_code: 'MASTER_AGENT_NOT_FOUND' });
          return;
        }
        await deps.save(parsed.data.agentId);
        res.set('Cache-Control', 'private, no-store');
        res.json({ agentId: parsed.data.agentId });
      } catch {
        deps.reportFailure();
        res.status(503).json({ error_code: 'MASTER_SETTINGS_UNAVAILABLE' });
      }
    },
  };
}
