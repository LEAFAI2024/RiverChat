import { DatabaseSync } from 'node:sqlite';
import { projectCallEvents, readCallEvents } from './callEvents';

const event = (overrides: Record<string, unknown> = {}) => ({
  chat_jid: 'chat-a',
  call_id: 'call-1',
  event_type: 'offer',
  ts: 100,
  ...overrides,
});

describe('readCallEvents', () => {
  it('distinguishes an older source without the call table from an empty table', () => {
    const database = new DatabaseSync(':memory:');
    try {
      expect(readCallEvents(database)).toBeNull();
      database.exec(`CREATE TABLE call_events (
        chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
        outcome TEXT,duration_secs INTEGER,ts INTEGER
      )`);
      expect(readCallEvents(database)).toEqual([]);
    } finally {
      database.close();
    }
  });

  it('reads and combines actual rows without fabricating call outcomes', () => {
    const database = new DatabaseSync(':memory:');
    try {
      database.exec(`CREATE TABLE call_events (
        chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
        outcome TEXT,duration_secs INTEGER,ts INTEGER
      )`);
      const insert = database.prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)');
      insert.run('chat-a', 'call-1', 'offer', 'incoming', 'audio', null, null, 100);
      insert.run('chat-a', 'call-1', 'call_log', 'incoming', 'audio', 'missed', 0, 101);
      insert.run('chat-b', 'call-1', 'offer', null, null, null, null, 102);
      expect(readCallEvents(database)).toEqual([
        {
          chatId: 'chat-a',
          callId: 'call-1',
          timestamp: 101,
          eventType: 'call_log',
          direction: 'incoming',
          media: 'audio',
          outcome: 'missed',
        },
        { chatId: 'chat-b', callId: 'call-1', timestamp: 102, eventType: 'offer' },
      ]);
    } finally {
      database.close();
    }
  });

  it('preserves an available source chat name', () => {
    const database = new DatabaseSync(':memory:');
    try {
      database.exec(`CREATE TABLE call_events (
        chat_jid TEXT,chat_name TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
        outcome TEXT,duration_secs INTEGER,ts INTEGER
      ); INSERT INTO call_events VALUES ('chat','Known name','call','call_log',NULL,NULL,'missed',0,100)`);
      expect(readCallEvents(database)).toEqual([
        {
          chatId: 'chat',
          chatName: 'Known name',
          callId: 'call',
          eventType: 'call_log',
          outcome: 'missed',
          timestamp: 100,
        },
      ]);
    } finally {
      database.close();
    }
  });
});

describe('projectCallEvents', () => {
  it('merges duplicates and prefers a call log with an explicit outcome', () => {
    const offer = event({ ts: 105, direction: 'inbound' });
    const log = event({ event_type: 'call_log', ts: 101, outcome: 'missed', media: 'audio' });
    expect(projectCallEvents([offer, log, offer, log])).toEqual([
      {
        chatId: 'chat-a',
        callId: 'call-1',
        timestamp: 101,
        eventType: 'call_log',
        direction: 'inbound',
        outcome: 'missed',
        media: 'audio',
      },
    ]);
  });

  it('keeps a source name from another event of the same call', () => {
    const events = [
      event({ chat_name: 'Known name' }),
      event({ event_type: 'call_log', ts: 101, outcome: 'missed' }),
    ];
    expect(projectCallEvents(events)).toEqual([
      {
        chatId: 'chat-a',
        chatName: 'Known name',
        callId: 'call-1',
        timestamp: 101,
        eventType: 'call_log',
        outcome: 'missed',
      },
    ]);
  });

  it('does not infer an outcome or duration from an offer or termination', () => {
    expect(
      projectCallEvents([event(), event({ event_type: 'terminate', ts: 110, duration_secs: 0 })]),
    ).toEqual([{ chatId: 'chat-a', callId: 'call-1', timestamp: 110, eventType: 'terminate' }]);
  });

  it('preserves call type from an earlier event without inventing an outcome or duration', () => {
    expect(
      projectCallEvents([
        event({ direction: 'inbound', media: 'audio' }),
        event({ event_type: 'terminate', ts: 110, direction: 'inbound', duration_secs: 0 }),
        event({ chat_jid: 'chat-b', ts: 111 }),
      ]),
    ).toEqual([
      {
        chatId: 'chat-a',
        callId: 'call-1',
        timestamp: 110,
        eventType: 'terminate',
        direction: 'inbound',
        media: 'audio',
      },
      { chatId: 'chat-b', callId: 'call-1', timestamp: 111, eventType: 'offer' },
    ]);
  });

  it('does not select conflicting direction or media based on event order', () => {
    const rows = [
      event({ direction: 'inbound', media: 'audio' }),
      event({ ts: 110, direction: 'outbound', media: 'video' }),
    ];
    const expected = [{ chatId: 'chat-a', callId: 'call-1', timestamp: 110, eventType: 'offer' }];
    expect(projectCallEvents(rows)).toEqual(expected);
    expect(projectCallEvents([...rows].reverse())).toEqual(expected);
  });

  it('keeps matching call IDs in different chats separate and retains explicit duration', () => {
    expect(
      projectCallEvents([
        event({ event_type: 'call_log', outcome: 'connected', duration_secs: 9 }),
        event({ chat_jid: 'chat-b', event_type: 'call_log', outcome: 'rejected', ts: 101 }),
      ]),
    ).toEqual([
      {
        chatId: 'chat-a',
        callId: 'call-1',
        timestamp: 100,
        eventType: 'call_log',
        outcome: 'connected',
        durationSeconds: 9,
      },
      {
        chatId: 'chat-b',
        callId: 'call-1',
        timestamp: 101,
        eventType: 'call_log',
        outcome: 'rejected',
      },
    ]);
  });

  it('rejects missing source timestamps and invalid duration values', () => {
    expect(() => projectCallEvents([event({ ts: undefined })])).toThrow();
    expect(() => projectCallEvents([event({ duration_secs: -1 })])).toThrow();
    expect(() => projectCallEvents([event({ call_id: '' })])).toThrow();
  });

  it('selects deterministically when duplicate call events share a timestamp', () => {
    const a = event({ outcome: 'missed' });
    const b = event({ outcome: 'rejected' });
    expect(projectCallEvents([a, b])).toEqual(projectCallEvents([b, a]));
  });
});
