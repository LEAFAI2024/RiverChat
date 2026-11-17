import type { HubSubmitRequest, HubSubmitResult } from './hubSubmitV2';
import type { DirectAgentSendEvidence } from './agentSendIssuer';
import { createDirectAgentSendIssuer } from './agentSendIssuer';
import { createHubV2Submit } from './hubSubmitV2';
import { getHubOidcKey } from './oidc';

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;

/** Sends one message as a live ownerless Agent execution. The host must bind the Hub execution ID
 * to a server-validated Master tool-call invocation and recheck current sender/recipient authority.
 * The ID identifies this send action; it does not prove a persisted model run completed. */
export function createHubDirectAgentSender(input: {
  baseUrl: string;
  tenantId: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  workloadId: string;
  fetch?: Fetch;
  loadAuthorizedEvidence: (
    workloadId: string,
    request: HubSubmitRequest,
  ) => Promise<DirectAgentSendEvidence | null>;
}) {
  const key = getHubOidcKey(input.env);
  const fetchImpl = input.fetch ?? fetch;
  if (
    !key ||
    !input.tenantId ||
    !input.workloadId ||
    input.workloadId.trim() !== input.workloadId ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 100 ||
    input.timeoutMs > 30_000
  )
    throw new Error('HUB_DIRECT_AGENT_SEND_UNAVAILABLE');

  const issue = createDirectAgentSendIssuer<string>({
    issuer: 'urn:leaf:riverchat-social',
    audience: 'leaf-messenger-hub-agent-send',
    ordinaryAudience: 'leaf-messenger-hub',
    privateKey: input.env.SOCIAL_HUB_OIDC_PRIVATE_KEY!.replace(/\\n/g, '\n'),
    keyId: key.keyId,
    ttlSeconds: 45,
    loadAuthorizedEvidence: async (workloadId, request) => {
      if (workloadId !== input.workloadId || request.recipient.tenantId !== input.tenantId)
        return null;
      return input.loadAuthorizedEvidence(workloadId, request);
    },
  });
  return async (request: HubSubmitRequest): Promise<HubSubmitResult> => {
    const token = await issue(input.workloadId, request);
    const submit = createHubV2Submit({
      baseUrl: input.baseUrl,
      timeoutMs: input.timeoutMs,
      getSenderToken: async () => token,
      fetch: fetchImpl,
    });
    return submit(request);
  };
}
