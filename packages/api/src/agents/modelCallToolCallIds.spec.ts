import { AIMessageChunk } from '@langchain/core/messages';
import { attachModelCallToolCallIds } from './modelCallToolCallIds';

describe('attachModelCallToolCallIds', () => {
  const usage = { input_tokens: 12, output_tokens: 3 };

  it('attaches the IDs declared by the same model response in order', () => {
    const output = new AIMessageChunk({
      content: '',
      tool_calls: [
        { id: 'call-a', name: 'search', args: {} },
        { id: 'call-b', name: 'read', args: {} },
      ],
    });

    expect(attachModelCallToolCallIds(usage, output)).toEqual({
      ...usage,
      modelCallToolCallIds: ['call-a', 'call-b'],
    });
  });

  it('records a known model response with no tool calls as an empty list', () => {
    const output = new AIMessageChunk({ content: 'answer' });

    expect(attachModelCallToolCallIds(usage, output)).toEqual({
      ...usage,
      modelCallToolCallIds: [],
    });
  });

  it('leaves the relation absent when any call ID is invalid or duplicated', () => {
    const missingId = new AIMessageChunk({
      content: '',
      tool_calls: [{ name: 'search', args: {} }],
    });
    const malformedId = new AIMessageChunk({
      content: '',
      tool_calls: [{ id: ' call-a', name: 'search', args: {} }],
    });
    const oversizedId = new AIMessageChunk({
      content: '',
      tool_calls: [{ id: 'a'.repeat(257), name: 'search', args: {} }],
    });
    const duplicateIds = new AIMessageChunk({
      content: '',
      tool_calls: [
        { id: 'call-a', name: 'search', args: {} },
        { id: 'call-a', name: 'read', args: {} },
      ],
    });

    expect(attachModelCallToolCallIds(usage, missingId)).toBe(usage);
    expect(attachModelCallToolCallIds(usage, malformedId)).toBe(usage);
    expect(attachModelCallToolCallIds(usage, oversizedId)).toBe(usage);
    expect(attachModelCallToolCallIds(usage, duplicateIds)).toBe(usage);
  });

  it('leaves the relation absent when the output is unavailable', () => {
    expect(attachModelCallToolCallIds(usage, undefined)).toBe(usage);
  });
});
