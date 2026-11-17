import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import childProcess from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm, realpath, mkdir } from 'node:fs/promises';
import {
  existsSync,
  linkSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { ExecFileException, ExecFileOptions } from 'node:child_process';
import type { WhatsAppResolvedUpload } from './uploads';
import type { WhatsAppBinding } from './types';
import {
  createWhatsAppSendProvider,
  parseWhatsAppSendAcknowledgement,
  whatsappApprovalInputSchema,
  whatsappSendArguments,
  whatsappSendInputSchema,
} from './sendProvider';
import { inspectWhatsAppSendUpload, WHATSAPP_VOICE_MIME } from './uploads';
import { FoundationError } from '../foundation/types';
import { WHATSAPP_DWG_MIME } from './uploadSecurity';
import { WhatsAppManualSend } from './send';

const fileTypeModule = require.resolve('../../../../../api/node_modules/file-type/index.js');
const detectFileType = async (path: string) => {
  const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
    childProcess.execFile(
      process.execPath,
      [
        '-e',
        'require(process.argv[1]).fileTypeFromFile(process.argv[2]).then(value=>process.stdout.write(JSON.stringify(value ?? null)))',
        fileTypeModule,
        path,
      ],
      { timeout: 5000, env: { SystemRoot: process.env.SystemRoot } },
      (error, stdout) => (error ? reject(error) : resolve({ stdout })),
    );
  });
  const value: { mime: string } | null = JSON.parse(stdout);
  return value === null ? undefined : value;
};

const input = {
  chatId: '60123456789@s.whatsapp.net',
  text: 'Synthetic test text',
  clientRequestId: randomUUID(),
};

describe('manual send validates input and provider evidence', () => {
  test('accepts phone/LID acknowledgement only with exact account SQLite mapping', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'whatsapp-recipient-proof-'));
    const database = new DatabaseSync(join(directory, 'session.db'));
    database.exec('CREATE TABLE whatsmeow_lid_map (pn TEXT NOT NULL, lid TEXT NOT NULL)');
    database.prepare('INSERT INTO whatsmeow_lid_map VALUES (?,?)').run('60123456789', '10001');
    database.close();
    const ack = (to: string) =>
      JSON.stringify({ success: true, error: null, data: { sent: true, to, id: 'provider-ack' } });
    try {
      expect(() => parseWhatsAppSendAcknowledgement(ack('10001@lid'), input.chatId)).toThrow(
        'WHATSAPP_SEND_UNCERTAIN',
      );
      expect(parseWhatsAppSendAcknowledgement(ack('10001@lid'), input.chatId, directory)).toEqual({
        id: 'provider-ack',
        to: input.chatId,
        providerHistory: 'stored',
      });
      expect(parseWhatsAppSendAcknowledgement(ack(input.chatId), '10001@lid', directory)).toEqual({
        id: 'provider-ack',
        to: '10001@lid',
        providerHistory: 'stored',
      });
      for (const wrong of ['10002@lid', '60111111111@s.whatsapp.net', '10001@g.us'])
        expect(() => parseWhatsAppSendAcknowledgement(ack(wrong), input.chatId, directory)).toThrow(
          'WHATSAPP_SEND_UNCERTAIN',
        );
      const conflicting = new DatabaseSync(join(directory, 'session.db'));
      conflicting.prepare('INSERT INTO whatsmeow_lid_map VALUES (?,?)').run('60123456789', '10002');
      conflicting.close();
      expect(() =>
        parseWhatsAppSendAcknowledgement(ack('10001@lid'), input.chatId, directory),
      ).toThrow('WHATSAPP_SEND_UNCERTAIN');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('missing or unsupported mapping cannot confirm a different recipient', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'whatsapp-missing-recipient-proof-'));
    const ack = JSON.stringify({
      success: true,
      error: null,
      data: { sent: true, to: '10001@lid', id: 'provider-ack' },
    });
    try {
      expect(() => parseWhatsAppSendAcknowledgement(ack, input.chatId, directory)).toThrow(
        'WHATSAPP_SEND_UNCERTAIN',
      );
      const database = new DatabaseSync(join(directory, 'session.db'));
      database.exec('CREATE TABLE unrelated (id TEXT)');
      database.close();
      expect(() => parseWhatsAppSendAcknowledgement(ack, input.chatId, directory)).toThrow(
        'WHATSAPP_SEND_UNCERTAIN',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test.each(['text', 'chatId', 'clientRequestId'])(
    'required %s cannot be missing/null/empty',
    (key) => {
      for (const value of [undefined, null, '', '  '])
        expect(whatsappSendInputSchema.safeParse({ ...input, [key]: value }).success).toBe(false);
    },
  );
  test.each(['Someone', 'status@broadcast', '--account other', '123@s.whatsapp.net\0'])(
    'rejects non-exact or unsupported recipient %s',
    (chatId) => {
      expect(whatsappSendInputSchema.safeParse({ ...input, chatId }).success).toBe(false);
    },
  );
  test.each([
    ['+6012 345 6789', '60123456789@s.whatsapp.net'],
    ['60123456789', '60123456789@s.whatsapp.net'],
    ['012-345 6789', '0123456789@s.whatsapp.net'],
    ['60123456789@s.whatsapp.net', '60123456789@s.whatsapp.net'],
    ['123456789-123456@g.us', '123456789-123456@g.us'],
  ])('accepts a new recipient without contact registration: %s', (chatId, normalized) => {
    expect(whatsappSendInputSchema.parse({ ...input, chatId }).chatId).toBe(normalized);
  });
  test('does not accept paths, owners, or message escape switches from the caller', () => {
    for (const key of ['storePath', 'accountId', 'tenantId', 'allowSelf', 'messageEscapes'])
      expect(whatsappSendInputSchema.safeParse({ ...input, [key]: 'untrusted' }).success).toBe(
        false,
      );
  });
  test('approved reply identity is complete, bounded and text-only', () => {
    const approvedReply = {
      approvalId: randomUUID(),
      conversationId: 'conversation-one',
      assistantMessageId: 'answer-one',
    };
    expect(whatsappSendInputSchema.safeParse({ ...input, approvedReply }).success).toBe(true);
    for (const changed of [
      { conversationId: '', assistantMessageId: 'answer-one' },
      { conversationId: 'conversation-one' },
      { conversationId: 'conversation-one', assistantMessageId: ' answer-one' },
      { conversationId: 'conversation-one', assistantMessageId: 'answer-one' },
      { ...approvedReply, ownerId: 'forged' },
      { ...approvedReply, approvalId: 'forged' },
    ])
      expect(whatsappSendInputSchema.safeParse({ ...input, approvedReply: changed }).success).toBe(
        false,
      );
    expect(whatsappSendInputSchema.safeParse({ ...input, text: '', approvedReply }).success).toBe(
      false,
    );
    expect(
      whatsappSendInputSchema.safeParse({
        ...input,
        approvedReply,
        attachment: { uploadId: randomUUID() },
      }).success,
    ).toBe(false);
    expect(
      whatsappSendInputSchema.safeParse({
        ...input,
        approvedReply,
        replyTo: { messageId: 'another-message' },
      }).success,
    ).toBe(false);
  });
  test('approval references are bounded, exact client-selected display metadata', () => {
    const reference = {
      kind: 'task',
      groupId: '764',
      id: 2032,
      sourceId: 'capture-2032',
      label: 'Work Permit Application - A-4-2',
    };
    const draft = {
      conversationId: 'conversation-one',
      assistantMessageId: 'answer-one',
      text: 'Send this',
      recipients: ['60123456789@s.whatsapp.net'],
      references: [reference],
    };
    expect(whatsappApprovalInputSchema.safeParse(draft).success).toBe(true);
    expect(
      whatsappApprovalInputSchema.parse({ ...draft, recipients: ['+60 12-345 6789'] }).recipients,
    ).toEqual(['60123456789@s.whatsapp.net']);
    for (const invalid of [
      { ...draft, references: undefined },
      { ...draft, references: Array(101).fill(reference) },
      { ...draft, references: [{ ...reference, ownerId: 'forged' }] },
      { ...draft, references: [{ ...reference, groupId: '0' }] },
      { ...draft, references: [{ ...reference, label: 'bad\nlabel' }] },
    ])
      expect(whatsappApprovalInputSchema.safeParse(invalid).success).toBe(false);
  });
  test('forward preview evidence is mandatory before provider dispatch', () => {
    const forward = {
      chatId: '60111@s.whatsapp.net',
      messageId: 'source-original',
      confirmed: true as const,
    };
    expect(whatsappSendInputSchema.safeParse({ ...input, text: '', forward }).success).toBe(false);
    for (const previewFingerprint of [
      undefined,
      null,
      '',
      'a'.repeat(63),
      'A'.repeat(64),
      'z'.repeat(64),
    ])
      expect(
        whatsappSendInputSchema.safeParse({
          ...input,
          text: '',
          forward: { ...forward, previewFingerprint },
        }).success,
      ).toBe(false);
    expect(() =>
      whatsappSendArguments(tmpdir(), {
        ...input,
        text: '',
        forward: { ...forward, previewFingerprint: '' },
      }),
    ).toThrow('WHATSAPP_SEND_INPUT_INVALID');
  });
  test('forward requires explicit confirmation, exact keys, and an exclusive source operation', () => {
    const forward = {
      chatId: '60111@s.whatsapp.net',
      messageId: 'source-original',
      confirmed: true as const,
      previewFingerprint: 'a'.repeat(64),
    };
    const command = { ...input, text: '', forward };
    expect(whatsappSendInputSchema.safeParse(command).success).toBe(true);
    for (const changed of [
      { ...forward, confirmed: undefined },
      { ...forward, confirmed: false },
      { ...forward, messageId: '' },
      { ...forward, messageId: ' id ' },
      { ...forward, messageId: 'id\0' },
      { ...forward, chatId: 'Name' },
      { ...forward, accountId: randomUUID() },
      { ...forward, storePath: 'untrusted' },
    ])
      expect(whatsappSendInputSchema.safeParse({ ...command, forward: changed }).success).toBe(
        false,
      );
    for (const changed of [
      { ...command, text: 'Copied source' },
      { ...command, attachment: { uploadId: randomUUID() } },
      { ...command, replyTo: { messageId: 'quote' } },
      { ...command, mentions: [] },
    ])
      expect(whatsappSendInputSchema.safeParse(changed).success).toBe(false);
    expect(whatsappSendArguments(tmpdir(), command).slice(6)).toEqual([
      'forward',
      '--chat',
      forward.chatId,
      '--id',
      forward.messageId,
      '--to',
      input.chatId,
    ]);
  });
  test('forward acknowledgement proves original ID and actual forwarded operation', () => {
    const response = {
      success: true,
      error: null,
      data: {
        forwarded: true,
        source: 'original',
        id: 'forward-ack',
        to: input.chatId,
      },
    };
    expect(
      parseWhatsAppSendAcknowledgement(
        JSON.stringify(response),
        input.chatId,
        undefined,
        undefined,
        'original',
      ),
    ).toMatchObject({ id: 'forward-ack', to: input.chatId, providerHistory: 'stored' });
    for (const data of [
      { ...response.data, source: 'other' },
      { ...response.data, forwarded: false },
      { sent: true, id: 'text-copy', to: input.chatId },
      { ...response.data, to: 'other@g.us' },
    ])
      expect(() =>
        parseWhatsAppSendAcknowledgement(
          JSON.stringify({ ...response, data }),
          input.chatId,
          undefined,
          undefined,
          'original',
        ),
      ).toThrow('WHATSAPP_SEND_UNCERTAIN');
    expect(() => parseWhatsAppSendAcknowledgement(JSON.stringify(response), input.chatId)).toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(
      parseWhatsAppSendAcknowledgement(
        JSON.stringify({
          ...response,
          data: { ...response.data, store_warning: 'private history error' },
        }),
        input.chatId,
        undefined,
        undefined,
        'original',
      ).providerHistory,
    ).toBe('failed');
  });
  test('preserves user text in one argument, disables link preview, never shell-interpolates', () => {
    const text = '--account other; $(danger)\nhttps://example.invalid/ \\n';
    const args = whatsappSendArguments(join(tmpdir(), 'synthetic-store'), { ...input, text });
    expect(args).toContain(text);
    expect(args).toContain('--no-preview');
    expect(args).not.toContain('--allow-self');
    expect(args).not.toContain('--message-escapes');
    expect(args[args.indexOf('--to') + 1]).toBe(input.chatId);
  });
  test('normalizes an explicit new international phone before constructing provider arguments', () => {
    const args = whatsappSendArguments(join(tmpdir(), 'synthetic-store'), {
      ...input,
      chatId: '+60 12-345 6789',
    });
    expect(args[args.indexOf('--to') + 1]).toBe('60123456789@s.whatsapp.net');
  });
  test('reply and repeatable mentions are literal arguments; missing sender and path receipts fail closed', () => {
    const groupInput = {
      ...input,
      chatId: '120001@g.us',
      replyTo: { messageId: 'source-id', senderId: '60123@lid' },
      mentions: ['60123@lid', '60111@s.whatsapp.net'],
    };
    const args = whatsappSendArguments(join(tmpdir(), 'synthetic-store'), groupInput);
    expect(args.slice(args.indexOf('--reply-to'))).toEqual([
      '--reply-to',
      'source-id',
      '--reply-to-sender',
      '60123@lid',
      '--mention',
      '60123@lid',
      '--mention',
      '60111@s.whatsapp.net',
    ]);
    expect(() =>
      whatsappSendArguments(tmpdir(), { ...input, replyTo: { messageId: 'source-id' } }),
    ).toThrow('WHATSAPP_REPLY_SOURCE_INVALID');
    expect(() =>
      whatsappSendArguments(tmpdir(), {
        ...input,
        text: '',
        attachment: { uploadId: randomUUID() },
      }),
    ).toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
    for (const value of [
      null,
      { path: 'C:\\private' },
      { uploadId: '../private' },
      { uploadId: randomUUID(), path: 'private' },
    ])
      expect(whatsappSendInputSchema.safeParse({ ...input, attachment: value }).success).toBe(
        false,
      );
    expect(
      whatsappSendInputSchema.safeParse({ ...groupInput, attachment: { uploadId: randomUUID() } })
        .success,
    ).toBe(false);
    expect(
      whatsappSendInputSchema.safeParse({ ...groupInput, mentions: ['60123@lid', '60123@lid'] })
        .success,
    ).toBe(false);
  });
  test.each([
    '{}',
    'not JSON',
    JSON.stringify({ sent: true, id: 'made-up' }),
    JSON.stringify({ success: false, data: null, error: 'rejected' }),
    JSON.stringify({ success: true, data: { sent: true, to: input.chatId }, error: null }),
    JSON.stringify({
      success: true,
      data: { sent: true, to: '60111111111@s.whatsapp.net', id: 'ack' },
      error: null,
    }),
  ])('never converts invalid acknowledgement into success: %s', (value) => {
    expect(() => parseWhatsAppSendAcknowledgement(value, input.chatId)).toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
  });
  test('distinguishes real acknowledgement from failed mirror storage', () => {
    const response = {
      success: true,
      data: {
        sent: true,
        to: input.chatId,
        id: 'real-provider-id',
        store_warning: 'private provider detail',
      },
      error: null,
    };
    expect(parseWhatsAppSendAcknowledgement(JSON.stringify(response), input.chatId)).toEqual({
      id: 'real-provider-id',
      to: input.chatId,
      providerHistory: 'failed',
    });
  });
  test('invalid required fields fail before any database read or process', async () => {
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 50 });
    const connect = jest.spyOn(pool, 'connect');
    const provider = createWhatsAppSendProvider({
      executablePath: join(tmpdir(), 'missing'),
      executableSha256: '0'.repeat(64),
    });
    const service = new WhatsAppManualSend(pool, provider);
    const binding: WhatsAppBinding = {
      tenantId: 'synthetic',
      riverUserId: 'user',
      accountId: randomUUID(),
      label: 'Test',
      timeZone: 'Asia/Singapore',
      storePath: tmpdir(),
    };
    await expect(
      service.send(
        binding,
        { ...input, text: '' },
        async () => {},
        async () => {},
      ),
    ).rejects.toThrow('WHATSAPP_SEND_INPUT_INVALID');
    expect(connect).not.toHaveBeenCalled();
    await pool.end();
  });
});

describe('pinned official CLI process boundary (external process spy only)', () => {
  let directory: string;
  let binding: WhatsAppBinding;
  let executable: string;
  const bytes = 'Synthetic executable fixture, never executed';
  const digest = createHash('sha256').update(bytes).digest('hex');
  const calls: string[][] = [];
  const launched: string[] = [];
  let response: string;
  let linkedJid: string;
  let authOutput: string | undefined;
  let authFailure: ExecFileException | null;
  let onProcess: ((file: string, args: string[]) => void) | undefined;
  let failure: ExecFileException | null;
  let attachment: WhatsAppResolvedUpload;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'whatsapp-send-test-'));
    executable = join(directory, 'synthetic.exe');
    await writeFile(executable, bytes);
    const stagingRoot = join(await realpath(directory), 'staging');
    const uploadId = randomUUID();
    await mkdir(stagingRoot, { mode: 0o700 });
    await mkdir(join(stagingRoot, uploadId));
    await writeFile(join(stagingRoot, uploadId, 'payload'), '%PDF-1.7\nfixture\n%%EOF');
    const evidence = await inspectWhatsAppSendUpload(stagingRoot, uploadId, detectFileType);
    attachment = { ...evidence, stagingRoot, uploadId, filename: 'report.pdf', detectFileType };
    binding = {
      tenantId: 'synthetic',
      riverUserId: 'owner',
      accountId: randomUUID(),
      label: 'Test',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
    calls.length = 0;
    launched.length = 0;
    response = JSON.stringify({
      success: true,
      error: null,
      data: { sent: true, id: 'external-fixture-ack', to: input.chatId },
    });
    linkedJid = '60999999999@s.whatsapp.net';
    authOutput = undefined;
    authFailure = null;
    onProcess = undefined;
    failure = null;
    const implementation = (
      file: string,
      args: string[],
      options: ExecFileOptions,
      callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
    ) => {
      if (file === process.execPath)
        return actualExecFile(file, args, { ...options, encoding: 'utf8' }, callback);
      expect(file).not.toBe(executable);
      expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(digest);
      launched.push(file);
      expect(options.shell).toBe(false);
      expect(options.env).not.toHaveProperty('WACLI_STORE_DIR');
      expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
      if (args.includes('file')) expect(options.env?.WACLI_MEDIA_ROOTS).toBe(attachment.directory);
      if (!args.includes('auth')) calls.push(args);
      let output = response;
      if (args[0] === '--version') output = 'wacli 0.20.0\n';
      else if (args.includes('auth'))
        output =
          authOutput ??
          JSON.stringify({
            success: true,
            data: { authenticated: true, linked_jid: linkedJid },
          });
      onProcess?.(file, args);
      let commandError = failure;
      if (args[0] === '--version') commandError = null;
      else if (args.includes('auth')) commandError = authFailure;
      queueMicrotask(() => callback(commandError, output, 'private raw stderr'));
      return new childProcess.ChildProcess();
    };
    const actualExecFile = childProcess.execFile;
    jest
      .spyOn(childProcess, 'execFile')
      .mockImplementation(implementation as typeof childProcess.execFile);
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
    for (const file of new Set(launched)) {
      const root = dirname(file);
      if (!basename(root).startsWith('leaf-whatsapp-exec-'))
        throw new Error('Unexpected pinned executable fixture path');
      if (existsSync(file)) unlinkSync(file);
      if (existsSync(root)) rmdirSync(root);
    }
  });
  test('verifies pin and version, authorizes, then runs exactly one send', async () => {
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    const authorize = jest.fn(async () => {
      expect(calls).toHaveLength(1);
    });
    await expect(provider.send(binding, input, authorize)).resolves.toMatchObject({
      id: 'external-fixture-ack',
      to: input.chatId,
      providerHistory: 'stored',
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(1);
  });
  test('delete requires authorization and an exact provider receipt without retry', async () => {
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    response = JSON.stringify({
      success: true,
      error: null,
      data: {
        revoked: true,
        to: input.chatId,
        target: 'message-1',
        id: 'revoke-1',
      },
    });
    const authorize = jest.fn(async () => {});
    await provider.deleteForEveryone!(binding, input.chatId, 'message-1', authorize);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(calls.filter((args) => args.includes('delete'))).toHaveLength(1);
    expect(calls.find((args) => args.includes('delete'))).not.toContain('--for-me');
    response = JSON.stringify({
      success: true,
      error: null,
      data: {
        revoked: true,
        to: input.chatId,
        target: 'other-message',
        id: 'revoke-2',
      },
    });
    await expect(
      provider.deleteForEveryone!(binding, input.chatId, 'message-1', authorize),
    ).rejects.toThrow('WHATSAPP_SEND_UNCERTAIN');
    expect(calls.filter((args) => args.includes('delete'))).toHaveLength(2);
  });
  test('only an exact authenticated self text target gets the CLI self-send opt-in', async () => {
    linkedJid = input.chatId;
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await provider.send(binding, input, async () => {});
    expect(calls.find((args) => args.includes('send'))).toContain('--allow-self');
    expect(
      whatsappSendArguments(
        binding.storePath,
        { ...input, attachment: { uploadId: attachment.uploadId } },
        attachment,
        true,
      ),
    ).not.toContain('--allow-self');
    calls.length = 0;
    linkedJid = '60999999999@s.whatsapp.net';
    await provider.send(binding, input, async () => {});
    expect(calls.find((args) => args.includes('send'))).not.toContain('--allow-self');
  });
  test('missing linked identity stops before native dispatch', async () => {
    linkedJid = '';
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).rejects.toThrow(
      'WHATSAPP_SEND_IDENTITY_UNAVAILABLE',
    );
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(0);
  });
  test.each([
    [
      'unauthenticated',
      JSON.stringify({ success: true, data: { authenticated: false, linked_jid: input.chatId } }),
    ],
    ['malformed JSON', '{not-json'],
  ])('%s identity response stops before native dispatch', async (_name, output) => {
    authOutput = output;
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).rejects.toThrow(
      'WHATSAPP_SEND_IDENTITY_UNAVAILABLE',
    );
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(0);
    expect(existsSync(launched[0])).toBe(false);
  });
  test('identity process failure stops before native dispatch without a retry', async () => {
    authFailure = Object.assign(new Error('private stderr'), { code: 'ETIMEDOUT' });
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).rejects.toThrow(
      'WHATSAPP_SEND_IDENTITY_UNAVAILABLE',
    );
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(0);
    expect(launched).toHaveLength(2);
    expect(existsSync(launched[0])).toBe(false);
  });
  test('configured path replacement after pinning cannot change the executable used for auth or send', async () => {
    const alias = join(directory, 'linked.exe');
    const replacement = join(directory, 'replacement.exe');
    await writeFile(replacement, 'Untrusted replacement executable');
    if (process.platform === 'win32') linkSync(executable, alias);
    else symlinkSync(executable, alias, 'file');
    onProcess = (_file, args) => {
      if (args[0] !== '--version') return;
      unlinkSync(alias);
      if (process.platform === 'win32') writeFileSync(alias, 'Untrusted replacement executable');
      else symlinkSync(replacement, alias, 'file');
    };
    const provider = createWhatsAppSendProvider({
      executablePath: alias,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).resolves.toMatchObject({
      id: 'external-fixture-ack',
    });
    expect(new Set(launched).size).toBe(1);
    expect(existsSync(launched[0])).toBe(false);
  });
  test('source bytes replaced after identity check cannot change the pinned send executable', async () => {
    onProcess = (_file, args) => {
      if (args.includes('auth')) writeFileSync(executable, 'Untrusted replacement executable');
    };
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).resolves.toMatchObject({
      id: 'external-fixture-ack',
    });
    expect(new Set(launched).size).toBe(1);
    expect(existsSync(launched[0])).toBe(false);
  });
  test('unlink failure is reported without changing an acknowledged send or retrying', async () => {
    const onCleanupFailure = jest.fn();
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
      onCleanupFailure,
      removePinnedFile: async () => {
        throw new Error('private unlink failure');
      },
    });
    await expect(provider.send(binding, input, async () => {})).resolves.toMatchObject({
      id: 'external-fixture-ack',
    });
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(1);
    expect(onCleanupFailure).toHaveBeenCalledWith('WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED');
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
  });
  test('directory cleanup failure preserves an uncertain send and never retries', async () => {
    failure = Object.assign(new Error('private send failure'), { code: 'ETIMEDOUT' });
    const onCleanupFailure = jest.fn();
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
      onCleanupFailure,
      removePinnedDirectory: async () => {
        throw new Error('private directory failure');
      },
    });
    await expect(provider.send(binding, input, async () => {})).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(1);
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure).toHaveBeenCalledWith('WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED');
  });
  test('readiness fails closed when its pinned executable cannot be cleaned', async () => {
    const onCleanupFailure = jest.fn();
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
      onCleanupFailure,
      removePinnedDirectory: async () => {
        throw new Error('private directory failure');
      },
    });
    await expect(provider.prepare(binding)).rejects.toThrow(
      'WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED',
    );
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(0);
    expect(onCleanupFailure).toHaveBeenCalledWith('WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED');
  });
  test('runs genuine messages forward with exact source, target, store, and final authorization', async () => {
    const command = {
      ...input,
      text: '',
      forward: {
        chatId: '60111@s.whatsapp.net',
        messageId: 'original',
        confirmed: true as const,
        previewFingerprint: 'a'.repeat(64),
      },
    };
    response = JSON.stringify({
      success: true,
      error: null,
      data: {
        forwarded: true,
        source: 'original',
        id: 'forward-ack',
        to: input.chatId,
      },
    });
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    const authorize = jest.fn(async () => {});
    await expect(provider.send(binding, command, authorize)).resolves.toMatchObject({
      id: 'forward-ack',
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    const args = calls[1];
    expect(args).toContain('messages');
    expect(args).toContain('forward');
    expect(args).not.toContain('send');
    expect(args).not.toContain('--message');
    expect(args).not.toContain('--file');
    expect(args[args.indexOf('--chat') + 1]).toBe(command.forward.chatId);
    expect(args[args.indexOf('--id') + 1]).toBe(command.forward.messageId);
  });
  test('voice uses send voice with verified Ogg/Opus bytes and ptt=true acknowledgement', async () => {
    const opus = Buffer.from(
      'T2dnUwACAAAAAAAAAAAqAAAAAAAAAFEo26MBE09wdXNIZWFkAQEAAIC7AAAAAABPZ2dTAAAAAAAAAAAAACoAAAABAAAAkuw1hQEQT3B1c1RhZ3MAAAAAAAAAAE9nZ1MABMADAAAAAAAAKgAAAAIAAADoWrioAQP4//4=',
      'base64',
    );
    await writeFile(attachment.path, opus);
    const evidence = await inspectWhatsAppSendUpload(
      attachment.stagingRoot,
      attachment.uploadId,
      detectFileType,
    );
    attachment = { ...attachment, ...evidence, filename: 'recording.ogg', voice: true };
    const command = {
      ...input,
      text: '',
      attachment: { uploadId: attachment.uploadId, voice: true as const },
    };
    response = JSON.stringify({
      success: true,
      error: null,
      data: {
        sent: true,
        id: 'voice-ack',
        to: input.chatId,
        file: {
          name: basename(attachment.path),
          mime_type: WHATSAPP_VOICE_MIME,
          media: 'audio',
          ptt: 'true',
        },
      },
    });
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(
      provider.send(binding, command, async () => {}, attachment),
    ).resolves.toMatchObject({ id: 'voice-ack' });
    const args = calls[1];
    expect(args).toContain('voice');
    expect(args).not.toContain('file');
    expect(args[args.indexOf('--mime') + 1]).toBe(WHATSAPP_VOICE_MIME);
    for (const omitted of ['--caption', '--filename', '--as', '--message'])
      expect(args).not.toContain(omitted);
    expect(() =>
      parseWhatsAppSendAcknowledgement(
        response.replace('"ptt":"true"', '"ptt":"false"'),
        input.chatId,
        directory,
        attachment,
      ),
    ).toThrow('WHATSAPP_SEND_UNCERTAIN');
    expect(() =>
      whatsappSendArguments(binding.storePath, { ...command, text: 'caption' }, attachment),
    ).toThrow('WHATSAPP_SEND_INPUT_INVALID');
    expect(() =>
      whatsappSendArguments(binding.storePath, command, { ...attachment, voice: undefined }),
    ).toThrow('WHATSAPP_VOICE_INPUT_INVALID');
  });
  test('voice rejects renamed non-Opus data before authorization or send process', async () => {
    const data = Buffer.from('OggS, invalid audio bytes');
    await writeFile(attachment.path, data);
    attachment = {
      ...attachment,
      mimeType: 'audio/ogg',
      mediaType: 'audio',
      voice: true,
      sha256: createHash('sha256').update(data).digest('hex'),
      byteLength: data.length,
    };
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    const authorize = jest.fn(async () => {});
    await expect(
      provider.send(
        binding,
        {
          ...input,
          text: '',
          attachment: {
            uploadId: attachment.uploadId,
            voice: true,
          },
        },
        authorize,
        attachment,
      ),
    ).rejects.toThrow();
    expect(authorize).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });
  test.each(['report.pdf', '報價.txt'])(
    'sends only server-resolved file and verifies exact file acknowledgement for %s',
    async (filename) => {
      attachment = { ...attachment, filename };
      response = JSON.stringify({
        success: true,
        error: null,
        data: {
          sent: true,
          id: 'file-ack',
          to: input.chatId,
          file: {
            name: attachment.filename,
            mime_type: attachment.mimeType,
            media: 'document',
            ptt: 'false',
          },
        },
      });
      const provider = createWhatsAppSendProvider({
        executablePath: executable,
        executableSha256: digest,
      });
      const command = { ...input, text: '', attachment: { uploadId: attachment.uploadId } };
      await expect(
        provider.send(binding, command, async () => {}, attachment),
      ).resolves.toMatchObject({ id: 'file-ack' });
      const args = calls.find((args) => args.includes('send'))!;
      expect(args[args.indexOf('--file') + 1]).toBe(attachment.path);
      expect(args[args.indexOf('--filename') + 1]).toBe(filename);
      expect(args[args.indexOf('--mime') + 1]).toBe('application/pdf');
      expect(args).not.toContain('--message');
      expect(args).not.toContain('--no-preview');
      expect(() =>
        parseWhatsAppSendAcknowledgement(
          response.replace(filename, 'other.pdf'),
          input.chatId,
          directory,
          attachment,
        ),
      ).toThrow('WHATSAPP_SEND_UNCERTAIN');
    },
  );
  test.each([
    [
      'photo.png',
      'image/png',
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=',
    ],
    [
      'photo.jpg',
      'image/jpeg',
      '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxAQEBAQDxAQDQ8NDQ0NDQ8NDQ0PFQ8NFREWFhURFRUYHSggGBolGxUVITEhJSkrLi4uFx8zODMsNygtLisBCgoKDg0OGxAQGi0lHyUtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLf/AABEIAAEAAQMBIgACEQEDEQH/xAAXAAEAAwAAAAAAAAAAAAAAAAAABAUG/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABYBAQEBAAAAAAAAAAAAAAAAAAIDBP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ4AH//Z',
    ],
  ])(
    'sends server-inspected %s as an image with its caption',
    async (filename, mimeType, base64) => {
      const photo = Buffer.from(base64, 'base64');
      await writeFile(join(attachment.directory, 'payload'), photo);
      const evidence = await inspectWhatsAppSendUpload(
        attachment.stagingRoot,
        attachment.uploadId,
        detectFileType,
      );
      expect(evidence.mimeType).toBe(mimeType);
      expect(evidence.mediaType).toBe('image');
      attachment = {
        ...evidence,
        stagingRoot: attachment.stagingRoot,
        uploadId: attachment.uploadId,
        filename,
        detectFileType,
      };
      response = JSON.stringify({
        success: true,
        error: null,
        data: {
          sent: true,
          id: 'photo-ack',
          to: input.chatId,
          file: { name: filename, mime_type: mimeType, media: 'image', ptt: 'false' },
        },
      });
      const provider = createWhatsAppSendProvider({
        executablePath: executable,
        executableSha256: digest,
      });
      await expect(
        provider.send(
          binding,
          { ...input, attachment: { uploadId: attachment.uploadId } },
          async () => {},
          attachment,
        ),
      ).resolves.toMatchObject({ id: 'photo-ack', to: input.chatId });
      const args = calls.find((command) => command.includes('send') && command.includes('file'));
      expect(args).toBeDefined();
      expect(args).toContain('--as');
      expect(args?.[args.indexOf('--as') + 1]).toBe('image');
      expect(args?.[args.indexOf('--mime') + 1]).toBe(mimeType);
      expect(args?.[args.indexOf('--filename') + 1]).toBe(filename);
      expect(args?.[args.indexOf('--caption') + 1]).toBe(input.text);
      expect(calls.filter((command) => command.includes('send'))).toHaveLength(1);
    },
  );
  test('sends verified DWG bytes as a document with the original UTF-8 filename', async () => {
    const bytes = readFileSync(join(__dirname, '__fixtures__', 'innerscene-flange-drawing.dwg'));
    await writeFile(attachment.path, bytes);
    const evidence = await inspectWhatsAppSendUpload(
      attachment.stagingRoot,
      attachment.uploadId,
      detectFileType,
    );
    expect(evidence).toMatchObject({ mimeType: WHATSAPP_DWG_MIME, mediaType: 'document' });
    attachment = { ...attachment, ...evidence, filename: '樓層一.dwg' };
    response = JSON.stringify({
      success: true,
      error: null,
      data: {
        sent: true,
        id: 'dwg-document-ack',
        to: input.chatId,
        file: {
          name: attachment.filename,
          mime_type: WHATSAPP_DWG_MIME,
          media: 'document',
          ptt: 'false',
        },
      },
    });
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });

    await expect(
      provider.send(
        binding,
        { ...input, attachment: { uploadId: attachment.uploadId } },
        async () => {},
        attachment,
      ),
    ).resolves.toMatchObject({ id: 'dwg-document-ack' });

    const args = calls.find((call) => call.includes('send') && call.includes('--file'))!;
    expect(args[args.indexOf('--filename') + 1]).toBe('樓層一.dwg');
    expect(args[args.indexOf('--mime') + 1]).toBe(WHATSAPP_DWG_MIME);
    expect(args[args.indexOf('--as') + 1]).toBe('document');
    expect(args[args.indexOf('--caption') + 1]).toBe(input.text);
    expect(args).not.toContain('--message');
  });
  test('audio caption selects document mode so text cannot silently disappear', () => {
    const audio = { ...attachment, mimeType: 'audio/mpeg', mediaType: 'audio' as const };
    const command = { ...input, attachment: { uploadId: audio.uploadId } };
    const args = whatsappSendArguments(binding.storePath, command, audio);
    expect(args[args.indexOf('--as') + 1]).toBe('document');
    expect(args[args.indexOf('--caption') + 1]).toBe(input.text);
    const withoutCaption = whatsappSendArguments(
      binding.storePath,
      { ...command, text: '' },
      audio,
    );
    expect(withoutCaption[withoutCaption.indexOf('--as') + 1]).toBe('audio');
  });
  test('changed staged bytes fail before authorization and provider spawn', async () => {
    await writeFile(attachment.path, '%PDF-1.7\nchanged');
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    const command = { ...input, attachment: { uploadId: attachment.uploadId } };
    const authorize = jest.fn(async () => {});
    await expect(provider.send(binding, command, authorize, attachment)).rejects.toThrow(
      'WHATSAPP_UPLOAD_CHANGED',
    );
    expect(authorize).not.toHaveBeenCalled();
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(0);
  });
  test('wrong pin launches nothing', async () => {
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: '0'.repeat(64),
    });
    await expect(provider.send(binding, input, async () => {})).rejects.toThrow(
      'WHATSAPP_SEND_PIN_INVALID',
    );
    expect(calls).toHaveLength(0);
  });
  test('provider verifies a LID acknowledgement using only its bound store', async () => {
    const database = new DatabaseSync(join(directory, 'session.db'));
    database.exec('CREATE TABLE whatsmeow_lid_map (pn TEXT NOT NULL, lid TEXT NOT NULL)');
    database.prepare('INSERT INTO whatsmeow_lid_map VALUES (?,?)').run('60123456789', '10001');
    database.close();
    response = JSON.stringify({
      success: true,
      error: null,
      data: { sent: true, to: '10001@lid', id: 'external-fixture-ack' },
    });
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).resolves.toEqual({
      id: 'external-fixture-ack',
      to: input.chatId,
      providerHistory: 'stored',
    });
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(1);
  });
  test('revoked authorization prevents send after preflight', async () => {
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(
      provider.send(binding, input, async () => {
        throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(calls).toHaveLength(1);
  });
  test('unknown process exit never leaks raw output or retries', async () => {
    failure = Object.assign(new Error('private command including message body'), {
      code: 'ETIMEDOUT',
    });
    const provider = createWhatsAppSendProvider({
      executablePath: executable,
      executableSha256: digest,
    });
    await expect(provider.send(binding, input, async () => {})).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(calls.filter((args) => args.includes('send'))).toHaveLength(1);
    expect(existsSync(launched[0])).toBe(false);
  });
});
