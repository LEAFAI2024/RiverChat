import type {
  AgentMessageHistoryScope,
  AgentMessageHistoryPrepareInput,
  AgentMessageHistoryMethods,
} from '@librechat/data-schemas';
import type { TMessage } from 'librechat-data-provider';
import { getSafeErrorMetadata } from '~/utils/errors';

type Payload = Omit<AgentMessageHistoryPrepareInput, keyof AgentMessageHistoryScope>;
export type AgentMessageHistoryBinding = AgentMessageHistoryScope & { sender: string };
export type AgentMessageHistoryPreparation =
  | { status: 'existing'; output?: string }
  | {
      status: 'prepared';
      assertCanSend: () => Promise<void>;
      settle: (output: string) => Promise<void>;
    };
export type AgentMessageHistoryPort = (
  payload: Payload & { senderAgentId: string },
) => Promise<AgentMessageHistoryPreparation>;

/** One request owns one response row. Preparation and settlement remain in the tool's drain. */
export function createAgentMessageHistoryHost(deps: {
  store: AgentMessageHistoryMethods;
  ensureResponse: (binding: Readonly<AgentMessageHistoryBinding>) => Promise<void>;
  assertAllowed: (
    binding: Readonly<AgentMessageHistoryBinding>,
    phase: 'prepare' | 'send' | 'settle',
  ) => Promise<void>;
}) {
  let binding: AgentMessageHistoryBinding | undefined;
  let responsePromise: Promise<void> | undefined;
  let responseRequired = false;

  return {
    bind(source: AgentMessageHistoryBinding): void {
      if (
        !source.responseMessageId ||
        !source.parentMessageId ||
        !source.conversationId ||
        !source.ownerUserId ||
        !source.senderAgentId ||
        !source.sender.trim()
      )
        throw new Error('AGENT_MESSAGE_HISTORY_BINDING_INVALID');
      const fields = [
        'ownerUserId',
        'tenantId',
        'conversationId',
        'responseMessageId',
        'parentMessageId',
        'senderAgentId',
        'sender',
      ] as const;
      if (binding && fields.some((key) => binding?.[key] !== source[key]))
        throw new Error('AGENT_MESSAGE_HISTORY_BINDING_CONFLICT');
      binding = { ...source };
    },
    async prepare(
      payload: Payload & { senderAgentId: string },
    ): Promise<AgentMessageHistoryPreparation> {
      const current = binding;
      if (!current || current.senderAgentId !== payload.senderAgentId)
        throw new Error('AGENT_MESSAGE_HISTORY_BINDING_UNAVAILABLE');
      await deps.assertAllowed(current, 'prepare');
      if (!responsePromise) {
        responseRequired = true;
        responsePromise = deps.ensureResponse(Object.freeze({ ...current }));
      }
      await responsePromise;
      await deps.assertAllowed(current, 'prepare');
      const result = await deps.store.prepareAgentMessageHistory({ ...current, ...payload });
      if (result.status === 'unavailable') throw new Error('AGENT_MESSAGE_HISTORY_UNAVAILABLE');
      if (result.status === 'existing') return result;
      return {
        status: 'prepared',
        assertCanSend: () => deps.assertAllowed(current, 'send'),
        settle: async (output) => {
          await deps.assertAllowed(current, 'settle');
          const settled = await deps.store.settleAgentMessageHistory({
            ...current,
            toolCallId: payload.toolCallId,
            clientMsgID: payload.clientMsgID,
            output,
          });
          if (settled.status !== 'settled') throw new Error('AGENT_MESSAGE_HISTORY_UNAVAILABLE');
        },
      };
    },
    saveOptions(responseMessageId: string | undefined): { requireExistingMessage?: true } {
      return responseRequired && responseMessageId === binding?.responseMessageId
        ? { requireExistingMessage: true }
        : {};
    },
    /** Called only after this request's provider/tool execution has drained. Never sends. */
    async finalizeAfterDrain(): Promise<void> {
      if (!responseRequired || !binding) return;
      const result = await deps.store.finalizeAgentMessageHistory(binding);
      if (result.status !== 'finalized') throw new Error('AGENT_MESSAGE_HISTORY_UNAVAILABLE');
    },
  };
}

export type AgentMessageHistoryHost = ReturnType<typeof createAgentMessageHistoryHost>;
const histories = new WeakMap<object, AgentMessageHistoryHost>();

export function registerAgentMessageHistory(req: object, host: AgentMessageHistoryHost): void {
  if (histories.has(req)) throw new Error('AGENT_MESSAGE_HISTORY_ALREADY_REGISTERED');
  histories.set(req, host);
}

export const prepareAgentMessageHistoryForRequest: (
  req: object,
  payload: Parameters<AgentMessageHistoryPort>[0],
) => ReturnType<AgentMessageHistoryPort> = async (req, payload) => {
  const host = histories.get(req);
  if (!host) throw new Error('AGENT_MESSAGE_HISTORY_UNAVAILABLE');
  return host.prepare(payload);
};

export function getAgentMessageHistorySaveOptions(
  req: object,
  responseMessageId: string | undefined,
): { requireExistingMessage?: true } {
  return histories.get(req)?.saveOptions(responseMessageId) ?? {};
}

export async function finalizeAgentMessageHistoryAfterDrain(
  req: object,
  logFailure: (metadata: ReturnType<typeof getSafeErrorMetadata>) => void,
): Promise<void> {
  try {
    await histories.get(req)?.finalizeAfterDrain();
  } catch (error) {
    logFailure(getSafeErrorMetadata(error));
  }
}

export function applyAgentMessageHistorySavedContent(
  req: object,
  response: Pick<TMessage, 'messageId' | 'content'>,
  savedContent: TMessage['content'],
): void {
  Object.assign(
    response,
    getAgentMessageHistorySavedContent(req, response.messageId, savedContent),
  );
}

/** Publish only the content returned by the canonical DB merge for this prepared response. */
export function getAgentMessageHistorySavedContent(
  req: object,
  responseMessageId: string | undefined,
  savedContent: TMessage['content'],
): Pick<Partial<TMessage>, 'content'> {
  return getAgentMessageHistorySaveOptions(req, responseMessageId).requireExistingMessage &&
    Array.isArray(savedContent)
    ? { content: savedContent }
    : {};
}
