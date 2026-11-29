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
  transform(data: StreamDelta, metadata?: unknown, channel?: 'step' | 'message'): StreamDelta;
  finish(stepId: unknown, runId?: unknown): StreamDelta | undefined;
}

export function createMatterObservationStreamAdapter(options: {
  messageCreationType: string;
  commentaryPhase: string;
  textType: string;
  isPrimaryAgent(metadata: unknown): boolean;
  sink?: (observation: unknown) => void;
}): MatterObservationStreamAdapter {
  const filters = new Map<string, MatterObservationStreamFilter>();
  const stepRunIds = new Map<string, string>();
  const activeSteps = new Set<string>();
  const primaryRuns = new Set<string>();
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
      const filter = createMatterObservationStreamFilter();
      filters.set(data.id, filter);
      activeSteps.add(data.id);
      const runId = getRunId(metadata);
      if (runId) {
        stepRunIds.set(data.id, runId);
        filters.set(runId, filter);
        primaryRuns.add(runId);
      }
    },
    transform(data, metadata, channel = 'step') {
      const runId = getRunId(metadata);
      let filter = filters.get(data?.id as string) ?? (runId ? filters.get(runId) : undefined);
      let fromActiveStep = filter != null;
      if (!filter && enabled && channel === 'message' && activeSteps.size === 1) {
        const [stepId] = activeSteps;
        filter = filters.get(stepId);
        fromActiveStep = true;
      }
      if (!filter && enabled && channel === 'message' && (runId || typeof data?.id === 'string')) {
        const key = runId ?? (data.id as string);
        filter = createMatterObservationStreamFilter();
        filters.set(key, filter);
      }
      if (!filter || !data?.delta) return data;
      const captureObservation =
        channel === 'step'
          ? fromActiveStep
          : options.isPrimaryAgent(metadata) ||
            fromActiveStep ||
            (runId != null && primaryRuns.has(runId));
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
          if (captureObservation)
            result.observations.forEach((observation) => options.sink?.(observation));
          if (result.text) filtered.push({ ...part, text: result.text });
        } else if (typeof part === 'string') {
          const result = filter.push(part);
          if (captureObservation)
            result.observations.forEach((observation) => options.sink?.(observation));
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
    finish(stepId, runIdValue) {
      const stepKey = typeof stepId === 'string' ? stepId : undefined;
      let runId = typeof runIdValue === 'string' && runIdValue.length > 0 ? runIdValue : undefined;
      if (!runId && stepKey) runId = stepRunIds.get(stepKey);
      const filter = stepKey
        ? (filters.get(stepKey) ?? (runId ? filters.get(runId) : undefined))
        : undefined;
      if (stepKey) {
        filters.delete(stepKey);
        stepRunIds.delete(stepKey);
        activeSteps.delete(stepKey);
      }
      if (runId) {
        filters.delete(runId);
        primaryRuns.delete(runId);
      }
      const text = filter?.flush() ?? '';
      if (!text || !stepKey) return undefined;
      return {
        id: stepKey,
        delta: {
          type: options.messageCreationType,
          content: { type: options.textType, text },
        },
      };
    },
  };

  function getRunId(metadata: unknown): string | undefined {
    if (typeof metadata !== 'object' || metadata === null || !('run_id' in metadata)) {
      return undefined;
    }
    const runId = metadata.run_id;
    return typeof runId === 'string' && runId.length > 0 ? runId : undefined;
  }
}
