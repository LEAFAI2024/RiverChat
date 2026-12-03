import { createHash } from 'node:crypto';
import { logger } from '@librechat/data-schemas';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  inputTokensIncludesCache,
  reconcileContextUsageFromEvent,
  resolveUsageModuleFromCapabilityId,
} from 'librechat-data-provider';
import type {
  TCustomConfig,
  TResponseUsage,
  TTokenUsageEvent,
  TContextUsageEvent,
  TTransactionsConfig,
} from 'librechat-data-provider';
import type { SubagentUsageEvent as AgentsSubagentUsageEvent } from '@librechat/agents';
import type {
  StructuredTokenUsage,
  BulkWriteDeps,
  PreparedEntry,
  TxMetadata,
  TokenUsage,
  PricingFns,
} from './transactions';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { EndpointTokenConfig } from '~/types/tokens';
import {
  prepareStructuredTokenSpend,
  bulkWriteTransactions,
  prepareTokenSpend,
} from './transactions';
import { collectDetachedSubagentUsage } from './subagentTaskContext';
import { isFilexCapabilityToolName } from '../leaf/filex/runtime';
import Tokenizer, { type EncodingName } from '~/utils/tokenizer';
import { getSafeErrorMetadata } from '~/utils/errors';
import { countRetainedToolTokens } from './client';

type SpendTokensFn = (txData: TxMetadata, tokenUsage: TokenUsage) => Promise<unknown>;
type SpendStructuredTokensFn = (
  txData: TxMetadata,
  tokenUsage: StructuredTokenUsage,
) => Promise<unknown>;

/**
 * Cache-creation (write) tokens across provider shapes: langchain's
 * `input_token_details.cache_creation`, Anthropic's `cache_creation_input_tokens`,
 * and OpenAI GPT-5.6+'s `cache_write_tokens` (nested or top-level). Kept in one
 * place so the completion-token and billing splits never diverge.
 */
function getCacheCreationTokens(usage: UsageMetadata): number {
  return (
    Number(usage.input_token_details?.cache_creation) ||
    Number(usage.input_token_details?.cache_write_tokens) ||
    Number(usage.cache_creation_input_tokens) ||
    Number(usage.cache_write_tokens) ||
    0
  );
}

/**
 * Resolves `completionTokens` for billing, repairing providers whose
 * `usage_metadata.output_tokens` undercounts.
 *
 * The documented `UsageMetadata` contract (`@langchain/core`) is
 * `total_tokens === input_tokens + output_tokens`. Compliant providers
 * (OpenAI, Anthropic, Google API via agents' `CustomChatGoogleGenerativeAI`)
 * include any reasoning/thinking tokens inside `output_tokens` already,
 * so the invariant holds and this function is a no-op for them.
 *
 * **Vertex AI undercount (issue #13006):** `@langchain/google-common`'s streaming
 * path emits `output_tokens = candidatesTokenCount` and drops `thoughtsTokenCount`,
 * so `total - input > output`. The gap is recovered as `total - input`.
 *
 * **Bedrock cache inflation:** additive providers keep cache tokens
 * separate from `input_tokens`, making
 * `total = input + output + cache_read + cache_creation`. Without adjustment
 * the Vertex recovery fires on every cached step and returns
 * `output + cache_read + cache_creation` instead of `output`, inflating
 * completion counts by orders of magnitude. The fix subtracts the cache
 * adjustment before the gap test — but only for additive providers; subset
 * providers (Anthropic, Google, OpenAI, …) already include cache inside
 * `input_tokens` so their `cacheAdjustment` is zero and the Vertex recovery
 * is unaffected.
 */
function resolveCompletionTokens(usage: UsageMetadata): number {
  const output = Number(usage.output_tokens) || 0;
  const total = Number(usage.total_tokens) || 0;
  const input = Number(usage.input_tokens) || 0;

  // For additive providers (Bedrock), cache tokens are separate
  // from input_tokens and are included in total_tokens, widening the gap
  // independently of any missing thinking tokens. Subtract them so the gap
  // check only fires when output_tokens genuinely undercounts (Vertex case).
  // Subset providers fold cache into input_tokens, so their adjustment is 0.
  const cacheRead =
    Number(usage.input_token_details?.cache_read) || Number(usage.cache_read_input_tokens) || 0;
  const cacheCreation = getCacheCreationTokens(usage);
  const cacheAdjustment = inputTokensIncludesCache(usage.provider) ? 0 : cacheRead + cacheCreation;

  if (total > input + output + cacheAdjustment) {
    return total - input - cacheAdjustment;
  }
  return output;
}

interface SplitUsage {
  /** Non-cached input portion — what gets billed at the standard input rate */
  inputOnly: number;
  cacheCreation: number;
  cacheRead: number;
  /** Total prompt tokens including cached portion */
  totalInput: number;
  /** Output tokens for billing (includes reasoning when omitted from `output_tokens`) */
  completion: number;
}

export interface CollectedUsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
}

export interface CollectedUsageBreakdown {
  total: CollectedUsageTotals;
  primary: CollectedUsageTotals;
  subagent: CollectedUsageTotals;
}

function splitUsage(usage: UsageMetadata): SplitUsage {
  const cacheCreation = getCacheCreationTokens(usage);
  const cacheRead =
    Number(usage.input_token_details?.cache_read) || Number(usage.cache_read_input_tokens) || 0;
  const rawInput = Number(usage.input_tokens) || 0;
  const completion = resolveCompletionTokens(usage);
  if (inputTokensIncludesCache(usage.provider)) {
    return {
      inputOnly: Math.max(0, rawInput - cacheCreation - cacheRead),
      cacheCreation,
      cacheRead,
      totalInput: rawInput,
      completion,
    };
  }
  return {
    inputOnly: rawInput,
    cacheCreation,
    cacheRead,
    totalInput: rawInput + cacheCreation + cacheRead,
    completion,
  };
}

function emptyCollectedUsageTotals(): CollectedUsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    reasoningTokens: 0,
  };
}

/**
 * Normalizes every billed model call before folding it into API response totals.
 * The same provider-aware split used by billing keeps additive cache tokens and
 * repaired provider output counts consistent without coupling billing to one
 * external wire format.
 */
export function aggregateCollectedUsage(
  collectedUsage: ReadonlyArray<UsageMetadata | null | undefined>,
): CollectedUsageBreakdown {
  const primary = emptyCollectedUsageTotals();
  const subagent = emptyCollectedUsageTotals();

  for (const usage of collectedUsage) {
    if (usage == null) {
      continue;
    }
    const { totalInput, cacheRead, completion } = splitUsage(usage);
    const bucket = usage.usage_type === 'subagent' ? subagent : primary;
    const reasoningTokens =
      Number(
        usage.output_token_details?.reasoning ?? usage.output_token_details?.reasoning_tokens,
      ) || 0;
    bucket.inputTokens += totalInput;
    bucket.outputTokens += completion;
    bucket.totalTokens += totalInput + completion;
    bucket.cacheReadTokens += cacheRead;
    bucket.reasoningTokens += reasoningTokens;
  }

  return {
    total: {
      inputTokens: primary.inputTokens + subagent.inputTokens,
      outputTokens: primary.outputTokens + subagent.outputTokens,
      totalTokens: primary.totalTokens + subagent.totalTokens,
      cacheReadTokens: primary.cacheReadTokens + subagent.cacheReadTokens,
      reasoningTokens: primary.reasoningTokens + subagent.reasoningTokens,
    },
    primary,
    subagent,
  };
}

export interface RecordUsageDeps {
  spendTokens: SpendTokensFn;
  spendStructuredTokens: SpendStructuredTokensFn;
  pricing?: PricingFns;
  bulkWriteOps?: BulkWriteDeps;
  isPrincipalActive?: (userId: string) => Promise<boolean>;
}

/**
 * Configured-rate USD estimate of one model call. Reuses the exact billing
 * functions (`prepareTokenSpend`/`prepareStructuredTokenSpend` → `getMultiplier`
 * with `inputTokenCount` for premium tiers) so the figure emitted to the
 * configured token prices (premium tiers, cache rates); it is not a provider
 * invoice. `tokenValue` is credits (USD × 1e6).
 */
export function computeUsageCostUSD(
  usage: UsageMetadata,
  pricing: PricingFns,
  endpointTokenConfig?: EndpointTokenConfig,
): number | undefined {
  const { inputOnly, cacheCreation, cacheRead, completion } = splitUsage(usage);
  const totalInputTokens = inputOnly + cacheCreation + cacheRead;
  if (
    (cacheCreation > 0 &&
      pricing.getCacheMultiplier({
        cacheType: 'write',
        model: usage.model,
        endpointTokenConfig,
        inputTokenCount: totalInputTokens,
      }) == null) ||
    (cacheRead > 0 &&
      pricing.getCacheMultiplier({
        cacheType: 'read',
        model: usage.model,
        endpointTokenConfig,
        inputTokenCount: totalInputTokens,
      }) == null)
  ) {
    // Do not substitute the ordinary input rate for a reported cache bucket:
    // that would produce a plausible but unsupported provider-cost estimate.
    return undefined;
  }

  /** user/context/conversationId only populate the transaction doc, which is
   *  discarded here — only `tokenValue` (credits) is summed */
  const txData: TxMetadata = {
    user: '',
    context: 'message',
    conversationId: '',
    model: usage.model,
    endpointTokenConfig,
  };
  const entries =
    cacheCreation > 0 || cacheRead > 0
      ? prepareStructuredTokenSpend(
          txData,
          {
            promptTokens: {
              input: inputOnly,
              write: cacheCreation,
              read: cacheRead,
            },
            completionTokens: completion,
          },
          pricing,
        )
      : prepareTokenSpend(
          txData,
          { promptTokens: inputOnly, completionTokens: completion },
          pricing,
        );
  const credits = entries.reduce((sum, entry) => sum + Math.abs(entry.tokenValue), 0);
  return credits / 1e6;
}

function hasReportedTokenCounts(usage: UsageMetadata): boolean {
  const counts = [
    usage.input_tokens,
    usage.output_tokens,
    usage.total_tokens,
    usage.cache_creation_input_tokens,
    usage.cache_read_input_tokens,
    usage.cache_write_tokens,
    usage.input_token_details?.cache_creation,
    usage.input_token_details?.cache_read,
    usage.input_token_details?.cache_write_tokens,
    usage.output_token_details?.reasoning,
    usage.output_token_details?.reasoning_tokens,
    usage.output_token_details?.audio,
  ];
  return counts.some((count) => typeof count === 'number' && Number.isFinite(count));
}

function resolveEstimatedCallCostUsd(
  usage: UsageMetadata,
  pricing: PricingFns | undefined,
  endpointTokenConfig: EndpointTokenConfig | undefined,
  fallbackModel: string | undefined,
): number | undefined {
  if (!hasReportedTokenCounts(usage)) {
    return undefined;
  }

  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
    return usage.cost;
  }
  if (!pricing) {
    return undefined;
  }

  try {
    const estimated = computeUsageCostUSD(
      { ...usage, model: usage.model ?? fallbackModel },
      pricing,
      endpointTokenConfig,
    );
    return estimated != null && Number.isFinite(estimated) && estimated >= 0
      ? estimated
      : undefined;
  } catch (error) {
    logger.warn('[packages/api #recordCollectedUsage] Could not estimate model call cost', {
      model: usage.model ?? fallbackModel,
      provider: usage.provider,
      modelCallRunId: usage.runId,
      modelCallSeq: usage.seq,
      error: getSafeErrorMetadata(error),
    });
    return undefined;
  }
}

/**
 * Aggregates the per-model-call `on_token_usage` payloads emitted for one
 * response into a single rollup, persisted on `responseMessage.metadata.usage`.
 *
 * Each event is normalized into display units with the SAME logic the live
 * client uses (`splitUsage`: input excludes cache, output is repaired) BEFORE
 * summing, so the rollup reproduces the live branch/total usage exactly even
 * when a turn mixes providers (e.g. a summarization or subagent call on a
 * different provider than the primary). `cost` is the additive sum of the
 * configured-rate per-event estimates, included only when at least one event
 * carried it (i.e. `interface.contextCost` was on).
 */
export function aggregateEmittedUsage(
  events: ReadonlyArray<TTokenUsageEvent>,
): TResponseUsage | null {
  if (events.length === 0) {
    return null;
  }
  let input = 0;
  let output = 0;
  let cacheWrite = 0;
  let cacheRead = 0;
  let cost = 0;
  /** Persist cost only with COMPLETE coverage — every call priced. A partial
   *  sum (e.g. one call's `computeUsageCostUSD` threw and emitted without cost)
   *  would read back as authoritative and under-report; omitting it makes the
   *  client treat coverage as unknown and hide the cost, matching the live fold.
   *  Naturally false when `contextCost` is off (no event carries cost). */
  let allHaveCost = true;
  for (const event of events) {
    const units = normalizeEventUnits(event);
    input += units.input;
    output += units.output;
    cacheWrite += units.cacheWrite;
    cacheRead += units.cacheRead;
    if (event.cost != null) {
      cost += event.cost;
    } else {
      allHaveCost = false;
    }
  }
  const rollup: TResponseUsage = { input, output, cacheWrite, cacheRead };
  if (allHaveCost) {
    rollup.cost = cost;
  }
  return rollup;
}

/**
 * Per-event display-unit normalization, mirroring the client's
 * `normalizeUsageUnits` EXACTLY — including the magnitude fallback when
 * `provider` is absent — so a reloaded rollup matches what the live client
 * folded. This is deliberately distinct from billing `splitUsage`, which treats
 * a missing provider as additive (no magnitude fallback); the divergence only
 * surfaces for provider-less cached events (e.g. some OpenAI-compatible/custom
 * payloads), where the client subtracts cache from input but `splitUsage`
 * would not. Keep in sync with `normalizeUsageUnits` in client/src/utils/tokens.ts.
 */
function normalizeEventUnits(event: TTokenUsageEvent): {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
} {
  const rawInput = event.input_tokens ?? 0;
  const rawOutput = event.output_tokens ?? 0;
  const total = event.total_tokens ?? 0;
  const cacheWrite = event.input_token_details?.cache_creation ?? 0;
  const cacheRead = event.input_token_details?.cache_read ?? 0;
  const includesCache =
    event.provider != null
      ? inputTokensIncludesCache(event.provider)
      : cacheWrite + cacheRead <= rawInput;
  const cacheAdjustment = includesCache ? 0 : cacheRead + cacheWrite;
  const output =
    total > rawInput + rawOutput + cacheAdjustment ? total - rawInput - cacheAdjustment : rawOutput;
  return {
    input: includesCache ? Math.max(0, rawInput - cacheRead - cacheWrite) : rawInput,
    output,
    cacheWrite,
    cacheRead,
  };
}

/** The final primary (non-tagged) model call belonging to the snapshot's run —
 *  the call the latest pre-invoke snapshot precedes. Filtering by `runId` prevents
 *  a parallel run's later usage from being attributed to this snapshot; untagged
 *  events (older lib / resume) match any run for back-compat. */
function finalPrimaryCall(
  events: ReadonlyArray<TTokenUsageEvent>,
  runId?: string,
): TTokenUsageEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.usage_type != null) {
      continue;
    }
    if (runId != null && event.runId != null && event.runId !== runId) {
      continue;
    }
    return event;
  }
  return undefined;
}

const finiteNonNegativeInteger = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value)));
};

/**
 * Sanitizes persisted per-tool counts and drops zero entries. Null-prototype
 * records keep tool names as data keys; the cap bounds each result-message share.
 */
const normalizePersistedTokenRecord = (
  value: unknown,
  maxTotal?: number,
): Record<string, number> | undefined => {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const normalized: Record<string, number> = Object.create(null);
  let remaining = maxTotal;
  let found = false;
  for (const [name, rawCount] of Object.entries(value)) {
    const count = finiteNonNegativeInteger(rawCount);
    if (count == null) {
      continue;
    }
    const bounded = remaining == null ? count : Math.min(count, remaining);
    if (bounded === 0) {
      continue;
    }
    normalized[name] = bounded;
    found = true;
    if (remaining != null) {
      remaining -= bounded;
    }
  }
  return found ? normalized : undefined;
};

/**
 * The counted tool results a save path attaches to its snapshot, or `undefined`
 * when there are none to attach.
 *
 * Only a turn that stopped at the tool-call limit retains any: it keeps the
 * results of the tools its final call requested, and the snapshot describing that
 * call precedes them with no further call to produce a new one. Every other
 * ending leaves nothing behind — a turn that finishes normally ends on model
 * text, and a turn whose tools ran gets another call, hence another snapshot.
 * A result that cannot be counted exactly withdraws the whole figure rather than
 * contributing a guess (see `countRetainedToolTokens`).
 *
 * `countExact` is the run's own exact counter. It defaults to the shared
 * tokenizer for the given encoding — the same one the SDK counted the snapshot
 * with, which is the point — and is a parameter so a caller (or a test) can
 * supply its own without reaching into module state. `maxCountChars` is the
 * deployment's ceiling on that work (`endpoints.agents.maxRetainedToolCountChars`).
 */
export function resolveRetainedToolTokens({
  stoppedAtToolLimit,
  contentParts,
  priorToolCallIds,
  encoding,
  maxCountChars,
  countExact = (text: string) => Tokenizer.countExactTokens(text, encoding),
}: {
  stoppedAtToolLimit: boolean;
  contentParts: ReadonlyArray<unknown> | null | undefined;
  priorToolCallIds: ReadonlySet<string> | null | undefined;
  encoding: EncodingName;
  maxCountChars?: number;
  countExact?: (text: string) => number | undefined;
}): number | undefined {
  if (!stoppedAtToolLimit) {
    return undefined;
  }
  return countRetainedToolTokens({
    contentParts,
    priorToolCallIds,
    countExact,
    maxCountChars,
    isClaude: encoding === 'claude',
  });
}

/**
 * Projects the latest live context snapshot into the blob persisted on
 * `responseMessage.metadata.contextUsage`. Reconciles the calibrated estimate to
 * the final call's ACTUAL prompt tokens (the SDK multiplier over-inflates
 * `messageTokens`, badly so when a provider injects server-side content like web
 * search), so a reloaded turn shows the real context — not a several×-too-high
 * number. Sanitizes malformed optional token fields, bounds each result-message
 * share by the parent total, and records the final call's output as
 * `completedOutputTokens` so rehydration adds the same post-snapshot delta the
 * live gauge did. The client re-anchors the blob to the response message id on
 * load.
 *
 * `retainedToolTokens` is the second post-snapshot delta: the counted tool
 * results a turn that stopped at the tool-call limit keeps beyond its last
 * snapshot (see `countRetainedToolTokens`). It stays a separate field rather than
 * being folded into `breakdown.messageTokens`, which is provider-reconciled — a
 * locally counted figure added there would silently become part of the exact
 * accounting. Zero and malformed values are dropped, so a normal turn carries
 * nothing new.
 */
export function buildPersistedContextUsage(
  snapshot: TContextUsageEvent,
  usageEvents: ReadonlyArray<TTokenUsageEvent> = [],
  options: { retainedToolTokens?: number } = {},
): TContextUsageEvent {
  const finalCall = finalPrimaryCall(usageEvents, snapshot.runId);
  const reconciled = finalCall ? reconcileContextUsageFromEvent(snapshot, finalCall) : snapshot;
  const { breakdown } = reconciled;
  const messageTokens = finiteNonNegativeInteger(breakdown.messageTokens) ?? 0;
  const toolTokenCounts = normalizePersistedTokenRecord(breakdown.toolTokenCounts);
  const rawToolMessageTokens = finiteNonNegativeInteger(breakdown.toolMessageTokens);
  const toolMessageTokens =
    rawToolMessageTokens == null ? undefined : Math.min(rawToolMessageTokens, messageTokens);
  const toolMessageTokenCounts =
    toolMessageTokens != null
      ? normalizePersistedTokenRecord(breakdown.toolMessageTokenCounts, toolMessageTokens)
      : undefined;
  const persistedBreakdown = { ...breakdown, messageTokens };
  if (toolTokenCounts == null) {
    delete persistedBreakdown.toolTokenCounts;
  } else {
    persistedBreakdown.toolTokenCounts = toolTokenCounts;
  }
  if (toolMessageTokens == null) {
    delete persistedBreakdown.toolMessageTokens;
    delete persistedBreakdown.toolMessageTokenCounts;
  } else {
    persistedBreakdown.toolMessageTokens = toolMessageTokens;
    if (toolMessageTokenCounts == null) {
      delete persistedBreakdown.toolMessageTokenCounts;
    } else {
      persistedBreakdown.toolMessageTokenCounts = toolMessageTokenCounts;
    }
  }
  const retainedToolTokens = finiteNonNegativeInteger(options.retainedToolTokens);
  return {
    ...reconciled,
    breakdown: persistedBreakdown,
    ...(retainedToolTokens != null && retainedToolTokens > 0 && { retainedToolTokens }),
  };
}

/**
 * Sum of this response's output tokens already folded into a later snapshot's
 * pre-invoke baseline that the response message's `tokenCount` ALSO carries — the
 * overlap `computeSummaryUsedTokens` subtracts from the marker so the live-path
 * client estimate (`summaryBaseline + responseTokenCount`) doesn't double-count:
 *  - earlier tool-loop PRIMARY calls: a multi-call turn's first output sits in the
 *    kept-message context of the next call's snapshot AND in `tokenCount`.
 *  - the SUMMARIZATION call's generated summary: it sits in the snapshot baseline
 *    as `summaryTokens` AND in `tokenCount` (`recordCollectedUsage` folds
 *    summarization completion into the reported output total; subagent/sequential
 *    are kept out of that total, so they are excluded here too).
 *
 * Both are matched by `runId` and bounded by `beforeIndex` to the calls that
 * preceded the snapshot. The summarize detour inherits the graph run id
 * (`traceConfig` spreads `config.metadata.run_id`), so it shares the snapshot's
 * `runId`; a parallel sibling run's summary carries a DIFFERENT `runId` and must
 * NOT be subtracted (its summary lives in the sibling's baseline, not this one).
 * Untagged events (older lib / resume) match any run for back-compat.
 *
 * Only the live path (which builds `tokenCount` via `recordCollectedUsage`) calls
 * this; the abort path subtracts nothing — see {@link buildAbortedResponseMetadata}.
 */
export function priorRunOutputTokens(
  events: ReadonlyArray<TTokenUsageEvent>,
  beforeIndex: number,
  runId?: string,
): number {
  let total = 0;
  const end = Math.min(beforeIndex, events.length);
  for (let i = 0; i < end; i++) {
    const event = events[i];
    if (event.usage_type != null && event.usage_type !== 'summarization') {
      continue;
    }
    if (runId != null && event.runId != null && event.runId !== runId) {
      continue;
    }
    total += normalizeEventUnits(event).output;
  }
  return total;
}

/**
 * Pre-invoke compacted context size for a summarized turn (instructions +
 * summary + kept messages), or `undefined` when the turn did not summarize.
 * Persisted as the lightweight `summaryUsedTokens` marker so the client estimate
 * fallback caps the discarded pre-summary history instead of re-summing it (the
 * gauge otherwise reads 100% in perpetuity after a compaction). Pre-invoke, so
 * it carries none of the `completedOutputTokens` ambiguity that keeps the full
 * snapshot off some save paths. `summaryTokens` is a SEPARATE breakdown field, so
 * the non-`remainingContextTokens` fallback adds it explicitly.
 *
 * `priorOutputTokens` (this response's earlier tool-loop outputs, see
 * {@link priorRunOutputTokens}) is subtracted: those tokens are inside the
 * baseline's kept messages AND in the response message's `tokenCount` the client
 * adds on top, so leaving them in the marker double-counts them on a tool-loop
 * summarized turn. Single-call turns pass 0 and are unaffected.
 */
export function computeSummaryUsedTokens(
  snapshot: TContextUsageEvent | null | undefined,
  priorOutputTokens = 0,
): number | undefined {
  const summaryTokens = snapshot?.breakdown?.summaryTokens ?? 0;
  if (!snapshot || summaryTokens <= 0) {
    return undefined;
  }
  const maxTokens = snapshot.contextBudget ?? snapshot.breakdown.maxContextTokens ?? 0;
  const baseUsed =
    snapshot.remainingContextTokens != null
      ? maxTokens - snapshot.remainingContextTokens
      : (snapshot.effectiveInstructionTokens ?? snapshot.breakdown.instructionTokens ?? 0) +
        summaryTokens +
        (snapshot.breakdown.messageTokens ?? 0);
  const adjusted = baseUsed - Math.max(0, priorOutputTokens);
  return adjusted > 0 ? Math.round(adjusted) : undefined;
}

function parseUsageEvents(value?: string | null): TTokenUsageEvent[] {
  if (typeof value !== 'string' || value.length === 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as TTokenUsageEvent[]) : [];
  } catch {
    return [];
  }
}

/**
 * Builds the response `metadata` for a STOPPED generation from the job's
 * persisted emitted usage, so a stopped reply keeps its accurate cost rollup on
 * reload (finding: stopped responses otherwise lose cost). Shared by every abort
 * save path (agents abort route + legacy abort middleware).
 *
 * Deliberately omits the full `contextUsage`: unlike the live path, the abort
 * path can't tell whether the FINAL call (the one the latest snapshot precedes)
 * emitted usage — the job stores only the latest snapshot, not the snapshot
 * count. If the final call emitted none, `completedOutputTokens` would reuse an
 * earlier call's output the snapshot already counts → reload over-reports. So a
 * stopped response falls back to the per-message gauge estimate on reload.
 *
 * It DOES persist the `summaryUsedTokens` marker when the stopped turn had
 * summarized: that marker is pre-invoke (no `completedOutputTokens` ambiguity),
 * and without it the fallback estimate re-sums the history the compaction
 * discarded — leaving a stopped summarized turn pinned at 100%. Unlike the live
 * path, the abort `tokenCount` comes from `countTokens(text)` (abortMiddleware) or
 * is absent (agents abort route) — it does NOT fold in the summarization or
 * earlier-call output the way `recordCollectedUsage` does. So the marker subtracts
 * NOTHING: the full pre-invoke baseline is correct, and the client adds only the
 * partial answer text on top (no overlap to cancel).
 */
export function buildAbortedResponseMetadata(
  job: { tokenUsage?: string | null; contextUsage?: string | null } | null | undefined,
): { usage?: TResponseUsage; summaryUsedTokens?: number } | undefined {
  const events = parseUsageEvents(job?.tokenUsage);
  const usage = aggregateEmittedUsage(events);

  let snapshot: TContextUsageEvent | null = null;
  if (typeof job?.contextUsage === 'string' && job.contextUsage.length > 0) {
    try {
      snapshot = JSON.parse(job.contextUsage) as TContextUsageEvent;
    } catch {
      snapshot = null;
    }
  }
  /** Subtract nothing: the abort `tokenCount` (countTokens(text) or absent) does
   *  not fold in summarization/earlier-call output, so the full baseline is the
   *  marker and the client's partial-text addition has no overlap to cancel. */
  const summaryUsedTokens = computeSummaryUsedTokens(snapshot);

  const metadata: { usage?: TResponseUsage; summaryUsedTokens?: number } = {};
  if (usage) {
    metadata.usage = usage;
  }
  if (summaryUsedTokens != null) {
    metadata.summaryUsedTokens = summaryUsedTokens;
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/**
 * Resolves the endpoint token config for a usage item by its producing agent.
 * Multi-endpoint graphs tag each call with `agentId`; that agent's resolved
 * config is authoritative — including `undefined`, which means "no configured
 * rates, use built-in pricing" (e.g. a non-custom agent in a custom-primary
 * graph). Only an untagged or unknown agent falls back to `fallback` (the
 * primary config), so single-endpoint graphs are unchanged. `byAgentId` must
 * hold an entry for every known agent (value may be `undefined`) so `has`
 * distinguishes "known, no rates" from "unknown".
 */
export function resolveAgentTokenConfig({
  agentId,
  byAgentId,
  fallback,
}: {
  agentId?: string | null;
  byAgentId?: Map<string, EndpointTokenConfig | undefined>;
  fallback?: EndpointTokenConfig;
}): EndpointTokenConfig | undefined {
  if (agentId != null && byAgentId?.has(agentId)) {
    return byAgentId.get(agentId);
  }
  return fallback;
}

/**
 * The `context` a run stamps on the usage transactions it records on exit. A stopped run
 * still owns what it consumed — the abort route only signals — so it records under
 * `'abort'` rather than skipping, and a completed run under `'message'`.
 */
export function resolveRunUsageContext(aborted: boolean): 'abort' | 'message' {
  return aborted ? 'abort' : 'message';
}

/**
 * Whether a run already recorded provider-reported consumption for this response.
 * `BaseClient` falls back to text-count billing whenever the recorded usage has no
 * positive output count, which would charge the prompt a second time after
 * {@link recordCollectedUsage} debited it — a stopped call may report input tokens
 * and no output. An all-zero report is treated as unreported so the estimate still applies.
 */
export function hasRecordedProviderUsage(
  usage: Pick<UsageMetadata, 'input_tokens' | 'output_tokens'> | null | undefined,
): boolean {
  return usage != null && ((usage.input_tokens ?? 0) > 0 || (usage.output_tokens ?? 0) > 0);
}

const NON_PRIMARY_USAGE_TYPES: ReadonlySet<string> = new Set([
  'summarization',
  'subagent',
  'sequential',
]);

/**
 * Whether any primary (response) call in the collected usage reported consumption. The stream
 * aggregate {@link recordCollectedUsage} returns takes its input from the first primary entry
 * only, so a later cancelled call that reported input alone is billed yet invisible there.
 */
export function hasRecordedPrimaryUsage(
  collectedUsage: ReadonlyArray<UsageMetadata | null | undefined> | null | undefined,
): boolean {
  return (
    collectedUsage?.some(
      (usage) =>
        usage != null &&
        !NON_PRIMARY_USAGE_TYPES.has(usage.usage_type ?? '') &&
        hasRecordedProviderUsage(usage),
    ) === true
  );
}

export interface FallbackTokenUsageParams {
  /** Usage the run already recorded for this response, when it recorded any. */
  usage?:
    | (Pick<UsageMetadata, 'input_tokens' | 'output_tokens'> & {
        reasoning_tokens?: number;
      })
    | null;
  /** Every entry the run collected; a billed call the aggregate hides still suppresses the estimate. */
  collectedUsage?: ReadonlyArray<UsageMetadata | null | undefined> | null;
  promptTokens?: number;
  completionTokens?: number;
  /** Whether the run was stopped; labels the row when no explicit `context` is given. */
  aborted?: boolean;
  /** Explicit transaction label; otherwise derived from `aborted`. */
  context?: string;
  /** Transaction fields the caller owns: user, conversation, message, model, config. */
  txMetadata: Omit<TxMetadata, 'context'>;
}

/**
 * Text-count billing for a response whose provider usage was never recorded — the
 * fallback `BaseClient` takes when the recorded usage has no positive output count.
 * Once provider usage was recorded it is already billed, so this records nothing
 * (see {@link hasRecordedProviderUsage}). A reasoning count the estimate cannot see is
 * billed as its own `'reasoning'` row. Failures are logged, never thrown, so a billing
 * error cannot fail the response that was already produced.
 */
export async function recordFallbackTokenUsage(
  deps: Pick<RecordUsageDeps, 'spendTokens'>,
  {
    usage,
    collectedUsage,
    promptTokens,
    completionTokens,
    aborted = false,
    context = resolveRunUsageContext(aborted),
    txMetadata,
  }: FallbackTokenUsageParams,
): Promise<void> {
  if (hasRecordedPrimaryUsage(collectedUsage) || hasRecordedProviderUsage(usage)) {
    return;
  }
  try {
    await deps.spendTokens({ ...txMetadata, context }, { promptTokens, completionTokens });
    const reasoningTokens = usage?.reasoning_tokens;
    if (typeof reasoningTokens === 'number') {
      await deps.spendTokens(
        { ...txMetadata, context: 'reasoning' },
        { completionTokens: reasoningTokens },
      );
    }
  } catch (error) {
    logger.error(
      '[recordFallbackTokenUsage] Error recording token usage',
      getSafeErrorMetadata(error),
    );
  }
}

export interface RecordUsageParams {
  user: string;
  conversationId: string;
  /** Server-owned source for the provider call; never derive from prompt/job/context/model. */
  moduleCode: string;
  /** Server-owned source action for the provider call. */
  actionCode: string;
  /** Trusted server-side capability ID; never read from model arguments or prompt text. */
  capabilityId?: string;
  capabilityExecutionId?: string;
  /** Correlates usage rows only when a trusted operation identity is available. */
  operationId?: string;
  /** Optional business object identity, such as a single work order or document. */
  subjectType?: string;
  subjectId?: string;
  collectedUsage: UsageMetadata[];
  model?: string;
  context?: string;
  messageId?: string;
  /** Server-issued run identity; never sourced from the client request body. */
  capabilityHubRunId?: string;
  /** Validated request identity copied from the server request admission path. */
  clientRequestId?: string;
  balance?: Partial<TCustomConfig['balance']> | null;
  transactions?: Partial<TTransactionsConfig>;
  endpointTokenConfig?: EndpointTokenConfig;
  /**
   * Per-usage endpoint token config resolver for multi-endpoint graphs. Called
   * with each usage item; when provided it is authoritative — its result prices
   * that item, including `undefined` (built-in pricing for a known agent with no
   * configured rates). It owns its own fallback to the primary config for
   * untagged/unknown agents (see {@link resolveAgentTokenConfig}). Single-config
   * callers (responses.js / openai.js) omit it and use `endpointTokenConfig`.
   */
  resolveEndpointTokenConfig?: (usage: UsageMetadata) => EndpointTokenConfig | undefined;
}

export interface RecordUsageResult {
  input_tokens: number;
  output_tokens: number;
}

export interface ModelUsageSource {
  moduleCode: string;
  actionCode: string;
}

/** Coarse request-level attribution for an Agent run that executed FileX. */
export function resolveAgentRunUsageSource(filexToolExecuted: boolean): ModelUsageSource {
  return filexToolExecuted === true
    ? { moduleCode: 'filex', actionCode: 'filex_related_turn' }
    : { moduleCode: 'agent', actionCode: 'general' };
}

/** Per-primary-turn signal kept in process memory, outside graph config and checkpoints. */
export interface ModelUsageAttributionState {
  browserToolResultReceived: boolean;
  workloadSource: ModelUsageSource | null;
  workloadSources: ModelUsageSource[];
}

const modelUsageAttributionStorage = new AsyncLocalStorage<ModelUsageAttributionState>();

export function createModelUsageAttributionState(): ModelUsageAttributionState {
  return {
    browserToolResultReceived: false,
    workloadSource: null,
    workloadSources: [],
  };
}

function mapModelUsageTools(
  toolNames: string[],
  moduleCode: string,
  actionCode: string,
): Array<[string, ModelUsageSource]> {
  return toolNames.map((toolName) => [toolName, { moduleCode, actionCode }]);
}

const MODEL_USAGE_TOOL_SOURCES: ReadonlyMap<string, ModelUsageSource> = new Map([
  ...mapModelUsageTools(['leaf_private_email_read'], 'email', 'email_related_turn'),
  ...mapModelUsageTools(
    [
      'leaf_private_email_search',
      'leaf_private_email_message_read',
      'leaf_private_email_draft',
      'leaf_private_email_send',
    ],
    'email',
    'email_related_turn',
  ),
  ...mapModelUsageTools(
    [
      'leaf_company_whatsapp_lines',
      'leaf_company_whatsapp_chats',
      'leaf_company_whatsapp_messages',
      'leaf_company_whatsapp_send',
    ],
    'whatsapp',
    'whatsapp_related_turn',
  ),
  ...mapModelUsageTools(
    [
      'leaf_calendar_list_appointments',
      'leaf_calendar_set_appointment',
      'leaf_calendar_update_appointment',
      'leaf_calendar_delete_appointment',
    ],
    'calendar',
    'calendar_related_turn',
  ),
  ...mapModelUsageTools(
    [
      'leaf_pms_get_work_orders',
      'leaf_pms_get_work_order_assignees',
      'leaf_pms_create_work_order',
      'leaf_pms_update_work_order',
      'leaf_pms_assign_work_order_assignees',
      'leaf_pms_get_ai_task_details',
      'leaf_pms_update_ai_task',
      'leaf_pms_update_ai_subtask',
      'leaf_todo_create_reminder',
    ],
    'tasks',
    'task_related_turn',
  ),
  ...mapModelUsageTools(['web_search'], 'web_search', 'web_search_related_turn'),
  ...mapModelUsageTools(['file_search'], 'filex', 'file_related_turn'),
  ...mapModelUsageTools(
    [
      'dalle',
      'dall-e',
      'stable-diffusion',
      'flux',
      'gemini_image_gen',
      'image_gen_oai',
      'image_edit_oai',
    ],
    'image_vision',
    'image_related_turn',
  ),
  ...mapModelUsageTools(
    ['leaf_get_houses', 'leaf_get_house_members', 'leaf_find_houses', 'leaf_find_house_members'],
    'visitor',
    'visitor_related_turn',
  ),
  ...mapModelUsageTools(
    ['leaf_get_group_users', 'leaf_find_group_users_by_role'],
    'community',
    'community_related_turn',
  ),
  ...mapModelUsageTools(
    ['leaf_get_facility_items', 'leaf_get_facility_bookings', 'leaf_get_facility_availability'],
    'amenities',
    'amenities_related_turn',
  ),
  ...mapModelUsageTools(['leaf_search_work_categories'], 'work_categories', 'category_search'),
  ...mapModelUsageTools(['leaf_generate_report'], 'report_generation', 'report_generate'),
  ...mapModelUsageTools(['leaf_prepare_work_update'], 'tasks', 'task_related_turn'),
  ...mapModelUsageTools(['leaf_capability_hub'], 'capability_hub', 'capability_discovery'),
  ...mapModelUsageTools(['tool_search'], 'tool_discovery', 'search'),
  ...mapModelUsageTools(['leaf_report_matter_intents'], 'matter', 'intent_capture'),
  ...mapModelUsageTools(
    [
      'leaf_sop_list_tree',
      'leaf_sop_read_file',
      'leaf_sop_write_file',
      'leaf_sop_create_file',
      'leaf_sop_create_folder',
      'leaf_sop_delete_file',
      'leaf_sop_list_masters',
      'leaf_sop_create_master',
      'leaf_sop_list_errors',
      'leaf_sop_get_error',
      'leaf_sop_get_manifest',
      'leaf_sop_changes_since',
      'leaf_sop_resolve_error',
      'leaf_sop_smartio_crop_to_form',
      'leaf_sop_smartio_list_forms',
      'leaf_sop_smartio_get_form',
      'leaf_sop_smartio_submit_form',
      'leaf_sop_smartio_list_submissions',
      'leaf_sop_smartio_get_submission',
      'leaf_sop_smartio_list_tasks',
      'leaf_sop_smartio_get_task',
      'leaf_sop_smartio_update_form_layout',
      'leaf_sop_smartio_complete_task',
      'leaf_sop_smartio_list_library_artifacts',
    ],
    'wiki',
    'wiki_related_turn',
  ),
]);

/** Give configured MCP servers stable, separate module codes without storing user arguments. */
export function resolveMcpToolUsageSource(
  serverName: unknown,
  toolName: unknown,
): ModelUsageSource {
  if (typeof toolName === 'string') {
    const registered = MODEL_USAGE_TOOL_SOURCES.get(toolName);
    if (registered) return registered;
  }
  return {
    moduleCode: createUsageSourceCode('mcp', serverName),
    actionCode: createUsageSourceCode('tool', toolName),
  };
}

function createUsageSourceCode(prefix: string, value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const slug = raw
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 14)
    .replace(/_+$/g, '');
  const digest = createHash('sha256')
    .update(raw || 'unknown')
    .digest('hex')
    .slice(0, 8);
  return `${prefix}_${slug || 'unknown'}_${digest}`;
}

/** Records a server-observed target; mixed targets stay together without fake cost splits. */
export function recordModelUsageWorkload(source: ModelUsageSource): void {
  const attribution = modelUsageAttributionStorage.getStore();
  if (attribution == null) return;
  const verifiedSource = assertModelUsageSource(source);
  if (
    !attribution.workloadSources.some(
      (existing) =>
        existing.moduleCode === verifiedSource.moduleCode &&
        existing.actionCode === verifiedSource.actionCode,
    )
  ) {
    attribution.workloadSources.push(verifiedSource);
  }
  if (attribution.workloadSource == null) {
    attribution.workloadSource = verifiedSource;
    return;
  }
  if (
    attribution.workloadSource.moduleCode !== verifiedSource.moduleCode ||
    attribution.workloadSource.actionCode !== verifiedSource.actionCode
  ) {
    attribution.workloadSource = {
      moduleCode: 'multi_tool',
      actionCode: 'mixed_task_round',
    };
  }
}

/** Maps a server-owned LEAF module name into the stable usage taxonomy. */
export function resolveLeafModuleUsageSource(moduleName: string): ModelUsageSource | undefined {
  switch (moduleName) {
    case 'MODULE__VISITOR':
      return { moduleCode: 'visitor', actionCode: 'visitor_related_turn' };
    case 'MODULE__AMENITIES':
      return { moduleCode: 'amenities', actionCode: 'amenities_related_turn' };
    case 'MODULE__PMS':
      return { moduleCode: 'tasks', actionCode: 'task_related_turn' };
    default:
      if (!/^MODULE__[A-Z0-9_]+$/.test(moduleName)) return undefined;
      return {
        moduleCode: createUsageSourceCode('leaf', moduleName.slice('MODULE__'.length)),
        actionCode: 'leaf_related_turn',
      };
  }
}

/** Records only exact tool names delivered by a server-side execution callback. */
export function recordModelUsageToolResult(
  toolName: unknown,
  input?: unknown,
  isMcpExecution = false,
  executionSource?: ModelUsageSource,
): void {
  if (typeof toolName !== 'string') return;
  // Discovery calls identify or expose a capability; they do not execute module work.
  // Let the later server-observed executor determine the turn's workload source.
  if (toolName === 'leaf_capability_hub' || toolName === 'tool_search') return;
  const filexToolName: unknown = toolName;
  if (isFilexCapabilityToolName(filexToolName)) {
    recordModelUsageWorkload({
      moduleCode: 'filex',
      actionCode: 'filex_related_turn',
    });
    return;
  }
  const registeredSource = MODEL_USAGE_TOOL_SOURCES.get(toolName);
  if (registeredSource != null) {
    recordModelUsageWorkload(registeredSource);
    return;
  }
  if (toolName === 'leaf_query_local_work_sql') {
    const sourceValue =
      input !== null && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>).sources
        : undefined;
    const sources = Array.isArray(sourceValue) ? sourceValue : [];
    if (sources.length > 0 && sources.every((item) => item === 'tasks' || item === 'work_orders')) {
      recordModelUsageWorkload({
        moduleCode: 'tasks',
        actionCode: 'task_related_turn',
      });
      return;
    }
    if (sources.length === 1 && sources[0] === 'company_data') {
      recordModelUsageWorkload({ moduleCode: 'company_data', actionCode: 'company_data_query' });
      return;
    }
    if (
      sources.includes('company_data') &&
      sources.some((item) => item === 'tasks' || item === 'work_orders')
    ) {
      recordModelUsageWorkload({ moduleCode: 'multi_tool', actionCode: 'mixed_task_round' });
      return;
    }
  }
  if (executionSource != null) {
    recordModelUsageWorkload(executionSource);
    return;
  }
  if (isMcpExecution) {
    recordModelUsageWorkload(resolveMcpToolUsageSource('unknown', toolName));
    return;
  }
  if (toolName.startsWith('leaf_')) {
    recordModelUsageWorkload({
      moduleCode: 'other_leaf',
      actionCode: createUsageSourceCode('tool', toolName),
    });
    return;
  }
  // This callback represents a server-observed tool execution. Preserve the
  // operation identity when no module registry entry exists; never relabel it
  // as an ordinary conversation because that would hide integration usage.
  recordModelUsageWorkload({
    moduleCode: 'other_integration',
    actionCode: createUsageSourceCode('tool', toolName),
  });
}

/** Called only by the server-side callback for an executed, authorized Browser result. */
export function createBrowserToolResultRecorder(): (result: object | null | undefined) => void {
  return (result) => {
    if (result == null) {
      return;
    }
    const attribution = modelUsageAttributionStorage.getStore();
    if (attribution == null) {
      return;
    }
    attribution.browserToolResultReceived = true;
    recordModelUsageWorkload({
      moduleCode: 'browser',
      actionCode: 'browser_related_turn',
    });
  };
}

/**
 * Model usage is attributed at the turn level: once Browser returned a tool result,
 * all primary-run model calls are grouped as Browser-related. This is not a per-action
 * allocation and does not imply Browser was the only work performed in the turn.
 */
export function resolveTurnModelUsageSource(
  fallback: ModelUsageSource,
  attribution: ModelUsageAttributionState | undefined,
): ModelUsageSource {
  assertModelUsageSource(fallback);
  const workloadSources = attribution?.workloadSources ?? [];
  if (workloadSources.length > 1) {
    const modules = new Set(workloadSources.map((source) => source.moduleCode));
    const actionCode =
      modules.has('browser') && modules.has('filex')
        ? 'browser_filex_mixed_turn'
        : 'mixed_task_round';
    return { moduleCode: 'multi_tool', actionCode };
  }
  if (attribution?.workloadSource != null) {
    if (
      fallback.moduleCode === 'filex' &&
      fallback.actionCode === 'filex_related_turn' &&
      attribution.workloadSource.moduleCode !== 'filex'
    ) {
      return {
        moduleCode: 'multi_tool',
        actionCode:
          attribution.workloadSource.moduleCode === 'browser'
            ? 'browser_filex_mixed_turn'
            : 'mixed_task_round',
      };
    }
    return attribution.workloadSource;
  }
  if (attribution?.browserToolResultReceived !== true) {
    if (fallback.moduleCode === 'agent' && fallback.actionCode === 'general') {
      return { moduleCode: 'conversation', actionCode: 'conversation_turn' };
    }
    return fallback;
  }
  if (fallback.moduleCode === 'filex' && fallback.actionCode === 'filex_related_turn') {
    return { moduleCode: 'multi_tool', actionCode: 'browser_filex_mixed_turn' };
  }
  return { moduleCode: 'browser', actionCode: 'browser_related_turn' };
}

const MODEL_USAGE_SOURCE_CODE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export function assertModelUsageSource(source: ModelUsageSource): ModelUsageSource {
  if (
    typeof source?.moduleCode !== 'string' ||
    !MODEL_USAGE_SOURCE_CODE_PATTERN.test(source.moduleCode) ||
    typeof source?.actionCode !== 'string' ||
    !MODEL_USAGE_SOURCE_CODE_PATTERN.test(source.actionCode)
  ) {
    throw new Error('Invalid or missing server-owned model usage source');
  }

  return source;
}

/** Normalizes every persisted generation source through one server-owned rule. */
export function resolveUsageSourceForWrite(
  source: Partial<ModelUsageSource>,
  attribution?: ModelUsageAttributionState,
  capabilityId?: unknown,
): ModelUsageSource {
  const moduleCode =
    typeof source.moduleCode === 'string' ? source.moduleCode.trim().toLowerCase() : '';
  const actionCode =
    typeof source.actionCode === 'string' ? source.actionCode.trim().toLowerCase() : '';
  const moduleCodeIsValid = MODEL_USAGE_SOURCE_CODE_PATTERN.test(moduleCode);
  const actionCodeIsValid = MODEL_USAGE_SOURCE_CODE_PATTERN.test(actionCode);

  const capabilityModuleCode = resolveUsageModuleFromCapabilityId(capabilityId);
  const isGenericConversationSource = moduleCode === 'agent' && actionCode === 'general';
  const isInvalidLegacySource =
    moduleCode === 'unclassified' ||
    moduleCode === 'legacy_usage' ||
    (moduleCode === 'other_integration' && actionCode === 'source_not_persisted') ||
    (moduleCode === 'agent' && !['general', 'subagent'].includes(actionCode));
  if (
    moduleCodeIsValid &&
    actionCodeIsValid &&
    !isGenericConversationSource &&
    !isInvalidLegacySource
  ) {
    return { moduleCode, actionCode };
  }
  if ((attribution?.workloadSources.length ?? 0) > 1) {
    return { moduleCode: 'multi_tool', actionCode: 'mixed_task_round' };
  }
  if (capabilityModuleCode != null) {
    return {
      moduleCode: capabilityModuleCode,
      actionCode:
        capabilityModuleCode === 'conversation'
          ? 'conversation_turn'
          : `${capabilityModuleCode}_related_turn`,
    };
  }
  if (attribution?.workloadSource != null)
    return assertModelUsageSource(attribution.workloadSource);
  if (isGenericConversationSource) {
    return { moduleCode: 'conversation', actionCode: 'conversation_turn' };
  }
  if (moduleCodeIsValid && !isInvalidLegacySource && !isGenericConversationSource) {
    return { moduleCode, actionCode: 'workload_related_turn' };
  }
  return { moduleCode: 'source_not_recorded', actionCode: 'source_not_recorded' };
}

/** Validates server-owned attribution before crossing a paid provider boundary. */
export async function invokeWithModelUsageSource<T>(
  source: ModelUsageSource,
  invokeProvider: () => Promise<T>,
  attribution?: ModelUsageAttributionState,
): Promise<T> {
  assertModelUsageSource(source);
  return attribution == null
    ? invokeProvider()
    : modelUsageAttributionStorage.run(attribution, invokeProvider);
}

export interface DetachedSubagentUsageRecorderParams {
  user: string;
  conversationId: string;
  moduleCode: string;
  actionCode: string;
  capabilityId?: string;
  capabilityExecutionId?: string;
  operationId?: string;
  subjectType?: string;
  subjectId?: string;
  model?: string;
  messageId?: string;
  capabilityHubRunId?: string;
  clientRequestId?: string;
  balance?: Partial<TCustomConfig['balance']> | null;
  transactions?: Partial<TTransactionsConfig>;
  endpointTokenConfig?: EndpointTokenConfig;
  endpointTokenConfigByAgentId?: Map<string, EndpointTokenConfig | undefined>;
}

/**
 * Records token usage for collected LLM calls and spends tokens against balance.
 * This handles both sequential execution (tool calls) and parallel execution (multiple agents).
 *
 * When `pricing` and `bulkWriteOps` deps are provided, prepares all transaction documents
 * in-memory first, then writes them in a single `insertMany` + one `updateBalance` call.
 */
export async function recordCollectedUsage(
  deps: RecordUsageDeps,
  params: RecordUsageParams,
): Promise<RecordUsageResult | undefined> {
  const {
    user,
    model,
    balance,
    messageId,
    capabilityHubRunId,
    clientRequestId,
    transactions,
    conversationId,
    moduleCode,
    actionCode,
    capabilityId,
    capabilityExecutionId,
    operationId,
    subjectType,
    subjectId,
    collectedUsage,
    endpointTokenConfig,
    resolveEndpointTokenConfig,
    context = 'message',
  } = params;
  if (!collectedUsage || !collectedUsage.length) {
    return;
  }

  const hasBillableUsage = collectedUsage.some(
    (usage) => usage != null && hasReportedTokenCounts(usage),
  );
  const moduleCodeIsValid =
    typeof moduleCode === 'string' && MODEL_USAGE_SOURCE_CODE_PATTERN.test(moduleCode);
  const actionCodeIsValid =
    typeof actionCode === 'string' && MODEL_USAGE_SOURCE_CODE_PATTERN.test(actionCode);
  const attribution = modelUsageAttributionStorage.getStore();
  const modelUsageSource = hasBillableUsage
    ? resolveUsageSourceForWrite({ moduleCode, actionCode }, attribution, capabilityId)
    : undefined;
  if (hasBillableUsage && (!moduleCodeIsValid || !actionCodeIsValid)) {
    logger.error(
      '[packages/api #recordCollectedUsage] Model usage source attribution is missing or invalid',
      { moduleCodeIsValid, actionCodeIsValid },
    );
  }

  const messageUsages: UsageMetadata[] = [];
  const summarizationUsages: UsageMetadata[] = [];
  const subagentUsages: UsageMetadata[] = [];
  /** Hidden sequential-agent calls: billed, but excluded from the reported
   *  output total since their output never reaches the visible message */
  const sequentialUsages: UsageMetadata[] = [];
  for (const usage of collectedUsage) {
    if (usage == null || !hasReportedTokenCounts(usage)) {
      continue;
    }
    if (usage.usage_type === 'summarization') {
      summarizationUsages.push(usage);
    } else if (usage.usage_type === 'subagent') {
      subagentUsages.push(usage);
    } else if (usage.usage_type === 'sequential') {
      sequentialUsages.push(usage);
    } else {
      messageUsages.push(usage);
    }
  }

  const firstUsage = messageUsages[0];
  const input_tokens = firstUsage == null ? 0 : splitUsage(firstUsage).totalInput;

  let total_output_tokens = 0;

  const { pricing, bulkWriteOps } = deps;
  const useBulk = pricing && bulkWriteOps;

  const processUsageGroup = (
    usages: UsageMetadata[],
    usageContext: string,
    docs: PreparedEntry[],
    options?: { excludeFromOutputTotal?: boolean },
  ): void => {
    for (const usage of usages) {
      if (!usage) {
        continue;
      }

      const { inputOnly, cacheCreation, cacheRead, completion } = splitUsage(usage);
      const usageEndpointTokenConfig = resolveEndpointTokenConfig
        ? resolveEndpointTokenConfig(usage)
        : endpointTokenConfig;
      const usageModel = usage.model ?? model;
      const estimatedCallCostUsd = resolveEstimatedCallCostUsd(
        usage,
        pricing,
        usageEndpointTokenConfig,
        usageModel,
      );

      if (options?.excludeFromOutputTotal !== true) {
        total_output_tokens += completion;
      }

      const txMetadata: TxMetadata = {
        user,
        balance,
        messageId,
        ...(capabilityHubRunId != null && { capabilityHubRunId }),
        ...(clientRequestId != null && { clientRequestId }),
        ...(usage.runId != null && { modelCallRunId: usage.runId }),
        ...(usage.seq != null && { modelCallSeq: usage.seq }),
        ...(usage.modelCallToolCallIds != null && {
          modelCallToolCallIds: usage.modelCallToolCallIds,
        }),
        ...(usage.provider != null && { provider: usage.provider }),
        moduleCode: modelUsageSource?.moduleCode,
        actionCode: modelUsageSource?.actionCode,
        usage_type: usage.usage_type ?? 'message',
        costBasis: estimatedCallCostUsd != null ? 'configured_rate_estimate' : 'unpriced',
        ...(estimatedCallCostUsd != null && {
          estimatedCallCostUsd,
        }),
        transactions,
        conversationId,
        capabilityId,
        capabilityExecutionId,
        ...(operationId != null && { operationId }),
        subjectType,
        subjectId,
        /** Price with the producing agent's endpoint config when a resolver is
         *  provided (multi-endpoint graphs); it owns the fallback to the primary
         *  config, so `undefined` here means built-in pricing, not the batch one. */
        endpointTokenConfig: usageEndpointTokenConfig,
        context: usageContext,
        model: usageModel,
      };

      if (useBulk) {
        const entries =
          cacheCreation > 0 || cacheRead > 0
            ? prepareStructuredTokenSpend(
                txMetadata,
                {
                  promptTokens: {
                    input: inputOnly,
                    write: cacheCreation,
                    read: cacheRead,
                  },
                  completionTokens: completion,
                },
                pricing,
              )
            : prepareTokenSpend(
                txMetadata,
                {
                  promptTokens: inputOnly,
                  completionTokens: completion,
                },
                pricing,
              );
        docs.push(...entries);
        continue;
      }

      if (cacheCreation > 0 || cacheRead > 0) {
        deps
          .spendStructuredTokens(txMetadata, {
            promptTokens: {
              input: inputOnly,
              write: cacheCreation,
              read: cacheRead,
            },
            completionTokens: completion,
          })
          .catch((err) => {
            logger.error(
              `[packages/api #recordCollectedUsage] Error spending structured ${usageContext} tokens`,
              err,
            );
          });
        continue;
      }

      deps
        .spendTokens(txMetadata, {
          promptTokens: inputOnly,
          completionTokens: completion,
        })
        .catch((err) => {
          logger.error(
            `[packages/api #recordCollectedUsage] Error spending ${usageContext} tokens`,
            err,
          );
        });
    }
  };

  const allDocs: PreparedEntry[] = [];
  processUsageGroup(messageUsages, context, allDocs);
  processUsageGroup(summarizationUsages, 'summarization', allDocs);
  /**
   * Subagent child-run usage is billed in full (transactions + balance) but
   * excluded from the reported output total: the result's `output_tokens`
   * becomes the parent response message's `tokenCount` (see BaseClient's
   * `getStreamUsage` consumer), and child output the parent never saw would
   * distort next-turn context accounting by orders of magnitude.
   */
  processUsageGroup(subagentUsages, 'subagent', allDocs, {
    excludeFromOutputTotal: true,
  });
  processUsageGroup(sequentialUsages, 'sequential', allDocs, {
    excludeFromOutputTotal: true,
  });
  if (useBulk && allDocs.length > 0) {
    try {
      await bulkWriteTransactions({ user, docs: allDocs }, bulkWriteOps);
    } catch (err) {
      logger.error('[packages/api #recordCollectedUsage] Error in bulk write', err);
    }
  }

  return {
    input_tokens,
    output_tokens: total_output_tokens,
  };
}

/**
 * Creates an immutable, request-independent billing adapter for detached child
 * calls. The recorder owns pricing selection and failure isolation so legacy
 * controllers only provide their database dependencies and request snapshot.
 */
export function createDetachedSubagentUsageRecorder(
  deps: RecordUsageDeps,
  params: DetachedSubagentUsageRecorderParams,
): (usage: UsageMetadata) => Promise<void> {
  const billing = {
    ...params,
    endpointTokenConfigByAgentId:
      params.endpointTokenConfigByAgentId == null
        ? undefined
        : new Map(params.endpointTokenConfigByAgentId),
  };
  return async (usage) => {
    try {
      if (deps.isPrincipalActive != null && !(await deps.isPrincipalActive(billing.user))) {
        return;
      }
      await recordCollectedUsage(deps, {
        user: billing.user,
        conversationId: billing.conversationId,
        moduleCode: billing.moduleCode,
        actionCode: billing.actionCode,
        capabilityId: billing.capabilityId,
        capabilityExecutionId: billing.capabilityExecutionId,
        operationId: billing.operationId,
        subjectType: billing.subjectType,
        subjectId: billing.subjectId,
        collectedUsage: [usage],
        model: billing.model,
        context: 'subagent',
        messageId: billing.messageId,
        capabilityHubRunId: billing.capabilityHubRunId,
        clientRequestId: billing.clientRequestId,
        balance: billing.balance,
        transactions: billing.transactions,
        endpointTokenConfig: billing.endpointTokenConfig,
        resolveEndpointTokenConfig: (entry) =>
          resolveAgentTokenConfig({
            agentId: entry.agentId,
            byAgentId: billing.endpointTokenConfigByAgentId,
            fallback: billing.endpointTokenConfig,
          }),
      });
    } catch (error) {
      logger.error('[agents/usage] Failed to record detached subagent usage', error);
    }
  };
}

/** SDK-owned usage envelope re-exported for host billing consumers. */
export type SubagentUsageEvent = AgentsSubagentUsageEvent;

/**
 * Builds the host-side `subagentUsageSink` for `Run.create`. Subagent child
 * graphs execute outside the run's `streamEvents` loop, so their model calls
 * never reach the `CHAT_MODEL_END` handler (`ModelEndHandler`) — the SDK
 * reports them through this sink instead. Each event is tagged
 * `usage_type: 'subagent'` with the child's model/provider. Foreground child
 * calls join the parent `collectedUsage` batch. Detached calls are recognized
 * through their task-local context, billed immediately through
 * `recordDetachedUsage`, and persisted with the durable child result instead
 * of depending on a parent turn that may already have closed.
 */
export function createSubagentUsageSink(
  collectedUsage: UsageMetadata[],
  onUsage?: (usage: UsageMetadata) => void | Promise<void>,
  recordDetachedUsage?: (usage: UsageMetadata) => void | Promise<void>,
): (event: SubagentUsageEvent) => void | Promise<void> {
  return (event) => {
    if (event?.usage == null) {
      return;
    }
    const usage: UsageMetadata = { ...event.usage, usage_type: 'subagent' };
    if (event.model != null && event.model !== '') {
      usage.model = event.model;
    }
    if (event.provider != null && event.provider !== '') {
      usage.provider = event.provider;
    }
    /** Tag the child's agent id so the host can price this usage with the
     *  subagent's own endpoint token config (its endpoint may differ from the
     *  parent's). The same tagged object is pushed AND handed to `onUsage`. */
    const billingAgentId =
      event.memberAgentId != null && event.memberAgentId !== ''
        ? event.memberAgentId
        : event.subagentAgentId;
    if (billingAgentId != null && billingAgentId !== '') {
      usage.agentId = billingAgentId;
    }
    /** Usage emission is observability/UI plumbing. It must never prevent the
     * authoritative billing path from running when a detached child outlives
     * its parent transport. The host emitter normally contains its own error
     * handling; this boundary also protects custom hosts and synchronous
     * lifecycle failures. */
    const emitUsage = () => {
      try {
        const emitted = onUsage?.(usage);
        if (emitted != null) {
          void Promise.resolve(emitted).catch((err) => {
            logger.warn('[createSubagentUsageSink] Failed to emit subagent usage', err);
          });
        }
      } catch (err) {
        logger.warn('[createSubagentUsageSink] Failed to emit subagent usage', err);
      }
    };
    /** A detached task can finish after its parent turn's one-time billing
     * flush. Its AsyncLocalStorage context therefore owns the usage: persist
     * it with the child transcript and bill it immediately. Foreground child
     * calls retain the existing parent-turn batch path. */
    if (recordDetachedUsage != null && collectDetachedSubagentUsage(usage)) {
      /** Emission is already retained/flushed by the host and must not add
       * transport latency to the child model loop. Billing is the durable
       * side effect the SDK needs to await. */
      emitUsage();
      return Promise.resolve(recordDetachedUsage(usage)).then(() => undefined);
    }
    collectedUsage.push(usage);
    /** Lets the host stream the billed child usage to the client (tagged
     *  `subagent`, so it folds into session cost/totals but not the live
     *  gauge) — child runs never reach ModelEndHandler's emit path. */
    emitUsage();
  };
}
