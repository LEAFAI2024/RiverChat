import { actionLogItemSchema } from 'librechat-data-provider';
import type { ActionLogItem } from 'librechat-data-provider';
import type { WhatsAppActionOutboxClient, WhatsAppActionOutboxPool } from './whatsappActionOutbox';
import { WhatsAppActionOutbox } from './whatsappActionOutbox';

const createdAt = '2026-11-02T00:00:00.000Z';
const actionId = 'action-1';
const source = {
  instructionId: 'human-1',
  sourceKind: 'message' as const,
  contentOrigin: 'ai_draft' as const,
  conversationId: 'conversation-1',
  instructionMessageId: 'human-1',
  actionId,
  attempt: 1,
  actor: 'ai' as const,
  actorId: 'agent-1',
  sourceReference: 'conversation:conversation-1:message:human-1',
  projectId: '764',
  groupId: '764',
  toolName: 'leaf_company_whatsapp_send',
  relatedObject: { type: 'agent_run', id: 'assistant:123' },
};

function item(eventType: ActionLogItem['eventType'], status: ActionLogItem['status']) {
  return actionLogItemSchema.parse({
    ...source,
    eventId: `${actionId}:${eventType}`,
    eventType,
    status,
    createdAt,
    executionEvidence: 'safe-code',
    ...(eventType === 'report_recorded'
      ? {
          actor: 'system',
          actorId: 'whatsapp-action-reporting',
          reportedOutcome: 'cancelled',
          reportingStatus: 'reported',
          content: JSON.stringify({ terminalEventId: `${actionId}:action_cancelled` }),
        }
      : {}),
  });
}

function canonical(event: ActionLogItem): string {
  return JSON.stringify(event, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

test('preserveStarted leaves an existing dispatch fence authoritative without inserting a terminal', async () => {
  const started = item('action_started', 'running');
  const queries: string[] = [];
  const client: WhatsAppActionOutboxClient = {
    async query<Row extends object>(sql: string, _values?: unknown[]) {
      queries.push(sql);
      const rows = sql.includes('SELECT payload FROM leaf_whatsapp.action_outbox')
        ? ([{ payload: canonical(started) }] as Row[])
        : [];
      return { rows, rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const pool: WhatsAppActionOutboxPool = { connect: async () => client };
  const store = new WhatsAppActionOutbox(pool);
  const terminal = item('action_cancelled', 'cancelled');
  const report = actionLogItemSchema.parse({
    ...item('report_recorded', 'reported'),
    executionEvidence: `action-log:${terminal.eventId}`,
  });

  await expect(
    store.settleAction({
      tenantId: 'tenant',
      userId: 'owner',
      terminal,
      report,
      preserveStarted: true,
    }),
  ).resolves.toEqual(started);
  expect(queries.some((sql) => sql.includes('INSERT INTO leaf_whatsapp.action_outbox'))).toBe(
    false,
  );
  expect(client.release).toHaveBeenCalledTimes(1);
});
