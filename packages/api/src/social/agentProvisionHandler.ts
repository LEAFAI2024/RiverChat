import { z } from 'zod';
import type { Request, Response } from 'express';
import type { HubResolverConfig, VerifyHubResolverToken } from './resolver';
import type { PlatformAgentMapping } from './agentProvision';
import type { OpenIMClientConfig } from './openim';
import { createSocialAgentProvisioner } from './agentProvision';
import { createOpenIMClient } from './openim';
import { hasValidExpiry } from './resolver';

const bodySchema = z
  .object({
    groupId: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => value.trim() === value),
    definitionId: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => value.trim() === value),
  })
  .strict();

/** Mount only after native authentication, ban, tenant and same-origin middleware. */
export function createSocialAgentProvisionHandler(input: {
  db: Parameters<typeof createSocialAgentProvisioner>[0]['agents'] &
    Parameters<typeof createSocialAgentProvisioner>[0]['addresses'];
  principals?: Parameters<typeof createSocialAgentProvisioner>[0]['principals'];
  getOpenIMConfig: () => OpenIMClientConfig | undefined;
  resolveAuthority?: (
    request: Request,
    groupId: string,
    definitionId: string,
  ) => ReturnType<Parameters<typeof createSocialAgentProvisioner>[0]['resolveAuthority']>;
  logFailure: (code: string) => void;
}) {
  return async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const socialRequest = req as Request & { user?: { id?: unknown } };
    const user = socialRequest.user;
    if (!user || typeof user.id !== 'string' || !user.id) {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    const ownerUserId = user.id;
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_SOCIAL_AGENT_REQUEST' });
      return;
    }
    if (!input.resolveAuthority) {
      res.status(503).json({ code: 'SOCIAL_AGENT_AUTHORITY_UNAVAILABLE' });
      return;
    }
    if (!input.principals) {
      res.status(503).json({ code: 'SOCIAL_AGENT_PRINCIPAL_STORE_UNAVAILABLE' });
      return;
    }
    const config = input.getOpenIMConfig();
    if (!config) {
      res.status(503).json({ code: 'SOCIAL_AGENT_UNAVAILABLE' });
      return;
    }
    try {
      const resolve = input.resolveAuthority;
      const provision = createSocialAgentProvisioner({
        resolveAuthority: async () => {
          if (socialRequest.user !== user || user.id !== ownerUserId) return null;
          const authority = await resolve(req, parsed.data.groupId, parsed.data.definitionId);
          if (
            !authority ||
            authority.ownerUserId !== ownerUserId ||
            authority.definitionId !== parsed.data.definitionId
          )
            return null;
          return authority;
        },
        agents: input.db,
        principals: input.principals,
        addresses: input.db,
        openIM: createOpenIMClient(config),
      });
      const result = await provision();
      res.status(200).json(result);
    } catch (error) {
      const code =
        error instanceof Error && error.message === 'SOCIAL_AGENT_UNAUTHORIZED'
          ? 'SOCIAL_AGENT_UNAUTHORIZED'
          : 'SOCIAL_AGENT_UNAVAILABLE';
      try {
        input.logFailure(code);
      } catch {
        /* Logging cannot change the response. */
      }
      res.status(code === 'SOCIAL_AGENT_UNAUTHORIZED' ? 403 : 503).json({ code });
    }
  };
}

const platformAgentBodySchema = z
  .object({
    tenantId: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => value.trim() === value),
    agentId: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => value.trim() === value),
  })
  .strict();

/** Hub service-token route for registering an existing ownerless Agent identity. */
export function createPlatformSocialAgentProvisionHandler(input: {
  getConfig: () => HubResolverConfig | undefined;
  verifyToken: VerifyHubResolverToken;
  provision?: (selector: { tenantId: string; agentId: string }) => Promise<PlatformAgentMapping>;
  logFailure: (code: string) => void;
}) {
  return async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const config = input.getConfig();
    if (!config) {
      res.status(503).json({ code: 'SOCIAL_AGENT_REGISTRATION_UNAVAILABLE' });
      return;
    }
    const match = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    let token;
    try {
      token = await input.verifyToken(match[1], config);
    } catch {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    if (
      token.sub !== config.subject ||
      !hasValidExpiry(token, Math.floor(Date.now() / 1000)) ||
      typeof token.scope !== 'string' ||
      !token.scope.split(/\s+/).includes('riverchat.agent.provision')
    ) {
      res.status(403).json({ code: 'FORBIDDEN' });
      return;
    }
    const parsed = platformAgentBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_SOCIAL_AGENT_REQUEST' });
      return;
    }
    try {
      if (!input.provision) {
        res.status(503).json({ code: 'SOCIAL_AGENT_REGISTRATION_UNAVAILABLE' });
        return;
      }
      const mapping = await input.provision(parsed.data);
      res.status(200).json(mapping);
    } catch (error) {
      const knownCodes: readonly string[] = [
        'SOCIAL_PLATFORM_AGENT_UNAUTHORIZED',
        'SOCIAL_PLATFORM_AGENT_NOT_FOUND',
        'SOCIAL_PLATFORM_AGENT_CONFLICT',
        'SOCIAL_PLATFORM_AGENT_ADDRESS_CONFLICT',
      ];
      const code =
        error instanceof Error && knownCodes.includes(error.message)
          ? error.message
          : 'SOCIAL_AGENT_REGISTRATION_UNAVAILABLE';
      try {
        input.logFailure(code);
      } catch {
        /* Logging cannot change the response. */
      }
      let status = 503;
      if (code === 'SOCIAL_PLATFORM_AGENT_NOT_FOUND') status = 404;
      else if (code === 'SOCIAL_PLATFORM_AGENT_UNAUTHORIZED') status = 403;
      res.status(status).json({ code });
    }
  };
}
