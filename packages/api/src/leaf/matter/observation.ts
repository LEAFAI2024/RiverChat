import { z } from 'zod';

export const MATTER_OBSERVATION_OPEN = '[[LEAF_MATTER_OBSERVATION:';
export const MATTER_OBSERVATION_CLOSE = '[[/LEAF_MATTER_OBSERVATION]]';
const MATTER_TEXT_ANNOTATION_OPEN = 'Matter: intent=';
export const MAX_MATTER_OBSERVATIONS_PER_TURN = 10;

type NoIntentObservation = { kind: 'no_intent'; metaScore: 1; importanceScore: 1 };
type IntentObservation = {
  kind: 'intent';
  title: string;
  intentSummary: string;
  metaScore: number;
  importanceScore: number;
  boundary: 'continue' | 'topic_change' | 'complete';
};
type ParsedIntentObservation = Omit<IntentObservation, 'kind'> & { kind?: 'intent' };

const noIntentSchema: z.ZodType<NoIntentObservation> = z
  .object({
    kind: z.literal('no_intent'),
    metaScore: z.literal(1),
    importanceScore: z.literal(1),
  })
  .strict();
const intentSchema: z.ZodType<ParsedIntentObservation> = z
  .object({
    kind: z.literal('intent').optional(),
    title: z.string().trim().min(1).max(255),
    intentSummary: z.string().trim().min(1).max(160),
    metaScore: z.number().int().min(1).max(5),
    importanceScore: z.number().int().min(1).max(5),
    boundary: z.enum(['continue', 'topic_change', 'complete']),
  })
  .strict();

export type MatterObservation = NoIntentObservation | IntentObservation;

export function parseMatterObservation(value: unknown): MatterObservation | null {
  const parsed = z.union([noIntentSchema, intentSchema]).safeParse(value);
  if (!parsed.success) return null;
  if (parsed.data.kind === 'no_intent') return parsed.data;
  if (
    !/^[\x20-\x7e]+$/u.test(parsed.data.title) ||
    !/^[\x20-\x7e]+$/u.test(parsed.data.intentSummary) ||
    parsed.data.intentSummary.split(/\s+/u).length > 20
  )
    return null;
  const observation: IntentObservation = {
    kind: 'intent',
    title: parsed.data.title,
    intentSummary: parsed.data.intentSummary,
    metaScore: parsed.data.metaScore,
    importanceScore: parsed.data.importanceScore,
    boundary: parsed.data.boundary,
  };
  return observation;
}

export interface MatterObservationStreamFilter {
  push(text: string): { text: string; observations: MatterObservation[] };
  flush(): string;
}

export function stripMatterObservation(text: string): {
  text: string;
  observations: MatterObservation[];
  observation?: MatterObservation;
} {
  const filter = createMatterObservationStreamFilter();
  const result = filter.push(text);
  const tail = filter.flush();
  return {
    text: `${result.text}${tail}`,
    observations: result.observations,
    ...(result.observations[0] ? { observation: result.observations[0] } : {}),
  };
}

export function stripMatterObservationMessage<T extends { text?: unknown; content?: unknown }>(
  message: T,
): { message: T; observations: MatterObservation[]; observation?: MatterObservation } {
  const next = { ...message };
  const observations: MatterObservation[] = [];
  const strip = (text: string) => {
    const result = stripMatterObservation(text);
    for (const observation of result.observations) {
      if (
        !observations.some((existing) => JSON.stringify(existing) === JSON.stringify(observation))
      )
        observations.push(observation);
    }
    return result.text;
  };
  if (typeof next.text === 'string') next.text = strip(next.text);
  if (Array.isArray(next.content)) {
    next.content = next.content.map((part) => {
      if (typeof part === 'string') return strip(part);
      if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
        return { ...part, text: strip(part.text) };
      }
      return part;
    });
  }
  return {
    message: next,
    observations,
    ...(observations[0] ? { observation: observations[0] } : {}),
  };
}

export function createMatterObservationStreamFilter(): MatterObservationStreamFilter {
  let pending = '';
  let inside = false;
  let discarding = false;
  let insideTextAnnotation = false;
  let observationCount = 0;

  return {
    push(text): { text: string; observations: MatterObservation[] } {
      const observations: MatterObservation[] = [];
      let visible = '';
      let remaining = text;
      if (insideTextAnnotation) {
        const newlineAt = remaining.indexOf('\n');
        if (newlineAt < 0) return { text: '', observations };
        insideTextAnnotation = false;
        pending = '';
        remaining = remaining.slice(newlineAt + 1);
      }
      if (!inside && !discarding) {
        remaining = pending + remaining;
        pending = '';
      }

      while (remaining.length > 0) {
        if (inside || discarding) {
          const combined = pending + remaining;
          const closeAt = combined.indexOf(MATTER_OBSERVATION_CLOSE);
          if (closeAt < 0) {
            pending = combined;
            remaining = '';
            if (pending.length > 2048) {
              pending = '';
              discarding = true;
              inside = false;
            }
            break;
          }
          if (inside && observationCount < MAX_MATTER_OBSERVATIONS_PER_TURN) {
            const raw = combined.slice(0, closeAt);
            try {
              const observation = parseMatterObservation(
                raw.length <= 2048 ? JSON.parse(raw) : null,
              );
              if (observation) observations.push(observation);
            } catch {
              // Malformed private annotations are removed from the user-visible answer.
            }
          }
          observationCount += 1;
          pending = '';
          inside = false;
          discarding = false;
          remaining = combined.slice(closeAt + MATTER_OBSERVATION_CLOSE.length);
          continue;
        }

        const markerAt = remaining.indexOf(MATTER_OBSERVATION_OPEN);
        const textAnnotationAt = remaining.indexOf(MATTER_TEXT_ANNOTATION_OPEN);
        const markerFirst = markerAt >= 0 && (textAnnotationAt < 0 || markerAt < textAnnotationAt);
        if (textAnnotationAt >= 0 && !markerFirst) {
          visible += remaining.slice(0, textAnnotationAt);
          const afterPrefix = remaining.slice(
            textAnnotationAt + MATTER_TEXT_ANNOTATION_OPEN.length,
          );
          const newlineAt = afterPrefix.indexOf('\n');
          if (newlineAt < 0) {
            insideTextAnnotation = true;
            pending = '';
            remaining = '';
            break;
          }
          remaining = afterPrefix.slice(newlineAt + 1);
          continue;
        }
        if (markerAt >= 0) {
          visible += remaining.slice(0, markerAt);
          remaining = remaining.slice(markerAt + MATTER_OBSERVATION_OPEN.length);
          pending = '';
          inside = true;
          continue;
        }

        let retained = 0;
        const max = Math.min(remaining.length, MATTER_OBSERVATION_OPEN.length - 1);
        for (let size = max; size > 0; size -= 1) {
          const suffix = remaining.slice(-size);
          if (
            MATTER_OBSERVATION_OPEN.startsWith(suffix) ||
            MATTER_TEXT_ANNOTATION_OPEN.startsWith(suffix)
          ) {
            retained = size;
            break;
          }
        }
        visible += remaining.slice(0, remaining.length - retained);
        pending = remaining.slice(remaining.length - retained);
        remaining = '';
      }

      return { text: visible, observations };
    },
    flush() {
      if (insideTextAnnotation) {
        insideTextAnnotation = false;
        pending = '';
        return '';
      }
      if (inside || discarding) {
        pending = '';
        inside = false;
        discarding = false;
        return '';
      }
      let retained = 0;
      const max = Math.min(pending.length, MATTER_OBSERVATION_OPEN.length - 1);
      for (let size = max; size > 0; size -= 1) {
        const suffix = pending.slice(-size);
        if (
          MATTER_OBSERVATION_OPEN.startsWith(suffix) ||
          MATTER_TEXT_ANNOTATION_OPEN.startsWith(suffix)
        ) {
          retained = size;
          break;
        }
      }
      const visible = pending.slice(0, pending.length - retained);
      pending = '';
      return visible;
    },
  };
}
