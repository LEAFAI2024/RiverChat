import { createWhatsAppCompanyLineAnalysisWorkItem } from './analysis';
import type { IdentifiedWhatsAppCompanyLine } from './types';

const line: IdentifiedWhatsAppCompanyLine = {
  tenantId: 'tenant-a',
  lineId: '00000000-0000-4000-8000-000000000010',
  identityGeneration: 2,
  lifecycle: 'disconnected',
  phoneIdentity: {
    e164PhoneNumber: '+60123456789',
    evidence: {
      verificationStatus: 'verified',
      tenantId: 'tenant-a',
      lineId: '00000000-0000-4000-8000-000000000010',
      identityGeneration: 2,
      providerAccountReference: 'provider-account-a',
      observedPhoneNumber: '+60123456789',
      observedAt: '2026-10-11T10:00:00.000Z',
      sourceKind: 'provider_auth_status',
      sourceReference: 'session-observation-1',
      verifiedAt: '2026-10-11T10:01:00.000Z',
      verifiedByUserId: 'admin-1',
      verificationReference: 'approval-1',
    },
  },
};

const input = {
  line,
  pipelineId: 'company-analysis-v1',
  sourceKind: 'message' as const,
  sourceId: 'message-1',
  sourceRevision: 'revision-1',
  operation: 'upsert' as const,
  sourceObservedAt: '2026-10-11T10:02:00.000Z',
};

describe('company-line analysis work metadata', () => {
  it('creates stable idempotency identity using line generation and source revision', () => {
    const first = createWhatsAppCompanyLineAnalysisWorkItem(input);
    expect(createWhatsAppCompanyLineAnalysisWorkItem(input)).toEqual(first);
    expect(first).toMatchObject({
      tenantId: line.tenantId,
      lineId: line.lineId,
      identityGeneration: line.identityGeneration,
      sourceId: 'message-1',
    });
    expect(first.workItemId).toMatch(/^[a-f\d]{64}$/);
  });

  it('does not require a connected receiver or a staff assignment', () => {
    expect(() => createWhatsAppCompanyLineAnalysisWorkItem(input)).not.toThrow();
  });

  it('uses distinct work identities for edits, source removals, and identity generations', () => {
    const original = createWhatsAppCompanyLineAnalysisWorkItem(input);
    const edited = createWhatsAppCompanyLineAnalysisWorkItem({
      ...input,
      sourceRevision: 'revision-2',
    });
    const removed = createWhatsAppCompanyLineAnalysisWorkItem({
      ...input,
      operation: 'remove',
    });
    const nextGeneration = createWhatsAppCompanyLineAnalysisWorkItem({
      ...input,
      line: {
        ...line,
        identityGeneration: 3,
        phoneIdentity: {
          ...line.phoneIdentity,
          evidence: { ...line.phoneIdentity.evidence, identityGeneration: 3 },
        },
      },
    });
    expect(
      new Set([
        original.workItemId,
        edited.workItemId,
        removed.workItemId,
        nextGeneration.workItemId,
      ]).size,
    ).toBe(4);
  });

  it.each([
    { ...input, pipelineId: '' },
    { ...input, sourceId: 'unsafe\nsource' },
    { ...input, sourceRevision: '' },
    { ...input, sourceKind: 'contact' },
    { ...input, operation: 'merge' },
    { ...input, sourceObservedAt: 'not-a-timestamp' },
  ])('rejects malformed analysis source metadata', (candidate) => {
    expect(() => createWhatsAppCompanyLineAnalysisWorkItem(candidate as typeof input)).toThrow(
      'ANALYSIS_WORK_INVALID',
    );
  });

  it('rejects pending or mismatched line identity evidence', () => {
    expect(() =>
      createWhatsAppCompanyLineAnalysisWorkItem({
        ...input,
        line: { ...line, lifecycle: 'pending_verification' } as never,
      }),
    ).toThrow('LINE_IDENTITY_NOT_VERIFIED');
    expect(() =>
      createWhatsAppCompanyLineAnalysisWorkItem({
        ...input,
        line: {
          ...line,
          phoneIdentity: {
            ...line.phoneIdentity,
            evidence: { ...line.phoneIdentity.evidence, tenantId: 'tenant-b' },
          },
        },
      }),
    ).toThrow('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
  });
});
