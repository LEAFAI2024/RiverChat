export type PrivateEmailSendInstructionFailureReason =
  | 'invocation_or_user_mismatch'
  | 'execution_scope_malformed'
  | 'execution_scope_invalid'
  | 'action_turn_missing'
  | 'action_turn_invalid'
  | 'action_turn_identity_mismatch'
  | 'action_turn_persistence_failed'
  | 'generation_mismatch'
  | 'approval_resume_mismatch'
  | 'owned_instruction_readback_failed';

export class PrivateEmailSendInstructionInvalidError extends Error {
  constructor(readonly reason: PrivateEmailSendInstructionFailureReason) {
    super('EMAIL_SEND_INSTRUCTION_INVALID');
  }
}
