import { EModelEndpoint } from 'librechat-data-provider';
import { initializeModel, Providers } from '@librechat/agents';
import type { Agent, PrivateEmailDraftPreview } from 'librechat-data-provider';
import type { AppConfig, IUser } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { EndpointDbMethods, ServerRequest } from '~/types';
import type { CrsFactors } from '../../actionGovernance/crs';
import type { ManualDraftScope } from './draftManualSend';
import type { DraftModelConfig, ResolvedDraftModel } from './draftAgent';
import type { PrivateEmailRiskContent } from './sendRisk';
import { getProviderConfig } from '~/endpoints/config/providers';
import { resolveRequestTenantId } from '~/middleware/tenant';
import { createPrivateEmailRiskAssessor } from './sendRisk';
import { privateEmailRiskModelOptions } from './riskModel';
import { resolveConfigHeaders } from '~/utils/headers';
import { extractLibreChatParams } from '~/utils/llm';
import { createSafeUser } from '~/utils/env';

/** Agent selection must be resolved from an owner-checked conversation, never the HTTP body. */
type RiskResult = { quotation: 'yes' | 'no' | 'unknown'; factors: CrsFactors };
type ManualDraftRiskHost = (
  scope: ManualDraftScope,
  draft: PrivateEmailDraftPreview,
  content: PrivateEmailRiskContent,
  request?: Request,
) => Promise<RiskResult>;

export function createManualDraftRiskHost(deps: {
  resolveAuthorizedAgent: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    request: Request,
    config: DraftModelConfig,
  ) => Promise<ResolvedDraftModel | null>;
  db: EndpointDbMethods;
  loadConfig: (user: IUser) => Promise<AppConfig>;
}): ManualDraftRiskHost {
  return async (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    content: PrivateEmailRiskContent,
    request?: Request,
  ): Promise<RiskResult> => {
    if (!request) throw new Error('EMAIL_DRAFT_MODEL_UNAVAILABLE');
    const req = request as ServerRequest;
    if (!req.user || String(req.user.id) !== scope.userId)
      throw new Error('EMAIL_DRAFT_MODEL_UNAVAILABLE');
    const appConfig = req.config ?? (await deps.loadConfig(req.user));
    const agent = await deps.resolveAuthorizedAgent(scope, draft, request, appConfig);
    if (!agent?.model || !agent.provider) throw new Error('EMAIL_DRAFT_MODEL_UNAVAILABLE');
    const { getOptions, overrideProvider } = getProviderConfig({
      provider: agent.provider,
      appConfig,
    });
    const { modelOptions } = extractLibreChatParams({
      ...agent.model_parameters,
      model: agent.model,
    } as Parameters<typeof extractLibreChatParams>[0]);
    const options = await getOptions({
      runtime: {
        appConfig,
        user: req.user,
        requestBody: { conversationId: draft.conversationId },
      },
      endpoint: agent.provider,
      model_parameters: { ...modelOptions, model: agent.model },
      db: deps.db,
    });
    let provider = options.provider ?? overrideProvider;
    const azureConfig = options.llmConfig as typeof options.llmConfig & {
      azureOpenAIApiInstanceName?: string;
    };
    if (
      agent.provider === EModelEndpoint.azureOpenAI &&
      azureConfig.azureOpenAIApiInstanceName == null
    )
      provider = Providers.OPENAI;
    const clientOptions = privateEmailRiskModelOptions(options.llmConfig);
    resolveConfigHeaders({
      llmConfig: clientOptions,
      user: createSafeUser(req.user),
      tenantId: resolveRequestTenantId(req),
      body: { conversationId: draft.conversationId },
    });
    const model = initializeModel({ provider: provider as Agent['provider'], clientOptions });
    return createPrivateEmailRiskAssessor({
      invoke: (messages, signal) => model.invoke(messages, { signal }),
    })(content);
  };
}
