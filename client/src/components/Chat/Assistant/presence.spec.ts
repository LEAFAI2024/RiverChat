import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { getAssistantStatus, hasActiveToolCall } from './presence';

describe('assistant presence', () => {
  it('shows idle until the user focuses or drafts a message', () => {
    expect(getAssistantStatus({ isComposerFocused: false, isSubmitting: false })).toBe('idle');
    expect(getAssistantStatus({ isComposerFocused: true, isSubmitting: false })).toBe('ready');
    expect(
      getAssistantStatus({ draft: '  Hello ', isComposerFocused: false, isSubmitting: false }),
    ).toBe('ready');
  });

  it('distinguishes normal work from an in-flight tool call', () => {
    expect(getAssistantStatus({ isComposerFocused: false, isSubmitting: true })).toBe('working');

    const toolMessage = {
      isCreatedByUser: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            type: 'function',
            function: { output: null },
            runStepStatus: undefined,
          },
        },
      ],
    } as TMessage;

    expect(hasActiveToolCall(toolMessage)).toBe(true);
    expect(
      getAssistantStatus({
        isComposerFocused: false,
        isSubmitting: true,
        latestMessage: toolMessage,
      }),
    ).toBe('tools');
  });

  it('ignores settled or non-assistant tool calls', () => {
    const settledToolMessage = {
      isCreatedByUser: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            type: 'function',
            function: { output: 'done' },
            runStepStatus: 'completed',
          },
        },
      ],
    } as TMessage;
    const userMessage = {
      isCreatedByUser: true,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: { type: 'function', function: { output: null } },
        },
      ],
    } as TMessage;

    expect(hasActiveToolCall(settledToolMessage)).toBe(false);
    expect(hasActiveToolCall(userMessage)).toBe(false);
    const activeToolMessage = {
      isCreatedByUser: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: { type: 'function', function: { output: null } },
        },
      ],
    } as TMessage;

    expect(hasActiveToolCall(activeToolMessage)).toBe(true);
    expect(hasActiveToolCall(userMessage)).toBe(false);
  });

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'treats a %s tool step with empty output as settled',
    (runStepStatus) => {
      const terminalToolMessage = {
        isCreatedByUser: false,
        content: [
          {
            type: ContentTypes.TOOL_CALL,
            tool_call: {
              type: 'function',
              function: { output: '' },
              runStepStatus,
            },
          },
        ],
      } as TMessage;

      expect(hasActiveToolCall(terminalToolMessage)).toBe(false);
    },
  );

  it('does not show tool activity after submission ends or for whitespace-only drafts', () => {
    const activeToolMessage = {
      isCreatedByUser: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: { type: 'function', function: { output: null } },
        },
      ],
    } as TMessage;

    expect(
      getAssistantStatus({
        draft: '  \n ',
        isComposerFocused: false,
        isSubmitting: false,
        latestMessage: activeToolMessage,
      }),
    ).toBe('idle');
  });
});
