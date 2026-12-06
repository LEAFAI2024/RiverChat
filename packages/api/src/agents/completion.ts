import { ContentTypes } from 'librechat-data-provider';

type CompletionInput = {
  response: { error?: boolean; content?: readonly ({ type?: string } | null | undefined)[] };
  aborted?: boolean;
  preemptIncomplete?: boolean;
  stepLimitReached?: boolean;
};

type ScheduleCompletion = {
  status: 'success' | 'error' | 'interrupted';
  error?: string;
};

/** Classify terminal state without copying provider or tool error payloads. */
export function resolveAgentCompletion(input: CompletionInput): {
  error: boolean;
  unfinished: boolean;
  schedule: ScheduleCompletion;
} {
  const error =
    input.response.error === true ||
    input.response.content?.some((part) => part?.type === ContentTypes.ERROR) === true;
  let schedule: ScheduleCompletion = { status: 'success' };
  if (input.aborted) {
    schedule = { status: 'interrupted', error: 'Scheduled run was stopped' };
  } else if (input.preemptIncomplete) {
    schedule = { status: 'interrupted', error: 'Scheduled run was interrupted before completion' };
  } else if (input.stepLimitReached) {
    schedule = {
      status: 'interrupted',
      error: 'Scheduled run reached its tool call limit before completion',
    };
  } else if (error) {
    schedule = { status: 'error', error: 'Scheduled run failed' };
  }
  return {
    error,
    unfinished: Boolean(input.aborted || input.preemptIncomplete || input.stepLimitReached),
    schedule,
  };
}
