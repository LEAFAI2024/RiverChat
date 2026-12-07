import { z } from 'zod';
import { Router } from 'express';
import { performance } from 'node:perf_hooks';
import {
  matterSourceEvidenceSchema,
  matterSourceLocatorSchema,
  MATTER_AUTHOR_PROJECTION,
  MATTER_SOURCE_PROJECTION_HEADER,
} from 'librechat-data-provider';
import type { Request, RequestHandler } from 'express';
import type {
  MatterCandidateStage,
  MatterCandidateStageTiming,
  MatterCandidateProjection,
  MatterCandidateSourcePair,
  MatterDetailSourceInput,
} from './candidates';
import type { MatterClientCall } from './client';
import type { MatterContext } from './context';
import { LeafFeatureError, sendLeafFeatureError } from '../features/permissions';
import { detailMatterCandidate, paginateMatterItems } from './candidates';
import { FoundationError } from '../foundation/types';

const id = z.string().uuid();
const scopeMode = z.enum(['project', 'personal']);
const list = z
  .object({
    items: z.array(
      z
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
          sourceOccurredAt: z.string().datetime({ offset: true }).nullable().optional(),
          sourceLocators: z.array(matterSourceLocatorSchema).optional(),
          importanceScore: z.number().int().min(1).max(5).nullable().optional(),
        })
        .strict(),
    ),
    nextCursor: z.string().min(1).max(2048).nullable(),
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
  })
  .strict()
  .refine((value) => value.open <= value.total);
const detail = z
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
    sourceOccurredAt: z.string().datetime({ offset: true }).nullable().optional(),
    sourceLocators: z.array(matterSourceLocatorSchema).optional(),
    importanceScore: z.number().int().min(1).max(5).nullable().optional(),
    origin: z.enum(['manual', 'ai', 'ai_inferred']).optional(),
    summary: z.string().nullable(),
    intentSummary: z.string().nullable(),
    sourceRef: z.string().nullable(),
    timeline: z.array(
      z
        .object({
          id,
          type: z.enum(['matter_created', 'observation_recorded']),
          sequence: z.number().int().positive(),
          occurredAt: z.string().datetime(),
          intentSummary: z.string().nullable().optional(),
          metaScore: z.number().int().min(1).max(5).nullable().optional(),
          importanceScore: z.number().int().min(1).max(5).nullable().optional(),
          sourceKinds: z.array(z.string()).optional(),
          sourceOccurredAt: z.string().datetime({ offset: true }).nullable().optional(),
          sourceLocators: z.array(matterSourceLocatorSchema).optional(),
          sourceEvidence: z.array(matterSourceEvidenceSchema).optional(),
        })
        .strict(),
    ),
  })
  .strict();

function expectedProject(req: Request, mode: 'project' | 'personal'): string | undefined {
  const headers: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    if (req.rawHeaders[i].toLowerCase() === 'x-matter-expected-project')
      headers.push(req.rawHeaders[i + 1]);
  if (mode === 'personal' && headers.length === 0) return undefined;
  if (
    mode !== 'project' ||
    headers.length !== 1 ||
    !headers[0] ||
    headers[0].length > 256 ||
    headers[0] !== headers[0].trim() ||
    // eslint-disable-next-line no-control-regex -- Project headers must reject control characters.
    /[\x00-\x20\x7f,]/u.test(headers[0])
  )
    throw new FoundationError('MATTER_SCOPE_INVALID');
  return headers[0];
}
function sameContext(left: MatterContext, right: MatterContext): boolean {
  return (
    left.owner.tenantId === right.owner.tenantId &&
    left.owner.riverUserId === right.owner.riverUserId &&
    left.owner.leafUserId === right.owner.leafUserId &&
    left.owner.sessionId === right.owner.sessionId &&
    left.scope.type === right.scope.type &&
    left.scope.id === right.scope.id &&
    (left.scope.type !== 'community' ||
      (right.scope.type === 'community' &&
        left.scope.sourceInstance === right.scope.sourceInstance))
  );
}
export function createMatterReadRouter(options: {
  requireAuth: RequestHandler;
  authorize(request: Request): Promise<void>;
  resolve(
    request: Request,
    mode: 'project' | 'personal',
    expectedProject?: string,
  ): Promise<MatterContext>;
  call(request: MatterClientCall): Promise<{ status: number; body: unknown }>;
  projectCandidates?(
    request: Request,
    context: MatterContext,
  ): Promise<Parameters<typeof paginateMatterItems>[1]>;
  projectCandidateList?(
    request: Request,
    context: MatterContext,
    recordStageTiming?: MatterCandidateStageTiming,
  ): Promise<MatterCandidateProjection>;
  verifyCandidateSources?(
    request: Request,
    context: MatterContext,
    sources: MatterCandidateSourcePair[],
    recordStageTiming?: MatterCandidateStageTiming,
  ): Promise<boolean>;
  projectCandidateDetail?(
    request: Request,
    context: MatterContext,
    detail: MatterDetailSourceInput,
  ): Promise<{ detail: MatterDetailSourceInput; sourcePairsChecked: number } | null>;
}): Router {
  const router = Router();
  router.use(options.requireAuth);
  const read: RequestHandler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const timings: Array<{ name: string; duration: number; count?: number; max?: number }> = [];
    const stageTimings = new Map<string, { duration: number; count: number; max: number }>();
    const addTiming = (name: string, startedAt: number, count?: number) => {
      timings.push({ name, duration: Math.max(0, performance.now() - startedAt), count });
    };
    const recordStageTiming =
      (phase: 'candidate' | 'fence'): MatterCandidateStageTiming =>
      (stage: MatterCandidateStage, durationMs: number) => {
        const name = `matter_${phase}_${stage}`;
        const current = stageTimings.get(name) ?? { duration: 0, count: 0, max: 0 };
        const duration = Math.max(0, durationMs);
        // Totals include concurrent pair checks; max preserves the slowest individual call.
        current.duration += duration;
        current.count += 1;
        current.max = Math.max(current.max, duration);
        stageTimings.set(name, current);
      };
    const writeTimings = () => {
      if (timings.length === 0 && stageTimings.size === 0) return;
      const metrics = [
        ...timings,
        ...[...stageTimings].map(([name, metric]) => ({ name, ...metric })),
      ];
      res.setHeader(
        'Server-Timing',
        metrics
          .map(
            ({ name, duration, count, max }) =>
              `${name};dur=${duration.toFixed(1)}${count === undefined ? '' : `;desc="count:${count}${max === undefined ? '' : `;max:${max.toFixed(1)}`}"`}`,
          )
          .join(', '),
      );
    };
    try {
      const mode = scopeMode.safeParse(req.params.mode);
      if (!mode.success || (req.params.matterId && !id.safeParse(req.params.matterId).success)) {
        res.status(400).json({ error_code: 'MATTER_INPUT_INVALID' });
        return;
      }
      const query = z
        .object({
          cursor: z.string().min(1).max(2048).optional(),
          searchBy: z.enum(['number', 'name', 'importance']).default('name'),
          search: z.string().trim().max(128).default(''),
          sortBy: z.enum(['date', 'number', 'importance', 'name']).default('date'),
        })
        .strict()
        .safeParse(req.query);
      if (
        !query.success ||
        (req.params.matterId &&
          (query.data.cursor ||
            query.data.search ||
            query.data.searchBy !== 'name' ||
            query.data.sortBy !== 'date'))
      ) {
        res.status(400).json({ error_code: 'MATTER_INPUT_INVALID' });
        return;
      }
      await options.authorize(req);
      const expected = expectedProject(req, mode.data);
      const context = await options.resolve(req, mode.data, expected);
      let projected: Parameters<typeof paginateMatterItems>[1] | undefined;
      let centerDetail: MatterDetailSourceInput | undefined;
      let projectedDetail:
        | { detail: MatterDetailSourceInput; sourcePairsChecked: number }
        | undefined;
      const centerStartedAt = performance.now();
      let response = await options.call({
        method: 'GET',
        context,
        ...(req.params.matterId ? { matterId: req.params.matterId } : {}),
        ...(!options.projectCandidates && query.data.cursor ? { cursor: query.data.cursor } : {}),
        ...(!options.projectCandidates && !req.params.matterId
          ? {
              ...(query.data.search
                ? { searchBy: query.data.searchBy, search: query.data.search }
                : {}),
              sortBy: query.data.sortBy,
            }
          : {}),
      });
      addTiming('matter_center', centerStartedAt);
      if (req.params.matterId && response.status === 200 && options.projectCandidateDetail) {
        const parsed = detail.safeParse(response.body);
        if (!parsed.success) throw new FoundationError('MATTER_SERVICE_UNAVAILABLE');
        if (parsed.data.origin === 'ai' || parsed.data.origin === 'ai_inferred') {
          centerDetail = parsed.data;
          const projectStartedAt = performance.now();
          projectedDetail =
            (await options.projectCandidateDetail(req, context, centerDetail)) ?? undefined;
          addTiming('matter_source', projectStartedAt, projectedDetail?.sourcePairsChecked ?? 0);
          response = projectedDetail
            ? { status: 200, body: projectedDetail.detail }
            : { status: 404, body: { error_code: 'MATTER_NOT_FOUND' } };
        }
      }
      const needsCandidateDetailFallback =
        req.params.matterId &&
        !options.projectCandidateDetail &&
        (response.status === 404 ||
          (response.status === 200 &&
            (() => {
              const centerDetail = detail.safeParse(response.body);
              return (
                centerDetail.success &&
                'origin' in centerDetail.data &&
                (centerDetail.data.origin === 'ai' || centerDetail.data.origin === 'ai_inferred')
              );
            })()));
      const needsCandidateListProjection =
        options.projectCandidateList && !req.params.matterId && response.status === 200;
      const needsLegacyCandidateListProjection =
        !options.projectCandidateList &&
        options.projectCandidates &&
        !req.params.matterId &&
        response.status === 200;
      if (
        options.projectCandidates &&
        (needsCandidateDetailFallback || needsLegacyCandidateListProjection)
      ) {
        const projectStartedAt = performance.now();
        const ai = await options.projectCandidates(req, context);
        addTiming('matter_candidates', projectStartedAt, ai.length);
        projected = ai;
        if (req.params.matterId && response.status === 404) {
          const found = detailMatterCandidate(ai, req.params.matterId);
          response = found ? { status: 200, body: found } : response;
        } else if (!req.params.matterId && response.status === 200) {
          list.parse(response.body);
          response = {
            status: 200,
            body: paginateMatterItems([], ai, query.data.cursor, 50, {
              searchBy: query.data.searchBy,
              search: query.data.search,
              sortBy: query.data.sortBy,
            }),
          };
        }
      }
      const current = await options.resolve(req, mode.data, expected);
      await options.authorize(req);
      if (!sameContext(context, current))
        throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
      if (centerDetail && projectedDetail && options.projectCandidateDetail) {
        const fenceStartedAt = performance.now();
        const latest = await options.projectCandidateDetail(req, current, centerDetail);
        addTiming('matter_source_fence', fenceStartedAt, latest?.sourcePairsChecked ?? 0);
        if (!latest || JSON.stringify(latest.detail) !== JSON.stringify(projectedDetail.detail))
          throw new FoundationError('MATTER_SOURCE_ACCESS_CHANGED');
      } else if (projected && options.projectCandidates) {
        const fenceStartedAt = performance.now();
        const latest = await options.projectCandidates(req, current);
        addTiming('matter_source_fence', fenceStartedAt, latest.length);
        if (JSON.stringify(latest) !== JSON.stringify(projected))
          throw new FoundationError('MATTER_SOURCE_ACCESS_CHANGED');
      }
      if (needsCandidateListProjection && options.projectCandidateList) {
        const projectStartedAt = performance.now();
        const projection = await options.projectCandidateList(
          req,
          current,
          recordStageTiming('candidate'),
        );
        addTiming('matter_candidates', projectStartedAt, projection.candidates.length);
        if (!options.verifyCandidateSources)
          throw new FoundationError('MATTER_SERVICE_UNAVAILABLE');
        const fenceStartedAt = performance.now();
        const sourcesCurrent = await options.verifyCandidateSources(
          req,
          current,
          projection.sourcePairs,
          recordStageTiming('fence'),
        );
        addTiming('matter_source_fence', fenceStartedAt, projection.sourcePairs.length);
        if (!sourcesCurrent) throw new FoundationError('MATTER_SOURCE_ACCESS_CHANGED');
        const finalContext = await options.resolve(req, mode.data, expected);
        await options.authorize(req);
        if (!sameContext(current, finalContext))
          throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
        list.parse(response.body);
        response = {
          status: 200,
          body: paginateMatterItems([], projection.candidates, query.data.cursor, 50, {
            searchBy: query.data.searchBy,
            search: query.data.search,
            sortBy: query.data.sortBy,
          }),
        };
      }
      if (response.status === 404) {
        writeTimings();
        res.status(404).json({ error_code: 'MATTER_NOT_FOUND' });
        return;
      }
      if (response.status !== 200) throw new FoundationError('MATTER_SERVICE_UNAVAILABLE');
      const parsed = req.params.matterId
        ? detail.safeParse(response.body)
        : list.safeParse(response.body);
      if (!parsed.success) throw new FoundationError('MATTER_SERVICE_UNAVAILABLE');
      if (
        req.params.matterId &&
        projected &&
        'origin' in parsed.data &&
        (parsed.data.origin === 'ai' || parsed.data.origin === 'ai_inferred') &&
        !detailMatterCandidate(projected, req.params.matterId)
      ) {
        writeTimings();
        res.status(404).json({ error_code: 'MATTER_NOT_FOUND' });
        return;
      }
      const scope =
        context.scope.type === 'personal'
          ? { type: 'personal' }
          : { type: 'community', id: context.scope.id };
      const includeSourceAuthor =
        req.get(MATTER_SOURCE_PROJECTION_HEADER) === MATTER_AUTHOR_PROJECTION;
      writeTimings();
      res.json(
        req.params.matterId
          ? {
              scope,
              item: {
                ...parsed.data,
                ...('timeline' in parsed.data && !includeSourceAuthor
                  ? {
                      timeline: parsed.data.timeline.map((event) => ({
                        ...event,
                        ...(event.sourceEvidence
                          ? {
                              sourceEvidence: event.sourceEvidence.map((evidence) =>
                                evidence.status === 'available'
                                  ? {
                                      status: evidence.status,
                                      sourceText: evidence.sourceText,
                                      conversationTarget: evidence.conversationTarget,
                                    }
                                  : evidence,
                              ),
                            }
                          : {}),
                      })),
                    }
                  : {}),
                origin:
                  'origin' in parsed.data &&
                  (parsed.data.origin === 'ai' || parsed.data.origin === 'ai_inferred')
                    ? 'ai'
                    : 'manual',
              },
            }
          : { scope, ...parsed.data },
      );
    } catch (error) {
      writeTimings();
      if (error instanceof LeafFeatureError) {
        sendLeafFeatureError(res, error);
        return;
      }
      const code = error instanceof FoundationError ? error.code : '';
      if (
        code === 'MATTER_PROJECT_CONTEXT_CHANGED' ||
        code === 'MATTER_PROJECT_CONTEXT_UNAVAILABLE' ||
        code === 'MATTER_SOURCE_ACCESS_CHANGED'
      ) {
        res.status(409).json({ error_code: code });
        return;
      }
      if (code === 'MATTER_PROJECT_ACCESS_DENIED') {
        res.status(403).json({ error_code: code });
        return;
      }
      if (code === 'MATTER_SOURCE_ACCESS_DENIED' || code === 'CONVERSATION_SCOPE_NOT_USABLE') {
        res.status(403).json({ error_code: 'MATTER_SOURCE_ACCESS_DENIED' });
        return;
      }
      if (code === 'MATTER_SCOPE_INVALID') {
        res.status(400).json({ error_code: code });
        return;
      }
      if (code === 'SESSION_INVALID') {
        res.status(401).json({ error_code: code });
        return;
      }
      res.status(503).json({ error_code: 'MATTER_SERVICE_UNAVAILABLE' });
    }
  };
  router.get('/:mode', read);
  router.get('/:mode/:matterId', read);
  return router;
}
