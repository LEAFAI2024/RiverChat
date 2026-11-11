import { replaceSpecialVars } from 'librechat-data-provider';

/** A server-owned time snapshot. A supplied zone is a display preference, not a clock. */
export function turnTimeContext(turnStartedAt: number, timezone: unknown): string {
  const instant = new Date(turnStartedAt);
  if (!Number.isFinite(instant.getTime())) throw new RangeError('Invalid turn start time');
  const utc = instant.toISOString();
  let zone: string | undefined;
  if (typeof timezone === 'string' && timezone.length <= 128 && !/^[+-]/.test(timezone)) {
    try {
      zone = new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
    } catch {
      zone = undefined;
    }
  }
  if (!zone) {
    return `Server turn start: ${utc}. User timezone: unknown; the user's local date and time cannot be determined.`;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  return `Server turn start: ${utc}. User timezone: ${zone}; local time: ${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')} ${part('timeZoneName')}.`;
}

/** Capture a server clock once for all model-bound context in this request. */
export function captureServerTurnStart(request: { turnStartedAt?: number }): number {
  request.turnStartedAt ??= Date.now();
  return request.turnStartedAt;
}

export function legacyAssistantInstructions(options: {
  turnStartedAt?: number;
  timezone: unknown;
  promptPrefix?: string;
  artifactsPrompt?: string;
}): string {
  const turnStartedAt = options.turnStartedAt ?? Date.now();
  const promptPrefix =
    typeof options.promptPrefix === 'string'
      ? replaceSpecialVars({
          text: options.promptPrefix,
          now: turnStartedAt,
          timezone: typeof options.timezone === 'string' ? options.timezone : undefined,
          requireTimezone: true,
        })
      : undefined;
  return [
    turnTimeContext(turnStartedAt, options.timezone),
    promptPrefix,
    typeof options.artifactsPrompt === 'string' ? options.artifactsPrompt : undefined,
  ]
    .filter(Boolean)
    .join('\n');
}

const start = '[server-turn-time]';
const end = '[/server-turn-time]';
const previousTimes = new WeakMap<object, string>();
const temporalInstructions = new WeakMap<
  object,
  { index: number; value: string; template: string }
>();

function removeKnownBlock(text: string, block: string): string {
  const index = text.lastIndexOf(block);
  if (index < 0) return text;
  const start = index >= 2 && text.slice(index - 2, index) === '\n\n' ? index - 2 : index;
  return text.slice(0, start) + text.slice(index + block.length);
}

export function transferTimeIdentity(source: object, target: object): void {
  const time = previousTimes.get(source);
  const temporal = temporalInstructions.get(source);
  if (time != null) previousTimes.set(target, time);
  if (temporal != null) temporalInstructions.set(target, temporal);
}

/** Record the exact rendered fragment without treating unrelated text as temporal. */
export function recordTemporalInstruction(
  agent: { additional_instructions?: string | null },
  value: string,
  template: string,
): void {
  const index = (agent.additional_instructions ?? '').lastIndexOf(value);
  if (index >= 0) temporalInstructions.set(agent, { index, value, template });
}

/** The graph rebuilds dynamic instructions each invocation; fingerprint the rest. */
export function fingerprintAdditionalInstructions(agent: {
  additional_instructions?: string | null;
}): string | undefined {
  let instructions = agent.additional_instructions ?? '';
  const block = previousTimes.get(agent);
  if (block != null) instructions = removeKnownBlock(instructions, block);
  const temporal = temporalInstructions.get(agent);
  if (
    temporal &&
    instructions.slice(temporal.index, temporal.index + temporal.value.length) === temporal.value
  ) {
    instructions =
      instructions.slice(0, temporal.index) +
      temporal.template +
      instructions.slice(temporal.index + temporal.value.length);
  }
  return instructions || undefined;
}

/** Replace only the block this process previously added to this agent object. */
export function setTurnTime(
  agent: { additional_instructions?: string | null },
  context: string,
  source: object = agent,
): string {
  let remainder = agent.additional_instructions ?? '';
  const previous = previousTimes.get(source);
  if (previous != null) remainder = removeKnownBlock(remainder, previous);
  const block = `${start}\n${context}\n${end}`;
  previousTimes.set(agent, block);
  return [remainder, block].filter(Boolean).join('\n\n');
}
