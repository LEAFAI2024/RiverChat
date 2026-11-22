import { AIMessage } from '@librechat/agents/langchain/messages';
import type { ChatGeneration } from '@langchain/core/outputs';
import { createAttributedMetadataAggregator } from './modelUsageMetadata';

function result(): Parameters<
  ReturnType<typeof createAttributedMetadataAggregator>['handleLLMEnd']
>[0] {
  const generation: ChatGeneration = {
    text: 'fixture response',
    message: new AIMessage({
      content: 'fixture response',
      response_metadata: {
        usage: { prompt_tokens: 4, completion_tokens: 2 },
        runId: 'untrusted-metadata',
        seq: 99,
      },
    }),
  };
  return {
    generations: [[generation]],
  };
}

it('keeps the model callback identity and ignores provider-supplied identity fields', () => {
  const collector = createAttributedMetadataAggregator();

  collector.handleLLMEnd(result(), 'actual-model-call');

  expect(collector.collected[0]).toMatchObject({
    runId: 'actual-model-call',
    seq: 0,
  });
  expect(collector.collected[0].runId).not.toBe('untrusted-metadata');
});

it('leaves identity unset when the callback has no valid run id', () => {
  const collector = createAttributedMetadataAggregator();

  collector.handleLLMEnd(result(), '');

  expect(collector.collected[0]).not.toHaveProperty('runId');
  expect(collector.collected[0]).not.toHaveProperty('seq');
});
