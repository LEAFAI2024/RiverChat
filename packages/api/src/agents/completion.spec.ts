import { resolveAgentCompletion } from './completion';

it.each([
  [{ response: {} }, false, false, 'success', undefined],
  [{ response: { error: true } }, true, false, 'error', 'Scheduled run failed'],
  [
    { response: { content: [{ type: 'error', error: 'private payload' }] } },
    true,
    false,
    'error',
    'Scheduled run failed',
  ],
  [{ response: { content: [{ type: 'text' }] } }, false, false, 'success', undefined],
  [
    {
      response: {
        content: [{ type: 'tool_call', tool_call: { output: 'failed' } }, { type: 'text' }],
      },
    },
    false,
    false,
    'success',
    undefined,
  ],
  [
    { response: { error: true }, aborted: true, preemptIncomplete: true },
    true,
    true,
    'interrupted',
    'Scheduled run was stopped',
  ],
  [
    { response: { error: true }, preemptIncomplete: true, stepLimitReached: true },
    true,
    true,
    'interrupted',
    'Scheduled run was interrupted before completion',
  ],
  [
    { response: {}, stepLimitReached: true },
    false,
    true,
    'interrupted',
    'Scheduled run reached its tool call limit before completion',
  ],
] as const)('classifies completion %j', (input, error, unfinished, status, message) => {
  const result = resolveAgentCompletion(input);
  expect(result).toEqual({
    error,
    unfinished,
    schedule: { status, ...(message ? { error: message } : {}) },
  });
  expect(JSON.stringify(result)).not.toContain('private payload');
});
