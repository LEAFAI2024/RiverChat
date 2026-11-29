import {
  createMatterObservationStreamFilter,
  type MatterObservationStreamFilter,
} from './observation';

type StreamStep = {
  id?: unknown;
  stepDetails?: { type?: unknown; message_creation?: { phase?: unknown } };
};
type StreamDelta = {
  id?: unknown;
  delta?: { content?: unknown; [key: string]: unknown };
  [key: string]: unknown;
};

export interface MatterObservationStreamAdapter {
  begin(data: StreamStep, metadata: unknown): void;
  transform(data: StreamDelta): StreamDelta;
  finish(stepId: unknown): StreamDelta | undefined;
}

export function createMatterObservationStreamAdapter(options: {
  messageCreationType: string;
  commentaryPhase: string;
  textType: string;
  isPrimaryAgent(metadata: unknown): boolean;
  sink?: (observation: unknown) => void;
}): MatterObservationStreamAdapter {
  const filters = new Map<string, MatterObservationStreamFilter>();
  const enabled = typeof options.sink === 'function';

  return {
    begin(data, metadata) {
      if (
        !enabled ||
        data?.stepDetails?.type !== options.messageCreationType ||
        data.stepDetails.message_creation?.phase === options.commentaryPhase ||
        !options.isPrimaryAgent(metadata) ||
        typeof data.id !== 'string'
      )
        return;
      filters.set(data.id, createMatterObservationStreamFilter());
    },
    transform(data) {
      const filter = filters.get(data?.id as string);
      if (!filter || !data?.delta) return data;
      const content = data.delta.content;
      const parts = Array.isArray(content) ? content : [content];
      const filtered: unknown[] = [];
      for (const part of parts) {
        if (
          part &&
          typeof part === 'object' &&
          'type' in part &&
          part.type === options.textType &&
          'text' in part &&
          typeof part.text === 'string'
        ) {
          const result = filter.push(part.text);
          if (result.observation) options.sink?.(result.observation);
          if (result.text) filtered.push({ ...part, text: result.text });
        } else if (typeof part === 'string') {
          const result = filter.push(part);
          if (result.observation) options.sink?.(result.observation);
          if (result.text) filtered.push(result.text);
        } else if (part != null) {
          filtered.push(part);
        }
      }
      return {
        ...data,
        delta: { ...data.delta, content: Array.isArray(content) ? filtered : filtered[0] },
      };
    },
    finish(stepId) {
      if (typeof stepId !== 'string') return undefined;
      const filter = filters.get(stepId);
      if (!filter) return undefined;
      filters.delete(stepId);
      const text = filter.flush();
      if (!text) return undefined;
      return {
        id: stepId,
        delta: {
          type: options.messageCreationType,
          content: { type: options.textType, text },
        },
      };
    },
  };
}
