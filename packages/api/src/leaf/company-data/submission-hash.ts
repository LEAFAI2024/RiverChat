import { createHash } from 'node:crypto';

export function submissionHash(input: {
  formGroupId: string | null;
  submittedAt: string;
  source: string | null;
  platform: string | null;
  recordStatus: 'submitted' | 'preview';
  data: Record<string, unknown>;
}): string {
  const payload = JSON.stringify({
    ...(input.formGroupId === null ? {} : { formGroupId: input.formGroupId }),
    submittedAt: input.submittedAt,
    source: input.source,
    platform: input.platform,
    recordStatus: input.recordStatus,
    data: input.data,
  });
  return createHash('sha256').update(payload).digest('hex');
}
