import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { ToolMessage } from '@librechat/agents/langchain/messages';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer as Server } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  formatPrivateEmailSentResult,
  privateEmailSentPreviewSchema,
} from 'librechat-data-provider';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { PrivateEmailSentPreview } from 'librechat-data-provider';
import type { PrivateEmailCrsReport } from './report';
import type { PrivateEmailSendWorkSession } from './sendService';
import type { PrivateEmailSendJournal } from '@librechat/data-schemas';
import { snapshotPrivateDraftInvocation } from './draftInvocation';
import { describeAcceptedPrivateEmailCrsReport } from './report';
import { privateEmailCrsReportSchema } from './report';

export type { PrivateEmailSendToolInput } from './sendInput';
import type { PrivateEmailSendToolInput } from './sendInput';
import { privateEmailSendInputSchema } from './sendInput';

type SendInput = PrivateEmailSendToolInput;
type SendResult =
  | { ok: true; status: 'sent'; report?: PrivateEmailCrsReport; sent?: PrivateEmailSentPreview }
  | { ok: false; code: string; report?: PrivateEmailCrsReport };
const crsReportMetaKey = 'leaf.emailCrs';
const sentMetaKey = 'leaf.emailSent';
const sendDescription =
  'Use this for any assistant-prepared email the user wants sent, including requests to write or draft an email and direct send-now instructions. Assess every outgoing email with CRS once; user authorization allows the send request but does not bypass CRS. A score at or below the threshold may send automatically. A score above the threshold, an unscorable email, or a user-selected manual-review setting waits for approval in the review UI. Use private_email_draft only when the user explicitly asks to save an email without sending it. EMAIL_SEND_ACCEPTED means the email was sent and any required approval is complete. After an accepted send, reply only with a brief confirmation that it was sent. Do not mention internal tool names, receipt markers, CRS reason codes, inability to recall, or technical caveats unless asked. Never claim delivery or read status. EMAIL_SEND_APPROVAL_REQUIRED means the email was not sent and is awaiting approval. If the outcome is uncertain, do not retry or claim success.';

/** Apply the exact MCP schema before any host resolver consumes tool arguments. */
export function parsePrivateEmailSendToolInput(value: unknown): PrivateEmailSendToolInput {
  return privateEmailSendInputSchema.parse(value);
}
export type PrivateEmailSendAssistantPort = {
  workSession?: {
    resolveAuthorizedMailbox: () => Promise<{
      tenantId: string;
      userId: string;
      sessionId: string;
      projectId: string | null;
      conversationId: string;
      mailboxId: string;
      mailboxRevision: number;
    }>;
    journal: Pick<
      PrivateEmailSendJournal,
      | 'resolveWorkSessionEvidence'
      | 'readWorkSessionEvidence'
      | 'recordWorkSessionRawCompletion'
      | 'readWorkSessionRawCompletion'
    >;
  };
  /** Check request identity, Email entitlement, and owned mailbox without resolving a chat. */
  authorizeDiscovery?: () => Promise<void>;
  /** Must check current USE, READ and send authorization for the request. */
  authorize: () => Promise<void>;
  canUseContext: (projectId: string | null, conversationId: string) => Promise<boolean>;
  /** Bound by the Email capability resolver; required again at dispatch time. */
  bindCapabilityAuthorization: (authorize: () => Promise<void>) => void;
  /** Request-bound host resolves owner, mailbox, sender, files, CRS and approval. */
  send: (
    input: SendInput,
    invocation: unknown,
    signal: AbortSignal,
    workSession?: PrivateEmailSendWorkSession,
  ) => Promise<SendResult>;
};
const safeCodes = new Set([
  'EMAIL_SEND_INSTRUCTION_INVALID',
  'EMAIL_SEND_INVALID',
  'EMAIL_SEND_PLAN_INVALID',
  'EMAIL_SEND_SESSION_INVALID',
  'EMAIL_SEND_EXECUTION_CONTEXT_INVALID',
  'EMAIL_SEND_MIME_INVALID',
  'EMAIL_SEND_ACCESS_DENIED',
  'EMAIL_SEND_POLICY_DENIED',
  'EMAIL_SEND_ASSESSMENT_IN_PROGRESS',
  'EMAIL_SEND_APPROVAL_REQUIRED',
  'EMAIL_SEND_CONFLICT',
  'EMAIL_SEND_CANCELLED',
  'EMAIL_SEND_OUTCOME_UNCERTAIN',
  'EMAIL_SEND_RETRYABLE',
  'EMAIL_SEND_FORWARD_UNAVAILABLE',
]);

export function registerPrivateEmailSendTool(
  server: McpServer,
  port: PrivateEmailSendAssistantPort,
  invocation: unknown,
  projectId: string | null,
  conversationId: string,
): void {
  const trustedInvocation = snapshotPrivateDraftInvocation(invocation);
  if (!trustedInvocation) throw new Error('EMAIL_SEND_INVOCATION_INVALID');
  server.registerTool(
    'private_email_send',
    {
      description: sendDescription,
      inputSchema: privateEmailSendInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (input, extra) => {
      let invokedSend = false;
      try {
        await port.authorize();
        if ((await port.canUseContext(projectId, conversationId)) !== true)
          return { isError: true, content: [{ type: 'text', text: 'EMAIL_SEND_ACCESS_DENIED' }] };
        invokedSend = true;
        const result = await port.send(input, trustedInvocation, extra.signal);
        if (!result.ok) {
          const report = privateEmailCrsReportSchema.safeParse(result.report);
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: safeCodes.has(result.code) ? result.code : 'EMAIL_SEND_OUTCOME_UNCERTAIN',
              },
              {
                type: 'text',
                text: describeAcceptedPrivateEmailCrsReport(
                  report.success ? report.data : undefined,
                ),
              },
            ],
            _meta: report.success ? { [crsReportMetaKey]: report.data } : {},
          };
        }
        if (result.status !== 'sent')
          return {
            isError: true,
            content: [{ type: 'text', text: 'EMAIL_SEND_OUTCOME_UNCERTAIN' }],
          };
        const report = privateEmailCrsReportSchema.safeParse(result.report);
        const sent = privateEmailSentPreviewSchema.safeParse(result.sent);
        return {
          content: [
            { type: 'text', text: 'EMAIL_SEND_ACCEPTED' },
            {
              type: 'text',
              text: describeAcceptedPrivateEmailCrsReport(report.success ? report.data : undefined),
            },
          ],
          _meta: {
            ...(report.success ? { [crsReportMetaKey]: report.data } : {}),
            ...(sent.success ? { [sentMetaKey]: sent.data } : {}),
          },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: invokedSend ? 'EMAIL_SEND_OUTCOME_UNCERTAIN' : 'EMAIL_SEND_ACCESS_DENIED',
            },
          ],
        };
      }
    },
  );
}

/** The host registers this only after private context, authorization and send service are ready. */
export function createPrivateEmailAssistantSendTool(
  port: PrivateEmailSendAssistantPort,
  projectId: string | null,
  conversationId: string,
): StructuredToolInterface {
  return tool(
    async (input, config) => {
      const invocation = snapshotPrivateDraftInvocation(config);
      const coordinates = z
        .object({ toolCall: z.object({ id: z.string().min(1) }) })
        .safeParse(config);
      if (!invocation || !coordinates.success) {
        if (coordinates.success)
          return new ToolMessage({
            tool_call_id: coordinates.data.toolCall.id,
            name: 'leaf_private_email_send',
            status: 'error',
            content:
              'EMAIL_SEND_EXECUTION_CONTEXT_INVALID\nCRS score: not evaluated; sending did not start because the trusted execution context is missing.',
          });
        throw new Error('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
      }
      const server = new Server({ name: 'leaf-private-email-send', version: '1.0.0' });
      const client = new Client({ name: 'leaf-private-email-agent', version: '1.0.0' });
      let invokedTool = false;
      let outcome = 'EMAIL_SEND_FAILED';
      let report: string | undefined;
      let sentReference: string | undefined;
      let failed = true;
      try {
        registerPrivateEmailSendTool(server, port, invocation, projectId, conversationId);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        invokedTool = true;
        const response = await client.callTool(
          { name: 'private_email_send', arguments: input },
          undefined,
          { signal: config?.signal },
        );
        const items = z
          .array(z.object({ type: z.literal('text'), text: z.string() }).passthrough())
          .safeParse(response.content);
        outcome = items.success
          ? items.data[0]?.text || 'EMAIL_SEND_OUTCOME_UNCERTAIN'
          : 'EMAIL_SEND_OUTCOME_UNCERTAIN';
        failed = response.isError === true || outcome !== 'EMAIL_SEND_ACCEPTED';
        const parsedReport = privateEmailCrsReportSchema.safeParse(
          response._meta?.[crsReportMetaKey],
        );
        report = describeAcceptedPrivateEmailCrsReport(
          parsedReport.success ? parsedReport.data : undefined,
        );
        if (!failed) {
          const sent = privateEmailSentPreviewSchema.safeParse(response._meta?.[sentMetaKey]);
          if (sent.success) sentReference = formatPrivateEmailSentResult(sent.data);
        }
      } catch {
        outcome = invokedTool ? 'EMAIL_SEND_OUTCOME_UNCERTAIN' : 'EMAIL_SEND_FAILED';
        report = 'CRS score unavailable';
      }
      const cleanup = await Promise.allSettled([client.close(), server.close()]);
      if (cleanup.some((entry) => entry.status === 'rejected')) {
        outcome =
          outcome === 'EMAIL_SEND_ACCEPTED'
            ? 'EMAIL_SEND_ACCEPTED_CLEANUP_FAILED'
            : 'EMAIL_SEND_OUTCOME_UNCERTAIN';
        failed = outcome !== 'EMAIL_SEND_ACCEPTED_CLEANUP_FAILED';
      }
      let crsResult = report ?? 'CRS score unavailable';
      if (outcome === 'EMAIL_SEND_INSTRUCTION_INVALID')
        crsResult = 'CRS was not evaluated; email dispatch did not start.';
      if (!report) {
        switch (outcome) {
          case 'EMAIL_SEND_PLAN_INVALID':
            crsResult =
              'CRS score: not evaluated; the email or its trusted sending context did not pass pre-send validation.';
            break;
          case 'EMAIL_SEND_SESSION_INVALID':
            crsResult =
              'CRS score: not evaluated; sending did not start because the session context is invalid.';
            break;
          case 'EMAIL_SEND_EXECUTION_CONTEXT_INVALID':
            crsResult =
              'CRS score: not evaluated; sending did not start because the trusted execution context is missing.';
            break;
          case 'EMAIL_SEND_MIME_INVALID':
            crsResult =
              'CRS score: not evaluated; sending did not start because the email could not be prepared.';
            break;
        }
      }
      return new ToolMessage({
        tool_call_id: coordinates.data.toolCall.id,
        name: 'leaf_private_email_send',
        status: failed ? 'error' : 'success',
        content: [outcome, crsResult, sentReference].filter(Boolean).join('\n'),
      });
    },
    {
      name: 'leaf_private_email_send',
      description: sendDescription,
      schema: privateEmailSendInputSchema,
    },
  );
}
