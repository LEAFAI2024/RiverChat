import { createMetadataAggregator } from '@librechat/agents';

/** Preserve the actual LangChain model callback identity alongside usage. */
export function createAttributedMetadataAggregator(): ReturnType<typeof createMetadataAggregator> {
  const aggregator = createMetadataAggregator();
  const handleLLMEnd: typeof aggregator.handleLLMEnd = (output, runId, parentRunId, tags) => {
    const start = aggregator.collected.length;
    aggregator.handleLLMEnd(output, runId, parentRunId, tags);
    for (let index = start; index < aggregator.collected.length; index++) {
      const { runId: _metadataRunId, seq: _metadataSeq, ...metadata } = aggregator.collected[index];
      aggregator.collected[index] = {
        ...metadata,
        ...(typeof runId === 'string' &&
        runId.length > 0 &&
        runId.length <= 256 &&
        runId.trim() === runId
          ? { runId, seq: index - start }
          : {}),
      };
    }
  };
  return { collected: aggregator.collected, handleLLMEnd };
}
