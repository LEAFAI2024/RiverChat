import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { Pool } from 'pg';
import type { WhatsAppBinding, WhatsAppSourceBatch, WhatsAppSourceStore } from './types';
import {
  validateWhatsAppSourceBatch,
  WhatsAppSourceBatchValidationError,
  WhatsAppStore,
} from './store';
import { FoundationError } from '../foundation/types';
import { readWhatsAppContacts } from './contacts';

const owner = { tenantId: 'tenant', riverUserId: 'user' };
const accountId = 'account';
const directJid = '12025550123@s.whatsapp.net';

function sourceBatch(message: WhatsAppMessage): WhatsAppSourceBatch {
  return { messages: [message], removals: [], sourceCursor: 1 };
}

describe('WhatsApp source ownership and batch validation', () => {
  test('accepts aliases only for a matching PN/LID source removal', () => {
    const phone = '12025550123@s.whatsapp.net';
    const lid = '123456789@lid';
    const entry = { messages: [], removals: [{ chatId: phone, messageId: 'm1' }], sourceCursor: 0 };
    expect(
      validateWhatsAppSourceBatch({
        ...entry,
        aliasRemovals: [{ chatId: lid, messageId: 'm1' }],
      }).aliasRemovals,
    ).toEqual([{ chatId: lid, messageId: 'm1' }]);
    for (const alias of [
      { chatId: lid, messageId: 'other' },
      { chatId: phone, messageId: 'm1' },
      { chatId: '120363000000001@g.us', messageId: 'm1' },
    ]) {
      expect(() => validateWhatsAppSourceBatch({ ...entry, aliasRemovals: [alias] })).toThrow(
        'WHATSAPP_INVALID_SOURCE_BATCH',
      );
    }
    expect(
      validateWhatsAppSourceBatch({
        ...entry,
        removals: [{ chatId: lid, messageId: 'm1' }],
        aliasRemovals: [{ chatId: phone, messageId: 'm1' }],
      }).aliasRemovals,
    ).toEqual([{ chatId: phone, messageId: 'm1' }]);
  });
  test('preserves an optional provider reply body without changing the original display text', () => {
    const message: WhatsAppMessage = {
      id: 'reply',
      chatId: directJid,
      timestamp: '2026-10-11T12:30:00.000Z',
      fromMe: false,
      replyTo: { messageId: 'original' },
      text: '> Original excerpt\nActual reply',
      replyText: 'Actual reply',
    };
    expect(validateWhatsAppSourceBatch(sourceBatch(message)).messages[0]).toEqual(message);
    const mediaReply = { ...message, replyText: null, media: { type: 'image' } };
    expect(validateWhatsAppSourceBatch(sourceBatch(mediaReply)).messages[0]).toEqual(mediaReply);
    const { replyText: _replyText, ...legacy } = message;
    expect(validateWhatsAppSourceBatch(sourceBatch(legacy)).messages[0]).toEqual(legacy);
    expect(() =>
      validateWhatsAppSourceBatch(sourceBatch({ ...message, replyText: 'bad\0body' })),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
  });
  test('reads own-group history without treating the conversation as a participant', () => {
    const chatId = '120363000000001@g.us';
    const message = {
      id: 'own-group-message',
      chatId,
      senderId: chatId,
      timestamp: '2026-10-11T12:30:00.000Z',
      fromMe: true,
      text: 'Outgoing group message',
    };
    expect(validateWhatsAppSourceBatch(sourceBatch(message)).messages).toEqual([
      {
        id: message.id,
        chatId,
        timestamp: message.timestamp,
        fromMe: true,
        text: message.text,
      },
    ]);
    expect(message.senderId).toBe(chatId);
    for (const invalid of [
      { ...message, fromMe: false },
      { ...message, chatId: '120363000000002@g.us' },
      { ...message, chatId: directJid },
      { ...message, chatId: `${chatId}\n`, senderId: `${chatId}\n` },
      { ...message, replyTo: { messageId: 'prior', senderId: chatId } },
    ]) {
      expect(() => validateWhatsAppSourceBatch(sourceBatch(invalid))).toThrow(
        'WHATSAPP_INVALID_SOURCE_BATCH',
      );
    }
  });

  test('rejects the entire batch when incoming group history has no participant identity', () => {
    const chatId = '120363000000001@g.us';
    const outgoing = {
      id: 'outgoing',
      chatId,
      senderId: chatId,
      timestamp: '2026-10-11T12:30:00.000Z',
      fromMe: true,
      text: 'Outgoing',
    };
    expect(() =>
      validateWhatsAppSourceBatch({
        messages: [outgoing, { ...outgoing, id: 'incoming', fromMe: false }],
        removals: [],
        sourceCursor: 2,
      }),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
    expect(outgoing.senderId).toBe(chatId);
  });

  test('keeps source-batch validation diagnostics useful without retaining source values', () => {
    const privateSenderId = 'private-sender-id@unsupported.example';
    const privateMessageText = 'private message body';
    const invalidBatch = sourceBatch({
      id: 'message-1',
      chatId: directJid,
      senderId: privateSenderId,
      timestamp: '2026-10-11T12:30:00.000Z',
      fromMe: false,
      text: privateMessageText,
    });

    let failure: unknown;
    try {
      validateWhatsAppSourceBatch(invalidBatch);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(WhatsAppSourceBatchValidationError);
    if (!(failure instanceof WhatsAppSourceBatchValidationError)) return;
    expect(failure.message).toBe('WHATSAPP_INVALID_SOURCE_BATCH');
    expect(failure.diagnostic).toEqual({
      issueCount: 1,
      issues: [{ field: 'messages[].senderId', issue: 'custom', recordIndex: 0 }],
      truncated: false,
    });
    expect(JSON.stringify(failure.diagnostic)).not.toContain(privateSenderId);
    expect(JSON.stringify(failure.diagnostic)).not.toContain(privateMessageText);

    const privateField = 'privateSourceField';
    const withUnknownField = sourceBatch(
      Object.assign(
        {
          id: 'message-2',
          chatId: directJid,
          timestamp: '2026-10-11T12:30:00.000Z',
          fromMe: false,
          text: privateMessageText,
        },
        { [privateField]: privateSenderId },
      ),
    );
    expect(() => validateWhatsAppSourceBatch(withUnknownField)).toThrow(
      WhatsAppSourceBatchValidationError,
    );
    try {
      validateWhatsAppSourceBatch(withUnknownField);
    } catch (error) {
      expect(error).toBeInstanceOf(WhatsAppSourceBatchValidationError);
      if (error instanceof WhatsAppSourceBatchValidationError) {
        expect(error.diagnostic.issues).toEqual([
          { field: 'messages[]', issue: 'unrecognized_keys', recordIndex: 0 },
        ]);
        expect(JSON.stringify(error.diagnostic)).not.toContain(privateField);
        expect(JSON.stringify(error.diagnostic)).not.toContain(privateSenderId);
      }
    }
  });

  test('rejects unclaimed sources before a store or contact read can proceed', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [{ canonical_source_ref: null, claimed_elsewhere: false }],
      rowCount: 1,
    });
    const store = new WhatsAppStore({ query } as unknown as Pool);
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-unclaimed-'));
    const sourcePath = join(directory, 'wacli.db');
    writeFileSync(sourcePath, 'source');

    try {
      await expect(store.verifySource(owner, accountId, sourcePath)).rejects.toMatchObject({
        code: 'WHATSAPP_SOURCE_UNCLAIMED',
      });
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('canonicalizes a symlink alias before checking source ownership', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-canonical-'));
    const sourceDirectory = join(directory, 'source');
    const aliasDirectory = join(directory, 'alias');
    mkdirSync(sourceDirectory);
    writeFileSync(join(sourceDirectory, 'wacli.db'), 'source');
    symlinkSync(sourceDirectory, aliasDirectory, 'junction');
    const sourcePath = join(sourceDirectory, 'wacli.db');
    const canonicalPath = process.platform === 'win32' ? sourcePath.toLowerCase() : sourcePath;
    const aliasPath = join(aliasDirectory, 'wacli.db');
    const query = jest.fn().mockResolvedValue({
      rows: [{ canonical_source_ref: canonicalPath, claimed_elsewhere: false }],
      rowCount: 1,
    });
    const store = new WhatsAppStore({ query } as unknown as Pool);

    try {
      await expect(store.verifySource(owner, accountId, aliasPath)).resolves.toBeUndefined();
      expect(query.mock.calls[0]?.[1]).toEqual([
        owner.tenantId,
        owner.riverUserId,
        accountId,
        canonicalPath,
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('atomically creates and claims a company source account with authorization fences', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-company-source-'));
    const sourcePath = join(directory, 'wacli.db');
    writeFileSync(sourcePath, 'source');
    const expectedCanonical =
      process.platform === 'win32'
        ? realpathSync(sourcePath).toLowerCase()
        : realpathSync(sourcePath);
    const statements: string[] = [];
    let accountInsertValues: unknown[] | undefined;
    const client = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        statements.push(sql);
        if (sql.includes('INSERT INTO leaf_whatsapp.accounts')) accountInsertValues = values;
        if (sql.includes('SELECT source_account_ref FROM leaf_whatsapp.accounts'))
          return { rows: [{ source_account_ref: directory }], rowCount: 1 };
        if (sql.includes('SELECT canonical_source_ref FROM leaf_whatsapp.accounts'))
          return { rows: [{ canonical_source_ref: null }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    };
    const store = new WhatsAppStore({ connect: async () => client } as unknown as Pool);
    const binding: WhatsAppBinding = {
      ...owner,
      accountId,
      label: 'Company number',
      storePath: directory,
      timeZone: 'UTC',
    };
    const authorize = jest.fn(async () => undefined);

    try {
      await store.ensureClaimedSource(binding, authorize);

      expect(client.query.mock.calls[0]?.[0]).toBe('BEGIN');
      const lockIndex = statements.findIndex((sql) => sql.includes('pg_advisory_xact_lock'));
      const insertIndex = statements.findIndex((sql) =>
        sql.includes('INSERT INTO leaf_whatsapp.accounts'),
      );
      expect(lockIndex).toBeGreaterThan(0);
      expect(insertIndex).toBeGreaterThan(lockIndex);
      expect(client.query).toHaveBeenCalledWith(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [expectedCanonical],
      );
      expect(accountInsertValues?.[5]).toEqual(
        JSON.stringify({
          mode: 'off',
          dailySummaryEnabled: false,
          voiceTranscriptionEnabled: false,
          summaryTime: '22:00',
          timeZone: 'UTC',
        }),
      );
      expect(statements.some((sql) => sql.includes('ON CONFLICT DO NOTHING'))).toBe(true);
      expect(
        statements.some((sql) => /UPDATE leaf_whatsapp\.accounts SET settings/.test(sql)),
      ).toBe(false);
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$4'),
        [owner.tenantId, owner.riverUserId, accountId, expectedCanonical],
      );
      expect(authorize).toHaveBeenCalledTimes(2);
      expect(client.release).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('rolls back a source claim if authorization is revoked before commit', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-company-source-revoked-'));
    const sourcePath = join(directory, 'wacli.db');
    writeFileSync(sourcePath, 'source');
    const statements: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        statements.push(sql);
        if (sql.includes('SELECT source_account_ref FROM leaf_whatsapp.accounts'))
          return { rows: [{ source_account_ref: directory }], rowCount: 1 };
        if (sql.includes('SELECT canonical_source_ref FROM leaf_whatsapp.accounts'))
          return { rows: [{ canonical_source_ref: null }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    };
    const store = new WhatsAppStore({ connect: async () => client } as unknown as Pool);
    const binding: WhatsAppBinding = {
      ...owner,
      accountId,
      label: 'Company number',
      storePath: directory,
      timeZone: 'UTC',
    };
    const failure = new FoundationError('SESSION_INVALID');
    let authorizationChecks = 0;
    const authorize = jest.fn(async () => {
      authorizationChecks += 1;
      if (authorizationChecks === 2) throw failure;
    });

    try {
      await expect(store.ensureClaimedSource(binding, authorize)).rejects.toBe(failure);

      expect(authorize).toHaveBeenCalledTimes(2);
      expect(statements).toContain('ROLLBACK');
      expect(statements).not.toContain('COMMIT');
      expect(client.release).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('rejects a second account claiming the same database through another symlink', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-claim-aliases-'));
    const sourceDirectory = join(directory, 'source');
    const firstAliasDirectory = join(directory, 'first-alias');
    const secondAliasDirectory = join(directory, 'second-alias');
    mkdirSync(sourceDirectory);
    const sourcePath = join(sourceDirectory, 'wacli.db');
    writeFileSync(sourcePath, 'source');
    symlinkSync(sourceDirectory, firstAliasDirectory, 'junction');
    symlinkSync(sourceDirectory, secondAliasDirectory, 'junction');
    const firstAccountId = 'first-account';
    const secondAccountId = 'second-account';
    const claimedSources = new Map<string, string | null>([
      [firstAccountId, null],
      [secondAccountId, null],
    ]);
    const advisoryPaths: string[] = [];
    let activeAccountId = '';
    const client = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        let rows: object[] = [];
        if (sql.includes('pg_advisory_xact_lock')) {
          advisoryPaths.push(String(values?.[0]));
        } else if (sql.includes('SELECT canonical_source_ref FROM leaf_whatsapp.accounts')) {
          activeAccountId = String(values?.[2]);
          if (claimedSources.has(activeAccountId))
            rows = [{ canonical_source_ref: claimedSources.get(activeAccountId) ?? null }];
        } else if (sql.startsWith('SELECT account_id FROM leaf_whatsapp.accounts')) {
          const existing = [...claimedSources].find(
            ([id, source]) => id !== activeAccountId && source === values?.[0],
          );
          if (existing) rows = [{ account_id: existing[0] }];
        } else if (sql.startsWith('UPDATE leaf_whatsapp.accounts SET canonical_source_ref')) {
          claimedSources.set(activeAccountId, String(values?.[3]));
        }
        return { rows, rowCount: rows.length };
      }),
      release: jest.fn(),
    };
    const store = new WhatsAppStore({
      connect: async () => client,
    } as unknown as Pool);
    const expectedCanonicalPath =
      process.platform === 'win32'
        ? realpathSync(sourcePath).toLowerCase()
        : realpathSync(sourcePath);

    try {
      await store.claimSource(owner, firstAccountId, join(firstAliasDirectory, 'wacli.db'));
      await expect(
        store.claimSource(
          { tenantId: 'other-tenant', riverUserId: 'other-user' },
          secondAccountId,
          join(secondAliasDirectory, 'wacli.db'),
        ),
      ).rejects.toMatchObject({ code: 'WHATSAPP_BINDING_CONFLICT' });
      expect(advisoryPaths).toEqual([expectedCanonicalPath, expectedCanonicalPath]);
      expect(claimedSources.get(firstAccountId)).toBe(expectedCanonicalPath);
      expect(claimedSources.get(secondAccountId)).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('verifies source ownership before opening a contacts read', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-contact-read-'));
    writeFileSync(join(directory, 'wacli.db'), 'not a SQLite database');
    const binding: WhatsAppBinding = {
      ...owner,
      accountId,
      label: 'Test account',
      storePath: directory,
      timeZone: 'UTC',
    };
    const verifySource = jest.fn(async () => {
      throw new FoundationError('WHATSAPP_SOURCE_UNCLAIMED');
    });

    try {
      await expect(
        readWhatsAppContacts({ verifySource } as unknown as WhatsAppSourceStore, binding),
      ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_UNCLAIMED' });
      expect(verifySource).toHaveBeenCalledWith(binding, accountId, expect.any(String));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('accepts known chat JIDs and rejects unknown chat, sender, and removal JIDs', () => {
    const message: WhatsAppMessage = {
      id: 'message-1',
      chatId: '12025550123-67890@g.us',
      senderId: directJid,
      timestamp: '2026-10-11T12:30:00.000Z',
      fromMe: false,
      text: 'message',
    };
    expect(validateWhatsAppSourceBatch(sourceBatch(message)).messages).toHaveLength(1);
    expect(() =>
      validateWhatsAppSourceBatch(sourceBatch({ ...message, chatId: 'unknown@unsupported.test' })),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
    expect(() =>
      validateWhatsAppSourceBatch(sourceBatch({ ...message, senderId: 'unknown@s.whatsapp.net' })),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
    expect(() =>
      validateWhatsAppSourceBatch({
        messages: [],
        removals: [{ chatId: 'unknown@unsupported.test', messageId: 'removed-message' }],
        sourceCursor: 1,
      }),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
  });

  test('accepts WhatsApp bot JIDs as opaque source identifiers', () => {
    const botJid = '867051314767696@bot';
    const message: WhatsAppMessage = {
      id: 'bot-message',
      chatId: botJid,
      senderId: botJid,
      replyTo: { messageId: 'prior-message', senderId: botJid },
      timestamp: '2026-10-11T12:30:00.000Z',
      fromMe: false,
      text: 'message',
    };

    expect(validateWhatsAppSourceBatch(sourceBatch(message)).messages[0]).toMatchObject({
      chatId: botJid,
      senderId: botJid,
      replyTo: { senderId: botJid },
    });
    expect(
      validateWhatsAppSourceBatch({
        messages: [],
        removals: [{ chatId: botJid, messageId: 'deleted-bot-message' }],
        sourceCursor: 2,
      }).removals,
    ).toEqual([{ chatId: botJid, messageId: 'deleted-bot-message' }]);
    expect(() =>
      validateWhatsAppSourceBatch(
        sourceBatch({ ...message, chatId: 'not-numeric@bot', senderId: 'not-numeric@bot' }),
      ),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
    expect(() =>
      validateWhatsAppSourceBatch(sourceBatch({ ...message, senderId: '867051314767696:1@bot' })),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
  });

  test('accepts WhatsApp sender device and agent JIDs without relaxing message validation', () => {
    const senderIds = [
      '12025550123@s.whatsapp.net',
      '12025550123:2@s.whatsapp.net',
      '12025550123.1:2@s.whatsapp.net',
      '12025550123.255:0@s.whatsapp.net',
      '12025550123@c.us',
      '12025550123@lid',
      '12025550123:2@lid',
      '12025550123:65535@lid',
      '12025550123:2@hosted',
      '12025550123:2@hosted.lid',
      '12025550123@hosted',
      '12025550123@hosted.lid',
    ];
    for (const senderId of senderIds) {
      const validated = validateWhatsAppSourceBatch(
        sourceBatch({
          id: 'message-1',
          chatId: directJid,
          senderId,
          replyTo: { messageId: 'reply-1', senderId },
          timestamp: '2026-10-11T12:30:00.000Z',
          fromMe: false,
          text: 'message',
        }),
      ).messages[0];
      expect(validated.senderId).toBe(senderId);
      expect(validated.replyTo?.senderId).toBe(senderId);
    }

    const withoutSender = validateWhatsAppSourceBatch(
      sourceBatch({
        id: 'message-without-sender',
        chatId: directJid,
        timestamp: '2026-10-11T12:30:00.000Z',
        fromMe: false,
        text: 'message',
      }),
    );
    expect(withoutSender.messages[0]).not.toHaveProperty('senderId');
    expect(() =>
      validateWhatsAppSourceBatch(
        sourceBatch({
          id: 'message-1',
          chatId: '12025550123@c.us',
          senderId: '12025550123@c.us',
          timestamp: '2026-10-11T12:30:00.000Z',
          fromMe: false,
          text: 'message',
        }),
      ),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');

    for (const senderId of [
      '12025550123:0@s.whatsapp.net',
      '12025550123.0:2@s.whatsapp.net',
      '12025550123.256:2@s.whatsapp.net',
      '12025550123:65536@s.whatsapp.net',
      '12025550123:0@lid',
      '12025550123:65536@lid',
      '12025550123:2@c.us',
      '12025550123.1:2@hosted',
      '12025550123:2@unsupported.test',
      '12025550123@s.whatsapp.net\n',
    ]) {
      expect(() =>
        validateWhatsAppSourceBatch(
          sourceBatch({
            id: 'message-1',
            chatId: directJid,
            senderId,
            timestamp: '2026-10-11T12:30:00.000Z',
            fromMe: false,
            text: 'message',
          }),
        ),
      ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
    }

    expect(() =>
      validateWhatsAppSourceBatch(
        sourceBatch({
          id: 'message-1',
          chatId: directJid,
          senderId: '12025550123@s.whatsapp.net',
          replyTo: { messageId: 'reply-1', senderId: '12025550123:65536@lid' },
          timestamp: '2026-10-11T12:30:00.000Z',
          fromMe: false,
          text: 'message',
        }),
      ),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');

    expect(() =>
      validateWhatsAppSourceBatch(
        sourceBatch({
          id: 'message-1',
          chatId: directJid,
          senderId: '12025550123.1:2@s.whatsapp.net',
          timestamp: '2026-10-11T12:30:00.000Z',
          fromMe: false,
          text: 'invalid\0text',
        }),
      ),
    ).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
  });
});
