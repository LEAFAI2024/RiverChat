import { randomUUID } from 'node:crypto';

export type CapabilityExecutionDiagnosticStage =
  | 'pilot_gate'
  | 'tool_selected'
  | 'registration_readback'
  | 'module_mount'
  | 'adapter_select'
  | 'native_publication_authority'
  | 'publication_authorization'
  | 'send_acl_enrollment';

export type CapabilityExecutionDiagnosticOutcome = 'allowed' | 'denied' | 'error';

export type CapabilityExecutionDiagnosticReason =
  | 'feature_disabled'
  | 'pilot_tenant_unconfigured'
  | 'tenant_mismatch'
  | 'tool_not_selected'
  | 'agent_ids_found'
  | 'agent_ids_none'
  | 'registration_missing'
  | 'registration_disabled'
  | 'descriptor_mismatch'
  | 'module_mount_failed'
  | 'adapter_unavailable'
  | 'identity_scope_invalid'
  | 'agent_set_invalid'
  | 'permission_check_failed'
  | 'send_feature_disabled'
  | 'runtime_not_ready'
  | 'native_user_unverified'
  | 'session_missing'
  | 'session_context_unavailable'
  | 'native_owner_mismatch'
  | 'authority_error'
  | 'owner_unavailable'
  | 'owner_mismatch'
  | 'scope_invalid'
  | 'descriptor_invalid'
  | 'registration_version_invalid';

export type CapabilityExecutionDiagnosticEvent = Readonly<{
  stage: CapabilityExecutionDiagnosticStage;
  outcome: CapabilityExecutionDiagnosticOutcome;
  reason?: CapabilityExecutionDiagnosticReason;
}>;

export type CapabilityExecutionDiagnosticReporter = (
  event: CapabilityExecutionDiagnosticEvent,
) => void;

export type CapabilityExecutionDiagnosticRecord = CapabilityExecutionDiagnosticEvent &
  Readonly<{
    kind: 'capability-execution-diagnostic';
    correlationId: string;
    sequence: number;
  }>;

/** Creates one request-scoped, content-free diagnostic sink. */
export function createCapabilityExecutionDiagnosticReporter(
  write: (record: CapabilityExecutionDiagnosticRecord) => void,
): CapabilityExecutionDiagnosticReporter {
  const correlationId = randomUUID();
  let sequence = 0;
  return (event) => {
    if (!event || typeof event !== 'object') return;
    write({
      kind: 'capability-execution-diagnostic',
      correlationId,
      sequence: ++sequence,
      stage: event.stage,
      outcome: event.outcome,
      ...(event.reason ? { reason: event.reason } : {}),
    });
  };
}
