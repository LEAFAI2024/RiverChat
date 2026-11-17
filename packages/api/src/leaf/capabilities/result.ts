import { z } from 'zod';
import type { CrsAssessment } from '../../actionGovernance/crs';
import { resolveOutboundLink } from './outbound';

const safeCode = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Z][A-Z0-9_]*$/);
const assessmentSchema = z.strictObject({
  decision: z.enum(['auto_execute', 'requires_approval', 'blocked', 'unscorable']),
  reasonCode: safeCode,
  scopeTypes: z
    .array(z.enum(['group', 'role', 'project']))
    .max(3)
    .optional(),
  score: z.number().int().nonnegative().safe().optional(),
  threshold: z.number().int().nonnegative().safe().optional(),
});
const relativeLink = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => {
    if (
      !value.startsWith('/') ||
      value.startsWith('//') ||
      value.includes('\\') ||
      [...value].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      return false;
    try {
      return new URL(value, 'https://local.invalid').origin === 'https://local.invalid';
    } catch {
      return false;
    }
  });
const availability = z.enum(['available', 'unavailable']);
const availabilityFields = {
  scoreAvailability: availability,
  thresholdAvailability: availability,
  linkAvailability: availability,
};
const resultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    ...availabilityFields,
    status: z.literal('awaiting_approval'),
    assessment: assessmentSchema.optional(),
    draftLink: relativeLink.optional(),
  }),
  z.strictObject({
    ...availabilityFields,
    status: z.literal('sent'),
    assessment: assessmentSchema.optional(),
    sentLink: relativeLink.optional(),
  }),
  z.strictObject({
    ...availabilityFields,
    status: z.literal('uncertain'),
    assessment: assessmentSchema.optional(),
    uncertainLink: relativeLink.optional(),
  }),
  z.strictObject({
    ...availabilityFields,
    status: z.literal('failed'),
    assessment: assessmentSchema.optional(),
    code: safeCode.optional(),
  }),
]);
export type OutboundPresentation = z.infer<typeof resultSchema>;

/** Projects already-authoritative channel evidence; this function never scores or sends. */
export async function presentOutboundResult<Context>(input: {
  context: Context;
  assessment?: CrsAssessment;
  outcome:
    | { status: 'awaiting_approval'; reference?: string }
    | { status: 'sent'; reference?: string }
    | { status: 'uncertain'; reference?: string }
    | { status: 'failed'; code: string };
  resolve: (
    context: Context,
    kind: 'draft' | 'sent' | 'uncertain',
    reference: string,
  ) => Promise<string | null>;
  diagnostic: (
    code:
      | 'OUTBOUND_LINK_LOOKUP_FAILED'
      | 'OUTBOUND_ASSESSMENT_INVALID'
      | 'OUTBOUND_FAILURE_CODE_INVALID',
  ) => void;
}): Promise<OutboundPresentation> {
  const scopeTypes = input.assessment
    ? [...new Set(input.assessment.policyVersions.map(({ scopeType }) => scopeType))]
    : [];
  const parsedAssessment =
    input.assessment &&
    assessmentSchema.safeParse({
      decision: input.assessment.decision,
      reasonCode: input.assessment.reasonCode,
      ...(scopeTypes.length > 0 ? { scopeTypes } : {}),
      ...(input.assessment.score === undefined ? {} : { score: input.assessment.score }),
      ...(input.assessment.threshold === undefined
        ? {}
        : { threshold: input.assessment.threshold }),
    });
  const reportInvalid = (code: 'OUTBOUND_ASSESSMENT_INVALID' | 'OUTBOUND_FAILURE_CODE_INVALID') => {
    try {
      input.diagnostic(code);
    } catch {
      /* Preserve the observed channel outcome. */
    }
  };
  if (parsedAssessment && !parsedAssessment.success) reportInvalid('OUTBOUND_ASSESSMENT_INVALID');
  const assessment = parsedAssessment?.success ? parsedAssessment.data : undefined;
  const shared = {
    ...(assessment ? { assessment } : {}),
    scoreAvailability: assessment?.score === undefined ? 'unavailable' : 'available',
    thresholdAvailability: assessment?.threshold === undefined ? 'unavailable' : 'available',
  };
  if (input.outcome.status !== 'failed') {
    const kind = input.outcome.status === 'awaiting_approval' ? 'draft' : input.outcome.status;
    const link = await resolveOutboundLink({
      context: input.context,
      kind,
      reference: input.outcome.reference,
      resolve: input.resolve,
      diagnostic: input.diagnostic,
    });
    const validated = link ? relativeLink.safeParse(link) : undefined;
    return resultSchema.parse({
      status: input.outcome.status,
      ...shared,
      linkAvailability: validated?.success ? 'available' : 'unavailable',
      ...(validated?.success ? { [`${kind}Link`]: validated.data } : {}),
    });
  }
  const code = safeCode.safeParse(input.outcome.code);
  if (!code.success) reportInvalid('OUTBOUND_FAILURE_CODE_INVALID');
  return resultSchema.parse({
    status: 'failed',
    ...shared,
    linkAvailability: 'unavailable',
    ...(code.success ? { code: code.data } : {}),
  });
}
