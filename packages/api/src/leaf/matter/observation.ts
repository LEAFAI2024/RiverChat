import { z } from 'zod';

export const MATTER_OBSERVATION_OPEN = '[[LEAF_MATTER_OBSERVATION:';
export const MATTER_OBSERVATION_CLOSE = '[[/LEAF_MATTER_OBSERVATION]]';

type NoIntentObservation = { kind: 'no_intent'; score: 1 };
type IntentObservation = {
  kind: 'intent';
  title: string;
  intentSummary: string;
  score: number;
  boundary: 'continue' | 'topic_change' | 'complete';
};

const noIntentSchema: z.ZodType<NoIntentObservation> = z
  .object({ kind: z.literal('no_intent'), score: z.literal(1) })
  .strict();
const intentSchema: z.ZodType<IntentObservation> = z
  .object({
    kind: z.literal('intent'),
    title: z.string().trim().min(1).max(255),
    intentSummary: z.string().trim().min(1).max(160),
    score: z.number().int().min(1).max(5),
    boundary: z.enum(['continue', 'topic_change', 'complete']),
  })
  .strict();

export type MatterObservation = NoIntentObservation | IntentObservation;

export function parseMatterObservation(value: unknown): MatterObservation | null {
  const parsed = z.discriminatedUnion('kind', [noIntentSchema, intentSchema]).safeParse(value);
  if (!parsed.success) return null;
  if (parsed.data.kind === 'no_intent') return parsed.data;
  if (
    !/^[\x20-\x7e]+$/u.test(parsed.data.title) ||
    !/^[\x20-\x7e]+$/u.test(parsed.data.intentSummary) ||
    parsed.data.intentSummary.split(/\s+/u).length > 20
  )
    return null;
  return parsed.data;
}

export interface MatterObservationStreamFilter {
  push(text: string): { text: string; observation?: MatterObservation };
  flush(): string;
}

export function stripMatterObservation(text: string): {
  text: string;
  observation?: MatterObservation;
} {
  const filter = createMatterObservationStreamFilter();
  const result = filter.push(text);
  const tail = filter.flush();
  return {
    text: `${result.text}${tail}`,
    ...(result.observation ? { observation: result.observation } : {}),
  };
}

export function stripMatterObservationMessage<T extends { text?: unknown; content?: unknown }>(
  message: T,
): { message: T; observation?: MatterObservation } {
  const next = { ...message };
  let observation: MatterObservation | undefined;
  const strip = (text: string) => {
    const result = stripMatterObservation(text);
    observation ??= result.observation;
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
  return { message: next, ...(observation ? { observation } : {}) };
}

export function createMatterObservationStreamFilter(): MatterObservationStreamFilter {
  let pending = '';
  let inside = false;
  let observationSeen = false;

  return {
    push(text) {
      if (inside) {
        pending += text;
        const closeAt = pending.indexOf(MATTER_OBSERVATION_CLOSE);
        if (closeAt < 0) {
          if (pending.length > 2048) {
            pending = '';
            observationSeen = true;
          }
          return { text: '' };
        }
        const raw = pending.slice(0, closeAt);
        const trailing = pending.slice(closeAt + MATTER_OBSERVATION_CLOSE.length);
        pending = '';
        inside = false;
        const mayCapture = !observationSeen;
        observationSeen = true;
        let observation: MatterObservation | null = null;
        if (mayCapture && raw.length <= 2048) {
          try {
            observation = parseMatterObservation(JSON.parse(raw));
          } catch {
            observation = null;
          }
        }
        return { text: trailing, ...(observation ? { observation } : {}) };
      }

      pending += text;
      const markerAt = pending.indexOf(MATTER_OBSERVATION_OPEN);
      if (markerAt >= 0) {
        const visible = pending.slice(0, markerAt);
        pending = pending.slice(markerAt + MATTER_OBSERVATION_OPEN.length);
        inside = true;
        const closeAt = pending.indexOf(MATTER_OBSERVATION_CLOSE);
        if (closeAt < 0) return { text: visible };
        const raw = pending.slice(0, closeAt);
        const trailing = pending.slice(closeAt + MATTER_OBSERVATION_CLOSE.length);
        pending = '';
        inside = false;
        const mayCapture = !observationSeen;
        observationSeen = true;
        let observation: MatterObservation | null = null;
        if (mayCapture && raw.length <= 2048) {
          try {
            observation = parseMatterObservation(JSON.parse(raw));
          } catch {
            observation = null;
          }
        }
        return { text: visible + trailing, ...(observation ? { observation } : {}) };
      }

      let retained = 0;
      const max = Math.min(pending.length, MATTER_OBSERVATION_OPEN.length - 1);
      for (let size = max; size > 0; size -= 1) {
        if (MATTER_OBSERVATION_OPEN.startsWith(pending.slice(-size))) {
          retained = size;
          break;
        }
      }
      const visible = pending.slice(0, pending.length - retained);
      pending = pending.slice(pending.length - retained);
      return { text: visible };
    },
    flush() {
      if (inside) {
        pending = '';
        inside = false;
        observationSeen = true;
        return '';
      }
      let retained = 0;
      const max = Math.min(pending.length, MATTER_OBSERVATION_OPEN.length - 1);
      for (let size = max; size > 0; size -= 1) {
        if (MATTER_OBSERVATION_OPEN.startsWith(pending.slice(-size))) {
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
