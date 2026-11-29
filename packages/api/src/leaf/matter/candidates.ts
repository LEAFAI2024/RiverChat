import { z } from 'zod';
import { createHash } from 'node:crypto';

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
  })
  .strict();
const candidate = item
  .extend({
    intentSummary: z.string().min(1).max(255),
    metaScore: z.number().int().min(1).max(5),
    importanceScore: z.number().int().min(1).max(5).nullable(),
    sources: z
      .array(
        z
          .object({
            sourceInstance: z.string().min(1).max(256),
            conversationId: z.string().min(1).max(256),
            messageId: z.string().min(1).max(256),
            revision: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
type Candidate = z.infer<typeof candidate>;
type Item = z.infer<typeof item>;
type ProjectedMatterCandidate = {
  item: Item;
  intentSummary: string;
  metaScore: number;
  importanceScore: number | null;
};
type MatterCandidatePage = {
  items: Item[];
  total: number;
  open: number;
  nextCursor: string | null;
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
  isTemporary?: boolean;
  privacyRevision?: unknown;
  unfinished?: boolean;
  error?: boolean;
}
export interface MatterCandidateOptions {
  tenantId: string;
  actorId: string;
  sourceInstance: string;
  authorizeSource(conversationId: string): Promise<'allowed' | 'denied'>;
  getMatterSource(input: {
    tenantId: string;
    actorId: string;
    conversationId: string;
    messageId: string;
  }): Promise<MatterSourceRow | null>;
}
/** Internal candidates must come from the credential-protected Matter service. The host
 * revalidates feature/session before and after this operation and supplies the complete
 * manual list, not a single page, so counts cannot include unverified AI sources. */
export async function projectMatterCandidates(
  raw: unknown,
  options: MatterCandidateOptions,
): Promise<ProjectedMatterCandidate[]> {
  const candidates = z.array(candidate).max(500).parse(raw);
  const seen = new Set<string>();
  const authorization = new Map<string, Promise<'allowed' | 'denied'>>();
  const sources = new Map<string, Promise<MatterSourceRow | null>>();
  const visible: ProjectedMatterCandidate[] = [];
  for (const c of candidates) {
    if (
      seen.has(c.id) ||
      c.sources.some((source) => source.sourceInstance !== options.sourceInstance)
    )
      throw new Error('MATTER_CANDIDATE_INVALID');
    seen.add(c.id);
  }
  const checkSource = async (sourceLocator: Candidate['sources'][number]) => {
    let permission = authorization.get(sourceLocator.conversationId);
    if (!permission) {
      permission = options.authorizeSource(sourceLocator.conversationId);
      authorization.set(sourceLocator.conversationId, permission);
    }
    const authorized = await permission;
    if (authorized === 'denied') return null;
    if (authorized !== 'allowed') throw new Error('MATTER_AUTHORIZATION_INVALID');
    const sourceKey = JSON.stringify([sourceLocator.conversationId, sourceLocator.messageId]);
    let source = sources.get(sourceKey);
    if (!source) {
      source = options.getMatterSource({
        tenantId: options.tenantId,
        actorId: options.actorId,
        conversationId: sourceLocator.conversationId,
        messageId: sourceLocator.messageId,
      });
      sources.set(sourceKey, source);
    }
    const row = await source;
    if (
      !row ||
      row.tenantId !== options.tenantId ||
      row.user !== options.actorId ||
      row.conversationId !== sourceLocator.conversationId ||
      row.messageId !== sourceLocator.messageId ||
      row.isCreatedByUser !== true ||
      row.isTemporary === true ||
      row.privacyRevision != null ||
      row.unfinished === true ||
      row.error === true ||
      typeof row.text !== 'string' ||
      createHash('sha256').update(row.text, 'utf8').digest('hex') !== sourceLocator.revision
    )
      return null;
    return true;
  };
  const check = async (c: Candidate) => {
    const checks = await Promise.all(c.sources.map(checkSource));
    if (checks.some((allowed) => allowed !== true)) return null;
    return {
      item: {
        id: c.id,
        ...(c.displayNumber ? { displayNumber: c.displayNumber } : {}),
        title: c.title,
        status: c.status,
        version: c.version,
      },
      intentSummary: c.intentSummary,
      metaScore: c.metaScore,
      importanceScore: c.importanceScore,
    };
  };
  for (let index = 0; index < candidates.length; index += 8) {
    const batch = await Promise.all(candidates.slice(index, index + 8).map(check));
    for (const entry of batch) if (entry) visible.push(entry);
  }

  return visible;
}
/** Pagination is applied only after all source checks. Input must be a complete snapshot. */
export function paginateMatterItems(
  manual: unknown,
  ai: ProjectedMatterCandidate[],
  cursor?: string,
  limit = 50,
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
  const items = [...ai]
    .sort((a, b) => {
      const aImportance = a.importanceScore ?? 0;
      const bImportance = b.importanceScore ?? 0;
      if (aImportance !== bImportance) return bImportance - aImportance;
      const aSequence = displaySequence(a.item);
      const bSequence = displaySequence(b.item);
      if (aSequence !== null && bSequence !== null && aSequence !== bSequence)
        return bSequence - aSequence;
      if (aSequence !== null && bSequence === null) return -1;
      if (aSequence === null && bSequence !== null) return 1;
      return a.item.id.localeCompare(b.item.id);
    })
    .map((entry) => entry.item);
  if (new Set(items.map((entry) => entry.id)).size !== items.length)
    throw new Error('MATTER_CANDIDATE_INVALID');
  const total = items.length,
    open = items.filter((entry) => entry.status === 'open').length;
  const start = cursor ? items.findIndex((entry) => entry.id === cursor) + 1 : 0;
  if (cursor && start === 0) throw new Error('MATTER_CURSOR_INVALID');
  const page = items.slice(start, start + limit);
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
