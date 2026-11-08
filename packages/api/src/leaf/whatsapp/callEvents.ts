import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';

export class WhatsAppCallSourceError extends Error {
  constructor(
    readonly code:
      | 'WHATSAPP_CALL_SOURCE_SCHEMA_UNSUPPORTED'
      | 'WHATSAPP_CALL_SOURCE_ROW_INVALID'
      | 'WHATSAPP_CALL_SOURCE_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'WhatsAppCallSourceError';
  }
}

const sourceId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !value.includes('\0'));
const sourceText = z.string().refine((value) => !value.includes('\0'));
const callEventSchema = z.object({
  chat_jid: sourceId,
  chat_name: sourceText.nullable().optional(),
  call_id: sourceId,
  event_type: sourceId,
  direction: sourceText.nullable().optional(),
  media: sourceText.nullable().optional(),
  outcome: sourceText.nullable().optional(),
  duration_secs: z.number().int().nonnegative().safe().nullable().optional(),
  ts: z.number().int().nonnegative().max(253402300799),
});

type CallEventRow = z.infer<typeof callEventSchema>;

export type ProjectedCallEvent = {
  chatId: string;
  chatName?: string;
  callId: string;
  timestamp: number;
  eventType: string;
  direction?: string;
  media?: string;
  outcome?: string;
  durationSeconds?: number;
};

const explicit = (value: string | null | undefined): value is string =>
  value != null && value.trim().length > 0;

/** Select one actual source event per chat and call; never infer a call outcome. */
export function projectCallEvents(input: Iterable<unknown>): ProjectedCallEvent[] {
  const chats = new Map<string, Map<string, CallEventRow>>();
  const names = new Map<string, { name: string; timestamp: number }>();
  const metadata = new Map<string, { directions: Set<string>; media: Set<string> }>();

  for (const item of input) {
    const row = callEventSchema.parse(item);
    const key = JSON.stringify([row.chat_jid, row.call_id]);
    let observed = metadata.get(key);
    if (!observed) {
      observed = { directions: new Set(), media: new Set() };
      metadata.set(key, observed);
    }
    if (explicit(row.direction)) observed.directions.add(row.direction);
    if (explicit(row.media)) observed.media.add(row.media);
    const name = names.get(key);
    if (
      explicit(row.chat_name) &&
      (!name || row.ts > name.timestamp || (row.ts === name.timestamp && row.chat_name > name.name))
    ) {
      names.set(key, { name: row.chat_name, timestamp: row.ts });
    }
    let calls = chats.get(row.chat_jid);
    if (!calls) {
      calls = new Map();
      chats.set(row.chat_jid, calls);
    }
    const previous = calls.get(row.call_id);
    const rank = (event: CallEventRow) =>
      event.event_type === 'call_log' && explicit(event.outcome) ? 1 : 0;
    if (
      !previous ||
      rank(row) > rank(previous) ||
      (rank(row) === rank(previous) && row.ts > previous.ts) ||
      (rank(row) === rank(previous) &&
        row.ts === previous.ts &&
        JSON.stringify(row) > JSON.stringify(previous))
    ) {
      calls.set(row.call_id, row);
    }
  }

  const projected: ProjectedCallEvent[] = [];
  for (const calls of chats.values()) {
    for (const row of calls.values()) {
      const name = names.get(JSON.stringify([row.chat_jid, row.call_id]));
      const observed = metadata.get(JSON.stringify([row.chat_jid, row.call_id]));
      const direction = observed?.directions.size === 1 ? [...observed.directions][0] : undefined;
      const media = observed?.media.size === 1 ? [...observed.media][0] : undefined;
      projected.push({
        chatId: row.chat_jid,
        ...(name ? { chatName: name.name } : {}),
        callId: row.call_id,
        timestamp: row.ts,
        eventType: row.event_type,
        ...(direction ? { direction } : {}),
        ...(media ? { media } : {}),
        ...(explicit(row.outcome) ? { outcome: row.outcome } : {}),
        ...(row.duration_secs != null && row.duration_secs > 0
          ? { durationSeconds: row.duration_secs }
          : {}),
      });
    }
  }
  return projected.sort(
    (a, b) =>
      a.timestamp - b.timestamp ||
      a.chatId.localeCompare(b.chatId) ||
      a.callId.localeCompare(b.callId),
  );
}

/** Returns null when an older source schema does not contain call events. */
export function iterateCallEvents(database: DatabaseSync): Iterable<ProjectedCallEvent> | null {
  const table = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='call_events'")
    .get();
  if (!table) return null;
  const columns = z
    .array(z.object({ name: z.string() }))
    .parse(database.prepare('PRAGMA table_info(call_events)').all());
  const required = [
    'chat_jid',
    'call_id',
    'event_type',
    'direction',
    'media',
    'outcome',
    'duration_secs',
    'ts',
  ];
  if (required.some((name) => !columns.some((column) => column.name === name)))
    throw new WhatsAppCallSourceError('WHATSAPP_CALL_SOURCE_SCHEMA_UNSUPPORTED');
  const chatName = columns.some((column) => column.name === 'chat_name') ? ',chat_name' : '';
  const rows = database.prepare(
    `SELECT chat_jid,call_id,event_type,direction,media,outcome,duration_secs,ts${chatName},
     (instr(chat_jid,char(0))>0 OR instr(call_id,char(0))>0 OR
      instr(event_type,char(0))>0 OR coalesce(instr(direction,char(0)),0)>0 OR
      coalesce(instr(media,char(0)),0)>0 OR coalesce(instr(outcome,char(0)),0)>0${chatName ? ' OR coalesce(instr(chat_name,char(0)),0)>0' : ''}) AS has_nul
     FROM call_events ORDER BY chat_jid COLLATE BINARY,call_id COLLATE BINARY`,
  );
  return (function* () {
    let group: CallEventRow[] = [];
    for (const raw of rows.iterate()) {
      if (raw.has_nul === 1) throw new WhatsAppCallSourceError('WHATSAPP_CALL_SOURCE_ROW_INVALID');
      const parsed = callEventSchema.safeParse(raw);
      if (!parsed.success) throw new WhatsAppCallSourceError('WHATSAPP_CALL_SOURCE_ROW_INVALID');
      const row = parsed.data;
      const first = group[0];
      if (first && (first.chat_jid !== row.chat_jid || first.call_id !== row.call_id)) {
        yield projectCallEvents(group)[0];
        group = [];
      }
      group.push(row);
    }
    if (group.length) yield projectCallEvents(group)[0];
  })();
}

export function readCallEvents(database: DatabaseSync): ProjectedCallEvent[] | null {
  const events = iterateCallEvents(database);
  return events === null
    ? null
    : [...events].sort(
        (a, b) =>
          a.timestamp - b.timestamp ||
          a.chatId.localeCompare(b.chatId) ||
          a.callId.localeCompare(b.callId),
      );
}
