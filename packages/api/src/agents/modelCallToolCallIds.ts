import type { AIMessageChunk } from '@langchain/core/messages';
import type { UsageMetadata } from '../stream/interfaces/IJobStore';

const MAX_TOOL_CALL_ID_LENGTH = 256;

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function readToolCallIds(output: AIMessageChunk | undefined): string[] | undefined {
  const calls = output?.tool_calls;
  if (!Array.isArray(calls)) {
    return undefined;
  }

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const call of calls) {
    const id = call.id;
    if (
      typeof id !== 'string' ||
      id.length === 0 ||
      id.length > MAX_TOOL_CALL_ID_LENGTH ||
      id.trim() !== id ||
      hasControlCharacters(id) ||
      seen.has(id)
    ) {
      return undefined;
    }
    ids.push(id);
    seen.add(id);
  }

  return ids;
}

export function attachModelCallToolCallIds(
  usage: UsageMetadata,
  output: AIMessageChunk | undefined,
): UsageMetadata {
  const modelCallToolCallIds = readToolCallIds(output);
  return modelCallToolCallIds === undefined ? usage : { ...usage, modelCallToolCallIds };
}
