export type WhatsAppCapabilityDiagnosticStage =
  | 'native_publication_authority'
  | 'publication_authorization'
  | 'send_acl_enrollment';

export type WhatsAppCapabilityDiagnosticOutcome = 'allowed' | 'denied' | 'error';

export type WhatsAppCapabilityDiagnosticReason =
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

export interface WhatsAppCapabilityDiagnostic {
  stage: WhatsAppCapabilityDiagnosticStage;
  outcome: WhatsAppCapabilityDiagnosticOutcome;
  reason?: WhatsAppCapabilityDiagnosticReason;
}

export type WhatsAppCapabilityDiagnosticReporter = (
  event: Readonly<WhatsAppCapabilityDiagnostic>,
) => void;
