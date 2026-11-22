import type { Request } from 'express';
import type { createPrivateEmailDraftRequestPort } from './draftRequest';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailSendAssistantPort } from './sendMcp';
import type { PrivateEmailSendContent } from './sendApproval';
import type { CrsFactors } from '../../actionGovernance/crs';
import type { PrivateEmailCrsInvocationContext } from './sendRisk';

type DraftRequestDeps = Parameters<typeof createPrivateEmailDraftRequestPort>[0];

export type PrivateEmailSendContext = {
  projectId: string | null;
  conversationId: string;
  /** Host-owned response identity used by the native approval registry. */
  response: object;
  assessContent: (
    content: PrivateEmailSendContent,
    context: PrivateEmailCrsInvocationContext,
    signal?: AbortSignal,
  ) => Promise<{
    factors?: CrsFactors;
  }>;
};

export type PrivateEmailSendHost = (
  request: Request,
  readPort: PrivateEmailAssistantPort,
  context: PrivateEmailSendContext,
) => PrivateEmailSendAssistantPort | undefined;

export type PrivateEmailDraftHost = Omit<
  DraftRequestDeps,
  'readPort' | 'authorizeCreate' | 'authorizeUpdate' | 'resolveScope'
> & {
  authorizeCreate: (request: Request) => Promise<void>;
  authorizeUpdate?: (request: Request) => Promise<void>;
  resolveScope: (
    request: Request,
    ...args: Parameters<DraftRequestDeps['resolveScope']>
  ) => ReturnType<DraftRequestDeps['resolveScope']>;
};
