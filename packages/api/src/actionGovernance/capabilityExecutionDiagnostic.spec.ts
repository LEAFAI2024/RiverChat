import {
  createCapabilityExecutionDiagnosticReporter,
  type CapabilityExecutionDiagnosticRecord,
} from './capabilityExecutionDiagnostic';

describe('request-scoped capability execution diagnostics', () => {
  it('adds a stable request correlation ID and monotonic sequence to safe events only', () => {
    const records: CapabilityExecutionDiagnosticRecord[] = [];
    const report = createCapabilityExecutionDiagnosticReporter((record) => records.push(record));

    report({ stage: 'pilot_gate', outcome: 'denied', reason: 'tenant_mismatch' });
    report({ stage: 'native_publication_authority', outcome: 'allowed' });

    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      kind: 'capability-execution-diagnostic',
      sequence: 1,
      stage: 'pilot_gate',
      outcome: 'denied',
      reason: 'tenant_mismatch',
    });
    expect(records[1]).toMatchObject({
      kind: 'capability-execution-diagnostic',
      sequence: 2,
      stage: 'native_publication_authority',
      outcome: 'allowed',
    });
    expect(records[0].correlationId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(records[1].correlationId).toBe(records[0].correlationId);
    expect(Object.keys(records[0]).sort()).toEqual(
      ['correlationId', 'kind', 'outcome', 'reason', 'sequence', 'stage'].sort(),
    );
  });
});
