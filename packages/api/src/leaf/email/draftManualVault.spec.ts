import type { ManualDraftPlan } from './draftManualSend';
import { createManualDraftReviewVault } from './draftManualVault';

const plan: ManualDraftPlan = {
  scope: { tenantId: 'tenant', userId: 'owner', sessionId: 'd'.repeat(64) },
  draft: {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: 'project',
    conversationId: 'chat',
    uid: 1,
    uidValidity: 2,
  },
  sourceRevision: 'a'.repeat(64),
  mimeHash: 'b'.repeat(64),
  edit: {
    to: ['recipient@example.test'],
    cc: [],
    subject: 'Private subject',
    text: 'Private draft contents',
  },
  assessment: {
    decision: 'requires_approval',
    quotation: 'yes',
    policyVersion: 1,
    policyGroupId: 'project',
    policyDigest: 'c'.repeat(64),
    report: { reasonCode: 'CRS_MANDATORY_APPROVAL', score: 9, threshold: 16 },
  },
};

test('encrypts the review and binds it to the authenticated owner and session', () => {
  let now = 1000;
  const vault = createManualDraftReviewVault({
    key: Buffer.alloc(32, 7),
    lifetimeMs: 1000,
    now: () => now,
  });
  const ticket = vault.issue(plan);
  expect(ticket).not.toContain('Private draft contents');
  expect(vault.read(plan.scope, ticket)).toEqual(plan);
  expect(vault.read({ ...plan.scope, userId: 'other' }, ticket)).toBeNull();
  expect(vault.read({ ...plan.scope, sessionId: 'other' }, ticket)).toBeNull();
  expect(vault.read(plan.scope, `${ticket}x`)).toBeNull();
  now = 2000;
  expect(vault.read(plan.scope, ticket)).toBeNull();
});
