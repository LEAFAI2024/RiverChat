import { z } from 'zod';
import { apiBaseUrl, EModelEndpoint, request } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';

const response = z.object({
  conversationId: z.string().uuid(),
  endpoint: z.enum([EModelEndpoint.agents, EModelEndpoint.openAI]),
  agent_id: z.string().optional(),
  model: z.string().min(1),
});
type BootstrappedConversation = Omit<TConversation, keyof z.infer<typeof response>> &
  z.infer<typeof response>;

export async function bootstrapVoiceConversation(
  endpoint: EModelEndpoint.agents | EModelEndpoint.openAI,
  agentId: string | undefined,
  model: string,
  groupId: string,
  requestId: string,
  signal: AbortSignal,
): Promise<BootstrappedConversation> {
  if (
    (endpoint === EModelEndpoint.agents && !agentId?.trim()) ||
    !model.trim() ||
    !/^[1-9]\d*$/.test(groupId)
  )
    throw new Error('VOICE_BOOTSTRAP_REQUEST_INVALID');
  const raw = await request.post(
    `${apiBaseUrl()}/api/convos/voice-bootstrap`,
    {
      endpoint,
      ...(endpoint === EModelEndpoint.agents ? { agent_id: agentId } : {}),
      model,
      leafRoom: { type: 'single', groupIds: [groupId] },
    },
    { signal, timeout: 30000, headers: { 'X-Request-ID': requestId } },
  );
  const parsed = response.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.endpoint !== endpoint ||
    parsed.data.agent_id !== (endpoint === EModelEndpoint.agents ? agentId : undefined) ||
    parsed.data.model !== model
  )
    throw new Error('VOICE_BOOTSTRAP_RESPONSE_INVALID');
  return raw as BootstrappedConversation;
}

type Pending = {
  principalId: string;
  groupId: string;
  conversationId: string;
  agentId: string | null;
  model: string;
  endpoint: string;
  expiresAt: number;
};
let pending: Pending | undefined;

export function armVoiceBootstrap(
  principalId: string,
  groupId: string,
  conversationId: string,
  agentId: string | null,
  model: string,
  endpoint: string,
) {
  pending = {
    principalId,
    groupId,
    conversationId,
    agentId,
    model,
    endpoint,
    expiresAt: Date.now() + 30000,
  };
}

export function consumeVoiceBootstrap(
  principalId: string,
  groupId: string,
  conversationId: string,
  agentId: string | null,
  model: string,
  endpoint: string,
) {
  const current = pending;
  if (!current) return false;
  if (Date.now() >= current.expiresAt) {
    pending = undefined;
    return false;
  }
  if (
    current.principalId !== principalId ||
    current.groupId !== groupId ||
    current.conversationId !== conversationId ||
    current.agentId !== agentId ||
    current.model !== model ||
    current.endpoint !== endpoint
  )
    return false;
  pending = undefined;
  return true;
}

export function clearVoiceBootstrap() {
  pending = undefined;
}

export function pendingVoiceBootstrap(conversationId: string): number | undefined {
  return pending?.conversationId === conversationId ? pending.expiresAt : undefined;
}
