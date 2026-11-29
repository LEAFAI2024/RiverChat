import { EventEmitter } from 'node:events';
import { logger } from '@librechat/data-schemas';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { Span, Tracer } from '@opentelemetry/api';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import {
  acceptAgentStartupTelemetry,
  agentStartupIngressMiddleware,
  agentStartupTelemetryMiddleware,
  awaitAgentRunStartupPrerequisites,
  createAgentStartupTelemetry,
  getAgentStartupTelemetry,
} from './startup';
import {
  isMetricsConfigured,
  recordAgentStartupMilestone,
  recordAgentStartupResult,
} from '~/app/metrics';

jest.mock('~/app/metrics', () => ({
  isMetricsConfigured: jest.fn(() => true),
  recordAgentStartupMilestone: jest.fn(),
  recordAgentStartupResult: jest.fn(),
}));

interface MockResponse extends EventEmitter {
  statusCode: number;
  locals: Record<PropertyKey, unknown>;
}

function createSpan(): jest.Mocked<Span> {
  const span = {} as jest.Mocked<Span>;
  span.addEvent = jest.fn<jest.Mocked<Span>, Parameters<Span['addEvent']>>(() => span);
  span.addLink = jest.fn<jest.Mocked<Span>, Parameters<Span['addLink']>>(() => span);
  span.addLinks = jest.fn<jest.Mocked<Span>, Parameters<Span['addLinks']>>(() => span);
  span.end = jest.fn<void, Parameters<Span['end']>>();
  span.isRecording = jest.fn<boolean, Parameters<Span['isRecording']>>(() => true);
  span.recordException = jest.fn<void, Parameters<Span['recordException']>>();
  span.setAttribute = jest.fn<jest.Mocked<Span>, Parameters<Span['setAttribute']>>(() => span);
  span.setAttributes = jest.fn<jest.Mocked<Span>, Parameters<Span['setAttributes']>>(() => span);
  span.setStatus = jest.fn<jest.Mocked<Span>, Parameters<Span['setStatus']>>(() => span);
  span.spanContext = jest.fn<ReturnType<Span['spanContext']>, Parameters<Span['spanContext']>>(
    () => ({
      spanId: '0000000000000000',
      traceFlags: 0,
      traceId: '00000000000000000000000000000000',
    }),
  );
  span.updateName = jest.fn<jest.Mocked<Span>, Parameters<Span['updateName']>>(() => span);
  return span;
}

function mockTracer(span: jest.Mocked<Span>): jest.Mock {
  const startSpan = jest.fn(() => span);
  jest.spyOn(trace, 'getTracer').mockReturnValue({ startSpan } as unknown as Tracer);
  return startSpan;
}

function createRequest(path = '/'): ServerRequest {
  return {
    method: 'POST',
    path,
  } as ServerRequest;
}

function createResponse(statusCode = 200): MockResponse {
  const res = new EventEmitter() as MockResponse;
  res.statusCode = statusCode;
  res.locals = {};
  return res;
}

afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

describe('awaitAgentRunStartupPrerequisites', () => {
  it('waits for both independent writes and records each completion as it settles', async () => {
    let resolveActivityLabels!: () => void;
    let resolveContextMeta!: () => void;
    const activityLabels = new Promise<void>((resolve) => {
      resolveActivityLabels = resolve;
    });
    const contextMeta = new Promise<void>((resolve) => {
      resolveContextMeta = resolve;
    });
    const mark = jest.fn();

    const ready = awaitAgentRunStartupPrerequisites({ activityLabels, contextMeta, mark });
    resolveActivityLabels();
    await Promise.resolve();

    expect(mark).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith('activity_labels_ready');

    let settled = false;
    void ready.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveContextMeta();
    await expect(ready).resolves.toBeUndefined();
    expect(mark).toHaveBeenCalledTimes(2);
    expect(mark).toHaveBeenLastCalledWith('context_meta_ready');
  });

  it('settles the sibling write before propagating a prerequisite failure', async () => {
    const expectedError = new Error('context metadata failed');
    let resolveActivityLabels!: () => void;
    const activityLabels = new Promise<void>((resolve) => {
      resolveActivityLabels = resolve;
    });
    const contextMeta = Promise.reject(expectedError);

    const ready = awaitAgentRunStartupPrerequisites({ activityLabels, contextMeta });
    let settled = false;
    void ready.catch(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveActivityLabels();
    await expect(ready).rejects.toBe(expectedError);
  });
});

describe('createAgentStartupTelemetry', () => {
  it('records only the first model start in a multi-model run', () => {
    const span = createSpan();
    mockTracer(span);
    let now = 100;
    const telemetry = createAgentStartupTelemetry({ now: () => now })!;

    now = 125;
    telemetry.mark('model_started');
    now = 140;
    telemetry.mark('model_started');
    telemetry.end('completed_without_delta');

    expect(span.addEvent).toHaveBeenCalledTimes(1);
    expect(span.addEvent).toHaveBeenCalledWith('model_started', {
      'librechat.agent.startup.elapsed_ms': 25,
    });
    expect(recordAgentStartupMilestone).toHaveBeenCalledWith('model_started', 0.025);
  });

  it('records cumulative milestones once and ends on the first renderable delta', () => {
    const span = createSpan();
    const startSpan = mockTracer(span);
    let now = 100;
    const telemetry = createAgentStartupTelemetry({ now: () => now })!;

    now = 125;
    telemetry.mark('job_created');
    now = 140;
    telemetry.mark('job_created');
    now = 150;
    telemetry.recordGenerationEvent({ event: 'on_run_step', data: {} });
    now = 165;
    telemetry.recordGenerationEvent({
      event: 'on_message_delta',
      data: { delta: { content: { text: '' } } },
    });
    now = 180;
    telemetry.recordGenerationEvent({
      event: 'on_message_delta',
      data: { delta: { content: [{ text: 'Hello' }] } },
    });
    now = 200;
    telemetry.recordGenerationEvent({
      event: 'on_reasoning_delta',
      data: { delta: { content: { think: 'Already ended' } } },
    });

    expect(startSpan).toHaveBeenCalledWith(
      'librechat.agent.startup',
      { kind: SpanKind.INTERNAL },
      context.active(),
    );
    expect(span.addEvent).toHaveBeenNthCalledWith(1, 'job_created', {
      'librechat.agent.startup.elapsed_ms': 25,
    });
    expect(span.addEvent).toHaveBeenNthCalledWith(2, 'first_response_event_queued', {
      'librechat.agent.startup.elapsed_ms': 50,
    });
    expect(span.addEvent).toHaveBeenNthCalledWith(3, 'first_content_delta_queued', {
      'librechat.agent.startup.elapsed_ms': 80,
    });
    expect(recordAgentStartupMilestone).toHaveBeenCalledTimes(3);
    expect(recordAgentStartupMilestone).toHaveBeenNthCalledWith(1, 'job_created', 0.025);
    expect(recordAgentStartupMilestone).toHaveBeenNthCalledWith(
      2,
      'first_response_event_queued',
      0.05,
    );
    expect(recordAgentStartupMilestone).toHaveBeenNthCalledWith(
      3,
      'first_content_delta_queued',
      0.08,
    );
    expect(recordAgentStartupResult).toHaveBeenCalledWith('content_queued');
    expect(span.setAttributes).toHaveBeenCalledWith({
      'librechat.agent.startup.duration_ms': 80,
      'librechat.agent.startup.milestones.count': 3,
      'librechat.agent.startup.result': 'content_queued',
    });
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('records terminal errors once', () => {
    const span = createSpan();
    mockTracer(span);
    let now = 10;
    const telemetry = createAgentStartupTelemetry({ now: () => now })!;
    const error = new TypeError('startup failed: sk-secret-canary');

    now = 25;
    telemetry.end('error', error);
    now = 30;
    telemetry.end('aborted');
    telemetry.mark('client_initialized');

    expect(span.recordException).toHaveBeenCalledWith({
      message: 'Error details withheld',
      name: 'TypeError',
    });
    expect(JSON.stringify(span.recordException.mock.calls)).not.toContain('sk-secret-canary');
    expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR });
    expect(recordAgentStartupResult).toHaveBeenCalledTimes(1);
    expect(recordAgentStartupResult).toHaveBeenCalledWith('error');
    expect(span.end).toHaveBeenCalledTimes(1);
    expect(span.addEvent).not.toHaveBeenCalled();
  });

  it('logs an opaque correlation ID and a bounded abort cause without the client request ID', async () => {
    const info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    const span = createSpan();
    mockTracer(span);
    const clientRequestId = 'request-id-canary';
    const telemetry = createAgentStartupTelemetry({
      clientRequestId,
      now: () => 10,
    })!;

    telemetry.end('aborted', undefined, 'generation_abort_signal');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const output = info.mock.calls.map((call) => String(call[0])).join('\n');
    expect(output).toMatch(/agent-startup-timing\] [0-9a-f-]{36} result=aborted terminal_cause=generation_abort_signal/);
    expect(output).not.toContain(clientRequestId);
  });

  it('drops untyped milestones and normalizes untyped terminal results', () => {
    const span = createSpan();
    mockTracer(span);
    const telemetry = createAgentStartupTelemetry({ now: () => 10 })!;

    Reflect.apply(telemetry.mark, undefined, ['unbounded-user-value']);
    telemetry.mark('job_created');
    Reflect.apply(telemetry.end, undefined, ['unbounded-user-value']);

    expect(span.addEvent).toHaveBeenCalledTimes(1);
    expect(span.addEvent).toHaveBeenCalledWith('job_created', expect.any(Object));
    expect(recordAgentStartupResult).toHaveBeenCalledWith('error');
    expect(span.setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        'librechat.agent.startup.milestones.count': 1,
        'librechat.agent.startup.result': 'error',
      }),
    );
    expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR });
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('returns no recorder when tracing and metrics are disabled', () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false);
    mockTracer(span);

    const telemetry = createAgentStartupTelemetry();

    expect(telemetry).toBeUndefined();
    expect(recordAgentStartupMilestone).not.toHaveBeenCalled();
    expect(recordAgentStartupResult).not.toHaveBeenCalled();
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('records agent startup milestones after the generation event without tracing or metrics', async () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false);
    mockTracer(span);
    const log = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    let now = 100;
    const requestId = '69f7a53c-5083-43bc-a7b6-6bf28a26e800';
    const telemetry = createAgentStartupTelemetry({
      now: () => now,
      clientRequestId: requestId,
    })!;

    now = 125;
    telemetry.mark('job_created');
    now = 180;
    telemetry.recordGenerationEvent({
      event: 'on_message_delta',
      data: { delta: { content: { text: 'Hello' } } },
    });
    expect(log).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => setImmediate(resolve));

    const logMessages = log.mock.calls.map(([message]) => String(message));
    const correlationId = logMessages[0].match(/agent-startup-timing\] ([0-9a-f-]{36})/)?.[1];
    expect(correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logMessages[0]).toBe(
      `[agent-startup-timing] ${correlationId} result=content_queued terminal_cause=unknown duration_ms=80`,
    );
    expect(logMessages[1]).toBe(
      `[agent-startup-ms1] ${correlationId} admit=- job=25 ack=- conv=- code_env=- deps=- primary=- graph=- meta=- init=- hist=- msg=-`,
    );
    expect(logMessages[2]).toBe(`[agent-startup-ms2] ${correlationId} input=- run=- stream=-`);
    expect(logMessages[3]).toBe(
      `[agent-startup-ms3] ${correlationId} labels=- context=- invoke=- process=- model=- chunk=-`,
    );
    expect(logMessages[4]).toBe(`[agent-startup-ms4] ${correlationId} req=- resp=80 first=80`);
    expect(logMessages.join('\n')).not.toContain(requestId);
    expect(log.mock.calls.every(([message]) => String(message).length < 150)).toBe(true);
    expect(recordAgentStartupMilestone).not.toHaveBeenCalled();
    expect(recordAgentStartupResult).not.toHaveBeenCalled();
  });

  it('keeps the complete timing breakdown under the default debug-message limit', async () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false);
    mockTracer(span);
    const log = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    let now = 0;
    const telemetry = createAgentStartupTelemetry({
      now: () => now,
      clientRequestId: '69f7a53c-5083-43bc-a7b6-6bf28a26e800',
    })!;

    for (const milestone of [
      'request_admitted',
      'job_created',
      'ack_sent',
      'conversation_resolved',
      'metadata_persisted',
      'client_initialized',
      'history_loaded',
      'messages_built',
      'run_input_prepared',
      'run_created',
      'stream_processing_started',
      'activity_labels_ready',
      'context_meta_ready',
      'invocation_messages_prepared',
      'process_stream_entered',
      'model_started',
      'first_model_stream_event',
      'request_message_queued',
      'first_response_event_queued',
      'first_content_delta_queued',
    ] as const) {
      now += 99_999;
      telemetry.mark(milestone);
    }
    telemetry.end('content_queued');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(log).toHaveBeenCalledTimes(5);
    const records = log.mock.calls.map(([message]) => String(message));
    expect(records[1]).toContain('admit=99999');
    expect(records[3]).toContain('labels=1199988');
    expect(records[3]).toContain('process=1499985');
    expect(records[4]).toContain('first=1999980');
  });

  it('reports a timing-log failure without changing the completed response', async () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false);
    mockTracer(span);
    jest.spyOn(logger, 'info').mockImplementation(() => {
      throw new Error('logging unavailable');
    });
    const warn = jest.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    const telemetry = createAgentStartupTelemetry({
      now: () => 10,
      clientRequestId: '69f7a53c-5083-43bc-a7b6-6bf28a26e800',
    })!;

    expect(() => telemetry.end('content_queued')).not.toThrow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledWith('AGENT_STARTUP_TIMING_LOG_FAILED');
  });

  it('skips span work when only metrics are enabled', () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    mockTracer(span);
    const telemetry = createAgentStartupTelemetry({ now: () => 10 })!;

    telemetry.mark('job_created');
    telemetry.end('content_queued');

    expect(recordAgentStartupMilestone).toHaveBeenCalledWith('job_created', 0);
    expect(recordAgentStartupResult).toHaveBeenCalledWith('content_queued');
    expect(span.addEvent).not.toHaveBeenCalled();
    expect(span.setAttributes).not.toHaveBeenCalled();
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('skips metric work when only tracing is enabled', () => {
    const span = createSpan();
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false);
    mockTracer(span);
    const telemetry = createAgentStartupTelemetry({ now: () => 10 })!;

    telemetry.mark('job_created');
    telemetry.end('content_queued');

    expect(span.addEvent).toHaveBeenCalledWith('job_created', expect.any(Object));
    expect(span.setAttributes).toHaveBeenCalled();
    expect(recordAgentStartupMilestone).not.toHaveBeenCalled();
    expect(recordAgentStartupResult).not.toHaveBeenCalled();
    expect(span.end).toHaveBeenCalledTimes(1);
  });
});

describe('agentStartupTelemetryMiddleware', () => {
  it('only enables standalone timing for a valid request ID', () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false).mockReturnValueOnce(false);
    mockTracer(span);
    const req = createRequest();
    req.body = { clientRequestId: '69f7a53c-5083-43bc-a7b6-6bf28a26e800' };
    const res = createResponse();
    agentStartupIngressMiddleware(req, res as Response, jest.fn());
    agentStartupTelemetryMiddleware(req, res as Response, jest.fn());
    expect(getAgentStartupTelemetry(req)).toBeDefined();

    const invalid = createRequest();
    invalid.body = { clientRequestId: 'bad\nlog' };
    const invalidRes = createResponse();
    agentStartupIngressMiddleware(invalid, invalidRes as Response, jest.fn());
    agentStartupTelemetryMiddleware(invalid, invalidRes as Response, jest.fn());
    expect(getAgentStartupTelemetry(invalid)).toBeUndefined();
  });

  it('carries the outer ingress timestamp into the recorder', () => {
    const span = createSpan();
    const startSpan = mockTracer(span);
    const req = createRequest();
    const res = createResponse();
    const next = jest.fn();
    jest.spyOn(Date, 'now').mockReturnValue(1_750_000_000_000);

    agentStartupIngressMiddleware(req, res as Response, next);
    agentStartupTelemetryMiddleware(req, res as Response, next);

    expect(next).toHaveBeenCalledTimes(2);
    expect(getAgentStartupTelemetry(req)).toBeDefined();
    expect(startSpan).toHaveBeenCalledWith(
      'librechat.agent.startup',
      {
        kind: SpanKind.INTERNAL,
        startTime: 1_750_000_000_000,
      },
      context.active(),
    );
  });

  it('records the ACK without ending an accepted startup', () => {
    const span = createSpan();
    mockTracer(span);
    const req = createRequest();
    const res = createResponse();
    const next = jest.fn();

    agentStartupTelemetryMiddleware(req, res as Response, next);
    const telemetry = getAgentStartupTelemetry(req);
    acceptAgentStartupTelemetry(req, 'stream-123');
    res.emit('finish');
    res.emit('close');

    expect(next).toHaveBeenCalledTimes(1);
    expect(telemetry).toBeDefined();
    expect(span.setAttribute).toHaveBeenCalledWith('librechat.stream.id', 'stream-123');
    expect(recordAgentStartupMilestone).toHaveBeenCalledWith('ack_sent', expect.any(Number));
    expect(recordAgentStartupResult).not.toHaveBeenCalled();
    expect(span.end).not.toHaveBeenCalled();
  });

  it('finalizes requests rejected before job creation', () => {
    const span = createSpan();
    mockTracer(span);
    const req = createRequest();
    const res = createResponse(403);
    const next = jest.fn();

    agentStartupTelemetryMiddleware(req, res as Response, next);
    res.emit('finish');
    res.emit('close');

    expect(recordAgentStartupResult).toHaveBeenCalledTimes(1);
    expect(recordAgentStartupResult).toHaveBeenCalledWith('rejected');
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('skips resume requests', () => {
    const span = createSpan();
    mockTracer(span);
    const req = createRequest('/resume');
    const res = createResponse();
    const next = jest.fn();

    agentStartupTelemetryMiddleware(req, res as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(getAgentStartupTelemetry(req)).toBeUndefined();
    expect(trace.getTracer).not.toHaveBeenCalled();
  });

  it('does not retain listeners or request state when telemetry is disabled', () => {
    const span = createSpan();
    span.isRecording.mockReturnValue(false);
    jest.mocked(isMetricsConfigured).mockReturnValueOnce(false);
    mockTracer(span);
    const req = createRequest();
    const res = createResponse();
    const next = jest.fn();

    agentStartupTelemetryMiddleware(req, res as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(getAgentStartupTelemetry(req)).toBeUndefined();
    expect(res.listenerCount('finish')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
  });
});
