import { logger } from '@librechat/data-schemas';
import type { IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';

const APPEARANCES = new Set([
  'original',
  'neutral',
  'happy',
  'playful',
  'angry',
  'sad',
  'focused',
  'sleepy',
  'crying',
  'tongue',
  'toothy',
  'bow',
  'flower',
  'glasses',
  'sunglasses',
  'cigarette',
  'hardhat',
  'headphones',
  'hat',
  'earring',
]);

export function createAgentAppearanceHandlers(deps: {
  getUserById: (id: string, fields?: string) => Promise<IUser | null>;
  updateUserAgentAppearance: (
    id: string,
    agentId: string,
    appearance: string,
  ) => Promise<IUser | null>;
}): {
  get: (req: ServerRequest, res: Response) => Promise<Response>;
  put: (req: ServerRequest, res: Response) => Promise<Response>;
  clear: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  async function get(req: ServerRequest, res: Response): Promise<Response> {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized' });
    res.setHeader('Cache-Control', 'no-store');
    try {
      const user = await deps.getUserById(req.user.id, '+agentAppearance');
      if (!user) return res.status(404).json({ message: 'User not found' });
      return res.status(200).json(user.agentAppearance ?? {});
    } catch {
      logger.error('[AgentAppearance] Failed to read preference');
      return res.status(500).json({ message: 'Unable to load appearance' });
    }
  }
  async function put(req: ServerRequest, res: Response): Promise<Response> {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized' });
    const agentId = (req.params as { agentId?: unknown } | undefined)?.agentId;
    const appearance = (req.body as { appearance?: unknown } | undefined)?.appearance;
    if (
      typeof agentId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(agentId) ||
      typeof appearance !== 'string' ||
      !APPEARANCES.has(appearance)
    ) {
      return res.status(400).json({ message: 'Invalid appearance' });
    }
    try {
      const user = await deps.updateUserAgentAppearance(req.user.id, agentId, appearance);
      if (!user) return res.status(409).json({ message: 'Unable to save appearance' });
      return res.status(200).json({ appearance });
    } catch {
      logger.error('[AgentAppearance] Failed to save preference');
      return res.status(500).json({ message: 'Unable to save appearance' });
    }
  }
  async function clear(req: ServerRequest, res: Response): Promise<Response> {
    if (!req.user?.id) return res.status(401).json({ message: 'Unauthorized' });
    try {
      const user = await deps.updateUserAgentAppearance(req.user.id, '__clear_all__', 'clear');
      if (!user) return res.status(404).json({ message: 'User not found' });
      return res.status(200).json({ cleared: true });
    } catch {
      logger.error('[AgentAppearance] Failed to clear preferences');
      return res.status(500).json({ message: 'Unable to clear appearances' });
    }
  }
  return { get, put, clear };
}
