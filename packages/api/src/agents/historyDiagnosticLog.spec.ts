import type winston from 'winston';
import { formatHistoryDiagnostic } from './historyDiagnostic';

it('retains approved identities through the real plain console formatter', () => {
  const original = {
    LOG_TO_FILE: process.env.LOG_TO_FILE,
    CONSOLE_JSON: process.env.CONSOLE_JSON,
    DEBUG_CONSOLE: process.env.DEBUG_CONSOLE,
  };
  process.env.LOG_TO_FILE = 'false';
  process.env.CONSOLE_JSON = 'false';
  process.env.DEBUG_CONSOLE = 'false';
  try {
    jest.isolateModules(() => {
      const { default: logger } = jest.requireActual<
        typeof import('../../../data-schemas/src/config/winston')
      >('../../../data-schemas/src/config/winston');
      try {
        const transport = logger.transports.find((sink) => sink.constructor.name === 'Console');
        const formatter = transport?.format;
        if (!formatter) throw new Error('Plain console formatter unavailable');
        const render = (message: string, metadata: Record<string, unknown> = {}) => {
          const info: winston.Logform.TransformableInfo = {
            ...metadata,
            level: 'info',
            message,
            [Symbol.for('level')]: 'info',
          };
          const formatted = formatter.transform(info, formatter.options);
          if (typeof formatted !== 'object' || formatted === null)
            throw new Error('Console record rejected');
          return formatted[Symbol.for('message')];
        };
        const failure = {
          phase: 'before_model' as const,
          conversationId: '8f9dda5d-ae4d-4e53-bb49-b753f285f9fd',
          runId: 'synthetic-run',
          modelRunId: 'synthetic-model-call',
          code: 'AGENT_HISTORY_DIAGNOSTIC_FAILED' as const,
        };
        expect(render('[AgentHistoryDiagnostic]', failure)).not.toContain('synthetic-run');
        const rendered = render(formatHistoryDiagnostic(failure));
        expect(rendered).toContain('"phase":"before_model"');
        expect(rendered).toContain('"runId":"synthetic-run"');
        expect(rendered).toContain('AGENT_HISTORY_DIAGNOSTIC_FAILED');
        const snapshot = {
          phase: 'before_run' as const,
          conversationId: failure.conversationId,
          runId: failure.runId,
          modelRunId: null,
          parentRunId: null,
          rootAgentId: 'operating',
          agentId: null,
          callKind: 'run_input' as const,
          batches: [
            [
              {
                messageId: '06d1233d-c274-4f01-bf42-da422c0cf6c6',
                role: 'human',
                lineage: {
                  status: 'valid' as const,
                  sourceMessageIds: ['06d1233d-c274-4f01-bf42-da422c0cf6c6'],
                },
              },
            ],
          ],
        };
        const snapshotLine = render(formatHistoryDiagnostic(snapshot));
        expect(snapshotLine).toContain('"phase":"before_run"');
        expect(snapshotLine).toContain('"messageId":"06d1233d-c274-4f01-bf42-da422c0cf6c6"');
        expect(snapshotLine).toContain(
          '"sourceMessageIds":["06d1233d-c274-4f01-bf42-da422c0cf6c6"]',
        );
      } finally {
        logger.close();
      }
    });
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
