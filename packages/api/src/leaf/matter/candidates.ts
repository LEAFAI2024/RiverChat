import { z } from 'zod';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { matterSourceAuthorSchema, matterSourceLocatorSchema } from 'librechat-data-provider';
import type { MatterSourceEvidence, MatterSourceLocator } from 'librechat-data-provider';

const id = z.string().uuid();
const item = z
  .object({
    id,
    displayNumber: z
      .string()
      .regex(/^M-[0-9]{6,}$/)
      .optional(),
    title: z.string(),
    status: z.enum(['open', 'closed']),
    version: z.number().int().positive(),
    createdAt: z.string().datetime({ offset: true }).optional(),
    updatedAt: z.string().datetime({ offset: true }).optional(),
    importanceScore: z.number().int().min(1).max(5).nullable().optional(),
  })
  .strict();
const candidateSource = z
  .object({
    sourceInstance: z.string().min(1).max(256),
    conversationId: z.string().min(1).max(256),
    messageId: z.string().min(1).max(256),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const candidate = item
  .extend({
    intentSummary: z.string().min(1).max(255),
    metaScore: z.number().int().min(1).max(5),
    importanceScore: z.number().int().min(1).max(5).nullable(),
    sources: z.array(candidateSource).min(1),
  })
  .strict();
type Candidate = z.infer<typeof candidate>;
type Item = z.infer<typeof item>;
const SOURCE_CHECK_BATCH_SIZE = 16;
export type MatterCandidateSourcePair = Candidate['sources'][number];
export type ProjectedMatterCandidate = {
  item: Item;
  intentSummary: string;
  metaScore: number;
  importanceScore: number | null;
};
export type MatterCandidateProjection = {
  candidates: ProjectedMatterCandidate[];
  sourcePairs: MatterCandidateSourcePair[];
};
type MatterCandidatePage = {
  items: Item[];
  total: number;
  open: number;
  nextCursor: string | null;
};
export type MatterListQuery = {
  searchBy: 'number' | 'name' | 'importance';
  search: string;
  sortBy: 'date' | 'number' | 'importance' | 'name';
  includeManual?: boolean;
};
type MatterCandidateDetail = Item & {
  origin: 'ai';
  summary: null;
  intentSummary: string;
  sourceRef: null;
  timeline: [];
};
export interface MatterSourceRow {
  tenantId: string;
  user: string;
  conversationId: string;
  messageId: string;
  text?: string;
  isCreatedByUser: boolean;
  isUserSubmitted?: boolean;
  isTemporary?: boolean;
  privacyRevision?: unknown;
  unfinished?: boolean;
  error?: boolean;
  parentMessageId?: string | null;
  createdAt?: Date | string;
  sender?: string;
  socialSource?: { kind?: string; agentId?: string } | null;
  socialDelivery?: unknown;
  content?: unknown[];
}
export interface MatterCapturePair {
  source: MatterSourceRow;
  response: MatterSourceRow;
}
export interface MatterDetailTimelineEvent {
  sourceOccurredAt?: string | null;
  sourceLocators?: MatterSourceLocator[];
  sourceEvidence?: MatterSourceEvidence[];
}
export interface MatterDetailSourceInput {
  id: string;
  title: string;
  status: 'open' | 'closed';
  version: number;
  origin?: 'manual' | 'ai' | 'ai_inferred';
  sourceOccurredAt?: string | null;
  sourceLocators?: MatterSourceLocator[];
  timeline: MatterDetailTimelineEvent[];
}
export interface MatterSourceAuthorizationOptions {
  tenantId: string;
  actorId: string;
  sourceInstance: string;
  authorizeSource(conversationId: string): Promise<'allowed' | 'denied'>;
}

export type MatterCandidateStage =
  | 'candidate_page_fetch'
  | 'runtime_ready'
  | 'conversation_lookup'
  | 'binding_lookup'
  | 'conversation_verify'
  | 'group_access'
  | 'message_lookup'
  | 'source_validation';
export type MatterCandidateStageTiming = (stage: MatterCandidateStage, durationMs: number) => void;

export async function measureMatterCandidateStage<T>(
  recordStageTiming: MatterCandidateStageTiming | undefined,
  stage: MatterCandidateStage,
  operation: () => Promise<T>,
): Promise<T> {
  if (!recordStageTiming) return operation();
  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    recordStageTiming(stage, Math.max(0, performance.now() - startedAt));
  }
}

export interface MatterCandidateOptions extends MatterSourceAuthorizationOptions {
  recordStageTiming?: MatterCandidateStageTiming;
  getMatterSource(input: {
    tenantId: string;
    actorId: string;
    conversationId: string;
    messageId: string;
  }): Promise<MatterSourceRow | null>;
}

export interface MatterDetailSourceOptions extends MatterSourceAuthorizationOptions {
  /** Already-authenticated actor label; never applies to the assistant response. */
  actorDisplayName?: string;
  getMatterCaptureMessages(input: {
    tenantId: string;
    actorId: string;
    conversationId: string;
    sourceMessageId: string;
    responseMessageId: string;
  }): Promise<MatterCapturePair | null>;
}

type StoredChatLocator = Extract<MatterSourceLocator, { kind: 'riverchat_message' }> & {
  conversationId: string;
  messageId: string;
  responseMessageId: string;
  sourceCreatedAt: string;
  responseCreatedAt: string;
  revision: string;
  responseRevision: string;
};

function isStoredChatLocator(locator: MatterSourceLocator): locator is StoredChatLocator {
  return locator.kind === 'riverchat_message' && 'conversationId' in locator;
}

function timestamp(value: Date | string | undefined): string | null {
  let date: Date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'string') date = new Date(value);
  else return null;
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sourceMatchesLocator(
  row: MatterSourceRow | null,
  locator: StoredChatLocator,
  options: MatterSourceAuthorizationOptions,
): row is MatterSourceRow & { text: string } {
  return Boolean(
    row &&
      row.tenantId === options.tenantId &&
      row.user === options.actorId &&
      row.conversationId === locator.conversationId &&
      row.messageId === locator.messageId &&
      row.isCreatedByUser === true &&
      row.isTemporary !== true &&
      (row.privacyRevision === undefined || row.privacyRevision === null) &&
      row.unfinished !== true &&
      row.error !== true &&
      typeof row.text === 'string' &&
      createHash('sha256').update(row.text, 'utf8').digest('hex') === locator.revision,
  );
}

function textContent(content: unknown[] | undefined): string | null {
  if (!Array.isArray(content)) return null;
  return content
    .filter(
      (part): part is { type: string; text: string } =>
        part !== null &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'text' &&
        'text' in part &&
        typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('');
}

function sourceContentIsSafe(
  source: MatterSourceRow,
  locator: StoredChatLocator,
): source is MatterSourceRow & { text: string } {
  return (
    typeof source.text === 'string' &&
    source.isUserSubmitted !== false &&
    !source.sender?.startsWith('agent:') &&
    source.socialSource == null &&
    source.socialDelivery === undefined &&
    source.text.trim().length > 0 &&
    timestamp(source.createdAt) === locator.sourceCreatedAt
  );
}

function pairEvidence(
  pair: MatterCapturePair,
  locator: StoredChatLocator,
  options: MatterDetailSourceOptions,
): MatterSourceEvidence {
  const unavailable: MatterSourceEvidence = { status: 'unavailable' };
  const { source, response } = pair;
  const responseText = textContent(response.content);
  if (
    !sourceContentIsSafe(source, locator) ||
    response.tenantId !== options.tenantId ||
    response.user !== options.actorId ||
    response.conversationId !== locator.conversationId ||
    response.messageId !== locator.responseMessageId ||
    response.isCreatedByUser !== false ||
    response.isUserSubmitted === true ||
    response.parentMessageId !== locator.messageId ||
    response.isTemporary === true ||
    response.unfinished === true ||
    response.error === true ||
    responseText === null ||
    timestamp(response.createdAt) !== locator.responseCreatedAt ||
    Date.parse(locator.responseCreatedAt) < Date.parse(locator.sourceCreatedAt) ||
    createHash('sha256').update(responseText, 'utf8').digest('hex') !== locator.responseRevision
  )
    return unavailable;
  const author = matterSourceAuthorSchema.safeParse(
    options.actorDisplayName === undefined
      ? undefined
      : { kind: 'user', displayName: options.actorDisplayName },
  );
  return {
    status: 'available',
    sourceText: source.text,
    ...(author.success && author.data ? { author: author.data } : {}),
    conversationTarget: {
      kind: 'riverchat_conversation',
      conversationId: locator.conversationId,
      sourceMessageId: locator.messageId,
      responseMessageId: locator.responseMessageId,
    },
  };
}

/** Projects one persisted Center detail; every source is freshly authorized and revision-checked. */
export async function projectMatterDetailSources<T extends MatterDetailSourceInput>(
  detail: T,
  options: MatterDetailSourceOptions,
): Promise<{ detail: T; sourcePairsChecked: number } | null> {
  if (detail.origin !== 'ai' && detail.origin !== 'ai_inferred')
    return { detail, sourcePairsChecked: 0 };
  const rawLocators = [
    ...(detail.sourceLocators ?? []),
    ...detail.timeline.flatMap((event) => event.sourceLocators ?? []),
  ];
  if (rawLocators.length === 0) return null;
  const locators: MatterSourceLocator[] = [];
  for (const locator of rawLocators) {
    const parsed = matterSourceLocatorSchema.safeParse(locator);
    if (!parsed.success) throw new Error('MATTER_CANDIDATE_INVALID');
    locators.push(parsed.data);
  }
  const pairIdentity = (locator: StoredChatLocator) =>
    JSON.stringify([
      locator.sourceInstance,
      locator.conversationId,
      locator.messageId,
      locator.responseMessageId,
      locator.revision,
      locator.responseRevision,
    ]);
  const keyOf = (locator: StoredChatLocator) =>
    JSON.stringify([pairIdentity(locator), locator.sourceCreatedAt, locator.responseCreatedAt]);
  const fullPairByIdentity = new Map<string, StoredChatLocator>();
  const uniqueLocatorsByKey = new Map<string, StoredChatLocator>();
  for (const locator of locators) {
    if (!isStoredChatLocator(locator)) continue;
    const identity = pairIdentity(locator);
    const previous = fullPairByIdentity.get(identity);
    if (
      previous &&
      (previous.sourceCreatedAt !== locator.sourceCreatedAt ||
        previous.responseCreatedAt !== locator.responseCreatedAt)
    )
      throw new Error('MATTER_CANDIDATE_INVALID');
    fullPairByIdentity.set(identity, locator);
    if (locator.sourceInstance === options.sourceInstance)
      uniqueLocatorsByKey.set(keyOf(locator), locator);
  }
  const uniqueLocators = [...uniqueLocatorsByKey.values()];

  const authorization = new Map<string, Promise<'allowed' | 'denied'>>();
  const unavailable: MatterSourceEvidence = { status: 'unavailable' };
  const verified = new Map<
    string,
    { evidence: MatterSourceEvidence; sourceCreatedAt: string | null }
  >();
  for (let index = 0; index < uniqueLocators.length; index += 8) {
    const entries = await Promise.all(
      uniqueLocators.slice(index, index + 8).map(async (locator) => {
        let permission = authorization.get(locator.conversationId);
        if (!permission) {
          permission = options.authorizeSource(locator.conversationId);
          authorization.set(locator.conversationId, permission);
        }
        const allowed = await permission;
        if (allowed === 'denied') return { locator, evidence: unavailable, sourceCreatedAt: null };
        if (allowed !== 'allowed') throw new Error('MATTER_AUTHORIZATION_INVALID');
        const pair = await options.getMatterCaptureMessages({
          tenantId: options.tenantId,
          actorId: options.actorId,
          conversationId: locator.conversationId,
          sourceMessageId: locator.messageId,
          responseMessageId: locator.responseMessageId,
        });
        if (!pair || !sourceMatchesLocator(pair.source, locator, options))
          return { locator, evidence: unavailable, sourceCreatedAt: null };
        return {
          locator,
          evidence: pairEvidence(pair, locator, options),
          sourceCreatedAt: sourceContentIsSafe(pair.source, locator)
            ? locator.sourceCreatedAt
            : null,
        };
      }),
    );
    for (const entry of entries) {
      verified.set(keyOf(entry.locator), {
        evidence: entry.evidence,
        sourceCreatedAt: entry.sourceCreatedAt,
      });
    }
  }

  const verifiedSourceDate = (
    sourceOccurredAt: string | null | undefined,
    sourceLocators: MatterSourceLocator[],
  ): string | null | undefined => {
    if (sourceOccurredAt === undefined || sourceOccurredAt === null) return sourceOccurredAt;
    if (sourceLocators.length === 0) return null;
    const sourceTimes: string[] = [];
    for (const locator of sourceLocators) {
      if (!isStoredChatLocator(locator) || locator.sourceInstance !== options.sourceInstance)
        return null;
      const evidence = verified.get(keyOf(locator));
      if (!evidence?.sourceCreatedAt) return null;
      sourceTimes.push(evidence.sourceCreatedAt);
    }
    const earliestSourceTime = sourceTimes.sort()[0];
    return sourceOccurredAt === earliestSourceTime ? earliestSourceTime : null;
  };

  return {
    detail: {
      ...detail,
      ...(detail.sourceOccurredAt !== undefined
        ? {
            sourceOccurredAt: verifiedSourceDate(
              detail.sourceOccurredAt,
              detail.sourceLocators ?? [],
            ),
          }
        : {}),
      timeline: detail.timeline.map((event) => {
        const eventLocators = event.sourceLocators ?? [];
        const sourceOccurredAt = verifiedSourceDate(event.sourceOccurredAt, eventLocators);
        const eventWithoutEvidence = { ...event };
        delete eventWithoutEvidence.sourceEvidence;
        if (eventLocators.length === 0 && sourceOccurredAt === event.sourceOccurredAt)
          return eventWithoutEvidence;
        return {
          ...eventWithoutEvidence,
          sourceOccurredAt,
          ...(eventLocators.length > 0
            ? {
                sourceEvidence: eventLocators.map((locator) => {
                  if (
                    !isStoredChatLocator(locator) ||
                    locator.sourceInstance !== options.sourceInstance
                  )
                    return { status: 'unavailable' as const };
                  return (
                    verified.get(keyOf(locator))?.evidence ?? { status: 'unavailable' as const }
                  );
                }),
              }
            : {}),
        };
      }),
    },
    sourcePairsChecked: uniqueLocators.length,
  };
}

function sourcePairKey(source: MatterCandidateSourcePair): string {
  return JSON.stringify([
    source.sourceInstance,
    source.conversationId,
    source.messageId,
    source.revision,
  ]);
}

function uniqueSourcePairs(sources: MatterCandidateSourcePair[]): MatterCandidateSourcePair[] {
  const unique = new Map<string, MatterCandidateSourcePair>();
  for (const source of sources) unique.set(sourcePairKey(source), source);
  return [...unique.values()];
}

async function checkCandidateSources(
  sourcePairs: MatterCandidateSourcePair[],
  options: MatterCandidateOptions,
  stopAfterInvalidBatch = false,
  checks = createSourceChecks(),
): Promise<boolean[]> {
  const checked: boolean[] = [];
  for (let index = 0; index < sourcePairs.length; index += SOURCE_CHECK_BATCH_SIZE) {
    const batch = await Promise.all(
      sourcePairs
        .slice(index, index + SOURCE_CHECK_BATCH_SIZE)
        .map((source) =>
          candidateSourceIsCurrent(source, options, checks.authorization, checks.sources),
        ),
    );
    checked.push(...batch);
    if (stopAfterInvalidBatch && batch.some((valid) => !valid)) return checked;
  }
  return checked;
}

function createSourceChecks() {
  return {
    authorization: new Map<string, Promise<'allowed' | 'denied'>>(),
    sources: new Map<string, Promise<MatterSourceRow | null>>(),
  };
}

async function candidateSourceIsCurrent(
  sourceLocator: MatterCandidateSourcePair,
  options: MatterCandidateOptions,
  authorization: Map<string, Promise<'allowed' | 'denied'>>,
  sources: Map<string, Promise<MatterSourceRow | null>>,
): Promise<boolean> {
  if (sourceLocator.sourceInstance !== options.sourceInstance)
    throw new Error('MATTER_CANDIDATE_INVALID');
  let permission = authorization.get(sourceLocator.conversationId);
  if (!permission) {
    permission = options.authorizeSource(sourceLocator.conversationId);
    authorization.set(sourceLocator.conversationId, permission);
  }
  const authorized = await permission;
  if (authorized === 'denied') return false;
  if (authorized !== 'allowed') throw new Error('MATTER_AUTHORIZATION_INVALID');
  const sourceKey = JSON.stringify([sourceLocator.conversationId, sourceLocator.messageId]);
  let source = sources.get(sourceKey);
  if (!source) {
    source = measureMatterCandidateStage(options.recordStageTiming, 'message_lookup', () =>
      options.getMatterSource({
        tenantId: options.tenantId,
        actorId: options.actorId,
        conversationId: sourceLocator.conversationId,
        messageId: sourceLocator.messageId,
      }),
    );
    sources.set(sourceKey, source);
  }
  const row = await source;
  return measureMatterCandidateStage(options.recordStageTiming, 'source_validation', async () =>
    Boolean(
      row &&
        row.tenantId === options.tenantId &&
        row.user === options.actorId &&
        row.conversationId === sourceLocator.conversationId &&
        row.messageId === sourceLocator.messageId &&
        row.isCreatedByUser === true &&
        row.isTemporary !== true &&
        row.privacyRevision == null &&
        row.unfinished !== true &&
        row.error !== true &&
        typeof row.text === 'string' &&
        createHash('sha256').update(row.text, 'utf8').digest('hex') === sourceLocator.revision,
    ),
  );
}

/** Each service page is validated and source-authorized before it enters the visible snapshot. */
export async function projectMatterCandidatePagesWithSources(
  fetchPage: (cursor?: string) => Promise<{ status: number; body: unknown }>,
  options: MatterCandidateOptions,
): Promise<MatterCandidateProjection> {
  const pageSchema = z
    .object({
      items: z.array(candidate).max(100),
      nextCursor: z.string().min(1).max(2048).nullable(),
    })
    .strict();
  const seenCursors = new Set<string>();
  const seenIds = new Set<string>();
  const visible: ProjectedMatterCandidate[] = [];
  const sourcePairs: MatterCandidateSourcePair[] = [];
  // Only the initial snapshot shares reads across pages. The final source fence
  // creates separate checks so revocation, expiry and edits are read again.
  const checks = createSourceChecks();
  let cursor: string | undefined;
  for (;;) {
    const response = await fetchPage(cursor);
    if (response.status !== 200) throw new Error('MATTER_SERVICE_UNAVAILABLE');
    const page = pageSchema.parse(response.body);
    for (const entry of page.items) {
      if (seenIds.has(entry.id)) throw new Error('MATTER_CANDIDATE_INVALID');
      seenIds.add(entry.id);
    }
    const projected = await projectCandidateSnapshot(page.items, options, checks);
    visible.push(...projected.candidates);
    sourcePairs.push(...projected.sourcePairs);
    if (page.nextCursor === null)
      return { candidates: visible, sourcePairs: uniqueSourcePairs(sourcePairs) };
    if (seenCursors.has(page.nextCursor)) throw new Error('MATTER_CURSOR_INVALID');
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

export async function projectMatterCandidatePages(
  fetchPage: (cursor?: string) => Promise<{ status: number; body: unknown }>,
  options: MatterCandidateOptions,
): Promise<ProjectedMatterCandidate[]> {
  return (await projectMatterCandidatePagesWithSources(fetchPage, options)).candidates;
}

/** Internal candidates must come from the credential-protected Matter service. The host
 * revalidates feature/session before and after this operation and supplies the complete
 * manual list, not a single page, so counts cannot include unverified AI sources. */
export async function projectMatterCandidatesWithSources(
  raw: unknown,
  options: MatterCandidateOptions,
): Promise<MatterCandidateProjection> {
  return projectCandidateSnapshot(raw, options, createSourceChecks());
}

async function projectCandidateSnapshot(
  raw: unknown,
  options: MatterCandidateOptions,
  checks: ReturnType<typeof createSourceChecks>,
): Promise<MatterCandidateProjection> {
  const candidates = z.array(candidate).max(500).parse(raw);
  const seen = new Set<string>();
  const visible: ProjectedMatterCandidate[] = [];
  const visibleSourcePairs: MatterCandidateSourcePair[] = [];
  for (const c of candidates) {
    if (
      seen.has(c.id) ||
      c.sources.some((source) => source.sourceInstance !== options.sourceInstance)
    )
      throw new Error('MATTER_CANDIDATE_INVALID');
    seen.add(c.id);
  }
  const sourcePairs = uniqueSourcePairs(candidates.flatMap((c) => c.sources));
  const checkedSources = await checkCandidateSources(sourcePairs, options, false, checks);
  const sourceIsCurrent = new Map(
    sourcePairs.map((source, index) => [sourcePairKey(source), checkedSources[index]]),
  );
  for (const c of candidates) {
    if (c.sources.some((source) => sourceIsCurrent.get(sourcePairKey(source)) !== true)) continue;
    visible.push({
      item: {
        id: c.id,
        ...(c.displayNumber ? { displayNumber: c.displayNumber } : {}),
        title: c.title,
        status: c.status,
        version: c.version,
        ...(c.createdAt ? { createdAt: c.createdAt } : {}),
        ...(c.updatedAt ? { updatedAt: c.updatedAt } : {}),
        importanceScore: c.importanceScore,
      },
      intentSummary: c.intentSummary,
      metaScore: c.metaScore,
      importanceScore: c.importanceScore,
    });
    visibleSourcePairs.push(...c.sources);
  }

  return { candidates: visible, sourcePairs: uniqueSourcePairs(visibleSourcePairs) };
}

export async function projectMatterCandidates(
  raw: unknown,
  options: MatterCandidateOptions,
): Promise<ProjectedMatterCandidate[]> {
  return (await projectMatterCandidatesWithSources(raw, options)).candidates;
}

/** Rechecks every source pair after list projection without refetching or rebuilding candidates. */
export async function verifyMatterCandidateSources(
  raw: unknown,
  options: MatterCandidateOptions,
): Promise<boolean> {
  const sourcePairs = uniqueSourcePairs(z.array(candidateSource).parse(raw));
  const current = await checkCandidateSources(sourcePairs, options, true);
  return current.length === sourcePairs.length && current.every(Boolean);
}
/** Pagination is applied only after all source checks. Input must be a complete snapshot. */
export function paginateMatterItems(
  manual: unknown,
  ai: ProjectedMatterCandidate[],
  cursor?: string,
  limit = 50,
  query: MatterListQuery = { searchBy: 'name', search: '', sortBy: 'importance' },
): MatterCandidatePage {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (cursor && !id.safeParse(cursor).success)
  )
    throw new Error('MATTER_INPUT_INVALID');
  z.array(item).max(500).parse(manual);
  const displaySequence = (value: Item) => {
    const number = value.displayNumber?.match(/^M-([0-9]{6,})$/)?.[1];
    return number ? Number(number) : null;
  };
  const manualItems = query.includeManual ? z.array(item).max(500).parse(manual) : [];
  const items = [...manualItems, ...ai.map((entry) => entry.item)];
  if (new Set(items.map((entry) => entry.id)).size !== items.length)
    throw new Error('MATTER_CANDIDATE_INVALID');
  const search = query.search.trim().toLocaleLowerCase();
  const filtered = items.filter((entry) => {
    if (!search) return true;
    if (query.searchBy === 'number')
      return (entry.displayNumber ?? '').toLocaleLowerCase().includes(search);
    if (query.searchBy === 'importance')
      return String(entry.importanceScore ?? '').includes(search);
    return entry.title.toLocaleLowerCase().includes(search);
  });
  const sequenceOrder = (left: Item, right: Item) => {
    const a = displaySequence(left);
    const b = displaySequence(right);
    if (a !== null && b !== null && a !== b) return a - b;
    if (a !== null && b === null) return -1;
    if (a === null && b !== null) return 1;
    return left.id.localeCompare(right.id);
  };
  const sorted = filtered.sort((left, right) => {
    if (query.sortBy === 'number') return sequenceOrder(left, right);
    if (query.sortBy === 'importance') {
      const byImportance = (right.importanceScore ?? 0) - (left.importanceScore ?? 0);
      return byImportance || sequenceOrder(left, right);
    }
    if (query.sortBy === 'name')
      return left.title.localeCompare(right.title) || left.id.localeCompare(right.id);
    const leftDate = left.createdAt ? Date.parse(left.createdAt) : Number.NEGATIVE_INFINITY;
    const rightDate = right.createdAt ? Date.parse(right.createdAt) : Number.NEGATIVE_INFINITY;
    const byDate = rightDate - leftDate;
    return (Number.isNaN(byDate) ? 0 : byDate) || sequenceOrder(right, left);
  });
  const total = sorted.length,
    open = sorted.filter((entry) => entry.status === 'open').length;
  const start = cursor ? sorted.findIndex((entry) => entry.id === cursor) + 1 : 0;
  if (cursor && start === 0) throw new Error('MATTER_CURSOR_INVALID');
  const page = sorted.slice(start, start + limit);
  return {
    items: page,
    total,
    open,
    nextCursor: start + limit < total ? page[page.length - 1].id : null,
  };
}
export function detailMatterCandidate(
  visible: ProjectedMatterCandidate[],
  matterId: string,
): MatterCandidateDetail | null {
  const found = visible.find((entry) => entry.item.id === matterId);
  return found
    ? {
        ...found.item,
        origin: 'ai',
        summary: null,
        intentSummary: found.intentSummary,
        sourceRef: null,
        timeline: [],
      }
    : null;
}
