import { createHash } from 'node:crypto';
import { parsePrivateDraftMime } from './draftParse';
import { buildPrivateDraftMime } from './draftMime';
import { editPrivateDraftMime } from './draftEdit';

const draft = {
  from: 'owner@example.test',
  to: ['one@example.test'],
  cc: [],
  subject: 'Old',
  text: 'Old text',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  attachments: [
    { filename: 'quote.pdf', contentType: 'application/pdf', content: Buffer.from([0, 255, 1]) },
  ],
};
const source = buildPrivateDraftMime(draft);
const revision = createHash('sha256').update(source).digest('hex');
const edit = { to: ['two@example.test'], cc: [], subject: 'New', text: 'New text' };

test('changes only the requested fields and preserves the sender and exact attachment bytes', () => {
  const result = editPrivateDraftMime(source, revision, edit);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(parsePrivateDraftMime(result.mime)).toEqual({ ...draft, ...edit });
  expect(result.revision).toBe(createHash('sha256').update(result.mime).digest('hex'));
});

test('rejects an outdated snapshot and invalid edits without producing a MIME to send', () => {
  expect(editPrivateDraftMime(source, 'a'.repeat(64), edit)).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_STALE',
  });
  expect(editPrivateDraftMime(source, revision, { ...edit, to: ['bad address'] })).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_INVALID',
  });
  expect(editPrivateDraftMime(source, revision, { ...edit, from: 'other@example.test' })).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_INVALID',
  });
});
