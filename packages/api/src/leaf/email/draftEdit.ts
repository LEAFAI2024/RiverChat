import { z } from 'zod';
import { createHash } from 'node:crypto';
import { parsePrivateDraftMime } from './draftParse';
import { buildPrivateDraftMime } from './draftMime';

const editSchema = z.strictObject({
  to: z.array(z.string()).max(20),
  cc: z.array(z.string()).max(20),
  subject: z.string().max(998),
  text: z.string().max(64 * 1024),
});

/** Rebuild only a verified snapshot; server-owned sender and attachment bytes are immutable. */
export function editPrivateDraftMime(
  source: Buffer,
  expectedRevision: string,
  edit: unknown,
):
  | { ok: true; mime: Buffer; revision: string }
  | { ok: false; code: 'EMAIL_DRAFT_STALE' | 'EMAIL_DRAFT_INVALID' } {
  if (!Buffer.isBuffer(source) || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    return { ok: false, code: 'EMAIL_DRAFT_INVALID' };
  }
  const revision = createHash('sha256').update(source).digest('hex');
  if (revision !== expectedRevision) return { ok: false, code: 'EMAIL_DRAFT_STALE' };
  const draft = parsePrivateDraftMime(source);
  const requested = editSchema.safeParse(edit);
  if (!draft || !requested.success) return { ok: false, code: 'EMAIL_DRAFT_INVALID' };
  try {
    const mime = buildPrivateDraftMime({ ...draft, ...requested.data });
    return { ok: true, mime, revision: createHash('sha256').update(mime).digest('hex') };
  } catch (error) {
    if (error instanceof Error && error.message === 'EMAIL_DRAFT_INVALID') {
      return { ok: false, code: 'EMAIL_DRAFT_INVALID' };
    }
    throw error;
  }
}
