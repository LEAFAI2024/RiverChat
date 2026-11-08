import { GraphNodeKeys, inspectProviderSourceMessageIds } from '@librechat/agents';
import type { BaseMessage } from '@librechat/agents/langchain/messages';

export interface HistoryDiagnosticEntry {
  messageId: string | null;
  role: string;
  lineage: ReturnType<typeof inspectProviderSourceMessageIds>;
}

export interface HistoryDiagnosticSnapshot {
  phase: 'before_run' | 'before_model';
  conversationId: string;
  runId: string;
  modelRunId: string | null;
  parentRunId: string | null;
  rootAgentId: string;
  agentId: string | null;
  callKind: 'run_input' | 'agent' | 'summary' | 'unknown';
  batches: HistoryDiagnosticEntry[][];
}

export type HistoryDiagnosticFailure = Pick<
  HistoryDiagnosticSnapshot,
  'phase' | 'conversationId' | 'runId' | 'modelRunId'
> & { code: 'AGENT_HISTORY_DIAGNOSTIC_FAILED' };

/** Plain console transports omit metadata arguments; serialize only the approved projection. */
export function formatHistoryDiagnostic(
  snapshot: HistoryDiagnosticSnapshot | HistoryDiagnosticFailure,
): string {
  // The generic redactor masks JSON fields named "code". Keep this one
  // approved diagnostic code in the fixed marker without weakening redaction.
  const failure = 'code' in snapshot ? ' [AGENT_HISTORY_DIAGNOSTIC_FAILED]' : '';
  return `[AgentHistoryDiagnostic]${failure} ${JSON.stringify(snapshot)}`;
}

export interface HistoryDiagnosticCallback {
  name: string;
  handleChatModelStart: (
    llm: object | undefined,
    batches: BaseMessage[][],
    modelRunId?: string,
    parentRunId?: string,
    extraParams?: Record<string, unknown>,
    tags?: string[],
    metadata?: Record<string, unknown>,
  ) => void;
}

/** Opt-in identity-only inspection; never retain content or arbitrary callback metadata. */
export function createHistoryDiagnosticCallbacks({
  conversationIds,
  conversationId,
  runId,
  agentIds,
  messages,
  record,
  onFailure,
}: {
  conversationIds?: readonly string[];
  conversationId?: string;
  runId: string;
  agentIds: readonly string[];
  messages?: BaseMessage[];
  record: (snapshot: HistoryDiagnosticSnapshot) => void;
  onFailure: (failure: HistoryDiagnosticFailure) => void;
}): HistoryDiagnosticCallback[] {
  if (!conversationId || !conversationIds?.includes(conversationId) || !agentIds[0]) return [];
  const identity = { conversationId, runId, rootAgentId: agentIds[0] };
  const project = (batches: BaseMessage[][]): HistoryDiagnosticEntry[][] =>
    batches.map((batch) =>
      batch.map((message) => {
        const lineage = inspectProviderSourceMessageIds(message);
        return {
          messageId: message.id ?? null,
          role: message.getType(),
          lineage:
            lineage.status === 'valid'
              ? { status: 'valid', sourceMessageIds: [...lineage.sourceMessageIds] }
              : { status: lineage.status },
        };
      }),
    );
  const capture = (
    phase: HistoryDiagnosticSnapshot['phase'],
    modelRunId: string | null,
    snapshot: () => HistoryDiagnosticSnapshot,
  ) => {
    try {
      record(snapshot());
    } catch {
      // Diagnostics are not an admission requirement. Report loss explicitly,
      // without exposing exceptions that may contain user/provider data.
      try {
        onFailure({
          conversationId,
          runId,
          phase,
          modelRunId,
          code: 'AGENT_HISTORY_DIAGNOSTIC_FAILED',
        });
      } catch {
        // If both sinks fail, no diagnostic evidence exists. A logger outage
        // must not make this optional observer interrupt the conversation.
      }
    }
  };
  capture('before_run', null, () => ({
    ...identity,
    phase: 'before_run',
    modelRunId: null,
    parentRunId: null,
    agentId: null,
    callKind: 'run_input',
    batches: project([messages ?? []]),
  }));
  return [
    {
      name: 'librechat-history-diagnostic',
      handleChatModelStart: (
        _llm,
        batches,
        modelRunId,
        parentRunId,
        _extraParams,
        _tags,
        metadata,
      ) => {
        capture('before_model', modelRunId ?? null, () => {
          const agentId = metadata?.agentId;
          const node = metadata?.langgraph_node;
          const summaryNode = agentIds.some((id) => node === `${GraphNodeKeys.SUMMARIZE}${id}`);
          const agentNode = agentIds.some((id) => node === `${GraphNodeKeys.AGENT}${id}`);
          let callKind: HistoryDiagnosticSnapshot['callKind'] = 'unknown';
          if (metadata?.summarization === true || summaryNode) callKind = 'summary';
          else if (agentNode) callKind = 'agent';
          return {
            ...identity,
            phase: 'before_model',
            modelRunId: modelRunId ?? null,
            parentRunId: parentRunId ?? null,
            agentId: typeof agentId === 'string' && agentIds.includes(agentId) ? agentId : null,
            callKind,
            batches: project(batches),
          };
        });
      },
    },
  ];
}
