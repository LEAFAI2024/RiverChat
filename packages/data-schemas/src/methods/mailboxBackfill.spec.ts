import { canonicalizeMailboxAddress } from './mailboxAddressClaim';
import { planMailboxBackfill } from './mailboxBackfill';

const company = {
  kind: 'company',
  tenantId: 'tenant-a',
  mailboxId: 'company-a',
  emailAddress: 'Shared@Example.test',
  active: true,
};
const personal = {
  kind: 'private',
  tenantId: 'tenant-a',
  mailboxId: 'private-a',
  ownerUserId: 'user-a',
  emailAddress: 'private@example.test',
  active: true,
};

it('normalizes complete conflict-free inventory and preserves disabled mailbox claims', () => {
  expect(planMailboxBackfill([company, { ...personal, active: false }], true)).toEqual({
    ok: true,
    claims: [
      { ...company, emailAddress: 'shared@example.test' },
      { ...personal, active: false },
    ],
  });
});

it('fails closed for company and private addresses matching after normalization', () => {
  const result = planMailboxBackfill(
    [company, { ...personal, emailAddress: '  SHARED@example.test  ' }],
    true,
  );
  expect(result).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'ADDRESS_CONFLICT', indices: [0, 1] }],
  });
  expect(result).not.toHaveProperty('claims');
});

it('treats inactive historical mailboxes as reserved and flags reuse', () => {
  const result = planMailboxBackfill(
    [
      { ...company, active: false },
      { ...personal, emailAddress: 'shared@example.test' },
    ],
    true,
  );
  expect(result).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'ADDRESS_CONFLICT', indices: [0, 1] }],
  });
});

it('keeps tenants separate without inventing provider alias equivalence', () => {
  const rows = [
    company,
    { ...personal, tenantId: 'tenant-b', emailAddress: 'shared@example.test' },
    { ...personal, mailboxId: 'private-b', emailAddress: 'shared+tag@example.test' },
  ];
  const result = planMailboxBackfill(rows, true);
  expect(result.ok).toBe(true);
});

it('uses the same canonical address and acceptance rules as live claims', () => {
  const address = ' A@B.C ';
  const result = planMailboxBackfill([{ ...company, emailAddress: address }], true);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Synthetic address unexpectedly rejected');
  expect(result.claims[0].emailAddress).toBe(canonicalizeMailboxAddress(address));
  expect(
    planMailboxBackfill([{ ...company, emailAddress: 'invalid..dots@example.test' }], true),
  ).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'INVALID_RECORD', indices: [0] }],
  });
});

it('does not generate claims from an incomplete or invalid inventory', () => {
  expect(planMailboxBackfill([company], false)).toEqual({
    ok: false,
    code: 'INCOMPLETE_INVENTORY',
    issues: [],
  });
  expect(planMailboxBackfill([company, { ...personal, ownerUserId: '' }], true)).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'INVALID_RECORD', indices: [1] }],
  });
  expect(planMailboxBackfill([{ ...company, tenantId: 'tenant\nother' }], true)).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'INVALID_RECORD', indices: [0] }],
  });
});

it('detects duplicate source mailbox rows and does not accept hidden fields', () => {
  const duplicate = planMailboxBackfill(
    [company, { ...company, emailAddress: 'different@example.test' }],
    true,
  );
  expect(duplicate).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'DUPLICATE_MAILBOX', indices: [0, 1] }],
  });
  expect(planMailboxBackfill([{ ...company, secret: 'synthetic' }], true)).toEqual({
    ok: false,
    code: 'CONFLICTS',
    issues: [{ code: 'INVALID_RECORD', indices: [0] }],
  });
});
