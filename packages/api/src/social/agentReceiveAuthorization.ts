import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import type { RequestHandler } from 'express';
import type { HubResolverConfig, VerifyHubResolverToken } from './resolver';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import { messageAuthorizationSchema } from './agentReceiveSourceSchema';
import { hasValidExpiry } from './resolver';

const text = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => v.trim() === v);
const scope = z.enum(['organization', 'individual', 'unscoped']);
const projectScope = z.enum(['project', 'individual', 'unscoped']);
const bindingBase = z
  .object({
    agentDefinitionId: text,
    agentInstanceId: text,
    messageId: text,
    organizationId: text.nullable(),
    organizationScope: scope,
    principalId: text,
    principalType: z.literal('agent'),
    projectId: text.nullable(),
    projectScope,
    recipient: text,
    socialAgentRevision: z.number().int().positive().safe(),
    tenantId: text,
  })
  .strict();
const delegatedBinding = bindingBase
  .extend({
    delegationId: text,
    ownerUserId: text,
  })
  .strict()
  .refine(
    (v) =>
      (v.organizationScope === 'organization') === (v.organizationId !== null) &&
      (v.projectScope === 'project') === (v.projectId !== null),
  );
const directBinding = bindingBase
  .extend({
    mode: z.literal('direct'),
    organizationId: z.null(),
    organizationScope: z.literal('unscoped'),
    ownerUserId: z.null(),
    projectId: z.null(),
    projectScope: z.literal('unscoped'),
    workloadId: text,
  })
  .strict();
export type AgentReceiveBinding =
  | {
      agentDefinitionId: string;
      agentInstanceId: string;
      delegationId: string;
      messageId: string;
      organizationId: string | null;
      organizationScope: 'organization' | 'individual' | 'unscoped';
      ownerUserId: string;
      principalId: string;
      principalType: 'agent';
      projectId: string | null;
      projectScope: 'project' | 'individual' | 'unscoped';
      recipient: string;
      socialAgentRevision: number;
      tenantId: string;
    }
  | {
      agentDefinitionId: string;
      agentInstanceId: string;
      messageId: string;
      mode: 'direct';
      organizationId: null;
      organizationScope: 'unscoped';
      ownerUserId: null;
      principalId: string;
      principalType: 'agent';
      projectId: null;
      projectScope: 'unscoped';
      recipient: string;
      socialAgentRevision: number;
      tenantId: string;
      workloadId: string;
    };
const bindingSchema: z.ZodType<AgentReceiveBinding> = z.union([delegatedBinding, directBinding]);
const requestSchema = z
  .object({
    action: z.literal('message.agent_receive'),
    binding: bindingSchema,
    messageAuthorization: messageAuthorizationSchema,
  })
  .strict()
  .refine((v) => v.binding.messageId === v.messageAuthorization.messageId);
/** The checker must independently resolve current canonical message, owner, instance, exact
 * delegation and policy. Input is a selector, never evidence; null means explicit denial. */
export type CheckAgentReceive = (
  selector: AgentReceiveBinding,
) => Promise<AgentReceiveBinding | null>;
export type CheckAgentReceiveSource = (
  selector: AgentReceiveBinding,
  messageAuthorization: AgentReceiveSource['messageAuthorization'],
) => Promise<AgentReceiveBinding | null>;

export function createAgentReceiveAuthorizationHandler(input: {
  getConfig: () => HubResolverConfig | undefined;
  verifyToken: VerifyHubResolverToken;
  checkSource?: CheckAgentReceiveSource;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const config = input.getConfig();
    if (!config) {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    const match = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    let token;
    try {
      token = await input.verifyToken(match[1], config);
    } catch {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    if (
      token.sub !== config.subject ||
      !hasValidExpiry(token, Math.floor(Date.now() / 1000)) ||
      typeof token.scope !== 'string' ||
      !token.scope.split(/\s+/).includes('riverchat.authorization.check')
    ) {
      res.status(403).json({ decision: 'deny' });
      return;
    }
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    if (!input.checkSource) {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    try {
      const actual = await input.checkSource(
        Object.freeze({ ...parsed.data.binding }),
        parsed.data.messageAuthorization,
      );
      if (actual === null) {
        res.status(403).json({ decision: 'deny' });
        return;
      }
      const validated = bindingSchema.safeParse(actual);
      if (!validated.success || !isDeepStrictEqual(validated.data, parsed.data.binding)) {
        res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
        return;
      }
      res.status(200).json({ decision: 'allow', binding: validated.data });
    } catch {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
    }
  };
}
