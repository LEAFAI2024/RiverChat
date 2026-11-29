import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { logger } from '@librechat/data-schemas';
import { ApprovalEvents, StepEvents } from 'librechat-data-provider';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { NextFunction, Response } from 'express';
import type {
  AgentStartupMilestone,
  AgentStartupResult,
  AgentStartupTerminalCause,
} from './phases';
import type { ServerRequest, ServerSentEvent } from '~/types';
import {
  isMetricsConfigured,
  recordAgentStartupMilestone,
  recordAgentStartupResult,
} from '~/app/metrics';
import {
  agentStartupMilestones,
  agentStartupResults,
  agentStartupTerminalCauses,
} from './phases';
import { getSafeSpanException } from '~/telemetry/safeException';

const SPAN_NAME = 'librechat.agent.startup';
const MILESTONES = new Set<string>(agentStartupMilestones);
const RESULTS = new Set<string>(agentStartupResults);
const TERMINAL_CAUSES = new Set<string>(agentStartupTerminalCauses);
const MILESTONE_LOG_LABELS: Record<AgentStartupMilestone, string> = {
  request_admitted: 'admit',
  job_created: 'job',
  ack_sent: 'ack',
  conversation_resolved: 'conv',
  code_environment_decision_ready: 'code_env',
  initialization_prerequisites_ready: 'deps',
  primary_agent_initialized: 'primary',
  connected_agents_discovered: 'graph',
  metadata_persisted: 'meta',
  client_initialized: 'init',
  history_loaded: 'hist',
  messages_built: 'msg',
  run_input_prepared: 'input',
  run_created: 'run',
  stream_processing_started: 'stream',
  activity_labels_ready: 'labels',
  context_meta_ready: 'context',
  invocation_messages_prepared: 'invoke',
  process_stream_entered: 'process',
  model_started: 'model',
  first_model_stream_event: 'chunk',
  request_message_queued: 'req',
  first_response_event_queued: 'resp',
  first_content_delta_queued: 'first',
};
const MILESTONE_LOG_GROUPS: ReadonlyArray<ReadonlyArray<AgentStartupMilestone>> = [
  [
    'request_admitted',
    'job_created',
    'ack_sent',
    'conversation_resolved',
    'code_environment_decision_ready',
    'initialization_prerequisites_ready',
    'primary_agent_initialized',
    'connected_agents_discovered',
    'metadata_persisted',
    'client_initialized',
    'history_loaded',
    'messages_built',
  ],
  ['run_input_prepared', 'run_created', 'stream_processing_started'],
  [
    'activity_labels_ready',
    'context_meta_ready',
    'invocation_messages_prepared',
    'process_stream_entered',
    'model_started',
    'first_model_stream_event',
  ],
  ['request_message_queued', 'first_response_event_queued', 'first_content_delta_queued'],
];
const RESPONSE_EVENTS = new Set<string>([
  ...Object.values(StepEvents),
  ApprovalEvents.ON_PENDING_ACTION,
  'attachment',
]);

interface AgentGenerationEventData {
  delta?: {
    content?:
      | {
          text?: string;
          think?: string;
        }
      | Array<{
          text?: string;
          think?: string;
        }>;
  };
}

export interface AgentStartupTelemetry {
  mark: (milestone: AgentStartupMilestone) => void;
  setStreamId: (streamId: string) => void;
  recordGenerationEvent: (event: ServerSentEvent) => boolean;
  end: (result: AgentStartupResult, error?: Error, cause?: AgentStartupTerminalCause) => void;
}

/**
 * Waits for independent, durable run metadata writes together before the first
 * model invocation. Both fields must be persisted before a Stop can snapshot
 * the job, but they update separate fields and do not depend on one another.
 */
export async function awaitAgentRunStartupPrerequisites({
  activityLabels,
  contextMeta,
  mark,
}: {
  activityLabels: Promise<void>;
  contextMeta: Promise<void>;
  mark?: (milestone: AgentStartupMilestone) => void;
}): Promise<void> {
  const [activityLabelsResult, contextMetaResult] = await Promise.allSettled([
    activityLabels.then(() => mark?.('activity_labels_ready')),
    contextMeta.then(() => mark?.('context_meta_ready')),
  ]);

  if (activityLabelsResult.status === 'rejected') {
    throw activityLabelsResult.reason;
  }
  if (contextMetaResult.status === 'rejected') {
    throw contextMetaResult.reason;
  }
}

interface AgentStartupTelemetryOptions {
  now?: () => number;
  startedAt?: number;
  spanStartedAt?: number;
  clientRequestId?: string;
}

interface AgentStartupState {
  accepted: boolean;
  telemetry: AgentStartupTelemetry;
}

const requestTelemetry = new WeakMap<ServerRequest, AgentStartupState>();
const AGENT_STARTUP_STARTED_AT = Symbol('agentStartupStartedAt');
const EXCLUDED_AGENT_CHAT_PATHS = new Set(['/abort', '/resume', '/steer', '/steer/cancel']);

interface AgentStartupIngressTime {
  monotonic: number;
  epoch: number;
}

function isInitialAgentChatRequest(req: ServerRequest): boolean {
  return req.method === 'POST' && !EXCLUDED_AGENT_CHAT_PATHS.has(req.path);
}

function isRenderableDelta(event: ServerSentEvent): boolean {
  if (
    !('event' in event) ||
    (event.event !== StepEvents.ON_MESSAGE_DELTA &&
      event.event !== StepEvents.ON_REASONING_DELTA) ||
    typeof event.data === 'string'
  ) {
    return false;
  }

  const content = (event.data as AgentGenerationEventData).delta?.content;
  const parts = Array.isArray(content) ? content : [content];
  return parts.some(
    (part) =>
      (typeof part?.text === 'string' && part.text.length > 0) ||
      (typeof part?.think === 'string' && part.think.length > 0),
  );
}

function isResponseEvent(event: ServerSentEvent, renderableDelta: boolean): boolean {
  if ('final' in event) {
    return true;
  }
  if (!('event' in event)) {
    return false;
  }
  if (
    event.event === StepEvents.ON_MESSAGE_DELTA ||
    event.event === StepEvents.ON_REASONING_DELTA
  ) {
    return renderableDelta;
  }
  return RESPONSE_EVENTS.has(event.event);
}

export function createAgentStartupTelemetry(
  options: AgentStartupTelemetryOptions = {},
): AgentStartupTelemetry | undefined {
  const now = options.now ?? (() => performance.now());
  const startedAt = options.startedAt ?? now();
  const spanOptions = {
    kind: SpanKind.INTERNAL,
    ...(options.spanStartedAt != null && { startTime: options.spanStartedAt }),
  };
  const span = trace
    .getTracer('librechat.telemetry')
    .startSpan(SPAN_NAME, spanOptions, context.active());
  const tracingEnabled = span.isRecording();
  const metricsEnabled = isMetricsConfigured();
  if (!tracingEnabled) {
    span.end();
  }
  if (!tracingEnabled && !metricsEnabled && !options.clientRequestId) {
    return undefined;
  }
  const milestones = new Set<AgentStartupMilestone>();
  const loggedMilestones = options.clientRequestId
    ? new Map<AgentStartupMilestone, number>()
    : undefined;
  const diagnosticCorrelationId = options.clientRequestId ? randomUUID() : undefined;
  let ended = false;

  const elapsedMilliseconds = (): number => Math.max(0, now() - startedAt);

  const mark = (milestone: AgentStartupMilestone): void => {
    if (ended || !MILESTONES.has(milestone) || milestones.has(milestone)) {
      return;
    }

    milestones.add(milestone);
    const elapsedMs = elapsedMilliseconds();
    loggedMilestones?.set(milestone, elapsedMs);
    if (tracingEnabled) {
      span.addEvent(milestone, {
        'librechat.agent.startup.elapsed_ms': elapsedMs,
      });
    }
    if (metricsEnabled) {
      recordAgentStartupMilestone(milestone, elapsedMs / 1_000);
    }
  };

  const setStreamId = (streamId: string): void => {
    if (ended || !streamId) {
      return;
    }
    if (tracingEnabled) {
      span.setAttribute('librechat.stream.id', streamId);
    }
  };

  const end = (
    result: AgentStartupResult,
    error?: Error,
    cause: AgentStartupTerminalCause = 'unknown',
  ): void => {
    if (ended) {
      return;
    }

    ended = true;
    const normalizedResult: AgentStartupResult = RESULTS.has(result) ? result : 'error';
    const normalizedCause: AgentStartupTerminalCause = TERMINAL_CAUSES.has(cause)
      ? cause
      : 'unknown';
    const durationMs = elapsedMilliseconds();
    if (options.clientRequestId && loggedMilestones) {
      const correlationId = diagnosticCorrelationId;
      const milestones = new Map(loggedMilestones);
      setImmediate(() => {
        try {
          logger.info(
            `[agent-startup-timing] ${correlationId} result=${normalizedResult} terminal_cause=${normalizedCause} duration_ms=${Math.round(durationMs)}`,
          );
          MILESTONE_LOG_GROUPS.forEach((group, index) => {
            const values = group.map((milestone) => {
              const value = milestones.get(milestone);
              return `${MILESTONE_LOG_LABELS[milestone]}=${value == null ? '-' : Math.round(value)}`;
            });
            logger.info(`[agent-startup-ms${index + 1}] ${correlationId} ${values.join(' ')}`);
          });
        } catch {
          process.emitWarning('AGENT_STARTUP_TIMING_LOG_FAILED');
        }
      });
    }
    if (tracingEnabled) {
      span.setAttributes({
        'librechat.agent.startup.duration_ms': durationMs,
        'librechat.agent.startup.milestones.count': milestones.size,
        'librechat.agent.startup.result': normalizedResult,
      });
    }
    if (metricsEnabled) {
      recordAgentStartupResult(normalizedResult);
    }

    if (tracingEnabled && error) {
      span.recordException(getSafeSpanException(error));
    }
    if (tracingEnabled && (normalizedResult === 'aborted' || normalizedResult === 'error')) {
      span.setStatus({ code: SpanStatusCode.ERROR });
    }

    if (tracingEnabled) {
      span.end();
    }
  };

  const recordGenerationEvent = (event: ServerSentEvent): boolean => {
    if (ended) {
      return true;
    }

    const renderableDelta = isRenderableDelta(event);
    if (!isResponseEvent(event, renderableDelta)) {
      return false;
    }

    mark('first_response_event_queued');
    if (!renderableDelta) {
      return false;
    }

    mark('first_content_delta_queued');
    end('content_queued');
    return true;
  };

  return { mark, setStreamId, recordGenerationEvent, end };
}

export function getAgentStartupTelemetry(req: ServerRequest): AgentStartupTelemetry | undefined {
  return requestTelemetry.get(req)?.telemetry;
}

export function acceptAgentStartupTelemetry(req: ServerRequest, streamId: string): void {
  const state = requestTelemetry.get(req);
  if (state) {
    state.accepted = true;
    state.telemetry.setStreamId(streamId);
  }
}

/**
 * Capture the outer request timestamp before body parsing and auth. The recorder is
 * created later, after the HTTP tracing middleware has installed its active context.
 */
export function agentStartupIngressMiddleware(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  if (isInitialAgentChatRequest(req)) {
    const ingressTime: AgentStartupIngressTime = {
      monotonic: performance.now(),
      epoch: Date.now(),
    };
    (res.locals as Record<PropertyKey, unknown>)[AGENT_STARTUP_STARTED_AT] = ingressTime;
  }
  next();
}

export function agentStartupTelemetryMiddleware(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!isInitialAgentChatRequest(req)) {
    next();
    return;
  }

  const locals = res.locals as Record<PropertyKey, unknown>;
  const ingressTime = locals[AGENT_STARTUP_STARTED_AT] as AgentStartupIngressTime | undefined;
  delete locals[AGENT_STARTUP_STARTED_AT];
  const telemetry = createAgentStartupTelemetry({
    startedAt: ingressTime?.monotonic,
    spanStartedAt: ingressTime?.epoch,
    clientRequestId:
      typeof req.body?.clientRequestId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        req.body.clientRequestId,
      )
        ? req.body.clientRequestId
        : undefined,
  });
  if (!telemetry) {
    next();
    return;
  }
  const state: AgentStartupState = { accepted: false, telemetry };
  requestTelemetry.set(req, state);

  let responseEnded = false;
  const endBeforeAcceptance = (
    result: AgentStartupResult,
    cause?: AgentStartupTerminalCause,
  ): void => {
    if (responseEnded) {
      return;
    }
    responseEnded = true;
    if (!state.accepted) {
      telemetry.end(result, undefined, cause);
    }
  };

  res.once('finish', () => {
    if (state.accepted) {
      telemetry.mark('ack_sent');
      return;
    }
    endBeforeAcceptance(res.statusCode >= 500 ? 'error' : 'rejected');
  });
  res.once('close', () => {
    endBeforeAcceptance('aborted', 'request_closed_before_acceptance');
  });

  next();
}
