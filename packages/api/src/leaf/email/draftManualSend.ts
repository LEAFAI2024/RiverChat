import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  privateEmailDraftPreviewSchema,
  privateEmailSentReferenceSchema,
} from 'librechat-data-provider';
import type {
  PrivateEmailDraftEdit,
  PrivateEmailDraftPreview,
  PrivateEmailSentReference,
  PrivateEmailSentPreview,
} from 'librechat-data-provider';
import type { Request } from 'express';
import type { PrivateEmailCrsAssessment } from './sendCrs';
import type { PrivateDraftContents } from './draftParse';
import type { PrivateEmailActor } from './private';
import { privateEmailCrsAssessmentSchema } from './sendCrs';
import { parsePrivateDraftMime } from './draftParse';
import { editPrivateDraftMime } from './draftEdit';

export type ManualDraftScope = Pick<PrivateEmailActor, 'tenantId' | 'userId' | 'sessionId'>;
export type ManualDraftPlan = {
  scope: ManualDraftScope;
  draft: PrivateEmailDraftPreview;
  sourceRevision: string;
  edit: PrivateEmailDraftEdit;
  mimeHash: string;
  assessment: PrivateEmailCrsAssessment;
};
const identifier = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const scopeSchema = z.strictObject({
  tenantId: identifier,
  userId: identifier,
  sessionId: z.string().regex(/^[a-f0-9]{64}$/),
});
const address = z
  .string()
  .email()
  .max(254)
  .regex(/^[\x21-\x7e]+$/);
const editSchema = z
  .strictObject({
    to: z.array(address).min(1).max(20),
    cc: z.array(address).max(20),
    subject: z
      .string()
      .max(998)
      .refine((value) => !/[\p{Cc}\uD800-\uDFFF]/u.test(value)),
    text: z
      .string()
      .max(64 * 1024)
      .refine(
        (value) =>
          !value.includes('\0') &&
          !/[\uD800-\uDFFF]/u.test(value) &&
          Buffer.byteLength(value, 'utf8') <= 64 * 1024,
      ),
  })
  .refine(({ to, cc }) => new Set([...to, ...cc]).size === to.length + cc.length);
const planSchema: z.ZodType<ManualDraftPlan> = z.strictObject({
  scope: scopeSchema,
  draft: privateEmailDraftPreviewSchema,
  sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
  edit: editSchema,
  mimeHash: z.string().regex(/^[a-f0-9]{64}$/),
  assessment: privateEmailCrsAssessmentSchema,
});

export function parseManualDraftPlan(value: unknown): ManualDraftPlan | undefined {
  const parsed = planSchema.safeParse(value);
  return parsed.success ? freezePlan(parsed.data) : undefined;
}

function freezePlan(plan: ManualDraftPlan): ManualDraftPlan {
  Object.freeze(plan.scope);
  Object.freeze(plan.draft);
  Object.freeze(plan.edit.to);
  Object.freeze(plan.edit.cc);
  Object.freeze(plan.edit);
  if (plan.assessment.report) Object.freeze(plan.assessment.report);
  Object.freeze(plan.assessment);
  return Object.freeze(plan);
}

type Snapshot =
  | { ok: true; mime: Buffer }
  | { ok: false; code: 'EMAIL_DRAFT_STALE' | 'EMAIL_DRAFT_DENIED' };
type ReviewResult =
  | { ok: true; ticket: string; assessment: PrivateEmailCrsAssessment }
  | { ok: false; code: 'EMAIL_DRAFT_STALE' | 'EMAIL_DRAFT_DENIED' | 'EMAIL_DRAFT_INVALID' };
type SendResult =
  | { ok: true; status: 'accepted'; sent?: PrivateEmailSentPreview }
  | {
      ok: false;
      code:
        | 'EMAIL_DRAFT_STALE'
        | 'EMAIL_DRAFT_DENIED'
        | 'EMAIL_DRAFT_INVALID'
        | 'EMAIL_SEND_OUTCOME_UNCERTAIN'
        | 'EMAIL_SEND_REVIEW_REQUIRED';
    };

/** Host owns authenticated scope, encrypted review tickets and atomic journal operations. */
export function createManualDraftSendService(deps: {
  authorize: (scope: ManualDraftScope, draft: PrivateEmailDraftPreview) => Promise<boolean>;
  revalidate: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    revision: string,
  ) => Promise<Snapshot>;
  /** Host must verify the request and resolve model credentials from server-owned context. */
  assess: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    contents: PrivateDraftContents,
    request?: Request,
  ) => Promise<PrivateEmailCrsAssessment>;
  issueReview: (plan: Readonly<ManualDraftPlan>) => Promise<string>;
  readReview: (scope: ManualDraftScope, ticket: string) => Promise<unknown>;
  lookup: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ) => Promise<'absent' | 'pending' | 'sent' | 'conflict'>;
  reserve: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ) => Promise<'acquired' | 'accepted' | 'pending' | 'denied'>;
  authorizeAndBegin: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
    mime: Buffer,
  ) => Promise<boolean>;
  releaseBeforeDispatch: (plan: Readonly<ManualDraftPlan>, ticket: string) => Promise<void>;
  complete: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
    sent?: PrivateEmailSentReference,
  ) => Promise<void>;
  readAccepted: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ) => Promise<PrivateEmailSentReference | null>;
  send: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
    mime: Buffer,
    beforeDispatch: () => Promise<void>,
  ) => Promise<'accepted' | 'unknown' | { status: 'accepted'; sent: PrivateEmailSentReference }>;
}) {
  const sameScope = (a: ManualDraftScope, b: ManualDraftScope) =>
    a.tenantId === b.tenantId && a.userId === b.userId && a.sessionId === b.sessionId;
  const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  const load = async (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    revision: string,
    edit: PrivateEmailDraftEdit,
  ) => {
    if (!(await deps.authorize(scope, draft)))
      return { ok: false as const, code: 'EMAIL_DRAFT_DENIED' as const };
    const source = await deps.revalidate(scope, draft, revision);
    if (!source.ok) return source;
    const result = editPrivateDraftMime(source.mime, revision, edit);
    if (!result.ok) return result;
    const contents = parsePrivateDraftMime(result.mime);
    if (!contents) return { ok: false as const, code: 'EMAIL_DRAFT_INVALID' as const };
    return { ok: true as const, mime: result.mime, contents };
  };
  return {
    async review(
      scope: ManualDraftScope,
      draft: PrivateEmailDraftPreview,
      revision: string,
      edit: PrivateEmailDraftEdit,
      request?: Request,
    ): Promise<ReviewResult> {
      const input = z
        .strictObject({
          scope: scopeSchema,
          draft: privateEmailDraftPreviewSchema,
          revision: z.string().regex(/^[a-f0-9]{64}$/),
          edit: editSchema,
        })
        .safeParse({ scope, draft, revision, edit });
      if (!input.success) return { ok: false, code: 'EMAIL_DRAFT_INVALID' };
      Object.freeze(input.data.scope);
      Object.freeze(input.data.draft);
      Object.freeze(input.data.edit.to);
      Object.freeze(input.data.edit.cc);
      Object.freeze(input.data.edit);
      ({ scope, draft, revision, edit } = input.data);
      const loaded = await load(scope, draft, revision, edit);
      if (!loaded.ok) return loaded;
      const assessment = privateEmailCrsAssessmentSchema.parse(
        await deps.assess(scope, draft, loaded.contents, request),
      );
      if (!(await deps.authorize(scope, draft))) return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
      const plan: ManualDraftPlan = freezePlan(
        planSchema.parse({
          scope: { ...scope },
          draft: { ...draft },
          sourceRevision: revision,
          edit: { ...edit, to: [...edit.to], cc: [...edit.cc] },
          mimeHash: hash(loaded.mime),
          assessment,
        }),
      );
      const ticket = await deps.issueReview(plan);
      if (typeof ticket !== 'string' || !ticket) throw new Error('EMAIL_DRAFT_REVIEW_ISSUE_FAILED');
      return { ok: true, ticket, assessment };
    },
    async send(scope: ManualDraftScope, ticket: string): Promise<SendResult> {
      const actor = scopeSchema.safeParse(scope);
      if (
        !actor.success ||
        typeof ticket !== 'string' ||
        ticket.length === 0 ||
        ticket.length > 512 * 1024
      ) {
        return { ok: false, code: 'EMAIL_SEND_REVIEW_REQUIRED' };
      }
      scope = Object.freeze(actor.data);
      const stored = planSchema.safeParse(await deps.readReview(scope, ticket));
      if (!stored.success || !sameScope(scope, stored.data.scope))
        return { ok: false, code: 'EMAIL_SEND_REVIEW_REQUIRED' };
      const plan = freezePlan(stored.data);
      if (!(await deps.authorize(scope, plan.draft)))
        return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
      const prior = await deps.lookup(plan, ticket);
      if (prior === 'sent') {
        const evidence = await deps.readAccepted(plan, ticket);
        const sent = privateEmailSentReferenceSchema.safeParse(evidence);
        if (!(await deps.authorize(scope, plan.draft)))
          return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
        return {
          ok: true,
          status: 'accepted',
          ...(sent.success && {
            sent: {
              ...sent.data,
              mailboxId: plan.draft.mailboxId,
              mailboxRevision: plan.draft.mailboxRevision,
            },
          }),
        };
      }
      if (prior === 'pending') return { ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' };
      if (prior === 'conflict') return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
      const loaded = await load(scope, plan.draft, plan.sourceRevision, plan.edit);
      if (!loaded.ok) return loaded;
      if (hash(loaded.mime) !== plan.mimeHash)
        return { ok: false, code: 'EMAIL_SEND_REVIEW_REQUIRED' };
      const reserved = await deps.reserve(plan, ticket);
      if (reserved === 'accepted') {
        if (!(await deps.authorize(scope, plan.draft)))
          return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
        const evidence = await deps.readAccepted(plan, ticket);
        const sent = privateEmailSentReferenceSchema.safeParse(evidence);
        if (!(await deps.authorize(scope, plan.draft)))
          return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
        return {
          ok: true,
          status: 'accepted',
          ...(sent.success && {
            sent: {
              ...sent.data,
              mailboxId: plan.draft.mailboxId,
              mailboxRevision: plan.draft.mailboxRevision,
            },
          }),
        };
      }
      if (reserved === 'denied') return { ok: false, code: 'EMAIL_DRAFT_DENIED' };
      if (reserved !== 'acquired') return { ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' };
      let called = false;
      let begun = false;
      let denied = false;
      const beforeDispatch = async () => {
        if (called) throw new Error('EMAIL_SEND_DISPATCH_REPLAY');
        called = true;
        const current = await load(scope, plan.draft, plan.sourceRevision, plan.edit);
        if (
          !current.ok ||
          hash(current.mime) !== plan.mimeHash ||
          !(await deps.authorizeAndBegin(plan, ticket, current.mime))
        ) {
          denied = true;
          throw new Error('EMAIL_SEND_REVIEW_REQUIRED');
        }
        begun = true;
      };
      try {
        const outcome = await deps.send(plan, ticket, Buffer.from(loaded.mime), beforeDispatch);
        const archived = typeof outcome === 'object' && outcome?.status === 'accepted';
        if (!begun || (outcome !== 'accepted' && !archived))
          return { ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' };
        const sent = privateEmailSentReferenceSchema.safeParse(archived ? outcome.sent : undefined);
        await deps.complete(plan, ticket, sent.success ? sent.data : undefined);
        const canDisclose = sent.success && (await deps.authorize(scope, plan.draft));
        return {
          ok: true,
          status: 'accepted',
          ...(canDisclose &&
            sent.success && {
              sent: {
                ...sent.data,
                mailboxId: plan.draft.mailboxId,
                mailboxRevision: plan.draft.mailboxRevision,
              },
            }),
        };
      } catch {
        if (denied) {
          await deps.releaseBeforeDispatch(plan, ticket);
          return { ok: false, code: 'EMAIL_SEND_REVIEW_REQUIRED' };
        }
        if (!called) {
          await deps.releaseBeforeDispatch(plan, ticket);
        }
        return { ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' };
      }
    },
  };
}
