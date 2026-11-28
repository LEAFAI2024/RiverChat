export const agentStartupMilestones = [
  'request_admitted',
  'job_created',
  'ack_sent',
  'conversation_resolved',
  'code_environment_decision_ready',
  'initialization_prerequisites_ready',
  'primary_agent_initialized',
  'connected_agents_discovered',
  'metadata_persisted',
  'client_initialized',
  'history_loaded',
  'messages_built',
  'run_input_prepared',
  'run_created',
  'stream_processing_started',
  'activity_labels_ready',
  'context_meta_ready',
  'invocation_messages_prepared',
  'process_stream_entered',
  'model_started',
  'first_model_stream_event',
  'request_message_queued',
  'first_response_event_queued',
  'first_content_delta_queued',
] as const;

export const agentStartupResults = [
  'content_queued',
  'completed_without_delta',
  'deduplicated',
  'rejected',
  'paused',
  'replaced',
  'aborted',
  'error',
] as const;

export const agentStartupTerminalCauses = [
  'unknown',
  'request_closed_before_acceptance',
  'generation_abort_signal',
  'abort_error_unclassified',
  'generation_replaced',
  'manager_reconfigured',
  'manager_shutdown',
  'terminal_status_aborted',
] as const;

export type AgentStartupMilestone = (typeof agentStartupMilestones)[number];
export type AgentStartupResult = (typeof agentStartupResults)[number];
export type AgentStartupTerminalCause = (typeof agentStartupTerminalCauses)[number];
