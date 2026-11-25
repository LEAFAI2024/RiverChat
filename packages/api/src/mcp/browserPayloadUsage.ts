import { randomUUID } from 'node:crypto';
import type { BrowserPayloadUsageRecord } from '@librechat/data-schemas';

export const BROWSER_PAYLOAD_USAGE_META_KEY = 'leaf/browserPayloadUsage.v1';

type BrowserUsageMetadata = {
  browserCallId: string | null;
  variant: string;
  rawVisibleTextUtf8Bytes: number | null;
  rawDomHtmlUtf8Bytes: number | null;
  observationUtf8Bytes: number | null;
  candidateCount: number | null;
  retainedCount: number | null;
  tokenCount: number | null;
  tokenizer: string | null;
  tokenCountAccuracy: 'exact' | 'estimated' | 'unavailable';
  elapsedMs: number | null;
  outcome: 'success' | 'error' | 'blocked';
  errorCode: string | null;
};

export type ParsedBrowserPayloadMetrics =
  | { status: 'missing'; metrics: null }
  | { status: 'invalid'; metrics: null }
  | { status: 'present'; metrics: BrowserUsageMetadata };

export interface BrowserPayloadUsageCallInput {
  user: { id: string; tenantId?: string };
  capabilityHubRunId?: string | null;
  assistantToolCallId?: string | null;
  serverName: string;
  toolName: string;
  recordBrowserPayloadUsage: (record: BrowserPayloadUsageRecord) => Promise<void>;
  reportPersistenceError: (error: unknown) => void;
  callSignal?: AbortSignal;
  invoke: (input: {
    browserCallId: string;
    onResult: (result: unknown) => void;
  }) => Promise<unknown>;
  onResultReceived?: (result: unknown) => void;
  createCallId?: () => string;
  now?: () => number;
}

const MAX_COUNTER = 1_000_000_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function safeCounter(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_COUNTER;
}

function safeString(value: unknown, maxLength = 120): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value
  );
}

function optionalCounter(value: unknown): number | null {
  return value == null || !safeCounter(value) ? null : value;
}

function safeErrorCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z0-9_:-]{1,100}$/.test(value) ? value : null;
}

export function readBrowserPayloadMetrics(rawResult: unknown): ParsedBrowserPayloadMetrics {
  if (!isPlainObject(rawResult) || !isPlainObject(rawResult._meta)) {
    return { status: 'missing', metrics: null };
  }
  const metadata = rawResult._meta[BROWSER_PAYLOAD_USAGE_META_KEY];
  if (metadata == null) return { status: 'missing', metrics: null };
  if (!isPlainObject(metadata)) return { status: 'invalid', metrics: null };

  const supportedSchemaVersion =
    metadata.schemaVersion === 1 ||
    metadata.schemaVersion === '1.0' ||
    metadata.schemaVersion === '1.1';

  const counters = [
    metadata.rawVisibleTextUtf8Bytes,
    metadata.rawDomHtmlUtf8Bytes,
    metadata.observationUtf8Bytes,
    metadata.candidateCount,
    metadata.retainedCount,
    metadata.tokenCount,
    metadata.elapsedMs,
  ];
  const countersValid = counters.every((value) => value == null || safeCounter(value));
  const tokenAccuracyValid = ['exact', 'estimated', 'unavailable'].includes(
    metadata.tokenCountAccuracy as string,
  );
  const tokenValueConsistent =
    (metadata.tokenCountAccuracy === 'unavailable' && metadata.tokenCount == null) ||
    ((metadata.tokenCountAccuracy === 'exact' || metadata.tokenCountAccuracy === 'estimated') &&
      safeCounter(metadata.tokenCount));
  const outcomeValid = ['success', 'error', 'blocked'].includes(metadata.outcome as string);
  if (
    !supportedSchemaVersion ||
    !safeString(metadata.variant, 80) ||
    !countersValid ||
    !tokenAccuracyValid ||
    !tokenValueConsistent ||
    !outcomeValid ||
    (metadata.browserCallId != null && !safeString(metadata.browserCallId, 200)) ||
    (metadata.tokenizer != null && !safeString(metadata.tokenizer, 80)) ||
    (metadata.errorCode != null && safeErrorCode(metadata.errorCode) == null)
  ) {
    return { status: 'invalid', metrics: null };
  }

  return {
    status: 'present',
    metrics: {
      browserCallId: safeString(metadata.browserCallId, 200) ? metadata.browserCallId : null,
      variant: metadata.variant,
      rawVisibleTextUtf8Bytes: optionalCounter(metadata.rawVisibleTextUtf8Bytes),
      rawDomHtmlUtf8Bytes: optionalCounter(metadata.rawDomHtmlUtf8Bytes),
      observationUtf8Bytes: optionalCounter(metadata.observationUtf8Bytes),
      candidateCount: optionalCounter(metadata.candidateCount),
      retainedCount: optionalCounter(metadata.retainedCount),
      tokenCount: optionalCounter(metadata.tokenCount),
      tokenizer: safeString(metadata.tokenizer, 80) ? metadata.tokenizer : null,
      tokenCountAccuracy: metadata.tokenCountAccuracy as BrowserUsageMetadata['tokenCountAccuracy'],
      elapsedMs: optionalCounter(metadata.elapsedMs),
      outcome: metadata.outcome as BrowserUsageMetadata['outcome'],
      errorCode: safeErrorCode(metadata.errorCode),
    },
  };
}

function serializedUtf8Bytes(value: unknown): {
  bytes: number | null;
  errorCode: string | null;
} {
  try {
    const serialized = JSON.stringify(value);
    return {
      bytes: typeof serialized === 'string' ? Buffer.byteLength(serialized, 'utf8') : null,
      errorCode: null,
    };
  } catch {
    return { bytes: null, errorCode: 'TOOL_RESULT_SERIALIZATION_FAILED' };
  }
}

/** Wraps one MCP call so its unformatted Browser metadata and formatted result are both measured. */
export async function runBrowserPayloadUsageCall(
  input: BrowserPayloadUsageCallInput,
): Promise<unknown> {
  const browserCallId = (input.createCallId ?? randomUUID)();
  let rawResult: unknown;
  let formattedResult: unknown;
  let callError: unknown;
  let callThrew = false;
  const now = input.now ?? Date.now;
  const startedAt = now();

  try {
    formattedResult = await input.invoke({
      browserCallId,
      onResult: (result) => {
        rawResult = result;
        input.onResultReceived?.(result);
      },
    });
  } catch (error) {
    callThrew = true;
    callError = error;
  }

  const cancelled =
    callThrew &&
    input.callSignal?.aborted === true &&
    ((isPlainObject(callError) && callError.name === 'AbortError') ||
      callError === input.callSignal.reason);
  const parsed = readBrowserPayloadMetrics(rawResult);
  const rawError = isPlainObject(rawResult) && rawResult.isError === true;
  const resultSize = callThrew
    ? { bytes: null, errorCode: null }
    : serializedUtf8Bytes(formattedResult);
  let outcome: BrowserPayloadUsageRecord['outcome'];
  if ((callThrew && !cancelled) || rawError) {
    outcome = 'failure';
  } else if (cancelled) {
    outcome = 'blocked';
  } else if (parsed.status === 'invalid') {
    outcome = 'unknown';
  } else if (parsed.status === 'present' && parsed.metrics.outcome === 'blocked') {
    outcome = 'blocked';
  } else if (parsed.status === 'present' && parsed.metrics.outcome !== 'success') {
    outcome = 'failure';
  } else {
    outcome = 'success';
  }

  let errorCode = parsed.status === 'present' ? parsed.metrics.errorCode : null;
  if (errorCode == null) {
    if (cancelled) {
      errorCode = 'MCP_CALL_CANCELLED';
    } else if (callThrew) {
      errorCode = 'MCP_CALL_FAILED';
    } else if (rawError) {
      errorCode = 'MCP_TOOL_ERROR';
    } else {
      errorCode = resultSize.errorCode;
    }
  }

  const record: BrowserPayloadUsageRecord = {
    eventId: browserCallId,
    ...(typeof input.user.tenantId === 'string' ? { tenantId: input.user.tenantId } : {}),
    userId: input.user.id,
    capabilityHubRunId: input.capabilityHubRunId ?? null,
    assistantToolCallId: input.assistantToolCallId ?? null,
    browserCallId: parsed.status === 'present' ? parsed.metrics.browserCallId : null,
    serverName: input.serverName,
    toolName: input.toolName,
    metadataStatus: parsed.status,
    variant: parsed.status === 'present' ? parsed.metrics.variant : null,
    rawVisibleTextUtf8Bytes:
      parsed.status === 'present' ? parsed.metrics.rawVisibleTextUtf8Bytes : null,
    rawDomHtmlUtf8Bytes: parsed.status === 'present' ? parsed.metrics.rawDomHtmlUtf8Bytes : null,
    observationUtf8Bytes: parsed.status === 'present' ? parsed.metrics.observationUtf8Bytes : null,
    toolResultUtf8Bytes: resultSize.bytes,
    candidateCount: parsed.status === 'present' ? parsed.metrics.candidateCount : null,
    retainedCount: parsed.status === 'present' ? parsed.metrics.retainedCount : null,
    tokenCount: parsed.status === 'present' ? parsed.metrics.tokenCount : null,
    tokenizer: parsed.status === 'present' ? parsed.metrics.tokenizer : null,
    tokenCountAccuracy: parsed.status === 'present' ? parsed.metrics.tokenCountAccuracy : null,
    elapsedMs: parsed.status === 'present' ? parsed.metrics.elapsedMs : null,
    mcpCallElapsedMs: Math.max(0, now() - startedAt),
    outcome,
    errorCode,
    recordedAt: new Date(now()),
  };

  try {
    await input.recordBrowserPayloadUsage(record);
  } catch (error) {
    input.reportPersistenceError(error);
  }

  if (callThrew) throw callError;
  return formattedResult;
}
