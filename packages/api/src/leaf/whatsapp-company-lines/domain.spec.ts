import {
  createPendingWhatsAppCompanyLine,
  disconnectWhatsAppCompanyLine,
  recordWhatsAppLineAssignment,
  reconnectWhatsAppCompanyLine,
  requireVerifiedIdentityForData,
  rollOverWhatsAppCompanyLineIdentity,
  verifyWhatsAppCompanyLineIdentity,
} from './domain';
import {
  WhatsAppCompanyLineError,
  type LineAssignmentEvent,
  type PhoneIdentityEvidence,
  type WhatsAppCompanyLine,
} from './types';

const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const firstAuditId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const secondAuditId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const thirdAuditId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const staffProfileId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const otherStaffProfileId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const timestamp = '2026-10-12T00:00:00.000Z';
const laterTimestamp = '2026-10-12T00:00:01.000Z';
const evidence: PhoneIdentityEvidence = {
  verificationStatus: 'verified',
  tenantId: 'tenant-fixture',
  lineId,
  identityGeneration: 1,
  providerAccountReference: 'provider-account-fixture',
  observedPhoneNumber: '+12025550123',
  observedAt: timestamp,
  sourceKind: 'unit-test-fixture',
  sourceReference: 'fixture-only:phone-identity',
  verifiedAt: timestamp,
  verifiedByUserId: 'admin-fixture',
  verificationReference: 'verification-fixture',
};

function profile(overrides: Partial<import('./types').StaffProfile> = {}) {
  return {
    staffProfileId,
    tenantId: 'tenant-fixture',
    displayName: 'Fixture staff',
    status: 'active' as const,
    ...overrides,
  };
}

function pendingLine(): WhatsAppCompanyLine {
  return createPendingWhatsAppCompanyLine({ lineId, tenantId: 'tenant-fixture' });
}

function activeLine(): ReturnType<typeof verifyWhatsAppCompanyLineIdentity> {
  return verifyWhatsAppCompanyLineIdentity(pendingLine(), evidence);
}

function expectDomainError(action: () => unknown, code: WhatsAppCompanyLineError['code']): void {
  try {
    action();
    throw new Error(`Expected ${code} to be thrown`);
  } catch (error) {
    if (!(error instanceof WhatsAppCompanyLineError)) throw error;
    expect(error.code).toBe(code);
  }
}

describe('WhatsApp company-line identity contract', () => {
  test('creates a tenant-owned pending line with its first generation and no phone identity', () => {
    expect(pendingLine()).toEqual({
      lineId,
      tenantId: 'tenant-fixture',
      identityGeneration: 1,
      lifecycle: 'pending_verification',
    });
  });

  test('rejects malformed internal IDs and missing tenant identity', () => {
    expect(() =>
      createPendingWhatsAppCompanyLine({ lineId: 'not-a-uuid', tenantId: 'tenant-fixture' }),
    ).toThrow(WhatsAppCompanyLineError);
    expect(() => createPendingWhatsAppCompanyLine({ lineId, tenantId: ' ' })).toThrow(
      WhatsAppCompanyLineError,
    );
    expect(() =>
      createPendingWhatsAppCompanyLine({
        lineId: lineId.toUpperCase(),
        tenantId: 'tenant-fixture',
      }),
    ).toThrow(WhatsAppCompanyLineError);
  });

  test('requires complete verified evidence before activating or associating source data', () => {
    const noEvidence = undefined as unknown as PhoneIdentityEvidence;
    expectDomainError(
      () => verifyWhatsAppCompanyLineIdentity(pendingLine(), noEvidence),
      'IDENTITY_EVIDENCE_REQUIRED',
    );
    expectDomainError(
      () => requireVerifiedIdentityForData(pendingLine()),
      'LINE_IDENTITY_NOT_VERIFIED',
    );

    const malformedActiveLine = {
      ...pendingLine(),
      lifecycle: 'active',
    } as unknown as WhatsAppCompanyLine;
    expectDomainError(
      () => requireVerifiedIdentityForData(malformedActiveLine),
      'IDENTITY_EVIDENCE_REQUIRED',
    );
    expectDomainError(
      () =>
        requireVerifiedIdentityForData({
          ...activeLine(),
          phoneIdentity: undefined,
        } as unknown as WhatsAppCompanyLine),
      'IDENTITY_EVIDENCE_REQUIRED',
    );
  });

  test.each([
    ['ambiguous', 'IDENTITY_EVIDENCE_AMBIGUOUS'],
    ['unverified', 'IDENTITY_EVIDENCE_UNVERIFIED'],
  ] as const)('refuses %s source evidence', (verificationStatus, errorCode) => {
    expectDomainError(
      () =>
        verifyWhatsAppCompanyLineIdentity(pendingLine(), {
          ...evidence,
          verificationStatus,
        }),
      errorCode,
    );
  });

  test('rejects invalid phone values, identity/evidence disagreement, and evidence without a source reference', () => {
    expectDomainError(
      () =>
        verifyWhatsAppCompanyLineIdentity(pendingLine(), {
          ...evidence,
          observedPhoneNumber: '202-555-0123',
        }),
      'PHONE_NUMBER_INVALID',
    );
    expectDomainError(
      () =>
        verifyWhatsAppCompanyLineIdentity(pendingLine(), {
          ...evidence,
          sourceReference: '',
        }),
      'IDENTITY_EVIDENCE_INVALID',
    );
    expectDomainError(
      () =>
        verifyWhatsAppCompanyLineIdentity(pendingLine(), {
          ...evidence,
          providerAccountReference: '',
        }),
      'IDENTITY_EVIDENCE_INVALID',
    );
    const validLine = activeLine();
    expectDomainError(
      () =>
        requireVerifiedIdentityForData({
          ...validLine,
          phoneIdentity: {
            ...validLine.phoneIdentity,
            e164PhoneNumber: '+442079460123',
          },
        }),
      'PHONE_NUMBER_MISMATCH',
    );
  });

  test.each([
    ['tenantId', 'other-tenant'],
    ['lineId', '77777777-7777-4777-8777-777777777777'],
    ['identityGeneration', 2],
  ] as const)('rejects verification evidence scoped to a different %s', (field, value) => {
    expectDomainError(
      () =>
        verifyWhatsAppCompanyLineIdentity(pendingLine(), {
          ...evidence,
          [field]: value,
        }),
      'IDENTITY_EVIDENCE_SCOPE_MISMATCH',
    );
  });

  test('reconnects only when fresh verified evidence confirms the same number', () => {
    const disconnected = disconnectWhatsAppCompanyLine(activeLine());
    expect(reconnectWhatsAppCompanyLine(disconnected, evidence).lifecycle).toBe('active');
    expectDomainError(
      () =>
        reconnectWhatsAppCompanyLine(disconnected, {
          ...evidence,
          observedPhoneNumber: '+442079460123',
        }),
      'IDENTITY_GENERATION_CHANGE_REQUIRED',
    );
    expectDomainError(
      () =>
        reconnectWhatsAppCompanyLine(disconnected, {
          ...evidence,
          providerAccountReference: 'replaced-provider-identity',
        }),
      'IDENTITY_GENERATION_CHANGE_REQUIRED',
    );
  });

  test('rolls a replaced identity into a distinct pending generation and retains the old generation', () => {
    const current = activeLine();
    const result = rollOverWhatsAppCompanyLineIdentity(current, {
      auditId: firstAuditId,
      changedByUserId: 'admin-fixture',
      reason: 'identity replacement test',
      occurredAt: timestamp,
    });

    expect(result.previousGeneration).toMatchObject({
      lineId,
      tenantId: 'tenant-fixture',
      identityGeneration: 1,
      lifecycle: 'retired',
      phoneIdentity: current.phoneIdentity,
    });
    expect(result.nextGeneration).toEqual({
      lineId,
      tenantId: 'tenant-fixture',
      identityGeneration: 2,
      lifecycle: 'pending_verification',
    });
    expect(result.nextGeneration).not.toHaveProperty('phoneIdentity');
    expectDomainError(
      () => verifyWhatsAppCompanyLineIdentity(result.nextGeneration, evidence),
      'IDENTITY_EVIDENCE_SCOPE_MISMATCH',
    );
    expect(result.audit).toMatchObject({
      action: 'identity_generation_rolled_over',
      previousGeneration: 1,
      nextGeneration: 2,
      lineId,
      tenantId: 'tenant-fixture',
    });
  });

  test('assignment and unassignment append audit history without changing line ownership', () => {
    const line = activeLine();
    const profiles = [profile({ platformUserId: undefined })];
    const first = recordWhatsAppLineAssignment(line, [], profiles, {
      auditId: firstAuditId,
      assignedStaffProfileId: staffProfileId,
      changedByUserId: 'admin-fixture',
      reason: 'initial assignment test',
      occurredAt: timestamp,
    });
    const second = recordWhatsAppLineAssignment(line, first.assignmentHistory, profiles, {
      auditId: secondAuditId,
      assignedStaffProfileId: null,
      changedByUserId: 'admin-fixture',
      reason: 'unassignment test',
      occurredAt: timestamp,
    });

    expect(first.line).toBe(line);
    expect(second.line).toBe(line);
    expect(second.line).toMatchObject({
      lineId,
      tenantId: 'tenant-fixture',
      identityGeneration: 1,
      phoneIdentity: line.phoneIdentity,
    });
    expect(second.assignmentHistory).toHaveLength(2);
    expect(second.assignmentHistory[1]).toMatchObject({
      previousStaffProfileId: staffProfileId,
      assignedStaffProfileId: null,
    });
    expect(first.assignmentHistory).toHaveLength(1);
  });

  test('rejects assignment history from another tenant or line', () => {
    const line = pendingLine();
    const foreignEvent: LineAssignmentEvent = {
      auditId: thirdAuditId,
      lineId,
      tenantId: 'other-tenant',
      previousStaffProfileId: null,
      assignedStaffProfileId: staffProfileId,
      changedByUserId: 'admin-fixture',
      reason: 'scope test',
      occurredAt: timestamp,
    };
    expectDomainError(
      () =>
        recordWhatsAppLineAssignment(line, [foreignEvent], [profile()], {
          auditId: secondAuditId,
          assignedStaffProfileId: null,
          changedByUserId: 'admin-fixture',
          reason: 'scope test',
          occurredAt: timestamp,
        }),
      'ASSIGNMENT_SCOPE_MISMATCH',
    );
  });

  test('rejects unknown, foreign-tenant, inactive, and noncanonical profile targets', () => {
    const line = pendingLine();
    const assign = (target: string, profiles: ReturnType<typeof profile>[]) =>
      recordWhatsAppLineAssignment(line, [], profiles, {
        auditId: firstAuditId,
        assignedStaffProfileId: target,
        changedByUserId: 'admin-fixture',
        reason: 'assignment validation test',
        occurredAt: timestamp,
      });

    expectDomainError(() => assign(staffProfileId, []), 'UNKNOWN_STAFF_PROFILE');
    expectDomainError(
      () => assign(staffProfileId, [profile({ tenantId: 'other-tenant' })]),
      'STAFF_PROFILE_TENANT_MISMATCH',
    );
    expectDomainError(
      () => assign(staffProfileId, [profile({ status: 'inactive' })]),
      'STAFF_PROFILE_INACTIVE',
    );
    expectDomainError(
      () => assign(staffProfileId.toUpperCase(), [profile()]),
      'INVALID_STAFF_PROFILE_ID',
    );
    expectDomainError(
      () => assign(staffProfileId, [profile({ staffProfileId: staffProfileId.toUpperCase() })]),
      'INVALID_STAFF_PROFILE_ID',
    );
  });

  test('rejects duplicate registry matches and malformed profile records', () => {
    const line = pendingLine();
    const assign = (profiles: ReturnType<typeof profile>[]) =>
      recordWhatsAppLineAssignment(line, [], profiles, {
        auditId: firstAuditId,
        assignedStaffProfileId: staffProfileId,
        changedByUserId: 'admin-fixture',
        reason: 'assignment validation test',
        occurredAt: timestamp,
      });

    expectDomainError(
      () => assign([profile(), profile({ displayName: 'Duplicate' })]),
      'AMBIGUOUS_STAFF_PROFILE',
    );
    expectDomainError(() => assign([profile({ displayName: ' ' })]), 'INVALID_STAFF_PROFILE');
  });

  test('rejects discontinuous assignment history and decreasing timestamps', () => {
    const line = pendingLine();
    const first = recordWhatsAppLineAssignment(line, [], [profile()], {
      auditId: firstAuditId,
      assignedStaffProfileId: staffProfileId,
      changedByUserId: 'admin-fixture',
      reason: 'first assignment',
      occurredAt: timestamp,
    });
    const brokenChain: LineAssignmentEvent = {
      ...first.assignmentHistory[0],
      auditId: secondAuditId,
      previousStaffProfileId: otherStaffProfileId,
    };
    expectDomainError(
      () =>
        recordWhatsAppLineAssignment(line, [brokenChain], [profile()], {
          auditId: thirdAuditId,
          assignedStaffProfileId: null,
          changedByUserId: 'admin-fixture',
          reason: 'broken chain',
          occurredAt: laterTimestamp,
        }),
      'ASSIGNMENT_HISTORY_DISCONTINUOUS',
    );
    expectDomainError(
      () =>
        recordWhatsAppLineAssignment(line, first.assignmentHistory, [profile()], {
          auditId: secondAuditId,
          assignedStaffProfileId: null,
          changedByUserId: 'admin-fixture',
          reason: 'timestamp decrease',
          occurredAt: '2026-10-11T23:59:59.000Z',
        }),
      'ASSIGNMENT_TIMESTAMP_DECREASED',
    );
    expect(
      recordWhatsAppLineAssignment(line, first.assignmentHistory, [profile()], {
        auditId: secondAuditId,
        assignedStaffProfileId: null,
        changedByUserId: 'admin-fixture',
        reason: 'nondecreasing timestamp',
        occurredAt: timestamp,
      }).assignmentHistory,
    ).toHaveLength(2);
  });
});
