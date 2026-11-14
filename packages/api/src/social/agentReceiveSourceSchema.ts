import { z } from 'zod';

const text = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => v.trim() === v);
const messageId = text.refine((v) => v.length <= 128);
const scopes = {
  projectId: text.nullable(),
  projectScope: z.enum(['project', 'individual', 'unscoped']),
  organizationId: text.nullable(),
  organizationScope: z.enum(['organization', 'individual', 'unscoped']),
};
const scoped: (v: {
  projectId: string | null;
  projectScope: string;
  organizationId: string | null;
  organizationScope: string;
}) => boolean = (v) =>
  (v.projectScope === 'project') === (v.projectId !== null) &&
  (v.organizationScope === 'organization') === (v.organizationId !== null);
type AgentSendAuthorization =
  | {
      agentId: string;
      definitionId: string;
      delegationId: string;
      agentRevision: number;
      delegateUserId: string;
      scope: 'send';
      projectScope: 'project' | 'individual' | 'unscoped';
      projectId: string | null;
    }
  | {
      mode: 'direct';
      agentId: string;
      definitionId: string;
      agentRevision: number;
      executionId: string;
      scope: 'send';
      projectScope: 'unscoped';
      projectId: null;
    };
const delegatedAuthorization: z.ZodType<Extract<AgentSendAuthorization, { delegationId: string }>> =
  z
    .object({
      agentId: text,
      definitionId: text,
      delegationId: text,
      agentRevision: z.number().int().safe().positive(),
      delegateUserId: text,
      scope: z.literal('send'),
      projectScope: scopes.projectScope,
      projectId: scopes.projectId,
    })
    .strict();
const directAuthorization: z.ZodType<Extract<AgentSendAuthorization, { mode: 'direct' }>> = z
  .object({
    mode: z.literal('direct'),
    agentId: text,
    definitionId: text,
    agentRevision: z.number().int().safe().positive(),
    executionId: text,
    scope: z.literal('send'),
    projectScope: z.literal('unscoped'),
    projectId: z.null(),
  })
  .strict();
const authorization: z.ZodType<AgentSendAuthorization> = z.union([
  delegatedAuthorization,
  directAuthorization,
]);
type AgentReceiveSender = {
  tenantId: string;
  address: string;
  principalId: string;
  principalType: 'person' | 'agent';
  subject: string;
  ownerUserId: string | null;
  projectId: string | null;
  projectScope: 'project' | 'individual' | 'unscoped';
  organizationId: string | null;
  organizationScope: 'organization' | 'individual' | 'unscoped';
  agentAuthorization: AgentSendAuthorization | null;
};
const sender: z.ZodType<AgentReceiveSender> = z
  .object({
    tenantId: text,
    address: text,
    principalId: text,
    principalType: z.enum(['person', 'agent']),
    subject: text,
    ownerUserId: text.nullable(),
    ...scopes,
    agentAuthorization: authorization.nullable(),
  })
  .strict()
  .refine(
    (v) =>
      scoped(v) &&
      (v.principalType === 'person'
        ? v.ownerUserId === null && v.agentAuthorization === null
        : v.agentAuthorization !== null &&
          ('mode' in v.agentAuthorization
            ? v.ownerUserId === null &&
              v.subject === v.principalId &&
              v.projectScope === 'unscoped' &&
              v.organizationScope === 'unscoped'
            : v.ownerUserId !== null &&
              v.agentAuthorization.delegateUserId === v.subject &&
              v.agentAuthorization.projectScope === v.projectScope &&
              v.agentAuthorization.projectId === v.projectId)),
  );
const recipient: z.ZodType<{
  messageId: string;
  tenantId: string;
  address: string;
  principalId: string;
  principalType: 'person' | 'agent';
  ownerUserId: string | null;
  projectId: string | null;
  projectScope: 'project' | 'individual' | 'unscoped';
  organizationId: string | null;
  organizationScope: 'organization' | 'individual' | 'unscoped';
}> = z
  .object({
    messageId,
    tenantId: text,
    address: text,
    principalId: text,
    principalType: z.enum(['person', 'agent']),
    ownerUserId: text.nullable(),
    ...scopes,
  })
  .strict()
  .refine(
    (v) =>
      scoped(v) &&
      (v.principalType === 'person'
        ? v.ownerUserId === null
        : v.ownerUserId !== null ||
          (v.projectScope === 'unscoped' && v.organizationScope === 'unscoped')),
  );

export const messageAuthorizationSchema: z.ZodType<{
  schemaVersion: 1;
  messageId: string;
  authorizationPolicyVersion: string;
  sender: z.infer<typeof sender>;
}> = z
  .object({
    schemaVersion: z.literal(1),
    messageId,
    authorizationPolicyVersion: text,
    sender,
  })
  .strict();

/** Metadata is only a persisted Hub snapshot; current permissions require independent checks. */
export const agentReceiveSourceSchema: z.ZodType<{
  schemaVersion: 1;
  messageId: string;
  recipientBinding: z.infer<typeof recipient>;
  messageAuthorization: z.infer<typeof messageAuthorizationSchema>;
}> = z
  .object({
    schemaVersion: z.literal(1),
    messageId,
    recipientBinding: recipient,
    messageAuthorization: messageAuthorizationSchema,
  })
  .strict()
  .refine(
    (v) =>
      v.messageId === v.recipientBinding.messageId &&
      v.messageId === v.messageAuthorization.messageId,
  );
export type AgentReceiveSource = z.infer<typeof agentReceiveSourceSchema>;
