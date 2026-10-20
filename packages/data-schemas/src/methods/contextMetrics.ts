import { resolveTenantScope } from '~/tenant/policy';

export interface ContextDiagnosticSnapshot {
  conversationId: string;
  messageId: string;
  model?: string;
  createdAt: string;
  contextBudget?: number;
  instructionTokens?: number;
  systemMessageTokens?: number;
  dynamicInstructionTokens?: number;
  toolSchemaTokens?: number;
  summaryTokens?: number;
  messageTokens?: number;
  toolCount?: number;
  tools: { name: string; tokens: number }[];
}

export interface ContextMetricsMethods {
  getContextSnapshots: (conversationId?: string) => Promise<ContextDiagnosticSnapshot[]>;
}

interface ContextDiagnosticRow extends Omit<ContextDiagnosticSnapshot, 'createdAt' | 'tools'> {
  createdAt: Date;
  toolTokenCounts?: Record<string, number>;
}

/** Reports recorded token accounting only; message and prompt content never leave storage. */
export function createContextMetricsMethods(
  mongoose: typeof import('mongoose'),
): ContextMetricsMethods {
  async function getContextSnapshots(
    conversationId?: string,
  ): Promise<ContextDiagnosticSnapshot[]> {
    const scope = resolveTenantScope('Context diagnostics');
    if (scope.kind === 'system') {
      throw new Error('CONTEXT_METRICS_TENANT_SCOPE_REQUIRED');
    }
    // Match the canonical Insights pre-tenancy predicate, never an unbounded read.
    const tenantMatch =
      scope.kind === 'scoped' ? { tenantId: scope.tenantId } : { tenantId: { $exists: false } };
    const Message = mongoose.models.Message;
    if (!Message) throw new Error('CONTEXT_METRICS_MESSAGE_MODEL_UNAVAILABLE');
    const usage = '$metadata.contextUsage';
    const breakdown = `${usage}.breakdown`;
    const rows = await Message.aggregate<ContextDiagnosticRow>([
      {
        $match: {
          ...tenantMatch,
          ...(conversationId ? { conversationId } : {}),
          'metadata.contextUsage.breakdown': { $exists: true },
        },
      },
      { $sort: { createdAt: -1, _id: -1 } },
      // A fixed recent-snapshot admin view, not a cap on stored history or tool discovery.
      { $limit: 20 },
      {
        $project: {
          _id: 0,
          conversationId: 1,
          messageId: 1,
          model: 1,
          createdAt: 1,
          contextBudget: `${usage}.contextBudget`,
          instructionTokens: `${breakdown}.instructionTokens`,
          systemMessageTokens: `${breakdown}.systemMessageTokens`,
          dynamicInstructionTokens: `${breakdown}.dynamicInstructionTokens`,
          toolSchemaTokens: `${breakdown}.toolSchemaTokens`,
          summaryTokens: `${breakdown}.summaryTokens`,
          messageTokens: `${breakdown}.messageTokens`,
          toolCount: `${breakdown}.toolCount`,
          toolTokenCounts: `${breakdown}.toolTokenCounts`,
        },
      },
    ]).exec();
    return rows.map(({ createdAt, toolTokenCounts, ...row }) => {
      if (
        toolTokenCounts !== undefined &&
        (toolTokenCounts === null ||
          typeof toolTokenCounts !== 'object' ||
          Array.isArray(toolTokenCounts))
      ) {
        throw new Error('CONTEXT_METRICS_INVALID_TOOL_COUNTS');
      }
      const tools: ContextDiagnosticSnapshot['tools'] = [];
      if (toolTokenCounts !== undefined) {
        for (const [name, tokens] of Object.entries(toolTokenCounts)) {
          if (!name.trim() || !Number.isSafeInteger(tokens) || tokens < 0) {
            throw new Error('CONTEXT_METRICS_INVALID_TOOL_COUNTS');
          }
          tools.push({ name, tokens });
        }
      }
      return {
        ...row,
        createdAt: createdAt.toISOString(),
        tools: tools.sort((a, b) => b.tokens - a.tokens),
      };
    });
  }
  return { getContextSnapshots };
}
